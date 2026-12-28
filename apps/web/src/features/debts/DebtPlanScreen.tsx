import { useMemo, useState } from 'react';
import { minorOfMajor, roundToMajor } from '@/domain/currency';
import { localDate } from '@/domain/periods';
import { centsToInput, fieldCents } from '@/lib/money';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import type { TranslationKey } from '@/i18n/en';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useLoanStatuses } from '@/application/debts';
import type { LoanStatus } from '@/application/debts';
import { localToday } from '@/application/recurring';
import { logActivity } from '@/application/activity';
import {
  STRATEGIES,
  STRESS_LEVELS,
  axisTicks,
  chartAxis,
  compareStrategies,
  extraForDebtBy,
  extraForPlanBy,
  extraLadder,
  monthAfter,
  monthsUntil,
  raisedPayment,
  sampleWalk,
  simulateBaseline,
  simulateDebtAlone,
  simulatePlan,
  planDebtsIn,
} from '@/domain/debtPlan';
import type {
  AloneResult,
  ChartAxis,
  ChartTick,
  DebtOutcome,
  DebtStress,
  PayoffStrategy,
  PlanDebt,
  PlanResult,
  RaisedPayment,
  WalkPoint,
} from '@/domain/debtPlan';
import type { AccountRow, RecurringEvery } from '@/db/types';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useRateBook } from '@/application/fxBook';
import { compactMoney } from '@/features/trends/format';
import { HelpButton } from '@/features/help/HelpButton';
import { LoanTile } from './DebtsScreen';
import { PayoffChart } from './PayoffChart';
import { OthersLoanNote, useLoanWritable } from './sharedLoan';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Chip, HeroCard, Tile } from '@/ui/primitives';
import { AmountInput } from '@/ui/AmountInput';
import { MonthField } from '@/ui/MonthField';
import { Switch } from '@/ui/Switch';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';

type Translate = ReturnType<typeof useLang>['t'];
/** the texts that count months; each has a singular beside it */
type MonthsKey = 'debtplan.monthsInterest' | 'debtplan.vsMinimum' | 'debtplan.numbers.months' | 'debtplan.numbers.earlier' | 'debtplan.ladderGain';
type Money = (cents: number) => string;
/** "Mar 2030" for the month `n` months from today */
type MonthName = (months: number) => string;

/** what the person tried last time, per space and device — a convenience, never the truth */
interface PlanInputs {
  strategy: PayoffStrategy;
  extraCents: number;
  lumpCents: number;
  extraByDebt: Record<string, number>;
  /** a paid-off loan's payment flows on to the next loan */
  rollover: boolean;
}
const DEFAULT_INPUTS: PlanInputs = { strategy: 'avalanche', extraCents: 0, lumpCents: 0, extraByDebt: {}, rollover: true };
const inputsKey = (spaceId: string) => `munni_debtplan_${spaceId}`;
const cents = (raw: unknown): number => (typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0);
function readExtraByDebt(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const amount = cents(value);
    if (amount > 0) out[id] = amount;
  }
  return out;
}
function readInputs(spaceId: string): PlanInputs {
  try {
    const raw = localStorage.getItem(inputsKey(spaceId));
    if (!raw) return DEFAULT_INPUTS;
    const parsed = JSON.parse(raw) as Partial<PlanInputs>;
    return {
      strategy: STRATEGIES.includes(parsed.strategy as PayoffStrategy) ? (parsed.strategy as PayoffStrategy) : 'avalanche',
      extraCents: cents(parsed.extraCents),
      lumpCents: cents(parsed.lumpCents),
      extraByDebt: readExtraByDebt(parsed.extraByDebt),
      // inputs stored before the switch existed keep the premise
      rollover: parsed.rollover !== false,
    };
  } catch {
    return DEFAULT_INPUTS;
  }
}
function writeInputs(spaceId: string, inputs: PlanInputs) {
  try {
    localStorage.setItem(inputsKey(spaceId), JSON.stringify(inputs));
  } catch {
    // storage blocked: the inputs live for this visit only
  }
}

// whole units of the plan's currency, in minor units only once that currency is known
const EXTRA_CHIPS = [25, 50, 100, 250];
const DEBT_EXTRA_CHIPS = [25, 50, 100];
const LADDER = [25, 50, 100, 250];
const SLIDER_STEP = 5;
const DEBT_SLIDER_REACH = 500;
const PLAN_SLIDER_REACH = 1000;
const inMinor = (majors: readonly number[], currency: string): number[] => majors.map((major) => minorOfMajor(major, currency));
const STRATEGY_COPY: Record<PayoffStrategy, { name: TranslationKey; sub: TranslationKey }> = {
  avalanche: { name: 'debtplan.avalanche', sub: 'debtplan.avalancheSub' },
  snowball: { name: 'debtplan.snowball', sub: 'debtplan.snowballSub' },
  tsunami: { name: 'debtplan.tsunami', sub: 'debtplan.tsunamiSub' },
};
const STRESS_COPY: Record<DebtStress, TranslationKey> = {
  1: 'debtplan.stress1',
  2: 'debtplan.stress2',
  3: 'debtplan.stress3',
  4: 'debtplan.stress4',
  5: 'debtplan.stress5',
};
const CADENCE_COPY: Record<RecurringEvery, { one: TranslationKey; many: TranslationKey }> = {
  week: { one: 'recurring.everyWeek', many: 'recurring.everyNWeeks' },
  month: { one: 'recurring.everyMonth', many: 'recurring.everyNMonths' },
  year: { one: 'recurring.everyYear', many: 'recurring.everyNYears' },
};

