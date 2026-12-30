// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB, identityDbName } from '@/db/schema';
import { DEMO_SPACE_ID } from '@/db/seed';
import { cashOutOf } from '@/domain/goals';
import { HlcClock } from '@/sync/hlc';
import { OFFLINE_TEST_SPACE, USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';
import { setShownBalance } from '@/test/balances';

async function createGoal(name: string, target: string) {
  fireEvent.click(await screen.findByTestId('goals-add'));
  await screen.findByTestId('goalform-name');
  fireEvent.change(screen.getByTestId('goalform-name'), { target: { value: name } });
  fireEvent.change(screen.getByTestId('goalform-target'), { target: { value: target } });
  fireEvent.click(screen.getByTestId('goalform-save'));
  await waitFor(() => {
    expect(document.querySelector('[data-testid^="goal-card-"]')).toBeTruthy();
  });
  return document.querySelector('[data-testid^="goal-card-"]')!;
}

// the sheet's close animation never finishes in happy-dom, so completion
// is observed on the numbers, not on the sheet unmounting
async function fund(kind: 'goaldetail-fund' | 'goaldetail-withdraw', amount: string, expected: RegExp) {
  fireEvent.click(screen.getByTestId(kind));
  const input = await screen.findByTestId('goalfund-amount');
  fireEvent.change(input, { target: { value: amount } });
  fireEvent.click(screen.getByTestId('goalfund-save'));
  // the input resets in the same batch as the sheet close — once it's
  // empty, the stale close can no longer race the next open
  await waitFor(() => expect((screen.getByTestId('goalfund-amount') as HTMLInputElement).value).toBe(''));
  await waitFor(() => expect(screen.getByTestId('goaldetail-allocated').textContent).toMatch(expected), { timeout: 5000 });
}

describe('Goals (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('a savings account in dollars counts converted and marks the pool ≈; one with no rate is left out and the header says so', async () => {
    const first = renderApp('/goals');
    await screen.findByTestId('screen-goals');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const { localToday } = await import('@/application/recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-fx'), { trackOutbox: false });
    await repo.upsert('account', DEMO_SPACE_ID, 'usd_save', { name: 'Dollar savings', type: 'savings', source: 'camt053', currency: 'USD', balanceCents: 12_500 });
    await repo.upsert('account', DEMO_SPACE_ID, 'chf_save', { name: 'Franc savings', type: 'savings', source: 'camt053', currency: 'CHF', balanceCents: 40_000 });
    await db.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [localToday()]: { USD: '1.25' } }, asked: {} } });
    db.close();
    first.unmount();

    renderApp('/goals');
    await waitFor(() => expect(screen.getByTestId('goals-overview-saved').textContent).toContain('≈ €8,250.00'), { timeout: 8000 });
    expect(screen.getByTestId('goals-overview-allocated').textContent).not.toContain('≈');
    expect(screen.getByTestId('goals-not-counted').textContent).toBe('1 amount without an exchange rate is not counted');
  }, 20_000);

  it('creates a goal; the header shows the savings honesty numbers', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    await screen.findByTestId('goals-empty');

    fireEvent.click(await screen.findByTestId('goals-add'));
    await screen.findByTestId('goalform-pic-house');
    expect(screen.queryByTestId('goalform-pic-beach')).toBeNull();

    const card = await createGoal('New car', '1000');
    expect(card.textContent).toContain('New car');
    // demo savings account holds €8,150 — saved and unallocated show it
    const overview = screen.getByTestId('goals-overview');
    await waitFor(() => expect(overview.textContent).toMatch(/8.150/));
    expect(screen.queryByTestId('goals-negative-note')).toBeNull();
  }, 15_000);

  it('a goal the device cannot store stays in its form with what was typed, which says so; the next press stores it', async () => {
    renderApp('/goals');
    await screen.findByTestId('goals-empty');
    fireEvent.click(await screen.findByTestId('goals-add'));
    fireEvent.change(await screen.findByTestId('goalform-name'), { target: { value: 'New car' } });
    fireEvent.change(screen.getByTestId('goalform-target'), { target: { value: '1000' } });
    const mend = refuseWrites('goal');
    fireEvent.click(screen.getByTestId('goalform-save'));
    expect((await screen.findByTestId('goalform-save-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('goalform-name') as HTMLInputElement).value).toBe('New car');
    expect((screen.getByTestId('goalform-target') as HTMLInputElement).value).toBe('1000');
    await mend();
    fireEvent.click(screen.getByTestId('goalform-save'));
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="goal-card-"]')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('goalform-save-failed')).toBeNull());
  }, 15_000);

  it('each thing wrong with a target is said once, and an amount is asked for only where none stands', async () => {
    renderApp('/goals');
    await screen.findByTestId('goals-empty');
    fireEvent.click(await screen.findByTestId('goals-add'));
    fireEvent.change(await screen.findByTestId('goalform-name'), { target: { value: 'New car' } });
    const target = screen.getByTestId('goalform-target');
    fireEvent.click(screen.getByTestId('goalform-save'));
    const said = () => ['goalform-save-blocker', 'decimals-goalform-target', 'unreadable-goalform-target'].flatMap((id) => screen.queryAllByTestId(id).map((note) => note.textContent));
    expect(said()).toEqual(['Enter an amount first']);
    for (const [text, note] of [['0', 'Enter an amount above zero'], ['0.125', 'EUR has at most 2 decimals.'], ['1.2.3', "This can't be read as an amount."], [',', "This can't be read as an amount."]]) {
      fireEvent.change(target, { target: { value: '' } });
      fireEvent.change(target, { target: { value: text } });
      expect(said(), text).toEqual([note]);
    }
    fireEvent.change(target, { target: { value: '1000' } });
    expect(said()).toEqual([]);
  }, 15_000);

  it('money set aside that the device cannot store counts for nothing, and once after the next press', async () => {
    renderApp('/goals');
    fireEvent.click(await createGoal('New car', '1000'));
    fireEvent.click(await screen.findByTestId('goaldetail-fund'));
    fireEvent.change(await screen.findByTestId('goalfund-amount'), { target: { value: '200' } });
    // the goal's own row is the second write of the save: what was written before it goes with it
    const mend = refuseWrites('goal');
    fireEvent.click(screen.getByTestId('goalfund-save'));
    expect(await screen.findByTestId('goalfund-save-failed')).toBeTruthy();
    expect((screen.getByTestId('goalfund-amount') as HTMLInputElement).value).toBe('200');
    await mend();
    fireEvent.click(screen.getByTestId('goalfund-save'));
    await waitFor(() => expect((screen.getByTestId('goalfund-amount') as HTMLInputElement).value).toBe(''));
    const db = new MunniDB('munni_demo');
    expect((await db.goalContributions.toArray()).map((row) => row.amountCents)).toEqual([20_000]);
    db.close();
  }, 15_000);

  it('#449 + user 2026-10-04: the card says what is left and the pace per period; the page says how many times', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    fireEvent.click(await screen.findByTestId('goals-add'));
    await screen.findByTestId('goalform-name');
    fireEvent.change(screen.getByTestId('goalform-name'), { target: { value: 'England' } });
    fireEvent.change(screen.getByTestId('goalform-target'), { target: { value: '1000' } });
    // the demo space counts monthly from the 1st: a date next month is two
    // periods away - this one and the next - so the thousand splits in two
    const next = new Date();
    next.setMonth(next.getMonth() + 1, 15);
    fireEvent.change(screen.getByTestId('goalform-date'), { target: { value: next.toISOString().slice(0, 10) } });
    fireEvent.click(screen.getByTestId('goalform-save'));
    const card = await waitFor(() => {
      const found = document.querySelector('[data-testid^="goal-card-"]');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect(card.textContent).toMatch(/€1,000[.,]00 to go/);
    expect(card.textContent).toMatch(/€500[.,]00 \u002f month/);

    fireEvent.click(card);
    expect((await screen.findByTestId('goaldetail-togo')).textContent).toMatch(/€1,000[.,]00 to go/);
    expect(screen.getByTestId('goaldetail-pace').textContent).toMatch(/€500[.,]00 per month, 2 more times/);
  }, 15_000);

  it('Fund tapped twice sets the amount aside once', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    fireEvent.click(await createGoal('Bike', '500'));
    await screen.findByTestId('goaldetail-hero');

    fireEvent.click(screen.getByTestId('goaldetail-fund'));
    fireEvent.change(await screen.findByTestId('goalfund-amount'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('goalfund-save'));
    fireEvent.click(screen.getByTestId('goalfund-save'));
    await waitFor(() => expect(screen.getByTestId('goaldetail-allocated').textContent).toMatch(/€[1-9]/), { timeout: 5000 });

    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.goalContributions.toArray()).map((c) => c.amountCents)).toEqual([10_000]));
    expect(screen.getByTestId('goaldetail-allocated').textContent).toMatch(/€100[.,]00/);
    db.close();
  }, 15_000);

  it('funding and withdrawing move the allocation and write history', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    const card = await createGoal('Bike', '500');

    fireEvent.click(card);
    await screen.findByTestId('goaldetail-hero');
    await fund('goaldetail-fund', '100', /€100[.,]00/);
    await fund('goaldetail-withdraw', '40', /€60[.,]00/);

    // the amount and the history are two reads: a history line can land a moment after the amount it belongs to
    await waitFor(
      () => {
        const history = screen.getByTestId('goaldetail-history');
        expect(history.textContent).toContain('+€100.00');
        expect(history.textContent).toMatch(/-€40[.,]00/);
      },
      { timeout: 5000 },
    );
  }, 15_000);

  it('allocating more than the savings balance flags the rebalance note', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    const card = await createGoal('House', '20000');

    fireEvent.click(card);
    await screen.findByTestId('goaldetail-hero');
    // €8,000 into €8,150 of savings is fine; the savings then drop to
    // €5,000 → unallocated −€3,000 (user must fix it)
    await fund('goaldetail-fund', '8000', /€8[.,]000[.,]00/);
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await setShownBalance(db, 'demo_save', 500_000);
    db.close();

    cleanup();
    renderApp('/goals');
    const note = await screen.findByTestId('goals-negative-note', {}, { timeout: 5000 });
    expect(note.textContent).toMatch(/3[.,]000/);
  }, 15_000);

  it('#455: savings that shrank under a reached goal point at cashing it out', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    const card = await createGoal('Car', '8000');
    fireEvent.click(card);
    await screen.findByTestId('goaldetail-hero');
    await fund('goaldetail-fund', '8000', /€8[.,]000[.,]00/);
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await setShownBalance(db, 'demo_save', 200_000);
    db.close();

    cleanup();
    renderApp('/goals');
    await screen.findByTestId('goals-negative-note', {}, { timeout: 5000 });
    expect(screen.getByTestId('goals-cashout-hint').textContent).toMatch(/Cash it out/);
  }, 15_000);

  it('#368: funding beyond the savings pool is refused with what is left; the pool is the ticked savings accounts', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    const card = await createGoal('House', '20000');
    fireEvent.click(card);
    await screen.findByTestId('goaldetail-hero');
    fireEvent.click(screen.getByTestId('goaldetail-fund'));
    fireEvent.change(await screen.findByTestId('goalfund-amount'), { target: { value: '9000' } });
    await waitFor(() => expect(screen.getByTestId('goalfund-pool').textContent).toMatch(/8[.,]150/));
    fireEvent.click(screen.getByTestId('goalfund-save'));
    await screen.findByTestId('goalfund-pool-blocker');
    expect(screen.getByTestId('goaldetail-allocated').textContent).toMatch(/€0[.,]00/);

    cleanup();
    renderApp('/goals');
    await waitFor(() => expect(screen.getByTestId('goals-overview-saved').textContent).toMatch(/8[.,]150/));
    fireEvent.click(screen.getByTestId('goals-pool-toggle'));
    fireEvent.click(await screen.findByTestId('goalpool-acct-demo_save'));
    await waitFor(() => expect(screen.getByTestId('goals-overview-saved').textContent).toMatch(/€0[.,]00/), { timeout: 5000 });
  }, 20_000);

  it('#865: the savings accounts an older build kept as one list are the ticked ones from the first screen on', async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      for (const id of ['nest', 'pot']) {
        await repo.upsert('account', OFFLINE_TEST_SPACE, id, { name: id, type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 10_000 });
      }
      await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, { goalPoolAccountIds: ['nest'] } as never);
    });
    renderApp('/goals', { identity });
    fireEvent.click(await screen.findByTestId('goals-pool-toggle', {}, { timeout: 5000 }));
    const on = (id: string) => (screen.getByTestId(`goalpool-acct-${id}`) as HTMLInputElement).checked;
    await waitFor(() => expect([on('nest'), on('pot')]).toEqual([true, false]));
    // and the next one ticked joins it
    fireEvent.click(screen.getByTestId('goalpool-acct-pot'));
    await waitFor(() => expect([on('nest'), on('pot')]).toEqual([true, true]));
  }, 15_000);

  it('#368: a goal due within three months is pointed at allocation', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    fireEvent.click(await screen.findByTestId('goals-add'));
    await screen.findByTestId('goalform-name');
    const soon = new Date();
    soon.setMonth(soon.getMonth() + 2);
    fireEvent.change(screen.getByTestId('goalform-date'), { target: { value: soon.toISOString().slice(0, 10) } });
    await screen.findByTestId('goalform-shortterm');
    fireEvent.click(screen.getByTestId('goalform-shortterm-go'));
    expect(await screen.findByTestId('screen-planning')).toBeTruthy();
  }, 15_000);

  it('#455: a reached goal cashes out — the picked withdrawal leaves the saving, the rest goes back to the pool, undo restores it', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    const card = await createGoal('Car', '1000');
    fireEvent.click(card);
    await screen.findByTestId('goaldetail-hero');
    expect(screen.getByTestId('goaldetail-cashout')).toBeTruthy();
    expect(screen.queryByTestId('goaldetail-reached')).toBeNull();
    await fund('goaldetail-fund', '1000', /€1[.,]000[.,]00/);
    expect(screen.getByTestId('goaldetail-reached')).toBeTruthy();

    // €900 left the savings account to pay for the car
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { localToday } = await import('@/application/recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('transaction', 'demo_space', 'car-withdrawal', {
      accountId: 'demo_save',
      date: localToday(),
      amountCents: -90_000,
      currency: 'EUR',
      merchant: 'Naar betaalrekening',
      catId: 'savingWithdraw',
      needsReview: 0,
    });
    await repo.upsert('transaction', 'demo_space', 'car-purchase', {
      accountId: 'demo_main',
      date: localToday(),
      amountCents: -90_000,
      currency: 'EUR',
      merchant: 'Autobedrijf Jansen',
      catId: 'groceries',
      needsReview: 0,
    });

    fireEvent.click(await screen.findByTestId('goaldetail-cashout'));
    await screen.findByTestId('screen-goal-cashout');
    const confirm = screen.getByTestId('goalcashout-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(await screen.findByTestId('goalcashout-pick-car-withdrawal', {}, { timeout: 5000 }));
    expect(screen.getByTestId('goalcashout-fig-selected').textContent).toMatch(/€900[.,]00/);
    expect(screen.getByTestId('goalcashout-fig-back').textContent).toMatch(/€100[.,]00/);
    expect(screen.queryByTestId('goalcashout-over')).toBeNull();
    expect(screen.queryByTestId('goalcashout-buy-car-withdrawal')).toBeNull();
    expect(screen.queryByTestId('goalcashout-bought-total')).toBeNull();
    fireEvent.click(await screen.findByTestId('goalcashout-buy-car-purchase'));
    expect(screen.getByTestId('goalcashout-bought-total').textContent).toMatch(/€900[.,]00/);
    fireEvent.click(confirm);

    const done = await screen.findByTestId('goaldetail-cashedout', {}, { timeout: 5000 });
    expect(screen.getByTestId('goaldetail-cashedout-sum').textContent).toMatch(/€900[.,]00/);
    expect(screen.getByTestId('goaldetail-cashedout-rest').textContent).toMatch(/€100[.,]00/);
    expect(done.textContent).toContain('Naar betaalrekening');
    expect(screen.getByTestId('goaldetail-bought-txs').textContent).toContain('Autobedrijf Jansen');
    expect(screen.queryByTestId('goaldetail-fund')).toBeNull();
    // the history line is written after the goal, which the screen above already shows
    await waitFor(async () => expect((await db.activities.toArray()).map((row) => row.kind)).toContain('goalCashOut'));

    cleanup();
    renderApp('/overview/saving');
    const cashouts = await screen.findByTestId('overview-cashouts', {}, { timeout: 5000 });
    expect(cashouts.textContent).toContain('Car');
    expect(cashouts.textContent).toMatch(/€900[.,]00/);
    expect(screen.queryByTestId('overview-sub-savingWithdraw')).toBeNull();
    cleanup();
    renderApp('/home');
    expect(await screen.findByTestId('home-overview-cashout', {}, { timeout: 5000 })).toBeTruthy();
    cleanup();
    renderApp('/periods');
    expect((await screen.findByTestId('periods-cashout-saving', {}, { timeout: 5000 })).textContent).toMatch(/€900[.,]00/);

    cleanup();
    renderApp('/goals');
    fireEvent.click(await screen.findByTestId(card.getAttribute('data-testid')!, {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('goaldetail-undo-cashout'));
    await screen.findByTestId('goaldetail-cashout', {}, { timeout: 5000 });
    db.close();
  }, 30_000);

  it('user 2026-11-12: a goal cashes out before it is reached; more than it held says what that does to the unallocated savings; what it bought is named afterwards', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    const card = await createGoal('Bike', '1000');
    fireEvent.click(card);
    await screen.findByTestId('goaldetail-hero');
    await fund('goaldetail-fund', '500', /€500[.,]00/);

    const { localToday } = await import('@/application/recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    const row = { date: localToday(), amountCents: -90_000, currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'bike-withdrawal', { ...row, accountId: 'demo_save', merchant: 'Naar betaalrekening', catId: 'savingWithdraw' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'bike-purchase', { ...row, accountId: 'demo_main', merchant: 'Fietsenwinkel Zuid', catId: 'groceries' });

    fireEvent.click(screen.getByTestId('goaldetail-cashout'));
    await screen.findByTestId('screen-goal-cashout');
    fireEvent.click(await screen.findByTestId('goalcashout-pick-bike-withdrawal', {}, { timeout: 5000 }));
    // €400 more than the goal held: it comes out of the unallocated savings, which the demo's €8,150 cover
    const over = screen.getByTestId('goalcashout-over');
    expect(over.textContent).toMatch(/€400[.,]00/);
    expect(over.textContent).toMatch(/unallocated savings/);
    expect(over.getAttribute('data-negative')).toBe('false');
    fireEvent.click(screen.getByTestId('goalcashout-confirm'));

    await screen.findByTestId('goaldetail-cashedout', {}, { timeout: 5000 });
    expect(screen.getByTestId('goaldetail-cashedout-rest').textContent).toMatch(/€400[.,]00.*unallocated savings/);
    expect(screen.queryByTestId('goaldetail-bought-txs')).toBeNull();
    fireEvent.click(screen.getByTestId('goaldetail-name-bought'));
    await waitFor(() => expect(screen.getByTestId('screen-goal-cashout').getAttribute('data-mode')).toBe('bought'));
    expect(screen.queryByTestId('goalcashout-list')).toBeNull();
    fireEvent.change(screen.getByTestId('goalcashout-search'), { target: { value: 'no such shop' } });
    await screen.findByTestId('goalcashout-bought-empty');
    fireEvent.change(screen.getByTestId('goalcashout-search'), { target: { value: 'Fietsenwinkel' } });
    fireEvent.click(await screen.findByTestId('goalcashout-buy-bike-purchase'));
    fireEvent.click(screen.getByTestId('goalcashout-confirm'));
    const bought = await screen.findByTestId('goaldetail-bought-txs', {}, { timeout: 5000 });
    expect(bought.textContent).toContain('Fietsenwinkel Zuid');
    await waitFor(async () => expect((await db.activities.toArray()).map((a) => a.kind)).toContain('goalPurchase'));
    const stored = await db.goals.toArray();
    expect(cashOutOf(stored[0])).toMatchObject({ txIds: ['bike-withdrawal'], purchaseTxIds: ['bike-purchase'] });
    db.close();
  }, 30_000);

  it('the home block surfaces progress; the settings row reaches goals', async () => {
    renderApp('/goals');
    await screen.findByTestId('screen-goals');
    await createGoal('New car', '1000');

    cleanup();
    renderApp('/home');
    const block = await screen.findByTestId('home-goals', {}, { timeout: 5000 });
    expect(block.textContent).toContain('New car');
    fireEvent.click(screen.getByTestId('home-goals-all'));
    await screen.findByTestId('screen-goals');

    cleanup();
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-goals-row'));
    await screen.findByTestId('screen-goals');
  }, 15_000);
});

