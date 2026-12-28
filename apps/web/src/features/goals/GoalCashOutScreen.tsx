import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useQuery } from '@/db/useQuery';
import { useRateBook } from '@/application/fxBook';
import { useGoalOps, useGoals } from '@/application/goals';
import { localToday } from '@/application/recurring';
import { useSpaceAccounts, useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { cashOutCandidates, poolAfterCashOut, purchaseCandidates } from '@/domain/goals';
import { tallyRows } from '@/domain/spaceLens';
import { filterTxs } from '@/domain/txFilter';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { ChoiceMark } from '@/ui/ChoiceMark';
import { Icon } from '@/ui/Icon';
import { MoreRows, PAGE_ROWS } from '@/ui/MoreRows';
import { SearchField } from '@/ui/SearchField';
import { TxRow } from '@/ui/TxRow';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';

/** the spending list opens short: what a goal bought is recent and the search finds the rest */
const FIRST_PURCHASE_ROWS = 20;

const toggled = (set: ReadonlySet<string>, id: string): Set<string> => {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
};

function PickRow({ tx, checked, testId, onToggle }: Readonly<{ tx: SpaceTx; checked: boolean; testId: string; onToggle: () => void }>) {
  return (
    <div className="flex items-center gap-2">
      <button
        data-testid={testId}
        aria-label={tx.merchant}
        aria-pressed={checked}
        onClick={onToggle}
        className="m-tap ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-none bg-transparent p-0"
      >
        <ChoiceMark of="several" on={checked} />
      </button>
      <div className="min-w-0 flex-1">
        <TxRow tx={tx} showDate hideCategory={false} onClick={onToggle} />
      </div>
    </div>
  );
}

// #455: cashing out archives the goal; the picked rows stay in history but leave the saving of their period,
// and what the goal held beyond them returns to the savings pool. Ticking more than it held says what that does
// to the unallocated savings; a goal already cashed out opens on the second pick (what it bought) alone
export function GoalCashOutScreen() {
  const { t } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const { goalId } = useParams({ strict: false }) as { goalId: string };
  const goals = useGoals();
  const accounts = useSpaceAccounts();
  const txs = useSpaceTransactions();
  const ops = useGoalOps();
  const canEdit = useCanEdit(); // #505
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  // null = untouched: a cashed-out goal starts from the purchase it names
  const [boughtPick, setBoughtPick] = useState<ReadonlySet<string> | null>(null);
  const [query, setQuery] = useState('');
  const [shownRows, setShownRows] = useState(FIRST_PURCHASE_ROWS);
  const showMore = useCallback(() => setShownRows((n) => n + PAGE_ROWS), []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { failed, save } = useFormSave('goal-cashout', goalId);
  const { fmt, fmtSensitive } = useDisplayMoney();
  const book = useRateBook();

  const goal = goals?.find((g) => g.id === goalId);
  // cashed out already: the money that paid for it is settled, what it bought can still be named
  const naming = !!goal?.cashOut;
  // a goal deleted meanwhile, or archived without a cash-out: nothing to pick here
  useEffect(() => {
    if (!goals) return;
    if (!goal) void navigate({ to: '/goals', replace: true });
    else if (goal.archived === 1 && !goal.cashOut) void navigate({ to: '/goals/$goalId', params: { goalId }, replace: true });
  }, [goals, goal, goalId, navigate]);

  const candidates = useMemo(
    () => (txs && accounts && goals ? cashOutCandidates(txs, accounts, space, goals, localToday()) : undefined),
    [txs, accounts, goals, space],
  );
  const purchases = useMemo(
    () => (txs && accounts && goals ? purchaseCandidates(txs, accounts, space, goals, localToday(), goalId) : undefined),
    [txs, accounts, goals, space, goalId],
  );
  // the search only narrows what is LISTED: a pick a later search hides still counts
  const listed = useMemo(() => (purchases && query ? filterTxs(purchases, { query }) : (purchases ?? [])), [purchases, query]);
  if (!goal) return <div className="h-full" data-testid="screen-goal-cashout" />;

  const currency = space?.currency ?? 'EUR';
  const money = (cents: number) => fmt(cents, currency);
  // #530: what the goal holds and what goes back hide with the sensitive figures; the picked spending stays
  const balance = (cents: number) => fmtSensitive(cents, currency);
  const selected = (candidates ?? []).filter((tx) => picked.has(tx.id));
  const lens = { currency, book };
  // the goal holds the space's money: each picked row counts at its own day's rate, one without a rate stays out
  const selectedTally = tallyRows(selected, lens, (tx) => Math.abs(tx.amountCents));
  const selectedCents = selectedTally.cents;
  const leftover = goal.allocatedCents - selectedCents;
  const poolTally = poolAfterCashOut(goal, goals ?? [], accounts ?? [], lens, space);
  const poolAfter = poolTally.cents;

  const bought: ReadonlySet<string> = boughtPick ?? new Set(goal.cashOut?.purchaseTxIds ?? []);
  // only rows still on offer are kept: a deleted purchase drops out of the goal's story
  const boughtTxs = (purchases ?? []).filter((tx) => bought.has(tx.id));
  const boughtTally = tallyRows(boughtTxs, lens, (tx) => Math.abs(tx.amountCents));
  const boughtCents = boughtTally.cents;
  const shown = listed.slice(0, shownRows);
  const remaining = listed.length - shown.length;

  const confirm = () => {
    if (!naming && selected.length === 0) return;
    const purchaseIds = boughtTxs.map((tx) => tx.id);
    void save(
      () => (naming ? ops.namePurchases(goal, purchaseIds) : ops.cashOut(goal, selected.map((tx) => tx.id), purchaseIds)),
      // replace: back from the goal leaves it, not into a finished pick
      () => navigate({ to: '/goals/$goalId', params: { goalId: goal.id }, replace: true }),
    );
  };

  const figures: [string, string, string][] = [
    ['saved', t('goals.cashOutSaved'), balance(goal.allocatedCents)],
    ['selected', t('goals.cashOutSelected'), markEstimated(money(selectedCents), selectedTally.estimated)],
    ['back', t('goals.cashOutBack'), markEstimated(balance(Math.max(0, leftover)), selectedTally.estimated)],
  ];

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-goal-cashout" data-mode={naming ? 'bought' : 'cashout'}>
      <AppBar
        title={t(naming ? 'goals.boughtScreenTitle' : 'goals.cashOutTitle', { name: goal.name })}
        leading={
          <IconButton label={t('action.back')} testId="goalcashout-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
      />
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {!naming && (
          <>
            <p className="px-1 pb-3 text-[12px] leading-snug text-ink-3">{t('goals.cashOutIntro', { name: goal.name })}</p>
            <div className="grid grid-cols-3 gap-3 rounded-card border border-line bg-surface p-4" data-testid="goalcashout-summary">
              {figures.map(([id, label, text]) => (
                <div key={id} data-testid={`goalcashout-fig-${id}`}>
                  <div className="text-[10px] font-semibold tracking-wide text-ink-3 uppercase">{label}</div>
                  <div className="m-num mt-0.5 text-[15px] font-semibold text-ink">{text}</div>
                </div>
              ))}
            </div>
            {leftover < 0 && (
              <p
                className="mt-2 flex items-start gap-2 rounded-card bg-warning-soft p-3 text-[12px] leading-snug text-ink-2"
                data-testid="goalcashout-over"
                data-negative={poolAfter < 0}
              >
                <Icon name="alert-outline" size={16} color="var(--m-warning)" />
                <span>{t(poolAfter < 0 ? 'goals.cashOutOverNegative' : 'goals.cashOutOver', { amount: markEstimated(balance(-leftover), selectedTally.estimated), pool: markEstimated(balance(poolAfter), poolTally.estimated) })}</span>
              </p>
            )}
            <NotCountedNote count={selectedTally.missing.length + poolTally.missing.length} testId="goalcashout-not-counted" className="mt-2" />
            <div className="m-cap mt-5 mb-1 px-1">{t('goals.cashOutPick')}</div>
            <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="goalcashout-list">
              {(candidates ?? []).map((tx) => (
                <PickRow
                  key={tx.id}
                  tx={tx}
                  checked={picked.has(tx.id)}
                  testId={`goalcashout-pick-${tx.id}`}
                  onToggle={() => setPicked(toggled(picked, tx.id))}
                />
              ))}
              {candidates?.length === 0 && (
                <p className="px-1 py-4 text-[12px] leading-snug text-ink-3" data-testid="goalcashout-empty">
                  {t('goals.cashOutNone')}
                </p>
              )}
            </div>
          </>
        )}

        <div className={`m-cap mb-1 flex items-baseline justify-between gap-2 px-1 ${naming ? '' : 'mt-6'}`}>
          <span>{t('goals.boughtPick')}</span>
          {boughtCents > 0 && (
            <span className="m-num font-normal normal-case text-ink-3" data-testid="goalcashout-bought-total">
              {markEstimated(money(boughtCents), boughtTally.estimated)}
            </span>
          )}
        </div>
        <p className="mb-2 px-1 text-[12px] leading-snug text-ink-3">{t('goals.boughtIntro')}</p>
        <SearchField
          testId="goalcashout-search"
          value={query}
          onChange={(value) => {
            setQuery(value);
            setShownRows(FIRST_PURCHASE_ROWS);
          }}
          placeholder={t('tx.searchPlaceholder')}
        />
        <div className="mt-2 divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="goalcashout-bought-list">
          {shown.map((tx) => (
            <PickRow
              key={tx.id}
              tx={tx}
              checked={bought.has(tx.id)}
              testId={`goalcashout-buy-${tx.id}`}
              onToggle={() => setBoughtPick(toggled(bought, tx.id))}
            />
          ))}
          {shown.length === 0 && (
            <p className="px-1 py-4 text-[12px] leading-snug text-ink-3" data-testid="goalcashout-bought-empty">
              {t(query ? 'tx.emptyFiltered' : 'goals.boughtNone')}
            </p>
          )}
        </div>
        {remaining > 0 && <MoreRows rootRef={scrollRef} remaining={remaining} onMore={showMore} testId="goalcashout-bought-more" />}
      </div>
      <div className="shrink-0 border-t border-line-2 bg-bg px-5 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
        <ReadOnlyNote className="mb-2" testId="goalcashout-readonly-note" />
        <WriteFailedNote show={failed} testId="goalcashout-failed" className="mb-2" />
        <Button
          className="w-full"
          data-testid="goalcashout-confirm"
          disabled={!canEdit || (!naming && selected.length === 0)}
          onClick={confirm}
        >
          {naming ? t('action.save') : t('goals.cashOutConfirm', { amount: money(selectedCents) })}
        </Button>
      </div>
    </div>
  );
}
