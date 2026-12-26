import { Fragment, useEffect, useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import type { FigureSure, LineCat, ReceiptItem, ReceiptPick } from '@/db/types';
import { localDate } from '@/domain/periods';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { leftoverCat, lineAmounts, linesInPayment, picksTotal, receiptLines, reopenedOut, unpricedLines } from '@/domain/receiptCats';
import type { FitNote, LineAmount, ReceiptLine, UnpricedLine } from '@/domain/receiptCats';
import { CategoryPicker } from '@/features/categories/CategoryPicker';
import { catName, useCategories } from '@/features/categories/useCategories';
import { centsToInput, fieldCents, fmtCents } from '@/lib/money';
import { AmountInput } from '@/ui/AmountInput';
import { Button } from '@/ui/Button';
import { FormBlockerNote } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { CatPath, useCatPath } from './ReceiptItems';
import { ReceiptFigure } from './ReceiptFigure';
import { lineLabel } from './lineLabel';

/** by line index: the category a line is filed under */
type FiledCats = ReadonlyMap<number, string>;

/** #806: one of the payment's receipts, its lines with its own discounts */
export interface CatsReceipt {
  /** its link: what its lines file goes back under it */
  key: string;
  /** said above its lines where the sheet holds several receipts */
  header?: { who: string; date: string; totalCents: number | null; totalSure?: FigureSure };
  items: readonly ReceiptItem[] | undefined;
  /** the reader's answers: a discount comes off the products it names */
  lineCats?: Readonly<Record<string, LineCat>>;
  /** #712: the receipt's total where it is in another currency than the transaction: its lines are carried over to the
   *  whole payment (what was paid back included) in proportion, so every amount here is in the payment's money; null:
   *  in another currency with no total known */
  receiptCents?: number | null;
  initial: readonly ReceiptPick[];
  /** by line index: the category to suggest */
  suggestions: ReadonlyMap<number, string>;
}

export interface CatsPicks {
  key: string;
  picks: ReceiptPick[];
}

/** where each receipt's lines start among the sheet's: the first receipt's lines keep their own places */
function basesOf(receipts: readonly CatsReceipt[]): number[] {
  let base = 0;
  return receipts.map((receipt) => {
    const at = base;
    base += receipt.items?.length ?? 0;
    return at;
  });
}

const shifted = <T extends { index: number }>(rows: readonly T[], base: number): T[] => rows.map((row) => ({ ...row, index: row.index + base }));

/** what the sheet's picks file, back under each receipt by its own line places */
const picksBack = (receipts: readonly CatsReceipt[], bases: readonly number[], picks: readonly ReceiptPick[]): CatsPicks[] =>
  receipts.map((receipt, n) => {
    const end = bases[n] + (receipt.items?.length ?? 0);
    return { key: receipt.key, picks: picks.filter((pick) => pick.line >= bases[n] && pick.line < end).map((pick) => ({ ...pick, line: pick.line - bases[n] })) };
  });

interface Group {
  base: number;
  header: NonNullable<CatsReceipt['header']>;
}

function GroupHeader({ group, currency }: Readonly<{ group: Group; currency: string }>) {
  const { lang } = useLang();
  const day = localDate(group.header.date).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' });
  return (
    <div className="flex items-baseline gap-2 px-2.5 pt-2.5 pb-1 text-[11px] font-semibold text-ink-3" data-testid="receiptcats-group">
      <span className="min-w-0 flex-1 truncate">{`${group.header.who} · ${day}`}</span>
      <ReceiptFigure cents={group.header.totalCents} sure={group.header.totalSure} currency={currency} total className="m-num shrink-0" />
    </div>
  );
}

/** the group a line is in: the last one starting at or before it */
function groupAt(groups: readonly Group[], index: number): Group | undefined {
  let found: Group | undefined;
  for (const group of groups) if (group.base <= index) found = group;
  return found;
}

interface Row {
  line: ReceiptLine;
  amount: LineAmount;
}

/** #797: a line whose price is not known, with what the person typed for it and what of that it files */
interface TypedRow {
  line: UnpricedLine;
  text: string;
  cents: number;
  /** something was typed that is no amount of this currency: it is said, never filed as nothing */
  unreadable: boolean;
}

/** by line index: what was typed for a line without its price */
type Typed = ReadonlyMap<number, string>;

// a line's amount is the sheet's own: what was stored before only says which category each line had
const seedCats = (lines: readonly { index: number }[], initial: readonly ReceiptPick[]): FiledCats =>
  new Map(
    lines.flatMap((line) => {
      const pick = initial.find((p) => p.line === line.index);
      return pick ? [[line.index, pick.catId] as const] : [];
    }),
  );

const filedUnder = (cats: FiledCats, indexes: Iterable<number>, catOf: (index: number) => string | undefined): FiledCats => {
  const next = new Map(cats);
  for (const index of indexes) {
    const catId = catOf(index);
    if (catId) next.set(index, catId);
  }
  return next;
};

// a line worth nothing on this payment (scratched, or free on the receipt) is no pick
const picksOf = (rows: readonly Row[], cats: FiledCats): ReceiptPick[] =>
  rows.flatMap(({ line, amount }) => {
    const catId = cats.get(line.index);
    return catId && amount.cents > 0 ? [{ line: line.index, catId, amountCents: amount.cents }] : [];
  });

// a typed amount is what a stored pick says it was: nothing else knows it
const seedTyped = (lines: readonly UnpricedLine[], initial: readonly ReceiptPick[], currency: string, lang: Lang): Typed =>
  new Map(
    lines.flatMap((line) => {
      const pick = initial.find((p) => p.line === line.index);
      return pick ? [[line.index, centsToInput(pick.amountCents, currency, lang)] as const] : [];
    }),
  );

/** what each typed line files: never more, all of them together, than the payment holds */
function typedRows(lines: readonly UnpricedLine[], typed: Typed, currency: string, netCents: number, lang: Lang): TypedRow[] {
  let room = netCents;
  return lines.map((line) => {
    const text = typed.get(line.index) ?? '';
    const cents = fieldCents(text, currency, lang);
    const take = cents !== null && cents > 0 ? Math.min(cents, room) : 0;
    room -= take;
    return { line, text, cents: take, unreadable: text.trim() !== '' && (cents === null || cents < 0) };
  });
}

const typedPicks = (rows: readonly TypedRow[], cats: FiledCats): ReceiptPick[] =>
  rows.flatMap(({ line, cents }) => {
    const catId = cats.get(line.index);
    return catId && cents > 0 ? [{ line: line.index, catId, amountCents: cents }] : [];
  });

const sameTyped = (a: Typed, b: Typed): boolean => a.size === b.size && [...a].every(([index, text]) => b.get(index) === text);

/** by line index: the lines the person took out of this payment; null while munni reads them */
type Out = ReadonlySet<number> | null;

const sameOut = (a: Out, b: Out): boolean => (a === null || b === null ? a === b : a.size === b.size && [...a].every((index) => b.has(index)));

/** the lines a press of the bar's second button changes: put back when every ticked one is out, else taken out */
function nextOut(rows: readonly Row[], selected: ReadonlySet<number>): Set<number> {
  const struck = new Set(rows.filter((row) => row.amount.scratched).map((row) => row.line.index));
  const ticked = rows.filter((row) => selected.has(row.line.index) && row.line.paidCents > 0).map((row) => row.line.index);
  const back = ticked.every((index) => struck.has(index));
  for (const index of ticked) {
    if (back) struck.delete(index);
    else struck.add(index);
  }
  return struck;
}

const FIT_TEXT: Partial<Record<FitNote, 'receiptcats.fitCertain' | 'receiptcats.fitUnclear' | 'receiptcats.fitShares'>> = {
  certain: 'receiptcats.fitCertain',
  unclear: 'receiptcats.fitUnclear',
  chosen: 'receiptcats.fitShares',
};

/** in the certain answer a lowered line counts for fewer of its pieces: no line is left out for it */
function fitTextOf(note: FitNote, pieces: boolean) {
  if (note === 'certain' && pieces) return 'receiptcats.fitCertainPieces' as const;
  return FIT_TEXT[note];
}

function sheetLines(
  items: readonly ReceiptItem[] | undefined,
  lineCats: Readonly<Record<string, LineCat>> | undefined,
  receiptCents: number | null | undefined,
  wholeCents: number,
): ReceiptLine[] {
  const own = receiptLines(items, lineCats);
  return receiptCents === undefined ? own : linesInPayment(own, receiptCents, wholeCents);
}

const rowShape = (ticked: boolean, before: boolean, after: boolean): string => {
  if (!ticked) return '';
  return `bg-accent-soft ${before ? '' : 'rounded-t-xl'} ${after ? '' : 'rounded-b-xl'}`;
};

// the seam is always one pixel: ticking a line must not move the lines under the finger
const seamTone = (before: boolean, after: boolean): string => {
  if (before && after) return 'bg-accent-soft';
  return !before && !after ? 'mx-2.5 bg-line-2' : 'bg-transparent';
};

function RestNote({ catId }: Readonly<{ catId: string }>) {
  const { t } = useLang();
  const cats = useCategories();
  const catPath = useCatPath();
  // Uncategorized is no main's: as a path it would read "General › Uncategorized"
  const said =
    catId === UNCATEGORIZED_ID
      ? t('receiptcats.restOpen', { name: catName(cats.byId(catId), t) })
      : t('receiptcats.restOther', { name: catPath(catId).label });
  return (
    <p className="mt-2 text-[12px] leading-snug text-ink-3" data-testid="receiptcats-rest" data-cat={catId}>
      {said}
    </p>
  );
}

/** the lines' own sum stands in the Apply button: what is applied is said where it is applied. `restCatId` is absent
 *  while no line carries a category: where the rest goes means nothing before anything is filed */
function CatsSummary({
  netCents,
  leftCents,
  settledCents,
  overCents,
  note,
  pieces,
  restCatId,
  fmt,
}: Readonly<{ netCents: number; leftCents: number; settledCents: number; overCents: number; note: FitNote; pieces: boolean; restCatId?: string; fmt: (cents: number) => string }>) {
  const { t } = useLang();
  const done = leftCents <= 0;
  const fitText = overCents > 0 ? fitTextOf(note, pieces) : undefined;
  return (
    <section className="rounded-card border border-line bg-surface px-4 py-3" data-testid="receiptcats-summary">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <div className="text-[12px] text-ink-3">{t('receiptcats.toPlace')}</div>
          <div className="m-num text-[26px] leading-tight font-semibold text-ink" data-testid="receiptcats-net">
            {fmt(netCents)}
          </div>
        </div>
        <span
          data-testid="receiptcats-left"
          data-state={done ? 'done' : 'open'}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-semibold ${done ? 'bg-accent-soft text-accent-deep' : 'bg-bg-2 text-ink-2'}`}
        >
          {done && <Icon name="check" size={13} />}
          {done ? t('receiptcats.allFiled') : t('receiptcats.leftOf', { amount: fmt(leftCents) })}
        </span>
      </div>
      {settledCents > 0 && (
        <p className="mt-2 text-[12px] leading-snug text-ink-3" data-testid="receiptcats-settled">
          {t('receiptcats.settledNote', { settled: fmt(settledCents), net: fmt(netCents) })}
        </p>
      )}
      {fitText && (
        <p className="mt-2 text-[12px] leading-snug text-ink-3" data-testid="receiptcats-fit" data-note={note}>
          {t(fitText, { amount: fmt(overCents) })}
        </p>
      )}
      {!done && restCatId !== undefined && <RestNote catId={restCatId} />}
    </section>
  );
}

/** #808: the lines can be taken out of the payment, or put back */
interface OutButton {
  back: boolean;
  disabled: boolean;
  onPress: () => void;
}

/** only a receipt over the payment has lines to take out; a line free on the receipt is in no payment's way */
function outButtonOf(over: boolean, rows: readonly Row[], selected: ReadonlySet<number>, onOut: (next: Set<number>) => void): OutButton | undefined {
  if (!over) return undefined;
  const ticked = rows.filter((row) => selected.has(row.line.index) && row.line.paidCents > 0);
  return {
    back: ticked.length > 0 && ticked.every((row) => row.amount.scratched),
    disabled: ticked.length === 0,
    onPress: () => onOut(nextOut(rows, selected)),
  };
}

function SelectionBar({
  ticked,
  total,
  onAll,
  onChange,
  out,
  children,
}: Readonly<{ ticked: number; total: number; onAll: (all: boolean) => void; onChange: () => void; out?: OutButton; children?: ReactNode }>) {
  const { t } = useLang();
  const all = ticked === total;
  return (
    // in view while the lines scroll: the button that changes them is never a scroll away from the ticks
    <div className="sticky top-0 z-10 -mx-5 bg-bg px-5">
      <div className="rounded-t-card border border-line bg-accent-soft/40 px-3 py-2.5" data-testid="receiptcats-bar">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-ink" data-testid="receiptcats-count">
              {t('receiptcats.selected', { n: ticked, total })}
            </div>
            <button
              type="button"
              data-testid="receiptcats-select-all"
              onClick={() => onAll(!all)}
              className="m-tap border-none bg-transparent p-0 text-left text-[12px] font-medium text-accent-deep"
            >
              {all ? t('receiptcats.clearSelection') : t('select.all')}
            </button>
          </div>
          <Button size="sm" className="shrink-0 whitespace-nowrap" data-testid="receiptcats-categorise" disabled={ticked === 0} onClick={onChange}>
            {t('receiptcats.change')}
          </Button>
        </div>
        {out && (
          // a row of its own: two buttons beside the count do not fit a phone
          <div className="mt-2 flex justify-end">
            <Button size="sm" variant="outline" className="shrink-0 whitespace-nowrap" data-testid="receiptcats-take-out" disabled={out.disabled} onClick={out.onPress}>
              {out.back ? t('receiptcats.putBack') : t('receiptcats.takeOut')}
            </Button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

function Shortcuts({
  openCount,
  suggestCount,
  tickedOnly,
  onSelectOpen,
  onSuggest,
}: Readonly<{ openCount: number; suggestCount: number; tickedOnly: boolean; onSelectOpen: () => void; onSuggest: () => void }>) {
  const { t } = useLang();
  if (openCount === 0 && suggestCount === 0) return null;
  const link = 'm-tap border-none bg-transparent p-0 text-left text-[12px] font-medium text-accent-deep';
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
      {openCount > 0 && (
        <button type="button" data-testid="receiptcats-select-open" onClick={onSelectOpen} className={link}>
          {t('receiptcats.selectOpen')}
        </button>
      )}
      {suggestCount > 0 && (
        <button type="button" data-testid="receiptcats-suggest-all" onClick={onSuggest} className={link}>
          {t(tickedOnly ? 'receiptcats.useSuggestionsTicked' : 'receiptcats.useSuggestions', { n: suggestCount })}
        </button>
      )}
    </div>
  );
}

function LineCategory({
  index,
  tickId,
  catId,
  suggestion,
  onSuggest,
}: Readonly<{ index: number; tickId: string; catId?: string; suggestion?: string; onSuggest: () => void }>) {
  const { t } = useLang();
  const catPath = useCatPath();
  if (catId) {
    return (
      <label htmlFor={tickId} className="mt-0.5 block min-w-0 cursor-pointer text-[12px] text-ink-3">
        <CatPath catId={catId} block testId={`receiptcats-cat-${index}`} />
      </label>
    );
  }
  if (suggestion) {
    return (
      <button
        type="button"
        data-testid={`receiptcats-suggest-${index}`}
        onClick={onSuggest}
        className="m-tap mt-0.5 block border-none bg-transparent p-0 text-left text-[12px] font-medium text-accent-deep"
      >
        {t('receipt.itemCategory', { name: catPath(suggestion).label })}
      </button>
    );
  }
  return (
    <label htmlFor={tickId} className="mt-0.5 block cursor-pointer text-[12px] text-ink-4" data-testid={`receiptcats-nocat-${index}`}>
      {t('receiptcats.noCat')}
    </label>
  );
}

// what the line cost stays in sight, struck through: a lowered or scratched line explains itself
function LineFigure({ row, fmt }: Readonly<{ row: Row; fmt: (cents: number) => string }>) {
  const { line, amount } = row;
  if (amount.scratched) {
    return (
      <s data-testid={`receiptcats-amount-${line.index}`} className="m-num shrink-0 text-[13px] font-semibold text-ink-4">
        {fmt(line.paidCents)}
      </s>
    );
  }
  return (
    <span className="flex shrink-0 items-baseline gap-1.5">
      {amount.lowered && (
        <s data-testid={`receiptcats-was-${line.index}`} className="m-num text-[11px] text-ink-4">
          {fmt(line.paidCents)}
        </s>
      )}
      <span data-testid={`receiptcats-amount-${line.index}`} className="m-num text-[13px] font-semibold text-ink">
        {fmt(amount.cents)}
      </span>
    </span>
  );
}

function LineRow({
  row,
  catId,
  ticked,
  shape,
  suggestion,
  fmt,
  onToggle,
  onSuggest,
}: Readonly<{
  row: Row;
  catId?: string;
  ticked: boolean;
  shape: string;
  suggestion?: string;
  fmt: (cents: number) => string;
  onToggle: () => void;
  onSuggest: () => void;
}>) {
  const tickId = useId();
  const { t } = useLang();
  const { line, amount } = row;
  const name = lineLabel(line.name, t);
  return (
    <div
      data-testid={`receiptcats-line-${line.index}`}
      data-filed={catId ? 'true' : undefined}
      data-ticked={ticked ? 'true' : undefined}
      data-lowered={amount.lowered ? 'true' : undefined}
      data-scratched={amount.scratched ? 'true' : undefined}
      className={`px-2.5 ${shape}`}
    >
      <div className="flex items-center gap-3 py-2.5">
        <input
          id={tickId}
          type="checkbox"
          data-testid={`receiptcats-tick-${line.index}`}
          aria-label={name}
          checked={ticked}
          onChange={onToggle}
          className="h-5 w-5 shrink-0 accent-[var(--m-accent-deep)]"
        />
        <div className="min-w-0 flex-1">
          <label
            htmlFor={tickId}
            data-testid={`receiptcats-name-${line.index}`}
            className={`block text-[13px] leading-snug font-semibold break-words ${amount.scratched ? 'text-ink-4 line-through' : 'cursor-pointer text-ink'}`}
          >
            {name}
          </label>
          {!amount.scratched && <LineCategory index={line.index} tickId={tickId} catId={catId} suggestion={suggestion} onSuggest={onSuggest} />}
        </div>
        <LineFigure row={row} fmt={fmt} />
      </div>
    </div>
  );
}

/** #797: the line is kept for its name; what it cost is the person's to type, and nothing is refused without it */
function TypedLineRow({
  row,
  catId,
  ticked,
  shape,
  suggestion,
  currency,
  attempted,
  onToggle,
  onSuggest,
  onType,
}: Readonly<{
  row: TypedRow;
  currency: string;
  /** Apply was pressed: what holds it back is named under its field */
  attempted: boolean;
  catId?: string;
  ticked: boolean;
  shape: string;
  suggestion?: string;
  onToggle: () => void;
  onSuggest: () => void;
  onType: (text: string) => void;
}>) {
  const tickId = useId();
  const { t } = useLang();
  const { line, text } = row;
  const name = lineLabel(line.name, t);
  return (
    <div
      data-testid={`receiptcats-line-${line.index}`}
      data-filed={catId ? 'true' : undefined}
      data-ticked={ticked ? 'true' : undefined}
      data-typed="true"
      className={`px-2.5 ${shape}`}
    >
      <div className="flex items-center gap-3 py-2.5">
        <input
          id={tickId}
          type="checkbox"
          data-testid={`receiptcats-tick-${line.index}`}
          aria-label={name}
          checked={ticked}
          onChange={onToggle}
          className="h-5 w-5 shrink-0 accent-[var(--m-accent-deep)]"
        />
        <div className="min-w-0 flex-1">
          <label htmlFor={tickId} data-testid={`receiptcats-name-${line.index}`} className="block cursor-pointer text-[13px] leading-snug font-semibold break-words text-ink">
            {name}
          </label>
          <span className="block text-[11px] text-ink-4">{t('receiptcats.noPrice')}</span>
          <LineCategory index={line.index} tickId={tickId} catId={catId} suggestion={suggestion} onSuggest={onSuggest} />
        </div>
        <AmountInput
          testId={`receiptcats-typed-${line.index}`}
          entry="decimal"
          currency={currency}
          label={t('receiptcats.typedAmount', { name })}
          placeholder="—"
          value={text}
          onValue={onType}
          invalid={row.unreadable}
          wrapClassName="w-32 shrink-0"
          className="m-num h-9 w-full rounded-input border border-line bg-surface pl-2 text-right text-[13px] text-ink outline-none placeholder:text-ink-4"
        />
      </div>
      <FormBlockerNote
        show={attempted && row.unreadable}
        text={t('receiptcats.typedUnreadable')}
        testId={`receiptcats-typed-bad-${line.index}`}
        className="pb-2 text-right"
      />
    </div>
  );
}

type ListRow = { index: number; priced: Row; typed?: undefined } | { index: number; typed: TypedRow; priced?: undefined };

/** the lines top to bottom as the receipt has them, whether their price is known or typed */
const listRows = (rows: readonly Row[], typed: readonly TypedRow[]): ListRow[] =>
  [...rows.map((priced): ListRow => ({ index: priced.line.index, priced })), ...typed.map((row): ListRow => ({ index: row.line.index, typed: row }))].sort(
    (a, b) => a.index - b.index,
  );

function LineList({
  rows,
  typed,
  groups,
  cats,
  selected,
  suggestions,
  fmt,
  currency,
  attempted,
  onToggle,
  onSuggest,
  onType,
}: Readonly<{
  rows: readonly Row[];
  typed: readonly TypedRow[];
  /** #806: several receipts, each under its own header; empty with one */
  groups: readonly Group[];
  currency: string;
  attempted: boolean;
  cats: FiledCats;
  selected: ReadonlySet<number>;
  suggestions: ReadonlyMap<number, string>;
  fmt: (cents: number) => string;
  onToggle: (index: number) => void;
  onSuggest: (index: number) => void;
  onType: (index: number, text: string) => void;
}>) {
  const all = listRows(rows, typed);
  const tickedAt = (at: number) => at >= 0 && at < all.length && selected.has(all[at].index);
  return (
    <div className="rounded-b-card border border-t-0 border-line bg-surface p-1.5" data-testid="receiptcats-lines">
      {all.map((row, at) => {
        const { index } = row;
        const catId = cats.get(index);
        const ticked = tickedAt(at);
        const shared = {
          catId,
          ticked,
          shape: rowShape(ticked, tickedAt(at - 1), tickedAt(at + 1)),
          suggestion: catId ? undefined : suggestions.get(index),
          onToggle: () => onToggle(index),
          onSuggest: () => onSuggest(index),
        };
        const group = groupAt(groups, index);
        const opens = !!group && (at === 0 || groupAt(groups, all[at - 1].index) !== group);
        return (
          <Fragment key={index}>
            {opens && <GroupHeader group={group} currency={currency} />}
            {at > 0 && !opens && <div aria-hidden className={`h-px ${seamTone(tickedAt(at - 1), ticked)}`} />}
            {row.priced ? <LineRow row={row.priced} fmt={fmt} {...shared} /> : <TypedLineRow row={row.typed} currency={currency} attempted={attempted} onType={(text) => onType(index, text)} {...shared} />}
          </Fragment>
        );
      })}
    </div>
  );
}

/** #567: the transaction is what gets categorised, receipt lines are handles; they never claim more than it holds
 * (a partly paid-back payment has less to file). #718: changing the lines and applying them are two separate
 * places — the bar above the lines changes, the footer only ever applies */
export function ReceiptCatsSheet({
  open,
  onOpenChange,
  receipts,
  currency,
  netCents,
  settledCents = 0,
  onApply,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** #806: every receipt the payment holds; their lines are read together against it */
  receipts: readonly CatsReceipt[];
  currency: string;
  netCents: number;
  /** what of the transaction was paid back — said, so the smaller amount explains itself */
  settledCents?: number;
  onApply: (groups: CatsPicks[]) => void;
}>) {
  const { t, lang } = useLang();
  const catalog = useCategories();
  const bases = useMemo(() => basesOf(receipts), [receipts]);
  const lines = useMemo(
    () => receipts.flatMap((receipt, n) => shifted(sheetLines(receipt.items, receipt.lineCats, receipt.receiptCents, netCents + settledCents), bases[n])),
    [receipts, bases, netCents, settledCents],
  );
  const unpriced = useMemo(() => receipts.flatMap((receipt, n) => shifted(unpricedLines(receipt.items), bases[n])), [receipts, bases]);
  const initial = useMemo(() => receipts.flatMap((receipt, n) => receipt.initial.map((pick) => ({ ...pick, line: pick.line + bases[n] }))), [receipts, bases]);
  const suggestions = useMemo(
    () => new Map(receipts.flatMap((receipt, n) => [...receipt.suggestions].map(([index, catId]) => [index + bases[n], catId] as const))),
    [receipts, bases],
  );
  const groups = useMemo(
    () => (receipts.length > 1 ? receipts.flatMap((receipt, n): Group[] => (receipt.header ? [{ base: bases[n], header: receipt.header }] : [])) : []),
    [receipts, bases],
  );
  const [typed, setTyped] = useState<Typed>(new Map());
  const [seededTyped, setSeededTyped] = useState<Typed>(new Map());
  const typedLines = useMemo(() => typedRows(unpriced, typed, currency, netCents, lang), [unpriced, typed, currency, netCents, lang]);
  const typedCents = typedLines.reduce((sum, row) => sum + row.cents, 0);
  const [out, setOut] = useState<Out>(null);
  const [seededOut, setSeededOut] = useState<Out>(null);
  // what a person typed is their word: the lines with a known price make room for it
  const fit = useMemo(() => lineAmounts(lines, netCents - typedCents, settledCents, out), [lines, netCents, typedCents, settledCents, out]);
  const rows = useMemo(() => lines.map((line, at): Row => ({ line, amount: fit.lines[at] })), [lines, fit]);
  const [cats, setCats] = useState<FiledCats>(new Map());
  const [seeded, setSeeded] = useState<FiledCats>(new Map());
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [picking, setPicking] = useState(false);
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    if (!open) return;
    // #768: what munni suggests stands on the lines already: the person checks it and applies, or changes a line first
    const seed = initial.length > 0 ? seedCats([...lines, ...unpriced], initial) : filedUnder(new Map(), suggestions.keys(), (index) => suggestions.get(index));
    const seedText = seedTyped(unpriced, initial, currency, lang);
    const seedTypedCents = typedRows(unpriced, seedText, currency, netCents, lang).reduce((sum, row) => sum + row.cents, 0);
    // #808: reopened on what was applied, the amounts on show are the ones applied
    const seedOut = initial.length > 0 ? reopenedOut(lines, initial, lineAmounts(lines, netCents - seedTypedCents, settledCents, null)) : null;
    setOut(seedOut);
    setSeededOut(seedOut);
    setCats(seed);
    setSeeded(seed);
    setTyped(seedText);
    setSeededTyped(seedText);
    setSelected(new Set());
    setAttempted(false);
    // deliberately only on open: the sheet owns its lines while open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (index: number) => {
    const next = new Set(selected);
    if (!next.delete(index)) next.add(index);
    setSelected(next);
  };

  // #808: a struck line files nothing, yet it can be ticked and put back; it takes no category until then
  const struck = new Set(rows.filter((row) => row.amount.scratched).map((row) => row.line.index));
  const picks = [...picksOf(rows, cats), ...typedPicks(typedLines, cats)].sort((a, b) => a.line - b.line);
  const placed = picksTotal(picks);
  const allLines = [...lines.map((line) => line.index), ...unpriced.map((line) => line.index)].sort((a, b) => a - b);
  const unfiled = allLines.filter((index) => !cats.has(index) && !struck.has(index));
  // #648: with lines ticked, the suggestions are taken for those alone
  const suggestible = unfiled.filter((index) => suggestions.has(index) && (selected.size === 0 || selected.has(index)));
  const fmt = (cents: number) => fmtCents(cents, currency, lang);
  // what was changed lives only here until Apply: leaving by a swipe, the backdrop or Escape asks first
  const changed =
    [...lines, ...unpriced].some((line) => seeded.get(line.index) !== cats.get(line.index)) || !sameTyped(typed, seededTyped) || !sameOut(out, seededOut);
  const outButton = outButtonOf(fit.over, rows, selected, (next) => {
    setOut(next);
    setSelected(new Set());
  });
  const suggest = (indexes: Iterable<number>) => setCats(filedUnder(cats, indexes, (index) => suggestions.get(index)));

  const takeSuggestions = () => {
    suggest(suggestible);
    setSelected(new Set());
  };

  const apply = () => {
    // a line typed as no amount would be left out without a word: the person corrects or empties it first
    if (typedLines.some((row) => row.unreadable)) {
      setAttempted(true);
      return;
    }
    onApply(picksBack(receipts, bases, picks));
    onOpenChange(false);
  };

  const footer = (
    <Button className="w-full" data-testid="receiptcats-apply" disabled={picks.length === 0} onClick={apply}>
      {/* a long amount wraps as a whole onto a second line: cut off, the figure being applied would be lost */}
      <span className="text-center leading-tight">
        {t('receiptcats.apply')}{' '}
        <span className="whitespace-nowrap">
          · <span data-testid="receiptcats-placed">{fmt(placed)}</span>
        </span>
      </span>
    </Button>
  );

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange} title={t('receiptcats.title')} size="full" footer={footer} dirty={changed}>
        <div className="flex flex-col gap-3" data-testid="receiptcats-sheet">
          <p className="text-[13px] leading-snug text-ink-3" data-testid="receiptcats-rule">
            {t('receiptcats.rule')}
          </p>
          <CatsSummary
            netCents={netCents}
            leftCents={netCents - placed}
            settledCents={settledCents}
            overCents={fit.overCents}
            note={fit.note}
            pieces={fit.lines.some((line) => line.lowered)}
            restCatId={picks.length > 0 ? leftoverCat(picks, catalog) : undefined}
            fmt={fmt}
          />
          {lines.length + unpriced.length === 0 ? (
            <p className="px-1 pt-6 text-center text-[13px] text-ink-4" data-testid="receiptcats-empty">
              {t('receiptcats.noLines')}
            </p>
          ) : (
            <div>
              <SelectionBar
                ticked={selected.size}
                total={allLines.length}
                onAll={(all) => setSelected(new Set(all ? allLines : []))}
                onChange={() => setPicking(true)}
                out={outButton}
              >
                <Shortcuts
                  openCount={unfiled.length}
                  suggestCount={suggestible.length}
                  tickedOnly={selected.size > 0}
                  onSelectOpen={() => setSelected(new Set(unfiled))}
                  onSuggest={takeSuggestions}
                />
              </SelectionBar>
              <LineList
                rows={rows}
                typed={typedLines}
                groups={groups}
                cats={cats}
                selected={selected}
                suggestions={suggestions}
                fmt={fmt}
                currency={currency}
                attempted={attempted}
                onToggle={toggle}
                onSuggest={(index) => suggest([index])}
                onType={(index, text) => setTyped(new Map(typed).set(index, text))}
              />
            </div>
          )}
          {lines.length + unpriced.length > 0 && unfiled.length === allLines.length - struck.size && selected.size === 0 && (
            <p className="px-1 text-center text-[12px] text-ink-4" data-testid="receiptcats-hint">
              {t('receiptcats.pickFirst')}
            </p>
          )}
        </div>
      </Sheet>
      <CategoryPicker
        open={picking}
        onOpenChange={setPicking}
        direction="debit"
        noSpecials
        onPick={(catId) => {
          setCats(filedUnder(cats, selected, () => catId));
          setSelected(new Set());
          setPicking(false);
        }}
      />
    </>
  );
}