const parseEuros = (text: string, currency: string, lang: Lang): number => {
  const cents = fieldCents(text, currency, lang);
  return cents !== null && cents >= 0 ? cents : 0;
};
/** the extra fields take whole units of the plan's currency, written as every amount field writes one */
const wholeText = (amount: number, currency: string, lang: Lang): string => (amount ? centsToInput(roundToMajor(amount, currency), currency, lang) : '');

/** the space row arrives after the first render: a kept amount is written again once its currency is known */
function useWholeText(amount: number, currency: string): [string, Dispatch<SetStateAction<string>>] {
  const { lang } = useLang();
  const [text, setText] = useState(() => wholeText(amount, currency, lang));
  const [shownIn, setShownIn] = useState(currency);
  if (shownIn !== currency) {
    setShownIn(currency);
    setText(wholeText(amount, currency, lang));
  }
  return [text, setText];
}

const sumExtras = (extras: Record<string, number>, debts: readonly PlanDebt[]): number => debts.reduce((sum, d) => sum + (extras[d.id] ?? 0), 0);

const monthName = (lang: Lang, today: string, months: number): string =>
  localDate(`${monthAfter(today, months)}-01`).toLocaleDateString(LOCALES[lang], { month: 'short', year: 'numeric' });
const wordMonth = (lang: Lang, yyyymm: string): string => {
  const month = localDate(`${yyyymm}-01`).toLocaleDateString(LOCALES[lang], { month: 'short' });
  return `${month} ’${yyyymm.slice(2, 4)}`;
};

interface ChartModel {
  axis: ChartAxis;
  plan: WalkPoint[];
  base: WalkPoint[];
  planLanded: boolean;
  baseLanded: boolean;
  ticks: ChartTick[];
}

// the axis always reaches the end of the minimums line (far ends on a compressed tail) (#513)
// month labels (yyyy-mm) are worded here
function chartModel(planWalk: readonly number[], planEnd: number | null, baseWalk: readonly number[], baseEnd: number | null, today: string, lang: Lang): ChartModel {
  const axis = chartAxis(planEnd ?? planWalk.length - 1, baseEnd ?? baseWalk.length - 1);
  const ticks = axisTicks(axis, today).map((tick) => (tick.label.length === 7 ? { ...tick, label: wordMonth(lang, tick.label) } : tick));
  return {
    axis,
    plan: sampleWalk(planWalk, planEnd !== null, axis),
    base: sampleWalk(baseWalk, baseEnd !== null, axis),
    planLanded: planEnd !== null,
    baseLanded: baseEnd !== null,
    ticks,
  };
}

const monthsText = (t: Translate, key: MonthsKey, months: number, vars?: Record<string, string>): string =>
  months === 1 ? t(`${key}One`, vars) : t(key, { months, ...vars });

function savings(t: Translate, plan: PlanResult, baseline: PlanResult, money: Money, gainKey: 'debtplan.vsMinimum' | 'debtplan.ladderGain'): string {
  const months = plan.months !== null && baseline.months !== null ? baseline.months - plan.months : null;
  const interest = baseline.totalInterestCents - plan.totalInterestCents;
  if (months === null) return t('debtplan.vsMinimumUnknown');
  if (months <= 0 && interest <= 0) return t('debtplan.vsMinimumSame');
  return monthsText(t, gainKey, months, { interest: money(Math.max(0, interest)) });
}

function ChartLegend({ plan, base, testId }: Readonly<{ plan: string; base: string; testId?: string }>) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-3" data-testid={testId}>
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-0.5 w-4 rounded bg-accent" />
        {plan}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-block w-4 border-t border-dashed border-ink-4" />
        {base}
      </span>
    </div>
  );
}

/** value and sub line are one line each and the sub is always present:
 * a changing number never makes the card taller (#539) */
function Fact({ label, value, sub, testId }: Readonly<{ label: string; value: string; sub?: string; testId?: string }>) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <div className="m-cap">{label}</div>
      <div className="m-num truncate text-[13px] font-semibold text-ink" title={value}>
        {value}
      </div>
      <div className="m-num truncate text-[11px] text-ink-3" title={sub}>
        {sub ?? <>&nbsp;</>}
      </div>
    </div>
  );
}

const INPUT_CLASS = 'h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3';

function aloneEnd(t: Translate, debt: PlanDebt, r: AloneResult, date: MonthName): string {
  if (r.stuck) return t('debtplan.neverPaid');
  if (r.months === null) return debt.noFixedPayment ? t('debts.noFixedPayment') : t('debtplan.freeNever');
  return t('debtplan.paidOff', { date: date(r.months) });
}

/** a plan that never ends: a payment losing to its interest, or (#683) a loan nothing is paid into */
const neverHintKey = (plan: PlanResult, debts: readonly PlanDebt[]): 'debtplan.stuckHint' | 'debtplan.noFixedHint' =>
  !plan.debts.some((d) => d.stuck) && debts.some((d) => d.noFixedPayment) ? 'debtplan.noFixedHint' : 'debtplan.stuckHint';

function perMonthSubOf(t: Translate, debt: PlanDebt, extraCents: number, money: Money): string | undefined {
  if (extraCents <= 0) return undefined;
  return debt.noFixedPayment ? t('debts.noFixedPayment') : `${money(debt.minMonthlyCents)} + ${money(extraCents)}`;
}

