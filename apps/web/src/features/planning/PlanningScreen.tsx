import { useMemo, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useOfflineReason } from '@/app/OfflineBanner';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { usePlanning, usePlanningOps } from '@/application/planning';
import type { PlanningModel, PlanningOps } from '@/application/planning';
import type { PlanRow, PlanSegmentKind, PlanSubjectRow } from '@/db/types';
import { periodsAhead, shortfallCents } from '@/domain/planning';
import type { SubjectView, UnplannedRow } from '@/domain/planning';
import type { Period } from '@/domain/periods';
import { parseLocalDate } from '@/application/planningModel';
import type { GoalPurchase } from '@/application/planningModel';
import { catName, useCategories } from '@/features/categories/useCategories';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { HelpButton } from '@/features/help/HelpButton';
import { IntroCard } from '@/features/help/IntroCard';
import { attachScrollMemory } from '@/lib/scrollMemory';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Pill, Row, Tile } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { WriteFailedNote, useFormSave, useWriteFailure } from '@/ui/WriteFailedNote';
import { AddSourceSheet } from './AddSourceSheet';
import { AheadSheet, aheadDiffers, periodLabel } from './AheadSheet';
import { BlueprintsSheet } from './BlueprintsSheet';
import { useCarryGate, useCarryOver } from './carryGate';
import { InsightsSheet } from './InsightsSheet';
import { OverspentReview } from './OverspentReview';
import { PlanHeader } from './PlanHeader';
import { PoolSheet } from './PoolSheet';
import { ReorderSheet } from './ReorderSheet';
import { OverBudgetSheet, useOverBudgetGuard } from './overBudget';
import { SegmentSection } from './SegmentSection';
import type { MoneyFmt } from './SegmentSection';
import { readFolds, toggleFold, writeFolds } from './segmentFolds';
import { SegmentsSheet } from './SegmentsSheet';
import { SourceTile } from './SourceTile';
import { StartPlanCard } from './StartPlanCard';
import { SubjectEditor } from './SubjectEditor';
import type { EditorPreset } from './SubjectEditor';
import { SubjectScreen } from './SubjectScreen';
import { UnplannedSheet, unplannedPill } from './UnplannedSheet';
import { SEGMENT_META, UNPLANNED_KIND_KEY, UNPLANNED_SEGMENT } from './planningUi';

type MenuItem = 'blueprints' | 'sandbox' | 'segments' | 'reorder' | 'pool' | 'insights' | 'startOver';
const MENU: {
  id: MenuItem;
  icon: string;
  key: 'plan.menu.blueprints' | 'plan.menu.sandbox' | 'plan.menu.segments' | 'plan.menu.reorder' | 'plan.menu.pool' | 'plan.menu.insights' | 'plan.menu.startOver';
}[] = [
  { id: 'blueprints', icon: 'content-copy', key: 'plan.menu.blueprints' },
  { id: 'sandbox', icon: 'flask-outline', key: 'plan.menu.sandbox' },
  { id: 'segments', icon: 'view-sequential-outline', key: 'plan.menu.segments' },
  { id: 'reorder', icon: 'sort-variant', key: 'plan.menu.reorder' },
  { id: 'pool', icon: 'bank-outline', key: 'plan.menu.pool' },
  { id: 'insights', icon: 'chart-line', key: 'plan.menu.insights' },
  // start over: only a plan that can still be edited in full offers it
  { id: 'startOver', icon: 'restart', key: 'plan.menu.startOver' },
];

const MAX_AHEAD = 12;

const aheadPeriodAt = (model: PlanningModel, n: number): Period =>
  periodsAhead(model.data.space ?? { periodType: 'month', periodDay: 1 }, n, parseLocalDate(model.today))[n - 1];

const viewedPeriod = (model: PlanningModel, viewBack: number): Period => {
  if (viewBack === 0) return model.period;
  if (viewBack > 0) return model.pastPeriods.at(-viewBack) ?? model.period;
  return aheadPeriodAt(model, -viewBack);
};

function viewedPlan(model: PlanningModel, viewBack: number, sandboxMode: boolean): PlanRow | null {
  if (viewBack === 0) return sandboxMode && model.sandbox ? model.sandbox : model.plan;
  const period = viewedPeriod(model, viewBack);
  if (viewBack > 0) return model.pastPlans.find((p) => p.periodStart === period.start) ?? null;
  return model.ahead.find((a) => a.period.start === period.start)?.plan ?? null;
}

