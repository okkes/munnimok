import { useEffect, useMemo, useState } from 'react';
import { localDate } from '@/domain/periods';
import { useQuery } from '@/db/useQuery';
import { useNavigate, useParams } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useSpaceTransactions } from '@/application/transactions';
import { localToday, useRecurringOps } from '@/application/recurring';
import { canBeRecurringCost, nextDueDate, recurringCurrency } from '@/domain/recurring';
import { tallyRows } from '@/domain/spaceLens';
import type { SpaceLens } from '@/domain/spaceLens';
import { useRateBook } from '@/application/fxBook';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { txSliceViews } from '@/domain/txSlices';
import { detectPriceChange, priceChangeTold, yearlyCents, yearlyDeltaCents } from '@/domain/recurringPrice';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { RecurringFormSheet, formFromRec, notifyLabel } from './RecurringFormSheet';
import { RecurringLinkSheet } from './RecurringLinkSheet';
import { HeroCard, Pill, Tile } from '@/ui/primitives';
import { RecurringVisual, cadenceLabel } from './RecurringVisual';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Icon } from '@/ui/Icon';
import { TxRow } from '@/ui/TxRow';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';

type PaymentRow = Parameters<typeof txSliceViews>[0] & { id: string; date: string; currency: string };

// a split row linked through one part pays the cost only that part; the rest of the row is other spending
const linkedCents = (tx: PaymentRow, recId: string): number => {
  const views = txSliceViews(tx).filter((view) => view.recurringId === recId);
  if (!views.length) return 0;
  if (!views[0].fromParts) return Math.abs(tx.amountCents);
  return views.reduce((sum, view) => sum + Math.abs(view.amountCents), 0);
};

/** in the cost's currency (`cost.currency`), each payment at its own date; one without a rate counts in neither figure */
export function recurringPaymentStats(payments: readonly PaymentRow[], recId: string, year: string, cost: SpaceLens) {
  const tallyOf = (rows: readonly PaymentRow[]) => tallyRows(rows, cost, (tx) => linkedCents(tx, recId));
  const inYear = tallyOf(payments.filter((tx) => tx.date.startsWith(year)));
  const all = tallyOf(payments);
  const counted = payments.length - all.missing.length;
  return {
    yearCents: inYear.cents,
    count: payments.length,
    avgCents: counted > 0 ? Math.round(all.cents / counted) : 0,
    estimated: all.estimated,
    notCounted: all.missing.length,
  };
}