function minimumLegendOf(t: Translate, debt: PlanDebt, minimum: AloneResult, date: MonthName): string {
  if (debt.noFixedPayment) return t('debts.noFixedPayment');
  return minimum.months === null ? t('debtplan.minAloneNever') : t('debtplan.minAloneFree', { date: date(minimum.months) });
}

function vsMinimum(t: Translate, alone: AloneResult, minimum: AloneResult, extraCents: number, money: Money, date: MonthName): { value: string; sub?: string } {
  if (extraCents <= 0) return { value: t('debtplan.numbers.noExtra') };
  if (alone.months === null) return { value: t('debtplan.numbers.never') };
  if (minimum.months === null) return { value: t('debtplan.ladderUnstuck', { date: date(alone.months) }) };
  return {
    value: monthsText(t, 'debtplan.numbers.earlier', minimum.months - alone.months),
    sub: t('debtplan.numbers.lessInterest', { interest: money(Math.max(0, minimum.interestCents - alone.interestCents)) }),
  };
}

interface DebtNumbersProps {
  debt: PlanDebt;
  alone: AloneResult;
  minimum: AloneResult;
  extraCents: number;
  money: Money;
  date: MonthName;
  testId: string;
}

function DebtNumbers({ debt, alone, minimum, extraCents, money, date, testId }: Readonly<DebtNumbersProps>) {
  const { t } = useLang();
  // #530: what is owed hides with the sensitive figures; payments and interest stay
  const owed = useDisplayMoney().sensitive(money);
  // #683: with nothing fixed and nothing added, when it is paid off is the person's to say
  const whenever = debt.noFixedPayment && extraCents <= 0;
  const perMonthSub = perMonthSubOf(t, debt, extraCents, money);
  const perMonth = whenever ? t('debts.noFixedPayment') : money(alone.monthlyCents);
  const never = whenever ? t('debts.upToYou') : t('debtplan.numbers.never');
  const paidOff = alone.months === null ? never : date(alone.months);
  const paidOffSub = alone.months === null ? undefined : monthsText(t, 'debtplan.numbers.months', alone.months);
  const gain = vsMinimum(t, alone, minimum, extraCents, money, date);
  // #539: two columns — a phone's third of a card wrapped "45 months earlier · €596 less interest" over three lines
  return (
    <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2" data-testid={testId}>
      <Fact label={t('debtplan.numbers.owed')} value={owed(debt.balanceCents)} />
      <Fact label={t('debtplan.numbers.rate')} value={debt.aprKnown ? `${debt.aprPct}%` : t('debtplan.numbers.noRate')} />
      <Fact label={t('debtplan.numbers.perMonth')} value={perMonth} sub={perMonthSub} />
      <Fact label={t('debtplan.numbers.interest')} value={money(alone.interestCents)} />
      <Fact label={t('debtplan.numbers.paidOff')} value={paidOff} sub={paidOffSub} />
      <Fact label={t('debtplan.numbers.vsMin')} value={gain.value} sub={gain.sub} />
    </div>
  );
}

/** a picked end month and the extra it takes (null: no amount gets there) */
interface ByDate {
  month: string;
  extra: number | null;
}

const MONTH_INPUT = /^\d{4}-\d{2}$/;

function byDateNote(t: Translate, byDate: ByDate | null, money: Money, date: MonthName, today: string): string {
  if (!byDate) return t('debtplan.byDateHint');
  if (byDate.extra === null) return t('debtplan.byDateTooSoon');
  const when = date(monthsUntil(today, byDate.month));
  return byDate.extra === 0 ? t('debtplan.byDateAsIs', { date: when }) : t('debtplan.byDateExtra', { amount: money(byDate.extra), date: when });
}

// the note keeps two lines' room so a pick never moves the card (#539)
function EndMonthRow({ label, value, today, note, onPick, testId }: Readonly<{ label: string; value: string; today: string; note: string; onPick: (month: string) => void; testId: string }>) {
  return (
    <div className="mt-3">
      <span className="block text-[12px] text-ink-3">{label}</span>
      <MonthField testId={testId} label={label} min={monthAfter(today, 1)} value={value} onPick={onPick} />
      <p className="mt-1 min-h-[30px] text-[11px] leading-snug text-ink-3" data-testid={`${testId}-note`}>
        {note}
      </p>
    </div>
  );
}

function applyBody(t: Translate, account: AccountRow, extraCents: number, raised: RaisedPayment, money: Money): string {
  const now = money(account.paymentCents ?? 0);
  const amount = money(raised.paymentCents);
  if (raised.perYear === 12) return t('debtplan.applyBody', { amount, now, extra: money(extraCents) });
  const keys = CADENCE_COPY[account.paymentEvery ?? 'month'];
  const n = account.paymentEveryN ?? 1;
  const cadence = n > 1 ? t(keys.many, { n }) : t(keys.one);
  return t('debtplan.applyBodyEvery', { cadence, monthly: money(extraCents), extra: money(raised.extraCents), amount, now });
}

