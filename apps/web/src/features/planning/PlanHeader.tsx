import { useState } from 'react';
import { useLang } from '@/i18n';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import type { PlanRow } from '@/db/types';
import type { PlanningModel } from '@/application/planning';
import { oneOffsOf } from '@/domain/planning';
import { Button } from '@/ui/Button';
import { AheadCircle } from './AheadCircle';

export function PlanHeader({
  model,
  plan,
  editable,
  fmt,
  currency,
  onFillAll,
  onWithdrawAll,
  onAhead,
}: Readonly<{
  model: PlanningModel;
  plan: PlanRow;
  editable: boolean;
  fmt: (cents: number, currency: string) => string;
  currency: string;
  onFillAll: () => void;
  onWithdrawAll: () => void;
  onAhead: () => void;
}>) {
  const { t } = useLang();
  // #530: the pool and what is left of it are the balances seen through the plan — they hide; the spending stays
  const balance = useDisplayMoney().sensitive(fmt);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const left = model.toAllocateOf(plan);
  let color = 'var(--m-warning)';
  let line = t('plan.toAllocate');
  if (left === 0) {
    color = 'var(--m-accent-deep)';
    line = t('plan.allGiven');
  } else if (left < 0) {
    color = 'var(--m-negative)';
    line = t('plan.overGiven');
  }
  const hasFunding = model.viewsOf(plan).some((v) => v.fundedCents > 0) || [...oneOffsOf(plan).values()].some((cents) => cents > 0);
  const started = model.startedWithOf(plan);
  const spent = started - model.poolCents;
  // what is left and what the period started with are built from the pool and its payments: either converted marks them;
  // the balances and the spending each carry their own mark
  const money = model.moneyOf(plan);
  const shown = (text: string) => markEstimated(text, money.estimated);
  const poolLine =
    spent > 0
      ? t('plan.startedLine', { started: shown(balance(started, currency)), pool: markEstimated(balance(model.poolCents, currency), model.pool.estimated), spent: markEstimated(fmt(spent, currency), money.spentEstimated) })
      : t('plan.poolLine', { amount: markEstimated(balance(model.poolCents, currency), model.pool.estimated) });
  return (
    <div className="flex items-center gap-4 rounded-card border border-line bg-surface p-4" data-testid="plan-header">
      <div className="min-w-0 flex-1">
        <div className="m-num text-[28px] leading-tight font-semibold" style={{ color }} data-testid="plan-toallocate">
          {shown(balance(left, currency))}
        </div>
        <div className="text-[12px] text-ink-3">{line}</div>
        <div className="mt-1 text-[11px] text-ink-3" data-testid="plan-pool-line">
          {poolLine}
        </div>
        <NotCountedNote count={money.notCounted} testId="plan-not-counted" className="mt-1" />
        {editable && (
          <div className="mt-3 flex flex-wrap gap-2">
            {left > 0 && (
              <Button size="sm" data-testid="plan-fill-all" onClick={onFillAll}>
                {t('plan.fillAll')}
              </Button>
            )}
            {hasFunding && (
              <Button size="sm" variant="outline" data-testid="plan-withdraw-all" onClick={() => setConfirmWithdraw(true)}>
                {t('plan.withdrawAll')}
              </Button>
            )}
          </div>
        )}
      </div>
      {plan.kind === 'actual' && (
        <AheadCircle count={model.aheadCount} suggested={model.aheadSuggested} label={t('plan.ahead')} testId="plan-ahead" onClick={onAhead} />
      )}
      {/* every subject back to zero is a big move: it asks first, with no countdown */}
      <DangerConfirmSheet
        open={confirmWithdraw}
        onOpenChange={setConfirmWithdraw}
        title={t('plan.withdrawAllTitle')}
        body={t('plan.withdrawAllBody')}
        confirmLabel={t('plan.withdrawAll')}
        cooldown={0}
        testId="plan-withdraw-confirm"
        onConfirm={() => {
          setConfirmWithdraw(false);
          onWithdrawAll();
        }}
      />
    </div>
  );
}
