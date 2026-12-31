// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pinMidMonth } from '@/test/pinDay';
import { OFFLINE_TEST_SPACE, USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { graphsOf, putGraphs } from '@/test/graphs';
import type { SpaceGraphs } from '@/test/graphs';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';
import type { SpaceRow } from '@/db/types';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { DEMO_SPACE_ID, isoDaysAgo } from '@/db/seed';
import { cashOutFields } from '@/domain/goals';
import { cashWalletId } from '@/domain/defaultAccounts';
import { MunniDB, identityDbName } from '@/db/schema';
import { HlcClock } from '@/sync/hlc';
import { compactMoney, recallGraphView, rememberGraphView, truncateLabel } from './format';

// a slide stands still under test; the one test that follows where the views go turns the motion on
const motion = vi.hoisted(() => ({ on: false }));
vi.mock('@/ui/SlideSwitch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ui/SlideSwitch')>();
  const { createElement } = await import('react');
  return {
    SlideSwitch: (props: Parameters<typeof actual.SlideSwitch>[0]) => createElement(actual.SlideSwitch, motion.on ? { ...props, still: false } : props),
  };
});

async function readGraphs() {
  const db = new MunniDB('munni_demo');
  try {
    return await graphsOf(new DexieBackend(db), DEMO_SPACE_ID);
  } finally {
    db.close();
  }
}

