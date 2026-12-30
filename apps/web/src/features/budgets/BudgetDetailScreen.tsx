import { useMemo, useState } from 'react';
import { localDate } from '@/domain/periods';
import { useQuery } from '@/db/useQuery';
import { useNavigate, useParams } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { useBudgets } from '@/application/budgets';
import { useRateBook } from '@/application/fxBook';
import { useSpaceTransactions } from '@/application/transactions';
import { localToday } from '@/application/recurring';
import { budgetFamily, budgetOptsFor, budgetPayments, budgetPeriodAt, budgetSpent, budgetStatus, cycleIndex, firstCycleIsShort, spentRatio } from '@/domain/budgets';
import type { Period } from '@/domain/periods';
import { REIMBURSED_ID } from '@/domain/categories';
import { netAmountCents } from '@/domain/reimbursement';
import { catName, useCategories } from '@/features/categories/useCategories';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Bars } from '@/ui/charts/Bars';
import { Icon } from '@/ui/Icon';
import { HeroCard, ProgressBar, Tile } from '@/ui/primitives';
import { TxPartRow } from '@/ui/TxPartRow';
import { TxRow } from '@/ui/TxRow';
import { budgetColor, budgetSoft } from './budgetUi';

export function BudgetDetailScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const { budgetId } = useParams({ strict: false }) as { budgetId: string };
  const budgets = useBudgets();
  const txs = useSpaceTransactions();
  const cats = useCategories();
  const canEdit = useCanEdit();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const [offset, setOffset] = useState(0); // 0 = current cycle, negative = past

  const budget = budgets?.find((b) => b.id === budgetId);
  const today = localToday();

  const [catFilter, setCatFilter] = useState<string | null>(null);
  const book = useRateBook();

  const view = useMemo(() => {
    if (!budget || !txs) return undefined;
    const family = budgetFamily(budget.catIds, cats);
    const opts = budgetOptsFor(space);
    const lens = { currency: space?.currency ?? 'EUR', book };
    const status = budgetStatus(budget, txs, cats, today, lens, opts);
    const currentIndex = cycleIndex(budget, today, opts);
    const shownIndex = Math.max(0, currentIndex + offset);
    const period = budgetPeriodAt(budget, shownIndex, opts);
    const shown = offset === 0 ? { cents: status.spentCents, estimated: status.estimated, missing: status.missing } : budgetSpent(txs, family, period, lens);
    const spent = shown.cents;
    const limit = offset === 0 ? status.limitCents : budget.amountCents;
    const listFamily = catFilter ? budgetFamily([catFilter], cats) : family;
    // #579: the payments are the slices the spending counts — a split's
    // part in the budget stands as its own line
    const list = budgetPayments(txs, listFamily, period);
    const perCat = budget.catIds.map((catId) => {
      const own = budgetSpent(txs, budgetFamily([catId], cats), period, lens);
      return { catId, spentCents: own.cents, estimated: own.estimated };
    });
    const historyStart = Math.max(0, currentIndex - 7);
    const shortFirst = historyStart === 0 && firstCycleIsShort(budget, opts);
    const history = [];
    for (let i = historyStart; i <= currentIndex; i += 1) {
      const p = budgetPeriodAt(budget, i, opts);
      history.push({ ...p, spentCents: budgetSpent(txs, family, p, lens).cents });
    }
    const { estimated, missing } = shown;
    return { status, period, spent, estimated, missing, limit, list, perCat, history, historyStart, shortFirst, currentIndex, atStart: shownIndex === 0 };
  }, [budget, txs, cats, today, offset, catFilter, space, book]);

  const { fmt } = useDisplayMoney();
  if (!budget || !view)
    return <div className="h-full" data-testid="screen-budget-detail" />;

  const { period, spent, estimated, missing, limit, list, perCat, history, historyStart, shortFirst, currentIndex, status, atStart } = view;
  const daysLeft = Math.max(0, Math.round((Date.parse(period.end) - Date.parse(today)) / 86_400_000)) + 1;
  const ratio = spentRatio(spent, limit);
  const over = ratio > 1;
  const color = budgetColor(ratio);
  const currency = space?.currency ?? 'EUR';
  const money = (cents: number) => fmt(cents, currency);
  const fmtDate = (iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' });
  // a whole period is named by its first day; a short first one by all its days, or its bar seems to start a day or two before the next
  const barName = (p: Period, i: number) =>
    i === 0 && shortFirst
      ? new Intl.DateTimeFormat(LOCALES[lang], { day: 'numeric', month: 'short' }).formatRange(localDate(p.start), localDate(p.end))
      : fmtDate(p.start);

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-budget-detail">
      <AppBar
        title={budget.name}
        leading={
          <IconButton label={t('action.back')} testId="budgetdetail-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          canEdit && (
            <IconButton
              label={t('budgets.edit')}
              testId="budgetdetail-edit"
              onClick={() => void navigate({ to: '/budgets/$budgetId/edit', params: { budgetId: budget.id } })}
            >
              <Icon name="pencil-outline" size={20} />
            </IconButton>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="flex items-center justify-center gap-3 pt-1 pb-3">
          {/* HARD stop at the first cycle: the offset must not decrement past it */}
          <IconButton label="‹" testId="budgetdetail-prev" onClick={() => setOffset((o) => (atStart ? o : o - 1))}>
            <Icon name="chevron-left" size={20} color={atStart ? 'var(--m-ink-4)' : undefined} />
          </IconButton>
          <span className="min-w-[150px] text-center text-[13px] font-semibold text-ink" data-testid="budgetdetail-period">
            {fmtDate(period.start)} – {fmtDate(period.end)}
          </span>
          <IconButton
            label="›"
            testId="budgetdetail-next"
            onClick={() => setOffset((o) => Math.min(0, o + 1))}
          >
            <Icon name="chevron-right" size={20} color={offset === 0 ? 'var(--m-ink-4)' : undefined} />
          </IconButton>
        </div>
        {atStart && offset < 0 && (
          <p className="pb-2 text-center text-[11px] text-ink-3">{t('budgets.firstPeriod')}</p>
        )}
        {offset === 0 && (
          <p className="pb-2 text-center text-[11px] text-ink-3" data-testid="budgetdetail-daysleft">
            {t('budgets.daysLeft', { n: daysLeft })}
          </p>
        )}

        <HeroCard
          testId="budgetdetail-hero"
          tile={<Tile size={48} icon={budget.icon ?? 'wallet-outline'} bg={budgetSoft(ratio)} color={color} />}
          number={
            <span style={{ color: over ? color : undefined }} data-testid="budgetdetail-spent">
              {markEstimated(money(spent), estimated)}
            </span>
          }
          sub={t('budgets.of', { amount: money(limit) })}
          right={
            <span className="m-num shrink-0 text-[14px] font-semibold" style={{ color }} data-testid="budgetdetail-left">
              {t(over ? 'budgets.over' : 'budgets.left', { amount: markEstimated(money(Math.abs(limit - spent)), estimated) })}
            </span>
          }
          progress={
            <ProgressBar
              animateKey={offset}
              value={ratio}
              color={color}
              overlay={
                over ? (
                  <div className="absolute inset-0" style={{ background: 'repeating-linear-gradient(45deg, transparent 0 4px, rgba(255,255,255,0.35) 4px 8px)' }} />
                ) : undefined
              }
            />
          }
          meta={
            offset === 0 && status.carriedCents > 0 ? (
              <span className="flex items-center gap-1.5 text-[11px]" data-testid="budgetdetail-carry">
                <Icon name="tray-arrow-down" size={13} />
                {t('budgets.carryLine', { amount: money(status.carriedCents) })}
              </span>
            ) : undefined
          }
        />

        <NotCountedNote count={missing.length} testId="budgetdetail-not-counted" className="mt-2" />

        {/* weekly budgets get weekly bars, the running cycle is hollow, the dashed line is the limit */}
        {history.length > 1 && (
          <>
            <div className="m-cap mt-5 mb-1 px-1">{t('budgets.historyCap')}</div>
            <div className="rounded-card border border-line bg-surface px-4 py-3">
              <Bars
                testId="budgetdetail-bars"
                values={history.map((h) => h.spentCents)}
                labels={history.map(barName)}
                ariaLabels={history.map((h, i) => `${barName(h, i)}: ${money(h.spentCents)}`)}
                hollowFirst={shortFirst}
                hollowLast
                average={budget.amountCents}
                // #375: the dashed line names itself
                averageLabel={t('budgets.limitLine', { amount: money(budget.amountCents) })}
                height={100}
                // #375 (user): a tap on a bar walks the period nav to that cycle
                onSelect={(i) => setOffset(historyStart + i - currentIndex)}
              />
              <p className="mt-1 text-[11px] text-ink-3" data-testid="budgetdetail-limit-legend">
                {t(budget.carryOver === 1 ? 'budgets.limitLegendCarry' : 'budgets.limitLegend')}
              </p>
            </div>
          </>
        )}

        <div className="m-cap mt-5 mb-1 px-1">{t('screen.categories')}</div>
        <div className="rounded-card border border-line bg-surface px-4 py-1" data-testid="budgetdetail-cats">
          {perCat.map(({ catId, spentCents, estimated: catEstimated }) => {
            const cat = cats.byId(catId);
            const active = catFilter === catId;
            return (
              <button
                key={catId}
                data-testid={`budgetdetail-cat-${catId}`}
                onClick={() => setCatFilter((v) => (v === catId ? null : catId))}
                className={`m-tap flex w-full items-center gap-3 border-b border-line-2 py-2.5 text-left last:border-0 ${
                  active ? 'bg-accent-soft' : 'bg-transparent'
                }`}
              >
                <Icon name={cat.icon} size={17} color={cat.color ?? cats.byId(cat.parentId)?.color ?? 'var(--m-ink-3)'} />
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{catName(cat, t)}</span>
                <span className="m-num text-[14px] font-semibold text-ink">{markEstimated(money(spentCents), catEstimated)}</span>
                <Icon
                  name={active ? 'filter-check' : 'filter-outline'}
                  size={14}
                  color={active ? 'var(--m-accent-deep)' : 'var(--m-ink-4)'}
                />
              </button>
            );
          })}
        </div>

        <div className="m-cap mt-5 mb-1 px-1">
          {t('overview.payments')} · {list.length}
        </div>
        {list.length > 0 ? (
          <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="budgetdetail-txs">
            {list.map(({ tx, part, spentCents }) => {
              const rowParts = (tx.splits ?? []).filter((s) => s.catId !== REIMBURSED_ID);
              if (part && rowParts.length > 1) {
                const index = rowParts.indexOf(part);
                return (
                  <TxPartRow
                    key={`${tx.id}-${part.id ?? index}`}
                    tx={tx}
                    part={part}
                    index={index}
                    showDate
                    amountText={fmt(-spentCents, tx.currency, { date: tx.date })}
                    onClick={() => void navigate({ to: '/transactions/$txId', params: { txId: tx.id }, search: { part: part.id } })}
                  />
                );
              }
              // a whole row wears its usual face unless only some of it counts (a category spread)
              return (
                <TxRow
                  key={tx.id}
                  tx={tx}
                  showDate
                  amountOverrideCents={-spentCents === netAmountCents(tx) ? undefined : -spentCents}
                  onClick={() => void navigate({ to: '/transactions/$txId', params: { txId: tx.id } })}
                />
              );
            })}
          </div>
        ) : (
          <p className="px-1 text-[12px] text-ink-3" data-testid="budgetdetail-empty">
            {t('overview.noPayments')}
          </p>
        )}
      </div>
    </div>
  );
}
