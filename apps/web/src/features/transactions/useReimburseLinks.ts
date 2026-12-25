import type { SpaceTx, TxTransformFields } from '@/application/transactions';
import { logActivity } from '@/application/activity';
import { useData } from '@/app/data';
import { writeTxTransform } from '@/db/joined';
import type { Repo } from '@/db/repo';
import { txTitle } from '@/lib/text';
import { useLang } from '@/i18n';
import {
  clampLinkSides,
  confirmedLink,
  currencyIndex,
  givenCents,
  isReimbContainer,
  linkCreditCents,
  linkExpenseCents,
  mergedLink,
  openCentsOf,
  reimbCentsByPart,
  reimbSettleFields,
  reimbursedCentsOf,
  sameLinkKey,
  withLink,
} from '@/domain/reimbursement';
import type { CurrencyOf } from '@/domain/reimbursement';
import { creditGiveableCents } from '@/domain/reimburseMatch';
import type { ReimbursementFx, TxReimbursement } from '@/db/types';
import { REIMBURSED_ID, UNCATEGORIZED_ID } from '@/domain/categories';
import { catName, useCategories } from '@/features/categories/useCategories';

export interface LinkEntry {
  expense: SpaceTx;
  credit: SpaceTx;
  /** the expense's side, in the expense's currency */
  cents: number;
  /** the credit's side, in the credit's currency: the same number when the two payments share a currency */
  creditCents: number;
  /** present when a rate worked one side out */
  fx: ReimbursementFx | null;
  partId?: string;
  creditPartId?: string;
}

interface LinkWrite {
  tx: SpaceTx;
  fields: TxTransformFields;
  activity: string | null;
}

/** what the credit side of a set of links holds once each is read in the credit's currency */
interface GivenView {
  total: number;
  byPart: (splits: SpaceTx['splits']) => Map<string, number>;
}

const oneCurrency = (a: SpaceTx, b: SpaceTx): boolean => a.currency.trim().toUpperCase() === b.currency.trim().toUpperCase();

/** the one place links are written, so MERGE semantics and the gross invariant cannot drift;
 *  a credit paying several expenses settles once, after the expenses' links */