const UNPLANNED_ROW_CLASS = 'm-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0';

function OneOffLine({ row, fmt, currency }: Readonly<{ row: UnplannedRow; fmt: MoneyFmt; currency: string }>) {
  const { t } = useLang();
  if (!row.fundedCents) return null;
  return (
    <span className="mt-0.5 block text-[11px] text-ink-3" data-testid={`plan-unplanned-oneoff-${row.kind === 'category' ? row.mainId : row.sourceId}`}>
      {t('plan.oneOff.line', { funded: fmt(row.fundedCents, currency), spent: fmt(row.cents, currency) })}
    </span>
  );
}

function UnplannedCategoryRow({ row, fmt, currency, onOpen }: Readonly<{ row: Extract<UnplannedRow, { kind: 'category' }>; fmt: MoneyFmt; currency: string; onOpen: () => void }>) {
  const { t } = useLang();
  const cats = useCategories();
  const main = cats.byId(row.mainId);
  const subs = row.subs.filter((s) => s.catId !== row.mainId);
  const pill = unplannedPill(row, t, fmt, currency);
  return (
    <button type="button" onClick={onOpen} className={UNPLANNED_ROW_CLASS} data-testid={`plan-unplanned-${row.mainId}`}>
      <Tile icon={main.icon} bg={`color-mix(in srgb, ${main.color} 14%, transparent)`} color={main.color} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{catName(main, t)}</span>
          <Pill tone={pill.tone}>{pill.text}</Pill>
        </span>
        {subs.length > 0 && (
          <span className="mt-0.5 block truncate text-[11px] text-ink-3">
            {subs.map((s) => `${catName(cats.byId(s.catId), t)} ${fmt(s.cents, currency)}`).join(' · ')}
          </span>
        )}
        <OneOffLine row={row} fmt={fmt} currency={currency} />
      </span>
      <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
    </button>
  );
}

function UnplannedSourceRow({
  row,
  model,
  fmt,
  currency,
  onOpen,
}: Readonly<{ row: Exclude<UnplannedRow, { kind: 'category' }>; model: PlanningModel; fmt: MoneyFmt; currency: string; onOpen: () => void }>) {
  const { t } = useLang();
  const pill = unplannedPill(row, t, fmt, currency);
  return (
    <button type="button" onClick={onOpen} className={UNPLANNED_ROW_CLASS} data-testid={`plan-unplanned-${row.kind}-${row.sourceId}`}>
      <SourceTile
        segment={UNPLANNED_SEGMENT[row.kind]}
        sourceId={row.sourceId}
        icon={row.kind === 'debt' ? undefined : row.icon}
        color={row.kind === 'recurring' ? undefined : row.color}
        model={model}
        testId={`plan-unplanned-logo-${row.sourceId}`}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{row.name}</span>
          <Pill tone={pill.tone}>{pill.text}</Pill>
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-ink-3">{t(UNPLANNED_KIND_KEY[row.kind])}</span>
        <OneOffLine row={row} fmt={fmt} currency={currency} />
      </span>
      <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
    </button>
  );
}

// #455: what a cashed-out goal bought sits under Goals as the goal itself (the whole purchase); nothing to fund
function GoalBoughtRow({ purchase, model, fmt, currency }: Readonly<{ purchase: GoalPurchase; model: PlanningModel; fmt: MoneyFmt; currency: string }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const { goal, cents } = purchase;
  return (
    <button
      type="button"
      onClick={() => void navigate({ to: '/goals/$goalId', params: { goalId: goal.id } })}
      className={UNPLANNED_ROW_CLASS}
      data-testid={`plan-goal-bought-${goal.id}`}
    >
      <SourceTile segment="goals" sourceId={goal.id} icon={goal.icon} color={goal.color} model={model} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{goal.name}</span>
          <Pill tone="neutral">{t('plan.spentShort', { amount: fmt(cents, currency) })}</Pill>
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-ink-3">{t('plan.goalBought')}</span>
      </span>
      <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
    </button>
  );
}