describe('TrendsScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  afterEach(() => {
    vi.useRealTimers();
    motion.on = false;
  });

  it('the top tabs slide like a card’s views: a tab further right comes in from the right; the old view is gone once it has left, and a quick tap back never mounts a view twice (#540)', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    const box = screen.getByTestId('trends-views');
    const leaving = () => box.querySelector<HTMLElement>('.m-slide-out');
    const arriving = () => box.querySelector<HTMLElement>('.m-slide-in');
    motion.on = true;

    fireEvent.click(screen.getByTestId('trends-view-networth'));
    expect(leaving()?.contains(screen.getByTestId('trends-cat-chart'))).toBe(true);
    expect(leaving()?.getAttribute('aria-hidden')).toBe('true');
    expect(leaving()?.style.getPropertyValue('--m-slide-x')).toContain('-100%');
    expect(arriving()?.contains(screen.getByTestId('trends-worth-chart'))).toBe(true);
    expect(arriving()?.style.getPropertyValue('--m-slide-x')).toMatch(/^calc\(100%/);
    // the page never scrolls sideways: the views are clipped at the screen's content edge while they move
    expect(box.querySelector('[data-sliding="true"]')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('trends-cat-chart')).toBeNull());
    expect(box.querySelector('[data-sliding]')).toBeNull();

    fireEvent.click(screen.getByTestId('trends-view-cashflow'));
    expect(leaving()?.contains(screen.getByTestId('trends-worth-chart'))).toBe(true);
    expect(leaving()?.style.getPropertyValue('--m-slide-x')).toMatch(/^calc\(100%/);
    expect(arriving()?.style.getPropertyValue('--m-slide-x')).toContain('-100%');
    fireEvent.click(screen.getByTestId('trends-view-networth'));
    expect(screen.getAllByTestId('trends-worth-chart')).toHaveLength(1);
    await waitFor(() => expect(box.querySelector('[data-sliding]')).toBeNull());
    expect(screen.getAllByTestId('trends-worth-chart')).toHaveLength(1);
    expect(screen.queryByTestId('trends-flow-card')).toBeNull();
  }, 15_000);

  it('settings reaches trends; the built-in card charts the periods with numbers, the other tabs render', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-trends-row'));
    await screen.findByTestId('screen-trends');

    const chart = await screen.findByTestId('trends-cat-chart');
    await waitFor(() => expect(screen.getByTestId('trends-cat-current').textContent).toMatch(/€[1-9]/));
    // an empty period carries no "€0"
    const amounts = within(chart).getAllByText(/€/);
    expect(amounts.length).toBeGreaterThan(0);
    expect(amounts.length).toBeLessThanOrEqual(12);
    expect(amounts.every((node) => /€[1-9]/.test(node.textContent ?? ''))).toBe(true);
    expect(screen.getByTestId('trends-cat-chart-selected')).toBeTruthy();
    fireEvent.click(screen.getByTestId('trends-cat-chart-bar-10'));
    expect(screen.getByTestId('trends-cat-current').textContent).not.toContain('This period');
    fireEvent.click(screen.getByTestId('trends-cat-chart-bar-11'));
    expect(screen.getByTestId('trends-cat-current').textContent).toContain('This period');

    expect(screen.getByTestId('trends-cat-head').textContent).toBe('All expenses');

    fireEvent.click(screen.getByTestId('trends-view-cashflow'));
    await screen.findByTestId('trends-flow-chart');
    expect(screen.getByTestId('trends-flow-net').textContent).toMatch(/€/);

    fireEvent.click(screen.getByTestId('trends-view-networth'));
    await screen.findByTestId('trends-worth-chart');
    // the line ends at the sum of today's balances: lean demo (the rich seed's loan accounts are e2e-only)
    expect(screen.getByTestId('trends-worth-now').textContent).toContain('11,570.55');
  }, 15_000);

  it('vs last period calls out the difference at today’s day and lists the same day of the last four periods; Breakdown splits by subcategory and opens the rows', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-graph-view-compare-all'));
    const callout = await screen.findByTestId('trends-compare-callout-all');
    expect(callout.textContent).toMatch(/(less|more) than last period at day [0-9]|Level with last period at day [0-9]/);
    const rows = screen.getByTestId('trends-compare-rows-all');
    expect(within(rows).getAllByTestId(/trends-compare-row-all-/)).toHaveLength(4);
    expect(recallGraphView(DEMO_SPACE_ID, 'all')).toBe('compare');

    fireEvent.click(screen.getByTestId('trends-graph-view-breakdown-all'));
    // the view draws its empty line until the rows are read, and the rows are another element
    const [first] = await waitFor(() => within(screen.getByTestId('trends-breakdown-all')).getAllByRole('button'));
    expect(first.textContent).toMatch(/€[1-9]/);
    expect(first.textContent).toMatch(/%/);
    fireEvent.click(first);
    const list = await screen.findByTestId('trends-graph-txlist-all');
    await waitFor(() => expect(within(list).getAllByTestId(/^tx-row-/).length).toBeGreaterThan(0));
  }, 15_000);

  it('#855: the breakdown gives every category its own row, however many there are', async () => {
    pinMidMonth();
    const first = renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    // eight small payments today, each in a category of its own: smaller than anything the demo spends on
    const small = ['restaurants', 'gym', 'subs', 'groceries', 'coffee', 'alcohol', 'transport', 'telecom'];
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-save'), { trackOutbox: false });
    for (const [i, catId] of small.entries()) {
      await repo.upsert('transaction', DEMO_SPACE_ID, `tx_small_${i}`, {
        accountId: cashWalletId(DEMO_SPACE_ID),
        date: isoDaysAgo(0),
        amountCents: -(i + 1),
        currency: 'EUR',
        merchant: `Shop Example ${i}`,
        catId,
        needsReview: 0,
      });
    }
    db.close();
    first.unmount();

    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-graph-view-breakdown-all'));
    // the view draws its empty line until the rows are read: ask for the rows themselves
    await waitFor(() => expect(screen.getByTestId('trends-breakdown-row-all-telecom')).toBeTruthy(), { timeout: 5000 });
    for (const catId of small) expect(screen.getByTestId(`trends-breakdown-row-all-${catId}`)).toBeTruthy();
    // no row lumps the smaller categories together
    const breakdown = screen.getByTestId('trends-breakdown-all');
    expect(within(breakdown).getAllByRole('button')).toHaveLength(breakdown.children.length);
  }, 15_000);

  it('the Transactions door lists the picked period’s rows in the scope and a row travels to the transaction', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    const door = screen.getByTestId('trends-graph-txs-all');
    await waitFor(() => expect(door.textContent).toMatch(/Transactions · [1-9]/));
    fireEvent.click(door);
    const list = await screen.findByTestId('trends-graph-txlist-all');
    // today's coffee (daysAgo 0) always sits in the current period
    const row = await within(list).findByTestId('tx-row-dm102');
    fireEvent.click(row);
    await screen.findByTestId('screen-tx-detail');
  }, 15_000);

  it('a custom graph is created, edited and deleted — and lives as a row of the space', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-graph-new'));
    const save = await screen.findByTestId('trends-graph-save');
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByTestId('trends-graph-name'), { target: { value: 'Food' } });
    fireEvent.click(screen.getByTestId('trends-graph-cat-consumption'));
    fireEvent.click(screen.getByTestId('trends-graph-fold-consumption'));
    expect(screen.getByTestId('trends-graph-cat-restaurants')).toBeTruthy();
    expect(save.hasAttribute('disabled')).toBe(false);
    fireEvent.click(save);

    const title = await screen.findByText('Food', {}, { timeout: 5000 });
    const card = title.closest('section')!;
    const id = card.dataset.testid!.replace('trends-graph-', '');
    await waitFor(() => expect(within(card).getByTestId(`trends-graph-txs-${id}`).textContent).toMatch(/Transactions · [1-9]/));
    await waitFor(async () => expect((await readGraphs()).spending).toEqual([{ id, name: 'Food', catIds: ['consumption'] }]));

    fireEvent.click(screen.getByTestId(`trends-graph-edit-${id}`));
    const name = await screen.findByTestId('trends-graph-name');
    await waitFor(() => expect((name as HTMLInputElement).value).toBe('Food'));
    fireEvent.change(name, { target: { value: 'Food out' } });
    fireEvent.click(screen.getByTestId('trends-graph-cat-restaurants'));
    // some of its subs are left: neither picked nor empty
    expect(screen.getByTestId('trends-graph-cat-consumption').getAttribute('aria-pressed')).toBe('mixed');
    fireEvent.click(screen.getByTestId('trends-graph-save'));
    await screen.findByText('Food out', {}, { timeout: 5000 });
    await waitFor(async () => {
      const graph = (await readGraphs()).spending.at(0);
      expect(graph?.name).toBe('Food out');
      expect(graph?.catIds).not.toContain('consumption');
      expect(graph?.catIds).not.toContain('restaurants');
      expect(graph?.catIds).toContain('coffee');
    });

    fireEvent.click(screen.getByTestId(`trends-graph-edit-${id}`));
    fireEvent.click(await screen.findByTestId('trends-graph-delete'));
    fireEvent.click(await screen.findByTestId('trends-graph-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`trends-graph-${id}`)).toBeNull(), { timeout: 5000 });
    await waitFor(async () => expect((await readGraphs()).spending).toEqual([]));
  }, 20_000);

  it('a graph the device cannot store stays in its editor with what was picked, which says so; the next press stores it', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-graph-new'));
    fireEvent.change(await screen.findByTestId('trends-graph-name'), { target: { value: 'Food' } });
    fireEvent.click(screen.getByTestId('trends-graph-cat-consumption'));
    const mend = refuseWrites('graph');
    fireEvent.click(screen.getByTestId('trends-graph-save'));
    expect((await screen.findByTestId('trends-graph-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('trends-graph-name') as HTMLInputElement).value).toBe('Food');
    expect(screen.getByTestId('trends-graph-cat-consumption').getAttribute('aria-pressed')).toBe('true');
    await mend();
    fireEvent.click(screen.getByTestId('trends-graph-save'));
    await screen.findByText('Food', {}, { timeout: 5000 });
    expect((await readGraphs()).spending).toHaveLength(1);
  }, 15_000);

  it('#531: a graph reads only the accounts ticked for it — the card names them, the door counts their rows, the graph keeps the ticks', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-graph-new'));
    await screen.findByTestId('trends-graph-save');
    fireEvent.change(screen.getByTestId('trends-graph-name'), { target: { value: 'Savings spend' } });
    fireEvent.click(screen.getByTestId('trends-graph-cat-consumption'));
    expect((await screen.findByTestId('trends-graph-accounts-demo_main')).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('trends-graph-accounts-all').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('trends-graph-accounts-all'));
    expect(screen.getByTestId('trends-graph-save').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('trends-graph-accounts-demo_save'));
    fireEvent.click(screen.getByTestId('trends-graph-save'));
    const title = await screen.findByText('Savings spend', {}, { timeout: 5000 });
    const card = title.closest('section')!;
    const id = card.dataset.testid!.replace('trends-graph-', '');
    expect(within(card).getByTestId(`trends-graph-accounts-${id}`).textContent).toBe('Demo Savings · ING');
    // the demo's groceries are paid from checking: nothing on savings
    await waitFor(() => expect(within(card).getByTestId(`trends-graph-txs-${id}`).textContent).toMatch(/Transactions · 0/));
    await waitFor(async () => expect((await readGraphs()).spending).toEqual([{ id, name: 'Savings spend', catIds: ['consumption'], accountIds: ['demo_save'] }]));
  }, 20_000);

  it('#531: the built-in card’s pencil picks the accounts it reads — name and categories locked; the card names them, every view and the door follow, and All accounts clears the choice', async () => {
    // the demo is laid out from today: on the first days of a month this period has nothing to compare yet
    pinMidMonth();
    const wallet = cashWalletId(DEMO_SPACE_ID);
    // one purchase paid from the cash wallet today — the demo pays everything else from checking
    const first = renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    await new Repo(new DexieBackend(db), new HlcClock('seed-save'), { trackOutbox: false }).upsert('transaction', DEMO_SPACE_ID, 'tx_corner', {
      accountId: wallet,
      date: isoDaysAgo(0),
      amountCents: -1234,
      currency: 'EUR',
      merchant: 'Corner shop',
      catId: 'groceries',
      needsReview: 0,
    });
    db.close();
    first.unmount();

    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    const doorText = () => screen.getByTestId('trends-graph-txs-all').querySelector('span')?.textContent ?? '';
    await waitFor(() => expect(doorText()).toMatch(/Transactions · ([2-9]|\d{2,})$/));
    expect(screen.queryByTestId('trends-cat-accounts')).toBeNull();

    fireEvent.click(screen.getByTestId('trends-graph-edit-all'));
    const save = await screen.findByTestId('trends-graph-save');
    const name = screen.getByTestId('trends-graph-name') as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('All expenses'));
    expect(name.disabled).toBe(true);
    expect(screen.getByTestId('trends-graph-cats-locked').textContent).toContain('Every category');
    expect(screen.queryByTestId('trends-graph-cats')).toBeNull();
    expect(screen.getByTestId('trends-graph-locked-note').textContent).toContain('always charts every expense');
    expect((screen.getByTestId('trends-graph-skip-goals') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId('trends-graph-delete')).toBeNull();
    expect(screen.getByTestId('trends-graph-accounts-all').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('trends-graph-accounts-all'));
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId(`trends-graph-accounts-${wallet}`));
    expect(save.hasAttribute('disabled')).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(screen.getByTestId('trends-cat-accounts').textContent).toBe('Cash wallet'), { timeout: 5000 });
    expect(screen.getByTestId('trends-cat-head').textContent).toContain('All expenses');
    await waitFor(() => expect(doorText()).toBe('Transactions · 1'));
    expect(screen.getByTestId('trends-cat-current').textContent).toContain('€12.34');
    // no finished period paid anything from the wallet
    expect(screen.getByText('Average €0.00')).toBeTruthy();
    await waitFor(async () => expect((await readGraphs()).allExpenses).toEqual([wallet]));
    expect((await readGraphs()).spending).toEqual([]);

    fireEvent.click(screen.getByTestId('trends-graph-view-compare-all'));
    expect((await screen.findByTestId('trends-compare-callout-all')).textContent).toMatch(/^€12\.34 more than last period/);
    fireEvent.click(screen.getByTestId('trends-graph-view-breakdown-all'));
    const breakdown = await screen.findByTestId('trends-breakdown-all');
    expect(within(breakdown).getAllByRole('button')).toHaveLength(1);
    expect(within(breakdown).getByRole('button').textContent).toContain('€12.34');
    fireEvent.click(screen.getByTestId('trends-graph-view-periods-all'));

    fireEvent.click(screen.getByTestId('trends-graph-txs-all'));
    const list = await screen.findByTestId('trends-graph-txlist-all');
    await within(list).findByTestId('tx-row-tx_corner');
    expect(within(list).getAllByTestId(/^tx-row-/)).toHaveLength(1);
    fireEvent.keyDown(window, { key: 'Escape' });

    // the editor reopens on the choice; All accounts again stores the absence of a list
    fireEvent.click(screen.getByTestId('trends-graph-edit-all'));
    await waitFor(() => expect(screen.getByTestId('trends-graph-accounts-all').getAttribute('aria-pressed')).toBe('false'));
    expect(screen.getByTestId(`trends-graph-accounts-${wallet}`).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('trends-graph-accounts-demo_main').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('trends-graph-accounts-all'));
    fireEvent.click(screen.getByTestId('trends-graph-save'));
    await waitFor(() => expect(screen.queryByTestId('trends-cat-accounts')).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(doorText()).toMatch(/Transactions · ([2-9]|\d{2,})$/));
    await waitFor(async () => expect((await readGraphs()).allExpenses).toBeNull());

    // both edits sit in the space's history under the card's name
    const history = new MunniDB('munni_demo');
    try {
      await waitFor(async () =>
        expect((await history.activities.toArray()).filter((row) => row.kind === 'trendGraphEdit' && row.detail === 'All expenses')).toHaveLength(2),
      );
    } finally {
      history.close();
    }
  }, 30_000);

  it('#531: a chosen account that is gone counts as not chosen — with none left the built-in card reads every account again', async () => {
    const first = renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    await putGraphs(new Repo(new DexieBackend(db), new HlcClock('seed-gone'), { trackOutbox: false }), DEMO_SPACE_ID, { allExpenses: ['acc_closed'] });
    db.close();
    first.unmount();

    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    await waitFor(() => expect(screen.getByTestId('trends-graph-txs-all').textContent).toMatch(/Transactions · [1-9]/));
    expect(screen.queryByTestId('trends-cat-accounts')).toBeNull();
    fireEvent.click(screen.getByTestId('trends-graph-edit-all'));
    await screen.findByTestId('trends-graph-save');
    await waitFor(() => expect(screen.getByTestId('trends-graph-accounts-all').getAttribute('aria-pressed')).toBe('true'));
  }, 20_000);

  it('#455: a graph can leave out what cashed-out goals bought — the card says so and those rows stop counting', async () => {
    // the demo is laid out from today: on the first days of a month this period has nothing to show yet
    pinMidMonth();
    // a goal that names today's coffee (dm102) as what it bought, written once the boot chain has settled
    const first = renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    await new Repo(new DexieBackend(db), new HlcClock('seed-goal'), { trackOutbox: false }).upsert('goal', DEMO_SPACE_ID, 'g_machine', {
      name: 'Espresso machine',
      targetCents: 1000,
      allocatedCents: 0,
      archived: 1,
      ...cashOutFields('2026-01-01', [], ['dm102']),
    });
    db.close();
    first.unmount();

    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    const makeGraph = async (name: string, skipGoals: boolean) => {
      fireEvent.click(screen.getByTestId('trends-graph-new'));
      const field = await screen.findByTestId('trends-graph-name');
      await waitFor(() => expect((field as HTMLInputElement).value).toBe(''));
      fireEvent.change(field, { target: { value: name } });
      fireEvent.click(screen.getByTestId('trends-graph-cat-consumption'));
      const skip = screen.getByTestId('trends-graph-skip-goals') as HTMLInputElement;
      expect(skip.checked).toBe(false);
      if (skipGoals) fireEvent.click(skip);
      expect(skip.checked).toBe(skipGoals);
      fireEvent.click(screen.getByTestId('trends-graph-save'));
      const card = (await screen.findByText(name, {}, { timeout: 5000 })).closest('section')!;
      return card.dataset.testid!.replace('trends-graph-', '');
    };
    const lean = await makeGraph('Day to day', true);
    const whole = await makeGraph('Everything', false);
    expect(screen.getByTestId(`trends-graph-skipgoals-${lean}`).textContent).toBe('Without goal purchases');
    expect(screen.queryByTestId(`trends-graph-skipgoals-${whole}`)).toBeNull();
    await waitFor(async () =>
      expect((await readGraphs()).spending).toEqual([
        { id: lean, name: 'Day to day', catIds: ['consumption'], skipGoalSpending: true },
        { id: whole, name: 'Everything', catIds: ['consumption'] },
      ]),
    );
    const rowsCounted = (id: string) => Number(/· (\d+)$/.exec(screen.getByTestId(`trends-graph-txs-${id}`).querySelector('span')?.textContent ?? '')?.[1] ?? 0);
    await waitFor(() => {
      expect(rowsCounted(whole)).toBeGreaterThan(1);
      expect(rowsCounted(lean)).toBe(rowsCounted(whole) - 1);
    });

    fireEvent.click(screen.getByTestId(`trends-graph-edit-${lean}`));
    const again = (await screen.findByTestId('trends-graph-skip-goals')) as HTMLInputElement;
    await waitFor(() => expect(again.checked).toBe(true));
    fireEvent.click(again);
    fireEvent.click(screen.getByTestId('trends-graph-save'));
    await waitFor(() => expect(rowsCounted(lean)).toBe(rowsCounted(whole)), { timeout: 5000 });
    expect(screen.queryByTestId(`trends-graph-skipgoals-${lean}`)).toBeNull();
    await waitFor(async () => expect((await readGraphs()).spending.at(0)).toEqual({ id: lean, name: 'Day to day', catIds: ['consumption'] }));
  }, 30_000);

  it('#531: the Cash flow tab composes its own balance lines — the money in hand ticked to start with, any accounts picked — and deleted', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-view-cashflow'));
    await screen.findByTestId('trends-flow-chart');
    fireEvent.click(screen.getByTestId('trends-flow-new'));
    await screen.findByTestId('trends-graph-save');
    expect(screen.queryByTestId('trends-graph-accounts-all')).toBeNull();
    const wallet = `trends-graph-accounts-${cashWalletId(DEMO_SPACE_ID)}`;
    expect(screen.getByTestId('trends-graph-accounts-demo_main').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('trends-graph-accounts-demo_save').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId(wallet).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('trends-graph-cats')).toBeNull();
    fireEvent.change(screen.getByTestId('trends-graph-name'), { target: { value: 'Rainy day' } });
    fireEvent.click(screen.getByTestId('trends-graph-accounts-demo_main'));
    fireEvent.click(screen.getByTestId(wallet));
    fireEvent.click(screen.getByTestId('trends-graph-save'));
    const title = await screen.findByText('Rainy day', {}, { timeout: 5000 });
    const card = title.closest('section')!;
    const id = card.dataset.testid!.replace('trends-flow-graph-', '');
    await waitFor(() => expect(within(card).getByTestId(`trends-flow-scrub-${id}`).textContent).toMatch(/Now €8,150\.00/));
    expect(within(card).getByTestId(`trends-flow-accounts-${id}`).textContent).toBe('Demo Savings · ING');
    await waitFor(async () => expect((await readGraphs()).cashflow).toEqual([{ id, name: 'Rainy day', accountIds: ['demo_save'] }]));
    expect(screen.getByTestId('trends-flow-card').textContent).toContain('Money in hand');

    fireEvent.click(screen.getByTestId(`trends-flow-edit-${id}`));
    fireEvent.click(await screen.findByTestId('trends-graph-delete'));
    fireEvent.click(await screen.findByTestId('trends-graph-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`trends-flow-graph-${id}`)).toBeNull(), { timeout: 5000 });
    await waitFor(async () => expect((await readGraphs()).cashflow).toEqual([]));
  }, 20_000);

  it('#510: vs last period reads any day — the tip names both periods, the callout and the list follow, Escape goes back to today', async () => {
    // the demo is laid out from today: on the first days of a month this period has nothing to show yet
    pinMidMonth();
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-graph-view-compare-all'));
    const chart = await screen.findByTestId('trends-compare-chart-all');
    await waitFor(() => expect(screen.getByTestId('trends-compare-callout-all').textContent).toMatch(/€[1-9]/));
    const today = screen.getByTestId('trends-compare-callout-all').textContent;
    fireEvent.keyDown(chart, { key: 'Home' });
    expect(screen.getByTestId('trends-compare-chart-all-tip').textContent).toMatch(/^Day 1/);
    expect(screen.getByTestId('trends-compare-callout-all').textContent).toMatch(/day 1$/);
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(screen.queryByTestId('trends-compare-chart-all-tip')).toBeNull();
    expect(screen.getByTestId('trends-compare-callout-all').textContent).toBe(today);

    // the slider under the graph reads the same day as a drag over it, the same-day list included
    const slider = screen.getByTestId('trends-compare-chart-all-slider') as HTMLInputElement;
    expect(slider.getAttribute('aria-label')).toBe('Pick a day on the chart');
    const restsOn = slider.value;
    const rowsToday = screen.getByTestId('trends-compare-rows-all').textContent;
    fireEvent.change(slider, { target: { value: '0' } });
    expect(screen.getByTestId('trends-compare-chart-all-tip').textContent).toMatch(/^Day 1/);
    expect(screen.getByTestId('trends-compare-callout-all').textContent).toMatch(/day 1$/);
    expect(screen.getByTestId('trends-compare-rows-all').textContent).not.toBe(rowsToday);
    // the thumb stays where it is left, so the list below can be read; back on today lets the day go
    fireEvent.pointerUp(slider);
    expect(screen.getByTestId('trends-compare-callout-all').textContent).toMatch(/day 1$/);
    fireEvent.change(slider, { target: { value: restsOn } });
    expect(screen.getByTestId('trends-compare-callout-all').textContent).toBe(today);
    expect(screen.getByTestId('trends-compare-rows-all').textContent).toBe(rowsToday);
  }, 15_000);

  it('cash flow: the balance line scrubs into the footer; Range draws the band with the typical peak and low', async () => {
    renderApp('/trends');
    await screen.findByTestId('trends-cat-chart');
    fireEvent.click(screen.getByTestId('trends-view-cashflow'));
    const chart = await screen.findByTestId('trends-flow-chart');
    expect(screen.getByTestId('trends-flow-chart-today')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('trends-flow-scrub').textContent).toMatch(/^Now €/));
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(screen.getByTestId('trends-flow-scrub').textContent).not.toMatch(/^Now/);
    expect(screen.getByTestId('trends-flow-scrub').textContent).toMatch(/€/);
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(screen.getByTestId('trends-flow-scrub').textContent).toMatch(/^Now €/);
    // a payday's dot is named whether or not its word had room, and its day's tip gives the name in full
    const payday = screen.getAllByTestId(/^trends-flow-chart-marker-/)[0];
    expect(payday.getAttribute('aria-label')).toMatch(/^Demo Corp BV, \d+ \w+$/);
    const box = vi.spyOn(chart, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 320, top: 0, height: 186, right: 320, bottom: 186, x: 0, y: 0, toJSON: () => ({}) });
    const dot = payday.querySelector('circle');
    fireEvent.click(chart, { clientX: Number(dot?.getAttribute('cx')), clientY: Number(dot?.getAttribute('cy')) });
    expect(screen.getByTestId('trends-flow-chart-tip').textContent).toContain('Demo Corp BV');
    fireEvent.keyDown(chart, { key: 'Escape' });
    box.mockRestore();
    // #510: the slider under the balance line reads a day the same way; back on today it lets go
    const slider = screen.getByTestId('trends-flow-chart-slider') as HTMLInputElement;
    const restsOn = slider.value;
    fireEvent.change(slider, { target: { value: '0' } });
    expect(screen.getByTestId('trends-flow-scrub').textContent).not.toMatch(/^Now/);
    expect(screen.getByTestId('trends-flow-chart-tip')).toBeTruthy();
    fireEvent.pointerUp(slider);
    expect(screen.getByTestId('trends-flow-scrub').textContent).not.toMatch(/^Now/);
    fireEvent.change(slider, { target: { value: restsOn } });
    expect(screen.getByTestId('trends-flow-scrub').textContent).toMatch(/^Now €/);

    fireEvent.click(screen.getByTestId('trends-flow-mode-range'));
    const range = await screen.findByTestId('trends-flow-range-chart');
    expect(screen.getByTestId('trends-flow-range-chart-band')).toBeTruthy();
    expect(screen.getByTestId('trends-flow-typical').textContent).toMatch(/Typical payday peak €[1-9].*typical pre-payday low €/);
    fireEvent.click(within(range).getByTestId('trends-flow-range-chart-dot-0-1'));
    expect(screen.getByTestId('trends-flow-range-sel').textContent).toMatch(/Low €.* on .* · High €.* on /);
  }, 15_000);

  it('an account in another currency joins a balance line at its worth in the space’s currency — the built-in card and a line of its own', async () => {
    const first = renderApp('/trends');
    await screen.findByTestId('screen-trends');
    // the boot chain settles before the seed opens its own connection
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-usd'), { trackOutbox: false });
    await repo.upsert('account', DEMO_SPACE_ID, 'acc_usd', { name: 'Dollar savings', type: 'savings', source: 'manual', currency: 'USD', balanceCents: 100_000 });
    await putGraphs(repo, DEMO_SPACE_ID, { cashflow: [{ id: 'g_usd', name: 'Dollars', accountIds: ['acc_usd'] }] });
    // the rate Home's sums convert with: a profile without a server pins its own pair
    const profile = ((await db.meta.get('profile'))?.value ?? {}) as Record<string, unknown>;
    await db.meta.put({ key: 'profile', value: { ...profile, displayCurrency: 'EUR' } });
    await db.meta.put({ key: 'fxManualRates', value: { 'USD>EUR': 0.5 } });
    db.close();
    first.unmount();

    renderApp('/trends');
    fireEvent.click(await screen.findByTestId('trends-view-cashflow'));
    // €3,420.55 + €8,150.00 and $1,000.00 at two dollars to the euro: a figure that holds the dollars is an estimate,
    // though no payment in the window was converted
    await waitFor(() => expect(screen.getByTestId('trends-flow-scrub').textContent).toMatch(/^Now ≈ €12,070\.55/), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('trends-flow-scrub-g_usd').textContent).toMatch(/^Now ≈ €500\.00/), { timeout: 5000 });
    // the period's payments are all in euros: their sum is no estimate
    expect(screen.getByTestId('trends-flow-net').textContent).not.toContain('≈');
    fireEvent.click(screen.getByTestId('trends-view-networth'));
    await waitFor(() => expect(screen.getByTestId('trends-worth-now').textContent).toBe('≈ €12,070.55'));
  }, 20_000);
});

