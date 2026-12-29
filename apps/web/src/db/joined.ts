import { countsInBalance } from '@/domain/entryMatch';
import { isOwnMint, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { isIncomeBuiltin, isIncomeFamily } from '@/domain/categories';
import { accountStamp } from '@/domain/txType';
import { deriveTxType } from '@/domain/txDerive';
import { containerLinkFields } from '@/domain/splits';
import { inAccountCurrency, shownBalanceCents } from '@/domain/manualBalance';
// here with this file and never asked for inside a write: a browser ends a storage transaction while a file is fetched.
// The two files name each other, and only inside functions
import { legRates, planMirrorChange } from '@/application/mirrorMint';
import type { StorageBackend } from './backend';
import type { Repo } from './repo';
import type { AccountLinkRow, AccountRow, AccountType, TransactionRow, TxMetaRow, TxSplitCat, TxType, TxView } from './types';

// raw bank data lives once in the account's feed space; a viewing space sees it via attachments, with its own txMeta overlay
// the space's own rows carry both halves and are served as-is

export interface SpaceTx extends TxView {
  /** present when the row is a joined feed transaction (not one of the space's own rows) */
  feedSpaceId?: string;
  /** #547: the hand-typed entry linked to this bank row — the two read as one, and this is what was typed */
  entry?: LinkedEntry;
}

export interface LinkedEntry {
  id: string;
  amountCents: number;
  date: string;
  title: string;
}

// an entry linked to a bank row in view IS that row (#547): the entry stays out of lists and totals;
// one whose bank row is not in view shows as itself until the link is repaired
function foldEntries(rows: SpaceTx[]): SpaceTx[] {
  const linked = rows.filter((row) => !row.feedSpaceId && !!row.bankTxId);
  if (linked.length === 0) return rows;
  const inView = new Set(rows.map((row) => row.id));
  const behind = new Map<string, SpaceTx>();
  for (const entry of linked) if (inView.has(entry.bankTxId!) && !behind.has(entry.bankTxId!)) behind.set(entry.bankTxId!, entry);
  const hidden = new Set([...behind.values()].map((entry) => entry.id));
  return rows
    .filter((row) => !hidden.has(row.id))
    .map((row) => {
      const entry = behind.get(row.id);
      return entry ? { ...row, entry: { id: entry.id, amountCents: entry.amountCents, date: entry.date, title: entry.titleOverride || entry.merchant } } : row;
    });
}

type JoinedRow = TransactionRow & { feedSpaceId?: string };

const TRANSFORM_DEFAULTS: Pick<TransactionRow, 'catId' | 'needsReview'> = {
  catId: undefined, // renders as Uncategorized until a member categorizes it
  needsReview: 1,
};

function joinTx(raw: TransactionRow, meta: TxMetaRow | undefined, spaceId: string, feedSpaceId: string): JoinedRow {
  const defaults = TRANSFORM_DEFAULTS;
  return {
    ...raw,
    spaceId,
    feedSpaceId,
    catId: meta?.catId ?? defaults.catId,
    // reserved (pending) charges are not review material: the bank will
    // replace them with their booked twin
    needsReview: raw.pending === 1 ? 0 : (meta?.needsReview ?? defaults.needsReview),
    notes: meta?.notes,
    titleOverride: meta?.titleOverride,
    cats: meta?.cats,
    splits: meta?.splits,
    reimbursements: meta?.reimbursements,
    linkedAccountId: meta?.linkedAccountId,
    transferPeerId: meta?.transferPeerId,
    recurringId: meta?.recurringId,
    eventId: meta?.eventId,
    splitRef: meta?.splitRef,
    loanCounted: meta?.loanCounted,
    autoFill: meta?.autoFill,
  };
}

/** #565: reads a row of the space again under another opinion — its view type follows its category and counterparty */
export async function txRederiver(store: StorageBackend, spaceId: string): Promise<(row: SpaceTx) => SpaceTx> {
  const facts = await accountFacts(store, spaceId, await spaceAccountLinks(store, spaceId));
  return (row) => deriveViewTypes(row, facts);
}

/** non-deleted; archived ones still serve history */
export async function spaceAccountLinks(store: StorageBackend, spaceId: string): Promise<AccountLinkRow[]> {
  return (await store.bySpace('accountLink', spaceId)).filter((l) => l.deleted === 0);
}

const ACCOUNT_KINDS: ReadonlySet<string> = new Set<AccountType>(['checking', 'savings', 'cash', 'brokerage', 'credit', 'mortgage', 'loan', 'funding']);

/** #536: the type the feeding party states for an account, if this build knows it — undefined where the space decides */
export const partyTypeOf = (account: Pick<AccountRow, 'partyType'> | undefined): AccountType | undefined =>
  account?.partyType && ACCOUNT_KINDS.has(account.partyType) ? account.partyType : undefined;

/** #152: the link's type wins: a global account has no meaningful type, each space decides at attach time */
export const linkEffectiveType = (link: AccountLinkRow, account: AccountRow): AccountType =>
  link.type ?? account.type;

// accountId -> stamped type (absent = regular) for own and attached accounts (R1, #152),
// plus the FUNDING accounts, whose transactions this space never shows
interface SpaceAccountFacts {
  stamps: Map<string, TxType>;
  funding: Set<string>;
  /** #133: what each account means as a counterparty, for the per-row type derivation at the join */
  counter: Map<string, { funding: boolean }>;
  /** #664: the person's own subs of the Income family, which the catalog cannot name */
  ownIncomeCats: Set<string>;
}

async function accountFacts(store: StorageBackend, spaceId: string, links: AccountLinkRow[]): Promise<SpaceAccountFacts> {
  const stamps = new Map<string, TxType>();
  const funding = new Set<string>();
  const counter = new Map<string, { funding: boolean }>();
  const put = (account: AccountRow | undefined, type?: AccountType) => {
    if (account?.deleted !== 0) return;
    const effective = type ?? account.type;
    counter.set(account.id, { funding: effective === 'funding' });
    if (effective === 'funding') {
      funding.add(account.id);
      return;
    }
    const stamp = accountStamp(effective);
    if (stamp) stamps.set(account.id, stamp);
  };
  for (const account of await store.bySpace('account', spaceId)) put(account);
  for (const link of links) {
    const account = await store.get('account', link.accountId);
    put(account, account ? linkEffectiveType(link, account) : undefined);
  }
  const ownIncomeCats = new Set(
    (await store.allRows('category')).filter((c) => c.deleted === 0 && isIncomeFamily(c)).map((c) => c.id),
  );
  return { stamps, funding, counter, ownIncomeCats };
}

/** #133: the view's txType is derived, row and parts alike, never stored; the adjustment marker is the row's own field */
function deriveViewTypes(row: JoinedRow, facts: SpaceAccountFacts): SpaceTx {
  const counterOf = (id: string | undefined) => (id ? facts.counter.get(id) : undefined);
  const sign = row.amountCents < 0 ? -1 : 1;
  const multiPart = (row.splits ?? []).length > 1;
  const derive = (catId: string | undefined, linkedId: string | undefined, amountCents: number, multiPart: boolean, adjustment: boolean) =>
    deriveTxType({
      catId,
      linkedAccountId: linkedId,
      amountCents,
      stamp: facts.stamps.get(row.accountId),
      counterFunding: counterOf(linkedId)?.funding === true,
      multiPart,
      adjustment,
      incomeCat: isIncomeBuiltin(catId) || (!!catId && facts.ownIncomeCats.has(catId)),
    });
  // #228: entries of a spread carry no counterparties: each derives with the owner's link,
  // so a settled movement row's entries still read as their family
  const enrichCats = (cats: TxSplitCat[] | undefined, ownLinked: string | undefined): TxSplitCat[] | undefined =>
    cats?.map((c) =>
      c.catId === 'reimbursed'
        ? c
        : { ...c, txType: derive(c.catId, ownLinked, sign * Math.abs(c.amountCents), false, false) },
    );
  const adjustment = row.adjustment === 1;
  const txType = derive(row.catId, row.linkedAccountId, row.amountCents, multiPart, adjustment);
  const cats = enrichCats(row.cats, row.linkedAccountId);
  const splits = row.splits?.map((s) => ({
    ...s,
    txType: derive(s.catId, s.linkedAccountId, sign * Math.abs(s.amountCents), false, false),
    ...(s.cats ? { cats: enrichCats(s.cats, s.linkedAccountId) } : {}),
  }));
  return { ...row, txType, ...(cats ? { cats } : {}), ...(splits ? { splits } : {}) };
}

/** a row a space can see at all: live, and not replaced by another source's record of the same payment — the one test
 *  every reader goes through, so a replaced row is hidden from lists, totals, plans and exports alike */
export const isShownRow = (row: Pick<TransactionRow, 'deleted' | 'replacedBy'>): boolean => row.deleted === 0 && !row.replacedBy;

/** per merged account, the account its rows read as in one space */
export type AccountFolds = ReadonlyMap<string, string>;

/** merges on end a reader follows: A folded into B, B into C */
export const FOLD_DEPTH = 8;

/** a merged account reads as the furthest account its merges lead to that the space shows; one whose staying account
 *  the space does not show stays itself there */
export function foldTargets(accounts: readonly Pick<AccountRow, 'id' | 'deleted' | 'mergedInto'>[], shown: ReadonlySet<string>): Map<string, string> {
  const byId = new Map(accounts.filter((a) => a.deleted === 0).map((a) => [a.id, a]));
  const folds = new Map<string, string>();
  for (const account of byId.values()) {
    let target: string | undefined;
    let next = account.mergedInto ?? undefined;
    for (let step = 0; next && step < FOLD_DEPTH; step++) {
      // two devices merging a pair each way at once: neither folds until a person settles it
      if (next === account.id) {
        target = undefined;
        break;
      }
      if (shown.has(next)) target = next;
      next = byId.get(next)?.mergedInto ?? undefined;
    }
    if (target) folds.set(account.id, target);
  }
  return folds;
}

/** the folds of the accounts a space's links reach: those of the linked feeds, the staying accounts among them */
export async function accountFolds(store: StorageBackend, links: readonly AccountLinkRow[]): Promise<AccountFolds> {
  const accounts: AccountRow[] = [];
  for (const feed of new Set(links.map((link) => link.feedSpaceId))) accounts.push(...(await store.bySpace('account', feed)));
  if (!accounts.some((account) => account.mergedInto)) return new Map();
  return foldTargets(accounts, new Set(links.map((link) => link.accountId)));
}

/** a feed row a link shows: the link's own account's, or one a merge folded into it from the same feed */
export const readsThrough = (row: Pick<TransactionRow, 'accountId'>, link: Pick<AccountLinkRow, 'accountId'>, folds: AccountFolds): boolean =>
  row.accountId === link.accountId || folds.get(row.accountId) === link.accountId;

const asFolded = <T extends Pick<TransactionRow, 'accountId'>>(row: T, folds: AccountFolds): T => {
  const target = folds.get(row.accountId);
  return target ? { ...row, accountId: target } : row;
};

export interface SpaceRows {
  own: TransactionRow[];
  /** per link that shows an account, the rows it reads: its own account's and those folded into it */
  linked: { link: AccountLinkRow; rows: TransactionRow[] }[];
}

/** a record another source's record replaced is hidden only where that record is read too: a space that does not show
 *  the account a merge folded into keeps its own record of the payment */
async function replacedInSight(store: StorageBackend, spaceId: string, links: readonly AccountLinkRow[], folds: AccountFolds, read: readonly TransactionRow[]): Promise<Set<string>> {
  const replaced = read.filter((row) => !!row.replacedBy);
  if (replaced.length === 0) return new Set();
  const known = new Map(read.map((row) => [row.id, row]));
  const elsewhere = [...new Set(replaced.map((row) => row.replacedBy!))].filter((id) => !known.has(id));
  for (const row of elsewhere.length > 0 ? await store.getMany('transaction', elsewhere) : []) known.set(row.id, row);
  const readHere = (row: TransactionRow | undefined): boolean =>
    !!row && (row.spaceId === spaceId || links.some((link) => link.feedSpaceId === row.spaceId && readsThrough(row, link, folds)));
  return new Set(replaced.filter((row) => readHere(known.get(row.replacedBy!))).map((row) => row.id));
}

/** the live rows a space reads, a replaced one left out where its replacement is read as well; funding accounts'
 *  rows never enter a list, yet a record they replaced stays replaced */
async function spaceRows(store: StorageBackend, spaceId: string, links: readonly AccountLinkRow[], folds: AccountFolds, funding: ReadonlySet<string>): Promise<SpaceRows> {
  const own = (await store.bySpace('transaction', spaceId)).filter((row) => row.deleted === 0);
  const feeds = new Map<string, TransactionRow[]>();
  for (const feed of new Set(links.map((link) => link.feedSpaceId))) feeds.set(feed, (await store.bySpace('transaction', feed)).filter((row) => row.deleted === 0));
  const linked = links.map((link) => ({ link, rows: (feeds.get(link.feedSpaceId) ?? []).filter((row) => readsThrough(row, link, folds)) }));
  const hidden = await replacedInSight(store, spaceId, links, folds, [...own, ...linked.flatMap(({ rows }) => rows)]);
  const shown = (row: TransactionRow): boolean => !hidden.has(row.id);
  return {
    own: own.filter(shown),
    linked: linked.filter(({ link }) => !funding.has(link.accountId)).map(({ link, rows }) => ({ link, rows: rows.filter(shown) })),
  };
}

/** the rows a space reads as its lists do, every date gate and funding account still in: for a reader that pairs or
 *  counts the stored rows itself, so it meets the same records the person sees */
export async function spaceReadRows(store: StorageBackend, spaceId: string): Promise<SpaceRows & { folds: AccountFolds }> {
  const links = await spaceAccountLinks(store, spaceId);
  const folds = await accountFolds(store, links);
  return { ...(await spaceRows(store, spaceId, links, folds, new Set())), folds };
}

export async function visibleTransactions(store: StorageBackend, spaceId: string): Promise<SpaceTx[]> {
  const [links, metas, space] = await Promise.all([spaceAccountLinks(store, spaceId), store.bySpace('txMeta', spaceId), store.get('space', spaceId)]);
  // the space's own rows respect the history start too: stored in full, filtered at display like attached feed rows
  const startGate = space?.historyStartDate;
  const facts = await accountFacts(store, spaceId, links);
  const folds = await accountFolds(store, links);
  const { funding } = facts;
  const { own, linked } = await spaceRows(store, spaceId, links, folds, funding);
  // #152: funding accounts complete the counterparty picture; their transactions never enter the space's lists
  const ownRows = own.filter((t) => !funding.has(t.accountId) && (!startGate || t.date >= startGate));
  const metaByTx = new Map(metas.filter((m) => m.deleted === 0).map((m) => [m.txId, m]));

  const out: SpaceTx[] = ownRows.map((t) => deriveViewTypes({ ...t }, facts));
  for (const { link, rows } of linked) {
    // #259: a link without its own gate (the server's connect-time mirror op carries none) falls back to the space start date,
    // so the setting governs on every device
    const gate = link.historyFrom ?? startGate;
    const feedTxs = rows.filter((t) => !gate || t.date >= gate);
    for (const raw of feedTxs) out.push(deriveViewTypes(joinTx(asFolded(raw, folds), metaByTx.get(raw.id), spaceId, link.feedSpaceId), facts));
  }
  return foldEntries(out);
}

// date gates lifted: recurring detection needs pre-start charges (yearly subscriptions) that the display gate hides
// deletion and attachment rules still apply; the extra rows are pattern evidence, never in the space's lists
export async function historyTransactions(store: StorageBackend, spaceId: string): Promise<SpaceTx[]> {
  const [links, metas] = await Promise.all([spaceAccountLinks(store, spaceId), store.bySpace('txMeta', spaceId)]);
  const facts = await accountFacts(store, spaceId, links);
  const folds = await accountFolds(store, links);
  const { funding } = facts;
  const { own, linked } = await spaceRows(store, spaceId, links, folds, funding);
  const metaByTx = new Map(metas.filter((m) => m.deleted === 0).map((m) => [m.txId, m]));
  const out: SpaceTx[] = own.filter((t) => !funding.has(t.accountId)).map((t) => deriveViewTypes({ ...t }, facts));
  for (const { link, rows } of linked) {
    for (const raw of rows) out.push(deriveViewTypes(joinTx(asFolded(raw, folds), metaByTx.get(raw.id), spaceId, link.feedSpaceId), facts));
  }
  return foldEntries(out);
}

export interface SpaceAccount extends AccountRow {
  link?: AccountLinkRow;
  /** #815: the space neither owns nor attached it: a movement may name it as its other side, and nothing is booked on
   *  it from that space */
  outside?: true;
  /** #547: what this space's own entries add on top of the bank's balance; absent when none count */
  entriesCents?: number;
  /** #547: the balance as the bank (or the statement) gives it, when entries count on top of it */
  bankBalanceCents?: number;
}

/** the rows a hand-kept account's balance reads: an account of this space keeps them here, one attached from elsewhere
 *  (a bank account taken over by hand) may hold them in any space */
async function manualRowsFor(store: StorageBackend, spaceId: string, accounts: readonly AccountRow[], spaceRows: () => Promise<TransactionRow[]>): Promise<TransactionRow[]> {
  const manual = accounts.filter((a) => a.source === 'manual');
  if (manual.length === 0) return [];
  return manual.some((a) => a.spaceId !== spaceId) ? store.allRows('transaction') : spaceRows();
}

/** a hand-kept account as it stands: its opening plus its own rows, never the stored total */
export async function withManualBalance<A extends AccountRow>(store: StorageBackend, account: A): Promise<A> {
  if (account.source !== 'manual') return account;
  const rows = await manualRowsFor(store, account.spaceId, [account], () => store.bySpace('transaction', account.spaceId));
  return { ...account, balanceCents: shownBalanceCents(account, rows) };
}

// #547: entries change the balance only inside this space: bank number + counting entries, in the join, never stored
async function withEntries(store: StorageBackend, account: SpaceAccount, entries: readonly TransactionRow[]): Promise<SpaceAccount> {
  if (account.source === 'manual') return account;
  let cents = 0;
  for (const entry of entries) {
    if (entry.accountId !== account.id || !inAccountCurrency(account, entry)) continue;
    const linked = entry.bankTxId ? await store.get('transaction', entry.bankTxId) : undefined;
    // a link to a row that is gone is no link
    if (countsInBalance(entry, account, linked?.deleted === 0 ? linked : null)) cents += entry.amountCents;
  }
  return cents === 0 ? account : { ...account, balanceCents: account.balanceCents + cents, bankBalanceCents: account.balanceCents, entriesCents: cents };
}

/** own in-space accounts + attached feed accounts, with the attachment's type (#152) and name (#239) opinions applied */
export async function visibleAccounts(store: StorageBackend, spaceId: string): Promise<SpaceAccount[]> {
  const [own, links] = await Promise.all([store.bySpace('account', spaceId), spaceAccountLinks(store, spaceId)]);
  const out: SpaceAccount[] = own.filter((a) => a.deleted === 0);
  const folds = await accountFolds(store, links);
  for (const link of links) {
    const account = await store.get('account', link.accountId);
    // a merged account is the staying one's history here: its link only lets the space read it
    if (account?.deleted === 0 && !folds.has(account.id)) {
      out.push({ ...account, name: link.displayName || account.name, type: linkEffectiveType(link, account), link });
    }
  }
  const spaceRows = await store.bySpace('transaction', spaceId);
  const manualRows = await manualRowsFor(store, spaceId, out, async () => spaceRows);
  const shown = manualRows.length === 0 ? out : out.map((account) => ({ ...account, balanceCents: shownBalanceCents(account, manualRows) }));
  const entries = spaceRows.filter((row) => row.deleted === 0 && row.inBalance === 1 && !!row.enteredAt);
  if (entries.length === 0) return shown;
  return Promise.all(shown.map((account) => withEntries(store, account, entries)));
}

/** #857: the type of an account as a space reads it that does not show it. A bank or statement account carries none of its
 *  own (#152), so the word of a space that does show it stands; "funding" is that space's use of it, not what it is */
export function otherSpacesType(account: AccountRow, links: readonly AccountLinkRow[]): AccountType {
  if (account.source === 'manual') return account.type;
  const words = links.filter((link) => link.deleted === 0 && link.accountId === account.id && !!link.type && link.type !== 'funding');
  const first = words.reduce<AccountLinkRow | undefined>((best, link) => (best && best.id < link.id ? best : link), undefined);
  return partyTypeOf(account) ?? first?.type ?? account.type;
}

/** #545: visibleAccounts' name and type for an attached account; a row the space does not attach keeps its own */
export async function asSpaceAccount(
  store: StorageBackend,
  spaceId: string,
  account: AccountRow | undefined,
): Promise<SpaceAccount | undefined> {
  if (!account) return account;
  const shown = await withManualBalance(store, account);
  if (account.spaceId === spaceId) return shown;
  const link = (await spaceAccountLinks(store, spaceId)).find((l) => l.accountId === account.id);
  if (link) return { ...shown, name: link.displayName || account.name, type: linkEffectiveType(link, account), link };
  return { ...shown, type: otherSpacesType(account, await store.allRows('accountLink')), outside: true };
}

export type TxTransformFields = Partial<
  Pick<
    TxMetaRow,
    | 'catId'
    | 'needsReview'
    | 'notes'
    | 'titleOverride'
    | 'cats'
    | 'splits'
    | 'reimbursements'
    | 'linkedAccountId'
    | 'transferPeerId'
    | 'recurringId'
    | 'eventId'
    | 'loanCounted'
    | 'splitRef'
    | 'autoFill'
    | 'carriedFrom'
    | 'carryBefore'
  >
>;

type TransformTx = Pick<SpaceTx, 'id' | 'spaceId' | 'feedSpaceId' | 'needsReview'> &
  Partial<Pick<SpaceTx, 'amountCents' | 'date' | 'linkedAccountId' | 'transferPeerId' | 'loanCounted'>>;

/** one merged view field: the overlay owns it on feed rows, the row itself on own rows */
const mergedField = <K extends 'linkedAccountId' | 'transferPeerId' | 'loanCounted' | 'reimbursements'>(
  feed: boolean,
  raw: TransactionRow,
  meta: TxMetaRow | undefined,
  key: K,
): TransactionRow[K] => (feed ? (meta?.[key] as TransactionRow[K]) : raw[key]);

async function storedRowLink(repo: Repo, tx: TransformTx): Promise<Pick<TransactionRow, 'linkedAccountId' | 'transferPeerId'>> {
  const raw = await repo.store.get('transaction', tx.id);
  if (!raw) return {};
  const feed = !!tx.feedSpaceId;
  const meta = feed ? await repo.store.get('txMeta', txMetaId(tx.spaceId, tx.id)) : undefined;
  return { linkedAccountId: mergedField(feed, raw, meta, 'linkedAccountId'), transferPeerId: mergedField(feed, raw, meta, 'transferPeerId') };
}

// planned off fresh merged state: the caller's snapshot may hold a stale transferPeerId or miss a just-written loanCounted
// a loanCounted in the SAME write gates this link's mint (match sheet's count-it-in chip): fields overlay the stored value.
// Only the account on the other side moves a leg: a reimbursement never changes a balance, so it leaves the leg alone
async function planLinkChange(
  repo: Repo,
  tx: TransformTx,
  fields: TxTransformFields,
): Promise<{ sourceFields: object; execute: (repo: Repo) => Promise<void> } | null> {
  const raw = await repo.store.get('transaction', tx.id);
  if (!raw) return null;
  const feed = !!tx.feedSpaceId;
  const meta = feed ? await repo.store.get('txMeta', txMetaId(tx.spaceId, tx.id)) : undefined;
  const from = mergedField(feed, raw, meta, 'linkedAccountId') ?? undefined;
  const peerId = mergedField(feed, raw, meta, 'transferPeerId') ?? undefined;
  const loanCounted = Object.hasOwn(fields, 'loanCounted') ? fields.loanCounted : mergedField(feed, raw, meta, 'loanCounted');
  const rates = await legRates(repo.store);
  return planMirrorChange(
    repo.store,
    {
      id: tx.id,
      spaceId: tx.spaceId,
      accountId: raw.accountId,
      amountCents: raw.amountCents,
      date: raw.date,
      time: raw.time,
      currency: raw.currency,
      merchant: raw.merchant,
      rates,
      ...(loanCounted === 1 ? { loanCounted: 1 as const } : {}),
    },
    from,
    fields.linkedAccountId ?? undefined,
    peerId,
    Object.hasOwn(fields, 'transferPeerId') ? (fields.transferPeerId ?? null) : undefined,
  ).catch(() => null);
}

// part-level mirror plans: a part gaining, moving or losing its counterparty mints or retires its own counter leg
// keyed on row+part identity so it survives sibling edits; a linked part's amount change resizes it (#228)
async function planPartLinkChanges(
  repo: Repo,
  tx: TransformTx,
  fields: TxTransformFields,
): Promise<{ splits: TxTransformFields['splits']; plans: Array<{ execute: (repo: Repo) => Promise<void> }> } | null> {
  // clearing the parts retires their legs here; one retired before (a carry put back) is found gone and left alone
  const clearing = fields.splits === null;
  const nextParts = clearing ? [] : fields.splits;
  if (!nextParts) return null;
  const raw = await repo.store.get('transaction', tx.id);
  if (!raw) return null;
  const feed = !!tx.feedSpaceId;
  const meta = feed ? await repo.store.get('txMeta', txMetaId(tx.spaceId, tx.id)) : undefined;
  const prevParts = (feed ? meta?.splits : raw.splits) ?? [];
  const prevById = new Map(prevParts.filter((p) => p.id).map((p) => [p.id!, p]));
  const sign = raw.amountCents < 0 ? -1 : 1;
  const plans: Array<{ execute: (repo: Repo) => Promise<void> }> = [];
  const adjusted = [...nextParts];
  const rates = await legRates(repo.store);

  const planFor: PartPlanner = async (partId, magnitude, prevLinked, nextLinked, currentPeer, incomingPeer) =>
    planMirrorChange(
      repo.store,
      {
        id: partMirrorSourceId(tx.id, partId),
        spaceId: tx.spaceId,
        accountId: raw.accountId,
        amountCents: sign * Math.abs(magnitude),
        date: raw.date,
        time: raw.time,
        currency: raw.currency,
        merchant: raw.merchant,
        rates,
      },
      prevLinked,
      nextLinked,
      currentPeer,
      incomingPeer,
    ).catch(() => null);
  // munni's own entry for the part, on the account it named before or the one it names now
  const ownsPeer: OwnsPartPeer = (part, prev) =>
    [prev?.linkedAccountId, part.linkedAccountId].some((accountId) => isOwnMint(part.transferPeerId, partMirrorSourceId(tx.id, part.id!), accountId));

  await diffPartPlans(nextParts, prevById, planFor, ownsPeer, adjusted, plans);
  if (clearing) return plans.length ? { splits: fields.splits, plans } : null;
  return plans.length || adjusted.some((p, i) => p !== nextParts[i]) ? { splits: adjusted, plans } : null;
}

type PartPlanner = (
  partId: string,
  magnitude: number,
  prevLinked?: string,
  nextLinked?: string,
  currentPeer?: string,
  incomingPeer?: string,
) => Promise<{ sourceFields: { transferPeerId?: string | null }; execute: (repo: Repo) => Promise<void> } | null>;

type PartRow = NonNullable<TxTransformFields['splits']>[number];
type OwnsPartPeer = (part: PartRow, prev: PartRow | undefined) => boolean;
type MirrorExec = { execute: (repo: Repo) => Promise<void> };

// a part arriving with a FOREIGN transferPeerId (the fold's relocated pick-existing link, #228) is a picked real row:
// it rides through and nothing is minted
async function planOnePartDiff(
  part: PartRow,
  prev: PartRow | undefined,
  planFor: PartPlanner,
  ownsPeer: OwnsPartPeer,
): Promise<{ adjusted: PartRow; plans: MirrorExec[] }> {
  const plans: MirrorExec[] = [];
  let out = part;
  const linkMoved = (prev?.linkedAccountId ?? undefined) !== (part.linkedAccountId ?? undefined);
  const magnitudeMoved = !!prev && !!part.linkedAccountId && prev.amountCents !== part.amountCents;
  if (linkMoved || magnitudeMoved) {
    const incoming =
      linkMoved && part.transferPeerId && !ownsPeer(part, prev) ? part.transferPeerId : undefined;
    const plan = await planFor(part.id!, part.amountCents, prev?.linkedAccountId, part.linkedAccountId, prev?.transferPeerId, incoming);
    if (plan) {
      if (!incoming && Object.hasOwn(plan.sourceFields, 'transferPeerId')) {
        out = { ...out, transferPeerId: (plan.sourceFields.transferPeerId ?? undefined) as string | undefined };
      }
      plans.push(plan);
    }
  }
  return { adjusted: out, plans };
}

async function diffPartPlans(
  nextParts: NonNullable<TxTransformFields['splits']>,
  prevById: Map<string, PartRow>,
  planFor: PartPlanner,
  ownsPeer: OwnsPartPeer,
  adjusted: NonNullable<TxTransformFields['splits']>,
  plans: MirrorExec[],
): Promise<void> {
  for (const [index, part] of nextParts.entries()) {
    if (!part.id) continue;
    const prev = prevById.get(part.id);
    prevById.delete(part.id);
    const diff = await planOnePartDiff(part, prev, planFor, ownsPeer);
    adjusted[index] = diff.adjusted;
    plans.push(...diff.plans);
  }
  for (const gone of prevById.values()) {
    if (!gone.id) continue;
    if (gone.linkedAccountId) {
      const plan = await planFor(gone.id, gone.amountCents, gone.linkedAccountId, undefined, gone.transferPeerId);
      if (plan) plans.push(plan);
    }
  }
}

// single write path for transformation edits: feed rows get their overlay (deterministic id), own rows write in place
// mirror minting lives here: every linkedAccountId writer mints or retires the manual counter leg once, per row and per part
export async function writeTxTransform(repo: Repo, tx: TransformTx, given: TxTransformFields): Promise<void> {
  // judged off the stored row: the caller's snapshot may miss a link another device wrote
  const fields = given.splits?.length ? containerLinkFields(given, await storedRowLink(repo, tx)) : given;
  const plan = Object.hasOwn(fields, 'linkedAccountId') ? await planLinkChange(repo, tx, fields) : null;
  const partPlan = Object.hasOwn(fields, 'splits') ? await planPartLinkChanges(repo, tx, fields) : null;
  // a pick-existing peer in `fields` outranks the plan's own idea
  let write: TxTransformFields =
    plan && !Object.hasOwn(fields, 'transferPeerId') ? { ...fields, ...(plan.sourceFields as TxTransformFields) } : fields;
  if (partPlan) write = { ...write, splits: partPlan.splits };

  // the link and the leg it mints stand or fall together: a payment never names a leg that is not there
  await repo.together(async (set) => {
    if (!tx.feedSpaceId) {
      await set.upsert('transaction', tx.spaceId, tx.id, write);
    } else {
      const metaId = txMetaId(tx.spaceId, tx.id);
      // only a first write brings the caller's review flag along: a row read before a review would put it back in review
      const live = (await set.store.get('txMeta', metaId))?.deleted === 0;
      await set.upsert('txMeta', tx.spaceId, metaId, {
        txId: tx.id,
        ...(live ? {} : { needsReview: tx.needsReview }),
        ...write,
      });
    }
    if (plan) await plan.execute(set);
    for (const p of partPlan?.plans ?? []) await p.execute(set);
  });
}

