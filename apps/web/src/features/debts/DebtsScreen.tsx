import { useEffect, useMemo, useState } from 'react';
import { localDate } from '@/domain/periods';
import { attachScrollMemory } from '@/lib/scrollMemory';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { loanPaymentsIn, loanPaymentsOf, useLoanStatuses } from '@/application/debts';
import type { LoanStatus } from '@/application/debts';
import { loanOverpaidOf } from '@/application/loanBalance';
import { useRateBook } from '@/application/fxBook';
import { useSpaceAccounts, useSpaceHistoryTransactions, useSpaceTransactions, useTxTransform } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { localToday, useDismissedKeys, useRecurringOps, useRecurrings } from '@/application/recurring';
import { debtsOverview, hasNoFixedPayment } from '@/domain/debts';
import { loanPayoff, monthAfter, planDebtsIn, simulateBaseline } from '@/domain/debtPlan';
import { detectRecurring } from '@/domain/detectRecurring';
import type { RecurringSuggestion } from '@/domain/detectRecurring';
import { looksLikeDebtCreditor } from '@/domain/detectDebts';
import { sumIn } from '@/domain/fx';
import type { AccountRow } from '@/db/types';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { fmtCents } from '@/lib/money';
import { AddAccountChooser } from '@/features/accounts/AddAccountChooser';
import { typeDef } from '@/features/accounts/accountTypes';
import { HelpButton } from '@/features/help/HelpButton';
import { IntroCard } from '@/features/help/IntroCard';
import { takeDebtHandoff } from './handoff';
import type { DebtHandoff } from './handoff';
import { LoanMatchSheet, loanMatchCandidates } from './LoanMatchSheet';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Collapse } from '@/ui/Collapse';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { ProgressBar, Tile } from '@/ui/primitives';
import { paymentLabelKey } from './loanFacts';
import { Sheet } from '@/ui/Sheet';
import { TxRow } from '@/ui/TxRow';

export function LoanTile({ account, size }: Readonly<{ account: AccountRow; size?: 36 | 48 }>) {
  if (account.logo) {
    return <Picture src={account.logo} className="h-10 w-10 shrink-0 rounded-xl object-contain" style={size ? { width: size, height: size } : undefined} />;
  }
  return <Tile icon={typeDef(account.type).icon} tone="negative" size={size} />;
}

// a computed bucket of bare debt payments (no counter account), never stored; assigning links the row to a loan
function UnassignedPaymentsCard({
  bare,
  loans,
  currency,
}: Readonly<{ bare: SpaceTx[]; loans: readonly AccountRow[]; currency: string }>) {
  const { t } = useLang();
  const { fmt } = useDisplayMoney();
  const rates = useRateBook();
  const transform = useTxTransform();
  const [open, setOpen] = useState(false);
  const [assignTx, setAssignTx] = useState<SpaceTx | null>(null);
  const targets = loans.filter((a) => a.archived !== 1);
  if (bare.length === 0) return null;
  // each payment counts at its own day's rate; one without a rate is left out, and the card says so
  const total = sumIn(
    bare.map((tx) => ({ money: { cents: Math.abs(tx.amountCents), currency: tx.currency }, on: tx.date })),
    currency,
    rates,
  );
  return (
    <>
      <button
        data-testid="debts-unassigned"
        onClick={() => setOpen(true)}
        className="m-tap mt-3 flex w-full items-center gap-3 rounded-card border border-dashed border-line bg-surface p-4 text-left"
      >
        <Tile icon="help-circle-outline" tone="neutral" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[15px] font-semibold text-ink">{t('debts.unassigned')}</span>
            <span className="m-num shrink-0 text-[14px] font-semibold text-ink">{markEstimated(fmt(total.cents, currency), total.estimated)}</span>
          </span>
          <span className="block text-[11px] text-ink-4">{bare.length === 1 ? t('debts.unassignedSubOne') : t('debts.unassignedSub', { n: bare.length })}</span>
          <NotCountedNote count={total.missing.length} testId="debts-unassigned-not-counted" />
        </span>
      </button>
      <Sheet open={open} onOpenChange={setOpen} title={t('debts.unassigned')} size="tall">
        <p className="pb-2 text-[12px] text-ink-3">{t('debts.unassignedHint')}</p>
        <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="debts-unassigned-list">
          {bare.map((tx) => (
            <TxRow key={tx.id} tx={tx} showDate onClick={() => setAssignTx(tx)} />
          ))}
        </div>
      </Sheet>
      <Sheet open={assignTx !== null} onOpenChange={(next) => !next && setAssignTx(null)} title={t('debts.assignTo')} size="form">
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="debts-assign-options">
          {targets.map((account) => (
            <button
              key={account.id}
              data-testid={`debts-assign-${account.id}`}
              onClick={() => {
                // the link makes it this loan's payment (history and matcher agree); the category already fits, review stands
                if (assignTx) void transform(assignTx, { linkedAccountId: account.id }, 'txLink');
                setAssignTx(null);
              }}
              className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0"
            >
              <Icon name={typeDef(account.type).icon} size={18} color="var(--m-ink-2)" />
              <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{account.name}</span>
            </button>
          ))}
          {targets.length === 0 && <p className="px-4 py-3 text-[13px] text-ink-4">{t('debts.assignNone')}</p>}
        </div>
      </Sheet>
    </>
  );
}

