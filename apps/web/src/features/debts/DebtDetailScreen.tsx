import { useEffect, useMemo, useState } from 'react';
import { localDate } from '@/domain/periods';
import { useQuery } from '@/db/useQuery';
import { useNavigate, useParams } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { logActivity } from '@/application/activity';
import { loanPaymentsIn, loanPaymentsOf, useLoanStatuses } from '@/application/debts';
import { loanOverpaidOf, overpaidByPayment } from '@/application/loanBalance';
import { useRateBook } from '@/application/fxBook';
import { useSpaceHistoryTransactions } from '@/application/transactions';
import { localToday } from '@/application/recurring';
import { hasNoFixedPayment } from '@/domain/debts';
import { loanPayoff } from '@/domain/debtPlan';
import type { AccountRow } from '@/db/types';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { EditAccountSheet } from '@/features/accounts/EditAccountSheet';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { HeroCard, ProgressBar } from '@/ui/primitives';
import { TxRow } from '@/ui/TxRow';
import { LoanTile } from './DebtsScreen';
import { paymentLabelKey } from './loanFacts';
import { LoanMatchSheet } from './LoanMatchSheet';
import { OthersLoanNote, useLoanWritable } from './sharedLoan';

export function DebtDetailScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, repo, spaceId } = useData();
  const { debtId } = useParams({ strict: false }) as { debtId: string };
  const statuses = useLoanStatuses();
  // the full history: the match sheet links pre-start payments, and a list that hid them would look like the link vanished
  const txs = useSpaceHistoryTransactions();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const [editing, setEditing] = useState<AccountRow | null>(null);
  const [matchOpen, setMatchOpen] = useState(false);
  const [wayOutFailed, setWayOutFailed] = useState(false);
  const canEdit = useCanEdit(); // #505
  const loanWritable = useLoanWritable();

  const status = statuses?.find((s) => s.account.id === debtId);
  // deleted or untracked here or on another device: leave the orphan
  useEffect(() => {
    if (statuses && !status) void navigate({ to: '/debts', replace: true });
  }, [statuses, status, navigate]);
  const today = localToday();

  const payments = useMemo(() => (status && txs ? loanPaymentsOf(status.account, txs) : []), [status, txs]);

  // #693: the payments that took the loan past zero, with the part of each that was too much — read from every row of
  // the loan, not the newest fifty the list shows
  const rates = useRateBook();
  const overBy = useMemo(() => (status && txs ? overpaidByPayment(status.account, txs, rates) : new Map<string, number>()), [status, txs, rates]);
  const overpaidCents = useMemo(() => (status && txs ? loanOverpaidOf(status.account, txs, rates) : 0), [status, txs, rates]);

  const { fmt, fmtSensitive } = useDisplayMoney();
  if (!status) return <div className="h-full" data-testid="screen-debt-detail" />;

  const { account, remainingCents, progress } = status;
  const canChange = loanWritable(account);
  const currency = space?.currency ?? 'EUR';
  const money = (cents: number) => fmt(cents, currency);
  // #530: what is owed and the loan's size hide with the sensitive figures; payments stay
  const owed = (cents: number) => fmtSensitive(cents, currency);
  const whenever = hasNoFixedPayment(account);
  const { estimate, projection } = loanPayoff(account, remainingCents, loanPaymentsIn(account, payments, rates), today);

  // a paid-off loan archives (history kept); a credit card just stops tracking, it is still a live account
  const isCredit = account.type === 'credit';
  const wayOut = async () => {
    const fields = isCredit ? { trackAsDebt: 0 as const } : { archived: account.archived === 1 ? (0 as const) : (1 as const) };
    setWayOutFailed(false);
    try {
      await repo.upsert('account', account.spaceId, account.id, fields);
    } catch {
      setWayOutFailed(true);
      return;
    }
    void logActivity(store, repo, account.spaceId, 'accountEdit', account.name);
  };
  const wayOutLabel = () => {
    if (isCredit) return t('debts.stopTracking');
    return account.archived === 1 ? t('debts.reopen') : t('debts.markPaidOff');
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-debt-detail">
      <AppBar
        title={account.name}
        leading={
          <IconButton label={t('action.back')} testId="debtdetail-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          canEdit && (
            <IconButton label={t('acct.editAccount')} testId="debtdetail-edit" onClick={() => setEditing(account)}>
              <Icon name="pencil-outline" size={20} />
            </IconButton>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ReadOnlyNote className="mb-3" testId="debtdetail-readonly-note" />
        <HeroCard
          testId="debtdetail-hero"
          tile={<LoanTile account={account} size={48} />}
          number={<span data-testid="debtdetail-remaining">{owed(remainingCents)}</span>}
          // without the original size there is no "of …" story and no honest progress
          sub={account.originalCents ? t('debts.remainingOf', { amount: owed(account.originalCents) }) : undefined}
          right={
            account.originalCents ? (
              <span className="m-num shrink-0 text-[14px] font-semibold text-accent-deep">{Math.round(progress * 100)}%</span>
            ) : undefined
          }
          progress={account.originalCents ? <ProgressBar value={progress} /> : undefined}
          meta={
            <>
              {!!account.paymentCents && (
                <span>
                  {t(paymentLabelKey(account.paymentEvery), { amount: money(account.paymentCents) })}
                  {/* #190: the plan's due day says which period a payment belongs to */}
                  {account.paymentDay ? ` · ${t('recurring.dueDay2', { day: account.paymentDay })}` : ''}
                </span>
              )}
              {whenever && <span data-testid="debtdetail-no-plan">{t('debts.noFixedPaymentDetail')}</span>}
              {estimate && (
                <span data-testid="debtdetail-estimate">
                  {t('debts.estimatedPlan', { amount: money(estimate.paymentCents), days: estimate.everyDays })}
                </span>
              )}
              {account.interestPctYear !== undefined && <span>{account.interestPctYear}% {t('debts.aprShort')}</span>}
              {projection && (
                <span data-testid="debtdetail-projection">
                  {t('debts.projection', {
                    date: localDate(`${projection.endMonth}-01`).toLocaleDateString(LOCALES[lang], { month: 'long', year: 'numeric' }),
                    interest: money(projection.totalInterestCents),
                  })}
                </span>
              )}
            </>
          }
        />
        {/* #693: a loan at zero that was paid past it looked simply "done" — the excess is said out loud */}
        {overpaidCents > 0 && (
          <div className="mt-3 flex items-start gap-2.5 rounded-card bg-warning-soft px-3 py-2.5" data-testid="debtdetail-overpaid">
            <Icon name="alert-outline" size={18} color="var(--m-warning)" />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-ink">{t('debts.overpaidTitle', { amount: owed(overpaidCents) })}</p>
              <p className="mt-0.5 text-[12px] leading-snug text-ink-2">{t('debts.overpaidBody')}</p>
            </div>
          </div>
        )}
        {account.note && (
          <p className="mt-3 rounded-card border border-line bg-surface px-4 py-3 text-[13px] leading-relaxed text-ink-2" data-testid="debtdetail-note">
            {account.note}
          </p>
        )}

        {canEdit && (
        <div className="mt-4 flex gap-2">
          <Button
            variant="outline"
            className="min-w-0 flex-1"
            data-testid="debtdetail-add-payment"
            // #348: the create screen, staged onto this loan
            onClick={() => void navigate({ to: '/transactions/new', search: { counter: account.id, title: account.name } })}
          >
            <Icon name="plus" size={16} /> {t('debts.addPayment')}
          </Button>
          <Button
            variant="outline"
            className="min-w-0 flex-1"
            data-testid="debtdetail-find-payments"
            onClick={() => setMatchOpen(true)}
          >
            <Icon name="magnify" size={16} /> {t('debts.matchFind')}
          </Button>
        </div>
        )}

        <div className="m-cap mt-5 mb-1 px-1">
          {t('debts.payments')} · {payments.length}
        </div>
        {payments.length > 0 ? (
          <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="debtdetail-payments">
            {payments.map((tx) => (
              <div key={tx.id}>
                <TxRow tx={tx} showDate onClick={() => void navigate({ to: '/transactions/$txId', params: { txId: tx.id } })} />
                {overBy.has(tx.id) && (
                  <p className="-mt-1 pb-2 pl-[52px] text-[11px] font-medium text-warning" data-testid={`debtdetail-over-${tx.id}`}>
                    {t('debts.overpaidBy', { amount: money(overBy.get(tx.id) ?? 0) })}
                  </p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="px-1 text-[12px] text-ink-4" data-testid="debtdetail-nopayments">
            {t('debts.noPayments')}
          </p>
        )}

        {canChange && (
          <Button variant="outline" className="mt-5 w-full" data-testid="debtdetail-archive" onClick={() => void wayOut()}>
            <Icon name={isCredit ? 'eye-off-outline' : 'flag-checkered'} size={16} /> {wayOutLabel()}
          </Button>
        )}
        {wayOutFailed && (
          <p className="mt-2 px-1 text-[12px] leading-snug text-negative" role="alert" data-testid="debtdetail-archive-failed">
            {t('acct.saveFailed')}
          </p>
        )}
        {canEdit && !canChange && <OthersLoanNote account={account} testId="debtdetail-owner-note" className="mt-5 px-1 text-center" />}
      </div>
      <EditAccountSheet account={editing} onClose={() => setEditing(null)} />
      <LoanMatchSheet accountId={matchOpen ? account.id : null} onClose={() => setMatchOpen(false)} />
    </div>
  );
}