describe('Trends → Recurring (#690: the recurring chart over the costs a graph leaves in)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  /** rent with no category, a luxury meal box and a coffee club, both filed under Eating out */
  async function withCosts(more?: (cost: (id: string, fields: Record<string, unknown>) => Promise<unknown>) => Promise<unknown>) {
    const first = renderApp('/trends');
    await screen.findByTestId('screen-trends');
    // the boot chain settles before the seed opens its own connection
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-rec'), { trackOutbox: false });
    const cost = (id: string, fields: Record<string, unknown>) => repo.upsert('recurring', DEMO_SPACE_ID, id, { every: 'month', dueDay: 5, active: 1, ...fields } as never);
    await cost('r_rent', { name: 'Rent', kind: 'fixed', amountCents: 90_000 });
    await cost('r_box', { name: 'Meal box', kind: 'subscription', amountCents: 6_000, luxury: 1, catId: 'restaurants' });
    await cost('r_club', { name: 'Coffee club', kind: 'subscription', amountCents: 1_500, catId: 'coffee' });
    await more?.(cost);
    db.close();
    first.unmount();
    renderApp('/trends');
    fireEvent.click(await screen.findByTestId('trends-view-recurring'));
    await screen.findByTestId('trends-rec-graph-all');
  }

  /** what a card expects for January of next year: every cost is due once, so the figure is the sum of the costs it reads */
  async function januaryOf(graphId: string): Promise<string> {
    fireEvent.click(screen.getByTestId(`trends-rec-year-next-${graphId}`));
    fireEvent.click(await screen.findByTestId(`recurring-chart-${graphId}-dot-0-0`));
    return (await screen.findByTestId(`recurring-chart-value-${graphId}`)).textContent ?? '';
  }

  it('a cost in dollars without a rate is left out of the chart, and the card says one amount is not counted', async () => {
    await withCosts((cost) => cost('r_usd', { name: 'Streaming', kind: 'subscription', amountCents: 12_50, currency: 'USD', catId: 'coffee' }));
    await waitFor(() => expect(screen.getByTestId('trends-rec-not-counted-all').textContent).toMatch(/1 amount without an exchange rate/));
    expect(await januaryOf('all')).toContain('€975.00');
  }, 20_000);

  it('costs all in euro leave no note on the card', async () => {
    await withCosts();
    expect(await januaryOf('all')).toContain('€975.00');
    expect(screen.queryByTestId('trends-rec-not-counted-all')).toBeNull();
  }, 20_000);

  it('the built-in card charts every cost; a graph of your own reads the kinds, the luxury side and the categories you leave in', async () => {
    await withCosts();
    expect(await januaryOf('all')).toContain('€975.00');

    fireEvent.click(screen.getByTestId('trends-rec-new'));
    const save = await screen.findByTestId('trends-rec-save');
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByTestId('trends-rec-name'), { target: { value: 'My subs' } });
    // the categories on offer are the ones the costs carry, with how many costs each holds
    expect(screen.getByTestId('trends-rec-cat-consumption').textContent).toBe('Eating out2');
    expect(screen.getByTestId('trends-rec-cat-none').textContent).toBe('No category1');
    fireEvent.click(screen.getByTestId('trends-rec-kind-fixed'));
    fireEvent.click(save);

    const title = await screen.findByText('My subs', { selector: 'section span' }, { timeout: 5000 });
    const id = title.closest('section')!.dataset.testid!.replace('trends-rec-graph-', '');
    expect(screen.getByTestId(`trends-rec-scope-${id}`).textContent).toBe('Subscriptions');
    expect(await januaryOf(id)).toContain('€75.00');
    await waitFor(async () => expect((await readGraphs()).recurring).toEqual([{ id, name: 'My subs', kinds: ['subscription'] }]));

    // without luxury the meal box goes; back to both kinds, with only the costs that have no category, rent is left
    fireEvent.click(screen.getByTestId(`trends-rec-edit-${id}`));
    fireEvent.click(await screen.findByTestId('trends-rec-luxury-without'));
    fireEvent.click(screen.getByTestId('trends-rec-save'));
    await waitFor(() => expect(screen.getByTestId(`trends-rec-scope-${id}`).textContent).toBe('Subscriptions · No luxury'));
    await waitFor(async () => expect((await readGraphs()).recurring.at(0)).toEqual({ id, name: 'My subs', kinds: ['subscription'], luxury: 'without' }));

    fireEvent.click(screen.getByTestId(`trends-rec-edit-${id}`));
    fireEvent.click(await screen.findByTestId('trends-rec-kind-fixed'));
    fireEvent.click(screen.getByTestId('trends-rec-cat-consumption'));
    expect(screen.getByTestId('trends-rec-cat-all').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('trends-rec-save'));
    await waitFor(() => expect(screen.getByTestId(`trends-rec-scope-${id}`).textContent).toBe('No luxury · No category'));
    await waitFor(async () => expect((await readGraphs()).recurring.at(0)).toEqual({ id, name: 'My subs', luxury: 'without', catIds: [''] }));

    // only luxury among the costs without a category: nothing fits, and the card says so
    fireEvent.click(screen.getByTestId(`trends-rec-edit-${id}`));
    fireEvent.click(await screen.findByTestId('trends-rec-luxury-only'));
    fireEvent.click(screen.getByTestId('trends-rec-save'));
    expect((await screen.findByTestId(`trends-rec-empty-${id}`)).textContent).toBe('No recurring cost fits this graph.');

    fireEvent.click(screen.getByTestId(`trends-rec-edit-${id}`));
    fireEvent.click(await screen.findByTestId('trends-rec-delete'));
    fireEvent.click(await screen.findByTestId('trends-rec-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`trends-rec-graph-${id}`)).toBeNull(), { timeout: 5000 });
    await waitFor(async () => expect((await readGraphs()).recurring).toEqual([]));
  }, 30_000);

  it('a graph needs a name, a kind and a category; ticking every category again is “every category”', async () => {
    await withCosts();
    fireEvent.click(screen.getByTestId('trends-rec-new'));
    const save = await screen.findByTestId('trends-rec-save');
    fireEvent.change(screen.getByTestId('trends-rec-name'), { target: { value: 'Everything' } });
    expect(save.hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTestId('trends-rec-kind-fixed'));
    fireEvent.click(screen.getByTestId('trends-rec-kind-subscription'));
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('trends-rec-kind-fixed'));
    fireEvent.click(screen.getByTestId('trends-rec-kind-subscription'));
    fireEvent.click(screen.getByTestId('trends-rec-cat-all'));
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTestId('trends-rec-cat-none'));
    fireEvent.click(screen.getByTestId('trends-rec-cat-consumption'));
    expect(screen.getByTestId('trends-rec-cat-all').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(save);
    const title = await screen.findByText('Everything', { selector: 'section span' }, { timeout: 5000 });
    const id = title.closest('section')!.dataset.testid!.replace('trends-rec-graph-', '');
    // a graph that reads everything says nothing under its name
    expect(screen.queryByTestId(`trends-rec-scope-${id}`)).toBeNull();
    await waitFor(async () => expect((await readGraphs()).recurring).toEqual([{ id, name: 'Everything' }]));
  }, 20_000);
});

