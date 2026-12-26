import { useMemo, useState } from 'react';
import { useLang } from '@/i18n';
import type { TxView } from '@/db/types';
import type { Period } from '@/domain/periods';
import { addDays } from '@/domain/recurring';
import { cumulativeByDay, dayIndexOf, estimatedSinceDay, periodDays, reachedBy } from '@/domain/trends';
import type { EstimateLens } from '@/domain/trends';
import { markEstimated } from '@/features/currency/NotCountedNote';
import { MultiLine } from '@/ui/charts/MultiLine';
import type { ChartScrubTip } from '@/ui/charts/MultiLine';
import { fmtDay } from './format';

const everyDay = (days: number): string[] => Array.from({ length: days }, (_, i) => String(i + 1));
// a phone has no room for every day: it keeps the first and each week's end
const weekDays = (days: number): string[] => everyDay(days).map((day, i) => (i === 0 || (i + 1) % 7 === 0 ? day : ''));

type Translate = ReturnType<typeof useLang>['t'];

type Reached = Readonly<{ cents: number | null; estimated: boolean }>;

function calloutText(t: Translate, fmt: (cents: number) => string, now: Reached, before: Reached, day: number): string {
  if (now.cents === null) return before.cents === null ? '' : t('trends.prevOnly', { amount: markEstimated(fmt(before.cents), before.estimated), day });
  if (before.cents === null) return t('trends.thisOnly', { amount: markEstimated(fmt(now.cents), now.estimated), day });
  const diff = now.cents - before.cents;
  // a difference worked out with a converted amount is an estimate itself
  const amount = (cents: number): string => markEstimated(fmt(cents), now.estimated || before.estimated);
  if (diff < 0) return t('trends.aheadBy', { amount: amount(-diff), day });
  if (diff > 0) return t('trends.behindBy', { amount: amount(diff), day });
  return t('trends.levelWith', { day });
}

export function CompareView({
  graphId,
  periods,
  selected,
  txs,
  ids,
  today,
  color,
  fmt,
  lens,
}: Readonly<{
  graphId: string;
  periods: readonly Period[];
  selected: number;
  txs: readonly TxView[];
  ids: ReadonlySet<string> | null;
  today: string;
  color: string;
  fmt: (cents: number) => string;
  lens: EstimateLens;
}>) {
  const { t, lang } = useLang();
  const [scrubDay, setScrubDay] = useState<number | null>(null);
  const period = periods[selected];
  const previous = periods[selected - 1];
  // a finished period is read at its last day, the running one at today
  const cut = period.end <= today ? periodDays(period) - 1 : dayIndexOf(today, period);

  const model = useMemo(() => {
    if (!previous) return null;
    const window = periods.slice(Math.max(0, selected - 3), selected + 1);
    // every period of the list walked once — a scrub only looks values up
    const cumulatives = window.map((p) => cumulativeByDay(txs, p, ids, lens.inSpace));
    // a figure says "≈" from the day a converted payment went into its period's running sum
    const since = window.map((p) => estimatedSinceDay(txs, p, ids, lens));
    const estimatedAt = (i: number, day: number): boolean => {
      const from = since.at(i) ?? null;
      return from !== null && from <= day;
    };
    const current = cumulatives.at(-1) ?? [];
    const before = cumulatives.at(-2) ?? [];
    const days = Math.max(current.length, before.length);
    return {
      window,
      cumulatives,
      estimatedAt,
      currentValues: Array.from({ length: days }, (_, i) => (i <= cut && i < current.length ? current[i] : null)),
      previousValues: Array.from({ length: days }, (_, i) => (i < before.length ? before[i] : null)),
      days,
      at: Math.max(0, Math.min(cut, current.length - 1, before.length - 1)),
    };
  }, [previous, txs, period, ids, cut, periods, selected, lens]);

  if (!model) {
    return (
      <p className="py-6 text-center text-[12px] text-ink-4" data-testid={`trends-compare-callout-${graphId}`}>
        {t('trends.compareNone')}
      </p>
    );
  }
  const day = scrubDay ?? model.at;
  const now = model.currentValues[day] ?? null;
  const before = model.previousValues[day] ?? null;
  const callout = calloutText(t, fmt, { cents: now, estimated: model.estimatedAt(-1, day) }, { cents: before, estimated: model.estimatedAt(-2, day) }, day + 1);
  // the running period has not reached a later day yet: its row stands at today
  const rows = model.window.map((p, i) => {
    const at = i === model.window.length - 1 ? Math.min(day, cut) : day;
    return { period: p, cents: reachedBy(model.cumulatives[i], at), estimated: model.estimatedAt(i, at) };
  });
  const max = Math.max(1, ...rows.map((row) => row.cents));
  const tip = (index: number): ChartScrubTip => {
    const rowsAt = [
      { values: model.currentValues, start: period.start, color, dashed: false, at: -1 },
      { values: model.previousValues, start: previous.start, color: 'var(--m-ink-4)', dashed: true, at: -2 },
    ].flatMap((line) => {
      const cents = line.values[index];
      if (cents === null || cents === undefined) return [];
      const figure = markEstimated(fmt(cents), model.estimatedAt(line.at, index));
      return [{ color: line.color, dashed: line.dashed, text: `${fmtDay(addDays(line.start, index), lang)} · ${figure}` }];
    });
    return { title: t('trends.dayN', { day: index + 1 }), rows: rowsAt };
  };

  return (
    <div>
      <MultiLine
        testId={`trends-compare-chart-${graphId}`}
        series={[
          { values: model.currentValues, color },
          { values: model.previousValues, color: 'var(--m-ink-4)', dashed: true },
        ]}
        labels={everyDay(model.days)}
        narrowLabels={weekDays(model.days)}
        height={130}
        scrub={{ origin: model.at, tip, onScrub: setScrubDay, ariaLabel: t('trends.viewCompare'), sliderLabel: t('trends.scrubSlider') }}
      />
      <div className="mt-1 flex items-center gap-4 text-[11px] text-ink-4">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded" style={{ background: color }} /> {t('overview.thisPeriod')}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0 w-4 border-t-2 border-dashed border-ink-4" /> {t('trends.prevPeriod')}
        </span>
      </div>
      <p
        className={`mt-2 text-[13px] font-medium ${now !== null && before !== null && now > before ? 'text-negative' : 'text-accent-deep'}`}
        data-testid={`trends-compare-callout-${graphId}`}
      >
        {callout}
      </p>
      <div className="mt-3" data-testid={`trends-compare-rows-${graphId}`}>
        <div className="m-cap mb-1.5">{t('trends.sameDay')}</div>
        <div className="flex flex-col gap-1.5">
          {rows.map((row, i) => {
            const current = i === rows.length - 1;
            return (
              <div key={row.period.start} className="flex items-center gap-2 text-[11px]" data-testid={`trends-compare-row-${graphId}-${i}`}>
                <span className={`w-14 shrink-0 ${current ? 'font-semibold text-ink' : 'text-ink-3'}`}>{fmtDay(row.period.start, lang)}</span>
                <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-track">
                  <span
                    className="block h-full rounded-full"
                    style={{ width: `${(row.cents / max) * 100}%`, background: current ? color : 'var(--m-ink-4)' }}
                  />
                </span>
                <span className={`m-num w-20 shrink-0 text-right ${current ? 'font-semibold text-ink' : 'text-ink-3'}`}>{markEstimated(fmt(row.cents), row.estimated)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