// recurring costs, loans and goals paid for without a subject sit here too,
// so the head counts them before and after planning
function UnplannedSection({
  rows,
  model,
  fmt,
  currency,
  onOpen,
}: Readonly<{ rows: UnplannedRow[]; model: PlanningModel; fmt: MoneyFmt; currency: string; onOpen: (row: UnplannedRow) => void }>) {
  const { t } = useLang();
  if (rows.length === 0) return null;
  const total = rows.reduce((sum, r) => sum + r.cents, 0);
  return (
    <section data-testid="plan-segment-unplanned" className="mt-5">
      <div className="m-cap mb-1 flex items-center justify-between gap-2 px-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon name="help-circle-outline" size={14} />
          <span className="truncate">{t('plan.segment.unplanned')}</span>
          <span className="m-num font-normal normal-case text-negative" data-testid="plan-segment-total-unplanned">
            {fmt(total, currency)}
          </span>
        </span>
      </div>
      <p className="mb-1 px-1 text-[11px] text-ink-3">{t('plan.unplannedHint')}</p>
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        {rows.map((row) =>
          row.kind === 'category' ? (
            <UnplannedCategoryRow key={row.mainId} row={row} fmt={fmt} currency={currency} onOpen={() => onOpen(row)} />
          ) : (
            <UnplannedSourceRow key={`${row.kind}:${row.sourceId}`} row={row} model={model} fmt={fmt} currency={currency} onOpen={() => onOpen(row)} />
          ),
        )}
      </div>
    </section>
  );
}

function SandboxStrip({
  model,
  sandboxMode,
  onMode,
  ops,
}: Readonly<{ model: PlanningModel; sandboxMode: boolean; onMode: (sandbox: boolean) => void; ops: PlanningOps }>) {
  const { t } = useLang();
  const [discarding, setDiscarding] = useState(false);
  const failure = useWriteFailure('plan-sandbox');
  const removal = useFormSave('plan-sandbox-remove', discarding);
  if (!model.sandbox) return null;
  const seg = (id: 'actual' | 'sandbox', label: string) => {
    const on = (id === 'sandbox') === sandboxMode;
    return (
      <button
        data-testid={`plan-mode-${id}`}
        aria-pressed={on}
        onClick={() => onMode(id === 'sandbox')}
        className={`m-tap flex-1 rounded-lg border-none py-1.5 text-[12px] font-medium ${on ? 'bg-surface text-ink shadow-sm' : 'bg-transparent text-ink-3'}`}
      >
        {label}
      </button>
    );
  };
  return (
    <div className="mt-3" data-testid="plan-sandbox-strip">
      <div className="flex rounded-xl bg-bg-2 p-0.5">
        {seg('actual', t('plan.sandbox.actual'))}
        {seg('sandbox', t('plan.sandbox.badge'))}
      </div>
      {sandboxMode && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" data-testid="plan-sandbox-finalize" onClick={() => void failure.run(ops.finalizeSandbox).then((landed) => landed && onMode(false))}>
            {t('plan.sandbox.finalize')}
          </Button>
          <Button size="sm" variant="outline" data-testid="plan-sandbox-reset" onClick={() => void failure.run(ops.resetSandbox)}>
            {t('plan.sandbox.reset')}
          </Button>
          <Button size="sm" variant="ghost" data-testid="plan-sandbox-discard" onClick={() => setDiscarding(true)}>
            {t('plan.sandbox.delete')}
          </Button>
        </div>
      )}
      <WriteFailedNote show={failure.failed} testId="plan-sandbox-failed" className="mt-1" />
      <DangerConfirmSheet
        open={discarding}
        onOpenChange={setDiscarding}
        title={t('plan.sandbox.delete')}
        body={t('plan.sandbox.deleteBody')}
        confirmLabel={t('plan.sandbox.delete')}
        cooldown={0}
        testId="plan-sandbox-discard-confirm"
        error={removal.failed ? t('common.notSaved') : null}
        onConfirm={() =>
          void removal.save(ops.deleteSandbox, () => {
            setDiscarding(false);
            onMode(false);
          })
        }
      />
    </div>
  );
}

