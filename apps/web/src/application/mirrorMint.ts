import { autoSubFor, stampMovementSub } from '@/domain/categories';
import { isOwnMint, legacyMintId, mintId } from '@/domain/feedIds';
import { accountStamp, movementCatFor } from '@/domain/txType';
import { suggestCounter } from '@/domain/counterAmount';
import { convertMinor, namedCurrency } from '@/domain/currency';
import { canCountInBalance } from '@/domain/entryMatch';
import type { RateBook } from '@/domain/fx';
import { localIsoDay } from '@/domain/periods';
import { FOLD_DEPTH, asSpaceAccount } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow, ReimbursementFx, TransactionRow } from '@/db/types';
import { storedRateBook } from './storedRates';

// mint-on-link: linking a MANUAL account as counterparty mints the mirror row on it; the account's balance reads the
// leg like any of its rows, so nothing else is written. A bank-fed counterpart gets one only when the person asks for it:
// its real row arrives and the pair matcher links it, or it merges with the entry made by hand (entryLink.ts). The
// entry's id is derived from the payment and the account (mintId), so devices converge on one entry via LWW and two
// spaces that name different accounts never share one.

export interface MirrorSource {
  id: string;
  /** the space the payment is read in: a leg is only ever made on an account of that space */
  spaceId: string;
  accountId: string;
  amountCents: number;
  date: string;
  time?: string;
  currency: string;
  merchant: string;
  loanCounted?: 1;
  /** where a leg on an account kept in another currency finds its rate, at the payment's own date */
  rates: RateBook;
  /** the amount the person typed for that account's side, in its currency: kept as typed, no rate asked */
  counterCents?: number;
}

/** a book that knows no rate: what taking a leg away reads, since it sizes nothing */
export const NO_RATES: RateBook = { between: () => null };

/** the rates this device keeps, nothing asked of the server: what a write planned off the database reads */
export const legRates = (store: Pick<StorageBackend, 'metaGet' | 'metaPut'>): Promise<RateBook> => storedRateBook(store, localIsoDay());

/** an account that names no currency takes every row as its own, as its balance does */
export const legInOtherCurrency = (account: { currency?: string | null }, paymentCurrency: string): boolean =>
  !!namedCurrency(account.currency) && !!namedCurrency(paymentCurrency) && namedCurrency(account.currency) !== namedCurrency(paymentCurrency);

/** the currency an entry on that account is in */
export const legCurrency = (source: Pick<MirrorSource, 'currency'>, account: { currency: string }): string =>
  legInOtherCurrency(account, source.currency) ? account.currency : source.currency;

/** the leg's amount, and the mark when a rate worked it out */
export interface LegFigure {
  amountCents: number;
  fx: ReimbursementFx | null;
}

/** the payment seen from the other account, in that account's currency: typed, estimated at the payment's date, or
 *  null when neither is known, so no figure is ever assumed */
export function legFigure(
  source: Pick<MirrorSource, 'amountCents' | 'currency' | 'date' | 'rates' | 'counterCents'>,
  account: { currency?: string | null },
): LegFigure | null {
  const mirrorAmount = -source.amountCents;
  if (!legInOtherCurrency(account, source.currency)) return { amountCents: mirrorAmount, fx: null };
  const sign = mirrorAmount < 0 ? -1 : 1;
  if (source.counterCents !== undefined) return { amountCents: sign * Math.abs(source.counterCents), fx: null };
  const suggested = suggestCounter({ cents: Math.abs(mirrorAmount), currency: source.currency }, namedCurrency(account.currency), source.date, source.rates);
  if (!suggested) return null;
  return { amountCents: sign * suggested.cents, fx: { derived: 'amountCents', rate: suggested.rate, on: suggested.on, source: suggested.source } };
}

/** what the leg's own rate makes of the payment's amount; null past a safe integer, where no figure is exact enough */
function atOwnRate(source: MirrorSource, account: AccountRow, rate: string): number | null {
  try {
    return convertMinor(Math.abs(source.amountCents), source.currency, account.currency, 1, rate);
  } catch {
    return null;
  }
}

/** what a payment's edit makes of its leg in another currency: a figure stays and turns with the money, and once the
 *  payment's own amount changed it is no estimate any more: the two amounts say the rate. An estimate of a payment that
 *  only changed its day is worked out again. A leg an older build kept in the payment's currency follows the payment */
