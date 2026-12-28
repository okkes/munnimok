// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { mirroredSubjectId, planId } from '@/domain/planning';
import type { PlanEditability, PlanningOps } from '@/application/planning';
import { buildPlanning, loadPlanningData } from '@/application/planningModel';
import { SubjectScreen } from './SubjectScreen';
import { NO_RATES, datedBook } from '@/test/rateBooks';
import { saveEvent } from '@/application/eventStore';
import type { SpaceLens } from '@/domain/spaceLens';

const LENS = { currency: 'EUR', book: NO_RATES };

const SPACE = 's1';
vi.mock('@/app/data', () => ({ useData: () => ({ spaceId: SPACE }) }));
// no router around the screen: a sheet asks for one and gets none, as outside the app
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useRouter: () => undefined }));

const fmt = (cents: number) => `€${(cents / 100).toFixed(2)}`;
/** a figure in another currency names it */
const fmtIn = (cents: number, currency: string) => (currency === 'EUR' ? fmt(cents) : `${currency} ${(cents / 100).toFixed(2)}`);
const OCTOBER = planId(SPACE, 'actual', '2026-10-01');
const SEPTEMBER = planId(SPACE, 'actual', '2026-09-01');

const stores: DexieBackend[] = [];
afterEach(async () => {
  cleanup();
  for (const store of stores.splice(0)) await store.destroy();
});

interface Shown {
  sourceId?: string;
  segment?: 'recurring' | 'goals' | 'debts' | 'events';
  /** an event 'trip' in December with this estimate */
  estimate?: { budgetCents: number; budgetCurrency: string };
  lens?: SpaceLens;
  setAsideBefore?: number;
  pace?: 'catchUp';
  funded?: number;
  /** what October paid toward the subject's cost or loan */
  spent?: number;
  editability?: PlanEditability;
  /** a second subject that holds this much and spent none of it */
  heldByAnother?: number;
}