describe('trends format helpers', () => {
  it('compactMoney: whole euros under a thousand, one decimal to ten thousand, none beyond', () => {
    expect(compactMoney(80_800, 'EUR', 'en')).toBe('€808');
    expect(compactMoney(193_800, 'EUR', 'en')).toBe('€1.9K');
    expect(compactMoney(1_234_500, 'EUR', 'en')).toBe('€12K');
    expect(compactMoney(0, 'EUR', 'en')).toBe('€0');
    expect(compactMoney(193_800, 'XXX', 'en')).toBe('1.9K'); // #254: a wallet without a currency
  });

  it('compactMoney reads the amount in its currency’s own decimals', () => {
    expect(compactMoney(80_800, 'JPY', 'en')).toBe('¥81K');
    expect(compactMoney(1_938, 'JPY', 'en')).toBe('¥1.9K');
    expect(compactMoney(80_800, 'KWD', 'en').replaceAll(/\s/g, ' ')).toBe('KWD 81');
    expect(compactMoney(1_938_500, 'KWD', 'en').replaceAll(/\s/g, ' ')).toBe('KWD 1.9K');
  });

  it('truncateLabel keeps short names and ellipsises long ones; the view memory survives a bad store', () => {
    expect(truncateLabel('Demo Corp')).toBe('Demo Corp');
    expect(truncateLabel('Demo Corp BV Salaris')).toBe('Demo Corp…');
    rememberGraphView('s', 'g', 'breakdown');
    expect(recallGraphView('s', 'g')).toBe('breakdown');
    localStorage.setItem('munni_trend_view_s_g', 'nonsense');
    expect(recallGraphView('s', 'g')).toBe('periods');
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(recallGraphView('s', 'g')).toBe('periods');
    spy.mockRestore();
  });
});