interface DebtCardProps {
  outcome: DebtOutcome;
  account: AccountRow;
  debt: PlanDebt;
  extraCents: number;
  onExtra: (cents: number) => void;
  /** write the raised payment to the loan — absent where the space is read-only (#505) */
  onApply?: (paymentCents: number) => Promise<void>;
  today: string;
  money: Money;
  /** the chart scale's short amounts */
  short: Money;
  /** the plan's, which is the space's */
  currency: string;
  stress?: ReactNode;
  /** stands where Apply would: the loan is another member's to change */
  ownerNote?: ReactNode;
}

// walked alone (minimum + its own extra) so no other card moves this one
// the combined plan lives on the overall card
function DebtCard({ outcome, account, debt, extraCents, onExtra, onApply, today, money, short, currency, stress, ownerNote }: Readonly<DebtCardProps>) {
  const { t, lang } = useLang();
  // #530: the balance and the chart's scale hide with the sensitive figures
  const { sensitive } = useDisplayMoney();
  const owed = sensitive(money);
  const [text, setText] = useWholeText(extraCents, currency);
  const [confirming, setConfirming] = useState(false);
  const applying = useWriteFailure('loan-payment');
  const alone = useMemo(() => simulateDebtAlone(debt, extraCents), [debt, extraCents]);
  const minimum = useMemo(() => simulateDebtAlone(debt, 0), [debt]);
  const chart = useMemo(() => chartModel(alone.balances, alone.months, minimum.balances, minimum.months, today, lang), [alone, minimum, today, lang]);
  const date: MonthName = (months) => monthName(lang, today, months);
  const sliderMax = Math.max(minorOfMajor(DEBT_SLIDER_REACH, currency), debt.minMonthlyCents * 2);
  const [byDate, setByDate] = useState<ByDate | null>(null);
  const setAmount = (amount: number) => {
    setText(wholeText(amount, currency, lang));
    onExtra(amount);
  };
  // an amount picked by hand is no longer the end month's answer
  const pick = (amount: number) => {
    setByDate(null);
    setAmount(amount);
  };
  const pickMonth = (month: string) => {
    if (!MONTH_INPUT.test(month)) {
      setByDate(null);
      return;
    }
    const extra = extraForDebtBy(debt, monthsUntil(today, month));
    setByDate({ month, extra });
    if (extra !== null) setAmount(extra);
  };
  const raised = raisedPayment(account, extraCents);
  const apply = async () => {
    if (!onApply) return;
    const stored = await applying.run(() => onApply(raised.paymentCents));
    setConfirming(false);
    // the extra IS the payment now: the card starts over from the raised minimum. Not stored, it stays for another try
    if (stored) pick(0);
  };
  const rate = debt.aprKnown ? `${debt.aprPct}% ${t('debts.aprShort')}` : t('debtplan.noRate');
  const minimumLegend = minimumLegendOf(t, debt, minimum, date);
  return (
    <div className="rounded-card border border-line bg-surface p-3" data-testid={`debtplan-order-${outcome.id}`}>
      <div className="flex items-center gap-3">
        <span className="m-num w-5 shrink-0 text-center text-[12px] font-semibold text-ink-3">{outcome.order}</span>
        <LoanTile account={account} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[14px] font-semibold text-ink">{account.name}</span>
            <span className="m-num shrink-0 text-[13px] text-ink">{owed(debt.balanceCents)}</span>
          </span>
          {/* one line whatever it says (#539) */}
          <span className="block truncate text-[11px] text-ink-3" data-testid={`debtplan-debt-end-${outcome.id}`}>
            {rate} · {aloneEnd(t, debt, alone, date)}
          </span>
        </span>
      </div>
      <div className="mt-2">
        <PayoffChart
          testId={`debtplan-debt-chart-${outcome.id}`}
          height={90}
          axis={chart.axis}
          ticks={chart.ticks}
          scale={sensitive(short)}
          series={[
            { points: chart.base, landed: chart.baseLanded, color: 'var(--m-ink-4)', dashed: true, testId: `debtplan-debt-chart-min-${outcome.id}` },
            { points: chart.plan, landed: chart.planLanded, color: 'var(--m-accent)', testId: `debtplan-debt-chart-plan-${outcome.id}` },
          ]}
        />
      </div>
      <ChartLegend plan={t('debtplan.legendOwn')} base={minimumLegend} testId={`debtplan-debt-legend-${outcome.id}`} />
      <p className="mt-1 text-[11px] text-ink-3" data-testid={`debtplan-debt-alone-${outcome.id}`}>
        {t('debtplan.alone')}
      </p>
      <DebtNumbers debt={debt} alone={alone} minimum={minimum} extraCents={extraCents} money={money} date={date} testId={`debtplan-debt-numbers-${outcome.id}`} />
      <input
        data-testid={`debtplan-debt-slider-${outcome.id}`}
        type="range"
        min={0}
        max={sliderMax}
        step={minorOfMajor(SLIDER_STEP, currency)}
        value={Math.min(extraCents, sliderMax)}
        onChange={(e) => pick(Number(e.target.value))}
        aria-label={t('debtplan.slider')}
        className="mt-3 w-full accent-[var(--m-accent)]"
      />
      <label className="mt-2 block text-[12px] text-ink-3">
        {t('debtplan.extraFor')}
        {/* the plan's currency arrives with the space row: a load, never a change the person made */}
        <AmountInput
          key={currency}
          testId={`debtplan-debt-extra-${outcome.id}`}
          entry="decimal"
          currency={currency}
          label={t('debtplan.extraFor')}
          value={text}
          onValue={(typed) => {
            setByDate(null);
            setText(typed);
            onExtra(parseEuros(typed, currency, lang));
          }}
          wrapClassName="mt-1"
          className={INPUT_CLASS}
        />
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        {inMinor(DEBT_EXTRA_CHIPS, currency).map((amount) => (
          <Chip key={amount} selected={extraCents === amount} onClick={() => pick(amount)} testId={`debtplan-debt-extra-chip-${outcome.id}-${amount}`}>
            +{money(amount)}
          </Chip>
        ))}
      </div>
      <EndMonthRow
        label={t('debtplan.byDate')}
        value={byDate?.month ?? ''}
        today={today}
        note={byDateNote(t, byDate, money, date, today)}
        onPick={pickMonth}
        testId={`debtplan-debt-by-${outcome.id}`}
      />
      {onApply && (
        <Button variant="outline" size="sm" className="mt-1 w-full" disabled={extraCents <= 0} data-testid={`debtplan-debt-apply-${outcome.id}`} onClick={() => setConfirming(true)}>
          {t('debtplan.apply')}
        </Button>
      )}
      <WriteFailedNote show={applying.failed} testId={`debtplan-apply-failed-${outcome.id}`} className="mt-1" />
      {ownerNote}
      {stress}
      {/* a raised payment is undone on the loan's edit sheet: no cooldown, the sheet is the pause */}
      <DangerConfirmSheet
        open={confirming}
        onOpenChange={setConfirming}
        title={t('debtplan.applyTitle', { name: account.name })}
        body={applyBody(t, account, extraCents, raised, money)}
        confirmLabel={t('debtplan.applyConfirm')}
        onConfirm={() => void apply()}
        testId={`debtplan-apply-${outcome.id}`}
        cooldown={0}
      />
    </div>
  );
}