/** €1,000 a year, due 20 May: October is the fifth of its twelve periods, eight to go; the pool holds €5,000 */
async function show(opts: Shown = {}) {
  const store = new DexieBackend(new MunniDB(`munni_subject_${Math.random().toString(36).slice(2)}`));
  stores.push(store);
  const repo = new Repo(store, new HlcClock('subject'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('account', SPACE, 'main', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 500_000, source: 'manual' });
  await repo.upsert('recurring', SPACE, 'ins', { name: 'Insurance', kind: 'fixed', amountCents: 100_000, every: 'year', dueDay: 20, dueMonth: 5, active: 1 });
  await repo.upsert('recurring', SPACE, 'rent', { name: 'Rent', kind: 'fixed', amountCents: 90_000, every: 'month', dueDay: 1, active: 1 });
  await repo.upsert('goal', SPACE, 'bike', { name: 'Bike', targetCents: 120_000, allocatedCents: 0, targetDate: '2027-05-31' });
  // paid back whenever: the plan has no target for it
  await repo.upsert('account', SPACE, 'family', { name: 'Family loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -300_000, paymentCents: 0 });
  if (opts.estimate) await saveEvent(repo, SPACE, 'trip', { name: 'Trip', from: '2026-12-10', to: '2026-12-12', ...opts.estimate });
  const sourceId = opts.sourceId ?? 'ins';
  const segment = opts.segment ?? 'recurring';
  if (opts.spent) {
    const paid = segment === 'debts' ? { linkedAccountId: sourceId, catId: 'loanRepayment' } : { recurringId: sourceId, catId: 'housingRent' };
    await repo.upsert('transaction', SPACE, 'paid', { accountId: 'main', date: '2026-10-05', amountCents: -opts.spent, currency: 'EUR', merchant: 'Payee', needsReview: 0, ...paid });
  }
  const subject = (plan: string, fundedCents: number, pace?: 'catchUp') =>
    repo.upsert('planSubject', SPACE, mirroredSubjectId(plan, segment, sourceId), { planId: plan, segment, order: 0, name: 'Insurance', sourceId, fundedCents, ...(pace ? { pace } : {}) });
  if (opts.setAsideBefore) {
    await repo.upsert('plan', SPACE, SEPTEMBER, { kind: 'actual', periodStart: '2026-09-01' });
    await subject(SEPTEMBER, opts.setAsideBefore);
  }
  await repo.upsert('plan', SPACE, OCTOBER, { kind: 'actual', periodStart: '2026-10-01' });
  await subject(OCTOBER, opts.funded ?? 0, opts.pace);
  if (opts.heldByAnother) await repo.upsert('planSubject', SPACE, 'another', { planId: OCTOBER, segment: 'expenses', order: 9, name: 'Another', catIds: [], fundedCents: opts.heldByAnother });
  const ops = {
    saveFunding: vi.fn<PlanningOps['saveFunding']>(async () => undefined),
    snooze: vi.fn(async () => undefined),
    cover: vi.fn(async () => undefined),
    setOwnTarget: vi.fn(async () => undefined),
  };
  const onClose = vi.fn();
  const subjectId = mirroredSubjectId(OCTOBER, segment, sourceId);
  const page = async () => {
    const model = buildPlanning(await loadPlanningData(store, SPACE), opts.lens ?? LENS, '2026-10-15');
    const view = model.viewsOf(model.plan!).find((v) => v.subject.id === subjectId)!;
    return (
      <LangProvider>
        <SubjectScreen view={view} model={model} plan={model.plan!} editability={opts.editability ?? 'full'} ops={ops as unknown as PlanningOps} fmt={fmtIn} currency="EUR" onClose={onClose} onEdit={() => undefined} />
      </LangProvider>
    );
  };
  const { rerender } = render(await page());
  /** writes to the store and shows the page as it then stands */
  const again = async (write: (repo: Repo) => Promise<unknown>) => {
    await write(repo);
    rerender(await page());
  };
  return { ops, onClose, subjectId, again };
}

const text = (id: string) => screen.getByTestId(id).textContent;
const input = () => screen.getByTestId('plan-fund-input') as HTMLInputElement;
const disabled = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;

describe('a plan subject on its own page (#692)', () => {
  it('shows what it holds, its target and what the pool keeps — and nothing about where the money came from', async () => {
    await show({ setAsideBefore: 30_000 });
    expect(text('plan-page-name')).toBe('Insurance');
    // what September set aside is simply what it holds
    expect(input().value).toBe('300.00');
    expect(text('plan-page-target')).toBe('Target €387.50');
    expect(text('plan-page-pool')).toBe('€4700.00');
    expect(text('plan-page-spent')).toBe('Spent€0.00');
    expect(text('plan-page-second')).toBe('Not funded€87.50');
    expect(screen.getByTestId('screen-plan-subject').textContent).not.toMatch(/earlier periods|from before/);
    expect(disabled('plan-fund-save')).toBe(true);
  });

  it('the amount is a draft: the pool, the bar and the figures follow it, and only Save changes writes it', async () => {
    const { ops, onClose, subjectId } = await show({ setAsideBefore: 30_000 });
    fireEvent.click(screen.getByTestId('plan-fund-fill'));
    expect(input().value).toBe('387.50');
    expect(text('plan-page-pool')).toBe('€4612.50');
    expect(text('plan-page-second')).toBe('Not funded€0.00');
    expect(disabled('plan-fund-fill')).toBe(true);

    fireEvent.change(input(), { target: { value: '500' } });
    expect(text('plan-page-pool')).toBe('€4500.00');
    expect(text('plan-page-second')).toBe('Above target€112.50');
    expect(screen.getByTestId('plan-sheet-bar-above')).toBeTruthy();
    expect(disabled('plan-fund-fill')).toBe(false);

    fireEvent.click(screen.getByTestId('plan-fund-empty'));
    expect(input().value).toBe('0.00');
    expect(text('plan-page-pool')).toBe('€5000.00');
    expect(text('plan-page-second')).toBe('Not funded€387.50');
    expect(disabled('plan-fund-empty')).toBe(true);
    expect(ops.saveFunding).not.toHaveBeenCalled();

    fireEvent.change(input(), { target: { value: '350,25' } });
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(ops.saveFunding).toHaveBeenCalledExactlyOnceWith(subjectId, { cents: 35_025 });
  });

  it('a save the device cannot store stays on the page with the amount typed and says so; the next press stores it', async () => {
    const { ops, onClose } = await show();
    ops.saveFunding.mockRejectedValueOnce(new Error('the device is full'));
    fireEvent.change(input(), { target: { value: '350' } });
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    expect((await screen.findByTestId('plan-fund-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(input().value).toBe('350');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('plan-fund-failed')).toBeNull();
  });

  it('spent past its target, the middle action fills to what was spent; spent below it, to the target', async () => {
    await show({ sourceId: 'rent', spent: 95_000 });
    expect(text('plan-page-target')).toBe('Target €900.00');
    expect(text('plan-page-second')).toBe('Overspent€950.00');
    expect(text('plan-fund-fill')).toBe('Fill to spent');
    // the tile wears what it fills to: money that left, not a target
    expect(screen.getByTestId('plan-fund-fill').querySelector('.mdi-cash-minus')).toBeTruthy();
    fireEvent.click(screen.getByTestId('plan-fund-fill'));
    expect(input().value).toBe('950.00');
    expect(text('plan-page-second')).toBe('Not funded€0.00');
    expect(disabled('plan-fund-fill')).toBe(true);
    fireEvent.change(input(), { target: { value: '900' } });
    expect(disabled('plan-fund-fill')).toBe(false);
    cleanup();

    // already holding what it spent: nothing to fill
    await show({ sourceId: 'rent', spent: 95_000, funded: 95_000 });
    expect(text('plan-fund-fill')).toBe('Fill to spent');
    expect(disabled('plan-fund-fill')).toBe(true);
    cleanup();

    await show({ sourceId: 'rent', spent: 40_000 });
    expect(text('plan-fund-fill')).toBe('Fill to target');
    expect(screen.getByTestId('plan-fund-fill').querySelector('.mdi-bullseye')).toBeTruthy();
    fireEvent.click(screen.getByTestId('plan-fund-fill'));
    expect(input().value).toBe('900.00');
  });

  it('a subject without a target fills to what it spent, and has nothing to fill to before it spends', async () => {
    await show({ sourceId: 'family', segment: 'debts', spent: 20_000 });
    expect(screen.queryByTestId('plan-page-target')).toBeNull();
    expect(text('plan-fund-fill')).toBe('Fill to spent');
    fireEvent.click(screen.getByTestId('plan-fund-fill'));
    expect(input().value).toBe('200.00');
    cleanup();
    await show({ sourceId: 'family', segment: 'debts' });
    expect(text('plan-fund-fill')).toBe('Fill to target');
    expect(disabled('plan-fund-fill')).toBe(true);
  });

  it('money that leaves in a later period has a funding plan: closed it says the way, opened it offers both', async () => {
    const { ops, onClose, subjectId } = await show({ setAsideBefore: 30_000 });
    expect(text('plan-pace-due')).toBe('Due 20 May 2027 · €1000.00');
    expect(text('plan-pace-chosen')).toBe('Spread out');
    expect(text('plan-pace-line')).toBe('€87.50 per period · 8 periods left');
    expect(screen.queryByTestId('plan-pace-catchUp')).toBeNull();

    fireEvent.click(screen.getByTestId('plan-pace-toggle'));
    expect(text('plan-pace-facts')).toBe('8 periods remaining, including this one.');
    expect(screen.getByTestId('plan-pace-spread').getAttribute('aria-checked')).toBe('true');
    expect(text('plan-pace-spread-now')).toBe('€87.50');
    expect(text('plan-pace-spread-sub')).toBe('€87.50 this period and every period until due.');
    expect(text('plan-pace-catchUp-now')).toBe('€116.67');
    expect(text('plan-pace-catchUp-sub')).toBe('€116.67 this period, then €83.33 per period, as if you had funded it from the start.');

    // a draft like the amount: the target follows at once, the plan after Save changes
    fireEvent.click(screen.getByTestId('plan-pace-catchUp'));
    expect(screen.getByTestId('plan-pace-catchUp').getAttribute('aria-checked')).toBe('true');
    expect(text('plan-pace-chosen')).toBe('Catch up');
    expect(text('plan-pace-line')).toBe('€116.67 now · €83.33 per period after');
    expect(text('plan-page-target')).toBe('Target €416.67');
    expect(text('plan-page-second')).toBe('Not funded€116.67');
    expect(ops.saveFunding).not.toHaveBeenCalled();
    expect(disabled('plan-fund-save')).toBe(false);

    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(ops.saveFunding).toHaveBeenCalledExactlyOnceWith(subjectId, { pace: 'catchUp' });
  });

  it('the way the subject already goes is shown', async () => {
    await show({ setAsideBefore: 30_000, pace: 'catchUp' });
    expect(text('plan-pace-chosen')).toBe('Catch up');
    expect(text('plan-pace-line')).toBe('€116.67 now · €83.33 per period after');
    expect(disabled('plan-fund-save')).toBe(true);
  });

  it('on pace both ways ask for the same: nothing to choose, it reads Spread out, and only a save stores that', async () => {
    const { ops, onClose, subjectId } = await show({ setAsideBefore: 33_334, pace: 'catchUp' });
    expect(text('plan-pace-chosen')).toBe('Spread out');
    expect(text('plan-pace-line')).toBe('€83.33 per period · 8 periods left · on pace');
    expect(disabled('plan-pace-toggle')).toBe(true);
    fireEvent.click(screen.getByTestId('plan-pace-toggle'));
    expect(screen.queryByTestId('plan-pace-catchUp')).toBeNull();
    // looking at the page changes nothing
    expect(disabled('plan-fund-save')).toBe(true);
    expect(ops.saveFunding).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('plan-fund-fill'));
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(ops.saveFunding).toHaveBeenCalledExactlyOnceWith(subjectId, { pace: 'spread', cents: expect.any(Number) });
  });

  it('a goal with a date has a funding plan too; a cost due every period has none', async () => {
    await show({ sourceId: 'bike', segment: 'goals' });
    expect(text('plan-pace-due')).toBe('Due 31 May 2027 · €1200.00');
    // new this period, so on pace by birth: the two ways are one
    expect(text('plan-pace-line')).toBe('€150.00 per period · 8 periods left · on pace');
    expect(disabled('plan-pace-toggle')).toBe(true);
    cleanup();
    await show({ sourceId: 'rent' });
    expect(screen.queryByTestId('plan-pace')).toBeNull();
    expect(text('plan-page-target')).toBe('Target €900.00');
  });

  it('Cover from… waits until the pool has nothing left; a plan that can only be looked at offers no change', async () => {
    await show();
    expect(disabled('plan-fund-cover')).toBe(true);
    cleanup();
    await show({ editability: 'readOnly' });
    expect(input().readOnly).toBe(true);
    expect(screen.queryByTestId('plan-fund-save')).toBeNull();
    expect(screen.queryByTestId('plan-fund-fill')).toBeNull();
    expect(screen.queryByTestId('plan-fund-remove')).toBeNull();
    expect(screen.getByTestId('plan-sheet-readonly')).toBeTruthy();
    fireEvent.click(screen.getByTestId('plan-pace-toggle'));
    expect(disabled('plan-pace-catchUp')).toBe(true);
  });
});

describe('an event subject whose estimate is kept in another currency', () => {
  it('with a rate the estimate is read in euro and marked as worked out', async () => {
    await show({ segment: 'events', sourceId: 'trip', estimate: { budgetCents: 500_00, budgetCurrency: 'USD' }, lens: { currency: 'EUR', book: datedBook({ '2026-10-01': { USD: 1.25 } }) } });
    expect(text('plan-event-total-note')).toContain('≈ €400.00');
    expect(text('plan-page-target')).toMatch(/≈ €[1-9]/);
    // what is still not funded is the converted target less nothing: it holds the estimate too
    expect(text('plan-page-second')).toMatch(/^Not funded≈ €[1-9]/);
  });

  it('without a rate the estimate is named in dollars, asks for nothing and is not counted', async () => {
    await show({ segment: 'events', sourceId: 'trip', estimate: { budgetCents: 500_00, budgetCurrency: 'USD' } });
    expect(text('plan-event-total-note')).toContain('USD 500.00');
    expect(text('plan-event-total-note')).toMatch(/no exchange rate/);
    expect(screen.queryByTestId('plan-page-target')).toBeNull();
    expect(text('plan-page-norate')).toContain('USD 500.00');
  });

  it('an estimate in euro reads as before', async () => {
    await show({ segment: 'events', sourceId: 'trip', estimate: { budgetCents: 500_00, budgetCurrency: 'EUR' } });
    expect(text('plan-event-total-note')).toContain('€500.00');
    expect(text('plan-event-total-note')).not.toContain('≈');
    expect(screen.queryByTestId('plan-page-norate')).toBeNull();
    expect(text('plan-page-second')).toMatch(/^Not funded€[1-9]/);
  });
});

describe('a change made elsewhere while a subject’s page is open', () => {
  it('leaves the amount and the choice being made, and reaches them where nothing was changed yet', async () => {
    const { again, subjectId } = await show({ funded: 30_000 });
    await again((repo) => repo.upsert('planSubject', SPACE, subjectId, { fundedCents: 32_000 }));
    expect(input().value).toBe('320.00');

    fireEvent.change(input(), { target: { value: '350' } });
    await again((repo) => repo.upsert('planSubject', SPACE, subjectId, { fundedCents: 34_000 }));
    expect(input().value).toBe('350');
    expect(disabled('plan-fund-save')).toBe(false);
  });

  it('takes the new total after the person covered the subject from another', async () => {
    const { again, subjectId, ops } = await show({ sourceId: 'rent', spent: 90_000, funded: 10_000, heldByAnother: 580_000 });
    fireEvent.change(input(), { target: { value: '200' } });
    fireEvent.click(screen.getByTestId('plan-fund-cover'));
    fireEvent.click((await screen.findAllByTestId(/^plan-cover-(?!list)/))[0]);
    await waitFor(() => expect(ops.cover).toHaveBeenCalled());
    await again((repo) => repo.upsert('planSubject', SPACE, subjectId, { fundedCents: 90_000 }));
    expect(input().value).toBe('900.00');
  });

  it('leaves an event’s total being typed; once saved, the field follows what is stored', async () => {
    const { again, subjectId, ops } = await show({ segment: 'events', sourceId: 'trip', estimate: { budgetCents: 50_000, budgetCurrency: 'EUR' } });
    const total = screen.getByTestId('plan-event-total-input') as HTMLInputElement;
    fireEvent.change(total, { target: { value: '600' } });
    await again((repo) => repo.upsert('planSubject', SPACE, subjectId, { targetCents: 55_000 }));
    expect(total.value).toBe('600');
    fireEvent.click(screen.getByTestId('plan-event-total-save'));
    await waitFor(() => expect(ops.setOwnTarget).toHaveBeenCalledWith(subjectId, 60_000));
    await again((repo) => repo.upsert('planSubject', SPACE, subjectId, { targetCents: 60_000 }));
    expect(total.value).toBe('600.00');
  });
});
