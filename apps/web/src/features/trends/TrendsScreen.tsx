import { useMemo, useState } from 'react';
import { useQuery } from '@/db/useQuery';
import { LOCALES, useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useData } from '@/app/data';
import { useSpaceAccounts, useSpaceTransactions } from '@/application/transactions';
import { useRateBook } from '@/application/fxBook';
import { localToday, useRecurrings } from '@/application/recurring';
import { periodHistory } from '@/domain/periods';
import { balancesEstimated, balancesLeftOut, inSpaceAt, minIso, netWorthSeries, periodLabel, windowTally } from '@/domain/trends';
import type { InSpaceAt } from '@/domain/trends';
import { HelpButton } from '@/features/help/HelpButton';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Line } from '@/ui/charts/Line';
import { Icon } from '@/ui/Icon';
import { SlideSwitch } from '@/ui/SlideSwitch';
import { CashflowTab } from './CashflowTab';
import { RecurringTab } from './RecurringTab';
import { SpendingTab } from './SpendingTab';

/** the tab ids double as testids (`trends-view-<id>`): the tour and the guide captures anchor on them */
const VIEWS = ['categories', 'cashflow', 'networth', 'recurring'] as const;
type View = (typeof VIEWS)[number];
const VIEW_LABEL: Record<View, TranslationKey> = {
  categories: 'trends.viewSpending',
  cashflow: 'trends.viewCashflow',
  networth: 'trends.viewNetworth',
  recurring: 'trends.viewRecurring',
};
const PERIOD_COUNT = 12;
const NONE: never[] = [];

export function TrendsScreen() {
  const { t, lang } = useLang();
  const { store, spaceId } = useData();
  const [view, setView] = useState<View>('categories');

  const txs = useSpaceTransactions();
  const accounts = useSpaceAccounts();
  const recurrings = useRecurrings();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const currency = space?.currency ?? 'EUR';
  const today = localToday();
  const periodType = space?.periodType ?? 'month';
  const periodDay = space?.periodDay ?? 1;

  const periods = useMemo(() => periodHistory(periodType, periodDay, PERIOD_COUNT), [periodType, periodDay]);
  // every period: the charts print those their width has room for (#822)
  const labels = useMemo(() => periods.map((period) => periodLabel(period, periodType, periodDay, LOCALES[lang])), [periods, periodType, periodDay, lang]);

  const { fmt: fmtLens, fmtSensitive } = useDisplayMoney();
  const book = useRateBook();
  const lens = useMemo(() => ({ currency, book }), [currency, book]);
  const inSpace = useMemo<InSpaceAt>(() => inSpaceAt(lens), [lens]);
  // the mark of the tabs that add up the whole window; the spending cards mark each figure by what it holds
  const coverage = useMemo(() => windowTally(txs ?? [], periods[0]?.start ?? today, today, lens), [txs, periods, today, lens]);

  const worth = useMemo(() => {
    if (view !== 'networth') return [];
    // a running period samples "now", finished ones their end
    const dates = periods.map((p) => minIso(p.end, today));
    return netWorthSeries(accounts ?? [], txs ?? [], dates, inSpace);
  }, [view, accounts, txs, periods, today, inSpace]);
  // the net worth adds balances, so its note counts the balances it left out, not the window's payments
  const worthLeftOut = useMemo(() => (view === 'networth' ? balancesLeftOut(accounts ?? [], inSpace).length : 0), [view, accounts, inSpace]);
  const paymentsLeftOut = view === 'networth' || view === 'cashflow' ? 0 : coverage.missing.length;
  const worthEstimated = useMemo(() => view === 'networth' && balancesEstimated(accounts ?? [], lens), [view, accounts, lens]);

  const fmt = (cents: number, opts?: { sign?: boolean }) => markEstimated(fmtLens(cents, currency, opts), coverage.estimated);
  // #530: cash flow and net worth are balances day by day — every figure they print hides with the sensitive ones
  const fmtBalance = (cents: number, opts?: { sign?: boolean }) => markEstimated(fmtSensitive(cents, currency, opts), coverage.estimated);

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-trends">
      <AppBar
        title={t('trends.title')}
        leading={
          <IconButton label={t('action.back')} testId="trends-back" onClick={() => window.history.back()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
        trailing={<HelpButton tourId="trends" />}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        <div className="mt-1 flex rounded-xl bg-bg-2 p-0.5">
          {VIEWS.map((value) => (
            <button
              key={value}
              data-testid={`trends-view-${value}`}
              onClick={() => setView(value)}
              className={`m-tap min-w-0 flex-1 truncate rounded-[10px] border-none px-1 py-2 text-[12px] whitespace-nowrap ${
                view === value ? 'bg-surface font-semibold text-ink shadow-sm' : 'bg-transparent text-ink-3'
              }`}
            >
              {t(VIEW_LABEL[value])}
            </button>
          ))}
        </div>

        <NotCountedNote count={paymentsLeftOut} testId="trends-not-counted" className="mt-2" />

        {/* #540: the tabs change like a card's views; between switches the box follows its cards at once, they ease themselves */}
        <SlideSwitch viewKey={view} index={VIEWS.indexOf(view)} heightEases="switch" testId="trends-views">
          {view === 'categories' && (
            <SpendingTab
              space={space}
              periods={periods}
              labels={labels}
              txs={txs ?? NONE}
              today={today}
              currency={currency}
              fmt={(cents) => fmtLens(cents, currency)}
              inSpace={inSpace}
            />
          )}

          {view === 'cashflow' && (
            <CashflowTab
              space={space}
              periods={periods}
              periodType={periodType}
              periodDay={periodDay}
              txs={txs ?? NONE}
              accounts={accounts ?? NONE}
              recurrings={recurrings ?? NONE}
              today={today}
              fmt={fmtBalance}
              inSpace={inSpace}
              lens={lens}
              currency={currency}
            />
          )}

          {view === 'recurring' && <RecurringTab space={space} txs={txs ?? NONE} recurrings={recurrings ?? NONE} today={today} currency={currency} fmt={fmt} />}

          {view === 'networth' && (
            <div className="mt-4 rounded-card border border-line bg-surface p-4">
              <Line
                testId="trends-worth-chart"
                values={worth.map((point) => point.cents)}
                labels={labels}
                color="var(--m-accent-deep)"
              />
              <div className="mt-2 flex items-baseline justify-between text-[11px] text-ink-4">
                <span>{t('trends.worthNote')}</span>
                <span className="m-num text-[13px] font-semibold text-ink" data-testid="trends-worth-now">
                  {markEstimated(fmtBalance(worth.at(-1)?.cents ?? 0), worthEstimated)}
                </span>
              </div>
              <NotCountedNote count={worthLeftOut} testId="trends-worth-not-counted" className="mt-1" />
            </div>
          )}
        </SlideSwitch>
      </div>
    </div>
  );
}