export function DebtsScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const statuses = useLoanStatuses();
  const txs = useSpaceTransactions();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const currency = space?.currency ?? 'EUR';
  const canEdit = useCanEdit(); // #505
  const [addOpen, setAddOpen] = useState(false);
  const [matchFor, setMatchFor] = useState<string | null>(null);
  // the chooser reads prefill only at mount: every fresh prefill bumps its key
  const [prefill, setPrefill] = useState<DebtHandoff | null>(() => takeDebtHandoff());
  const [chooserGen, setChooserGen] = useState(0);
  useEffect(() => {
    if (prefill) setAddOpen(true);
  }, [prefill]);
  const bare = useMemo(
    () => (txs ?? []).filter((tx) => tx.deleted === 0 && tx.txType === 'debtPayment' && !tx.linkedAccountId),
    [txs],
  );
  const today = localToday();
  // #192: a pattern whose creditor is a known lender is tracked or dismissed here,
  // not via the recurring inbox
  const historyTxs = useSpaceHistoryTransactions();
  const recs = useRecurrings();
  const dismissed = useDismissedKeys();
  const spaceAccounts = useSpaceAccounts();
  const recOps = useRecurringOps();
  const loanSuggestions = useMemo(() => {
    if (!historyTxs || !recs || !dismissed) return [];
    const exclude = new Set([
      ...dismissed,
      ...recs.flatMap((r) => (r.merchantKey ? [r.merchantKey] : [])),
      ...(spaceAccounts ?? []).flatMap((a) => (a.merchantKey ? [a.merchantKey] : [])),
    ]);
    return detectRecurring(historyTxs, { excludeKeys: exclude, today }).filter((s) => looksLikeDebtCreditor(s.name));
  }, [historyTxs, recs, spaceAccounts, dismissed, today]);
  const trackSuggestion = (s: RecurringSuggestion) => {
    setChooserGen((g) => g + 1);
    setPrefill({
      name: s.name,
      paymentCents: s.amountCents,
      currency: s.currency,
      paymentEvery: s.every,
      paymentDay: s.every !== 'week' ? s.dueDay : undefined,
      merchantKey: s.merchantKey,
    });
  };

  // #286: offer matches only when history holds some; beats an auto-opened sheet saying "nothing found"
  const offerMatches = async (id: string) => {
    const account = await store.get('account', id);
    if (account && loanMatchCandidates(account, historyTxs ?? []).length > 0) setMatchFor(id);
  };

  // the totals are in the space's currency; a loan's own figures are in the currency the loan is kept in
  const { fmt, fmtSensitive } = useDisplayMoney();
  const money = (cents: number) => fmt(cents, currency);
  // #530: what is owed — and a loan's size — hides with the sensitive figures; the payments stay
  const owed = (cents: number) => fmtSensitive(cents, currency);
  const active = (statuses ?? []).filter((s) => s.account.archived !== 1);
  // #697: a loan marked paid off folds away, and is gone from this list once its year is over (it stays an archived
  // account); one whose year is unknown is kept rather than lost
  const thisYear = Number(today.slice(0, 4));
  const paidOff = (statuses ?? []).filter((s) => s.account.archived === 1 && (s.paidOffYear ?? thisYear) === thisYear);
  const [showPaidOff, setShowPaidOff] = useState(false);
  // cadence-normalized (arc 3): a weekly €100 reads as ~€433 here
  const rates = useRateBook();
  const totals = debtsOverview(active.map((s) => s.account), currency, rates);
  // planner teaser: where the minimums alone land; one cheap walk, reads as a tool's promise rather than another loan's figure
  const planPreview = useMemo(() => {
    const { debts } = planDebtsIn(statuses ?? [], currency, rates);
    if (debts.length === 0) return '';
    const base = simulateBaseline(debts);
    if (base.months === null) return t('debtplan.previewNever');
    const date = localDate(`${monthAfter(today, base.months)}-01`).toLocaleDateString(LOCALES[lang], { month: 'short', year: 'numeric' });
    return t('debtplan.previewFree', { date });
  }, [statuses, today, t, lang, currency, rates]);

  const overpaidById = useMemo(
    () => new Map((statuses ?? []).map((status) => [status.account.id, loanOverpaidOf(status.account, historyTxs ?? [], rates)])),
    [statuses, historyTxs, rates],
  );

  const renderCard = (status: LoanStatus) => {
    const { account, remainingCents, progress } = status;
    const overpaidCents = overpaidById.get(account.id) ?? 0;
    const { projection } = loanPayoff(account, remainingCents, loanPaymentsIn(account, loanPaymentsOf(account, historyTxs ?? []), rates), today);
    const freeLabel = projection
      ? localDate(`${projection.endMonth}-01`).toLocaleDateString(LOCALES[lang], { month: 'short', year: 'numeric' })
      : null;
    const subParts = [
      account.originalCents ? t('budgets.of', { amount: fmtSensitive(account.originalCents, account.currency) }) : null,
      account.paymentCents ? t(paymentLabelKey(account.paymentEvery), { amount: fmt(account.paymentCents, account.currency) }) : null,
      hasNoFixedPayment(account) ? t('debts.noFixedPayment') : null,
      freeLabel ? t('debts.freeBy', { date: freeLabel }) : null,
    ].filter(Boolean);
    return (
      <button
        key={account.id}
        data-testid={`debt-card-${account.id}`}
        onClick={() => void navigate({ to: '/debts/$debtId', params: { debtId: account.id } })}
        className={`m-tap w-full rounded-card border border-line bg-surface p-4 text-left ${account.archived === 1 ? 'opacity-60' : ''}`}
      >
        <div className="flex items-center gap-3">
          <LoanTile account={account} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[15px] font-semibold text-ink">{account.name}</span>
              <span className="m-num shrink-0 text-[14px] font-semibold text-ink" data-testid={`debt-remaining-${account.id}`}>
                {fmtSensitive(remainingCents, account.currency)}
              </span>
            </span>
            {subParts.length > 0 && <span className="block text-[11px] text-ink-4">{subParts.join(' · ')}</span>}
            {overpaidCents > 0 && (
              <span className="block text-[11px] font-medium text-warning" data-testid={`debt-overpaid-${account.id}`}>
                {t('debts.overpaidTitle', { amount: fmtSensitive(overpaidCents, account.currency) })}
              </span>
            )}
          </span>
        </div>
        {/* progress needs the original size — without it the bar would lie 0% */}
        {!!account.originalCents && <ProgressBar className="mt-3" value={progress} />}
      </button>
    );
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-debts">
      <AppBar
        title={t('debts.title')}
        leading={
          <IconButton label={t('action.back')} testId="debts-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          <>
            <HelpButton tourId="debts" />
            {canEdit && (
              <IconButton
                label={t('debts.new')}
                testId="debts-add"
                onClick={() => {
                  setPrefill(null);
                  setChooserGen((g) => g + 1);
                  setAddOpen(true);
                }}
              >
                <Icon name="plus" size={22} />
              </IconButton>
            )}
          </>
        }
      />
      <div ref={(el) => attachScrollMemory(el, 'debts')} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <IntroCard tourId="debts" />
        <ReadOnlyNote className="mb-3" testId="debts-readonly-note" />
        {canEdit && loanSuggestions.length > 0 && (
          <div className="mb-3 flex flex-col gap-2" data-testid="debts-suggestions">
            <div className="m-cap">{t('debts.detectedTitle')}</div>
            {loanSuggestions.map((s) => (
              <div
                key={s.merchantKey}
                className="rounded-card border border-accent bg-accent-soft/40 p-3"
                data-testid={`debts-suggestion-${s.merchantKey}`}
              >
                <div className="flex items-center gap-3">
                  <Tile icon="hand-coin-outline" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold text-ink">{s.name}</span>
                    <span className="block text-[11px] text-ink-3">
                      {t(paymentLabelKey(s.every), { amount: fmt(s.amountCents, s.currency) })} ·{' '}
                      {t('recurring.confidence', { n: s.confidence })}
                    </span>
                  </span>
                </div>
                <div className="mt-2.5 flex gap-2">
                  <Button data-testid={`debts-loan-track-${s.merchantKey}`} size="sm" className="flex-1" onClick={() => trackSuggestion(s)}>
                    {t('recurring.trackLoan')}
                  </Button>
                  <Button
                    data-testid={`debts-loan-dismiss-${s.merchantKey}`}
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => void recOps.dismissSuggestion(s.merchantKey)}
                  >
                    {t('debts.notLoan')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
        {active.length > 0 && (
          <div className="grid grid-cols-2 gap-3 rounded-card border border-line bg-surface p-4" data-testid="debts-overview">
            <div>
              <div className="text-[10px] font-semibold tracking-wide text-ink-4 uppercase">{t('debts.totalOwed')}</div>
              <div className="mt-0.5 font-mono text-[15px] font-semibold text-ink" data-testid="debts-total-owed">
                {markEstimated(owed(totals.owed.cents), totals.owed.estimated)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold tracking-wide text-ink-4 uppercase">{t('debts.totalMonthly')}</div>
              <div className="mt-0.5 font-mono text-[15px] font-semibold text-ink">{markEstimated(money(totals.monthly.cents), totals.monthly.estimated)}</div>
            </div>
            {/* loans in several currencies: each one's own sums beside the totals they were converted into */}
            {totals.byCurrency.length > 1 && (
              <ul className="col-span-2 flex flex-col gap-0.5 text-[12px] text-ink-3" data-testid="debts-by-currency">
                {totals.byCurrency.map((group) => (
                  <li key={group.currency} className="flex justify-between gap-3 font-mono" data-testid={`debts-by-currency-${group.currency}`}>
                    <span>{fmtSensitive(group.owedCents, group.currency, { asRecorded: true })}</span>
                    <span>{fmtCents(group.monthlyCents, group.currency, lang)}</span>
                  </li>
                ))}
              </ul>
            )}
            <NotCountedNote count={totals.owed.missing.length} testId="debts-not-counted" className="col-span-2" />
          </div>
        )}
        {/* #413: the planner is a tool, not another loan: accent tint, Tool badge, no progress bar, teaser from the minimums */}
        {active.length > 0 && (
          <button
            data-testid="debts-plan"
            onClick={() => void navigate({ to: '/debts/plan' })}
            className="m-tap mt-3 flex w-full items-center gap-3 rounded-card border border-accent/30 bg-accent-soft/40 p-4 text-left"
          >
            <Tile icon="chart-timeline-variant" bg="var(--m-surface)" color="var(--m-accent-deep)" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-[15px] font-semibold text-accent-deep">{t('debtplan.card')}</span>
                <span className="shrink-0 rounded-full border border-accent/30 bg-surface px-2 py-0.5 text-[10px] font-semibold tracking-wide text-accent-deep uppercase">
                  {t('debtplan.toolBadge')}
                </span>
              </span>
              <span className="block text-[11px] text-ink-3" data-testid="debts-plan-preview">
                {planPreview}
              </span>
            </span>
            <Icon name="chevron-right" size={18} color="var(--m-accent-deep)" />
          </button>
        )}
        <UnassignedPaymentsCard bare={bare} loans={(statuses ?? []).map((s) => s.account)} currency={currency} />
        <div className="flex flex-col gap-2.5 pt-3">{active.map(renderCard)}</div>
        {paidOff.length > 0 && (
          <section data-testid="debts-paidoff">
            <button
              data-testid="debts-paidoff-toggle"
              aria-expanded={showPaidOff}
              onClick={() => setShowPaidOff((shown) => !shown)}
              className="m-tap mt-4 flex w-full items-center gap-1 border-none bg-transparent px-1 py-1 text-[12px] font-medium text-ink-3"
            >
              {t('debts.paidOffFold', { n: paidOff.length })}
              <Icon name={showPaidOff ? 'chevron-up' : 'chevron-down'} size={15} />
            </button>
            <Collapse open={showPaidOff}>
              <div className="flex flex-col gap-2.5 pt-1.5">{paidOff.map(renderCard)}</div>
            </Collapse>
          </section>
        )}
        {statuses !== undefined && active.length === 0 && paidOff.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 pt-16 text-center" data-testid="debts-empty">
            <Icon name="hand-coin-outline" size={34} color="var(--m-ink-4)" />
            <p className="text-[14px] font-medium text-ink-2">{t('debts.emptyTitle')}</p>
            <p className="text-[12px] text-ink-4">{t('debts.emptyBody')}</p>
          </div>
        )}
      </div>
      <AddAccountChooser
        key={chooserGen}
        open={addOpen}
        onOpenChange={setAddOpen}
        initialStep="manual"
        manualTypes={['loan', 'mortgage', 'credit']}
        loanFlavor
        prefill={prefill ?? undefined}
        onCreated={({ id }) => void offerMatches(id)}
      />
      <LoanMatchSheet accountId={matchFor} onClose={() => setMatchFor(null)} />
    </div>
  );
}
