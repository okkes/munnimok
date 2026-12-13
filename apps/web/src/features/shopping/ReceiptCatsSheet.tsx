import { Fragment, useEffect, useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useLang } from '@/i18n';
import type { LineCat, ReceiptItem, ReceiptPick } from '@/db/types';
import { linesInPayment, receiptLines } from '@/domain/receiptCats';
import type { ReceiptLine } from '@/domain/receiptCats';
import { CategoryPicker } from '@/features/categories/CategoryPicker';
import { catParts, useCategories } from '@/features/categories/useCategories';
import { fmtCents, parseCents } from '@/lib/money';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { CatPath, useCatPath } from './ReceiptItems';

interface LineState {
  catId?: string;
  amountCents: number;
}

const seedLines = (lines: readonly ReceiptLine[], initial: readonly ReceiptPick[]): Map<number, LineState> =>
  new Map(
    lines.map((line) => {
      const pick = initial.find((p) => p.line === line.index);
      return [line.index, pick ? { catId: pick.catId, amountCents: pick.amountCents } : { amountCents: line.paidCents }];
    }),
  );

const toText = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

type Standing = 'done' | 'open' | 'over';

const standingOf = (leftCents: number): Standing => {
  if (leftCents < 0) return 'over';
  return leftCents === 0 ? 'done' : 'open';
};

const STANDING_TONE: Record<Standing, string> = {
  done: 'bg-accent-soft text-accent-deep',
  open: 'bg-bg-2 text-ink-2',
  over: 'bg-negative-soft text-negative',
};

const rowShape = (ticked: boolean, before: boolean, after: boolean): string => {
  if (!ticked) return '';
  return `bg-accent-soft ${before ? '' : 'rounded-t-xl'} ${after ? '' : 'rounded-b-xl'}`;
};

// the seam is always one pixel: ticking a line must not move the lines under the finger
const seamTone = (before: boolean, after: boolean): string => {
  if (before && after) return 'bg-accent-soft';
  return !before && !after ? 'mx-2.5 bg-line-2' : 'bg-transparent';
};

function ValueEditor({
  line,
  state,
  leftCents,
  currency,
  onAmount,
}: Readonly<{ line: ReceiptLine; state: LineState; leftCents: number; currency: string; onAmount: (cents: number) => void }>) {
  const { t, lang } = useLang();
  const [typed, setTyped] = useState(toText(state.amountCents));
  const set = (cents: number) => {
    setTyped(toText(cents));
    onAmount(cents);
  };
  const fill = state.catId ? state.amountCents + leftCents : leftCents;
  return (
    <div className="flex flex-wrap items-center gap-1.5 pb-2 pl-8" data-testid={`receiptcats-values-${line.index}`}>
      {line.printedCents !== line.paidCents && (
        <>
          <Chip selected={state.amountCents === line.paidCents} onClick={() => set(line.paidCents)} testId={`receiptcats-paid-${line.index}`}>
            {t('receiptcats.paid', { amount: fmtCents(line.paidCents, currency, lang) })}
          </Chip>
          <Chip selected={state.amountCents === line.printedCents} onClick={() => set(line.printedCents)} testId={`receiptcats-printed-${line.index}`}>
            {t('receiptcats.printed', { amount: fmtCents(line.printedCents, currency, lang) })}
          </Chip>
        </>
      )}
      {fill > 0 && fill !== state.amountCents && (
        <Chip selected={false} tone="warning" onClick={() => set(fill)} testId={`receiptcats-fill-${line.index}`}>
          {t('receiptcats.fill', { amount: fmtCents(fill, currency, lang) })}
        </Chip>
      )}
      <input
        data-testid={`receiptcats-typed-${line.index}`}
        aria-label={t('receiptcats.typed')}
        inputMode="decimal"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          const cents = parseCents(e.target.value);
          if (cents !== null && cents >= 0) onAmount(cents);
        }}
        className="m-num w-24 rounded-input border border-line bg-surface px-2 py-1 text-right text-[13px] text-ink"
      />
    </div>
  );
}

