import { useMemo } from 'react';
import { useData } from '@/app/data';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { PlanKind, PlanRow, PlanSegmentKind, PlanSubjectRow } from '@/db/types';
import { useQuery } from '@/db/useQuery';
import { SEGMENT_HIDDEN_SET } from '@/domain/blockOrder';
import { isDebtTracked } from '@/domain/debts';
import type { Period } from '@/domain/periods';
import {
  ONE_OFF_SET,
  PLAN_POOL_SET,
  brokenSubjects,
  byBirth,
  fillInOrder,
  mirroredSubjectId,
  oneOffsOf,
  planId,
  recommendSubjects,
  sameSubjects,
  shortfallCents,
  stillRelevant,
  subjectFamily,
  subjectShape,
  subjectView,
} from '@/domain/planning';
import type { PlanPace, SubjectShape, SubjectView } from '@/domain/planning';
import { copiedWords, onlyValues, tickField } from '@/domain/tickSet';
import type { RuledChange } from '@/domain/tickSet';
import { measure } from '@/lib/perf';
import { logActivity } from './activity';
import type { ActivityFigures } from './activity';
import { carriedWrites, orderStamp } from './planningCarry';
import { useRateBook } from './fxBook';
import { availabilityByCat, buildPlanning, hasCurrentPlan, loadPlanningData, loadPlanningRows, planLens, sortSubjects, storedPlanLens } from './planningModel';
import { localToday } from './recurring';
import { pickSpaceMembers } from './ticks';
import type { CategoryAvailability, PlanningData, PlanningModel } from './planningModel';
import { useSpaceTransactions } from './transactions';

export type { PlanAhead, PlanEditability, PlanningData, PlanningModel, CategoryAvailability } from './planningModel';
export { segmentsOf, isMandatorySegment } from './planningModel';

function usePlanningData(active = true): PlanningData | undefined {
  const { store, spaceId } = useData();
  const rows = useQuery(
    store,
    () => (active ? measure('planning.load', () => loadPlanningRows(store, spaceId)) : Promise.resolve(undefined)),
    [spaceId, active],
    undefined,
    active ? `planningRows:${spaceId}` : undefined,
  );
  const txs = useSpaceTransactions(active);
  return useMemo(() => (rows && txs ? { ...rows, txs } : undefined), [rows, txs]);
}

export function usePlanning(): PlanningModel | undefined {
  const data = usePlanningData();
  const book = useRateBook();
  return useMemo(() => (data ? measure('planning.build', () => buildPlanning(data, planLens(data, book))) : undefined), [data, book]);
}

/** the tab's dot: does the current plan hold a subject in the red? Without a current plan it reads no transaction */
export function usePlanningDot(): boolean {
  const { store, spaceId } = useData();
  const current = useQuery(store, () => hasCurrentPlan(store, spaceId), [spaceId], false, `planCurrent:${spaceId}`) ?? false;
  const data = usePlanningData(current);
  const book = useRateBook();
  return useMemo(() => !!data && buildPlanning(data, planLens(data, book)).attention.length > 0, [data, book]);
}

export function useCategoryAvailability(active: boolean): ReadonlyMap<string, CategoryAvailability> {
  const data = usePlanningData(active);
  const book = useRateBook();
  return useMemo(() => (data ? availabilityByCat(buildPlanning(data, planLens(data, book))) : new Map<string, CategoryAvailability>()), [data, book]);
}

export type PlanStart =
  | { kind: 'empty' }
  | { kind: 'last' }
  /** #692: the last plan carried over, as a new period does by itself: what was set aside before rolls in again */
  | { kind: 'rollover' }
  | { kind: 'blueprint'; id: string }
  | { kind: 'recommendation'; nameOf: (catId: string) => string; incomeCents: number | null };

export interface ExpenseShape {
  name: string;
  icon?: string;
  color?: string;
  catIds: string[];
  excludeCatIds?: string[];
  targetCents: number;
}

export interface MirroredSource {
  id: string;
  name: string;
  icon?: string;
  color?: string;
}

export type BlueprintSave = { ok: true; id: string } | { ok: false; sameAs: string; sameId: string };

/** what a person changed of a plan's segments: where they stand, and which of them they hid or showed */
export interface SegmentChange {
  order?: PlanSegmentKind[];
  hidden: ReadonlyMap<PlanSegmentKind, boolean>;
}