interface PayoffOrderProps {
  plan: PlanResult;
  debts: readonly PlanDebt[];
  statuses: readonly LoanStatus[];
  strategy: PayoffStrategy;
  extraByDebt: Record<string, number>;
  onExtra: (id: string, cents: number) => void;
  /** #505: Apply and the weights write the loan — both absent where the space is read-only */
  onApply?: (id: string, paymentCents: number) => Promise<void>;
  onStress?: (id: string, level: DebtStress) => Promise<void>;
  /** false for a loan whose own row is another member's to change */
  writable: (account: AccountRow) => boolean;
  today: string;
  money: Money;
  short: Money;
  currency: string;
}

/** how much a debt weighs on the person; inert where the loan is not theirs to change */
function StressChips({ account, onStress }: Readonly<{ account: AccountRow; onStress?: (id: string, level: DebtStress) => Promise<void> }>) {
  const { t } = useLang();
  const failure = useWriteFailure('debt-weight');
  return (
    <>
      <div className="mt-3 flex items-center gap-1.5" inert={onStress ? undefined : true}>
        <span className="mr-1 text-[11px] text-ink-3">{t('debtplan.stress')}</span>
        {STRESS_LEVELS.map((level) => (
          <Chip
            key={level}
            selected={account.debtStress === level}
            onClick={() => onStress && void failure.run(() => onStress(account.id, level))}
            testId={`debtplan-stress-${account.id}-${level}`}
            className="px-2.5"
          >
            {level === 1 || level === 5 ? t(STRESS_COPY[level]) : String(level)}
          </Chip>
        ))}
      </div>
      <WriteFailedNote show={failure.failed} testId={`debtplan-stress-failed-${account.id}`} className="mt-1" />
    </>
  );
}

function PayoffOrder({ plan, debts, statuses, strategy, extraByDebt, onExtra, onApply, onStress, writable, today, money, short, currency }: Readonly<PayoffOrderProps>) {
  const { t } = useLang();
  return (
    <div className="mt-3" data-testid="debtplan-order">
      <div className="m-cap mb-1">{t('debtplan.order')}</div>
      <p className="mb-2 text-[12px] text-ink-3">{strategy === 'tsunami' ? t('debtplan.stressHint') : t('debtplan.orderHint')}</p>
      <div className="flex flex-col gap-2">
        {plan.debts.map((outcome) => {
          const status = statuses.find((s) => s.account.id === outcome.id);
          const debt = debts.find((d) => d.id === outcome.id);
          if (!status || !debt) return null;
          const open = writable(status.account);
          return (
            <DebtCard
              key={outcome.id}
              outcome={outcome}
              account={status.account}
              debt={debt}
              extraCents={extraByDebt[outcome.id] ?? 0}
              onExtra={(amount) => onExtra(outcome.id, amount)}
              onApply={onApply && open ? (paymentCents) => onApply(outcome.id, paymentCents) : undefined}
              today={today}
              money={money}
              short={short}
              currency={currency}
              stress={strategy === 'tsunami' ? <StressChips account={status.account} onStress={open ? onStress : undefined} /> : undefined}
              ownerNote={onApply && !open ? <OthersLoanNote account={status.account} testId={`debtplan-owner-${outcome.id}`} className="mt-2" /> : undefined}
            />
          );
        })}
      </div>
    </div>
  );
}

interface OverallCardProps {
  chart: ChartModel;
  plan: PlanResult;
  baseline: PlanResult;
  /** minimums and every extra, per month */
  budget: number;
  rollover: boolean;
  onRollover: () => void;
  money: Money;
  short: Money;
  date: MonthName;
}

