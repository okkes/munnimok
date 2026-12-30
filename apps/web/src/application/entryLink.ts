import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { spaceAccountLinks, spaceReadRows, visibleTransactions, writeTxTransform } from '@/db/joined';
import type { AccountRow, EntryBankBefore, TransactionRow } from '@/db/types';
import { NOT_BANK_SET, autoLinks, countsInBalance, isEntry } from '@/domain/entryMatch';
import { inAccountCurrency } from '@/domain/manualBalance';
import { isIngCardRow } from '@/domain/rowMatch';
import { tickFields } from '@/domain/tickSet';
import { GIVE_UP_MS, tombstoneMs } from './reservedCarry';
import { carry, storyIn, uncarry } from './rowCarry';
import type { StoryState } from './rowCarry';
import { txAsStored } from './txRecord';

// #547: a hand-typed entry on a bank account and the bank's transaction read as one: linking moves the entry's story onto
// the bank's row and hides the entry; unlinking hands it back. Entries live in their space, so all of this does too

/** what moves at a link and comes back at an unlink: the bank row's side is kept in `bankBefore`, which holds these only */
const STORY_KEYS = ['catId', 'cats', 'splits', 'notes', 'titleOverride', 'eventId', 'recurringId', 'linkedAccountId', 'reimbursements', 'transferPeerId'] as const;

export interface BankRowRef {
  raw: TransactionRow;
  /** the feed the row comes from; absent for a row imported into the space itself */
  feedSpaceId?: string;
}