export function RecurringDetailScreen() {
  const { t, lang } = useLang();
  const { store, spaceId } = useData();
  const { recId } = useParams({ strict: false }) as { recId: string };
  const navigate = useNavigate();
  const ops = useRecurringOps();
  const canEdit = useCanEdit(); // #505
  const [editing, setEditing] = useState(false);
  const [linking, setLinking] = useState(false);
  const priceFailure = useWriteFailure('recurring-price');

  // 'loading' sentinel: Dexie's get() yields undefined both while loading
  // and for a missing row — only the latter should bounce the screen
  const rec = useQuery(store, async () => store.get('recurring', recId), [recId], 'loading' as const);
  const txs = useSpaceTransactions();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const spaceCurrency = space?.currency ?? 'EUR';
  // every figure of this page is in the cost's own currency
  const currency = rec === 'loading' || !rec ? spaceCurrency : recurringCurrency(rec, spaceCurrency);
  const book = useRateBook();
  const { fmt } = useDisplayMoney();
  const money = (cents: number) => fmt(cents, currency);

  const gone = rec !== 'loading' && (rec?.deleted !== 0 || rec?.spaceId !== spaceId);
  useEffect(() => {
    if (gone) void navigate({ to: '/recurring', replace: true });
  }, [gone, navigate]);

  const payments = useMemo(
    // slice-aware (#126): a split's PART may carry the link, the whole row then counts as a payment
    () =>
      (txs ?? [])
        .filter((tx) => canBeRecurringCost(tx.amountCents) && txSliceViews(tx).some((view) => view.recurringId === recId))
        .sort((a, b) => b.date.localeCompare(a.date)),
    [txs, recId],
  );

  const priceChange = useMemo(() => detectPriceChange(payments, currency), [payments, currency]);

  const stats = useMemo(
    () => recurringPaymentStats(payments, recId, localToday().slice(0, 4), { currency, book }),
    [payments, recId, currency, book],
  );

  if (rec === 'loading' || gone)
    return <div className="h-full" data-testid="screen-recurring-detail" />;

  const nextDue = nextDueDate(rec, localToday());
  const fmtDate = (iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-recurring-detail">
      <AppBar
        title={rec.name}
        leading={
          <IconButton label={t('action.back')} testId="recdetail-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          canEdit && (
            <IconButton label={t('recurring.edit')} testId="recdetail-edit" onClick={() => setEditing(true)}>
              <Icon name="pencil-outline" size={20} />
            </IconButton>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ReadOnlyNote className="mb-3" testId="recdetail-readonly-note" />
        <HeroCard
          className="mt-1"
          testId="recdetail-hero"
          tile={
            <Tile size={48} tone={rec.active === 1 ? 'accent' : 'neutral'}>
              <RecurringVisual rec={rec} size={24} active={rec.active === 1} fill />
            </Tile>
          }
          title={rec.name}
          titleBadge={
            rec.luxury === 1 ? (
              <Pill tone="accent" caps>
                {t('recurring.luxury')}
              </Pill>
            ) : undefined
          }
          sub={`${t(rec.kind === 'fixed' ? 'recurring.kindFixed' : 'recurring.kindSub')} · ${cadenceLabel(rec, t)}`}
          number={<span data-testid="recdetail-amount">{money(rec.amountCents)}</span>}
          meta={
            <>
              {rec.active === 1 && nextDue && (
                <span className="flex items-center gap-1" data-testid="recdetail-next">
                  <Icon name="calendar-clock" size={13} />
                  {t('recurring.next', { date: fmtDate(nextDue) })}
                </span>
              )}
              {rec.active !== 1 && <span data-testid="recdetail-inactive">{t('recurring.inactive')}</span>}
              {(rec.notifyDaysBefore ?? 0) > 0 && (
                <span className="flex items-center gap-1">
                  <Icon name="bell-outline" size={13} />
                  {notifyLabel(rec.notifyDaysBefore!, t)}
                </span>
              )}
            </>
          }
        />

        {priceChangeTold(rec, priceChange) && (
          <div
            className="mt-3 flex items-center gap-2.5 rounded-card border border-warning bg-warning-soft px-4 py-3"
            data-testid="recdetail-pricechange"
          >
            <Icon
              name={priceChange.toCents > priceChange.fromCents ? 'trending-up' : 'trending-down'}
              size={18}
              color="var(--m-warning)"
            />
            <span className="min-w-0 flex-1 text-[13px] text-ink">
              <span className="block">
                {t('recurring.priceHistory', {
                  from: money(priceChange.fromCents),
                  to: money(priceChange.toCents),
                  date: fmtDate(priceChange.sinceDate),
                })}
              </span>
              <span className="block text-[11px] text-ink-3">
                {t('recurring.priceDelta', {
                  amount: fmt(yearlyDeltaCents(rec, priceChange), currency, { sign: true }),
                })}
              </span>
            </span>
            {/* the system only RECOMMENDS: the amount stays the user's until this tap */}
            {canEdit && priceChange.toCents !== rec.amountCents && (
              <button
                data-testid="recdetail-price-apply"
                onClick={() => void priceFailure.run(() => ops.save(rec.id, { amountCents: priceChange.toCents }))}
                className="m-tap shrink-0 rounded-full border-none bg-warning px-3 py-1.5 text-[12px] font-semibold text-on-brand"
              >
                {t('recurring.priceApply', { amount: money(priceChange.toCents) })}
              </button>
            )}
          </div>
        )}

        <WriteFailedNote show={priceFailure.failed} testId="recdetail-price-failed" className="mt-1" />
        <div className="mt-3 grid grid-cols-3 gap-3 rounded-card border border-line bg-surface p-4" data-testid="recdetail-stats">
          {(
            [
              ['recurring.paidThisYear', markEstimated(money(stats.yearCents), stats.estimated)],
              ['recurring.yearlyRate', money(yearlyCents(rec))],
              ['recurring.avgCharge', markEstimated(money(stats.avgCents), stats.estimated)],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <div className="text-[10px] font-semibold tracking-wide text-ink-3 uppercase">{t(key)}</div>
              <div className="mt-0.5 font-mono text-[15px] font-semibold text-ink">{value}</div>
            </div>
          ))}
        </div>
        <NotCountedNote count={stats.notCounted} testId="recdetail-not-counted" className="mt-1" />

        <div className="m-cap mt-5 mb-1 px-1">
          {t('recurring.payments')} · {payments.length}
        </div>
        {payments.length > 0 ? (
          <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="recdetail-payments">
            {payments.map((tx) => (
              <TxRow key={tx.id} tx={tx} showDate onClick={() => void navigate({ to: '/transactions/$txId', params: { txId: tx.id } })} />
            ))}
          </div>
        ) : (
          <p className="px-1 text-[12px] text-ink-3" data-testid="recdetail-no-payments">
            {t('recurring.detailNoPayments')}
          </p>
        )}
        {canEdit && (
          <button
            type="button"
            data-testid="recdetail-link-payment"
            onClick={() => setLinking(true)}
            className="m-tap mt-2 flex w-full items-center justify-center gap-1.5 rounded-card border border-dashed border-line bg-transparent px-3 py-2.5 text-[13px] font-medium text-accent-deep"
          >
            <Icon name="link-variant-plus" size={16} />
            {t('recurring.linkPayment')}
          </button>
        )}
      </div>

      <RecurringFormSheet
        initial={editing ? formFromRec(rec, spaceCurrency, lang) : null}
        onClose={() => setEditing(false)}
        onDeleted={() => void navigate({ to: '/recurring', replace: true })}
      />
      <RecurringLinkSheet rec={linking ? rec : null} onClose={() => setLinking(false)} />
    </div>
  );
}
