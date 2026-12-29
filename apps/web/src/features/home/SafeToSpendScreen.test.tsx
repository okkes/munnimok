// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { DEMO_SPACE_ID } from '@/db/seed';
import { cashWalletId } from '@/domain/defaultAccounts';
import type { SafeToSpend } from '@/domain/safeToSpend';
import { planId } from '@/domain/planning';
import { HlcClock } from '@/sync/hlc';
import { renderApp } from '@/test/harness';
import { fromAnotherDevice } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';
import { safeToSpendColor } from './useSafeToSpend';

/**
 * Safe to spend (#541) on the lean demo: checking €3,420.55, savings
 * €8,150.00 and an empty cash wallet; the space runs monthly periods from
 * the 1st; no recurring costs, loans or plan of its own.
 */

const WALLET = cashWalletId(DEMO_SPACE_ID);
const now = new Date();
const periodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

/** rows the lean demo lacks, written once the boot chain has settled (the db.close trap) */
async function seed(write: (repo: Repo) => Promise<void>) {
  const first = renderApp('/home');
  await screen.findByTestId('screen-home');
  await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
  const db = new MunniDB('munni_demo');
  await write(new Repo(new DexieBackend(db), new HlcClock('seed-spend'), { trackOutbox: false }));
  db.close();
  first.unmount();
}

/** `settled`: the figure Home's block reads once the stored rates are in; an amount in another currency joins only then */
async function openBreakdown(settled?: string): Promise<string | null> {
  renderApp('/home');
  const block = await screen.findByTestId('home-cashflow', {}, { timeout: 5000 });
  if (settled) await waitFor(() => expect(screen.getByTestId('home-cashflow-amount').textContent).toBe(settled), { timeout: 5000 });
  const onHome = screen.queryByTestId('home-cashflow-amount')?.textContent ?? null;
  fireEvent.click(block);
  await screen.findByTestId('screen-safe-to-spend', {}, { timeout: 5000 });
  await screen.findByTestId('cashflow-breakdown', {}, { timeout: 5000 });
  return onHome;
}

