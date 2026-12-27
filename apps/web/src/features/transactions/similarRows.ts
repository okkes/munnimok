import type { SpaceTx, useTxTransform } from '@/application/transactions';
import type { AccountRow, TxSplit, TxSplitCat } from '@/db/types';
import { REIMBURSED_ID, specialCatType } from '@/domain/categories';
import { merchantKey } from '@/domain/merchantKey';
import { primaryCatId } from '@/domain/splits';
import { scaleCatsTo, scaleSplitsTo } from '@/domain/txSlices';
import { accountStamp } from '@/domain/txType';
import { txTitle } from '@/lib/text';

// a decision is sign-bound, as in the review deck: what was chosen for a refund is no answer for a purchase at the
// same shop. A title is the shop's name either way
export const similarTo = (allTxs: SpaceTx[] | undefined, tx: SpaceTx, differs: (item: SpaceTx) => boolean, anySign = false): SpaceTx[] =>
  (allTxs ?? []).filter(
    (item) =>
      item.id !== tx.id &&
      merchantKey(item.merchant) === merchantKey(tx.merchant) &&
      (anySign || Math.sign(item.amountCents) === Math.sign(tx.amountCents)) &&
      differs(item),
  );

export const isMultiPartRow = (item: Pick<SpaceTx, 'splits'>): boolean =>
  (item.splits ?? []).filter((s) => s.catId !== REIMBURSED_ID).length > 1;

type Ledgers = readonly Pick<AccountRow, 'id' | 'type'>[] | undefined;

/** a movement reads from its own ledger: "Set aside from checking" on a pot says nothing about a row on the checking
 *  account itself, nor about one on a loan */
export const takesMovement = (item: SpaceTx, tx: SpaceTx, filed: { catId?: string; linkedAccountId?: string }, accounts: Ledgers): boolean => {
  if (!filed.linkedAccountId && !specialCatType(filed.catId)) return true;
  const stampOf = (accountId: string) => accountStamp(accounts?.find((a) => a.id === accountId)?.type);
  return item.accountId !== filed.linkedAccountId && stampOf(item.accountId) === stampOf(tx.accountId);
};

export const catBulkTargets = (
  allTxs: SpaceTx[] | undefined,
  tx: SpaceTx,
  offer: { catId: string; link?: { accountId: string } } | null,
  accounts: Ledgers,
): SpaceTx[] =>
  // a sibling with its own category spread made a deliberate decision: single-category bulk never overwrites it (#211)
  offer
    ? similarTo(
        allTxs,
        tx,
        (item) =>
          !isMultiPartRow(item) &&
          !item.cats?.length &&
          item.catId !== offer.catId &&
          takesMovement(item, tx, { catId: offer.catId, linkedAccountId: offer.link?.accountId }, accounts),
      )
    : [];
// a fresh split copies onto same-merchant splitless siblings; exact euros reach only the same amount,
// a percentage split scales to any (#141)
export const splitBulkTargets = (allTxs: SpaceTx[] | undefined, tx: SpaceTx, source: readonly TxSplit[]): SpaceTx[] => {
  const pctSplit = source.some((s) => s.pct != null);
  const totalCents = source.reduce((sum, s) => sum + Math.abs(s.amountCents), 0);
  return similarTo(
    allTxs,
    tx,
    (item) => (item.splits ?? []).length === 0 && !item.cats?.length && (pctSplit || Math.abs(item.amountCents) === totalCents),
  );
};

/** #814: money from the same sender that pays nothing back yet, oldest first: what a link made on one of them is
 *  offered for. A payment offers nothing: every other purchase at the same shop would come up */
export const linkWalkTargets = (allTxs: SpaceTx[] | undefined, tx: SpaceTx): SpaceTx[] => {
  if (tx.amountCents <= 0) return [];
  const paying = new Set((allTxs ?? []).flatMap((row) => (row.reimbursements ?? []).map((link) => link.txId)));
  return similarTo(allTxs, tx, (item) => !isMultiPartRow(item) && !paying.has(item.id)).sort((a, b) => a.date.localeCompare(b.date));
};

export const catsBulkTargets = (allTxs: SpaceTx[] | undefined, tx: SpaceTx, entries: readonly TxSplitCat[]): SpaceTx[] => {
  const pctSpread = entries.every((e) => e.pct != null);
  const totalCents = entries.reduce((sum, e) => sum + e.amountCents, 0);
  return similarTo(
    allTxs,
    tx,
    (item) => (item.splits ?? []).length === 0 && !item.cats?.length && (pctSpread || Math.abs(item.amountCents) === totalCents),
  );
};

export async function writeCatsBulk(
  transform: ReturnType<typeof useTxTransform>,
  entries: readonly TxSplitCat[],
  picked: readonly SpaceTx[],
): Promise<number> {
  let n = 0;
  for (const item of picked) {
    const scaled = scaleCatsTo(entries as NonNullable<TxSplit['cats']>, Math.abs(item.amountCents));
    if (!scaled || scaled.length < 2) continue;
    const primary = scaled.reduce((best, e) => (e.amountCents > best.amountCents ? e : best), scaled[0]);
    // #814: a spread means regular categories: the row lets its account go, as the payment the spread was made on does
    const counter = item.linkedAccountId ? { linkedAccountId: null as never } : {};
    await transform(item, { cats: scaled, catId: primary.catId, needsReview: 0, ...counter }, null);
    n++;
  }
  return n;
}

/** scaleSplitsTo drops per-transaction stories */
export async function writeSplitBulk(
  transform: ReturnType<typeof useTxTransform>,
  mintId: () => string,
  source: readonly TxSplit[],
  picked: readonly SpaceTx[],
): Promise<number> {
  let n = 0;
  for (const item of picked) {
    const scaled = scaleSplitsTo(source, Math.abs(item.amountCents), mintId);
    if (scaled.length < 2) continue;
    // one history line for the whole batch (caller logs); the explicit cats null version-stamps the container (#211)
    await transform(item, { splits: scaled, catId: primaryCatId(scaled) ?? item.catId, cats: null as never, needsReview: 0 }, null);
    n++;
  }
  return n;
}
export const titleBulkTargets = (
  allTxs: SpaceTx[] | undefined,
  tx: SpaceTx,
  bulk: { title: string } | null,
): SpaceTx[] => (bulk ? similarTo(allTxs, tx, (item) => txTitle(item) !== bulk.title, true) : []);
