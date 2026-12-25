import { describe, expect, it } from 'vitest';
import { createHistory, createMemoryHistory } from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import { sheetHistory } from './sheetHistory';

const settled = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const at = (history: RouterHistory) => ({ href: history.location.href, index: history.location.state.__TSR_index });

/** a sheet as Sheet registers it: a close request either starts closing (the owner commits it later) or is refused */
function openSheet(history: RouterHistory, { refuse = false } = {}) {
  const sheet = { requests: 0, closing: false, closed: () => {} };
  sheet.closed = sheetHistory(history).opened(() => {
    sheet.requests++;
    if (refuse) return false;
    sheet.closing = true;
    return true;
  });
  return sheet;
}

// the browser's own history: a push is written at once, a step back arrives later as its own event
function browserLike(path: string) {
  const entries = [path];
  const states: Record<string, unknown>[] = [{ __TSR_index: 0, key: 'k0', __TSR_key: 'k0' }];
  let index = 0;
  const queued: { delta: number; type: 'BACK' | 'GO' }[] = [];
  const history = createHistory({
    getLocation: () => ({ href: entries[index], pathname: entries[index], search: '', hash: '', state: states[index] as never }),
    getLength: () => entries.length,
    pushState: (href, state) => {
      index++;
      entries.length = index;
      states.length = index;
      entries.push(href);
      states.push(state);
    },
    replaceState: (href, state) => {
      entries[index] = href;
      states[index] = state;
    },
    back: () => void queued.push({ delta: -1, type: 'BACK' }),
    forward: () => void queued.push({ delta: 1, type: 'GO' }),
    go: (delta) => void queued.push({ delta, type: 'GO' }),
    createHref: (href) => href,
    notifyOnIndexChange: false,
  });
  const deliver = () => {
    const next = queued.shift();
    if (!next) return;
    index = Math.min(Math.max(index + next.delta, 0), entries.length - 1);
    if (next.type === 'GO') history.notify({ type: 'GO', index: next.delta });
    else history.notify({ type: 'BACK' });
  };
  return { history, deliver, entries, pending: () => queued.length };
}

