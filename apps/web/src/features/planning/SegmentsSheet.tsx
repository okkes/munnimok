
import { useLang } from '@/i18n';
import type { PlanRow, PlanSegmentConfig } from '@/db/types';
import type { PlanningModel, PlanningOps } from '@/application/planning';
import { BlockListEditor } from '@/features/customize/BlockListEditor';
import { Button } from '@/ui/Button';
import { useFormField, useFormFill, useFormTicks } from '@/ui/formFill';
import { Sheet } from '@/ui/Sheet';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { SEGMENT_META } from './planningUi';

// a segment switched off leaves with its subjects, their money returns to the pool;
// saved on the plan, blueprints carry it too
export function SegmentsSheet({
  open,
  onOpenChange,
  model,
  plan,
  ops,
}: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; model: PlanningModel; plan: PlanRow; ops: PlanningOps }>) {
  const { t } = useLang();
  const fill = useFormFill(open ? plan.id : null);
  const stored = model.segmentsOf(plan);
  // which segments are hidden and where they stand are two things a person sets: one changed elsewhere meanwhile stays
  const [hidden, toggleHidden] = useFormTicks(fill, new Set(stored.filter((s) => s.hidden === 1).map((s) => s.kind)));
  const [order, setOrder, moved] = useFormField(fill, stored.map((s) => s.kind));
  const placed = [...order.flatMap((kind) => stored.find((s) => s.kind === kind) ?? []), ...stored.filter((s) => !order.includes(s.kind))];
  const rows = placed.map((s): PlanSegmentConfig => ((s.hidden === 1) === hidden.has(s.kind) ? s : { ...s, hidden: hidden.has(s.kind) ? 1 : 0 }));
  // only what the person changed: the order and each switch are kept apart, so what another device changes meanwhile stands
  const change = () => ({
    ...(moved ? { order: rows.map((s) => s.kind) } : {}),
    hidden: new Map(stored.filter((s) => (s.hidden === 1) !== hidden.has(s.kind)).map((s) => [s.kind, s.hidden !== 1] as const)),
  });
  const { failed, save } = useFormSave('plan-segments', open);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('plan.segmentsTitle')}
      size="form"
      footer={
        <>
          <WriteFailedNote show={failed} testId="plan-segments-failed" className="pb-2" />
          <Button className="w-full" data-testid="plan-segments-save" onClick={() => void save(() => ops.setSegments(plan, change()), () => onOpenChange(false))}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <p className="mb-2 text-[12px] text-ink-3">{t('plan.segmentsHint')}</p>
      <div data-testid="plan-segments">
        <BlockListEditor
          rows={rows.map((s) => ({ id: s.kind, label: t(SEGMENT_META[s.kind].labelKey), icon: SEGMENT_META[s.kind].icon, hidden: s.hidden === 1 }))}
          testPrefix="plan-segments"
          onToggle={(index) => toggleHidden(rows[index].kind)}
          onReorder={(from, to) => {
            const next = rows.map((s) => s.kind);
            const [moved] = next.splice(from, 1);
            next.splice(to, 0, moved);
            setOrder(next);
          }}
        />
      </div>
    </Sheet>
  );
}