describe('Trends in a space this member only reads (#505)', () => {
  const SPACE = 's-shared';

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('#531: the built-in card still names the accounts it reads, but offers no pencil', async () => {
    const db = new MunniDB(USER_TEST_DB);
    await db.meta.put({ key: 'activeSpaceId', value: SPACE });
    await db.meta.put({ key: 'spaceRoles', value: { [SPACE]: 'reader' } });
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reader'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'Household', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await putGraphs(repo, SPACE, { allExpenses: ['acc-joint'] });
    await repo.upsert('account', SPACE, 'acc-joint', { name: 'Joint account', type: 'checking', source: 'manual', balanceCents: 0, currency: 'EUR' });
    db.close();

    renderAppAsUser('/trends', { spaces: [{ id: SPACE, name: 'Household', kind: 'shared', role: 'reader' }] });
    await waitFor(() => expect(screen.getByTestId('trends-cat-accounts').textContent).toBe('Joint account'), { timeout: 8000 });
    await waitFor(() => expect(screen.queryByTestId('trends-graph-new')).toBeNull());
    expect(screen.queryByTestId('trends-graph-edit-all')).toBeNull();
  }, 20_000);

  it('#785: a card with nothing spent in any period says so over a low strip of marks, the picked period’s darker', async () => {
    const db = new MunniDB(USER_TEST_DB);
    await db.meta.put({ key: 'activeSpaceId', value: SPACE });
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-empty'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'Household', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    db.close();

    renderAppAsUser('/trends', { spaces: [{ id: SPACE, name: 'Household', kind: 'shared', role: 'owner' }] });
    expect((await screen.findByTestId('trends-graph-empty-all', {}, { timeout: 8000 })).textContent).toBe('Nothing spent in these periods yet.');
    const chart = screen.getByTestId('trends-cat-chart');
    expect(chart.getAttribute('viewBox')).toBe('0 0 320 52');
    expect(screen.getByTestId('trends-cat-chart-selected').getAttribute('height')).toBe('2');
  }, 20_000);
});