const storyOf = (source: StoryState | undefined): StoryState => {
  const out: Record<string, unknown> = {};
  for (const key of STORY_KEYS) {
    const value = source?.[key];
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out as StoryState;
};

/** `auto` (made without asking) sends the row back through the review, where the person can unlink or pick another */
export async function linkEntry(store: StorageBackend, repo: Repo, spaceId: string, entry: TransactionRow, bank: BankRowRef, auto: boolean): Promise<void> {
  const held = await storyIn(store, spaceId, bank.raw);
  const needsReview = auto ? 1 : (held?.needsReview ?? 1);
  const viewed = await visibleTransactions(store, spaceId);
  // the story's move and the entry's mark stand or fall together: half of a link shows the payment twice, or nowhere
  await repo.together(async (set) => {
    const { before } = await carry(set.store, set, spaceId, { from: entry, to: bank.raw }, viewed, { story: storyOf(entry), needsReview });
    const bankBefore: EntryBankBefore = { ...storyOf(before), needsReview: before.needsReview ?? 1 };
    await set.upsert('transaction', spaceId, entry.id, { bankTxId: bank.raw.id, bankBefore });
  });
}

/** the payment whose other side the entry is follows it back: it named the bank's row while the two were one */
async function repointPeer(set: Repo, spaceId: string, entryId: string, bankId: string): Promise<void> {
  const peerId = (await set.store.get('transaction', entryId))?.transferPeerId;
  const peer = peerId ? await txAsStored(set.store, spaceId, peerId) : undefined;
  if (peer?.deleted === 0 && peer.transferPeerId === bankId) await writeTxTransform(set, peer, { transferPeerId: entryId });
}

// the story goes back to the entry as it stands, the bank's row to its pre-link state; the pair is never remade without asking
export async function unlinkEntry(repo: Repo, spaceId: string, entry: TransactionRow, bank: BankRowRef | undefined): Promise<void> {
  const bankId = entry.bankTxId;
  if (!bankId) return;
  await repo.together(async (set) => {
    if (bank) {
      const before: StoryState = { ...entry.bankBefore, needsReview: entry.bankBefore?.needsReview ?? 1 };
      await uncarry(set.store, set, { spaceId, fromId: entry.id, toId: bank.raw.id, before, wrote: [...STORY_KEYS, 'needsReview'] });
      await repointPeer(set, spaceId, entry.id, bank.raw.id);
    }
    await set.upsert('transaction', spaceId, entry.id, {
      bankTxId: null,
      bankBefore: null,
      ...tickFields(NOT_BANK_SET, [bankId]),
    });
  });
}

export async function bankRowsOf(store: StorageBackend, spaceId: string, accounts: ReadonlyMap<string, AccountRow>): Promise<Map<string, BankRowRef>> {
  const rows = new Map<string, BankRowRef>();
  const { own, linked, folds } = await spaceReadRows(store, spaceId);
  for (const raw of own) {
    const account = accounts.get(raw.accountId);
    if (account && account.source !== 'manual' && !isEntry(raw, account)) rows.set(raw.id, { raw });
  }
  for (const { link, rows: feed } of linked) {
    // a merged account's row is the staying account's here, as the lists show it
    for (const raw of feed) rows.set(raw.id, { raw: { ...raw, accountId: folds.get(raw.accountId) ?? raw.accountId }, feedSpaceId: link.feedSpaceId });
  }
  return rows;
}

/** a row of an ING card, told by its account or (an export's row) by itself */
const cardRowsOf =
  (accounts: ReadonlyMap<string, AccountRow>, bankRows: ReadonlyMap<string, BankRowRef>) =>
  (row: Pick<TransactionRow, 'id' | 'accountId'>): boolean =>
    isIngCardRow(bankRows.get(row.id)?.raw ?? {}, accounts.get(row.accountId));

// asked before the entry is saved ("link them?"), never linked silently
export async function bankFitFor(
  store: StorageBackend,
  spaceId: string,
  draft: Pick<TransactionRow, 'accountId' | 'date' | 'amountCents' | 'merchant'>,
): Promise<BankRowRef | null> {
  const accounts = await spaceAccounts(store, spaceId);
  const rows = await bankRowsOf(store, spaceId, accounts);
  const taken = new Set((await store.bySpace('transaction', spaceId)).filter((row) => row.deleted === 0 && !!row.bankTxId).map((row) => row.bankTxId!));
  const bankId = autoLinks([{ ...draft, id: 'draft', deleted: 0 }], [...rows.values()].map((row) => row.raw), taken, cardRowsOf(accounts, rows)).get('draft');
  return bankId ? (rows.get(bankId) ?? null) : null;
}

// folded into the balance when the account becomes hand-kept (going offline): no bank number will contain them
export async function entriesOnTopOf(store: StorageBackend, account: AccountRow): Promise<number> {
  let cents = 0;
  for (const row of await store.allRows('transaction')) {
    if (row.deleted !== 0 || row.accountId !== account.id || row.inBalance !== 1 || !row.enteredAt || !inAccountCurrency(account, row)) continue;
    const linked = row.bankTxId ? await store.get('transaction', row.bankTxId) : undefined;
    if (countsInBalance(row, account, linked?.deleted === 0 ? linked : null)) cents += row.amountCents;
  }
  return cents;
}

async function spaceAccounts(store: StorageBackend, spaceId: string): Promise<Map<string, AccountRow>> {
  const accounts = new Map<string, AccountRow>();
  for (const account of await store.bySpace('account', spaceId)) if (account.deleted === 0) accounts.set(account.id, account);
  for (const link of await spaceAccountLinks(store, spaceId)) {
    const account = await store.get('account', link.accountId);
    if (account?.deleted === 0) accounts.set(account.id, account);
  }
  return accounts;
}

interface SpaceAt {
  store: StorageBackend;
  repo: Repo;
  spaceId: string;
  now: number;
}

// a reserved row the bank is replacing keeps its claim while its booked twin may land (the carry moves the link): false;
// any other gone row (rolled-back import, hold that never booked) frees the entry: true
async function freedFromGoneRow({ store, repo, spaceId, now }: SpaceAt, entry: TransactionRow, bankId: string): Promise<boolean> {
  const gone = await store.get('transaction', bankId);
  if (gone?.pending === 1 && now - tombstoneMs(gone) <= GIVE_UP_MS) return false;
  const feedSpaceId = gone && gone.spaceId !== spaceId ? gone.spaceId : undefined;
  await unlinkEntry(repo, spaceId, entry, gone ? { raw: gone, feedSpaceId } : undefined);
  return true;
}

async function freeAndTaken(at: SpaceAt, entries: readonly TransactionRow[], bankRows: ReadonlyMap<string, BankRowRef>) {
  const free: TransactionRow[] = [];
  const taken = new Set<string>();
  for (const entry of entries) {
    if (!entry.bankTxId) free.push(entry);
    else if (bankRows.has(entry.bankTxId)) taken.add(entry.bankTxId);
    else if (await freedFromGoneRow(at, entry, entry.bankTxId)) free.push({ ...entry, bankTxId: null });
  }
  return { free, taken };
}

async function linkInSpace(store: StorageBackend, repo: Repo, spaceId: string, now: number): Promise<number> {
  const own = (await store.bySpace('transaction', spaceId)).filter((row) => row.deleted === 0);
  const accounts = await spaceAccounts(store, spaceId);
  const entries = own.filter((row) => isEntry(row, accounts.get(row.accountId)));
  if (entries.length === 0) return 0;
  const bankRows = await bankRowsOf(store, spaceId, accounts);
  const { free, taken } = await freeAndTaken({ store, repo, spaceId, now }, entries, bankRows);

  let linked = 0;
  for (const [entryId, bankId] of autoLinks(free, [...bankRows.values()].map((row) => row.raw), taken, cardRowsOf(accounts, bankRows))) {
    const entry = free.find((row) => row.id === entryId);
    const bank = bankRows.get(bankId);
    if (!entry || !bank) continue;
    await linkEntry(store, repo, spaceId, entry, bank, true);
    linked += 1;
  }
  return linked;
}

export async function linkEntries(store: StorageBackend, repo: Repo, now = Date.now()): Promise<number> {
  let linked = 0;
  for (const space of (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind)) {
    linked += await linkInSpace(store, repo, space.id, now);
  }
  return linked;
}

let running = false;

export async function linkEntriesAfterSync(store: StorageBackend, repo: Repo): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    return await linkEntries(store, repo);
  } finally {
    running = false;
  }
}
