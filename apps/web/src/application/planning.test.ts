// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { byBirth, mirroredSubjectId, oneOffsOf, planId } from '@/domain/planning';
import type { PlanRow } from '@/db/types';
import { buildOps, segmentsOf } from './planning';
import { buildPlanning, loadPlanningData } from './planningModel';
import { saveEvent } from '@/application/eventStore';
import { NO_RATES } from '@/test/rateBooks';
import { refuseWrites } from '@/test/refusedWrites';

const LENS = { currency: 'EUR', book: NO_RATES };

const SPACE = 's1';
const TODAY = '2026-03-15';
const MARCH = { start: '2026-03-01', end: '2026-03-31' };
const march = planId(SPACE, 'actual', MARCH.start);

async function fixture() {
  const store = new DexieBackend(new MunniDB(`munni_ops_${Math.random().toString(36).slice(2)}`));
  const repo = new Repo(store, new HlcClock('ops'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('account', SPACE, 'main', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 200_000, source: 'manual' });
  await repo.upsert('recurring', SPACE, 'rent', { name: 'Rent', kind: 'fixed', amountCents: 100_000, catId: 'housingRent', every: 'month', dueDay: 1, active: 1, icon: 'home-outline' });
  await repo.upsert('transaction', SPACE, 'r1', { accountId: 'main', date: '2026-03-01', amountCents: -100_000, currency: 'EUR', merchant: 'landlord', catId: 'housingRent', needsReview: 0, recurringId: 'rent' });
  return { store, repo, ops: buildOps(store, repo, SPACE, TODAY) };
}

const modelOf = async (store: DexieBackend) => buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
// a command's history line lands on its own after the command: only the plan's own queued changes are counted
const planOpsQueued = async (store: DexieBackend) => (await store.outboxAll()).filter((op) => op.entity !== 'activity').length;

describe('planning ops (#128)', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  it('money moved from one subject to another stands or falls whole, and so do the sources added together', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const sources = [{ id: 'rent', name: 'Rent' }, { id: 'ins', name: 'Insurance' }];
    const mend = refuseWrites('planSubject', 1);
    await expect(ops.addAllMirrored(march, 'recurring', sources)).rejects.toThrow('full');
    expect(await store.bySpace('planSubject', SPACE)).toHaveLength(0);
    await mend();
    await ops.addAllMirrored(march, 'recurring', sources);
    const [rent, ins] = sources.map((source) => mirroredSubjectId(march, 'recurring', source.id));
    await ops.fund(rent, 10_000);

    const mendAgain = refuseWrites('planSubject', 1);
    await expect(ops.cover(rent, ins, 4_000)).rejects.toThrow('full');
    await mendAgain();
    const funded = async () => (await Promise.all([rent, ins].map((id) => store.get('planSubject', id)))).map((row) => row?.fundedCents);
    expect(await funded()).toEqual([10_000, 0]);
    await ops.cover(rent, ins, 4_000);
    expect(await funded()).toEqual([6_000, 4_000]);
  });

  it('making the sandbox the plan stands or falls whole: a write failing half-way leaves the plan, the sandbox and the queue as they were', async () => {
    const { store } = await fixture();
    stores.push(store);
    const repo = new Repo(store, new HlcClock('ops-queued'), { trackOutbox: true });
    const ops = buildOps(store, repo, SPACE, TODAY);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const rent = await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    await ops.createSandbox();
    const before = await modelOf(store);
    const queued = (await store.outboxAll()).length;

    const failing = vi.spyOn(Repo.prototype, 'remove').mockImplementation(async (entity) => {
      if (entity === 'plan') throw new Error('storage full');
    });
    await expect(ops.finalizeSandbox()).rejects.toThrow('storage full');
    failing.mockRestore();
    const after = await modelOf(store);
    expect(after.sandbox?.id).toBe(before.sandbox!.id);
    expect(after.subjectsOf(after.plan!).map((row) => row.id)).toEqual([rent]);
    expect(after.subjectsOf(after.sandbox!).map((row) => row.id)).toEqual(before.subjectsOf(before.sandbox!).map((row) => row.id));
    expect(await store.outboxAll()).toHaveLength(queued);
  });

  it('starting a plan stands or falls whole: a write failing half-way leaves the period without a plan and nothing queued', async () => {
    const { store } = await fixture();
    stores.push(store);
    const repo = new Repo(store, new HlcClock('ops-queued'), { trackOutbox: true });
    const ops = buildOps(store, repo, SPACE, TODAY);
    const queued = await planOpsQueued(store);

    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(async (entity) => {
      if (entity === 'plan') throw new Error('storage full');
    });
    await expect(ops.startPlan(MARCH, { kind: 'empty' })).rejects.toThrow('storage full');
    failing.mockRestore();
    expect(await store.get('plan', march)).toBeUndefined();
    expect((await modelOf(store)).plan).toBeNull();
    expect(await planOpsQueued(store)).toBe(queued);
  });

  it('starting over stands or falls whole: a write failing half-way leaves the plan with its subjects and nothing queued', async () => {
    const { store } = await fixture();
    stores.push(store);
    const repo = new Repo(store, new HlcClock('ops-queued'), { trackOutbox: true });
    const ops = buildOps(store, repo, SPACE, TODAY);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const rent = await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    const queued = await planOpsQueued(store);

    const remove = Repo.prototype.remove;
    const failing = vi.spyOn(Repo.prototype, 'remove').mockImplementation(function (this: Repo, ...args: Parameters<typeof remove>) {
      return args[0] === 'plan' ? Promise.reject(new Error('storage full')) : remove.apply(this, args);
    });
    await expect(ops.clearPlan((await modelOf(store)).plan!)).rejects.toThrow('storage full');
    failing.mockRestore();
    const after = await modelOf(store);
    expect(after.plan?.id).toBe(march);
    expect(after.subjectsOf(after.plan!).map((row) => row.id)).toEqual([rent]);
    expect(await planOpsQueued(store)).toBe(queued);
  });

  it('a mirrored subject removed by Start over and added again starts clean: not skipped, nothing funded (user 2026-10-09)', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const id = await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent', icon: 'home-outline' });
    expect(id).toBe(mirroredSubjectId(march, 'recurring', 'rent'));
    await ops.fund(id, 50_000);
    await ops.snooze(id, true);
    expect(await store.get('planSubject', id)).toMatchObject({ snoozed: 1, fundedCents: 50_000, icon: 'home-outline', deleted: 0 });

    // Start over tombstones the plan too (#557); ids are deterministic, so adding the source again revives those very rows
    await ops.clearPlan((await modelOf(store)).plan!);
    expect((await store.get('planSubject', id))?.deleted).toBe(1);
    expect((await modelOf(store)).plan).toBeNull();
    await ops.startPlan(MARCH, { kind: 'empty' });
    await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    const revived = await store.get('planSubject', id);
    expect(revived).toMatchObject({ deleted: 0, snoozed: 0, fundedCents: 0, name: 'Rent', sourceId: 'rent', segment: 'recurring', order: 0 });
    expect(revived?.icon ?? null).toBeNull();
    expect(revived?.catIds ?? null).toBeNull();
    expect(revived?.targetCents ?? null).toBeNull();
  });

  it('#692: the way a cost is set aside is the plan’s own — kept on the subject, handed to the next period, never written on the cost', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    // due 15 September: its cycle is October–September, March is the sixth of twelve periods, seven to go
    await repo.upsert('recurring', SPACE, 'ins', { name: 'Insurance', kind: 'fixed', amountCents: 120_000, every: 'year', dueDay: 15, dueMonth: 9, active: 1 });
    await ops.startPlan(MARCH, { kind: 'empty' });
    const ins = await ops.addMirrored(march, 'recurring', { id: 'ins', name: 'Insurance' });
    const view = async (today = TODAY) => {
      const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, today);
      return model.viewsOf(model.plan!).find((v) => v.subject.sourceId === 'ins')!;
    };
    // nothing set aside yet: the amount over the seven periods left
    expect((await view()).targetCents).toBe(17_143);
    expect((await view()).setAside).toMatchObject({ amountCents: 120_000, due: '2026-09-15', cycle: { periods: 12, periodNo: 6, periodsLeft: 7 } });

    await ops.setPace(ins, 'catchUp');
    expect((await store.get('planSubject', ins))?.pace).toBe('catchUp');
    expect(Object.keys((await store.get('recurring', 'ins')) ?? {})).not.toContain('planPace');
    // six of twelve even shares are behind it: half the bill is asked at once
    expect((await view()).targetCents).toBe(60_000);

    // half of it funded; April carries the plan over with the way it is set aside, and asks for the rest of the
    // distance plus its own share
    await ops.fund(ins, 30_000);
    const april = buildOps(store, repo, SPACE, '2026-04-15');
    expect(await april.continuePlan()).toBe(true);
    expect(await view('2026-04-15')).toMatchObject({ carriedCents: 30_000, fundedCents: 30_000, targetCents: 70_000 });
    const aprilSubject = (await view('2026-04-15')).subject;
    expect(aprilSubject.pace).toBe('catchUp');

    // back to spreading in April: what is still to save over April to September, on top of what is there
    await april.setPace(aprilSubject.id, 'spread');
    expect((await store.get('planSubject', aprilSubject.id))?.pace ?? null).toBeNull();
    expect((await view('2026-04-15')).targetCents).toBe(45_000);
    // March's own subject keeps what March chose
    expect((await store.get('planSubject', ins))?.pace).toBe('catchUp');
  });

  it('#692 (user 2026-11-26): starting over starts with nothing — only a plan the new period carried over keeps what was set aside', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    await repo.upsert('recurring', SPACE, 'ins', { name: 'Insurance', kind: 'fixed', amountCents: 120_000, every: 'year', dueDay: 15, dueMonth: 9, active: 1 });
    await ops.startPlan(MARCH, { kind: 'empty' });
    const ins = await ops.addMirrored(march, 'recurring', { id: 'ins', name: 'Insurance' });
    await ops.fund(ins, 30_000);
    const APRIL = { start: '2026-04-01', end: '2026-04-30' };
    const aprilId = planId(SPACE, 'actual', APRIL.start);
    const april = buildOps(store, repo, SPACE, '2026-04-15');
    const aprilModel = async () => buildPlanning(await loadPlanningData(store, SPACE), LENS, '2026-04-15');
    const view = async () => {
      const model = await aprilModel();
      return model.viewsOf(model.plan!).find((v) => v.subject.sourceId === 'ins');
    };

    // the new period carries the plan over: March's €300 stays with the subject, and the pool does not have it
    expect(await april.continuePlan()).toBe(true);
    expect((await store.get('plan', aprilId))?.fresh ?? 0).toBe(0);
    expect(await view()).toMatchObject({ carriedCents: 30_000, fundedCents: 30_000 });
    const carried = await aprilModel();
    const heldBefore = carried.toAllocateOf(carried.plan!);

    // Start over, start empty: not a cent is funded, and the €300 is back in the pool
    await april.clearPlan(carried.plan!);
    await april.startPlan(APRIL, { kind: 'empty' });
    expect((await store.get('plan', aprilId))?.fresh).toBe(1);
    await april.addMirrored(aprilId, 'recurring', { id: 'ins', name: 'Insurance' });
    // six periods are left, and nothing is set aside: the whole bill over them
    expect(await view()).toMatchObject({ carriedCents: 0, fundedCents: 0, targetCents: 20_000 });
    const reset = await aprilModel();
    expect(reset.toAllocateOf(reset.plan!)).toBe(heldBefore + 30_000);

    // "Like the last plan" by hand is a start by hand too: the subjects come back, the money does not
    await april.clearPlan(reset.plan!);
    await april.startPlan(APRIL, { kind: 'last' });
    expect((await store.get('plan', aprilId))?.fresh).toBe(1);
    expect(await view()).toMatchObject({ carriedCents: 0, fundedCents: 0 });

    // what April sets aside itself rolls into May as before
    await april.fund((await view())!.subject.id, 20_000);
    const may = buildOps(store, repo, SPACE, '2026-05-15');
    expect(await may.continuePlan()).toBe(true);
    const mayModel = buildPlanning(await loadPlanningData(store, SPACE), LENS, '2026-05-15');
    expect(mayModel.viewsOf(mayModel.plan!).find((v) => v.subject.sourceId === 'ins')).toMatchObject({ carriedCents: 20_000, fundedCents: 20_000 });

    // a period ahead started early is not started over: what rolls into it once it is the current one stays
    const JUNE = { start: '2026-06-01', end: '2026-06-30' };
    await may.startPlan(JUNE, { kind: 'last' });
    expect((await store.get('plan', planId(SPACE, 'actual', JUNE.start)))?.fresh ?? 0).toBe(0);
  });

  it('#692 (user 2026-11-27): after Start over the period can still be had as it would have begun, and a sandbox can begin that way too', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    await repo.upsert('recurring', SPACE, 'ins', { name: 'Insurance', kind: 'fixed', amountCents: 120_000, every: 'year', dueDay: 15, dueMonth: 9, active: 1 });
    await ops.startPlan(MARCH, { kind: 'empty' });
    await ops.fund(await ops.addMirrored(march, 'recurring', { id: 'ins', name: 'Insurance' }), 30_000);
    const APRIL = { start: '2026-04-01', end: '2026-04-30' };
    const april = buildOps(store, repo, SPACE, '2026-04-15');
    const aprilModel = async () => buildPlanning(await loadPlanningData(store, SPACE), LENS, '2026-04-15');
    const insIn = (model: Awaited<ReturnType<typeof aprilModel>>, plan: 'plan' | 'sandbox') => model.viewsOf(model[plan]!).find((v) => v.subject.sourceId === 'ins');

    expect(await april.continuePlan()).toBe(true);
    let model = await aprilModel();
    expect(model.rollable).toBe(true);
    const leftForThePool = model.toAllocateOf(model.plan!);

    // started over and begun empty: no subject, nothing set aside
    await april.clearPlan(model.plan!);
    await april.startPlan(APRIL, { kind: 'empty' });

    // a sandbox as the period would have begun: March's subjects with what March set aside, beside a plan that has neither
    await april.createSandbox('rollover');
    model = await aprilModel();
    expect(model.sandbox?.rolled).toBe(1);
    expect(insIn(model, 'sandbox')).toMatchObject({ carriedCents: 30_000, fundedCents: 30_000 });
    expect(model.viewsOf(model.plan!)).toEqual([]);
    expect(model.toAllocateOf(model.sandbox!)).toBe(leftForThePool);

    // making it the plan takes the carry-over along
    await april.finalizeSandbox();
    model = await aprilModel();
    expect(model.sandbox).toBeNull();
    expect(model.plan?.fresh).toBe(0);
    expect(insIn(model, 'plan')).toMatchObject({ carriedCents: 30_000, fundedCents: 30_000 });

    // the same by hand from the start screen: Start over, then carry over
    await april.clearPlan(model.plan!);
    await april.startPlan(APRIL, { kind: 'rollover' });
    model = await aprilModel();
    expect(model.plan?.fresh).toBe(0);
    expect(insIn(model, 'plan')).toMatchObject({ carriedCents: 30_000, fundedCents: 30_000 });
    expect(model.toAllocateOf(model.plan!)).toBe(leftForThePool);

    // a copy of a plan started by hand follows that plan: nothing rolls into it, also after an earlier sandbox that did
    await april.clearPlan(model.plan!);
    await april.startPlan(APRIL, { kind: 'last' });
    await april.createSandbox();
    model = await aprilModel();
    expect(model.sandbox?.rolled).toBe(0);
    expect(insIn(model, 'sandbox')).toMatchObject({ carriedCents: 0, fundedCents: 0 });
  });

  it('#692: a loan payment due in a later period keeps what is set aside for it, like a yearly bill', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    // €300 once a year, on 10 January: seen from March the next one is eleven periods away
    await repo.upsert('account', SPACE, 'car', { name: 'Car loan', type: 'loan', currency: 'EUR', balanceCents: -900_000, source: 'manual', paymentCents: 30_000, paymentEvery: 'year', paymentEveryN: 1, paymentDay: 10 });
    await ops.startPlan(MARCH, { kind: 'empty' });
    const car = await ops.addMirrored(march, 'debts', { id: 'car', name: 'Car loan' });
    const view = async (today = TODAY) => {
      const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, today);
      return model.viewsOf(model.plan!).find((v) => v.subject.sourceId === 'car')!;
    };
    const first = await view();
    expect(first.dueThisPeriod).toBe(false);
    expect(first.setAside).toMatchObject({ amountCents: 30_000, due: '2027-01-10', cycle: { periods: 12, periodNo: 2, periodsLeft: 11 } });
    expect(first.targetCents).toBe(2_727);
    await ops.fund(car, 2_727);

    const april = buildOps(store, repo, SPACE, '2026-04-15');
    expect(await april.continuePlan()).toBe(true);
    // March's share is still there; April asks for its own on top
    expect(await view('2026-04-15')).toMatchObject({ carriedCents: 2_727, fundedCents: 2_727, targetCents: 5_454, dueThisPeriod: false });
    // catching up asks for the three shares April should stand at
    await april.setPace((await view('2026-04-15')).subject.id, 'catchUp');
    expect((await view('2026-04-15')).targetCents).toBe(7_500);
  });

  it('#557 (user 2026-11-11): what rolled over is funding like any other — set, moved and taken back in what the subject holds', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    const february = planId(SPACE, 'actual', '2026-02-01');
    await repo.upsert('recurring', SPACE, 'ins', { name: 'Insurance', kind: 'fixed', amountCents: 120_000, every: 'year', dueDay: 15, dueMonth: 9, active: 1 });
    await repo.upsert('plan', SPACE, february, { kind: 'actual', periodStart: '2026-02-01' });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(february, 'recurring', 'ins'), { planId: february, segment: 'recurring', order: 0, name: 'Insurance', sourceId: 'ins', fundedCents: 30_000 });
    // March is the plan the new period carried over: only that one keeps what February set aside (#692)
    expect(await ops.continuePlan()).toBe(true);
    const ins = mirroredSubjectId(march, 'recurring', 'ins');
    const rent = await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    const view = async (id: string) => {
      const model = await modelOf(store);
      return model.viewsOf(model.plan!).find((v) => v.subject.id === id)!;
    };
    const stored = async (id: string) => (await store.get('planSubject', id))?.fundedCents;
    expect(await view(ins)).toMatchObject({ fundedCents: 30_000, carriedCents: 30_000 });
    expect(await stored(ins)).toBe(0);

    await ops.fund(ins, 40_000);
    expect(await stored(ins)).toBe(10_000);
    expect((await view(ins)).fundedCents).toBe(40_000);

    await ops.cover(ins, rent, 25_000);
    expect(await stored(ins)).toBe(-15_000);
    expect((await view(ins)).fundedCents).toBe(15_000);
    expect((await view(rent)).fundedCents).toBe(25_000);
    await ops.cover(ins, rent, 9_999_900);
    expect((await view(ins)).fundedCents).toBe(0);
    expect((await view(rent)).fundedCents).toBe(40_000);

    await ops.fundSegment((await modelOf(store)).plan!, 'recurring');
    const filled = await view(ins);
    expect(filled.fundedCents).toBe(filled.targetCents);
    expect(filled.fundedCents).toBeGreaterThan(30_000);
    expect(filled.status).toBe('funded');

    await ops.withdrawAll((await modelOf(store)).plan!);
    expect((await view(ins)).fundedCents).toBe(0);
    expect((await view(rent)).fundedCents).toBe(0);
    const after = await modelOf(store);
    expect(after.toAllocateOf(after.plan!)).toBe(after.startedWithOf(after.plan!));
    await ops.fund(ins, 35_000);
    await ops.fundAhead(after.nextAheadPeriod);
    const ahead = (await modelOf(store)).ahead[0];
    expect(ahead.views.find((v) => v.subject.sourceId === 'ins')?.carriedCents).toBe(35_000);
    await ops.withdrawAhead(ahead.plan);
    const emptied = (await modelOf(store)).ahead[0];
    expect(emptied.fundedCents).toBe(0);
    expect(emptied.views.find((v) => v.subject.sourceId === 'ins')?.fundedCents).toBe(35_000);
  });

  it('#618: the history says which subject a command touched and how much money moved', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const rent = await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    const fun = await ops.addExpense(march, { name: 'Fun', catIds: ['entertainment'], targetCents: 5_000 });
    const history = async () => {
      // the commands log without waiting for the write
      await new Promise((resolve) => setTimeout(resolve, 30));
      const rows = (await store.bySpace('activity', SPACE)).filter((r) => r.deleted === 0).sort((a, b) => a.at.localeCompare(b.at));
      return rows.map((r) => ({ kind: r.kind, detail: r.detail, detail2: r.detail2, amountCents: r.amountCents, fromCents: r.fromCents }));
    };
    const last = async () => (await history()).at(-1);
    expect(await history()).toMatchObject([{ kind: 'planStart' }, { kind: 'planSubjectAdd', detail: 'Rent' }, { kind: 'planSubjectAdd', detail: 'Fun' }]);

    await ops.fund(rent, 60_000);
    expect(await last()).toMatchObject({ kind: 'planSet', detail: 'Rent', amountCents: 60_000, fromCents: 0 });
    await ops.fund(rent, 80_000);
    expect(await last()).toMatchObject({ kind: 'planSet', detail: 'Rent', amountCents: 80_000, fromCents: 60_000 });
    await ops.cover(rent, fun, 5_000);
    expect(await last()).toMatchObject({ kind: 'planCover', detail: 'Fun', detail2: 'Rent', amountCents: 5_000 });
    await ops.fund(fun, 0);
    expect(await last()).toMatchObject({ kind: 'planEmpty', detail: 'Fun', amountCents: 5_000 });
    await ops.fillSubject((await modelOf(store)).plan!, rent);
    expect(await last()).toMatchObject({ kind: 'planFill', detail: 'Rent', amountCents: 25_000 });
    await ops.snooze(fun, true);
    expect(await last()).toMatchObject({ kind: 'planSkip', detail: 'Fun' });
    await ops.withdrawAll((await modelOf(store)).plan!);
    expect(await last()).toMatchObject({ kind: 'planWithdraw', amountCents: 100_000 });
    await ops.removeSubject(fun);
    expect(await last()).toMatchObject({ kind: 'planSubjectRemove', detail: 'Fun' });
  });

  it('a plan started again from a blueprint revives a tombstoned twin clean too', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const id = await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    const saved = await ops.saveBlueprint((await modelOf(store)).plan!, 'Normal');
    expect(saved.ok).toBe(true);
    await ops.snooze(id, true);
    await ops.fund(id, 10_000);
    await ops.clearPlan((await modelOf(store)).plan!);
    await ops.startPlan(MARCH, { kind: 'blueprint', id: (saved as { id: string }).id });
    expect(await store.get('planSubject', id)).toMatchObject({ deleted: 0, snoozed: 0, fundedCents: 0, sourceId: 'rent' });
  });

  it('a new period carries the last plan over: the subjects that still matter, unfunded, in the order they came into the plan — and only once (#557)', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    const feb = planId(SPACE, 'actual', '2026-02-01');
    await repo.upsert('plan', SPACE, feb, { kind: 'actual', periodStart: '2026-02-01', segmentOrder: ['goals'], 'segmentHidden/events': 1, 'segmentHidden/debts': 0 });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: feb, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 9_000 });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(feb, 'recurring', 'rent'), { planId: feb, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 100_000 });
    await saveEvent(repo, SPACE, 'party', { name: 'Party', from: '2026-02-10', to: '2026-02-11', budgetCents: 5_000 });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(feb, 'events', 'party'), { planId: feb, segment: 'events', order: 0, name: 'Party', sourceId: 'party', fundedCents: 5_000 });

    expect(await ops.continuePlan()).toBe(true);
    const model = await modelOf(store);
    expect(model.plan?.id).toBe(march);
    expect(model.plan).toMatchObject({ segmentOrder: ['goals'], 'segmentHidden/events': 1, 'segmentHidden/debts': 0 });
    const carried = model.subjectsOf(model.plan!);
    expect(carried.map((s) => s.name).sort((a, b) => a.localeCompare(b))).toEqual(['Groceries', 'Rent']);
    expect(carried.every((s) => s.fundedCents === 0)).toBe(true);
    expect(carried.find((s) => s.name === 'Groceries')).toMatchObject({ id: `psub:${march}:expenses:gro`, targetCents: 15_000 });
    expect(byBirth(carried).map((s) => s.name)).toEqual(['Groceries', 'Rent']);
    expect(await ops.continuePlan()).toBe(false);
    expect((await modelOf(store)).subjectsOf(model.plan!)).toHaveLength(2);
  });

  it('after a period without a plan the newest plan before it carries over, on the rows a carry-over a period earlier would have led to (#557)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    const feb = planId(SPACE, 'actual', '2026-02-01');
    const april = planId(SPACE, 'actual', '2026-04-01');
    await repo.upsert('plan', SPACE, feb, { kind: 'actual', periodStart: '2026-02-01' });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: feb, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 9_000 });
    const inApril = buildOps(store, repo, SPACE, '2026-04-15');
    expect(await inApril.continuePlan()).toBe(true);
    const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, '2026-04-15');
    expect(model.plan?.id).toBe(april);
    expect(model.subjectsOf(model.plan!).map((s) => [s.id, s.name, s.fundedCents])).toEqual([[`psub:${april}:expenses:gro`, 'Groceries', 0]]);
  });

  it('Start over goes back to the start screen: the plan, its subjects, its one-offs and its sandbox go; the period does not carry over again (#557)', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    const feb = planId(SPACE, 'actual', '2026-02-01');
    await repo.upsert('plan', SPACE, feb, { kind: 'actual', periodStart: '2026-02-01' });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: feb, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 0 });
    await ops.continuePlan();
    let model = await modelOf(store);
    await ops.fundOneOff(model.plan!, 'recurring:rent', 50_000);
    await ops.createSandbox();
    model = await modelOf(store);
    expect([...oneOffsOf(model.sandbox)]).toEqual([['recurring:rent', 50_000]]);

    await ops.clearPlan(model.plan!);
    model = await modelOf(store);
    expect(model.plan).toBeNull();
    expect(model.sandbox).toBeNull();
    expect(model.continuable).toBe(false);
    expect(await ops.continuePlan()).toBe(false);
    await ops.startPlan(MARCH, { kind: 'empty' });
    model = await modelOf(store);
    expect(oneOffsOf(model.plan).size).toBe(0);
    expect(model.subjectsOf(model.plan!)).toEqual([]);
  });

  it('the sandbox and a blueprint take the segments as the plan has them, and hand back exactly theirs', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const plan = async () => (await modelOf(store)).plan!;
    const seen = (row: PlanRow) => segmentsOf(row).slice(0, 3).map((s) => (s.hidden === 1 ? `${s.kind} hidden` : s.kind));
    await ops.setSegments(await plan(), { order: ['goals', 'events', 'budgets'], hidden: new Map([['events', true]]) });
    const saved = (await ops.saveBlueprint(await plan(), 'Normal')) as { id: string };
    await ops.createSandbox();
    expect(seen((await modelOf(store)).sandbox!)).toEqual(['goals', 'events hidden', 'budgets']);

    await ops.setSegments((await modelOf(store)).sandbox!, { order: ['budgets', 'goals', 'events'], hidden: new Map([['events', false], ['goals', true]]) });
    await ops.finalizeSandbox();
    expect(seen(await plan())).toEqual(['budgets', 'goals hidden', 'events']);

    await ops.applyBlueprint(saved.id, await plan(), false);
    expect(seen(await plan())).toEqual(['goals', 'events hidden', 'budgets']);
  });

  it('a one-off is whole cents above nothing; the sandbox holds exactly the plan’s, and the plan exactly the sandbox’s once it is made the plan', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const plan = async () => (await modelOf(store)).plan!;
    const sandbox = async () => (await modelOf(store)).sandbox!;
    await ops.fundOneOff(await plan(), 'goal:bike', 1_000.4);
    await ops.fundOneOff(await plan(), 'debt:car', -500);
    expect([...oneOffsOf(await plan())]).toEqual([['goal:bike', 1_000]]);

    await ops.createSandbox();
    await ops.fundOneOff(await sandbox(), 'event:trip', 700);
    await ops.resetSandbox();
    expect([...oneOffsOf(await sandbox())]).toEqual([['goal:bike', 1_000]]);
    await ops.fundOneOff(await sandbox(), 'event:trip', 700);
    await ops.deleteSandbox();
    // the period's sandbox is one row: made again it starts from the plan, not from what the last one held
    await ops.createSandbox();
    expect([...oneOffsOf(await sandbox())]).toEqual([['goal:bike', 1_000]]);

    await ops.fundOneOff(await sandbox(), 'goal:bike', 0);
    await ops.fundOneOff(await sandbox(), 'event:trip', 900);
    await ops.finalizeSandbox();
    expect([...oneOffsOf(await plan())]).toEqual([['event:trip', 900]]);
  });

  it('a one-off funds an Unplanned row for this period only; planning the row takes the money along, Take all back clears it, no copy carries it (#494)', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    let model = await modelOf(store);
    const started = model.startedWithOf(model.plan!);
    await ops.fundOneOff(model.plan!, 'recurring:rent', 100_000);
    model = await modelOf(store);
    expect(model.unplannedOf(model.plan!)[0]).toMatchObject({ kind: 'recurring', cents: 100_000, fundedCents: 100_000 });
    expect(model.toAllocateOf(model.plan!)).toBe(started - 100_000);
    // a period ahead and a blueprint take the plan's shape — never its one-offs
    await ops.fundAhead(model.nextAheadPeriod);
    const saved = await ops.saveBlueprint(model.plan!, 'Normal');
    model = await modelOf(store);
    expect(oneOffsOf(model.ahead[0].plan).size).toBe(0);
    expect(oneOffsOf(model.blueprints.find((b) => b.id === (saved as { id: string }).id)).size).toBe(0);

    const id = await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    model = await modelOf(store);
    expect(oneOffsOf(model.plan).size).toBe(0);
    expect(model.viewsOf(model.plan!).find((v) => v.subject.id === id)).toMatchObject({ fundedCents: 100_000, status: 'funded' });
    expect(model.toAllocateOf(model.plan!)).toBe(started - 100_000);

    await ops.fundOneOff(model.plan!, 'goal:x', 3_000);
    await ops.withdrawAll((await modelOf(store)).plan!);
    expect(oneOffsOf((await modelOf(store)).plan).size).toBe(0);
  });

  it('applying this plan to the periods ahead keeps what a subject already holds there, an expense subject’s too', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    // categories in the order they were ticked, not the alphabet's
    await ops.addExpense(march, { name: 'Food', catIds: ['groceries', 'coffee'], targetCents: 15_000 });
    await ops.fundAhead((await modelOf(store)).nextAheadPeriod);
    let model = await modelOf(store);
    const [food] = model.subjectsOf(model.ahead[0].plan);
    expect(food).toMatchObject({ name: 'Food', fundedCents: 15_000 });

    await ops.addExpense(march, { name: 'Fun', catIds: ['entertainment'], targetCents: 5_000 });
    await ops.applyToAhead((await modelOf(store)).plan!);
    model = await modelOf(store);
    expect(model.subjectsOf(model.ahead[0].plan).map((s) => [s.name, s.fundedCents])).toEqual([['Food', 15_000], ['Fun', 0]]);
    expect(model.subjectsOf(model.ahead[0].plan)[0].id).toBe(food.id);

    const current = model.subjectsOf(model.plan!).find((s) => s.name === 'Food')!;
    await ops.fund(current.id, 12_000);
    await ops.createSandbox();
    model = await modelOf(store);
    expect(model.subjectsOf(model.sandbox!).find((s) => s.name === 'Food')?.fundedCents).toBe(12_000);
  });

  it('freeing categories takes them from the holder; a subject left with none goes, its money back to the pool (#535)', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    const both = await ops.addExpense(march, { name: 'Food', catIds: ['groceries', 'coffee'], targetCents: 10_000 });
    const one = await ops.addExpense(march, { name: 'Coffee', catIds: ['coffee'], targetCents: 1_000 });
    await ops.freeCategories(both, ['groceries']);
    expect(await store.get('planSubject', both)).toMatchObject({ deleted: 0, catIds: ['coffee'] });
    await ops.freeCategories(one, ['coffee']);
    expect((await store.get('planSubject', one))?.deleted).toBe(1);
  });

  it('an event subject takes the person’s own total, and empty goes back to the estimate (#504)', async () => {
    const { store, repo, ops } = await fixture();
    stores.push(store);
    await saveEvent(repo, SPACE, 'trip', { name: 'Trip', from: '2026-05-10', budgetCents: 60_000 });
    await ops.startPlan(MARCH, { kind: 'empty' });
    const id = await ops.addMirrored(march, 'events', { id: 'trip', name: 'Trip' });
    const target = async () => (await modelOf(store)).viewsOf((await modelOf(store)).plan!).find((v) => v.subject.id === id)?.targetCents;
    expect(await target()).toBe(20_000);
    await ops.setOwnTarget(id, 90_000);
    expect(await target()).toBe(30_000);
    await ops.setOwnTarget(id, null);
    expect(await target()).toBe(20_000);
  });

  it('planning a paid recurring cost from Unplanned moves its money into the subject: the head does not move', async () => {
    const { store, ops } = await fixture();
    stores.push(store);
    await ops.startPlan(MARCH, { kind: 'empty' });
    let model = await modelOf(store);
    expect(model.unplannedOf(model.plan!).map((r) => [r.kind, r.cents])).toEqual([['recurring', 100_000]]);
    const started = model.startedWithOf(model.plan!);
    expect(started).toBe(200_000 + 100_000);

    await ops.addMirrored(march, 'recurring', { id: 'rent', name: 'Rent' });
    model = await modelOf(store);
    expect(model.unplannedOf(model.plan!)).toEqual([]);
    expect(model.viewsOf(model.plan!)[0]).toMatchObject({ realizedCents: 100_000, fundedCents: 0, status: 'overspent' });
    expect(model.startedWithOf(model.plan!)).toBe(started);
    expect(model.toAllocateOf(model.plan!)).toBe(started);
  });
});