describe('Goals, west of Greenwich', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('a cashed-out goal names the day it was cashed out, not the day before', async () => {
    const first = renderApp('/goals');
    await screen.findByTestId('screen-goals');
    // the boot chain settles before the seed opens its own connection
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-cashout'), { trackOutbox: false });
    await repo.upsert('goal', DEMO_SPACE_ID, 'goal_car', { name: 'Car', targetCents: 100_000, allocatedCents: 0, archived: 1, cashedOut: '2026-10-14' });
    db.close();
    first.unmount();

    // a day string parsed as UTC midnight is the evening before here
    vi.stubEnv('TZ', 'America/New_York');
    renderApp('/goals');
    const card = await screen.findByTestId('goal-card-goal_car', {}, { timeout: 5000 });
    expect(card.textContent).toContain('Cashed out on 14 Oct 2026');
    fireEvent.click(card);
    expect((await screen.findByTestId('goaldetail-pace')).textContent).toContain('Cashed out on 14 Oct 2026');
  }, 20_000);
});

describe('Goals, signed in', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a deadline and a picture taken off a goal reach the server as null', async () => {
    const sent: Record<string, unknown>[] = [];
    renderAppAsUser('/goals', {
      api: {
        'POST /sync/s-user/push': (body) => {
          for (const op of (body as { ops: { entity: string; fields: Record<string, unknown> }[] }).ops) if (op.entity === 'goal') sent.push(op.fields);
          return { lastSeq: 0 };
        },
      },
    });
    await screen.findByTestId('screen-goals');
    fireEvent.click(await screen.findByTestId('goals-add'));
    fireEvent.click(await screen.findByTestId('goalform-pic-bike'));
    fireEvent.change(screen.getByTestId('goalform-name'), { target: { value: 'Bike' } });
    fireEvent.change(screen.getByTestId('goalform-target'), { target: { value: '900' } });
    fireEvent.change(screen.getByTestId('goalform-date'), { target: { value: '2031-06-01' } });
    fireEvent.click(screen.getByTestId('goalform-save'));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ picture: '/goals/bike.jpg', targetDate: '2031-06-01' }));

    const card = await waitFor(() => {
      const el = document.querySelector('[data-testid^="goal-card-"]');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('goaldetail-edit'));
    await waitFor(() => expect((screen.getByTestId('goalform-date') as HTMLInputElement).value).toBe('2031-06-01'));
    fireEvent.click(screen.getByTestId('goalform-pic-none'));
    fireEvent.change(screen.getByTestId('goalform-date'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('goalform-save'));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ picture: null, targetDate: null }));
  }, 20_000);
});

