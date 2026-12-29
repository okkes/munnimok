import { useState } from 'react';
import { useLang } from '@/i18n';
import type { PlanStart, PlanningModel, PlanningOps } from '@/application/planning';
import { catName, useCategories } from '@/features/categories/useCategories';
import { amountProblem } from '@/lib/amountProblem';
import { amountPlaceholder, fieldCents } from '@/lib/money';
import { AmountInput } from '@/ui/AmountInput';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Row } from '@/ui/primitives';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { periodLabel } from './AheadSheet';

export function StartPlanCard({ model, ops, currency }: Readonly<{ model: PlanningModel; ops: PlanningOps; currency: string }>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  const [income, setIncome] = useState('');
  const [busy, setBusy] = useState(false);
  const { failed, save } = useFormSave('plan-start', model.period.start);
  const start = async (from: PlanStart) => {
    setBusy(true);
    // the card goes by itself once there is a plan
    await save(() => ops.startPlan(model.period, from), () => undefined);
    setBusy(false);
  };
  const [attempted, setAttempted] = useState(false);
  const incomeWrong = income.trim() !== '' && amountProblem(income, { currency, lang, allows: () => true }) !== null;
  const recommend = async () => {
    if (incomeWrong) {
      setAttempted(true);
      return;
    }
    await start({ kind: 'recommendation', nameOf: (catId) => catName(cats.byId(catId), t), incomeCents: income.trim() ? fieldCents(income, currency, lang) : null });
  };
  return (
    <div className="rounded-card border border-line bg-surface p-4" data-testid="plan-start">
      <div className="flex items-start gap-3">
        <Icon name="clipboard-text-outline" size={22} color="var(--m-accent-deep)" />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-medium text-ink">{t('plan.start.title', { period: periodLabel(model.period, lang) })}</div>
          <p className="mt-0.5 text-[12px] text-ink-3">{t('plan.start.body')}</p>
        </div>
      </div>
      <div className="mt-3 overflow-hidden rounded-card border border-line">
        {/* #692: after Start over the period can still be had as it would have begun by itself */}
        {model.rollable && (
          <Row
            icon="calendar-arrow-right"
            title={t('plan.start.rollover', { period: periodLabel(model.periodOf(model.pastPlans[0]), lang) })}
            sub={t('plan.start.rolloverSub')}
            testId="plan-start-rollover"
            onClick={() => void start({ kind: 'rollover' })}
          />
        )}
        {model.pastPlans.length > 0 && (
          <Row icon="history" title={t('plan.start.last')} sub={t('plan.start.lastSub')} testId="plan-start-last" onClick={() => void start({ kind: 'last' })} />
        )}
        {model.blueprints.map((blueprint) => (
          <Row
            key={blueprint.id}
            icon="content-copy"
            title={t('plan.start.blueprint', { name: blueprint.name ?? '' })}
            testId={`plan-start-blueprint-${blueprint.id}`}
            onClick={() => void start({ kind: 'blueprint', id: blueprint.id })}
          />
        ))}
        <Row icon="auto-fix" title={t('plan.start.recommend')} sub={t('plan.start.recommendSub')} testId="plan-start-recommend" onClick={() => void recommend()} />
        <Row icon="plus" title={t('plan.start.empty')} testId="plan-start-empty" onClick={() => void start({ kind: 'empty' })} />
      </div>
      <div className="mt-3">
        <div className="m-cap px-1">{t('plan.start.income')}</div>
        <AmountInput
          testId="plan-start-income"
          entry="decimal"
          currency={currency}
          label={t('plan.start.income')}
          invalid={attempted && incomeWrong}
          value={income}
          onValue={setIncome}
          placeholder={amountPlaceholder(currency, lang)}
          wrapClassName="mt-1"
          className="h-11 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3"
        />
        <p className="mt-1 px-1 text-[11px] text-ink-3">{t('plan.start.incomeHint')}</p>
      </div>
      <WriteFailedNote show={failed} testId="plan-start-failed" className="mt-2" />
      {busy && (
        <Button size="sm" variant="ghost" disabled className="mt-2">
          …
        </Button>
      )}
    </div>
  );
}