export function useReimburseLinks(allTxs: SpaceTx[] | undefined) {
  const { spaceId, repo } = useData();
  const cats = useCategories();
  const { t } = useLang();
  const nameOf = (id: string) => catName(cats.byId(id), t);
  const currencyOf: CurrencyOf = currencyIndex(allTxs ?? []);

  // settlement keeps the GROSS slices and moves the settled value into an explicit `reimbursed` slice on both sides;
  // a container's settle lives in the linked part's own `cats`, never a pseudo-part in `splits` (#228)
  const expensePatch = (expense: SpaceTx, newLinks: TxReimbursement[], known: CurrencyOf) => {
    const next = { ...expense, reimbursements: newLinks };
    const sideOf = (link: TxReimbursement) => linkExpenseCents(link, { expenseCurrency: expense.currency, creditCurrency: link.creditCurrency ?? known(link.txId) }) ?? 0;
    return {
      reimbursements: newLinks,
      ...(reimbSettleFields(expense, reimbursedCentsOf(next, known), reimbCentsByPart(newLinks, 'partId', expense.splits, sideOf), nameOf) as Record<string, never>),
    };
  };

  /** the expenses in `nextLinks` are read in their NEXT state: both sides write in one gesture,
   *  so the live snapshot is a beat behind */
  const givenView = (credit: SpaceTx, nextLinks: ReadonlyMap<string, TxReimbursement[]>, expenses: ReadonlyMap<string, SpaceTx>): GivenView => {
    const rows = allTxs ?? [];
    const known = new Set(rows.map((row) => row.id));
    // an expense written in this very gesture (the add screen's, #348) is not among the rows yet
    const unseen = [...nextLinks].filter(([id]) => !known.has(id)).map(([id]) => ({ row: expenses.get(id), links: nextLinks.get(id) ?? [] }));
    const sides = [...rows.map((row) => ({ row, links: nextLinks.get(row.id) ?? row.reimbursements ?? [] })), ...unseen].flatMap(({ row, links }) =>
      links
        .filter((link) => link.txId === credit.id)
        .map((link) => ({ link, cents: linkCreditCents(link, { expenseCurrency: row?.currency ?? credit.currency, creditCurrency: credit.currency }) ?? 0 })),
    );
    const centsOf = new Map(sides.map((side) => [side.link, side.cents]));
    return {
      total: sides.reduce((sum, side) => sum + side.cents, 0),
      byPart: (splits) => reimbCentsByPart(sides.map((side) => side.link), 'creditPartId', splits, (link) => centsOf.get(link) ?? 0),
    };
  };

  // a linked credit self-files as Reimbursed unless the user picked a category;
  // a split credit never does: its parts own theirs
  const creditPatch = (credit: SpaceTx, view: GivenView) => {
    const selfFiles =
      !isReimbContainer(credit) &&
      (!credit.catId || credit.catId === UNCATEGORIZED_ID || credit.needsReview === 1) &&
      view.total > 0;
    const catId = selfFiles ? REIMBURSED_ID : credit.catId;
    const settled = reimbSettleFields({ ...credit, catId }, view.total, view.byPart(credit.splits), nameOf);
    return {
      ...(settled as Record<string, never>),
      // what is left over names the row, as the start-up pass has it: another answer here is rewritten at the next start
      ...(selfFiles ? { catId: settled.catId ?? catId, needsReview: 0 as const } : {}),
    };
  };

  /** open value capped by the received-reimbursement earmark, net of the settle, in the credit's own currency */
  const giveableCents = (credit: SpaceTx): number => creditGiveableCents(credit, givenCents(allTxs ?? [], credit.id));

  /** the link an entry adds, each side held to what its payment can still take */
  const entryLink = (entry: LinkEntry, current: TxReimbursement[], spent: number): TxReimbursement | null => {
    const same = oneCurrency(entry.expense, entry.credit);
    const room = { expenseCents: openCentsOf({ ...entry.expense, reimbursements: current }, currencyOf), creditCents: giveableCents(entry.credit) - spent };
    const sides = clampLinkSides({ expenseCents: entry.cents, creditCents: same ? entry.cents : entry.creditCents }, room, same);
    if (sides.expenseCents <= 0) return null;
    const twoSided = same ? {} : { creditCents: sides.creditCents, creditCurrency: entry.credit.currency, ...(entry.fx ? { fx: entry.fx } : {}) };
    return { txId: entry.credit.id, amountCents: sides.expenseCents, partId: entry.partId, creditPartId: entry.creditPartId, ...twoSided };
  };

  /** merges into any existing link of the pair; expenses' next links first,
   *  as a credit's capacity shrinks with each entry it funds */
  const linkWrites = (entries: readonly LinkEntry[]): LinkWrite[] => {
    const nextLinks = new Map<string, TxReimbursement[]>();
    const expenses = new Map<string, SpaceTx>();
    const credits = new Map<string, SpaceTx>();
    const givenInGesture = new Map<string, number>();
    for (const entry of entries) {
      const current = nextLinks.get(entry.expense.id) ?? entry.expense.reimbursements ?? [];
      const spent = givenInGesture.get(entry.credit.id) ?? 0;
      const next = entryLink(entry, current, spent);
      if (!next) continue;
      const ends = { expenseCurrency: entry.expense.currency, creditCurrency: entry.credit.currency };
      const prev = current.find((r) => sameLinkKey(r, next));
      nextLinks.set(entry.expense.id, withLink(current, mergedLink(prev, next, ends)));
      expenses.set(entry.expense.id, entry.expense);
      credits.set(entry.credit.id, entry.credit);
      givenInGesture.set(entry.credit.id, spent + (linkCreditCents(next, ends) ?? 0));
    }
    const known: CurrencyOf = (id) => credits.get(id)?.currency ?? currencyOf(id);
    return [
      ...[...nextLinks].map(([id, links]) => ({ tx: expenses.get(id)!, fields: expensePatch(expenses.get(id)!, links, known), activity: 'reimburse' })),
      // one line per gesture, not per side: the credits' writes stay quiet
      ...[...credits.values()].map((credit) => ({ tx: credit, fields: creditPatch(credit, givenView(credit, nextLinks, expenses)), activity: null })),
    ];
  };

  const writeAll = async (set: Repo, writes: readonly LinkWrite[]): Promise<void> => {
    for (const write of writes) {
      await writeTxTransform(set, write.tx, write.fields);
      if (write.activity) await logActivity(set.store, set, spaceId, write.activity, txTitle(write.tx));
    }
  };

  /** the same links, written through the set the caller holds: they stand or fall with what else it writes */
  const linkManyIn = (set: Repo, entries: readonly LinkEntry[]): Promise<void> => writeAll(set, linkWrites(entries));

  /** both sides of every link stand or fall together */
  const linkMany = (entries: readonly LinkEntry[]): Promise<void> => repo.atomic((set) => linkManyIn(set, entries));

  /** severs the WHOLE pair, part-targeted links included (#126) */
  const unlink = (expense: SpaceTx, credit: SpaceTx): Promise<void> => {
    const nextLinks = (expense.reimbursements ?? []).filter((r) => r.txId !== credit.id);
    const writes: LinkWrite[] = [
      { tx: expense, fields: expensePatch(expense, nextLinks, currencyOf), activity: 'reimburse' },
      { tx: credit, fields: creditPatch(credit, givenView(credit, new Map([[expense.id, nextLinks]]), new Map([[expense.id, expense]]))), activity: null },
    ];
    return repo.atomic((set) => writeAll(set, writes));
  };

  /** the person accepts the figures a rate worked out for a pair: its links keep their amounts and lose the estimate mark */
  const confirmLinks = (expense: SpaceTx, creditId: string): Promise<void> => {
    const nextLinks = (expense.reimbursements ?? []).map((r) => (r.txId === creditId ? confirmedLink(r) : r));
    return repo.atomic((set) => writeAll(set, [{ tx: expense, fields: { reimbursements: nextLinks }, activity: 'reimburse' }]));
  };

  return { linkMany, linkManyIn, unlink, confirmLinks, giveableCents };
}