export interface PlanningOps {
  startPlan: (period: Period, from: PlanStart) => Promise<string>;
  /** #557: a new period with an empty plan takes the previous subjects that still matter, unfunded; never after Start over */
  continuePlan: () => Promise<boolean>;
  addExpense: (planId: string, shape: ExpenseShape) => Promise<string>;
  updateSubject: (subjectId: string, fields: Partial<Pick<PlanSubjectRow, 'name' | 'icon' | 'color' | 'catIds' | 'excludeCatIds' | 'targetCents'>>) => Promise<void>;
  setOwnTarget: (subjectId: string, cents: number | null) => Promise<void>;
  removeSubject: (subjectId: string) => Promise<void>;
  clearPlan: (plan: PlanRow) => Promise<void>;
  addMirrored: (planId: string, segment: PlanSegmentKind, source: MirroredSource) => Promise<string>;
  /** every ticked source, or none of them */
  addAllMirrored: (planId: string, segment: PlanSegmentKind, sources: readonly MirroredSource[]) => Promise<void>;
  fund: (subjectId: string, cents: number) => Promise<void>;
  /** what one save of a subject's page changes: its funding, how it is set aside, or both together */
  saveFunding: (subjectId: string, changes: { cents?: number; pace?: PlanPace }) => Promise<void>;
  fundOneOff: (plan: PlanRow, key: string, cents: number, name?: string) => Promise<void>;
  fillSubject: (plan: PlanRow, subjectId: string) => Promise<void>;
  fillSegment: (plan: PlanRow, segment: PlanSegmentKind) => Promise<void>;
  /** every subject of a segment to its target, pool or no pool; the beyond-the-pool guard asks first */
  fundSegment: (plan: PlanRow, segment: PlanSegmentKind) => Promise<void>;
  fillAll: (plan: PlanRow) => Promise<void>;
  withdrawAll: (plan: PlanRow) => Promise<void>;
  cover: (fromId: string, toId: string, cents: number) => Promise<void>;
  reorderSubjects: (orderedIds: string[]) => Promise<void>;
  setSegments: (plan: PlanRow, change: SegmentChange) => Promise<void>;
  snooze: (subjectId: string, on: boolean) => Promise<void>;
  /** #692: how a subject whose money leaves in a later period is set aside; the plan's own choice, kept on the subject */
  setPace: (subjectId: string, pace: PlanPace) => Promise<void>;
  /** a sub under a chosen main becomes an exclusion; a subject left with no category goes (#535) */
  freeCategories: (holderId: string, catIds: string[]) => Promise<void>;
  fundAhead: (period: Period) => Promise<void>;
  withdrawAhead: (plan: PlanRow) => Promise<void>;
  /** copy the current plan's subjects into every period ahead (their funding kept where the subject persists) */
  applyToAhead: (plan: PlanRow) => Promise<void>;
  saveBlueprint: (plan: PlanRow, name: string, overrideId?: string) => Promise<BlueprintSave>;
  applyBlueprint: (blueprintId: string, target: PlanRow, alsoAhead: boolean) => Promise<void>;
  repairBlueprint: (blueprintId: string) => Promise<void>;
  renameBlueprint: (blueprintId: string, name: string) => Promise<void>;
  deleteBlueprint: (blueprintId: string) => Promise<void>;
  /** `rollover` (#692): not a copy of the plan but the last plan carried over, as the period would have started */
  createSandbox: (from?: 'plan' | 'rollover') => Promise<string>;
  resetSandbox: () => Promise<void>;
  finalizeSandbox: () => Promise<void>;
  deleteSandbox: () => Promise<void>;
  setPoolAccounts: (change: RuledChange) => Promise<void>;
}

type SubjectFields = Omit<PlanSubjectRow, 'id' | 'spaceId' | 'hlc' | 'deleted' | 'fieldVersions'>;

interface Gift {
  name: string;
  cents: number;
}

/** an absent optional field is written as an explicit null: the merge then clears it on every device instead of keeping what the row held before */
const orNull = <T>(value: T | undefined): T => value ?? (null as never);

// THE RESET RULE: a mirrored subject keeps its deterministic id, so Start over's tombstone is revived by adding it again
// and the per-field merge would keep old fields (skip, funding): every add writes the WHOLE field set, absent ones as null
const shapeFields = (shape: SubjectShape, planId: string, fundedCents = 0): SubjectFields => ({
  planId,
  segment: shape.segment,
  order: shape.order,
  name: shape.name,
  icon: orNull(shape.icon),
  color: orNull(shape.color),
  catIds: orNull(shape.catIds),
  excludeCatIds: orNull(shape.excludeCatIds?.length ? shape.excludeCatIds : undefined),
  targetCents: orNull(shape.targetCents),
  sourceId: orNull(shape.sourceId),
  fundedCents,
  snoozed: 0,
  pace: orNull(shape.pace),
});

const idForShape = (repo: Repo, planId: string, shape: SubjectShape): string =>
  shape.sourceId ? mirroredSubjectId(planId, shape.segment, shape.sourceId) : repo.newId();

// carry-over ids are deterministic, expense subjects too: two devices carrying over must land on the same rows;
// an expense subject keeps the tail of its first id so ids never grow
const carriedIdFor = (planId: string, shape: SubjectShape, sourceSubjectId: string): string =>
  shape.sourceId ? mirroredSubjectId(planId, shape.segment, shape.sourceId) : `psub:${planId}:expenses:${sourceSubjectId.slice(sourceSubjectId.lastIndexOf(':') + 1)}`;

/** a plan's segments on a copy of it: their order and each one's hide switch, as the plan has them; `onto`: the row the
 *  copy is written on, where it exists */
const segmentFields = (from: Partial<PlanRow> | undefined, onto?: PlanRow): Partial<PlanRow> => ({
  segmentOrder: from?.segmentOrder ?? null,
  ...(copiedWords(from, onto, SEGMENT_HIDDEN_SET) as object),
});