// the rollover switch: with it on the plan beats the minimums even with no extra, so the overall card says why
function OverallCard({ chart, plan, baseline, budget, rollover, onRollover, money, short, date }: Readonly<OverallCardProps>) {
  const { t } = useLang();
  // #530: what is owed and the chart's scale hide with the sensitive figures
  const { sensitive } = useDisplayMoney();
  const owed = sensitive(money);
  const free = (r: PlanResult) => (r.months === null ? t('debtplan.numbers.never') : date(r.months));
  const baseLegend = baseline.months === null ? t('debtplan.baselineNever') : t('debtplan.baselineFree', { date: date(baseline.months) });
  return (
    <div className="mt-3 rounded-card border border-line bg-surface p-4" data-testid="debtplan-overall">
      <div className="m-cap">{t('debtplan.overall')}</div>
      <div className="mt-2">
        <PayoffChart
          testId="debtplan-chart"
          height={150}
          axis={chart.axis}
          ticks={chart.ticks}
          scale={sensitive(short)}
          series={[
            { points: chart.base, landed: chart.baseLanded, color: 'var(--m-ink-4)', dashed: true, testId: 'debtplan-chart-baseline' },
            { points: chart.plan, landed: chart.planLanded, color: 'var(--m-accent)', testId: 'debtplan-chart-plan' },
          ]}
        />
      </div>
      <ChartLegend plan={t('debtplan.chartPlan')} base={baseLegend} testId="debtplan-chart-legend" />
      <div className="mt-3 border-t border-line-2 pt-3" data-testid="debtplan-overall-numbers">
        <div className="flex items-baseline justify-between">
          <span className="m-cap">{t('debtplan.numbers.owed')}</span>
          <span className="m-num text-[13px] font-semibold text-ink">{owed(plan.balances[0] ?? 0)}</span>
        </div>
        <div className="mt-2 grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-1 text-[12px]">
          <span />
          <span className="m-cap text-right">{t('debtplan.chartPlan')}</span>
          <span className="m-cap text-right">{t('debtplan.numbers.minOnly')}</span>
          <span className="text-ink-3">{t('debtplan.numbers.perMonth')}</span>
          <span className="m-num text-right font-semibold text-ink">{money(budget)}</span>
          <span className="m-num text-right text-ink-3">{money(plan.minimumsCents)}</span>
          <span className="text-ink-3">{t('debtplan.numbers.debtFree')}</span>
          <span className="m-num text-right font-semibold text-ink" data-testid="debtplan-overall-free">
            {free(plan)}
          </span>
          <span className="m-num text-right text-ink-3">{free(baseline)}</span>
          <span className="text-ink-3">{t('debtplan.numbers.interest')}</span>
          <span className="m-num text-right font-semibold text-ink">{money(plan.totalInterestCents)}</span>
          <span className="m-num text-right text-ink-3">{money(baseline.totalInterestCents)}</span>
        </div>
        {/* two lines' room whatever it says — the slider above never moves the cards below (#539) */}
        <p className="mt-2 min-h-[34px] text-[12px] text-ink-3" data-testid="debtplan-overall-saved">
          {savings(t, plan, baseline, money, 'debtplan.ladderGain')}
        </p>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-line-2 pt-3">
        <span className="text-[12px] text-ink-2">{t('debtplan.rollover')}</span>
        <Switch on={rollover} label={t('debtplan.rollover')} testId="debtplan-rollover" onToggle={onRollover} />
      </div>
      <p className="mt-2 text-[11px] text-ink-3" data-testid="debtplan-rollover-hint">
        {rollover ? t('debtplan.rolloverHint', { amount: money(budget) }) : t('debtplan.rolloverOff')}
      </p>
    </div>
  );
}