describe('Trends in the space currency', () => {
  const SPACE = 's-fx';

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  type Wallet = { id: string; currency: string; cents: number; type: 'checking' | 'savings' | 'loan' };
  type SeedRow = { id: string; currency: string; cents: number; accountId?: string; date?: string; catId?: string };
  const seed = async (rows: readonly SeedRow[], perEur: Record<string, string> | null, wallets: readonly Wallet[] = []) => {
    const { localToday } = await import('@/application/recurring');
    const today = localToday();
    const db = new MunniDB(USER_TEST_DB);
    await db.meta.put({ key: 'activeSpaceId', value: SPACE });
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-fx'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'Travel', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (const wallet of wallets) {
      await repo.upsert('account', SPACE, wallet.id, { name: `Wallet ${wallet.id}`, type: wallet.type, source: 'manual', currency: wallet.currency, balanceCents: wallet.cents });
    }
    for (const row of rows) {
      await repo.upsert('transaction', SPACE, `t-${row.id}`, { accountId: row.accountId ?? 'a1', date: row.date ?? today, amountCents: row.cents, currency: row.currency, merchant: 'Corner shop', catId: row.catId ?? 'groceries', needsReview: 0 });
    }
    if (perEur) await db.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [today]: perEur }, asked: {} } });
    db.close();
    renderAppAsUser('/trends', { spaces: [{ id: SPACE, name: 'Travel', kind: 'shared', role: 'owner' }] });
  };

  it('a row in dollars counts at its rate and the figures say ≈; a row with no rate is left out and the screen says so', async () => {
    await seed([{ id: 'eur', currency: 'EUR', cents: -1000 }, { id: 'usd', currency: 'USD', cents: -1250 }, { id: 'chf', currency: 'CHF', cents: -5000 }], { USD: '1.25' });
    await waitFor(() => expect(screen.getByTestId('trends-cat-current').textContent).toContain('≈ €20.00'), { timeout: 8000 });
    expect(screen.getByTestId('trends-not-counted').textContent).toBe('1 amount without an exchange rate is not counted');
  }, 20_000);

  it('only a figure that holds a converted payment says ≈: an earlier period in Compare and another category in Breakdown stay bare', async () => {
    // Compare stands at the same day of both periods: on the 31st after a month of 30 days that is the 30th, without today
    pinMidMonth();
    const { localToday } = await import('@/application/recurring');
    const [year, month] = localToday().split('-').map(Number);
    const lastPeriod = month === 1 ? `${year - 1}-12-01` : `${year}-${String(month - 1).padStart(2, '0')}-01`;
    await seed(
      [
        { id: 'before', currency: 'EUR', cents: -1000, date: lastPeriod },
        { id: 'eur', currency: 'EUR', cents: -1000 },
        { id: 'usd', currency: 'USD', cents: -1250, catId: 'coffee' },
      ],
      { USD: '1.25' },
    );
    await waitFor(() => expect(screen.getByTestId('trends-cat-current').textContent).toContain('≈ €20.00'), { timeout: 8000 });

    fireEvent.click(screen.getByTestId('trends-graph-view-compare-all'));
    const rows = within(await screen.findByTestId('trends-compare-rows-all')).getAllByTestId(/trends-compare-row-all-/);
    expect(rows.at(-1)?.textContent).toContain('≈ €20.00');
    expect(rows.at(-2)?.textContent).toContain('€10.00');
    expect(rows.at(-2)?.textContent).not.toContain('≈');
    expect(rows[0].textContent).not.toContain('≈');
    // the difference is worked out with the converted amount
    expect(screen.getByTestId('trends-compare-callout-all').textContent).toContain('≈ €10.00');

    fireEvent.click(screen.getByTestId('trends-graph-view-breakdown-all'));
    const breakdown = await screen.findByTestId('trends-breakdown-all');
    expect(within(breakdown).getByTestId('trends-breakdown-row-all-coffee').textContent).toContain('≈ €10.00');
    expect(within(breakdown).getByTestId('trends-breakdown-row-all-groceries').textContent).toContain('€10.00');
    expect(within(breakdown).getByTestId('trends-breakdown-row-all-groceries').textContent).not.toContain('≈');
  }, 20_000);

  it('a space whose rows are all in its own currency shows its figures as before, with no mark and no note', async () => {
    await seed([{ id: 'eur', currency: 'EUR', cents: -1000 }, { id: 'eur2', currency: 'EUR', cents: -500 }], null);
    await waitFor(() => expect(screen.getByTestId('trends-cat-current').textContent).toContain('€15.00'), { timeout: 8000 });
    expect(screen.getByTestId('trends-cat-current').textContent).not.toContain('≈');
    expect(screen.queryByTestId('trends-not-counted')).toBeNull();
    fireEvent.click(screen.getByTestId('trends-view-networth'));
    await screen.findByTestId('trends-worth-now');
    expect(screen.queryByTestId('trends-worth-not-counted')).toBeNull();
    fireEvent.click(screen.getByTestId('trends-view-cashflow'));
    await screen.findByTestId('trends-flow-scrub');
    expect(screen.queryByTestId('trends-flow-not-counted')).toBeNull();
  }, 20_000);

  it('each tab counts what its own figure left out: payments for spending, balances for net worth and the cash-flow line', async () => {
    const wallets: Wallet[] = [
      { id: 'w-eur', currency: 'EUR', cents: 1000_00, type: 'checking' },
      { id: 'w-usd', currency: 'USD', cents: 300_00, type: 'checking' },
      { id: 'w-usd-loan', currency: 'USD', cents: -900_00, type: 'loan' },
    ];
    const dollars = (id: string) => ({ id, currency: 'USD', cents: -10_00, accountId: 'w-usd' });
    await seed([{ id: 'eur', currency: 'EUR', cents: -1000, accountId: 'w-eur' }, dollars('u1'), dollars('u2'), dollars('u3')], null, wallets);
    await waitFor(() => expect(screen.getByTestId('trends-not-counted').textContent).toBe('3 amounts without an exchange rate are not counted'), { timeout: 8000 });

    // the net worth adds balances: the two dollar accounts are what it leaves out
    fireEvent.click(screen.getByTestId('trends-view-networth'));
    await waitFor(() => expect(screen.getByTestId('trends-worth-not-counted').textContent).toBe('2 amounts without an exchange rate are not counted'));
    expect(screen.queryByTestId('trends-not-counted')).toBeNull();

    // the cash-flow line adds the cash accounts' balances: the dollar loan is no part of it
    fireEvent.click(screen.getByTestId('trends-view-cashflow'));
    await waitFor(() => expect(screen.getByTestId('trends-flow-not-counted').textContent).toBe('1 amount without an exchange rate is not counted'));
    expect(screen.queryByTestId('trends-not-counted')).toBeNull();
  }, 20_000);
});