const planFields = (kind: PlanKind, periodStart: string, segmentsFrom: Partial<PlanRow> | undefined, onto?: PlanRow) => ({
  kind,
  periodStart,
  ...segmentFields(segmentsFrom, onto),
  fresh: 0 as 0 | 1,
});

interface LaidRow {
  id: string;
  fields: SubjectFields;
  versions: Readonly<Record<string, string>>;
}

// what a copy sets itself instead of taking from its source: these ride with the row's first write
const OWN_SUBJECT_FIELDS = ['planId', 'fundedCents', 'snoozed'] as const;
const OWN_PLAN_FIELDS = ['periodStart', 'fresh'] as const;

const NO_ONE_OFFS: ReadonlyMap<string, number> = new Map();

const ONE_OFF_KIND: Partial<Record<PlanSegmentKind, string>> = { recurring: 'recurring', debts: 'debt', events: 'event', goals: 'goal' };

/** a subject's identity across copies: the mirrored source, or the expense subject's name and categories —
 *  in one order: a row keeps them as they were ticked, a shape sorted */
const signatureOf = (s: Pick<PlanSubjectRow, 'segment' | 'sourceId' | 'name' | 'catIds'>): string =>
  `${s.segment}|${s.sourceId ?? ''}|${s.sourceId ? '' : s.name}|${[...(s.catIds ?? [])].sort((a, b) => a.localeCompare(b)).join(',')}`;

const fundingFrom =
  (source: readonly PlanSubjectRow[]) =>
  (shape: SubjectShape): number =>
    source.find((s) => signatureOf(s) === signatureOf(shape))?.fundedCents ?? 0;

/** the plan row as the fresh model knows it (the caller's copy may predate a write) */
const planIn = (model: PlanningModel, plan: PlanRow): PlanRow => model.data.plans.find((p) => p.id === plan.id) ?? plan;

// every command reads a FRESH model: the screen's model can lag the store, and a stale snapshot loses rows
export function usePlanningOps(): PlanningOps {
  const { store, repo, spaceId } = useData();
  return useMemo(() => buildOps(store, repo, spaceId), [store, repo, spaceId]);
}

type Act = (kind: string, detail?: string, figures?: ActivityFigures) => void;