describe('safe to spend (#541)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('sums the checking and cash accounts and takes off what is still due this period, each with its reason', async () => {
    await seed((repo) =>
      repo.upsert('recurring', DEMO_SPACE_ID, 'rec_gym', { name: 'Gym', kind: 'subscription', amountCents: 2_055, every: 'month', dueDay: now.getDate(), active: 1 }),
    );
    const onHome = await openBreakdown();
    expect(screen.getByTestId('cashflow-account-demo_main')).toBeTruthy();
    expect(screen.getByTestId(`cashflow-account-${WALLET}`)).toBeTruthy();
    expect(screen.queryByTestId('cashflow-account-demo_save')).toBeNull();
    expect(screen.getByTestId('cashflow-due-rec_gym').textContent).toContain('Recurring cost');
    expect(screen.getByTestId('cashflow-headline').textContent).toContain('3,400.00');
    // the Home block and its screen tell the same number, and the screen says it once
    expect(screen.getByTestId('cashflow-headline').textContent).toBe(onHome);
    expect(screen.getAllByText('€3,400.00')).toHaveLength(1);
    expect(screen.getByTestId('cashflow-accounts-total').textContent).toContain('3,420.55');
    expect(screen.getByTestId('cashflow-dues-total').textContent).toContain('20.55');
    expect(screen.getByTestId('cashflow-noplan')).toBeTruthy();
  }, 20_000);

  it('an account in dollars counts at the newest rate marked ≈; one with no rate stays out and the screen says so', async () => {
    const { localToday } = await import('@/application/recurring');
    await seed(async (repo) => {
      await repo.upsert('account', DEMO_SPACE_ID, 'usd_cash', { name: 'Dollar cash', type: 'cash', source: 'camt053', currency: 'USD', balanceCents: 12_500 });
      await repo.upsert('account', DEMO_SPACE_ID, 'chf_main', { name: 'Franc account', type: 'checking', source: 'camt053', currency: 'CHF', balanceCents: 40_000 });
      await repo.store.metaPut('fxRates', { v: 2, fixings: { [localToday()]: { USD: '1.25' } }, asked: {} });
    });
    const onHome = await openBreakdown('≈ €3,520.55');
    await waitFor(() => expect(screen.getByTestId('cashflow-headline').textContent).toBe(onHome));
    expect(screen.getByTestId('cashflow-account-usd_cash').textContent).toContain('≈ €100.00');
    expect(screen.queryByTestId('cashflow-account-chf_main')).toBeNull();
    expect(screen.getByTestId('cashflow-not-counted').textContent).toBe('1 amount without an exchange rate is not counted');
    expect(screen.getByTestId('cashflow-accounts-total').textContent).toContain('≈ €3,520.55');
  }, 20_000);

  it('the picked accounts make the sum, and the balance band highlights them under Safe to spend', async () => {
    await openBreakdown();
    fireEvent.click(screen.getByTestId('cashflow-accounts-change'));
    fireEvent.click(await screen.findByTestId('cashflow-pick-demo_save'));
    fireEvent.click(screen.getByTestId('cashflow-pick-save'));
    await waitFor(() => expect(screen.getByTestId('cashflow-headline').textContent).toContain('11,570.55'));

    fireEvent.click(screen.getByTestId('cashflow-back'));
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('home-cashflow-amount').textContent).toContain('11,570.55'));
    fireEvent.click(screen.getByTestId('home-balance-band'));
    fireEvent.click(await screen.findByTestId('band-mode-spendable'));
    await waitFor(() => expect(screen.getByTestId('band-mode-label').textContent).toContain('Safe to spend'));
    expect(screen.getByTestId('home-total-balance').textContent).toContain('11,570.55');
    expect(screen.getByTestId('band-row-demo_save').dataset.included).toBe('1');
    expect(screen.getByTestId('band-row-demo_main').dataset.included).toBe('1');
  }, 20_000);

  it('the accounts the band leaves out read as well as the ones it sums: a check tells them apart', async () => {
    renderApp('/home');
    fireEvent.click(await screen.findByTestId('home-balance-band'));
    fireEvent.click(await screen.findByTestId('band-mode-spendable'));
    await waitFor(() => expect(screen.getByTestId('band-row-demo_save').dataset.included).toBe('0'));
    const marks = () => ['demo_main', 'demo_save'].map((id) => screen.getByTestId(`band-mark-${id}`).querySelector('.mdi') !== null);
    expect(marks()).toEqual([true, false]);
    for (const row of document.querySelectorAll('[data-testid^="band-row-"]')) expect(row.className).not.toContain('opacity');
    // where every account counts there is nothing to tell apart
    fireEvent.click(screen.getByTestId('band-mode-networth'));
    await waitFor(() => expect(screen.queryByTestId('band-mark-demo_save')).toBeNull());
  }, 20_000);

  it('a pick the device cannot store stays ticked in the open sheet, which says so; the next press stores it', async () => {
    await openBreakdown();
    fireEvent.click(screen.getByTestId('cashflow-accounts-change'));
    fireEvent.click(await screen.findByTestId('cashflow-pick-demo_save'));
    const mend = refuseWrites('space');
    fireEvent.click(screen.getByTestId('cashflow-pick-save'));
    expect(await screen.findByTestId('cashflow-pick-failed')).toBeTruthy();
    expect((screen.getByTestId('cashflow-pick-demo_save') as HTMLInputElement).checked).toBe(true);
    await mend();
    fireEvent.click(screen.getByTestId('cashflow-pick-save'));
    await waitFor(() => expect(screen.getByTestId('cashflow-headline').textContent).toContain('11,570.55'));
  }, 20_000);

  it('a pick without any account is refused at the list', async () => {
    await openBreakdown();
    fireEvent.click(screen.getByTestId('cashflow-accounts-change'));
    fireEvent.click(await screen.findByTestId('cashflow-pick-demo_main'));
    // Enter ticks a row too, as it did while the row was a button
    fireEvent.keyDown(screen.getByTestId(`cashflow-pick-${WALLET}`), { key: 'Enter' });
    fireEvent.click(screen.getByTestId('cashflow-pick-save'));
    expect(await screen.findByTestId('cashflow-pick-blocker')).toBeTruthy();
    expect(screen.getByTestId('cashflow-pick')).toBeTruthy();
  }, 20_000);

  it('the plan’s set-asides are switches: switched on, the money given to a goal comes off too', async () => {
    await seed(async (repo) => {
      const plan = planId(DEMO_SPACE_ID, 'actual', periodStart);
      await repo.upsert('plan', DEMO_SPACE_ID, plan, { kind: 'actual', periodStart });
      await repo.upsert('goal', DEMO_SPACE_ID, 'goal_trip', { name: 'Trip', targetCents: 300_000, allocatedCents: 0 });
      await repo.upsert('planSubject', DEMO_SPACE_ID, 'psub_trip', { planId: plan, segment: 'goals', order: 0, name: 'Trip', sourceId: 'goal_trip', fundedCents: 42_055 });
    });
    await openBreakdown();
    const goals = await screen.findByTestId('cashflow-setaside-goals');
    expect(goals.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('cashflow-headline').textContent).toContain('3,420.55');

    fireEvent.click(goals);
    await waitFor(() => expect(screen.getByTestId('cashflow-headline').textContent).toContain('3,000.00'));
    expect(screen.getByTestId('cashflow-setaside-goals').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('cashflow-setasides-total').textContent).toMatch(/€[1-9]/);
  }, 20_000);

  it('the figure turns amber under ten a day in the space’s own currency', () => {
    const perDay = (perDayCents: number) => ({ accounts: [{ id: 'a1' }], cents: perDayCents * 10, perDayCents }) as unknown as SafeToSpend;
    const amber = 'var(--m-warning)';
    expect(safeToSpendColor(perDay(999), false, 'EUR')).toBe(amber);
    expect(safeToSpendColor(perDay(1000), false, 'EUR')).not.toBe(amber);
    expect(safeToSpendColor(perDay(9), false, 'JPY')).toBe(amber);
    expect(safeToSpendColor(perDay(10), false, 'JPY')).not.toBe(amber);
    expect(safeToSpendColor(perDay(9_999), false, 'KWD')).toBe(amber);
    expect(safeToSpendColor(perDay(10_000), false, 'KWD')).not.toBe(amber);
  });
});

  it('the ticks a person set stay while an account arrives from another device, and the account joins as it would an untouched list', async () => {
    const arrives = (id: string, name: string) =>
      fromAnotherDevice('munni_demo', async (repo) => {
        await repo.upsert('account', DEMO_SPACE_ID, id, { name, type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 1_000 });
      });
    const ticked = (id: string) => (screen.getByTestId(`cashflow-pick-${id}`) as HTMLInputElement).checked;
    await openBreakdown();
    fireEvent.click(screen.getByTestId('cashflow-accounts-change'));
    await screen.findByTestId('cashflow-pick-demo_save');
    await arrives('jar', 'Jar');
    await screen.findByTestId('cashflow-pick-jar');
    expect(['demo_main', 'demo_save', 'jar'].map(ticked)).toEqual([true, false, true]);

    fireEvent.click(screen.getByTestId('cashflow-pick-demo_save'));
    fireEvent.click(screen.getByTestId('cashflow-pick-demo_main'));
    await arrives('tin', 'Tin');
    await screen.findByTestId('cashflow-pick-tin');
    // whatever that drawing still sets off has had its turn
    await act(async () => undefined);
    expect(['demo_main', 'demo_save', 'jar', 'tin'].map(ticked)).toEqual([false, true, true, true]);
  }, 20_000);