export function DebtPlanScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, repo, spaceId } = useData();
  const statuses = useLoanStatuses();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const currency = space?.currency ?? 'EUR';
  const { fmt } = useDisplayMoney();
  const rates = useRateBook();
  // loans in other currencies are walked in the space's, converted at the latest rate; one without a rate is left out
  const planned = useMemo(() => planDebtsIn(statuses ?? [], currency, rates), [statuses, currency, rates]);
  const money: Money = (amount) => markEstimated(fmt(amount, currency), planned.estimated);
  const short: Money = (amount) => compactMoney(amount, currency, lang);
  const today = localToday();
  // #505: the plan stays a what-if for a reader — what it writes to the loans does not
  const canEdit = useCanEdit();
  const loanWritable = useLoanWritable();
  const [inputs, setInputs] = useState<PlanInputs>(() => readInputs(spaceId));
  const [extraText, setExtraText] = useWholeText(inputs.extraCents, currency);
  const [lumpText, setLumpText] = useWholeText(inputs.lumpCents, currency);
  const update = (patch: Partial<PlanInputs>) => {
    setInputs((prev) => {
      const next = { ...prev, ...patch };
      writeInputs(spaceId, next);
      return next;
    });
  };
  const [freeBy, setFreeBy] = useState<ByDate | null>(null);
  const applyExtra = (amount: number) => {
    update({ extraCents: amount });
    setExtraText(wholeText(amount, currency, lang));
  };
  // an amount picked by hand is no longer the end month's answer
  const setExtra = (amount: number) => {
    setFreeBy(null);
    applyExtra(amount);
  };
  /** a change to the plan itself: a debt-free month worked out before no longer holds */
  const changePlan = (patch: Partial<PlanInputs>) => {
    setFreeBy(null);
    update(patch);
  };
  const setDebtExtra = (id: string, amount: number) => {
    setFreeBy(null);
    setInputs((prev) => {
      const kept = Object.entries(prev.extraByDebt).filter(([debtId]) => debtId !== id);
      const extraByDebt = Object.fromEntries(amount > 0 ? [...kept, [id, amount]] : kept);
      const next = { ...prev, extraByDebt };
      writeInputs(spaceId, next);
      return next;
    });
  };

  const debts: PlanDebt[] = planned.debts;
  const options = useMemo(
    () => ({ extraMonthlyCents: inputs.extraCents, lumpSumCents: inputs.lumpCents, extraByDebtCents: inputs.extraByDebt, rollover: inputs.rollover }),
    [inputs.extraCents, inputs.lumpCents, inputs.extraByDebt, inputs.rollover],
  );
  const plan = useMemo(() => simulatePlan(debts, { ...options, strategy: inputs.strategy }), [debts, options, inputs.strategy]);
  const baseline = useMemo(() => simulateBaseline(debts), [debts]);
  const compared = useMemo(() => compareStrategies(debts, options), [debts, options]);
  const ladder = useMemo(
    () => extraLadder(debts, { ...options, strategy: inputs.strategy }, inMinor(LADDER, currency)),
    [debts, options, inputs.strategy, currency],
  );

  const date: MonthName = (months) => monthName(lang, today, months);
  const freeLabel = (r: PlanResult) => (r.months === null ? t('debtplan.freeNever') : t('debtplan.freeIn', { date: date(r.months) }));
  const ladderGain = (earlier: number | null, less: number, months: number | null): string => {
    if (earlier === null) return months === null ? t('debtplan.ladderNone') : t('debtplan.ladderUnstuck', { date: date(months) });
    if (earlier <= 0 && less <= 0) return t('debtplan.ladderNone');
    return monthsText(t, 'debtplan.ladderGain', earlier, { interest: money(Math.max(0, less)) });
  };
  const sliderMax = Math.max(minorOfMajor(PLAN_SLIDER_REACH, currency), plan.minimumsCents * 2);
  const budget = plan.minimumsCents + inputs.extraCents + sumExtras(inputs.extraByDebt, debts);
  const overall = chartModel(plan.balances, plan.months, baseline.balances, baseline.months, today, lang);
  /** #514: a debt-free month instead of an amount — the plan's own order, per-debt extras and one-off stay as they are */
  const pickFreeBy = (month: string) => {
    if (!MONTH_INPUT.test(month)) {
      setFreeBy(null);
      return;
    }
    const extra = extraForPlanBy(debts, { ...options, strategy: inputs.strategy }, monthsUntil(today, month));
    setFreeBy({ month, extra });
    if (extra !== null) applyExtra(extra);
  };

  const accountOf = (debtId: string) => statuses?.find((s) => s.account.id === debtId)?.account;
  const setStress = async (debtId: string, value: DebtStress) => {
    const account = accountOf(debtId);
    if (!account) return;
    // un-ticking writes null: JSON drops an undefined field, so the clear would never sync
    await repo.upsert('account', account.spaceId, account.id, { debtStress: account.debtStress === value ? (null as never) : value });
    void logActivity(store, repo, account.spaceId, 'accountEdit', account.name);
  };
  const applyPayment = async (debtId: string, paymentCents: number): Promise<void> => {
    const account = accountOf(debtId);
    if (!account) return;
    await repo.upsert('account', account.spaceId, account.id, { paymentCents });
    void logActivity(store, repo, account.spaceId, 'debtPayment', account.name, {
      fromCents: account.paymentCents ?? 0,
      amountCents: paymentCents,
    });
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-debtplan">
      <AppBar
        title={t('debtplan.title')}
        leading={
          <IconButton label={t('action.back')} testId="debtplan-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={<HelpButton tourId="debts" />}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        <ReadOnlyNote className="mb-3" testId="debtplan-readonly-note" />
        <NotCountedNote count={space ? planned.missing.length : 0} testId="debtplan-not-counted" className="mb-3" />
        {space && statuses && debts.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 pt-16 text-center" data-testid="debtplan-empty">
            <Icon name="hand-coin-outline" size={34} color="var(--m-ink-4)" />
            <p className="text-[13px] text-ink-3">{t('debtplan.empty')}</p>
            <button className="m-tap text-[13px] font-semibold text-accent-deep" onClick={() => void navigate({ to: '/debts' })}>
              {t('debts.title')}
            </button>
          </div>
        )}
        {/* every amount asked for here is in the space's currency: nothing can be typed before that is read */}
        {space && debts.length > 0 && (
          <>
            <HeroCard
              testId="debtplan-hero"
              tile={<Tile icon="chart-timeline-variant" tone="accent" size={48} />}
              number={<span data-testid="debtplan-free">{freeLabel(plan)}</span>}
              sub={
                plan.months === null
                  ? t(neverHintKey(plan, debts))
                  : monthsText(t, 'debtplan.monthsInterest', plan.months, { interest: money(plan.totalInterestCents) })
              }
              meta={
                <span className="text-[12px] text-ink-3" data-testid="debtplan-vs">
                  {savings(t, plan, baseline, money, 'debtplan.vsMinimum')}
                </span>
              }
            />

            <div className="mt-3 rounded-card border border-line bg-surface p-4" data-testid="debtplan-strategies">
              <div className="m-cap">{t('debtplan.strategy')}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {STRATEGIES.map((s) => (
                  <Chip key={s} selected={inputs.strategy === s} onClick={() => changePlan({ strategy: s })} testId={`debtplan-strategy-${s}`}>
                    {t(STRATEGY_COPY[s].name)}
                  </Chip>
                ))}
              </div>
              <p className="mt-2 text-[12px] text-ink-3">{t(STRATEGY_COPY[inputs.strategy].sub)}</p>
              <div className="mt-3 divide-y divide-line-2 border-t border-line-2 pt-1" data-testid="debtplan-compare">
                {STRATEGIES.map((s) => (
                  <div key={s} className="flex items-baseline justify-between gap-2 py-1.5 text-[12px]" data-testid={`debtplan-compare-${s}`}>
                    <span className={inputs.strategy === s ? 'font-semibold text-ink' : 'text-ink-2'}>{t(STRATEGY_COPY[s].name)}</span>
                    <span className="m-num text-ink-3">
                      {compared[s].months === null ? t('debtplan.freeNever') : t('debtplan.compareFree', { date: date(compared[s].months as number) })}
                      {' · '}
                      {money(compared[s].totalInterestCents)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-3 rounded-card border border-line bg-surface p-4" data-testid="debtplan-extra-card">
              <div className="flex items-end gap-3">
                <label className="min-w-0 flex-1 text-[12px] text-ink-3">
                  {t('debtplan.extra')}
                  <AmountInput
                    key={currency}
                    testId="debtplan-extra"
                    entry="decimal"
                    currency={currency}
                    label={t('debtplan.extra')}
                    value={extraText}
                    onValue={(typed) => {
                      setFreeBy(null);
                      setExtraText(typed);
                      update({ extraCents: parseEuros(typed, currency, lang) });
                    }}
                    wrapClassName="mt-1"
                    className={INPUT_CLASS}
                  />
                </label>
                <label className="min-w-0 flex-1 text-[12px] text-ink-3">
                  {t('debtplan.lump')}
                  <AmountInput
                    key={currency}
                    testId="debtplan-lump"
                    entry="decimal"
                    currency={currency}
                    label={t('debtplan.lump')}
                    value={lumpText}
                    onValue={(typed) => {
                      setFreeBy(null);
                      setLumpText(typed);
                      update({ lumpCents: parseEuros(typed, currency, lang) });
                    }}
                    wrapClassName="mt-1"
                    className={INPUT_CLASS}
                  />
                </label>
              </div>
              <input
                data-testid="debtplan-extra-slider"
                type="range"
                min={0}
                max={sliderMax}
                step={minorOfMajor(SLIDER_STEP, currency)}
                value={Math.min(inputs.extraCents, sliderMax)}
                onChange={(e) => setExtra(Number(e.target.value))}
                aria-label={t('debtplan.extra')}
                className="mt-3 w-full accent-[var(--m-accent)]"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {inMinor(EXTRA_CHIPS, currency).map((amount) => (
                  <Chip key={amount} selected={inputs.extraCents === amount} onClick={() => setExtra(amount)} testId={`debtplan-extra-chip-${amount}`}>
                    +{money(amount)}
                  </Chip>
                ))}
              </div>
              <EndMonthRow
                label={t('debtplan.freeBy')}
                value={freeBy?.month ?? ''}
                today={today}
                note={byDateNote(t, freeBy, money, date, today)}
                onPick={pickFreeBy}
                testId="debtplan-free-by"
              />
              <p className="text-[11px] text-ink-3" data-testid="debtplan-budget">
                {t('debtplan.minimums', { amount: money(plan.minimumsCents) })} · {t('debtplan.budget', { amount: money(budget) })}
              </p>
            </div>

            <OverallCard
              chart={overall}
              plan={plan}
              baseline={baseline}
              budget={budget}
              rollover={inputs.rollover}
              short={short}
              onRollover={() => changePlan({ rollover: !inputs.rollover })}
              money={money}
              date={date}
            />

            <div className="mt-3 rounded-card border border-line bg-surface p-4" data-testid="debtplan-ladder">
              <div className="m-cap">{t('debtplan.ladder')}</div>
              <div className="mt-1 divide-y divide-line-2">
                {ladder.map((row) => {
                  const earlier = plan.months !== null && row.months !== null ? plan.months - row.months : null;
                  const less = plan.totalInterestCents - row.totalInterestCents;
                  const gain = ladderGain(earlier, less, row.months);
                  return (
                    <button
                      key={row.moreCents}
                      data-testid={`debtplan-ladder-${row.moreCents}`}
                      onClick={() => setExtra(inputs.extraCents + row.moreCents)}
                      className="m-tap flex w-full items-baseline justify-between gap-3 bg-transparent py-2 text-left"
                    >
                      <span className="m-num text-[13px] font-semibold text-ink">{t('debtplan.ladderRow', { amount: money(row.moreCents) })}</span>
                      <span className="text-right text-[12px] text-ink-3">{gain}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <PayoffOrder
              plan={plan}
              debts={debts}
              statuses={statuses ?? []}
              strategy={inputs.strategy}
              extraByDebt={inputs.extraByDebt}
              onExtra={setDebtExtra}
              onApply={canEdit ? applyPayment : undefined}
              onStress={canEdit ? setStress : undefined}
              writable={loanWritable}
              today={today}
              money={money}
              short={short}
              currency={currency}
            />
          </>
        )}
      </div>
    </div>
  );
}