function resizedFigure(source: MirrorSource, account: AccountRow, mirror: TransactionRow): LegFigure & { currency: string } {
  const own = { amountCents: -source.amountCents, fx: null, currency: mirror.currency };
  if (!legInOtherCurrency(account, source.currency)) return own;
  const sign = source.amountCents > 0 ? -1 : 1;
  if (source.counterCents !== undefined) return { amountCents: sign * Math.abs(source.counterCents), fx: null, currency: account.currency };
  if (namedCurrency(mirror.currency) !== namedCurrency(account.currency)) return own;
  if (!mirror.fx) return { amountCents: sign * Math.abs(mirror.amountCents), fx: null, currency: mirror.currency };
  const kept = { amountCents: sign * Math.abs(mirror.amountCents), currency: mirror.currency };
  const atRate = atOwnRate(source, account, mirror.fx.rate);
  // the stated rate is rounded, so its figure may lie one unit beside the one it came from
  if (atRate !== null && Math.abs(atRate - Math.abs(mirror.amountCents)) > 1) return { ...kept, fx: null };
  const fresh = legFigure(source, account);
  return fresh ? { ...fresh, currency: mirror.currency } : { ...kept, fx: mirror.fx };
}

const sameMark = (a: ReimbursementFx | null | undefined, b: ReimbursementFx | null): boolean => {
  if (!a || !b) return !a && !b;
  return a.rate === b.rate && a.on === b.on && a.source === b.source;
};

// never a funding pot (#152: funding shows no transactions, a leg would be invisible)
async function counterAccount(store: StorageBackend, accountId: string | undefined): Promise<AccountRow | null> {
  if (!accountId) return null;
  const account = await store.get('account', accountId);
  return account?.deleted !== 0 || account.type === 'funding' ? null : account;
}

/** The account a payment's entry may be made on: a hand-kept one, and one a bank or a statement fills when the person
 *  asked for the entry. #815: an account outside the payment's space is only named, nothing is booked on it from there */
export async function bookableCounter(store: StorageBackend, spaceId: string, accountId: string, asked: boolean): Promise<AccountRow | null> {
  const named = await counterAccount(store, accountId);
  if (!named || (named.source !== 'manual' && !asked)) return null;
  return (await asSpaceAccount(store, spaceId, named))?.outside ? null : named;
}

/** the category a leg is born with: its own account's kind first, else the kind of the account the money came from, as
 *  the leg's space reads that account (#536: an attached account's type) */
async function mintedCatId(store: StorageBackend, account: AccountRow, source: MirrorSource, mirrorAmount: number) {
  const stamp = accountStamp(account.type);
  const sourceType = (await asSpaceAccount(store, account.spaceId, await store.get('account', source.accountId)))?.type;
  return (
    (stamp ? stampMovementSub(stamp, mirrorAmount) : undefined) ??
    (sourceType ? movementCatFor(sourceType, mirrorAmount) : autoSubFor('transfer', mirrorAmount))
  );
}

/** what an entry on a bank or statement account carries besides (#547): when it was typed, and whether it counts on top
 *  of the bank's balance */
const bankEntryFields = (account: AccountRow, date: string) => ({
  enteredAt: new Date().toISOString(),
  inBalance: canCountInBalance(date, account) ? (1 as const) : (0 as const),
});

/** the leg is the payment seen from the other account: what the payment's edit changed, the leg takes over */
export async function planResizeStep(
  store: StorageBackend,
  source: MirrorSource,
  linkedId: string,
  mid: string,
): Promise<((repo: Repo) => Promise<void>) | null> {
  const account = await counterAccount(store, linkedId);
  const mirror = await store.get('transaction', mid);
  // behind a bank's own row the entry is history: that row is the other side now
  if (!account || mirror?.deleted !== 0 || mirror.bankTxId || !(await standsOn(store, mirror, account.id))) return null;
  const figure = resizedFigure(source, account, mirror);
  const mirrorAmount = figure.amountCents;
  const turned = mirror.amountCents * mirrorAmount < 0;
  // a category somebody gave the leg stays; the one it was born with turns around with the money
  const bornCat = turned && mirror.catId === (await mintedCatId(store, account, source, mirror.amountCents));
  const fields = {
    ...(mirror.amountCents === mirrorAmount ? {} : { amountCents: mirrorAmount }),
    ...(mirror.currency === figure.currency ? {} : { currency: figure.currency }),
    ...(sameMark(mirror.fx, figure.fx) ? {} : { fx: figure.fx }),
    ...(mirror.date === source.date ? {} : { date: source.date }),
    ...(mirror.merchant === source.merchant ? {} : { merchant: source.merchant }),
    ...(mirror.linkedAccountId === source.accountId ? {} : { linkedAccountId: source.accountId }),
    ...(bornCat ? { catId: await mintedCatId(store, account, source, mirrorAmount) } : {}),
    // the bank's balance holds a payment of an earlier day already
    ...(mirror.inBalance === 1 && !canCountInBalance(source.date, account) ? { inBalance: 0 as const } : {}),
  };
  if (Object.keys(fields).length === 0) return null;
  return async (repo) => {
    await repo.upsert('transaction', mirror.spaceId, mid, fields);
  };
}