/** the lines' own sum stands in the Apply button: what is applied is said where it is applied */
function CatsSummary({
  netCents,
  leftCents,
  settledCents,
  restName,
  fmt,
}: Readonly<{ netCents: number; leftCents: number; settledCents: number; restName: string; fmt: (cents: number) => string }>) {
  const { t } = useLang();
  const standing = standingOf(leftCents);
  const said: Record<Standing, string> = {
    done: t('receiptcats.allFiled'),
    open: t('receiptcats.leftOf', { amount: fmt(leftCents) }),
    over: t('receiptcats.tooMuch', { amount: fmt(-leftCents) }),
  };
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
          data-state={standing}
          data-over={standing === 'over' ? 'true' : undefined}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-semibold ${STANDING_TONE[standing]}`}
        >
          {standing === 'done' && <Icon name="check" size={13} />}
          {said[standing]}
        </span>
      </div>
      {settledCents > 0 && (
        <p className="mt-2 text-[12px] leading-snug text-ink-3" data-testid="receiptcats-settled">
          {t('receiptcats.settledNote', { settled: fmt(settledCents), net: fmt(netCents) })}
        </p>
      )}
      {standing === 'over' && (
        <p className="mt-2 text-[12px] leading-snug text-negative" data-testid="receiptcats-over">
          {t('receiptcats.over', { amount: fmt(-leftCents) })}
        </p>
      )}
      {standing === 'open' && (
        <p className="mt-2 text-[12px] leading-snug text-ink-3" data-testid="receiptcats-rest">
          {t('receiptcats.rest', { name: restName })}
        </p>
      )}
    </section>
  );
}

function SelectionBar({
  ticked,
  total,
  onAll,
  onChange,
  children,
}: Readonly<{ ticked: number; total: number; onAll: (all: boolean) => void; onChange: () => void; children?: ReactNode }>) {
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
  onClear,
  onSuggest,
}: Readonly<{ index: number; tickId: string; catId?: string; suggestion?: string; onClear: () => void; onSuggest: () => void }>) {
  const { t } = useLang();
  const catPath = useCatPath();
  if (catId) {
    return (
      <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[12px] text-ink-3">
        <label htmlFor={tickId} className="min-w-0 cursor-pointer">
          <CatPath catId={catId} block testId={`receiptcats-cat-${index}`} />
        </label>
        <button
          type="button"
          data-testid={`receiptcats-clear-${index}`}
          aria-label={t('receiptcats.clear')}
          onClick={onClear}
          className="m-tap -my-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-none bg-transparent p-0 text-ink-4"
        >
          <Icon name="close" size={13} />
        </button>
      </div>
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

function LineRow({
  line,
  state,
  ticked,
  shape,
  suggestion,
  editing,
  amount,
  onToggle,
  onClear,
  onSuggest,
  onEdit,
  children,
}: Readonly<{
  line: ReceiptLine;
  state: LineState;
  ticked: boolean;
  shape: string;
  suggestion?: string;
  editing: boolean;
  amount: string;
  onToggle: () => void;
  onClear: () => void;
  onSuggest: () => void;
  onEdit: () => void;
  children?: ReactNode;
}>) {
  const tickId = useId();
  return (
    <div
      data-testid={`receiptcats-line-${line.index}`}
      data-filed={state.catId ? 'true' : undefined}
      data-ticked={ticked ? 'true' : undefined}
      className={`px-2.5 ${shape}`}
    >
      <div className="flex items-start gap-3 py-2.5">
        <input
          id={tickId}
          type="checkbox"
          data-testid={`receiptcats-tick-${line.index}`}
          aria-label={line.name}
          checked={ticked}
          onChange={onToggle}
          className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--m-accent-deep)]"
        />
        <div className="min-w-0 flex-1">
          <label
            htmlFor={tickId}
            data-testid={`receiptcats-name-${line.index}`}
            className="block cursor-pointer text-[13px] leading-snug font-semibold break-words text-ink"
          >
            {line.name}
          </label>
          <LineCategory index={line.index} tickId={tickId} catId={state.catId} suggestion={suggestion} onClear={onClear} onSuggest={onSuggest} />
        </div>
        <button
          type="button"
          data-testid={`receiptcats-amount-${line.index}`}
          aria-expanded={editing}
          onClick={onEdit}
          className="m-tap m-num flex shrink-0 items-center gap-1 border-none bg-transparent p-0 text-[13px] font-semibold text-ink"
        >
          {amount}
          <Icon name={editing ? 'chevron-up' : 'chevron-down'} size={14} color="var(--m-ink-4)" />
        </button>
      </div>
      {children}
    </div>
  );
}

/** #567: the transaction is what gets categorised, receipt lines are handles; they never claim more than it holds
 * (a partly paid-back payment has less to file). #718: changing the lines and applying them are two separate
 * places — the bar above the lines changes, the footer only ever applies */
export function ReceiptCatsSheet({
  open,
  onOpenChange,
  items,
  lineCats,
  receiptCents,
  currency,
  netCents,
  settledCents = 0,
  restCatId,
  initial,
  suggestions,
  onApply,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly ReceiptItem[] | undefined;
  /** the reader's answers: a discount comes off the products it names */
  lineCats?: Readonly<Record<string, LineCat>>;
  /** #712: the receipt's total where it is in another currency than the transaction: its lines are carried over to the
   *  whole payment (what was paid back included) in proportion, so every amount here is in the payment's money */
  receiptCents?: number;
  currency: string;
  netCents: number;
  /** what of the transaction was paid back — said, so the smaller amount explains itself */
  settledCents?: number;
  /** where the money no line claims stays */
  restCatId: string;
  initial: readonly ReceiptPick[];
  /** by line index: the category to suggest */
  suggestions: ReadonlyMap<number, string>;
  onApply: (picks: ReceiptPick[]) => void;
}>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  const lines = useMemo(() => {
    const own = receiptLines(items, lineCats);
    return receiptCents === undefined ? own : linesInPayment(own, receiptCents, netCents + settledCents);
  }, [items, lineCats, receiptCents, netCents, settledCents]);
  const [states, setStates] = useState<ReadonlyMap<number, LineState>>(new Map());
  const [seeded, setSeeded] = useState<ReadonlyMap<number, LineState>>(new Map());
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [valueFor, setValueFor] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    if (!open) return;
    const seed = seedLines(lines, initial);
    setStates(seed);
    setSeeded(seed);
    setSelected(new Set());
    setValueFor(null);
    // deliberately only on open: the sheet owns its lines while open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const stateOf = (index: number): LineState => states.get(index) ?? { amountCents: 0 };
  const patch = (indexes: Iterable<number>, change: (state: LineState) => LineState) => {
    const next = new Map(states);
    for (const index of indexes) next.set(index, change(stateOf(index)));
    setStates(next);
  };
  const toggle = (index: number) => {
    const next = new Set(selected);
    if (!next.delete(index)) next.add(index);
    setSelected(next);
  };
  const tickedAt = (at: number) => at >= 0 && at < lines.length && selected.has(lines[at].index);

  const filed = lines.filter((line) => stateOf(line.index).catId);
  const placed = filed.reduce((sum, line) => sum + stateOf(line.index).amountCents, 0);
  const left = netCents - placed;
  const unfiled = lines.filter((line) => !stateOf(line.index).catId);
  // #648: with lines ticked, the suggestions are taken for those alone
  const suggestible = unfiled.filter((line) => suggestions.has(line.index) && (selected.size === 0 || selected.has(line.index)));
  const fmt = (cents: number) => fmtCents(cents, currency, lang);
  // what was changed lives only here until Apply: leaving by a swipe, the backdrop or Escape asks first
  const changed = lines.some((line) => {
    const was = seeded.get(line.index);
    const now = states.get(line.index);
    return !!was && !!now && (was.catId !== now.catId || was.amountCents !== now.amountCents);
  });

  const takeSuggestions = () => {
    const next = new Map(states);
    for (const line of suggestible) next.set(line.index, { ...stateOf(line.index), catId: suggestions.get(line.index) });
    setStates(next);
    setSelected(new Set());
  };

  const apply = () => {
    onApply(
      filed
        .map((line) => ({ line: line.index, catId: stateOf(line.index).catId!, amountCents: stateOf(line.index).amountCents }))
        .filter((pick) => pick.amountCents > 0),
    );
    onOpenChange(false);
  };

  const footer = (
    <div className="flex flex-col gap-1.5">
      <Button className="w-full" data-testid="receiptcats-apply" disabled={left < 0 || filed.length === 0} onClick={apply}>
        {/* a long amount wraps as a whole onto a second line: cut off, the figure being applied would be lost */}
        <span className="text-center leading-tight">
          {t('receiptcats.apply')}{' '}
          <span className="whitespace-nowrap">
            · <span data-testid="receiptcats-placed">{fmt(placed)}</span>
          </span>
        </span>
      </Button>
      <p className="text-center text-[11px] leading-snug text-ink-4" data-testid="receiptcats-draft">
        {t('receiptcats.draft')}
      </p>
    </div>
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
            leftCents={left}
            settledCents={settledCents}
            restName={catParts(cats.byId(restCatId), cats, t).name}
            fmt={fmt}
          />
          {lines.length === 0 ? (
            <p className="px-1 pt-6 text-center text-[13px] text-ink-4" data-testid="receiptcats-empty">
              {t('receiptcats.noLines')}
            </p>
          ) : (
            <div>
              <SelectionBar
                ticked={selected.size}
                total={lines.length}
                onAll={(all) => setSelected(new Set(all ? lines.map((line) => line.index) : []))}
                onChange={() => setPicking(true)}
              >
                <Shortcuts
                  openCount={unfiled.length}
                  suggestCount={suggestible.length}
                  tickedOnly={selected.size > 0}
                  onSelectOpen={() => setSelected(new Set(unfiled.map((line) => line.index)))}
                  onSuggest={takeSuggestions}
                />
              </SelectionBar>
              <div className="rounded-b-card border border-t-0 border-line bg-surface p-1.5" data-testid="receiptcats-lines">
                {lines.map((line, at) => {
                  const state = stateOf(line.index);
                  const ticked = tickedAt(at);
                  const suggestion = state.catId ? undefined : suggestions.get(line.index);
                  return (
                    <Fragment key={line.index}>
                      {at > 0 && <div aria-hidden className={`h-px ${seamTone(tickedAt(at - 1), ticked)}`} />}
                      <LineRow
                        line={line}
                        state={state}
                        ticked={ticked}
                        shape={rowShape(ticked, tickedAt(at - 1), tickedAt(at + 1))}
                        suggestion={suggestion}
                        editing={valueFor === line.index}
                        amount={fmt(state.amountCents)}
                        onToggle={() => toggle(line.index)}
                        onClear={() => patch([line.index], (s) => ({ amountCents: s.amountCents }))}
                        onSuggest={() => patch([line.index], (s) => ({ ...s, catId: suggestion }))}
                        onEdit={() => setValueFor(valueFor === line.index ? null : line.index)}
                      >
                        {valueFor === line.index && (
                          <ValueEditor
                            line={line}
                            state={state}
                            leftCents={left}
                            currency={currency}
                            onAmount={(cents) => patch([line.index], (s) => ({ ...s, amountCents: cents }))}
                          />
                        )}
                      </LineRow>
                    </Fragment>
                  );
                })}
              </div>
            </div>
          )}
          {lines.length > 0 && filed.length === 0 && selected.size === 0 && (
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
          patch(selected, (state) => ({ ...state, catId }));
          setSelected(new Set());
          setPicking(false);
        }}
      />
    </>
  );
}
