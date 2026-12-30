import { localDate } from '@/domain/periods';
import { ownPicture } from '@/lib/image';
import { useEffect, useState } from 'react';
import { useQuery } from '@/db/useQuery';
import { useNavigate, useParams } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useRateBook } from '@/application/fxBook';
import { useGoalOps, useGoals } from '@/application/goals';
import { parseLocalDate } from '@/application/planningModel';
import { localToday } from '@/application/recurring';
import { cashOutOf, goalOverview, goalProgress, paceCentsPerPeriod, periodUnitKey, periodsLeft } from '@/domain/goals';
import type { GoalCashOut } from '@/domain/goals';
import { useSpaceAccounts, useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import type { GoalRow, SpaceRow } from '@/db/types';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { amountPlaceholder, fieldCents } from '@/lib/money';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { HeroCard, ProgressBar, Tile } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { TxRow } from '@/ui/TxRow';
import { GoalFormSheet } from './GoalsScreen';
import { AmountInput } from '@/ui/AmountInput';
import { WriteFailedNote, useFormSave, useWriteFailure } from '@/ui/WriteFailedNote';

function paceLineOf(
  goal: GoalRow,
  state: { reached: boolean; pace: number | null; periods: number | null; periodType: SpaceRow['periodType'] | undefined },
  format: { t: TFunc; lang: Lang; money: (cents: number) => string; date: (iso: string) => string },
): string | null {
  const { t } = format;
  if (goal.cashedOut) return t('goals.cashedOutOn', { date: format.date(goal.cashedOut) });
  if (state.reached) return t('goals.reached');
  if (state.pace === null || state.periods === null || !goal.targetDate) return null;
  const unit = t(periodUnitKey(state.periodType));
  const date = localDate(goal.targetDate).toLocaleDateString(LOCALES[format.lang], { month: 'short', year: 'numeric' });
  return state.periods > 1
    ? t('goals.paceLong', { amount: format.money(state.pace), unit, n: state.periods, date })
    : t('goals.paceLongOnce', { amount: format.money(state.pace), unit, date });
}

function CashOutRows({ rows, title, testId, onOpen }: Readonly<{ rows: readonly SpaceTx[]; title?: string; testId: string; onOpen: (txId: string) => void }>) {
  if (rows.length === 0) return null;
  return (
    <>
      {title && <div className="m-cap mt-3">{title}</div>}
      <div className={`${title ? 'mt-1' : 'mt-2'} divide-y divide-line-2 border-t border-line-2`} data-testid={testId}>
        {rows.map((tx) => (
          <TxRow key={tx.id} tx={tx} showDate onClick={() => onOpen(tx.id)} />
        ))}
      </div>
    </>
  );
}

function GoalActions({ reached, onCashOut, onFund, onWithdraw }: Readonly<{ reached: boolean; onCashOut: () => void; onFund: () => void; onWithdraw: () => void }>) {
  const { t } = useLang();
  return (
    <>
      {reached && (
        <div className="mt-3 flex flex-col gap-2 rounded-card bg-accent-soft p-4" data-testid="goaldetail-reached">
          <p className="text-[13px] leading-snug text-ink-2">{t('goals.cashOutHint')}</p>
          <Button data-testid="goaldetail-cashout" onClick={onCashOut}>
            {t('goals.cashOut')}
          </Button>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <Button className="flex-1" data-testid="goaldetail-fund" onClick={onFund}>
          {t('goals.fund')}
        </Button>
        <Button variant="outline" className="flex-1" data-testid="goaldetail-withdraw" onClick={onWithdraw}>
          {t('goals.withdraw')}
        </Button>
      </div>
      {/* "cash out whenever you want": a quieter door until the goal is reached */}
      {!reached && (
        <button
          type="button"
          data-testid="goaldetail-cashout"
          onClick={onCashOut}
          className="m-tap mt-3 flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
        >
          <Icon name="flag-checkered" size={18} color="var(--m-accent-deep)" />
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium text-ink">{t('goals.cashOut')}</span>
            <span className="block text-[12px] leading-snug text-ink-3">{t('goals.cashOutEarlyHint')}</span>
          </span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      )}
    </>
  );
}

function CashedOutCard({
  goal,
  cashOut,
  txs,
  money,
  balance,
  canEdit,
  onNameBought,
  onUndo,
  onOpenTx,
}: Readonly<{
  goal: GoalRow;
  cashOut: GoalCashOut;
  txs: readonly SpaceTx[];
  money: (cents: number) => string;
  balance: (cents: number) => string;
  canEdit: boolean;
  onNameBought: () => void;
  onUndo: () => void;
  onOpenTx: (txId: string) => void;
}>) {
  const { t } = useLang();
  const live = txs.filter((tx) => tx.deleted === 0);
  const cashedTxs = live.filter((tx) => cashOut.txIds.includes(tx.id));
  const boughtTxs = live.filter((tx) => cashOut.purchaseTxIds.includes(tx.id));
  const cashedCents = cashedTxs.reduce((sum, tx) => sum + Math.abs(tx.amountCents), 0);
  const leftover = goal.allocatedCents - cashedCents;
  return (
    <div className="mt-3 rounded-card border border-line bg-surface p-4" data-testid="goaldetail-cashedout">
      <div className="flex items-center gap-2">
        <Icon name="flag-checkered" size={18} color="var(--m-accent-deep)" />
        <span className="text-[14px] font-semibold text-ink">{t('goals.cashedOutTitle')}</span>
      </div>
      <p className="mt-1 text-[13px] leading-snug text-ink-2" data-testid="goaldetail-cashedout-sum">
        {t('goals.cashedOutBody', { amount: money(cashedCents) })}
      </p>
      {leftover !== 0 && (
        <p className="mt-1 text-[12px] leading-snug text-ink-3" data-testid="goaldetail-cashedout-rest">
          {leftover > 0 ? t('goals.cashedOutBack', { amount: balance(leftover) }) : t('goals.cashedOutBeyond', { amount: balance(-leftover) })}
        </p>
      )}
      <CashOutRows rows={cashedTxs} testId="goaldetail-cashedout-txs" onOpen={onOpenTx} />
      <CashOutRows rows={boughtTxs} title={t('goals.boughtPick')} testId="goaldetail-bought-txs" onOpen={onOpenTx} />
      {canEdit && (
        <div className="mt-3 flex flex-col gap-2">
          <Button variant="outline" className="w-full" data-testid="goaldetail-name-bought" onClick={onNameBought}>
            {t(boughtTxs.length > 0 ? 'goals.boughtChange' : 'goals.boughtName')}
          </Button>
          <Button variant="outline" className="w-full" data-testid="goaldetail-undo-cashout" onClick={onUndo}>
            {t('goals.cashOutUndo')}
          </Button>
        </div>
      )}
    </div>
  );
}

export function GoalDetailScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const { goalId } = useParams({ strict: false }) as { goalId: string };
  const goals = useGoals();
  const accounts = useSpaceAccounts();
  const txs = useSpaceTransactions();
  const ops = useGoalOps();
  const canEdit = useCanEdit(); // #505
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const contributions = useQuery(store, 
    async () => {
      const rows = (await store.bySpace('goalContribution', spaceId)).filter((c) => c.deleted === 0 && c.goalId === goalId);
      rows.sort((a, b) => b.date.localeCompare(a.date));
      return rows;
    },
    [spaceId, goalId],
  );
  const [editing, setEditing] = useState(false);
  const [fundOpen, setFundOpen] = useState<'fund' | 'withdraw' | null>(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  // #195: tappable — an invalid tap names the blocker
  const [attempted, setAttempted] = useState(false);
  const funding = useFormSave('goal-fund', fundOpen);
  const undoing = useWriteFailure('goal-cashout-undo');

  const goal = goals?.find((g) => g.id === goalId);
  // deleted here or on another device: leave the orphaned detail
  useEffect(() => {
    if (goals && !goal) void navigate({ to: '/goals', replace: true });
  }, [goals, goal, navigate]);
  const { fmt, fmtSensitive, hideSensitive } = useDisplayMoney();
  const book = useRateBook();
  if (!goal) return <div className="h-full" data-testid="screen-goal-detail" />;

  const currency = space?.currency ?? 'EUR';
  const money = (cents: number) => fmt(cents, currency);
  // #530: what the goal holds, what is still to go and the free savings hide with the sensitive figures
  const balance = (cents: number) => fmtSensitive(cents, currency);
  const progress = goalProgress(goal);
  // the pace counts the space's own periods and says how many
  const pace = paceCentsPerPeriod(goal, space, localToday());
  const periods = periodsLeft(space, goal.targetDate, localToday());
  const reached = goal.allocatedCents >= goal.targetCents;

  const fundCents = fieldCents(amount, currency, lang);
  const fundWrong = amountProblem(amount, { currency, lang });
  const fundBad = fundWrong !== null;
  // #368: funding draws from the unallocated savings pool; a negative pool funds nothing until back at zero
  const pool = goalOverview(goals ?? [], accounts ?? [], { currency, book }, space);
  const available = pool.unallocatedCents;
  const fundOverPool = fundOpen === 'fund' && fundCents !== null && fundCents > available;

  const submitFunding = async () => {
    // a save made before the space is read waits for its currency: an amount is never read as euro for want of it
    const read = space ?? (await store.get('space', spaceId));
    const money = read?.currency ?? 'EUR';
    const cents = fieldCents(amount, money, lang);
    if (!fundOpen || cents === null || cents <= 0) return false;
    if (fundOpen === 'fund' && cents > goalOverview(goals ?? [], accounts ?? [], { currency: money, book }, read).unallocatedCents) {
      setAttempted(true);
      return false;
    }
    return ops.contribute(goal.id, fundOpen === 'fund' ? cents : -cents, note.trim() || undefined);
  };
  const closeFunding = () => {
    setFundOpen(null);
    setAmount('');
    setNote('');
    setAttempted(false);
  };

  const fmtDate = (iso: string) => parseLocalDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

  const cashOut = cashOutOf(goal);
  const openCashOut = () => void navigate({ to: '/goals/$goalId/cashout', params: { goalId: goal.id } });
  const openTx = (txId: string) => void navigate({ to: '/transactions/$txId', params: { txId } });

  const toGoLine = t('goals.toGo', { amount: balance(goal.targetCents - goal.allocatedCents) });
  const paceLine = paceLineOf(goal, { reached, pace, periods, periodType: space?.periodType }, { t, lang, money, date: fmtDate });

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-goal-detail">
      <AppBar
        title={goal.name}
        leading={
          <IconButton label={t('action.back')} testId="goaldetail-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          canEdit && (
            <IconButton label={t('goals.edit')} testId="goaldetail-edit" onClick={() => setEditing(true)}>
              <Icon name="pencil-outline" size={20} />
            </IconButton>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ReadOnlyNote className="mb-3" testId="goaldetail-readonly-note" />
        <HeroCard
          testId="goaldetail-hero"
          tile={
            ownPicture(goal.picture) ? (
              <img src={ownPicture(goal.picture)} alt="" className="h-12 w-12 shrink-0 rounded-2xl object-cover" data-testid="goal-cover" />
            ) : (
              <Tile size={48} icon={goal.icon ?? 'flag-outline'} />
            )
          }
          number={<span data-testid="goaldetail-allocated">{balance(goal.allocatedCents)}</span>}
          sub={t('budgets.of', { amount: money(goal.targetCents) })}
          // beside the visible target the percentage and a filled bar would give the hidden amount away
          right={hideSensitive ? undefined : <span className="m-num shrink-0 text-[14px] font-semibold text-accent-deep">{Math.round(progress * 100)}%</span>}
          progress={<ProgressBar value={hideSensitive ? 0 : progress} />}
          meta={
            <span className="flex flex-col">
              {!reached && <span data-testid="goaldetail-togo">{toGoLine}</span>}
              {paceLine && <span data-testid="goaldetail-pace">{paceLine}</span>}
            </span>
          }
        />

        {cashOut ? (
          <CashedOutCard
            goal={goal}
            cashOut={cashOut}
            txs={txs ?? []}
            money={money}
            balance={balance}
            canEdit={canEdit}
            onNameBought={openCashOut}
            onUndo={() => void undoing.run(() => ops.undoCashOut(goal))}
            onOpenTx={openTx}
          />
        ) : (
          canEdit && <GoalActions reached={reached} onCashOut={openCashOut} onFund={() => setFundOpen('fund')} onWithdraw={() => setFundOpen('withdraw')} />
        )}

        <WriteFailedNote show={undoing.failed} testId="goaldetail-undo-failed" className="mt-2" />
        <div className="m-cap mt-5 mb-1 px-1">
          {t('goals.history')} · {contributions?.length ?? 0}
        </div>
        {(contributions?.length ?? 0) > 0 ? (
          <div className="rounded-card border border-line bg-surface px-4 py-1" data-testid="goaldetail-history">
            {contributions!.map((c) => (
              <div key={c.id} className="flex items-center gap-3 border-b border-line-2 py-2.5 last:border-0">
                <Icon
                  name={c.amountCents >= 0 ? 'tray-arrow-down' : 'tray-arrow-up'}
                  size={16}
                  color={c.amountCents >= 0 ? 'var(--m-accent-deep)' : 'var(--m-warning)'}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] text-ink">{c.note ?? (c.amountCents >= 0 ? t('goals.fund') : t('goals.withdraw'))}</span>
                  <span className="block text-[11px] text-ink-3">{fmtDate(c.date)}</span>
                </span>
                <span className={`m-num text-[13px] font-semibold ${c.amountCents >= 0 ? 'text-accent-deep' : 'text-warning'}`}>
                  {fmt(c.amountCents, currency, { sign: true })}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="px-1 text-[12px] text-ink-3">{t('goals.noHistory')}</p>
        )}
      </div>

      <Sheet
        open={fundOpen !== null}
        onOpenChange={(open) => {
          if (open) return;
          setFundOpen(null);
          setAttempted(false);
        }}
        title={t(fundOpen === 'withdraw' ? 'goals.withdraw' : 'goals.fund')}
        size="form"
      >
        <div className="flex flex-col gap-3 pt-1">
          <AmountInput
            testId="goalfund-amount"
            entry="decimal"
            currency={currency}
            label={t(fundOpen === 'withdraw' ? 'goals.withdraw' : 'goals.fund')}
            value={amount}
            onValue={setAmount}
            placeholder={amountPlaceholder(currency, lang)}
            invalid={attempted && fundBad}
            className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && fundBad)}`}
          />
          <FormBlockerNote show={attempted} text={amountSays(t, fundWrong)} testId="goalfund-save-blocker" />
          {fundOpen === 'fund' && (
            <p className="px-1 text-[12px] text-ink-3" data-testid="goalfund-pool">
              {t('goals.poolAvailable', { amount: markEstimated(balance(Math.max(0, available)), pool.estimated) })}
            </p>
          )}
          {fundOpen === 'fund' && <NotCountedNote count={pool.missing.length} testId="goalfund-not-counted" />}
          <FormBlockerNote
            show={attempted && !fundBad && fundOverPool}
            text={t('goals.poolExceeded', { amount: balance(Math.max(0, available)) })}
            testId="goalfund-pool-blocker"
          />
          <input
            data-testid="goalfund-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('goals.notePlaceholder')}
            className="h-11 w-full rounded-input border border-line bg-surface px-4 text-[14px] text-ink outline-none placeholder:text-ink-3"
          />
          <WriteFailedNote show={funding.failed} testId="goalfund-save-failed" />
          <Button
            data-testid="goalfund-save"
            onClick={() => {
              if (fundBad || fundOverPool) {
                setAttempted(true);
                return;
              }
              void funding.save(submitFunding, closeFunding);
            }}
          >
            {t(fundOpen === 'withdraw' ? 'goals.withdraw' : 'goals.fund')}
          </Button>
        </div>
      </Sheet>

      {/* the live row: what another device changes meanwhile reaches the fields nobody touched, so a save never puts it back */}
      <GoalFormSheet initial={editing ? goal : null} onClose={() => setEditing(false)} />
    </div>
  );
}