describe('a goal form typed into before everything is read', () => {
  const value = (field: string): string => (screen.getByTestId(`goalform-${field}`) as HTMLInputElement).value;
  const type = (field: string, text: string) => fireEvent.change(screen.getByTestId(`goalform-${field}`), { target: { value: text } });

  /** an offline profile whose space keeps yen, with one goal in it */
  const yenProfile = async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, { currency: 'JPY' });
      await repo.upsert('goal', OFFLINE_TEST_SPACE, 'g-bike', { name: 'Bike', icon: 'car-outline', targetCents: 80_000, allocatedCents: 0, targetDate: '2027-06-01', archived: 0 });
    });
    return { identity, dbName: identityDbName(`offline_${(identity as { profileId: string }).profileId}`) };
  };

  /** the goal's page while its space is still read, the form just opened on it */
  const openHeld = async () => {
    const { identity, dbName } = await yenProfile();
    const app = renderApp('/settings', { identity });
    await screen.findByTestId('screen-settings');
    const release = holdReads('space');
    await act(() => app.router.navigate({ to: '/goals/$goalId', params: { goalId: 'g-bike' } }));
    fireEvent.click(await screen.findByTestId('goaldetail-edit'));
    return { release, dbName };
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('keeps what is typed when the space’s currency arrives, and then shows the target in it', async () => {
    const { release } = await openHeld();
    expect(['name', 'target', 'date'].map(value)).toEqual(['Bike', '', '2027-06-01']);
    type('name', 'Cargo bike');
    type('date', '');
    await release();
    await waitFor(() => expect(value('target')).toBe('80000'));
    expect(['name', 'date'].map(value)).toEqual(['Cargo bike', '']);
  }, 20_000);

  it('saves a target typed before the space is read in the space’s currency', async () => {
    const { release, dbName } = await openHeld();
    type('target', '95000');
    fireEvent.click(screen.getByTestId('goalform-save'));
    await release();
    const db = new MunniDB(dbName);
    await waitFor(async () => expect(await db.goals.get('g-bike')).toMatchObject({ name: 'Bike', targetCents: 95_000 }));
    db.close();
  }, 20_000);

  it('a withdrawal saved before the space is read waits for its currency: the amount leaves as typed, not read as euro', async () => {
    const { identity, dbName } = await yenProfile();
    const app = renderApp('/settings', { identity });
    await screen.findByTestId('screen-settings');
    const release = holdReads('space');
    await act(() => app.router.navigate({ to: '/goals/$goalId', params: { goalId: 'g-bike' } }));
    fireEvent.click(await screen.findByTestId('goaldetail-withdraw'));
    fireEvent.change(await screen.findByTestId('goalfund-amount'), { target: { value: '300' } });
    fireEvent.click(screen.getByTestId('goalfund-save'));
    await release();
    const db = new MunniDB(dbName);
    await waitFor(async () => expect(await db.goalContributions.toArray()).toMatchObject([{ goalId: 'g-bike', amountCents: -300 }]));
    db.close();
  }, 20_000);

  it('a change from another device reaches the fields nobody touched, and the save keeps it', async () => {
    const { identity, dbName } = await yenProfile();
    renderApp('/goals/g-bike', { identity });
    fireEvent.click(await screen.findByTestId('goaldetail-edit'));
    type('name', 'Cargo bike');
    await fromAnotherDevice(dbName, async (repo) => {
      await repo.upsert('goal', OFFLINE_TEST_SPACE, 'g-bike', { name: 'City bike', targetCents: 90_000 });
    });
    await waitFor(() => expect(value('target')).toBe('90000'));
    expect(value('name')).toBe('Cargo bike');
    fireEvent.click(screen.getByTestId('goalform-save'));
    const db = new MunniDB(dbName);
    await waitFor(async () => expect(await db.goals.get('g-bike')).toMatchObject({ name: 'Cargo bike', targetCents: 90_000 }));
    db.close();
  }, 20_000);
});