export function buildOps(store: StorageBackend, repo: Repo, spaceId: string, today?: string): PlanningOps {
  const act: Act = (kind, detail, figures) => void logActivity(store, repo, spaceId, kind, detail, figures);
  // a command that writes more than one row is one set: cut short, the plan and its sandbox stay as they were, and the
  // screen's "nothing was changed" is true. Its history line follows once the set landed
  const inOneSet =
    <A extends unknown[], R>(pick: (inner: PlanningOps) => (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const lines: Parameters<Act>[] = [];
      const later: Act = (...line) => void lines.push(line);
      const result = await repo.atomic((tx) => pick(opsOn(tx.store, tx, spaceId, today, later))(...args));
      for (const line of lines) act(...line);
      return result;
    };
  return {
    ...opsOn(store, repo, spaceId, today, act),
    startPlan: inOneSet((inner) => inner.startPlan),
    clearPlan: inOneSet((inner) => inner.clearPlan),
    createSandbox: inOneSet((inner) => inner.createSandbox),
    resetSandbox: inOneSet((inner) => inner.resetSandbox),
    finalizeSandbox: inOneSet((inner) => inner.finalizeSandbox),
    deleteSandbox: inOneSet((inner) => inner.deleteSandbox),
    deleteBlueprint: inOneSet((inner) => inner.deleteBlueprint),
    addExpense: inOneSet((inner) => inner.addExpense),
    addMirrored: inOneSet((inner) => inner.addMirrored),
    addAllMirrored: inOneSet((inner) => inner.addAllMirrored),
    saveFunding: inOneSet((inner) => inner.saveFunding),
    fillSubject: inOneSet((inner) => inner.fillSubject),
    fillSegment: inOneSet((inner) => inner.fillSegment),
    fundSegment: inOneSet((inner) => inner.fundSegment),
    fillAll: inOneSet((inner) => inner.fillAll),
    withdrawAll: inOneSet((inner) => inner.withdrawAll),
    cover: inOneSet((inner) => inner.cover),
    reorderSubjects: inOneSet((inner) => inner.reorderSubjects),
    setSegments: inOneSet((inner) => inner.setSegments),
    fundAhead: inOneSet((inner) => inner.fundAhead),
    withdrawAhead: inOneSet((inner) => inner.withdrawAhead),
    applyToAhead: inOneSet((inner) => inner.applyToAhead),
    saveBlueprint: inOneSet((inner) => inner.saveBlueprint),
    applyBlueprint: inOneSet((inner) => inner.applyBlueprint),
    repairBlueprint: inOneSet((inner) => inner.repairBlueprint),
  };
}

function opsOn(store: StorageBackend, repo: Repo, spaceId: string, today: string | undefined, act: Act): PlanningOps {
  // the rates the device keeps, read through the store it is given: inside a set nothing waits on the network
  const fresh = async (): Promise<PlanningModel> => {
    const data = await loadPlanningData(store, spaceId);
    return buildPlanning(data, await storedPlanLens(store, data, localToday()), today);
  };
  const nameOf = async (subjectId: string): Promise<string | undefined> => (await store.get('planSubject', subjectId))?.name;
  const write = (id: string, fields: Partial<SubjectFields>) => repo.upsert('planSubject', spaceId, id, fields);

  const relevantShapes = (model: PlanningModel, rows: readonly PlanSubjectRow[], period: Period): SubjectShape[] =>
    byBirth(rows)
      .filter((s) => stillRelevant(s, period, model.relevance))
      .map(subjectShape);

  /** a plan's subjects on the rows they take in the plan `targetId` — the same rows whichever device or door copies them */
  const carriedRows = (model: PlanningModel, source: PlanRow, period: Period, targetId: string): LaidRow[] =>
    byBirth(model.subjectsOf(source))
      .filter((row) => stillRelevant(row, period, model.relevance))
      .map((row) => {
        const shape = subjectShape(row);
        return { id: carriedIdFor(targetId, shape, row.id), fields: shapeFields(shape, targetId), versions: row.fieldVersions };
      });

  // a device that knows no plan for the period may just not have pulled it: rows go down stamped, nothing is overwritten
  // `fresh` (#692): started by hand on its own period — nothing set aside before it rolls in; a carry-over never is
  const layOut = async (
    model: PlanningModel,
    period: Period,
    rows: readonly LaidRow[],
    from: PlanRow | undefined,
    fresh = false,
  ): Promise<number> => {
    const id = planId(spaceId, 'actual', period.start);
    const known = await store.get('plan', id);
    const plan = { ...planFields('actual', period.start, from, known), fresh: fresh ? (1 as const) : (0 as const) };
    if (!known) {
      // the subjects before the plan: a push cut short leaves no plan standing, and whoever opens the period next finishes it
      const written = await repo.upsertStamped(spaceId, [
        ...rows.flatMap((row) => carriedWrites('planSubject', row.id, row.fields, row.versions, 'planId', OWN_SUBJECT_FIELDS)),
        ...carriedWrites('plan', id, plan, from?.fieldVersions ?? {}, 'kind', OWN_PLAN_FIELDS),
      ]);
      // the person's own act, under a clock of now: a carry-over another device laid down meanwhile does not undo it
      if (fresh) await repo.upsert('plan', spaceId, id, { fresh: 1 });
      return written;
    }
    // started over: the new rows must outrank the tombstones, and nothing of before comes back with them
    if (known.deleted === 1) await removeSubjects(model.data.subjects.filter((s) => s.planId === id));
    await repo.upsert('plan', spaceId, id, { ...plan, ...oneOffFields(known, NO_ONE_OFFS) });
    for (const row of rows) await write(row.id, row.fields);
    return rows.length + 1;
  };

  /** the plan's one-offs as exactly `next`, on the row as it stands */
  const oneOffFields = (plan: PlanRow | undefined, next: ReadonlyMap<string, number>) => onlyValues(plan, ONE_OFF_SET, next) as Partial<PlanRow>;

  const absorbOneOffs = async (model: PlanningModel, planIdOf: string, keys: readonly string[]): Promise<number> => {
    const row = model.data.plans.find((p) => p.id === planIdOf);
    const taken = [...oneOffsOf(row)].filter(([key]) => keys.includes(key));
    if (!row || taken.length === 0) return 0;
    await repo.upsert('plan', spaceId, row.id, Object.fromEntries(taken.map(([key]) => [tickField(ONE_OFF_SET, key), null])));
    return taken.reduce((sum, [, cents]) => sum + cents, 0);
  };

  // a subject is born unfunded: what the period already paid for it is not funded by itself, the person assigns it
  // (the pool reads as what the period started with); a copy keeps its twin's funding where the caller passes one
  const copyShapes = async (planId: string, shapes: readonly SubjectShape[], funded?: (shape: SubjectShape) => number) => {
    for (const shape of shapes) {
      await write(idForShape(repo, planId, shape), shapeFields(shape, planId, funded?.(shape) ?? 0));
    }
  };

  const removeSubjects = async (rows: readonly PlanSubjectRow[]) => {
    for (const row of rows) await repo.remove('planSubject', spaceId, row.id);
  };

  const replaceSubjects = async (model: PlanningModel, target: PlanRow, shapes: readonly SubjectShape[], keepFunding: boolean) => {
    const existing = model.subjectsOf(target);
    // by what the subject is, not by its id: an expense subject has no id two plans share, and its money must not go with a new one
    const twins = new Map(existing.map((s) => [signatureOf(s), s]));
    const kept = new Set<string>();
    for (const shape of shapes) {
      const twin = twins.get(signatureOf(shape));
      const id = twin?.id ?? idForShape(repo, target.id, shape);
      kept.add(id);
      await write(id, shapeFields(shape, target.id, keepFunding ? (twin?.fundedCents ?? 0) : 0));
    }
    await removeSubjects(existing.filter((s) => !kept.has(s.id)));
  };

  // THE ROW RULE (#557): a row holds the period's OWN funding; rolled-over money is derived on top (carriedCents).
  // Writes turn what the screen says the subject holds in all into the row's part: below zero when rolled-over money goes
  const giveTo = async (views: readonly SubjectView[], availableCents: number): Promise<Gift[]> => {
    const given: Gift[] = [];
    for (const [id, give] of fillInOrder(views, availableCents)) {
      const view = views.find((v) => v.subject.id === id);
      if (!view) continue;
      await write(id, { fundedCents: view.subject.fundedCents + give });
      given.push({ name: view.subject.name, cents: give });
    }
    return given;
  };

  const actGiven = (given: readonly Gift[]) => {
    if (given.length === 0) return;
    const amountCents = given.reduce((sum, g) => sum + g.cents, 0);
    if (given.length === 1) act('planFill', given[0].name, { amountCents });
    else act('planFillMany', String(given.length), { amountCents });
  };

  const actSet = (name: string | undefined, amountCents: number, fromCents: number) => {
    if (amountCents === 0) act('planEmpty', name, { amountCents: fromCents });
    else act('planSet', name, { amountCents, fromCents });
  };

  const viewOf = (model: PlanningModel, subjectId: string): SubjectView | undefined => {
    const subject = model.data.subjects.find((s) => s.id === subjectId);
    const plan = subject && model.data.plans.find((p) => p.id === subject.planId);
    return plan ? model.viewsOf(plan).find((v) => v.subject.id === subjectId) : undefined;
  };

  const fillViews = async (plan: PlanRow, pick: (views: SubjectView[]) => SubjectView[]) => {
    const model = await fresh();
    const target = planIn(model, plan);
    actGiven(await giveTo(pick(model.viewsOf(target)), model.toAllocateOf(target)));
  };

  /** `rolledToo` frees rolled-over money too; a period ahead keeps it (the earlier plans' money) */
  const zeroAll = async (plan: PlanRow, rolledToo: boolean): Promise<number> => {
    const model = await fresh();
    let freed = 0;
    for (const view of model.viewsOf(planIn(model, plan))) {
      const want = rolledToo && view.carriedCents > 0 ? -view.carriedCents : 0;
      freed += view.subject.fundedCents - want;
      if (view.subject.fundedCents !== want) await write(view.subject.id, { fundedCents: want });
    }
    return freed;
  };

  /** munni's suggestion on rows two devices agree on: a mirrored source's own, an expense subject's by its main category */
  const recommendedRows = (model: PlanningModel, period: Period, from: Extract<PlanStart, { kind: 'recommendation' }>, targetId: string): LaidRow[] =>
    recommendSubjects({
      catalog: model.data.catalog,
      nameOf: from.nameOf,
      pastLedgers: model.pastLedgers,
      budgets: model.data.budgets,
      recurrings: model.data.recurrings,
      accounts: model.data.accounts,
      poolIds: model.poolIds,
      events: model.data.events,
      goals: model.data.goals,
      incomeCents: from.incomeCents,
      space: model.data.space ?? { periodType: 'month', periodDay: 1 },
      lens: model.lens,
      period,
    }).map((shape, index) => ({
      id: shape.sourceId ? mirroredSubjectId(targetId, shape.segment, shape.sourceId) : `psub:${targetId}:expenses:${shape.catIds?.[0] ?? index}`,
      fields: shapeFields(shape, targetId),
      versions: { planId: orderStamp(index) },
    }));

  const copyWithFunding = async (targetId: string, source: readonly PlanSubjectRow[]) =>
    copyShapes(targetId, byBirth(source).map(subjectShape), fundingFrom(source));

  const nextOrder = (model: PlanningModel, plan: string, segment: PlanSegmentKind): number => {
    const target = model.data.plans.find((p) => p.id === plan);
    return target ? model.subjectsOf(target).filter((s) => s.segment === segment).length : 0;
  };

  const ops: PlanningOps = {
    startPlan: async (period, from) => {
      const model = await fresh();
      const id = planId(spaceId, 'actual', period.start);
      const latest = model.pastPlans.find((p) => p.periodStart! < period.start);
      const fromLast = from.kind === 'last' || from.kind === 'rollover';
      const source = fromLast ? latest : model.blueprints.find((b) => from.kind === 'blueprint' && b.id === from.id);
      let rows: LaidRow[] = [];
      if (source) rows = carriedRows(model, source, period, id);
      else if (from.kind === 'recommendation') rows = recommendedRows(model, period, from, id);
      // a period ahead is started early, not started over: what rolls into it once it is the current one stays;
      // a carry-over asked for by hand is the carry-over, so it keeps what was set aside before
      await layOut(model, period, rows, source ?? latest, from.kind !== 'rollover' && period.start <= model.period.start);
      act('planStart');
      return id;
    },

    continuePlan: async () => {
      const model = await fresh();
      const source = model.pastPlans.at(0);
      if (!model.continuable || !source) return false;
      const id = planId(spaceId, 'actual', model.period.start);
      // made meanwhile, or started over on another device
      if (await store.get('plan', id)) return false;
      if ((await layOut(model, model.period, carriedRows(model, source, model.period, id), source)) > 0) act('planStart');
      return true;
    },

    addExpense: async (plan, shape) => {
      const model = await fresh();
      const id = repo.newId();
      // born unfunded: its spending so far reads "Over by" until funded, unless its main had one-off money (#494)
      const mains = shape.catIds.filter((catId) => !model.data.catalog.byId(catId).parentId);
      const funded = await absorbOneOffs(model, plan, mains.map((mainId) => `category:${mainId}`));
      await write(id, shapeFields({ ...shape, segment: 'expenses', order: nextOrder(model, plan, 'expenses') }, plan, funded));
      act('planSubjectAdd', shape.name);
      return id;
    },

    updateSubject: async (subjectId, fields) => {
      await write(subjectId, fields);
      act('planSubjectEdit', fields.name ?? (await nameOf(subjectId)));
    },

    setOwnTarget: async (subjectId, cents) => {
      const own = cents === null ? null : Math.max(0, Math.round(cents));
      await write(subjectId, { targetCents: own ?? orNull(undefined) });
      const name = await nameOf(subjectId);
      if (own === null) act('planSubjectEdit', name);
      else act('planTarget', name, { amountCents: own });
    },

    removeSubject: async (subjectId) => {
      const name = await nameOf(subjectId);
      await repo.remove('planSubject', spaceId, subjectId);
      act('planSubjectRemove', name);
    },

    clearPlan: async (plan) => {
      // start over: subjects go (funding back to the pool, spending under Unplanned), an actual plan with its sandbox too;
      // the tombstone also stops the period carrying the last plan over; blueprints and periods ahead are untouched
      const model = await fresh();
      const target = planIn(model, plan);
      // one burst: the screen goes from the plan straight to the start screen, never through a half-emptied plan
      await repo.batch(async () => {
        await removeSubjects(model.subjectsOf(target));
        if (target.kind === 'actual') {
          if (model.sandbox && target.periodStart === model.period.start) {
            await removeSubjects(model.subjectsOf(model.sandbox));
            await repo.remove('plan', spaceId, model.sandbox.id);
          }
          await repo.remove('plan', spaceId, target.id);
        } else if (oneOffsOf(target).size > 0) {
          await repo.upsert('plan', spaceId, target.id, oneOffFields(target, NO_ONE_OFFS));
        }
      });
      act('planClear');
    },

    addMirrored: async (plan, segment, source) => {
      const model = await fresh();
      const id = mirroredSubjectId(plan, segment, source.id);
      const kind = ONE_OFF_KIND[segment];
      const funded = kind ? await absorbOneOffs(model, plan, [`${kind}:${source.id}`]) : 0;
      await write(id, shapeFields({ segment, order: nextOrder(model, plan, segment), name: source.name, icon: source.icon, color: source.color, sourceId: source.id }, plan, funded));
      act('planSubjectAdd', source.name);
      return id;
    },

    addAllMirrored: async (plan, segment, sources) => {
      for (const source of sources) await ops.addMirrored(plan, segment, source);
    },

    fund: async (subjectId, cents) => {
      const view = viewOf(await fresh(), subjectId);
      const amount = Math.max(0, Math.round(cents));
      await write(subjectId, { fundedCents: amount - (view?.carriedCents ?? 0) });
      actSet(view?.subject.name, amount, view?.fundedCents ?? 0);
    },

    saveFunding: async (subjectId, { cents, pace }) => {
      if (pace !== undefined) await ops.setPace(subjectId, pace);
      if (cents !== undefined) await ops.fund(subjectId, cents);
    },

    fundOneOff: async (plan, key, cents, name) => {
      const model = await fresh();
      const target = planIn(model, plan);
      const amount = Math.max(0, Math.round(cents));
      await repo.upsert('plan', spaceId, target.id, { [tickField(ONE_OFF_SET, key)]: amount > 0 ? amount : null } as never);
      actSet(name, amount, oneOffsOf(target).get(key) ?? 0);
    },

    fillSubject: (plan, subjectId) => fillViews(plan, (views) => views.filter((v) => v.subject.id === subjectId)),

    fillSegment: (plan, segment) => fillViews(plan, (views) => views.filter((v) => v.subject.segment === segment)),

    fundSegment: async (plan, segment) => {
      const model = await fresh();
      const given: Gift[] = [];
      for (const view of model.viewsOf(planIn(model, plan))) {
        if (view.subject.segment !== segment || view.subject.snoozed === 1) continue;
        const need = shortfallCents(view);
        if (need <= 0) continue;
        await write(view.subject.id, { fundedCents: view.subject.fundedCents + need });
        given.push({ name: view.subject.name, cents: need });
      }
      actGiven(given);
    },

    fillAll: (plan) => fillViews(plan, (views) => views),

    withdrawAll: async (plan) => {
      const freed = await zeroAll(plan, true);
      const target = planIn(await fresh(), plan);
      const oneOffs = [...oneOffsOf(target).values()];
      if (oneOffs.length > 0) await repo.upsert('plan', spaceId, plan.id, oneOffFields(target, NO_ONE_OFFS));
      act('planWithdraw', undefined, { amountCents: freed + oneOffs.reduce((sum, given) => sum + given, 0) });
    },

    cover: async (fromId, toId, cents) => {
      const model = await fresh();
      const from = viewOf(model, fromId);
      const to = viewOf(model, toId);
      if (!from || !to) return;
      const moved = Math.max(0, Math.min(Math.round(cents), from.fundedCents));
      if (moved === 0) return;
      await write(fromId, { fundedCents: from.subject.fundedCents - moved });
      await write(toId, { fundedCents: to.subject.fundedCents + moved });
      act('planCover', to.subject.name, { detail2: from.subject.name, amountCents: moved });
    },

    reorderSubjects: async (orderedIds) => {
      for (const [index, id] of orderedIds.entries()) await write(id, { order: index });
    },

    setSegments: async (plan, { order, hidden }) => {
      const model = await fresh();
      const target = planIn(model, plan);
      const switched = Object.fromEntries([...hidden].map(([kind, off]) => [tickField(SEGMENT_HIDDEN_SET, kind), off ? 1 : 0] as const));
      const off = new Set(model.segmentsOf({ ...target, ...switched }).filter((s) => s.hidden === 1).map((s) => s.kind));
      await removeSubjects(model.subjectsOf(target).filter((s) => off.has(s.segment)));
      await repo.upsert('plan', spaceId, plan.id, { ...(order ? { segmentOrder: order } : {}), ...(switched as object) });
      act('planSegments');
    },

    snooze: async (subjectId, on) => {
      await write(subjectId, { snoozed: on ? 1 : 0 });
      act(on ? 'planSkip' : 'planUnskip', await nameOf(subjectId));
    },

    setPace: async (subjectId, pace) => {
      // null, not undefined: JSON drops an undefined field, so "back to spreading" would never sync
      await write(subjectId, { pace: pace === 'catchUp' ? 'catchUp' : (null as never) });
      act(pace === 'catchUp' ? 'planPaceCatchUp' : 'planPaceSpread', await nameOf(subjectId));
    },

    freeCategories: async (holderId, catIds) => {
      const model = await fresh();
      const holder = model.data.subjects.find((s) => s.id === holderId);
      if (!holder) return;
      const wanted = new Set(catIds);
      const direct = (holder.catIds ?? []).filter((id) => !wanted.has(id));
      const chosenMains = new Set(direct);
      const viaMain = catIds.filter((id) => chosenMains.has(model.data.catalog.byId(id).parentId ?? ''));
      const excludeCatIds = [...new Set([...(holder.excludeCatIds ?? []), ...viaMain])];
      const stays = subjectFamily({ catIds: direct, excludeCatIds }, model.data.catalog).size > 0;
      if (stays) await write(holderId, { catIds: direct, excludeCatIds });
      else await repo.remove('planSubject', spaceId, holderId);
      act(stays ? 'planSubjectEdit' : 'planSubjectRemove', holder.name);
    },

    fundAhead: async (period) => {
      const model = await fresh();
      if (!model.plan) return;
      const id = planId(spaceId, 'actual', period.start);
      const existing = model.data.plans.find((p) => p.id === id);
      let subjects: PlanSubjectRow[];
      if (existing) {
        subjects = model.subjectsOf(existing);
      } else {
        // the rows a carry-over into that period would take: a device that never pulled this plan then lands on it, not beside it
        const rows = carriedRows(model, model.plan, period, id);
        await layOut(model, period, rows, model.plan);
        subjects = sortSubjects(
          rows.map((row) => ({ ...row.fields, id: row.id, spaceId, hlc: '', deleted: 0 as const, fieldVersions: {} })),
          model.segmentsOf(model.plan),
        );
      }
      const ctx = model.contextFor(period);
      const given = await giveTo(
        subjects.map((s) => subjectView(s, ctx)),
        model.toAllocateOf(model.plan),
      );
      act('planAheadFund', undefined, { amountCents: given.reduce((sum, g) => sum + g.cents, 0) });
    },

    withdrawAhead: async (plan) => {
      act('planAheadBack', undefined, { amountCents: await zeroAll(plan, false) });
    },

    applyToAhead: async (plan) => {
      const model = await fresh();
      const subjects = model.subjectsOf(planIn(model, plan));
      for (const ahead of model.ahead) {
        await replaceSubjects(model, ahead.plan, relevantShapes(model, subjects, ahead.period), true);
        await repo.upsert('plan', spaceId, ahead.plan.id, segmentFields(planIn(model, plan), ahead.plan));
      }
      act('planToAhead');
    },

    saveBlueprint: async (plan, name, overrideId) => {
      const model = await fresh();
      const subjects = model.subjectsOf(planIn(model, plan));
      const twin = model.blueprints.find((b) => b.id !== overrideId && sameSubjects(model.subjectsOf(b), subjects));
      if (twin) return { ok: false, sameAs: twin.name ?? '', sameId: twin.id };
      const id = overrideId ?? repo.newId();
      await repo.upsert('plan', spaceId, id, { kind: 'blueprint', name, ...segmentFields(planIn(model, plan), await store.get('plan', id)), savedAt: new Date().toISOString() });
      const previous = overrideId ? model.blueprints.find((b) => b.id === overrideId) : undefined;
      if (previous) await removeSubjects(model.subjectsOf(previous));
      await copyShapes(id, byBirth(subjects).map(subjectShape));
      act('planBlueprint');
      return { ok: true, id };
    },

    applyBlueprint: async (blueprintId, target, alsoAhead) => {
      const model = await fresh();
      const blueprint = model.blueprints.find((b) => b.id === blueprintId);
      if (!blueprint) return;
      const rows = model.subjectsOf(blueprint);
      const into = planIn(model, target);
      await replaceSubjects(model, into, relevantShapes(model, rows, model.periodOf(into)), true);
      await repo.upsert('plan', spaceId, target.id, segmentFields(blueprint, into));
      if (alsoAhead) {
        for (const ahead of model.ahead) {
          await replaceSubjects(model, ahead.plan, relevantShapes(model, rows, ahead.period), false);
          await repo.upsert('plan', spaceId, ahead.plan.id, segmentFields(blueprint, ahead.plan));
        }
      }
      act('planBlueprint');
    },

    repairBlueprint: async (blueprintId) => {
      const model = await fresh();
      const blueprint = model.blueprints.find((b) => b.id === blueprintId);
      if (!blueprint) return;
      const broken = brokenSubjects(model.subjectsOf(blueprint), {
        catalog: model.data.catalog,
        budgetIds: new Set(model.data.budgets.map((b) => b.id)),
        recurringIds: new Set(model.data.recurrings.map((r) => r.id)),
        loanIds: new Set(model.data.accounts.filter((a) => isDebtTracked(a)).map((a) => a.id)),
        eventIds: new Set(model.data.events.map((e) => e.id)),
        goalIds: new Set(model.data.goals.map((g) => g.id)),
      });
      await removeSubjects(broken);
      act('planBlueprint');
    },

    renameBlueprint: async (blueprintId, name) => {
      await repo.upsert('plan', spaceId, blueprintId, { name });
    },

    deleteBlueprint: async (blueprintId) => {
      const model = await fresh();
      const blueprint = model.blueprints.find((b) => b.id === blueprintId);
      if (blueprint) await removeSubjects(model.subjectsOf(blueprint));
      await repo.remove('plan', spaceId, blueprintId);
      act('planBlueprint');
    },

    createSandbox: async (from = 'plan') => {
      const model = await fresh();
      if (!model.plan) throw new Error('no plan');
      const id = planId(spaceId, 'sandbox', model.period.start);
      const last = from === 'rollover' && model.rollable ? model.pastPlans[0] : null;
      // the id is the period's: `rolled` and the one-offs are written either way, or a sandbox made again would keep the last one's
      const before = await store.get('plan', id);
      if (last) {
        await repo.upsert('plan', spaceId, id, { ...planFields('sandbox', model.period.start, last, before), ...oneOffFields(before, NO_ONE_OFFS), rolled: 1 });
        for (const row of carriedRows(model, last, model.period, id)) await write(row.id, row.fields);
      } else {
        await repo.upsert('plan', spaceId, id, {
          ...planFields('sandbox', model.period.start, model.plan, before),
          ...oneOffFields(before, oneOffsOf(model.plan)),
          rolled: 0,
        });
        await copyWithFunding(id, model.subjectsOf(model.plan));
      }
      act('planSandbox');
      return id;
    },

    resetSandbox: async () => {
      const model = await fresh();
      if (!model.plan || !model.sandbox) return;
      await removeSubjects(model.subjectsOf(model.sandbox));
      await copyWithFunding(model.sandbox.id, model.subjectsOf(model.plan));
      await repo.upsert('plan', spaceId, model.sandbox.id, { ...segmentFields(model.plan, model.sandbox), ...oneOffFields(model.sandbox, oneOffsOf(model.plan)), rolled: 0 });
      act('planSandbox');
    },

    finalizeSandbox: async () => {
      const model = await fresh();
      if (!model.plan || !model.sandbox) return;
      const sandboxSubjects = model.subjectsOf(model.sandbox);
      await removeSubjects(model.subjectsOf(model.plan));
      await copyWithFunding(model.plan.id, sandboxSubjects);
      await repo.upsert('plan', spaceId, model.plan.id, {
        ...segmentFields(model.sandbox, model.plan),
        ...oneOffFields(model.plan, oneOffsOf(model.sandbox)),
        // a sandbox laid out as the carry-over makes the plan one: its figures counted what rolled over
        ...(model.sandbox.rolled === 1 ? { fresh: 0 as const } : {}),
      });
      await removeSubjects(sandboxSubjects);
      await repo.remove('plan', spaceId, model.sandbox.id);
      act('planSandbox');
    },

    deleteSandbox: async () => {
      const model = await fresh();
      if (!model.sandbox) return;
      await removeSubjects(model.subjectsOf(model.sandbox));
      await repo.remove('plan', spaceId, model.sandbox.id);
      act('planSandbox');
    },

    setPoolAccounts: async (change) => {
      await pickSpaceMembers(repo, spaceId, PLAN_POOL_SET, () => change);
      act('planPool');
    },
  };
  return ops;
}