/** the ids munni's own entry for the payment (or part, by its ref) may have on that account: the one made for the two, the
 *  one from before ids named the account, and one made on an account merged into it since */
export async function mintIdsOn(store: Pick<StorageBackend, 'get' | 'allRows'>, sourceRef: string, accountId: string): Promise<string[]> {
  const merged: string[] = [];
  for (const account of (await store.allRows('account')).filter((one) => !!one.mergedInto)) {
    if (await foldedInto(store, account, accountId)) merged.push(mintId(sourceRef, account.id));
  }
  return [mintId(sourceRef, accountId), legacyMintId(sourceRef), ...merged];
}

/** the row is on the account, or on one merged into it */
async function standsOn(store: Pick<StorageBackend, 'get'>, row: TransactionRow, accountId: string): Promise<boolean> {
  if (row.accountId === accountId) return true;
  const own = await store.get('account', row.accountId);
  return !!own && foldedInto(store, own, accountId);
}

export async function mintOn(
  store: Pick<StorageBackend, 'get' | 'allRows'>,
  sourceRef: string,
  account: { id: string },
): Promise<TransactionRow | null> {
  for (const id of await mintIdsOn(store, sourceRef, account.id)) {
    const row = await store.get('transaction', id);
    if (row?.deleted === 0 && (await standsOn(store, row, account.id))) return row;
  }
  return null;
}

interface MintStep {
  id: string;
  write: (repo: Repo) => Promise<void>;
}

/** the other account gets its leg, unless it takes none or the figure for its side is unknown */
export async function planMintStep(store: StorageBackend, source: MirrorSource, linkedId: string, asked: boolean): Promise<MintStep | null> {
  const account = await bookableCounter(store, source.spaceId, linkedId, asked);
  if (!account) return null;
  const onBank = account.source !== 'manual';
  // as on the form: an entry on a bank account cannot lie in the future
  if (onBank && source.date > localIsoDay()) return null;
  // an account kept in another currency gets no leg while the figure for its side is unknown
  const figure = legFigure(source, account);
  if (!figure) return null;
  // an entry that already stands for the payment on this account (another device made it, or another space that shows
  // the payment) is the one movement there is: adopt it
  const existing = await mintOn(store, source.id, account);
  if (existing) return { id: existing.id, write: async () => undefined };
  const mid = mintId(source.id, account.id);
  const mirrorAmount = figure.amountCents;
  const catId = await mintedCatId(store, account, source, mirrorAmount);
  // a bank account's feed holds what the bank says: an entry typed on it lives in the space it was typed in (#547)
  const home = onBank ? source.spaceId : account.spaceId;
  const write = async (repo: Repo) => {
    await repo.upsert('transaction', home, mid, {
      ...(onBank ? bankEntryFields(account, source.date) : {}),
      accountId: account.id,
      date: source.date,
      ...(source.time ? { time: source.time } : {}),
      amountCents: mirrorAmount,
      currency: legCurrency(source, account),
      ...(figure.fx ? { fx: figure.fx } : {}),
      merchant: source.merchant,
      catId,
      // born reviewed: no bank row, nobody predicted it; the source row is what the deck reviews
      needsReview: 0 as const,
      linkedAccountId: source.accountId,
      transferPeerId: source.id,
      // a payment counted in from before a loan's known balance counts on the loan whatever its date
      ...(source.loanCounted === 1 ? { loanCounted: 1 as const } : {}),
      mintedFor: source.spaceId,
    });
  };
  return { id: mid, write };
}

/** the account's merges lead to the other one: what is on it is that one's history now */
async function foldedInto(store: Pick<StorageBackend, 'get'>, account: AccountRow, stayId: string): Promise<boolean> {
  let next = account.mergedInto ?? undefined;
  for (let step = 0; next && step < FOLD_DEPTH; step++) {
    if (next === stayId) return true;
    next = (await store.get('account', next))?.mergedInto ?? undefined;
  }
  return false;
}

/** munni's own entry for the payment, on the account it named, the one it names now, or one merged into either */
async function ownPeer(store: StorageBackend, sourceId: string, peerId: string | undefined, linked: readonly (string | undefined)[]): Promise<string | undefined> {
  if (!peerId) return undefined;
  if (linked.some((accountId) => isOwnMint(peerId, sourceId, accountId))) return peerId;
  for (const accountId of linked) if (accountId && (await mintIdsOn(store, sourceId, accountId)).includes(peerId)) return peerId;
  return undefined;
}

export interface MirrorPlan {
  sourceFields: { transferPeerId?: string | null };
  execute: (repo: Repo) => Promise<void>;
}

