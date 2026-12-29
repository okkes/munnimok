import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { localDate } from '@/domain/periods';
import { useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { refreshRates, useRateBook } from '@/application/fxBook';
import { useData } from '@/app/data';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { amountPlaceholder, centsToInput, fieldCents, fmtCents } from '@/lib/money';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { cleanBankText } from '@/lib/text';
import { filterTxs } from '@/domain/txFilter';
import { suggestCounter } from '@/domain/counterAmount';
import {
  creditPartGivenCents,
  creditRemainingCents,
  currencyIndex,
  givenCents,
  isReimbContainer,
  linkExpenseCents,
  openCentsOf,
  settledCats,
} from '@/domain/reimbursement';
import type { CurrencyOf } from '@/domain/reimbursement';
import { expenseNeedCents, partOpenCents, suggestCounterparts } from '@/domain/reimburseMatch';
import { catName, useCategories } from '@/features/categories/useCategories';
import { fmtLinkDay } from './ReimburseSection';
import { linkWalkStep, offerLinkWalk } from './linkWalk';
import { useReimburseLinks } from './useReimburseLinks';
import type { LinkEntry } from './useReimburseLinks';
import { AmountInput } from '@/ui/AmountInput';
import { ChoiceMark } from '@/ui/ChoiceMark';
import { CounterAmountField } from '@/ui/CounterAmountField';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { TxRow } from '@/ui/TxRow';
import { TxPartRow } from '@/ui/TxPartRow';
import { SearchField } from '@/ui/SearchField';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { CollapsingSearch, useSearchCollapse } from '@/ui/CollapsingSearch';
import { StackedBar } from '@/ui/charts';
import { JumpToDateButton, useJumpToDate } from '@/ui/JumpToDate';
import { MoreRows, PAGE_ROWS } from '@/ui/MoreRows';
import { REIMBURSED_ID, UNCATEGORIZED_ID } from '@/domain/categories';
import type { ReimbursementFx, TxSplit } from '@/db/types';

/** rows mounted past a jump's target, so there is something to scroll down into */
const JUMP_TAIL = 40;


interface ImpactLine {
  catId: string;
  before: number;
  after: number;
}

interface ImpactSide {
  title: string;
  /** the side's own payment's currency, which its lines are in */
  currency: string;
  lines: ImpactLine[];
}

type NameOf = (catId: string) => string;

/** the preview diffs the real settlement engine (settledCats before vs after), so it shows what save would write (#233) */
function impactLinesFor(
  subject: { amountCents: number; catId?: string; cats?: { catId: string; amountCents: number }[] },
  beforeCents: number,
  afterCents: number,
  nameOf: NameOf,
): ImpactLine[] {
  const before = settledCats(subject, beforeCents, nameOf);
  const after = settledCats(subject, afterCents, nameOf);
  const at = (list: { catId: string; amountCents: number }[], id: string) =>
    list.find((slice) => slice.catId === id)?.amountCents ?? 0;
  const ids = [...new Set([...before, ...after].map((slice) => slice.catId))];
  const order = [...after.filter((slice) => slice.catId !== REIMBURSED_ID).map((slice) => slice.catId), REIMBURSED_ID];
  ids.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return ids
    .map((catId) => ({ catId, before: at(before, catId), after: at(after, catId) }))
    .filter((line) => line.before !== line.after);
}

function expenseImpact(expense: SpaceTx, partId: string | undefined, addCents: number, nameOf: NameOf, currencyOf: CurrencyOf): ImpactSide {
  const part = partId ? (expense.splits ?? []).find((p) => p.id === partId) : undefined;
  const subject = part ? { amountCents: part.amountCents, catId: part.catId, cats: part.cats } : expense;
  const already = (expense.reimbursements ?? [])
    .filter((link) => (part ? link.partId === partId : true))
    .reduce((sum, link) => sum + (linkExpenseCents(link, { expenseCurrency: expense.currency, creditCurrency: link.creditCurrency ?? currencyOf(link.txId) }) ?? 0), 0);
  return { title: cleanBankText(expense.merchant), currency: expense.currency, lines: impactLinesFor(subject, already, already + addCents, nameOf) };
}

function creditImpact(credit: SpaceTx, creditPartId: string | undefined, addCents: number, allTxs: SpaceTx[], nameOf: NameOf): ImpactSide {
  const part = creditPartId ? (credit.splits ?? []).find((p) => p.id === creditPartId) : undefined;
  const given = part && creditPartId ? creditPartGivenCents(allTxs, credit.id, creditPartId) : givenCents(allTxs, credit.id);
  // the credit self-files as Reimbursed exactly like the save would
  const selfFiles = !part && !isReimbContainer(credit) && (!credit.catId || credit.catId === UNCATEGORIZED_ID || credit.needsReview === 1);
  const subject = part ? { amountCents: part.amountCents, catId: part.catId, cats: part.cats } : { ...credit, catId: selfFiles ? REIMBURSED_ID : credit.catId };
  return { title: cleanBankText(credit.merchant), currency: credit.currency, lines: impactLinesFor(subject, given, given + addCents, nameOf) };
}

/** the picked row's own side when its currency is not the anchor's */
interface Counter {
  text: string;
  /** present while the figure is the rate's; typing over it makes it the person's */
  fx: ReimbursementFx | null;
  /** what the picked row can take, in its own currency */
  maxCents: number;
  noRate: boolean;
  typed: boolean;
}

interface Pick {
  key: string;
  row: SpaceTx;
  partId?: string;
  creditPartId?: string;
  /** the pair's honest ceiling - the save refuses more, never shrinks silently (#233) */
  maxCents: number;
  text: string;
  /** null when the picked row shares the anchor's currency: one number serves both sides */
  counter: Counter | null;
}

export interface PickedLink {
  key: string;
  row: SpaceTx;
  partId?: string;
  creditPartId?: string;
  /** the anchor's side, in the anchor's currency */
  cents: number;
  /** the picked row's side, in its own currency: the same number when the two share a currency */
  rowCents: number;
  fx: ReimbursementFx | null;
}

/** the part target lives on the expense side: an expense anchor's own part is the link's partId, the credit part rides
 *  the pick; a credit anchor's own part is the creditPartId (#197) */
export function linkEntriesFor(anchor: SpaceTx, anchorPartId: string | undefined, picks: readonly PickedLink[]): LinkEntry[] {
  const anchorIsExpense = anchor.amountCents < 0;
  return picks.map((pick) =>
    anchorIsExpense
      ? { expense: anchor, credit: pick.row, cents: pick.cents, creditCents: pick.rowCents, fx: pick.fx, partId: anchorPartId, creditPartId: pick.creditPartId }
      : { expense: pick.row, credit: anchor, cents: pick.rowCents, creditCents: pick.cents, fx: pick.fx, partId: pick.partId, creditPartId: anchorPartId },
  );
}

const sameCurrency = (a: string, b: string): boolean => a.trim().toUpperCase() === b.trim().toUpperCase();

/** what was picked and waits to be written: each with its day, as the payment's own page names a link, its amount and an
 *  × to take it out */
export function StagedLinkRows({
  staged,
  currency,
  testIdPrefix,
  indentCls,
  onUnstage,
}: Readonly<{
  staged: readonly PickedLink[];
  currency: string;
  testIdPrefix: string;
  /** lines the name up under the row's own text */
  indentCls: string;
  onUnstage: (key: string) => void;
}>) {
  const { t, lang } = useLang();
  return (
    <>
      {staged.map((link) => (
        <div
          key={link.key}
          className={`flex items-center gap-2 border-t border-line-2 py-1.5 pr-1 text-[13px] text-ink-2 ${indentCls}`}
          data-testid={`${testIdPrefix}-staged-${link.row.id}`}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{cleanBankText(link.row.merchant)}</span>
            <span className="block text-[11px] text-ink-3" data-testid={`${testIdPrefix}-staged-day-${link.row.id}`}>
              {fmtLinkDay(link.row.date, lang)}
            </span>
          </span>
          <span className="m-num shrink-0 text-right">
            {fmtCents(link.cents, currency, lang)}
            {!sameCurrency(link.row.currency, currency) && (
              <span className="block text-[11px] text-ink-3" data-testid={`${testIdPrefix}-staged-own-${link.row.id}`}>
                {fmtCents(link.rowCents, link.row.currency, lang)}
              </span>
            )}
          </span>
          <IconButton
            label={t('txform.reimbUnstage', { name: cleanBankText(link.row.merchant) })}
            testId={`${testIdPrefix}-unstage-${link.row.id}`}
            onClick={() => onUnstage(link.key)}
          >
            <Icon name="close" size={16} color="var(--m-ink-3)" />
          </IconButton>
        </div>
      ))}
    </>
  );
}

const keyOf = (rowId: string, partId?: string, creditPartId?: string): string => `${rowId}|${partId ?? ''}|${creditPartId ?? ''}`;
const amountTestId = (key: string): string => `reimb-amount-${key.split('|').filter(Boolean).join('-')}`;
const counterTestId = (key: string): string => `reimb-counter-${key.split('|').filter(Boolean).join('-')}`;
/** the error slot of a pick's second field */
const counterKey = (key: string): string => `${key}#counter`;
const centsOf = (pick: Pick, currency: string, lang: Lang): number => Math.max(0, fieldCents(pick.text, currency, lang) ?? 0);

const pickColor = (i: number): string => `color-mix(in srgb, var(--m-accent) ${Math.max(35, 100 - i * 18)}%, white)`;

// several picks at once, each prefilled with what the pair can take; the footer previews the category shift
// and links every pick in one gesture
export function ReimburseLinkScreen() {
  const navigate = useNavigate();
  const { txId } = useParams({ strict: false }) as { txId: string };
  // #126 r5: opened from a part page → the link targets that part
  const { part: partId, walk } = useSearch({ strict: false }) as { part?: string; walk?: string };
  const router = useRouter();
  const allTxs = useSpaceTransactions();
  const tx = useMemo(() => allTxs?.find((row) => row.id === txId), [allTxs, txId]);
  const { linkMany } = useReimburseLinks(allTxs);
  const failure = useWriteFailure('reimburse.link');
  // #814: in a run over the matching rows each one takes the screen in turn; the run is one step of history, so back leaves it
  const step = walk === '1' ? linkWalkStep(txId) : null;
  const onward = () => {
    if (step?.nextId) void navigate({ to: '/transactions/$txId/link-reimb', params: { txId: step.nextId }, search: { walk: '1' }, replace: true });
    else router.history.back();
  };
  const link = async (picks: readonly PickedLink[]): Promise<boolean> => {
    if (!tx) return false;
    const saved = await failure.run(() => linkMany(linkEntriesFor(tx, partId, picks)));
    if (!saved) return false;
    if (step) {
      onward();
      return true;
    }
    // money that came in was linked: the rows that match it can be linked next (#814)
    if (!partId && tx.amountCents > 0) offerLinkWalk(tx.id);
    // replace, not back: back from the detail must not resurface a stale picker
    void navigate({ to: '/transactions/$txId', params: { txId }, search: partId ? { part: partId } : {}, replace: true });
    return true;
  };
  return (
    <ReimburseLinkPicker
      // each row of a run starts clean: nothing picked for the row before rides along
      key={txId}
      tx={tx}
      partId={partId}
      allTxs={allTxs}
      onConfirm={link}
      writeFailed={failure.failed}
      {...(step ? { walk: { at: step.at, of: step.of, onSkip: onward }, onBack: () => router.history.back() } : {})}
    />
  );
}

/** also serves a transaction still being typed (#348): nothing is written here, the picks go to the caller */
export function ReimburseLinkPicker({
  tx,
  partId,
  allTxs,
  initial,
  onConfirm,
  onBack = () => window.history.back(),
  writeFailed = false,
  walk,
}: Readonly<{
  tx: SpaceTx | undefined;
  partId?: string;
  allTxs: SpaceTx[] | undefined;
  initial?: readonly Omit<PickedLink, 'row'>[];
  /** false = the write failed: the picks stay for another try */
  onConfirm: (picks: PickedLink[]) => unknown;
  onBack?: () => void;
  /** the host's write of the picks did not land */
  writeFailed?: boolean;
  /** #814: this payment is one of a run of matching rows: where it stands, and the way past it */
  walk?: { at: number; of: number; onSkip: () => void };
}>) {
  const { t, lang } = useLang();
  const { store } = useData();
  const book = useRateBook();
  const { giveableCents } = useReimburseLinks(allTxs);
  const currencyOf = useMemo(() => currencyIndex(allTxs ?? []), [allTxs]);

  const [query, setQuery] = useState('');
  /** starts folded: open, it ate half the screen under the list */
  const [impactOpen, setImpactOpen] = useState(false);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [error, setError] = useState<{ key?: string; text: string } | null>(null);
  const cats = useCategories();

  // the search rides along with the list and comes back on a scroll up (#273)
  const search = useSearchCollapse();

  const anchorIsExpense = (tx?.amountCents ?? 0) < 0;
  const currency = tx?.currency ?? 'EUR';
  const anchorPart = useMemo(() => (tx && partId ? (tx.splits ?? []).find((p) => p.id === partId) : undefined), [tx, partId]);
  const givenOf = (id: string) => givenCents(allTxs ?? [], id);

  // what ONE part of a split credit can still give: its magnitude minus the links naming it,
  // capped by what the credit has left (#197)
  const creditPartOpen = (row: SpaceTx, part: TxSplit): number =>
    Math.min(
      giveableCents(row),
      Math.max(0, Math.abs(part.amountCents) - (part.id ? creditPartGivenCents(allTxs ?? [], row.id, part.id) : 0)),
    );

  // a part anchor answers for itself, not with the container's numbers
  const anchor = useMemo(() => {
    if (!tx) return { capacity: 0, before: 0, open: 0, need: 0 };
    if (anchorIsExpense) {
      const capacity = Math.abs(anchorPart?.amountCents ?? tx.amountCents);
      const open = anchorPart ? partOpenCents(tx, anchorPart) : openCentsOf(tx, currencyOf);
      return { capacity, before: capacity - open, open, need: expenseNeedCents(tx, anchorPart?.id) };
    }
    const capacity = Math.abs(anchorPart?.amountCents ?? tx.amountCents);
    const open = anchorPart ? creditPartOpen(tx, anchorPart) : giveableCents(tx);
    const spent = anchorPart ? Math.abs(anchorPart.amountCents) - open : capacity - creditRemainingCents(tx, givenOf(tx.id));
    return { capacity, before: Math.max(0, spent), open, need: open };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tx, anchorIsExpense, anchorPart, allTxs]);

  const candidates = useMemo(() => {
    if (!tx) return [];
    const pool = (allTxs ?? []).filter((row) => row.id !== tx.id);
    return anchorIsExpense
      ? pool.filter((row) => row.amountCents > 0 && creditRemainingCents(row, givenOf(row.id)) > 0)
      : pool.filter((row) => row.amountCents < 0 && openCentsOf(row, currencyOf) > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allTxs, tx?.id, anchorIsExpense]);

  const suggested = useMemo(
    () => (tx ? suggestCounterparts(tx, candidates, givenOf, anchorPart?.id) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tx, candidates, anchorPart?.id],
  );
  const suggestedIds = useMemo(() => new Set(suggested.map((s) => s.tx.id)), [suggested]);

  // paged as it scrolls: a cap of 100 left an older day out of reach (#502)
  const listed = useMemo(() => {
    const matched = filterTxs(candidates, { query });
    return [...matched].sort((a, b) => b.date.localeCompare(a.date));
  }, [candidates, query]);
  const [shownRows, setShownRows] = useState(PAGE_ROWS);
  const showMore = useCallback(() => setShownRows((n) => n + PAGE_ROWS), []);
  const { scrollerRef, jump, jumpedId } = useJumpToDate(listed, (index) => setShownRows((n) => Math.max(n, index + JUMP_TAIL)));
  const shownList = listed.slice(0, shownRows);

  const openValueOf = (row: SpaceTx): number => (row.amountCents > 0 ? giveableCents(row) : openCentsOf(row, currencyOf));
  const pickedCents = picks.reduce((sum, pick) => sum + centsOf(pick, currency, lang), 0);

  const budget = (): number => {
    const need = Math.max(0, anchor.need - pickedCents);
    return need > 0 ? need : Math.max(0, anchor.open - pickedCents);
  };

  /** `own` is in the picked row's currency; `max` in the anchor's, held to the row's own only when they share one */
  const pairOf = (row: SpaceTx, part?: TxSplit): { own: number; max: number; rowMax: number } => {
    const same = sameCurrency(row.currency, currency);
    if (anchorIsExpense) {
      const own = part ? creditPartOpen(row, part) : giveableCents(row);
      return { own, max: same ? Math.min(anchor.open, own) : anchor.open, rowMax: own };
    }
    const own = part ? expenseNeedCents(row, part.id) : expenseNeedCents(row);
    const open = part ? partOpenCents(row, part) : openCentsOf(row, currencyOf);
    return { own, max: same ? Math.min(open, anchor.open) : anchor.open, rowMax: open };
  };

  // a reimbursement's other side is suggested at the credit's day
  const creditDayOf = (row: SpaceTx): string => (anchorIsExpense ? row.date : (tx?.date ?? row.date));

  /** the picked row's side for an amount on the anchor's: the rate's figure, marked, or empty to be typed */
  const counterFor = (anchorCents: number, row: SpaceTx, rowMax: number): Counter => {
    const suggestion = anchorCents > 0 ? suggestCounter({ cents: anchorCents, currency }, row.currency, creditDayOf(row), book) : null;
    if (!suggestion) return { text: '', fx: null, maxCents: rowMax, noRate: anchorCents > 0, typed: false };
    const fx: ReimbursementFx = { derived: anchorIsExpense ? 'creditCents' : 'amountCents', rate: suggestion.rate, on: suggestion.on, source: suggestion.source };
    return { text: centsToInput(Math.min(suggestion.cents, rowMax), row.currency, lang), fx, maxCents: rowMax, noRate: false, typed: false };
  };

  const toggle = (row: SpaceTx, part?: TxSplit) => {
    const partPick = part && !anchorIsExpense ? part.id : undefined;
    const creditPartPick = part && anchorIsExpense ? part.id : undefined;
    const key = keyOf(row.id, partPick, creditPartPick);
    setError(null);
    if (picks.some((pick) => pick.key === key)) {
      setPicks(picks.filter((pick) => pick.key !== key));
      return;
    }
    const { own, max, rowMax } = pairOf(row, part);
    const base = { key, row, partId: partPick, creditPartId: creditPartPick, maxCents: max };
    if (sameCurrency(row.currency, currency)) {
      const prefill = Math.max(0, Math.min(own, budget()));
      setPicks([...picks, { ...base, text: centsToInput(prefill, currency, lang), counter: null }]);
      return;
    }
    void refreshRates(store, { from: creditDayOf(row), currencies: [currency, row.currency] }).catch(() => undefined);
    // what the row can give, in the anchor's currency, caps the prefill only where a rate tells it
    const ownHere = suggestCounter({ cents: own, currency: row.currency }, currency, creditDayOf(row), book);
    const prefill = Math.max(0, Math.min(ownHere?.cents ?? budget(), budget()));
    setPicks([...picks, { ...base, text: centsToInput(prefill, currency, lang), counter: counterFor(prefill, row, rowMax) }]);
  };

  // an estimate follows the anchor's amount; a figure the person typed stays as typed
  const setText = (key: string, text: string) => {
    setError(null);
    setPicks(
      picks.map((pick) => {
        if (pick.key !== key) return pick;
        const counter = pick.counter && !pick.counter.typed ? counterFor(Math.max(0, fieldCents(text, currency, lang) ?? 0), pick.row, pick.counter.maxCents) : pick.counter;
        return { ...pick, text, counter };
      }),
    );
  };

  const setCounterText = (key: string, text: string) => {
    setError(null);
    setPicks(picks.map((pick) => (pick.key === key && pick.counter ? { ...pick, counter: { ...pick.counter, text, fx: null, noRate: false, typed: true } } : pick)));
  };

  // rates that arrive after a pick fill what the person has not typed
  useEffect(() => {
    setPicks((current) =>
      current.map((pick) => (pick.counter && !pick.counter.typed ? { ...pick, counter: counterFor(centsOf(pick, currency, lang), pick.row, pick.counter.maxCents) } : pick)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book]);

  // once, when the rows are there: what the typed transaction holds so far, with today's ceilings
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !initial?.length || !allTxs || !tx) return;
    seeded.current = true;
    setPicks(
      initial.flatMap((held) => {
        const row = allTxs.find((r) => r.id === held.key.split('|')[0]);
        if (!row) return [];
        const part = (row.splits ?? []).find((p) => p.id && p.id === (held.partId ?? held.creditPartId));
        const { max, rowMax } = pairOf(row, part);
        const counter: Counter | null = sameCurrency(row.currency, currency)
          ? null
          : { text: centsToInput(held.rowCents, row.currency, lang), fx: held.fx, maxCents: rowMax, noRate: false, typed: held.fx === null };
        return [{ key: held.key, row, partId: held.partId, creditPartId: held.creditPartId, maxCents: max, text: centsToInput(held.cents, currency, lang), counter }];
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, allTxs, tx]);

  /** the picked row's side in its own currency */
  const rowCentsOf = (pick: Pick): number => (pick.counter ? Math.max(0, fieldCents(pick.counter.text, pick.row.currency, lang) ?? 0) : centsOf(pick, currency, lang));

  const impact = useMemo((): ImpactSide[] | null => {
    if (!tx || picks.length === 0) return null;
    const nameOf: NameOf = (catId) => catName(cats.byId(catId), t);
    const valid = picks.filter((pick) => centsOf(pick, currency, lang) > 0 && centsOf(pick, currency, lang) <= pick.maxCents && rowCentsOf(pick) > 0);
    if (valid.length === 0) return null;
    const total = valid.reduce((sum, pick) => sum + centsOf(pick, currency, lang), 0);
    const anchorSide = anchorIsExpense ? expenseImpact(tx, partId, total, nameOf, currencyOf) : creditImpact(tx, partId, total, allTxs ?? [], nameOf);
    const others = valid.map((pick) =>
      anchorIsExpense
        ? creditImpact(pick.row, pick.creditPartId, rowCentsOf(pick), allTxs ?? [], nameOf)
        : expenseImpact(pick.row, pick.partId, rowCentsOf(pick), nameOf, currencyOf),
    );
    return [anchorSide, ...others].filter((side) => side.lines.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tx, picks, anchorIsExpense, partId, allTxs, cats]);

  const errorUnder = (key: string) => <FormBlockerNote show={error?.key === key} text={error?.text ?? ''} testId="reimb-amount-error" className="pb-2 pl-9" />;

  /** what stops one pick from being saved; an over-the-ceiling amount says the max: silently shrinking taught nothing (#233) */
  const pickProblem = (pick: Pick): { key: string; text: string } | null => {
    const cents = centsOf(pick, currency, lang);
    if (cents <= 0) return { key: pick.key, text: amountSays(t, amountProblem(pick.text, { currency, lang })) };
    if (cents > pick.maxCents) return { key: pick.key, text: t('reimb.maxError', { max: fmtCents(pick.maxCents, currency, lang) }) };
    if (!pick.counter) return null;
    const own = rowCentsOf(pick);
    if (own <= 0) return { key: counterKey(pick.key), text: amountSays(t, amountProblem(pick.counter.text, { currency: pick.row.currency, lang })) };
    if (own > pick.counter.maxCents) return { key: counterKey(pick.key), text: t('reimb.maxError', { max: fmtCents(pick.counter.maxCents, pick.row.currency, lang) }) };
    return null;
  };

  const confirm = async () => {
    if (!tx || picks.length === 0) return;
    const problem = picks.map(pickProblem).find((found) => found !== null);
    if (problem) {
      setError(problem);
      return;
    }
    if (pickedCents > anchor.open) {
      setError({ text: t('reimb.totalError', { max: fmtCents(anchor.open, tx.currency, lang) }) });
      return;
    }
    const picked = picks.map((pick) => ({
      key: pick.key,
      row: pick.row,
      partId: pick.partId,
      creditPartId: pick.creditPartId,
      cents: centsOf(pick, currency, lang),
      rowCents: rowCentsOf(pick),
      fx: pick.counter?.fx ?? null,
    }));
    const done = await onConfirm(picked);
    if (done !== false) setPicks([]);
  };

  const money = (cents: number) => fmtCents(cents, tx?.currency ?? 'EUR', lang);

  const pickable = (row: SpaceTx, part: TxSplit | undefined, testId: string, withInput: boolean, face: React.ReactNode) => {
    const key = keyOf(row.id, part && !anchorIsExpense ? part.id : undefined, part && anchorIsExpense ? part.id : undefined);
    const pick = picks.find((p) => p.key === key);
    const picked = !!pick;
    const name = cleanBankText(row.merchant);
    return (
      <div key={testId} data-testid={testId} data-picked={picked ? '' : undefined} className={picked ? 'bg-accent/5' : ''}>
        <div className="flex items-stretch">
          <button
            type="button"
            aria-pressed={picked}
            aria-label={part ? `${name} · ${catName(cats.byId(part.catId), t)}` : name}
            data-testid={`${testId}-check`}
            onClick={() => toggle(row, part)}
            className="m-tap flex w-9 shrink-0 items-center justify-center border-none bg-transparent"
          >
            <ChoiceMark of="several" on={picked} />
          </button>
          <div className="min-w-0 flex-1">{face}</div>
        </div>
        {pick && withInput && (
          <div className="flex items-center gap-2 pb-2 pl-9">
            <AmountInput
              testId={amountTestId(key)}
              entry="decimal"
              currency={currency}
              label={t('reimb.amountLabel')}
              value={pick.text}
              onValue={(text) => setText(key, text)}
              invalid={error?.key === key}
              placeholder={amountPlaceholder(currency, lang)}
              wrapClassName="w-32"
              className={`h-9 w-full rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none${blockerRing(error?.key === key)}`}
            />
            <span className="text-[11px] text-ink-3">{t('reimb.ofMax', { max: money(pick.maxCents) })}</span>
          </div>
        )}
        {withInput && errorUnder(key)}
        {pick?.counter && withInput && (
          <CounterAmountField
            className="pb-2 pl-9"
            testId={counterTestId(key)}
            currency={row.currency}
            value={pick.counter.text}
            onValue={(text) => setCounterText(key, text)}
            estimate={pick.counter.fx}
            noRate={pick.counter.noRate}
            invalid={error?.key === counterKey(key)}
            blocker=""
            hint={t('reimb.ofMax', { max: fmtCents(pick.counter.maxCents, row.currency, lang) })}
          />
        )}
        {withInput && errorUnder(counterKey(key))}
      </div>
    );
  };

  const rowFor = (row: SpaceTx, testId: string, segment: 'suggested' | 'list') => {
    const withInput = segment === (suggestedIds.has(row.id) ? 'suggested' : 'list');
    // a split row offers its PARTS, never the root (#197)
    const parts = (row.splits ?? []).map((part, idx) => ({ part, idx })).filter((e) => e.part.catId !== REIMBURSED_ID);
    if (parts.length > 1) {
      const sign = row.amountCents < 0 ? -1 : 1;
      return (
        <div key={`${testId}-${row.id}`}>
          {parts.map((e, ordinal) => {
            const open = anchorIsExpense ? creditPartOpen(row, e.part) : partOpenCents(row, e.part);
            if (open <= 0) return null;
            return pickable(
              row,
              e.part,
              `${testId}-${row.id}-part-${e.idx}`,
              withInput,
              <TxPartRow tx={row} part={e.part} index={ordinal} showDate amountText={fmtCents(sign * open, row.currency, lang)} onClick={() => toggle(row, e.part)} highlight={query} />,
            );
          })}
        </div>
      );
    }
    return (
      <Fragment key={`${testId}-${row.id}`}>
        {pickable(
          row,
          undefined,
          `${testId}-${row.id}`,
          withInput,
          <TxRow
            tx={row}
            showDate
            hideUnreviewed
            highlight={query}
            amountOverrideCents={row.amountCents > 0 ? openValueOf(row) : -openValueOf(row)}
            onClick={() => toggle(row)}
          />,
        )}
      </Fragment>
    );
  };

  const left = Math.max(0, anchor.capacity - anchor.before - pickedCents);
  const segments = [
    { id: 'before', value: anchor.before, color: 'var(--m-ink-4)' },
    ...picks.map((pick, i) => ({ id: pick.key, value: centsOf(pick, currency, lang), color: pickColor(i) })),
    { id: 'open', value: left, color: 'var(--m-line)' },
  ];

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-reimb-link">
      <AppBar
        title={t(anchorIsExpense ? 'reimb.link' : 'reimb.linkOut')}
        leading={
          <IconButton label={t('action.back')} testId="reimb-link-back" onClick={onBack}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
      />
      {walk && (
        <div className="flex shrink-0 items-center gap-3 bg-accent-soft/30 px-5 py-2" data-testid="reimb-walk">
          <span className="min-w-0 flex-1 text-[12px] font-medium text-ink-2">{t('reimb.walkProgress', { at: walk.at, of: walk.of })}</span>
          <button
            type="button"
            data-testid="reimb-walk-skip"
            onClick={walk.onSkip}
            className="m-tap shrink-0 border-none bg-transparent text-[13px] font-semibold text-accent-deep"
          >
            {t('action.skip')}
          </button>
        </div>
      )}
      {tx && (
        <div className={`shrink-0 border-b border-line-2 px-5 pb-2 text-[12px] text-ink-3${walk ? ' pt-2' : ''}`} data-testid="reimb-link-anchor">
          {/* #744: the day is what the rows below are read against */}
          {cleanBankText(tx.merchant)} · {localDate(tx.date).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' })} ·{' '}
          {fmtCents(tx.amountCents, tx.currency, lang, { sign: true })}
        </div>
      )}
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto px-5 pb-4" onScroll={search.onListScroll}>
        <CollapsingSearch collapse={search} className="-mx-5 px-5 pt-1 pb-2" testId="reimb-link-search-slot">
          <SearchField
            testId="reimb-link-search"
            value={query}
            onChange={(value) => {
              setQuery(value);
              setShownRows(PAGE_ROWS);
            }}
            placeholder={t('tx.searchPlaceholder')}
          />
        </CollapsingSearch>
        {!query && suggested.length > 0 && (
          <>
            <div className="m-cap mt-2 mb-1 flex items-center gap-1.5 px-1 text-accent-deep">
              <Icon name="lightbulb-outline" size={13} />
              {t('reimb.suggested')}
            </div>
            <div className="mb-3 divide-y divide-line-2 overflow-hidden rounded-card border border-accent/40 bg-surface px-1" data-testid="reimb-link-suggested">
              {suggested.map(({ tx: row }) => rowFor(row, 'reimb-suggest', 'suggested'))}
            </div>
          </>
        )}

        <div className="m-cap mt-2 mb-1 flex items-center gap-2 px-1">
          <span>{t(anchorIsExpense ? 'reimb.allCredits' : 'reimb.allExpenses')}</span>
          {tx && listed.length > 0 && <JumpToDateButton date={tx.date} onJump={() => jump(tx.date)} testId="reimb-link-jump" />}
        </div>
        <div className="divide-y divide-line-2 overflow-hidden rounded-card border border-line bg-surface px-1" data-testid="reimb-link-list">
          {shownList.map((row) => (
            <div key={row.id} data-jump-id={row.id} className={`transition-colors ${jumpedId === row.id ? 'bg-accent-soft' : ''}`}>
              {rowFor(row, 'reimb-pick', 'list')}
            </div>
          ))}
          {listed.length === 0 && <div className="px-1 py-4 text-center text-[12px] text-ink-3">—</div>}
        </div>
        {listed.length > shownList.length && (
          <MoreRows rootRef={scrollerRef} remaining={listed.length - shownList.length} onMore={showMore} testId="reimb-link-more" />
        )}
      </div>

      {tx && (
        <div className="shrink-0 border-t border-line-2 bg-bg px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]" data-testid="reimb-footer">
          <StackedBar segments={segments} height={10} />
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 text-[11px] text-ink-3" data-testid="reimb-footer-line">
            {anchor.before > 0 && <span>{t('reimb.linkedBefore', { amount: money(anchor.before) })}</span>}
            {picks.length > 0 && <span className="font-medium text-accent-deep">{t('reimb.pickedCount', { n: picks.length, amount: money(pickedCents) })}</span>}
            <span>{t(anchorIsExpense ? 'reimb.stillOpen' : 'reimb.stillToGive', { amount: money(left) })}</span>
          </div>
          <FormBlockerNote show={!!error && !error.key} text={error?.text ?? ''} testId="reimb-amount-error" />
          <WriteFailedNote show={writeFailed} testId="reimb-write-failed" className="pt-1" />
          {impact && (
            <button
              type="button"
              data-testid="reimb-impact-toggle"
              aria-expanded={impactOpen}
              onClick={() => setImpactOpen((v) => !v)}
              className="m-tap mt-2 flex w-full items-center gap-2 border-none bg-transparent px-1 py-1 text-left"
            >
              <span className="text-[11px] font-medium uppercase tracking-wide text-ink-3">{t('reimb.impactCaption')}</span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-ink-3">{t('reimb.impactCount', { n: impact.length })}</span>
              <Icon name={impactOpen ? 'chevron-up' : 'chevron-down'} size={16} color="var(--m-ink-4)" />
            </button>
          )}
          {impact && impactOpen && (
            <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto" data-testid="reimb-impact" data-sheet-no-drag>
              {impact.map((side) => (
                <div key={side.title} className="rounded-input border border-line-2 bg-surface px-3 py-2" data-testid="reimb-impact-side">
                  <p className="truncate pb-1 text-[11px] font-medium text-ink-3">{side.title}</p>
                  <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] items-center gap-x-2 gap-y-1">
                    {side.lines.map((line) => {
                      const cat = cats.byId(line.catId);
                      const color = cat.color ?? cats.byId(cat.parentId ?? '').color ?? 'var(--m-ink-3)';
                      return (
                        <Fragment key={line.catId}>
                          <span className="flex h-6 w-6 items-center justify-center rounded-full" style={{ background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
                            <Icon name={cat.icon} size={13} color={color} />
                          </span>
                          <span className="min-w-0 truncate text-[12.5px] text-ink-2" data-testid="reimb-impact-line">
                            {catName(cat, t)}
                          </span>
                          <span className="m-num text-right text-[12.5px] text-ink-3">{fmtCents(line.before, side.currency, lang)}</span>
                          <span className="text-[12px] text-ink-3"> → </span>
                          <span className="m-num text-right text-[12.5px] font-medium text-ink">{fmtCents(line.after, side.currency, lang)}</span>
                        </Fragment>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          <Button className="mt-2 w-full" data-testid="reimb-save" disabled={picks.length === 0} onClick={() => void confirm()}>
            {picks.length > 0 ? t('reimb.pickedCount', { n: picks.length, amount: money(pickedCents) }) : t('reimb.nothingPicked')}
          </Button>
        </div>
      )}
    </div>
  );
}
