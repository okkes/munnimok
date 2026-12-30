// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { OWN_CURRENCY, eventTotals } from '@/domain/events';
import { cashOutFields } from '@/domain/goals';
import type { PlanRow } from '@/db/types';
import { PLAN_POOL_SET, mirroredSubjectId, planId, unplannedKey } from '@/domain/planning';
import type { SubjectView } from '@/domain/planning';
import { reimbSettleFields } from '@/domain/reimbursement';
import { availabilityByCat, buildPlanning, loadPlanningData, segmentsOf, sortSubjects } from './planningModel';
import { saveEvent } from '@/application/eventStore';
import { NO_RATES, datedBook } from '@/test/rateBooks';
import { pickedFields } from '@/test/ticks';

const LENS = { currency: 'EUR', book: NO_RATES };

const SPACE = 's1';
const TODAY = '2026-03-15';

async function fixture() {
  const store = new DexieBackend(new MunniDB(`munni_plan_${Math.random().toString(36).slice(2)}`));
  const repo = new Repo(store, new HlcClock('plan'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('account', SPACE, 'main', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 200_000, source: 'manual' });
  await repo.upsert('account', SPACE, 'cash', { name: 'Wallet', type: 'cash', currency: 'EUR', balanceCents: 5_000, source: 'manual' });
  await repo.upsert('account', SPACE, 'save', { name: 'Savings', type: 'savings', currency: 'EUR', balanceCents: 900_000, source: 'manual' });
  await repo.upsert('recurring', SPACE, 'rent', { name: 'Rent', kind: 'fixed', amountCents: 100_000, catId: 'housingRent', every: 'month', dueDay: 1, active: 1 });
  const tx = (id: string, date: string, amountCents: number, catId: string, extra: Record<string, unknown> = {}) =>
    repo.upsert('transaction', SPACE, id, { accountId: 'main', date, amountCents, currency: 'EUR', merchant: 'x', catId, needsReview: 0, ...extra });
  await tx('g1', '2026-03-03', -6_000, 'groceries');
  await tx('g2', '2026-03-10', -5_000, 'groceries');
  await tx('g0', '2026-02-10', -9_000, 'groceries');
  await tx('r1', '2026-03-01', -100_000, 'housingRent', { recurringId: 'rent' });
  await tx('r0', '2026-02-01', -100_000, 'housingRent', { recurringId: 'rent' });
  return { store, repo };
}

const tx = (repo: Repo, id: string, date: string, amountCents: number, catId: string) =>
  repo.upsert('transaction', SPACE, id, { accountId: 'main', date, amountCents, currency: 'EUR', merchant: 'x', catId, needsReview: 0 });

/** fixture: a €1,500 balance, €1,000 of it spent this period on nothing planned */
async function bareFixture() {
  const store = new DexieBackend(new MunniDB(`munni_plan_${Math.random().toString(36).slice(2)}`));
  const repo = new Repo(store, new HlcClock('plan'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('account', SPACE, 'main', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 150_000, source: 'manual' });
  await repo.upsert('recurring', SPACE, 'rent', { name: 'Rent', kind: 'fixed', amountCents: 100_000, catId: 'housingRent', every: 'month', dueDay: 1, active: 1 });
  await tx(repo, 'c1', '2026-03-05', -100_000, 'coffee');
  return { store, repo };
}

const march = planId(SPACE, 'actual', '2026-03-01');
const february = planId(SPACE, 'actual', '2026-02-01');
const april = planId(SPACE, 'actual', '2026-04-01');

describe('planning model (#128)', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  it('the pool is the checking and cash money; what is left is what the period started with minus the subjects’ funding, ahead included', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: march, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 10_000 });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'recurring', 'rent'), { planId: march, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 100_000 });
    await repo.upsert('plan', SPACE, april, { kind: 'actual', periodStart: '2026-04-01' });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(april, 'recurring', 'rent'), { planId: april, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 50_000 });

    const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.poolCents).toBe(205_000);
    expect(model.plan?.id).toBe(march);
    // what March started with: the balance plus what it spent — groceries 11k and the rent 100k; the subjects hold
    // 110k of it, so 1k (the groceries overspend) is still money to assign, and April's 50k is held elsewhere
    expect(model.startedWithOf(model.plan!)).toBe(205_000 + 11_000 + 100_000);
    expect(model.toAllocateOf(model.plan!)).toBe(205_000 + 1_000 - 50_000);
    expect(model.startedWithOf(model.ahead[0].plan)).toBe(205_000);
    expect(model.toAllocateOf(model.ahead[0].plan)).toBe(205_000 - 50_000);
    expect(model.ahead).toHaveLength(1);
    expect(model.aheadCount).toBeCloseTo(0.5, 5);
    expect(model.nextAheadPeriod.start).toBe('2026-05-01');
    expect(model.aheadSuggested).toBe(3);

    const views = model.viewsOf(model.plan!);
    const groceries = views.find((v) => v.subject.id === 'gro')!;
    expect(groceries.realizedCents).toBe(11_000);
    expect(groceries.status).toBe('overspent');
    expect(model.attention.map((v) => v.subject.name)).toEqual(['Groceries']);
    expect(model.heldBySegment.get('expenses')).toBe(0);
    expect(model.heldBySegment.get('recurring')).toBe(0);
    expect(model.aheadFundedCents).toBe(50_000);
    expect(model.estimate(new Set(['groceries'])).lastCents).toBe(9_000);
    // every amount in the space's own currency: nothing worked out, nothing left out
    expect(model.pool).toEqual({ cents: 205_000, estimated: false, notCounted: 0 });
    expect(model.moneyOf(model.plan!)).toEqual({ estimated: false, spentEstimated: false, notCounted: 0 });
  });

  it('a dollar account in a euro plan’s pool counts at the newest rate and its figures say so; without a rate it is left out and counted', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('account', SPACE, 'usd', { name: 'Dollars', type: 'checking', currency: 'USD', balanceCents: 125_00, source: 'manual' });
    await repo.upsert('transaction', SPACE, 'u1', { accountId: 'usd', date: '2026-03-12', amountCents: -25_00, currency: 'USD', merchant: 'x', catId: 'coffee', needsReview: 0 });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    const data = await loadPlanningData(store, SPACE);

    const rated = buildPlanning(data, { currency: 'EUR', book: datedBook({ '2026-03-01': { USD: 1.25 } }) }, TODAY);
    expect(rated.poolCents).toBe(205_000 + 100_00);
    // the coffee in dollars is 20 euro of what March started with
    expect(rated.startedWithOf(rated.plan!)).toBe(205_000 + 100_00 + 11_000 + 100_000 + 20_00);
    expect(rated.moneyOf(rated.plan!)).toEqual({ estimated: true, spentEstimated: true, notCounted: 0 });

    const unrated = buildPlanning(data, LENS, TODAY);
    expect(unrated.poolCents).toBe(205_000);
    expect(unrated.startedWithOf(unrated.plan!)).toBe(205_000 + 11_000 + 100_000);
    // the account and its payment, each left out once
    expect(unrated.moneyOf(unrated.plan!)).toEqual({ estimated: false, spentEstimated: false, notCounted: 2 });
  });

  it('#455: what a cashed-out goal bought sits under the goal — no Unplanned row, no part of what the period started with', async () => {
    const { store, repo } = await bareFixture();
    stores.push(store);
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    // €1,000 came out of savings and bought the bike (the fixture's c1): the balance is where it was
    await repo.upsert('account', SPACE, 'save', { name: 'Savings', type: 'savings', currency: 'EUR', balanceCents: 0, source: 'manual' });
    await repo.upsert('transaction', SPACE, 'out', { accountId: 'save', date: '2026-03-04', amountCents: -100_000, currency: 'EUR', merchant: 'To main', catId: 'savingWithdraw', linkedAccountId: 'main', needsReview: 0 });
    await repo.upsert('goal', SPACE, 'bike', { name: 'Bike', targetCents: 100_000, allocatedCents: 0, archived: 1, ...cashOutFields('2026-03-05', ['out'], ['c1']) });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.unplannedOf(model.plan!)).toEqual([]);
    expect(model.goalPurchasesOf(model.plan!).map((p) => [p.goal.name, p.cents])).toEqual([['Bike', 100_000]]);
    expect(model.startedWithOf(model.plan!)).toBe(150_000);
    expect(model.toAllocateOf(model.plan!)).toBe(150_000);
    await repo.upsert('goal', SPACE, 'bike', { archived: 0, cashedOut: null });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.goalPurchasesOf(model.plan!)).toEqual([]);
    expect(model.unplannedOf(model.plan!).map((m) => m.cents)).toEqual([100_000]);
  });

  it('the pool reads as what the period started with (user 2026-10-08): the balance plus what already left, assigned by hand', async () => {
    const { store, repo } = await bareFixture();
    stores.push(store);
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.poolCents).toBe(150_000);
    expect(model.unplannedOf(model.plan!).map((m) => m.cents)).toEqual([100_000]);
    expect(model.startedWithOf(model.plan!)).toBe(250_000);
    expect(model.toAllocateOf(model.plan!)).toBe(250_000);
    expect([...model.heldBySegment.values()].every((cents) => cents === 0)).toBe(true);

    await repo.upsert('account', SPACE, 'main', { balanceCents: 135_000 });
    await tx(repo, 'g1', '2026-03-06', -15_000, 'groceries');
    await repo.upsert('planSubject', SPACE, 'gro', { planId: march, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 10_000 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.startedWithOf(model.plan!)).toBe(250_000);
    expect(model.toAllocateOf(model.plan!)).toBe(240_000);
    expect(model.viewsOf(model.plan!)[0].status).toBe('overspent');
    await repo.upsert('planSubject', SPACE, 'gro', { fundedCents: 15_000 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.toAllocateOf(model.plan!)).toBe(235_000);
    const sandbox = planId(SPACE, 'sandbox', '2026-03-01');
    await repo.upsert('plan', SPACE, sandbox, { kind: 'sandbox', periodStart: '2026-03-01' });
    await repo.upsert('planSubject', SPACE, 'gro-sb', { planId: sandbox, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 15_000 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.toAllocateOf(model.sandbox!)).toBe(235_000);

    await repo.upsert('plan', SPACE, april, { kind: 'actual', periodStart: '2026-04-01' });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(april, 'recurring', 'rent'), { planId: april, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 50_000 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.toAllocateOf(model.plan!)).toBe(185_000);
    expect(model.startedWithOf(model.ahead[0].plan)).toBe(135_000);
    expect(model.toAllocateOf(model.ahead[0].plan)).toBe(135_000 - 50_000);
    expect(model.heldBySegment.get('expenses')).toBe(0);
    expect(model.aheadFundedCents).toBe(50_000);
  });

  it('what the period started with does not move when a paid recurring cost, loan or goal becomes a subject (user 2026-10-09)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    // beside the rent the fixture paid in March: a loan payment and money put towards a goal
    await repo.upsert('account', SPACE, 'loan', { name: 'Car loan', type: 'loan', currency: 'EUR', balanceCents: -500_000, source: 'manual', paymentCents: 25_000, paymentEvery: 'month', paymentDay: 10 });
    // the type is derived at the join: a row linked to the loan account is a debt payment
    await repo.upsert('transaction', SPACE, 'l1', { accountId: 'main', date: '2026-03-10', amountCents: -25_000, currency: 'EUR', merchant: 'bank', linkedAccountId: 'loan', needsReview: 0 });
    await repo.upsert('goal', SPACE, 'trip', { name: 'Trip', targetCents: 100_000, allocatedCents: 0 });
    await repo.upsert('goalContribution', SPACE, 'c1', { goalId: 'trip', amountCents: 10_000, date: '2026-03-12' });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });

    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.unplannedOf(model.plan!).map((r) => [r.kind, r.cents])).toEqual([
      ['recurring', 100_000],
      ['debt', 25_000],
      ['category', 11_000],
      ['goal', 10_000],
    ]);
    const started = 205_000 + 100_000 + 25_000 + 11_000 + 10_000;
    expect(model.startedWithOf(model.plan!)).toBe(started);
    expect(model.toAllocateOf(model.plan!)).toBe(started);

    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'recurring', 'rent'), { planId: march, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 0 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.unplannedOf(model.plan!).map((r) => r.kind)).toEqual(['debt', 'category', 'goal']);
    expect(model.viewsOf(model.plan!)[0].realizedCents).toBe(100_000);
    expect(model.startedWithOf(model.plan!)).toBe(started);
    expect(model.toAllocateOf(model.plan!)).toBe(started);

    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'debts', 'loan'), { planId: march, segment: 'debts', order: 0, name: 'Car loan', sourceId: 'loan', fundedCents: 0 });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'goals', 'trip'), { planId: march, segment: 'goals', order: 0, name: 'Trip', sourceId: 'trip', fundedCents: 0 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.unplannedOf(model.plan!).map((r) => r.kind)).toEqual(['category']);
    expect(model.startedWithOf(model.plan!)).toBe(started);
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'recurring', 'rent'), { fundedCents: 100_000 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.startedWithOf(model.plan!)).toBe(started);
    expect(model.toAllocateOf(model.plan!)).toBe(started - 100_000);
  });

  it('“already spent” reads the same with or without subjects: an archived loan’s payment counts either way (user 2026-10-23, #557)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    // an archived loan whose payment left the checking account this period
    await repo.upsert('account', SPACE, 'loan1', { name: 'ING Loan 1', type: 'loan', currency: 'EUR', balanceCents: -300_000, source: 'manual', archived: 1, paymentCents: 44_194, paymentEvery: 'month', paymentDay: 10 });
    await repo.upsert('transaction', SPACE, 'p1', { accountId: 'main', date: '2026-03-10', amountCents: -44_194, currency: 'EUR', merchant: 'ING', linkedAccountId: 'loan1', needsReview: 0 });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    const subjectId = mirroredSubjectId(march, 'debts', 'loan1');
    await repo.upsert('planSubject', SPACE, subjectId, { planId: march, segment: 'debts', order: 0, name: 'ING Loan 1', sourceId: 'loan1', fundedCents: 44_194 });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.viewsOf(model.plan!)[0].realizedCents).toBe(44_194);
    const withSubject = model.startedWithOf(model.plan!);
    expect(withSubject).toBe(205_000 + 11_000 + 100_000 + 44_194);

    await repo.upsert('planSubject', SPACE, subjectId, { fundedCents: 0 });
    await repo.remove('planSubject', SPACE, subjectId);
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.unplannedOf(model.plan!).find((r) => r.kind === 'debt')).toMatchObject({ sourceId: 'loan1', name: 'ING Loan 1', cents: 44_194 });
    expect(model.startedWithOf(model.plan!)).toBe(withSubject);
  });

  it('two subjects on the same categories count the spending once: the one that came first holds it, the later one is blocked (#535)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('budget', SPACE, 'food', { name: 'Food', amountCents: 20_000, every: 'period', anchor: '2026-01-01', catIds: ['groceries'], active: 1 });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    await repo.upsert('planSubject', SPACE, 'cons', { planId: march, segment: 'expenses', order: 0, name: 'Consumption', catIds: ['grocery'], targetCents: 11_000, fundedCents: 0 });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'budgets', 'food'), { planId: march, segment: 'budgets', order: 0, name: 'Food', sourceId: 'food', fundedCents: 0 });
    const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    const views = new Map(model.viewsOf(model.plan!).map((v) => [v.subject.name, v]));
    expect(views.get('Consumption')).toMatchObject({ realizedCents: 11_000, overlaps: [] });
    expect(views.get('Food')?.realizedCents).toBe(0);
    expect(views.get('Food')?.overlaps).toEqual([{ holder: expect.objectContaining({ subjectId: 'cons', name: 'Consumption' }), catIds: ['groceries'] }]);
    expect(model.startedWithOf(model.plan!)).toBe(205_000 + 11_000 + 100_000);
    expect(availabilityByCat(model).get('groceries')?.subjectName).toBe('Consumption');
  });

  it('an event’s money leaves the expense subjects: under Unplanned until planned, then its subject counts it and spreads the estimate (#504)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await saveEvent(repo, SPACE, 'trip', { name: 'Trip', from: '2026-05-10', to: '2026-05-14', budgetCents: 60_000 });
    await repo.upsert('transaction', SPACE, 'deposit', { accountId: 'main', date: '2026-03-12', amountCents: -9_000, currency: 'EUR', merchant: 'Hotel', catId: 'groceries', eventId: 'trip', needsReview: 0 });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: march, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 0 });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.viewsOf(model.plan!)[0].realizedCents).toBe(11_000);
    expect(model.unplannedOf(model.plan!).find((r) => r.kind === 'event')).toMatchObject({ sourceId: 'trip', cents: 9_000 });
    const started = model.startedWithOf(model.plan!);

    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'events', 'trip'), { planId: march, segment: 'events', order: 0, name: 'Trip', sourceId: 'trip', fundedCents: 0 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    const trip = model.viewsOf(model.plan!).find((v) => v.subject.segment === 'events')!;
    // March, April, May: the €600 estimate a third at a time
    expect(trip).toMatchObject({ realizedCents: 9_000, targetCents: 20_000, dueThisPeriod: false });
    expect(model.unplannedOf(model.plan!).some((r) => r.kind === 'event')).toBe(false);
    expect(model.startedWithOf(model.plan!)).toBe(started);
  });

  it('an earlier payment on a planned event that has no exchange rate is told in the plan’s note', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await saveEvent(repo, SPACE, 'trip', { name: 'Trip', from: '2026-05-10', to: '2026-05-14', budgetCents: 60_000 });
    await repo.upsert('account', SPACE, 'usd', { name: 'Dollars', type: 'checking', currency: 'USD', balanceCents: 500_00, source: 'manual' });
    await repo.upsert('transaction', SPACE, 'flight', { accountId: 'usd', date: '2026-02-12', amountCents: -125_00, currency: 'USD', merchant: 'Airline', catId: 'groceries', eventId: 'trip', needsReview: 0 });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    // the event is no part of the plan yet: what it cost before is no figure of this plan, only the dollar account is left out
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.moneyOf(model.plan!).notCounted).toBe(1);

    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'events', 'trip'), { planId: march, segment: 'events', order: 0, name: 'Trip', sourceId: 'trip', fundedCents: 0 });
    const data = await loadPlanningData(store, SPACE);
    model = buildPlanning(data, LENS, TODAY);
    expect(model.moneyOf(model.plan!).notCounted).toBe(2);
    const rated = buildPlanning(data, { currency: 'EUR', book: datedBook({ '2026-02-01': { USD: 1.25 } }) }, TODAY);
    expect(rated.moneyOf(rated.plan!).notCounted).toBe(0);
  });

  it('a dated goal that is given exactly what the plan set aside for it reads funded, not past its target (#517)', async () => {
    const { store, repo } = await bareFixture();
    stores.push(store);
    // €1,200 by June: March, April, May, June — €300 a period
    await repo.upsert('goal', SPACE, 'car', { name: 'Car', targetCents: 120_000, allocatedCents: 0, targetDate: '2026-06-15' });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'goals', 'car'), { planId: march, segment: 'goals', order: 0, name: 'Car', sourceId: 'car', fundedCents: 30_000 });
    await repo.upsert('goalContribution', SPACE, 'c1', { goalId: 'car', amountCents: 30_000, date: '2026-03-10' });
    const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.viewsOf(model.plan!)[0]).toMatchObject({ targetCents: 30_000, fundedCents: 30_000, realizedCents: 30_000, status: 'funded' });
    await repo.upsert('plan', SPACE, april, { kind: 'actual', periodStart: '2026-04-01' });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(april, 'goals', 'car'), { planId: april, segment: 'goals', order: 0, name: 'Car', sourceId: 'car', fundedCents: 0 });
    const ahead = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY).ahead[0];
    expect(ahead.views[0].targetCents).toBe(30_000);
  });

  it('linking a paid-back expense to an event does not change “already spent”: the settled part is nobody’s spending (#493)', async () => {
    const { store, repo } = await bareFixture();
    stores.push(store);
    await saveEvent(repo, SPACE, 'trip', { name: 'Trip', from: '2026-03-10', to: '2026-03-12', budgetCents: 30_000 });
    // a €100 dinner of which a friend paid €60 back — the settle rewrite on both rows, as the app writes it
    const nameOf = (id: string) => id;
    const dinner = reimbSettleFields({ amountCents: -10_000, catId: 'groceries' }, 6_000, new Map(), nameOf);
    const payback = reimbSettleFields({ amountCents: 6_000, catId: 'reimburse' }, 6_000, new Map(), nameOf);
    const row = { accountId: 'main', currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', SPACE, 'dinner', { ...row, date: '2026-03-11', amountCents: -10_000, merchant: 'Resto', catId: 'groceries', cats: dinner.cats ?? undefined, reimbursements: [{ txId: 'payback', amountCents: 6_000 }] });
    await repo.upsert('transaction', SPACE, 'payback', { ...row, date: '2026-03-14', amountCents: 6_000, merchant: 'Friend', catId: 'reimburse', cats: payback.cats ?? undefined });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    const before = model.startedWithOf(model.plan!);

    await repo.upsert('transaction', SPACE, 'dinner', { eventId: 'trip' });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.unplannedOf(model.plan!).find((r) => r.kind === 'event')).toMatchObject({ sourceId: 'trip', cents: 4_000 });
    expect(model.unplannedOf(model.plan!).find((r) => r.kind === 'event')?.cents).toBe(eventTotals(model.data.txs, 'trip', OWN_CURRENCY).netCents);
    expect(model.startedWithOf(model.plan!)).toBe(before);
  });

  it('a one-off funds an Unplanned row for this period only: the head comes down, the row reads funded, and money for a row that spent nothing still shows (#494)', async () => {
    const { store, repo } = await bareFixture();
    stores.push(store);
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    const [coffee] = model.unplannedOf(model.plan!);
    await repo.upsert('plan', SPACE, march, { [`oneOff/${unplannedKey(coffee)}`]: 100_000, 'oneOff/recurring:rent': 5_000 } as never);
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    const rows = model.unplannedOf(model.plan!);
    expect(rows[0]).toMatchObject({ kind: 'category', cents: 100_000, fundedCents: 100_000 });
    expect(rows[1]).toMatchObject({ kind: 'recurring', sourceId: 'rent', name: 'Rent', cents: 0, fundedCents: 5_000 });
    expect(model.startedWithOf(model.plan!)).toBe(250_000);
    expect(model.toAllocateOf(model.plan!)).toBe(250_000 - 105_000);
    // a one-off is held under its row's segment: the rent's 5k waits, the coffee's 100k went out
    expect(model.heldBySegment.get('recurring')).toBe(5_000);
    expect(model.heldBySegment.get('expenses')).toBe(0);
  });

  it('a credit card in the pool brings its balance and its spending; paying it off moves money inside the pool (#532)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('account', SPACE, 'card', { name: 'Card', type: 'credit', currency: 'EUR', balanceCents: -20_000, source: 'manual', paymentCents: 5_000 });
    await repo.upsert('transaction', SPACE, 'swipe', { accountId: 'card', date: '2026-03-04', amountCents: -2_000, currency: 'EUR', merchant: 'Shop', catId: 'groceries', needsReview: 0 });
    await repo.upsert('transaction', SPACE, 'bill', { accountId: 'main', date: '2026-03-05', amountCents: -5_000, currency: 'EUR', merchant: 'Card', linkedAccountId: 'card', needsReview: 0 });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.unplannedOf(model.plan!).find((r) => r.kind === 'debt')).toMatchObject({ sourceId: 'card', cents: 5_000 });
    await repo.upsert('space', SPACE, SPACE, pickedFields(PLAN_POOL_SET, ['main', 'cash', 'card']));
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.poolCents).toBe(200_000 + 5_000 - 20_000);
    expect(model.unplannedOf(model.plan!).some((r) => r.kind === 'debt')).toBe(false);
    expect(model.unplannedOf(model.plan!).find((r) => r.kind === 'category')?.cents).toBe(13_000);
  });

  it('a new period carries the last plan over by itself — unless it was started over (#557)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('plan', SPACE, february, { kind: 'actual', periodStart: '2026-02-01' });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: february, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 0 });
    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.plan).toBeNull();
    expect(model.continuable).toBe(true);
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    await repo.remove('plan', SPACE, march);
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.plan).toBeNull();
    expect(model.continuable).toBe(false);
  });

  it('a period nobody planned in does not end the chain: the newest plan before it carries over (#557)', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('plan', SPACE, february, { kind: 'actual', periodStart: '2026-02-01' });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: february, segment: 'expenses', order: 0, name: 'Groceries', catIds: ['groceries'], targetCents: 15_000, fundedCents: 0 });
    const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, '2026-04-15');
    expect(model.plan).toBeNull();
    expect(model.pastPlans.map((p) => p.id)).toEqual([february]);
    expect(model.continuable).toBe(true);
  });

  it('#557 (user 2026-11-11): what a period leaves unspent stays with a long-cadence cost as funding; a bill due every period hands it back to the pool', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('recurring', SPACE, 'ins', { name: 'Insurance', kind: 'fixed', amountCents: 120_000, every: 'year', dueDay: 15, dueMonth: 9, active: 1 });
    const insuranceIn = (plan: string) => mirroredSubjectId(plan, 'recurring', 'ins');
    // February funded the rent twice over and paid it once, and set 10k aside for the insurance
    await repo.upsert('plan', SPACE, february, { kind: 'actual', periodStart: '2026-02-01' });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(february, 'recurring', 'rent'), { planId: february, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 200_000 });
    await repo.upsert('planSubject', SPACE, insuranceIn(february), { planId: february, segment: 'recurring', order: 1, name: 'Insurance', sourceId: 'ins', fundedCents: 10_000 });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    await repo.upsert('planSubject', SPACE, mirroredSubjectId(march, 'recurring', 'rent'), { planId: march, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 0 });
    await repo.upsert('planSubject', SPACE, insuranceIn(march), { planId: march, segment: 'recurring', order: 1, name: 'Insurance', sourceId: 'ins', fundedCents: 5_000 });

    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    const [rent, insurance] = model.viewsOf(model.plan!);
    expect(rent).toMatchObject({ carriedCents: 0, fundedCents: 0, targetCents: 100_000 });
    // the insurance keeps its 10k: it reads as funding, and the target is what it should hold by the end of
    // March — the 10k and a seventh of the 110k still to find before September
    expect(insurance).toMatchObject({ carriedCents: 10_000, fundedCents: 15_000, targetCents: 10_000 + 15_714, status: 'underfunded' });
    expect(model.startedWithOf(model.plan!)).toBe(205_000 + 111_000);
    expect(model.toAllocateOf(model.plan!)).toBe(205_000 + 111_000 - 15_000);
    expect(model.heldBySegment.get('recurring')).toBe(15_000);

    await repo.upsert('plan', SPACE, april, { kind: 'actual', periodStart: '2026-04-01' });
    await repo.upsert('planSubject', SPACE, insuranceIn(april), { planId: april, segment: 'recurring', order: 0, name: 'Insurance', sourceId: 'ins', fundedCents: 3_000 });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.ahead[0].views[0]).toMatchObject({ carriedCents: 15_000, fundedCents: 18_000 });
    expect(model.ahead[0].fundedCents).toBe(3_000);
    expect(model.toAllocateOf(model.plan!)).toBe(205_000 + 111_000 - 15_000 - 3_000);

    await repo.upsert('transaction', SPACE, 'ins1', { accountId: 'main', date: '2026-03-12', amountCents: -15_000, currency: 'EUR', merchant: 'x', catId: 'housingRent', needsReview: 0, recurringId: 'ins' });
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(model.ahead[0].views[0]).toMatchObject({ carriedCents: 0, fundedCents: 3_000 });
    expect(model.pastPlans.map((p) => p.id)).toEqual([february]);
    expect(model.editabilityOf(model.pastPlans[0])).toBe('moveOnly');
    expect(model.editabilityOf(model.plan!)).toBe('full');
  });

  it('#557 (user 2026-11-11): a period ahead asks nothing of a loan, a goal or an event the funding before it already settles — until that period starts', async () => {
    const { store, repo } = await bareFixture();
    stores.push(store);
    // a loan with €150 left at €100 a month, a goal €200 short, a trip in May estimated at €300
    await repo.upsert('account', SPACE, 'loan', { name: 'Loan', type: 'loan', currency: 'EUR', balanceCents: -15_000, source: 'manual', paymentCents: 10_000, paymentEvery: 'month', paymentDay: 20 });
    await repo.upsert('goal', SPACE, 'bike', { name: 'Bike', targetCents: 50_000, allocatedCents: 0, targetDate: '2026-06-30' });
    await repo.upsert('goalContribution', SPACE, 'gc', { goalId: 'bike', amountCents: 30_000, date: '2026-02-10' });
    await saveEvent(repo, SPACE, 'trip', { name: 'Trip', from: '2026-05-10', to: '2026-05-14', budgetCents: 30_000 });
    const subjectIn = (plan: string, segment: 'debts' | 'goals' | 'events', sourceId: string, fundedCents: number) =>
      repo.upsert('planSubject', SPACE, mirroredSubjectId(plan, segment, sourceId), { planId: plan, segment, order: 0, name: sourceId, sourceId, fundedCents });
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01' });
    await repo.upsert('plan', SPACE, april, { kind: 'actual', periodStart: '2026-04-01' });
    await subjectIn(march, 'debts', 'loan', 15_000);
    await subjectIn(march, 'goals', 'bike', 20_000);
    await subjectIn(march, 'events', 'trip', 30_000);
    await subjectIn(april, 'debts', 'loan', 0);
    await subjectIn(april, 'goals', 'bike', 0);
    await subjectIn(april, 'events', 'trip', 0);
    const byName = (views: readonly SubjectView[]) => Object.fromEntries(views.map((v) => [v.subject.name, v]));

    let model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    let ahead = byName(model.ahead[0].views);
    expect(ahead.loan).toMatchObject({ settledAhead: true, status: 'settled', targetCents: 0, fundedCents: 0 });
    expect(ahead.bike).toMatchObject({ settledAhead: true, status: 'settled', carriedCents: 20_000, fundedCents: 20_000, targetCents: 20_000 });
    expect(ahead.trip).toMatchObject({ settledAhead: true, status: 'settled', carriedCents: 30_000, fundedCents: 30_000, targetCents: 30_000 });
    expect(model.ahead[0].fundedCents).toBe(0);
    expect(model.ahead[0].fraction).toBe(0);
    const now = byName(model.viewsOf(model.plan!));
    expect([now.loan, now.bike, now.trip].map((v) => [v.settledAhead, v.status])).toEqual([[false, 'funded'], [false, 'funded'], [false, 'funded']]);

    await subjectIn(march, 'debts', 'loan', 10_000);
    model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    ahead = byName(model.ahead[0].views);
    expect(ahead.loan).toMatchObject({ settledAhead: false, status: 'underfunded', targetCents: 5_000 });

    const inApril = buildPlanning(await loadPlanningData(store, SPACE), LENS, '2026-04-10');
    const then = byName(inApril.viewsOf(inApril.plan!));
    expect(then.loan).toMatchObject({ settledAhead: false, status: 'underfunded', targetCents: 10_000, fundedCents: 0 });
    expect(then.bike).toMatchObject({ settledAhead: false, status: 'funded', carriedCents: 20_000, fundedCents: 20_000 });
    expect(then.trip).toMatchObject({ settledAhead: false, status: 'funded', carriedCents: 30_000 });
  });

  it('segments keep their saved order with the rest appended; the picker reads the subject behind a category', async () => {
    const { store, repo } = await fixture();
    stores.push(store);
    await repo.upsert('plan', SPACE, march, { kind: 'actual', periodStart: '2026-03-01', segmentOrder: ['goals', 'expenses', 'budgets'], 'segmentHidden/budgets': 1 });
    await repo.upsert('planSubject', SPACE, 'gro', { planId: march, segment: 'expenses', order: 1, name: 'Groceries', catIds: ['grocery'], excludeCatIds: ['groceryCoffee'], targetCents: 15_000, fundedCents: 20_000 });
    await repo.upsert('planSubject', SPACE, 'r', { planId: march, segment: 'recurring', order: 0, name: 'Rent', sourceId: 'rent', fundedCents: 0 });

    const arranged = segmentsOf({ segmentOrder: ['goals', 'expenses', 'budgets'], 'segmentHidden/budgets': 1, 'segmentHidden/events': 1, 'segmentHidden/goals': 0 } as Partial<PlanRow>);
    expect(arranged.map((s) => s.kind)).toEqual(['goals', 'expenses', 'budgets', 'recurring', 'debts', 'events']);
    // hidden where the order names it and where it does not
    expect(arranged.filter((s) => s.hidden === 1).map((s) => s.kind)).toEqual(['budgets', 'events']);
    const model = buildPlanning(await loadPlanningData(store, SPACE), LENS, TODAY);
    expect(sortSubjects(model.subjectsOf(model.plan!), model.segmentsOf(model.plan!)).map((s) => s.id)).toEqual(['gro', 'r']);
    const availability = availabilityByCat(model);
    expect(availability.get('groceries')).toMatchObject({ subjectName: 'Groceries', cents: 20_000 - 11_000 });
    expect(availability.has('groceryCoffee')).toBe(false);
  });
});
