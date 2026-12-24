import { useEffect, useState } from 'react';
import { useLang } from '@/i18n';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import type { PlanningModel, PlanningOps } from '@/application/planning';
import { POOL_TYPES, poolTotal } from '@/domain/planning';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import type { MoneyFmt } from './SegmentSection';

// a credit card pays like a checking account (#532), so it may join the pool
const POOL_CANDIDATE_TYPES = new Set(['checking', 'cash', 'savings', 'credit']);

// every checking and cash account until the space ticks its own set (a synced space fact, planPoolAccountIds)
// a ticked credit card brings its balance (owed takes off) and spending; paying it off then moves money inside the pool
export function PoolSheet({
  open,
  onOpenChange,
  model,
  ops,
  fmt,
  currency,
}: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; model: PlanningModel; ops: PlanningOps; fmt: MoneyFmt; currency: string }>) {
  const { t } = useLang();
  // #530: the accounts' balances and their sum hide with the sensitive figures
  const balance = useDisplayMoney().sensitive(fmt);
  const candidates = model.data.accounts.filter((a) => a.deleted === 0 && a.archived !== 1 && POOL_CANDIDATE_TYPES.has(a.type));
  const defaults = new Set(candidates.filter((a) => POOL_TYPES.has(a.type)).map((a) => a.id));
  const picked = new Set(model.poolAccounts.map((a) => a.id));
  const [ticks, setTicks] = useState<ReadonlySet<string>>(picked);
  const pickedKey = [...picked].sort((a, b) => a.localeCompare(b)).join(',');
  useEffect(() => {
    if (open) setTicks(new Set(pickedKey ? pickedKey.split(',') : []));
  }, [open, pickedKey]);
  const toggle = (id: string) =>
    setTicks((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const sameAsDefault = ticks.size === defaults.size && [...ticks].every((id) => defaults.has(id));
  // each balance at the newest rate into the space's currency; one without a rate is left out and counted
  const total = poolTotal(candidates, { planPoolAccountIds: [...ticks] }, model.lens);
  const save = async () => {
    await ops.setPoolAccounts(sameAsDefault ? null : [...ticks]);
    onOpenChange(false);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('plan.poolTitle')}
      size="tall"
      footer={
        <Button className="w-full" data-testid="plan-pool-save" onClick={() => void save()}>
          {t('action.save')}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-testid="plan-pool">
        <p className="text-[12px] text-ink-3">{t('plan.poolHint')}</p>
        {/* the plan's number is what the period STARTED with, not the balance alone */}
        <p className="rounded-card bg-bg-2 px-3 py-2 text-[12px] text-ink-2" data-testid="plan-pool-rule">
          {t('plan.poolRule')}
        </p>
        {candidates.some((a) => a.type === 'credit') && (
          <p className="px-1 text-[11px] text-ink-4" data-testid="plan-pool-credit">
            {t('plan.poolCreditHint')}
          </p>
        )}
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          {candidates.map((account) => {
            const on = ticks.has(account.id);
            return (
              <button
                key={account.id}
                data-testid={`plan-pool-${account.id}`}
                aria-pressed={on}
                onClick={() => toggle(account.id)}
                className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-4 py-3 text-left last:border-0"
              >
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${on ? 'border-accent bg-accent' : 'border-line bg-transparent'}`}>
                  {on && <Icon name="check" size={14} color="white" />}
                </span>
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{account.name}</span>
                <span className="m-num text-[13px] text-ink-2">{balance(account.balanceCents, account.currency ?? currency)}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-baseline justify-between px-1 text-[13px]">
          <span className="text-ink-3">{sameAsDefault ? t('plan.poolAll') : t('plan.poolPicked', { n: ticks.size })}</span>
          <span className="m-num font-semibold text-ink" data-testid="plan-pool-total">
            {markEstimated(balance(total.cents, currency), total.estimated)}
          </span>
        </div>
        <NotCountedNote count={total.notCounted} testId="plan-pool-not-counted" className="text-right" />
      </div>
    </Sheet>
  );
}