describe('sheetHistory', () => {
  it('gives an open sheet one entry on the same address', async () => {
    const history = createMemoryHistory({ initialEntries: ['/before', '/page'] });
    openSheet(history);
    await settled();
    expect(at(history)).toEqual({ href: '/page', index: 2 });
    expect(history.length).toBe(3);
  });

  it('takes the entry out again when the sheet closes by its own control, so back leaves the page as before', async () => {
    const history = createMemoryHistory({ initialEntries: ['/before', '/page'] });
    const sheet = openSheet(history);
    await settled();
    sheet.closed();
    await settled();
    expect(at(history)).toEqual({ href: '/page', index: 1 });
    history.back();
    await settled();
    expect(at(history)).toEqual({ href: '/before', index: 0 });
  });

  it('asks the top sheet to close when back arrives, and the next back leaves the page', async () => {
    const history = createMemoryHistory({ initialEntries: ['/before', '/page'] });
    const sheet = openSheet(history);
    await settled();
    history.back();
    expect(sheet.requests).toBe(1);
    sheet.closed();
    await settled();
    expect(at(history)).toEqual({ href: '/page', index: 1 });
    history.back();
    await settled();
    expect(at(history)).toEqual({ href: '/before', index: 0 });
    expect(sheet.requests).toBe(1);
  });

  it('gives each of two stacked sheets its own entry and closes only the top one on back', async () => {
    const history = createMemoryHistory({ initialEntries: ['/page'] });
    const lower = openSheet(history);
    const upper = openSheet(history);
    await settled();
    expect(at(history).index).toBe(2);
    history.back();
    expect(upper.requests).toBe(1);
    expect(lower.requests).toBe(0);
    upper.closed();
    await settled();
    expect(at(history).index).toBe(1);
    history.back();
    expect(lower.requests).toBe(1);
  });

  it('hands the entry over when one sheet closes while the next opens in the same moment', async () => {
    const history = createMemoryHistory({ initialEntries: ['/page'] });
    const first = openSheet(history);
    await settled();
    first.closed();
    const next = openSheet(history);
    await settled();
    expect(at(history)).toEqual({ href: '/page', index: 1 });
    expect(history.length).toBe(2);
    history.back();
    expect(next.requests).toBe(1);
    expect(first.requests).toBe(0);
  });

  it('keeps the entry of a sheet whose guard refuses the close', async () => {
    const history = createMemoryHistory({ initialEntries: ['/before', '/page'] });
    const sheet = openSheet(history, { refuse: true });
    await settled();
    history.back();
    await settled();
    expect(sheet.requests).toBe(1);
    expect(at(history)).toEqual({ href: '/page', index: 2 });
    history.back();
    await settled();
    expect(sheet.requests).toBe(2);
    expect(at(history).index).toBe(2);
  });

  it('never steps off a page that was opened from inside a sheet, and passes the left-over entry in both directions', async () => {
    const history = createMemoryHistory({ initialEntries: ['/before', '/page'] });
    const sheet = openSheet(history);
    await settled();
    history.push('/other');
    sheet.closed();
    await settled();
    expect(at(history)).toEqual({ href: '/other', index: 3 });
    history.back();
    await settled();
    expect(at(history)).toEqual({ href: '/page', index: 1 });
    history.forward();
    await settled();
    expect(at(history)).toEqual({ href: '/other', index: 3 });
    history.back();
    await settled();
    history.back();
    await settled();
    expect(at(history)).toEqual({ href: '/before', index: 0 });
  });

  it('passes over an entry left by a closed sheet when forward leads nowhere else', async () => {
    const history = createMemoryHistory({ initialEntries: ['/page'] });
    const sheet = openSheet(history);
    await settled();
    history.back();
    sheet.closed();
    await settled();
    history.forward();
    await settled();
    expect(at(history)).toEqual({ href: '/page', index: 0 });
  });

  it('lands below a sheet entry kept over a reload, so one back leaves the page', async () => {
    const history = createMemoryHistory({ initialEntries: ['/before', '/page', '/page'] });
    history.replace('/page', { munniSheet: { run: 'earlier', frame: 1, depth: 1 } });
    sheetHistory(history);
    await settled();
    expect(at(history)).toEqual({ href: '/page', index: 1 });
    history.back();
    await settled();
    expect(at(history)).toEqual({ href: '/before', index: 0 });
  });

  it('lets a page that keeps a sheet open come back onto that sheet entry without closing it', async () => {
    const history = createMemoryHistory({ initialEntries: ['/page'] });
    const sheet = openSheet(history);
    await settled();
    history.push('/page?step=1');
    await settled();
    history.back();
    await settled();
    expect(sheet.requests).toBe(0);
    expect(at(history).index).toBe(1);
    history.back();
    expect(sheet.requests).toBe(1);
  });

  describe('with steps that arrive later, as in a browser', () => {
    it('waits for its own step back before it pushes for the next sheet', async () => {
      const { history, deliver, pending } = browserLike('/page');
      const first = openSheet(history);
      await settled();
      first.closed();
      await settled();
      expect(pending()).toBe(1);
      const next = openSheet(history);
      await settled();
      expect(at(history).index).toBe(1);
      deliver();
      await settled();
      expect(at(history)).toEqual({ href: '/page', index: 1 });
      history.back();
      deliver();
      expect(next.requests).toBe(1);
    });

    it('goes back onto a page pushed while its own step back was on its way', async () => {
      const { history, deliver } = browserLike('/page');
      const sheet = openSheet(history);
      await settled();
      sheet.closed();
      await settled();
      history.push('/other');
      deliver();
      await settled();
      deliver();
      await settled();
      expect(at(history)).toEqual({ href: '/other', index: 2 });
    });
  });
});