const planOf = (sourceFields: MirrorPlan['sourceFields'], steps: readonly ((repo: Repo) => Promise<void>)[]): MirrorPlan => ({
  sourceFields,
  execute: async (repo) => {
    for (const step of steps) await step(repo);
  },
});

/** what becomes of munni's own entry on the account a payment no longer names: it goes, unless that account was merged
 *  into the one named now. `null`: it was no entry of that account */
async function planLeaveStep(
  store: StorageBackend,
  prevLinkedId: string,
  nextLinkedId: string | undefined,
  ours: string,
): Promise<{ keeps: boolean; step?: (repo: Repo) => Promise<void> } | null> {
  const prevAccount = await counterAccount(store, prevLinkedId);
  const mirror = await store.get('transaction', ours);
  if (!prevAccount) return null;
  const stands = mirror?.deleted === 0 && !mirror.bankTxId;
  if (nextLinkedId && (await foldedInto(store, prevAccount, nextLinkedId))) {
    // one that waits for the bank's own row waits on the staying account from here on
    const waits = stands && !!mirror.enteredAt;
    return { keeps: true, ...(waits ? { step: (repo) => repo.upsert('transaction', mirror.spaceId, ours, { accountId: nextLinkedId }) } : {}) };
  }
  if (!stands || !(await standsOn(store, mirror, prevAccount.id))) return null;
  return { keeps: false, step: (repo) => repo.remove('transaction', mirror.spaceId, ours) };
}

// reads fresh state, never the caller's snapshot (stale-peer lesson); `incomingPeer` = the caller pairs an existing row
export async function planMirrorChange(
  store: StorageBackend,
  source: MirrorSource,
  prevLinkedId: string | undefined,
  nextLinkedId: string | undefined,
  currentPeerId: string | undefined,
  incomingPeer: string | null | undefined,
): Promise<MirrorPlan> {
  const steps: Array<(repo: Repo) => Promise<void>> = [];
  const sourceFields: MirrorPlan['sourceFields'] = {};
  const ours = await ownPeer(store, source.id, currentPeerId, [prevLinkedId, nextLinkedId]);

  // the old link loses OUR mint only: unpairing a picked/bank row is the unpair button's job
  const leave = prevLinkedId && prevLinkedId !== nextLinkedId && ours ? await planLeaveStep(store, prevLinkedId, nextLinkedId, ours) : null;
  if (leave?.step) steps.push(leave.step);
  if (leave?.keeps) return planOf(sourceFields, steps);
  if (leave) sourceFields.transferPeerId = null;

  // same link, new money: only OUR mint moves; a picked/bank peer is a real row
  if (prevLinkedId && prevLinkedId === nextLinkedId && ours) {
    const resize = await planResizeStep(store, source, nextLinkedId, ours);
    if (resize) steps.push(resize);
  }

  // a peer somebody picked, or the bank's own, keeps its place: only a free side or OUR mint takes a new leg.
  // A pointer that was cleared is stored as null, and that side is as free as one that never named a row
  const freeForMint = !currentPeerId || !!ours || sourceFields.transferPeerId === null;
  if (nextLinkedId && nextLinkedId !== prevLinkedId && !incomingPeer && freeForMint) {
    const mint = await planMintStep(store, source, nextLinkedId, false);
    if (mint) {
      steps.push(mint.write);
      sourceFields.transferPeerId = mint.id;
    }
  }

  return planOf(sourceFields, steps);
}

// heal for rows linked before the mint engine existed, or whose mirror was deleted
export async function mintMirrorForExistingLink(
  store: StorageBackend,
  repo: Repo,
  source: MirrorSource,
  linkedAccountId: string | undefined,
  currentPeerId: string | undefined,
): Promise<string | null> {
  if (!linkedAccountId) return null;
  const plan = await planMirrorChange(store, source, undefined, linkedAccountId, currentPeerId, undefined);
  const peer = plan.sourceFields.transferPeerId;
  if (typeof peer !== 'string') return null;
  await plan.execute(repo);
  return peer;
}

// call BEFORE removing the source: the merged row must still be readable
export async function removeMirrorForDeletedSource(
  store: StorageBackend,
  repo: Repo,
  source: Omit<MirrorSource, 'spaceId' | 'rates' | 'counterCents'>,
  linkedAccountId: string | undefined,
): Promise<void> {
  const account = await counterAccount(store, linkedAccountId);
  const held = account ? await mintOn(store, source.id, account) : null;
  if (!held) return;
  // taking a leg away mints nothing, so no space is asked: a leg an earlier build made outside its space goes as well
  const plan = await planMirrorChange(store, { ...source, spaceId: '', rates: NO_RATES }, linkedAccountId, undefined, held.id, undefined);
  await plan.execute(repo);
}