function PeriodPager({ model, viewBack, onViewBack }: Readonly<{ model: PlanningModel; viewBack: number; onViewBack: (next: number) => void }>) {
  const { lang } = useLang();
  const period = viewedPeriod(model, viewBack);
  return (
    <div className="flex items-center justify-between">
      <IconButton label="‹" testId="plan-prev" onClick={() => onViewBack(Math.min(viewBack + 1, model.pastPeriods.length))}>
        <Icon name="chevron-left" size={20} />
      </IconButton>
      <span className="text-[13px] font-medium text-ink-2" data-testid="plan-period">
        {periodLabel(period, lang)}
      </span>
      <IconButton label="›" testId="plan-next" onClick={() => onViewBack(Math.max(viewBack - 1, -MAX_AHEAD))}>
        <Icon name="chevron-right" size={20} />
      </IconButton>
    </div>
  );
}

export function PlanningScreen() {
  const { t, lang } = useLang();
  const { store, spaceId, engine } = useData();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const { fmt } = useDisplayMoney();
  const currency = space?.currency ?? 'EUR';
  const model = usePlanning();
  const ops = usePlanningOps();
  // #505: a space this identity only reads shows its plan like a past period
  const canEdit = useCanEdit();

  const [viewBack, setViewBack] = useState(0);
  const [sandboxMode, setSandboxMode] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheet, setSheet] = useState<MenuItem | 'ahead' | null>(null);
  const [reorderSegment, setReorderSegment] = useState<PlanSegmentKind | null>(null);
  // #692: the open subject is a page of its own and a history entry: back — the arrow, the browser's, the phone's — leaves it
  const navigate = useNavigate();
  const router = useRouter();
  const { subject: openSubjectId = null } = useSearch({ strict: false }) as { subject?: string };
  const openSubject = (id: string) => void navigate({ to: '/planning', search: { subject: id } });
  const closeSubject = () => router.history.back();
  const [editing, setEditing] = useState<{ subject: PlanSubjectRow | null; preset?: EditorPreset } | null>(null);
  const [adding, setAdding] = useState<Exclude<PlanSegmentKind, 'expenses'> | null>(null);
  const [unplannedOpen, setUnplannedOpen] = useState<UnplannedRow | null>(null);
  const [startOverOpen, setStartOverOpen] = useState(false);
  const [sandboxFromOpen, setSandboxFromOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const cats = useCategories();
  const overBudget = useOverBudgetGuard(spaceId);
  // what the page itself writes on a tap; a sheet over it says its own
  const failure = useWriteFailure('plan-action');
  const startOver = useFormSave('plan-start-over', startOverOpen);

  // #557: a new period carries the last plan over by itself, once per period; the start screen stays away meanwhile
  const unreachable = useOfflineReason() !== null;
  const synced = useCarryGate(engine, unreachable);
  const carrying = useCarryOver({
    canEdit,
    continuable: !!model?.continuable,
    carryKey: model ? `${spaceId}:${model.period.start}` : null,
    synced,
    carry: ops.continuePlan,
  });
  // folds are remembered per device
  const [folds, setFolds] = useState<Set<PlanSegmentKind>>(() => readFolds(spaceId));
  const toggleSegmentFold = (kind: PlanSegmentKind) =>
    setFolds((prev) => {
      const next = toggleFold(prev, kind);
      writeFolds(spaceId, next);
      return next;
    });

  const plan = useMemo(() => (model ? viewedPlan(model, viewBack, sandboxMode) : null), [model, viewBack, sandboxMode]);
  const views = useMemo(() => (model && plan ? model.viewsOf(plan) : []), [model, plan]);
  const openView: SubjectView | null = views.find((v) => v.subject.id === openSubjectId) ?? null;
  const editability = canEdit && model && plan ? model.editabilityOf(plan) : 'readOnly';
  const editable = editability === 'full';
  const canFill = editability !== 'readOnly';

  const startSandbox = (from: 'plan' | 'rollover') => {
    setSandboxFromOpen(false);
    void failure.run(() => ops.createSandbox(from)).then((landed) => landed && setSandboxMode(true));
  };

  const pick = (item: MenuItem) => {
    setMenuOpen(false);
    if (item === 'sandbox') {
      if (model?.sandbox) setSandboxMode(true);
      // #692: with an earlier plan to carry over there are two ways to begin one, so it asks
      else if (model?.rollable) setSandboxFromOpen(true);
      else startSandbox('plan');
      return;
    }
    if (item === 'startOver') {
      setStartOverOpen(true);
      return;
    }
    setSheet(item);
  };

  const needOf = (kind: PlanSegmentKind): number =>
    views.filter((v) => v.subject.segment === kind && v.subject.snoozed !== 1).reduce((sum, v) => sum + shortfallCents(v), 0);
  const fundSegment = (kind: PlanSegmentKind) => {
    if (!model || !plan) return;
    overBudget.guard(model.toAllocateOf(plan), needOf(kind), () => void failure.run(() => ops.fundSegment(plan, kind)));
  };
  const fundToTarget = (view: SubjectView) => {
    if (!model || !plan) return;
    const need = shortfallCents(view);
    overBudget.guard(model.toAllocateOf(plan), need, () => void failure.run(() => ops.fund(view.subject.id, view.fundedCents + need)));
  };

  const segmentBlocks = () => {
    if (!model || !plan) return null;
    // a blueprint and a period ahead bought nothing; a hidden Goals segment still shows what a goal bought
    const bought = plan.kind !== 'blueprint' && viewBack >= 0 ? model.goalPurchasesOf(plan) : [];
    return model
      .segmentsOf(plan)
      .filter((s) => s.hidden !== 1 || (s.kind === 'goals' && bought.length > 0))
      .map((s) => (
        <SegmentSection
          key={s.kind}
          kind={s.kind}
          extra={
            s.kind === 'goals' && bought.length > 0
              ? bought.map((purchase) => <GoalBoughtRow key={purchase.goal.id} purchase={purchase} model={model} fmt={fmt} currency={currency} />)
              : undefined
          }
          views={views.filter((v) => v.subject.segment === s.kind)}
          model={model}
          editable={editable}
          canFill={canFill}
          fmt={fmt}
          currency={currency}
          onFill={() => fundSegment(s.kind)}
          onFundToTarget={fundToTarget}
          onAdd={() => (s.kind === 'expenses' ? setEditing({ subject: null }) : setAdding(s.kind))}
          onOpen={(view) => openSubject(view.subject.id)}
          folded={folds.has(s.kind)}
          onToggleFold={() => toggleSegmentFold(s.kind)}
        />
      ));
  };

  const body = () => {
    if (!model) return null;
    if (!plan) {
      if (viewBack === 0 && carrying) {
        return (
          <p className="py-8 text-center text-[13px] text-ink-3" data-testid="plan-carrying">
            {t('plan.carryingOver')}
          </p>
        );
      }
      if (viewBack === 0 && !canEdit) {
        return (
          <p className="py-8 text-center text-[13px] text-ink-3" data-testid="plan-none-readonly">
            {t('plan.noPlanPast')}
          </p>
        );
      }
      if (viewBack === 0) return <StartPlanCard model={model} ops={ops} currency={currency} />;
      if (viewBack > 0) {
        return (
          <p className="py-8 text-center text-[13px] text-ink-3" data-testid="plan-nopast">
            {t('plan.noPlanPast')}
          </p>
        );
      }
      return (
        <div className="rounded-card border border-line bg-surface p-4 text-center" data-testid="plan-ahead-empty">
          <p className="text-[13px] text-ink-3">{t('plan.aheadEmpty')}</p>
          {model.plan && canEdit ? (
            <Button size="sm" className="mt-3" data-testid="plan-ahead-start" onClick={() => void failure.run(() => ops.fundAhead(viewedPeriod(model, viewBack)))}>
              {t('plan.aheadStart')}
            </Button>
          ) : (
            <p className="mt-2 text-[11px] text-ink-3">{t('plan.aheadNeedsCurrent')}</p>
          )}
        </div>
      );
    }
    return (
      <>
        <PlanHeader
          model={model}
          plan={plan}
          editable={canFill}
          fmt={fmt}
          currency={currency}
          onFillAll={() => void failure.run(() => ops.fillAll(plan))}
          onWithdrawAll={() => void failure.run(() => ops.withdrawAll(plan))}
          onAhead={() => canEdit && setSheet('ahead')}
        />
        {editability === 'moveOnly' && (
          <p className="mt-2 px-1 text-center text-[11px] text-ink-3" data-testid="plan-moveonly">
            {t('plan.previous')}
          </p>
        )}
        {editability === 'readOnly' && canEdit && (
          <p className="mt-2 px-1 text-center text-[11px] text-ink-3" data-testid="plan-readonly">
            {t('plan.readOnly')}
          </p>
        )}
        {viewBack === 0 && canEdit && <SandboxStrip model={model} sandboxMode={sandboxMode} onMode={setSandboxMode} ops={ops} />}
        {viewBack === 0 && canEdit && plan.kind === 'actual' && aheadDiffers(model, plan) && (
          <button
            data-testid="plan-ahead-differs-strip"
            onClick={() => setSheet('ahead')}
            className="m-tap mt-3 flex w-full items-center gap-2 rounded-card bg-bg-2 px-3 py-2 text-left text-[12px] text-ink-2"
          >
            <Icon name="calendar-sync-outline" size={16} color="var(--m-accent-deep)" />
            <span className="min-w-0 flex-1">{t('plan.applyAheadHint')}</span>
            <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
          </button>
        )}
        {/* #557: the pill opens a review that walks the red ones; no auto-fix */}
        {model.attention.length > 0 && plan.kind === 'actual' && viewBack === 0 && (
          <div className="mt-3 px-1" data-testid="plan-attention">
            <button
              type="button"
              data-testid="plan-attention-review"
              disabled={!canEdit}
              onClick={() => setReviewOpen(true)}
              className="m-tap inline-flex items-center gap-2 border-none bg-transparent p-0"
            >
              <Pill tone="negative">{t('plan.home.red', { n: model.attention.length })}</Pill>
              {canEdit && <span className="text-[11px] font-semibold text-accent-deep">{t('plan.review.open')}</span>}
            </button>
          </div>
        )}
        {segmentBlocks()}
        {plan.kind !== 'blueprint' && viewBack >= 0 && (
          <UnplannedSection rows={model.unplannedOf(plan)} model={model} fmt={fmt} currency={currency} onOpen={setUnplannedOpen} />
        )}
      </>
    );
  };

  if (openView && model && plan) {
    return (
      <SubjectScreen
        key={openView.subject.id}
        view={openView}
        model={model}
        plan={plan}
        editability={editability}
        ops={ops}
        fmt={fmt}
        currency={currency}
        onClose={closeSubject}
        onEdit={(subject) => {
          closeSubject();
          setEditing({ subject });
        }}
      />
    );
  }

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-planning">
      <AppBar
        large
        title={t('plan.title')}
        trailing={
          <>
            <HelpButton tourId="planning" />
            {model?.plan && (
              <IconButton label={t('plan.menu.title')} testId="plan-menu" onClick={() => setMenuOpen(true)}>
                <Icon name="dots-vertical" size={22} />
              </IconButton>
            )}
          </>
        }
      />
      <div ref={(el) => attachScrollMemory(el, 'planning')} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <IntroCard tourId="planning" />
        <ReadOnlyNote className="mb-2" testId="plan-readonly-note" />
        {model && <PeriodPager model={model} viewBack={viewBack} onViewBack={setViewBack} />}
        <WriteFailedNote show={failure.failed} testId="plan-action-failed" className="pb-2 text-center" />
        {body()}
      </div>

      <Sheet open={menuOpen} onOpenChange={setMenuOpen} title={t('plan.menu.title')} size="form">
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="plan-menu-sheet">
          {/* #505: a reader's menu keeps what only shows; no Start over on a period ahead: it would not continue the plan */}
          {MENU.filter((item) => (item.id !== 'startOver' || (editable && viewBack >= 0)) && (canEdit || item.id === 'insights')).map((item) => (
            <Row key={item.id} icon={item.icon} title={t(item.key)} testId={`plan-menu-${item.id}`} onClick={() => pick(item.id)} />
          ))}
        </div>
      </Sheet>
      <Sheet open={sandboxFromOpen} onOpenChange={setSandboxFromOpen} title={t('plan.sandbox.fromTitle')} size="form">
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="plan-sandbox-from">
          <Row icon="content-copy" title={t('plan.sandbox.fromPlan')} sub={t('plan.sandbox.fromPlanSub')} testId="plan-sandbox-from-plan" onClick={() => startSandbox('plan')} />
          {model?.rollable && (
            <Row
              icon="calendar-arrow-right"
              title={t('plan.start.rollover', { period: periodLabel(model.periodOf(model.pastPlans[0]), lang) })}
              sub={t('plan.start.rolloverSub')}
              testId="plan-sandbox-from-rollover"
              onClick={() => startSandbox('rollover')}
            />
          )}
        </div>
      </Sheet>
      <Sheet open={sheet === 'reorder'} onOpenChange={(next) => !next && setSheet(null)} title={t('plan.menu.reorder')} size="form">
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          {model && plan &&
            model
              .segmentsOf(plan)
              .filter((s) => s.hidden !== 1)
              .map((s) => (
                <Row
                  key={s.kind}
                  icon={SEGMENT_META[s.kind].icon}
                  title={t(SEGMENT_META[s.kind].labelKey)}
                  testId={`plan-reorder-${s.kind}`}
                  onClick={() => {
                    setSheet(null);
                    setReorderSegment(s.kind);
                  }}
                />
              ))}
        </div>
      </Sheet>

      {model && plan && (
        <>
          <AheadSheet open={sheet === 'ahead'} onOpenChange={(next) => !next && setSheet(null)} model={model} plan={model.plan ?? plan} ops={ops} fmt={fmt} currency={currency} />
          <BlueprintsSheet open={sheet === 'blueprints'} onOpenChange={(next) => !next && setSheet(null)} model={model} plan={plan} ops={ops} />
          <SegmentsSheet open={sheet === 'segments'} onOpenChange={(next) => !next && setSheet(null)} model={model} plan={plan} ops={ops} />
          <PoolSheet open={sheet === 'pool'} onOpenChange={(next) => !next && setSheet(null)} model={model} ops={ops} fmt={fmt} currency={currency} />
          <InsightsSheet open={sheet === 'insights'} onOpenChange={(next) => !next && setSheet(null)} model={model} fmt={fmt} currency={currency} />
          <ReorderSheet segment={reorderSegment} model={model} plan={plan} ops={ops} onClose={() => setReorderSegment(null)} />
          <AddSourceSheet segment={adding} model={model} plan={plan} ops={ops} onClose={() => setAdding(null)} />
          <UnplannedSheet
            row={canFill ? unplannedOpen : null}
            model={model}
            plan={plan}
            ops={ops}
            canPlan={editable}
            fmt={fmt}
            currency={currency}
            onPlan={(row) => {
              const main = cats.byId(row.mainId);
              setUnplannedOpen(null);
              setEditing({ subject: null, preset: { name: catName(main, t), icon: main.icon, color: main.color, catIds: [row.mainId], targetCents: row.cents } });
            }}
            onMirror={(row) => {
              // a source needs no editor: its subject mirrors the row, born unfunded
              const source = { id: row.sourceId, name: row.name, icon: row.kind === 'debt' ? undefined : row.icon, color: row.kind === 'recurring' ? undefined : row.color };
              return ops.addMirrored(plan.id, UNPLANNED_SEGMENT[row.kind], source);
            }}
            onClose={() => setUnplannedOpen(null)}
          />
          <OverBudgetSheet guard={overBudget} fmt={fmt} currency={currency} />
          {reviewOpen && model.plan && (
            <OverspentReview onClose={() => setReviewOpen(false)} model={model} plan={model.plan} ops={ops} fmt={fmt} currency={currency} />
          )}
          {/* start over removes every subject: asks first, no countdown */}
          <DangerConfirmSheet
            open={startOverOpen}
            onOpenChange={setStartOverOpen}
            title={t('plan.startOver.title')}
            body={t('plan.startOver.body')}
            confirmLabel={t('plan.startOver.confirm')}
            cooldown={0}
            testId="plan-startover-confirm"
            error={startOver.failed ? t('common.notSaved') : null}
            onConfirm={() => void startOver.save(() => ops.clearPlan(plan), () => setStartOverOpen(false))}
          />
          {editing !== null && (
            <SubjectEditor
              open
              onOpenChange={(next) => !next && setEditing(null)}
              subject={editing.subject}
              preset={editing.preset ?? null}
              plan={plan}
              model={model}
              ops={ops}
              fmt={fmt}
              currency={currency}
            />
          )}
        </>
      )}
    </div>
  );
}
