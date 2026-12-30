// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { RouterHistory } from '@tanstack/react-router';
import { browserTab } from '@/test/browserTab';
import type { TabEntry } from '@/test/browserTab';
import { sheetHistory } from '@/ui/sheetHistory';
import { numberedHistory } from './entryNumbers';

const entry = (path: string, index: number, more: object = {}): TabEntry => ({ path, state: { __TSR_index: index, key: `k${index}`, __TSR_key: `k${index}`, ...more } });
const visited = () => [entry('/home', 0), entry('/transactions', 1), entry('/transactions/a', 2)];

function openTab(entries: readonly TabEntry[], options?: Parameters<typeof browserTab>[1]) {
  const tab = browserTab(entries, options);
  const history = numberedHistory(tab.win);
  const actions: string[] = [];
  history.subscribe(({ action }) => actions.push(action.type));
  return { tab, history, actions, numbers: () => tab.entries.map(({ state }) => (state as { __TSR_index?: number } | null)?.__TSR_index) };
}

/** where the browser and the router stand: both on the same entry, whatever happened before */
const standsOn = (tab: ReturnType<typeof browserTab>, history: RouterHistory) => {
  expect(history.location.pathname).toBe(tab.entries[tab.at()].path);
  return tab.at();
};

/** lets every step on its way arrive */
const settled = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve));
};

const openSheet = (history: RouterHistory) => {
  const sheet = { closed: () => {}, requests: 0 };
  sheet.closed = sheetHistory(history).opened(() => {
    sheet.requests++;
    queueMicrotask(() => sheet.closed());
    return true;
  });
  return sheet;
};

describe.each([
  ['a browser that names its entries', true],
  ['a browser that does not', false],
])('an address edited by hand in %s', (_, entryList) => {
  it('its entry gets the next number, and no other entry is made for it', async () => {
    const { tab, history, actions, numbers } = openTab(visited(), { entryList });
    tab.typeAddress('/budgets');
    await settled();
    expect(numbers()).toEqual([0, 1, 2, 3]);
    expect(actions).toEqual(['FORWARD']);
    expect(standsOn(tab, history)).toBe(3);
  });

  it('typed in the middle of the history it takes the place of what lay ahead', async () => {
    const { tab, numbers } = openTab(visited(), { at: 1, entryList });
    tab.typeAddress('/budgets');
    await settled();
    expect(numbers()).toEqual([0, 1, 2]);
  });

  it.each([
    ['the page’s arrow', (history: RouterHistory) => history.back()],
    ['the browser’s back', (_history: RouterHistory, tab: ReturnType<typeof browserTab>) => tab.personBack()],
  ])('a step back by %s can be held there, and taken once it is let go', async (_by, back) => {
    const { tab, history } = openTab(visited(), { entryList });
    tab.typeAddress('/budgets');
    await settled();
    const ask = vi.fn(() => true);
    const letGo = history.block({ blockerFn: ask, enableBeforeUnload: false });
    for (let time = 1; time <= 2; time++) {
      back(history, tab);
      await settled();
      expect(ask).toHaveBeenCalledTimes(time);
      expect(standsOn(tab, history)).toBe(3);
    }
    letGo();
    back(history, tab);
    await settled();
    expect(standsOn(tab, history)).toBe(2);
    expect(tab.entries).toHaveLength(4);
    tab.personForward();
    await settled();
    expect(standsOn(tab, history)).toBe(3);
  });

  it('a page that holds a leave holds the typed address as well', async () => {
    const { tab, history } = openTab(visited(), { entryList });
    const letGo = history.block({ blockerFn: () => true, enableBeforeUnload: false });
    tab.typeAddress('/budgets');
    await settled();
    expect(standsOn(tab, history)).toBe(2);
    letGo();
    history.go(1);
    await settled();
    expect(standsOn(tab, history)).toBe(3);
  });

  it('a sheet and a sheet over it take a step each there, and the next one leaves the page', async () => {
    const { tab, history } = openTab(visited(), { entryList });
    tab.typeAddress('/budgets');
    await settled();
    const lower = openSheet(history);
    await settled();
    const upper = openSheet(history);
    await settled();
    expect(tab.at()).toBe(5);
    tab.personBack();
    await settled();
    expect([lower.requests, upper.requests, tab.at()]).toEqual([0, 1, 4]);
    tab.personBack();
    await settled();
    expect([lower.requests, tab.at()]).toEqual([1, 3]);
    expect(standsOn(tab, history)).toBe(3);
    tab.personBack();
    await settled();
    expect(standsOn(tab, history)).toBe(2);
  });

  it('a sheet closed by its own control leaves the page on its entry', async () => {
    const { tab, history } = openTab(visited(), { entryList });
    tab.typeAddress('/budgets');
    await settled();
    const sheet = openSheet(history);
    await settled();
    sheet.closed();
    await settled();
    expect(standsOn(tab, history)).toBe(3);
  });

  it('a page the app opens from there, as a notification’s link does, counts on', async () => {
    const { tab, history, numbers } = openTab(visited(), { entryList });
    tab.typeAddress('/budgets');
    await settled();
    history.push('/transactions/b');
    await settled();
    expect(numbers()).toEqual([0, 1, 2, 3, 4]);
    tab.personBack();
    await settled();
    expect(standsOn(tab, history)).toBe(3);
  });
});

describe('entries that were there before', () => {
  it('a reload in the middle of the history changes nothing on any of them', async () => {
    const before = visited().map((one) => ({ ...one, state: { ...(one.state as object), munniKept: true } }));
    const { tab, history } = openTab(before, { at: 1 });
    await settled();
    expect(tab.entries).toEqual(before);
    tab.personForward();
    await settled();
    expect(standsOn(tab, history)).toBe(2);
  });

  it('a step back into one without a number counts it back, and forward again finds the way', async () => {
    const { tab, history, actions, numbers } = openTab([entry('/home', 4), { path: '/budgets', state: null }, entry('/transactions/a', 6)]);
    tab.personBack();
    await settled();
    expect(numbers()).toEqual([4, 5, 6]);
    const letGo = history.block({ blockerFn: () => true, enableBeforeUnload: false });
    tab.personForward();
    await settled();
    expect(standsOn(tab, history)).toBe(1);
    letGo();
    tab.personForward();
    await settled();
    expect(standsOn(tab, history)).toBe(2);
    expect(actions.at(0)).toBe('BACK');
    expect(actions.at(-1)).toBe('FORWARD');
    expect(tab.entries).toHaveLength(3);
  });

  it('a step a screen wrote itself is left as it is, stepped back into or forward', async () => {
    const step = { path: '/transactions/a', state: { munniStep: true } };
    const { tab } = openTab([entry('/transactions/a', 2), step, entry('/budgets', 4)]);
    tab.personBack();
    await settled();
    expect([tab.at(), tab.entries[1]]).toEqual([1, step]);
    tab.personBack();
    await settled();
    tab.personForward();
    await settled();
    expect([tab.at(), tab.entries[1]]).toEqual([1, step]);
  });

  it('the first entry of a document starts at nothing, and keeps what a screen wrote on it', () => {
    const { tab, history } = openTab([entry('/home', 4), { path: '/budgets', state: { munniStep: true } }]);
    expect(tab.entries[1].state).toMatchObject({ munniStep: true, __TSR_index: 0 });
    expect(history.canGoBack()).toBe(false);
    expect(tab.entries).toHaveLength(2);
  });
});