describe('the settings of a graph while another device changes the same graph', () => {
  const FOOD = { id: 'g1', name: 'Food', catIds: ['transport'], accountIds: ['main', 'save'], skipGoalSpending: true };
  const LINE = { id: 'f1', name: 'In hand', accountIds: ['main', 'save'] };
  const SUBS = { id: 'r1', name: 'Subs', kinds: ['subscription' as const], luxury: 'only' as const, catIds: ['subs'] };
  const value = (id: string): string => (screen.getByTestId(`trends-${id}`) as HTMLInputElement).value;
  const type = (id: string, text: string) => fireEvent.change(screen.getByTestId(`trends-${id}`), { target: { value: text } });
  const press = (id: string) => fireEvent.click(screen.getByTestId(`trends-${id}`));
  const lit = (id: string) => screen.getByTestId(`trends-${id}`).getAttribute('aria-pressed');

  /** the settings open on one of the space's graphs, in an offline profile of its own */
  const openSettings = async (view: 'spending' | 'cashflow' | 'recurring', edit: string) => {
    const identity = await seedOfflineProfile(async (repo) => {
      const account = { type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 1_000 } as const;
      for (const id of ['main', 'save', 'third']) await repo.upsert('account', OFFLINE_TEST_SPACE, id, { ...account, name: id });
      const cost = { kind: 'subscription', luxury: 1, amountCents: 1_000, every: 'month', everyN: 1, dueDay: 5, active: 1 } as const;
      for (const catId of ['subs', 'sport']) await repo.upsert('recurring', OFFLINE_TEST_SPACE, `cost-${catId}`, { ...cost, name: catId, catId });
      await putGraphs(repo, OFFLINE_TEST_SPACE, { spending: [FOOD], cashflow: [LINE], recurring: [SUBS], allExpenses: ['main', 'save'] });
    });
    const dbName = identityDbName(`offline_${(identity as { profileId: string }).profileId}`);
    renderApp('/trends', { identity });
    if (view !== 'spending') fireEvent.click(await screen.findByTestId(`trends-view-${view}`, {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId(`trends-${edit}`, {}, { timeout: 5000 }));
    const db = new MunniDB(dbName);
    const space = async () => (await db.spaces.get(OFFLINE_TEST_SPACE))!;
    const elsewhere = (changes: Partial<SpaceRow>) =>
      fromAnotherDevice(dbName, async (repo) => void (await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, changes)));
    const graphs = () => graphsOf(new DexieBackend(db), OFFLINE_TEST_SPACE);
    const changedElsewhere = (wanted: Partial<SpaceGraphs>) => fromAnotherDevice(dbName, (repo) => putGraphs(repo, OFFLINE_TEST_SPACE, wanted));
    return { db, space, elsewhere, graphs, changedElsewhere };
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('graphs an older build kept on the space row are there from the first screen on', async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'main', { name: 'main', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 1_000 });
      const lists = { trendGraphs: [FOOD], cashflowGraphs: [LINE], allExpensesAccountIds: ['main'] };
      await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, lists as Partial<SpaceRow>);
    });
    renderApp('/trends', { identity });
    expect((await screen.findByTestId('trends-graph-accounts-g1', {}, { timeout: 5000 })).textContent).toBe('main');
    await waitFor(() => expect(screen.getByTestId('trends-cat-accounts').textContent).toBe('main'));
    press('view-cashflow');
    await screen.findByTestId('trends-flow-accounts-f1');
  }, 20_000);

  it('a category ticked here and one ticked elsewhere are both in the graph, and its other settings stand', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('spending', 'graph-edit-g1');
    await screen.findByTestId('trends-graph-cat-consumption');
    press('graph-cat-consumption');
    press('graph-accounts-third');
    await changedElsewhere({ spending: [{ id: 'g1', name: 'Out', catIds: ['transport', 'health'], accountIds: ['main'] }] });
    await waitFor(() => expect(value('graph-name')).toBe('Out'));
    expect((screen.getByTestId('trends-graph-skip-goals') as HTMLInputElement).checked).toBe(false);
    expect(['main', 'save', 'third'].map((id) => lit(`graph-accounts-${id}`))).toEqual(['true', 'false', 'true']);
    press('graph-save');
    await waitFor(async () =>
      expect((await graphs()).spending).toEqual([{ id: 'g1', name: 'Out', catIds: ['consumption', 'health', 'transport'], accountIds: ['main', 'third'] }]),
    );
    db.close();
  }, 20_000);

  it('a main ticked here takes in the category of it that was ticked elsewhere', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('spending', 'graph-edit-g1');
    await screen.findByTestId('trends-graph-cat-consumption');
    press('graph-cat-consumption');
    await changedElsewhere({ spending: [{ ...FOOD, name: 'Out', catIds: ['transport', 'coffee'] }] });
    await waitFor(() => expect(value('graph-name')).toBe('Out'));
    press('graph-save');
    await waitFor(async () => expect((await graphs()).spending).toEqual([{ ...FOOD, name: 'Out', catIds: ['consumption', 'transport'] }]));
    db.close();
  }, 20_000);

  it('a main ticked on one device and a sub of it on another: clearing the main clears both', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('spending', 'graph-edit-g1');
    await screen.findByTestId('trends-graph-cat-consumption');
    await changedElsewhere({ spending: [{ ...FOOD, name: 'Out', catIds: ['coffee', 'consumption', 'transport'] }] });
    await waitFor(() => expect(value('graph-name')).toBe('Out'));
    press('graph-cat-consumption');
    press('graph-save');
    await waitFor(async () => expect((await graphs()).spending).toEqual([{ ...FOOD, name: 'Out' }]));
    db.close();
  }, 20_000);

  it('a name typed and a tick cleared while the space is read late are kept, and only they are written', async () => {
    const { db, graphs } = await openSettings('spending', 'graph-edit-g1');
    await screen.findByTestId('trends-graph-cat-consumption');
    const release = holdReads('graph');
    // put straight into the store: a Repo's own write reads the row first, and that read is held too
    const later = { ...FOOD, name: 'Out', catIds: ['health', 'transport'] };
    await act(async () => void (await db.graphs.update('g1', { name: 'Out', 'cats/health': 1 })));
    type('graph-name', 'Mine');
    press('graph-accounts-save');
    // saved before the space is read: the save waits for the graph as it is stored
    press('graph-save');
    await release();
    await waitFor(async () => expect((await graphs()).spending).toEqual([{ ...later, name: 'Mine', accountIds: ['main'] }]));
    db.close();
  }, 20_000);

  it('goal purchases counted again here stay counted, whatever else changed elsewhere', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('spending', 'graph-edit-g1');
    await screen.findByTestId('trends-graph-skip-goals');
    press('graph-skip-goals');
    await changedElsewhere({ spending: [{ ...FOOD, name: 'Out' }] });
    await waitFor(() => expect(value('graph-name')).toBe('Out'));
    press('graph-save');
    await waitFor(async () => expect((await graphs()).spending).toEqual([{ id: 'g1', name: 'Out', catIds: ['transport'], accountIds: ['main', 'save'] }]));
    db.close();
  }, 20_000);

  it('every account chosen here stays every account, also when another device clears one and adds one meanwhile', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('spending', 'graph-edit-all');
    await screen.findByTestId('trends-graph-accounts-all');
    press('graph-accounts-all');
    await changedElsewhere({ allExpenses: ['main'] });
    await fromAnotherDevice(db.name, async (repo) => {
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'later', { name: 'Later', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    });
    await screen.findByTestId('trends-graph-accounts-later');
    expect(lit('graph-accounts-all')).toBe('true');
    press('graph-save');
    await waitFor(async () => expect((await graphs()).allExpenses).toBeNull());
    db.close();
  }, 20_000);

  it('a balance line takes the account ticked here beside the one cleared elsewhere', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('cashflow', 'flow-edit-f1');
    await screen.findByTestId('trends-graph-accounts-third');
    press('graph-accounts-third');
    await changedElsewhere({ cashflow: [{ ...LINE, name: 'Pocket', accountIds: ['main'] }] });
    await waitFor(() => expect(value('graph-name')).toBe('Pocket'));
    press('graph-save');
    await waitFor(async () => expect((await graphs()).cashflow).toEqual([{ id: 'f1', name: 'Pocket', accountIds: ['main', 'third'] }]));
    // of the graph only the tick set here was written here
    const stamps = Object.entries((await db.graphs.get('f1'))!.fieldVersions);
    expect(stamps.filter(([field]) => ['name', 'accounts/save'].includes(field)).every(([, stamp]) => stamp.endsWith('-other-device'))).toBe(true);
    const newest = stamps.reduce((max, entry) => (entry[1] > max[1] ? entry : max));
    expect(newest[0]).toBe('accounts/third');
    db.close();
  }, 20_000);

  it('a graph over recurring costs keeps the name typed here and the kinds, luxury and categories set elsewhere', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('recurring', 'rec-edit-r1');
    await screen.findByTestId('trends-rec-name');
    type('rec-name', 'Mine');
    await changedElsewhere({ recurring: [{ id: 'r1', name: 'Theirs', luxury: 'without', catIds: ['subs', 'health'] }] });
    await waitFor(() => expect(lit('rec-kind-fixed')).toBe('true'));
    expect(value('rec-name')).toBe('Mine');
    press('rec-save');
    await waitFor(async () => expect((await graphs()).recurring).toEqual([{ id: 'r1', name: 'Mine', luxury: 'without', catIds: ['health', 'subs'] }]));
    db.close();
  }, 20_000);

  it('a kind and a category ticked here go into a recurring graph beside what changed elsewhere, and luxury cleared stays cleared', async () => {
    const { db, graphs, changedElsewhere } = await openSettings('recurring', 'rec-edit-r1');
    await screen.findByTestId('trends-rec-name');
    press('rec-kind-fixed');
    press('rec-luxury-all');
    await changedElsewhere({ recurring: [{ ...SUBS, name: 'Theirs', luxury: 'without', catIds: ['health'] }] });
    await waitFor(() => expect(value('rec-name')).toBe('Theirs'));
    press('rec-save');
    await waitFor(async () => expect((await graphs()).recurring).toEqual([{ id: 'r1', name: 'Theirs', catIds: ['health'] }]));
    db.close();
  }, 20_000);

  it.each([
    ['spending', 'graph-edit-g1', 'graph'],
    ['recurring', 'rec-edit-r1', 'rec'],
  ] as const)('a save of a %s graph without a change writes nothing and leaves no line in the activity history', async (view, edit, form) => {
    const { db, space, elsewhere } = await openSettings(view, edit);
    await screen.findByTestId(`trends-${form}-name`);
    // typed over and put back: nothing is changed
    const name = value(`${form}-name`);
    type(`${form}-name`, 'Mine');
    type(`${form}-name`, name);
    await elsewhere({ name: 'Ours' });
    // the save reads the graph as it is stored first: once that read is through, the sheet has let go
    const read = vi.spyOn(DexieBackend.prototype, 'get');
    press(`${form}-save`);
    await act(async () => void (await Promise.all(read.mock.results.map((call) => call.value as Promise<unknown>))));
    read.mockRestore();
    // the next save is a real one: the history holds its line alone
    press(edit);
    type(`${form}-name`, 'Mine');
    press(`${form}-save`);
    await waitFor(async () => expect((await db.activities.toArray()).map((line) => line.detail)).toContain('Mine'));
    expect(await db.activities.count()).toBe(1);
    expect((await space()).name).toBe('Ours');
    db.close();
  }, 20_000);
});
