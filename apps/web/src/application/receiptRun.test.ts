// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import type { ReceiptRow } from '@/db/types';
import { DEMO_STORE_FEED_ID, demoReceiptFeedId } from './storeFeed';
import { readInbox } from './notifications';
import { CALL_LINES, categoriseReceipts, myOwnReceipts } from './receiptCategorise';
import type { AskLines, LinesReply, PassOptions } from './receiptCategorise';
import { ENTRY_TRIES, UNAVAILABLE_WAITS, goOnWithRun, outlookOf, planRun, readRun, startRun, stopRun } from './receiptRun';
import type { Allowance, RunEnv } from './receiptRun';

const AH = demoReceiptFeedId('conn-ah');
const SPACE = 'demo_space';
const NOW = '2026-12-10T09:00:00.000Z';
const TOMORROW = '2026-12-11T00:00:00Z';
const NEXT_MONTH = '2027-01-01T00:00:00Z';
const OPTIONS: PassOptions = { version: 'c1', auto: false, ai: () => true };

let store: DexieBackend;
let repo: Repo;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  localStorage.setItem('munni_session', JSON.stringify({ kind: 'demo' }));
  store = new DexieBackend(new MunniDB(`munni_run_${Math.random().toString(36).slice(2)}`));
  repo = new Repo(store, new HlcClock('run'), { trackOutbox: false });
  await repo.upsert('storeConn', DEMO_STORE_FEED_ID, 'conn-ah', { store: 'ah', displayName: 'Corner shop', connectedAt: '2026-11-01', status: 'ok' });
});

afterEach(async () => {
  vi.useRealTimers();
  await store.destroy();
  localStorage.removeItem('munni_session');
});

/** r01, r02, … each with one line nobody answered, a day apart */
async function due(count: number, lines = 1): Promise<void> {
  for (let n = 1; n <= count; n++) {
    const id = `r${String(n).padStart(2, '0')}`;
    await repo.upsert('receipt', AH, id, {
      source: 'ah',
      date: `2026-11-${String(n).padStart(2, '0')}`,
      totalCents: 100 * lines,
      merchant: 'Corner shop',
      items: Array.from({ length: lines }, (_, line) => ({ name: `Product ${n}-${line}`, totalCents: 100 })),
    });
  }
}

const reply = (over: Partial<LinesReply> = {}): LinesReply => ({ state: 'ok', catalog: 'c1', lines: [], more: false, until: null, spent: false, ...over });
const answers = (lines: readonly number[], result: 'cat' | 'failed' = 'cat'): LinesReply =>
  reply({ spent: true, lines: lines.map((line) => ({ line, result, key: result === 'cat' ? 'groceries' : null, offLines: null, offReceipt: false, cached: false })) });
const reader = () => vi.fn<AskLines>(async (_space, _id, lines) => answers(lines));
const env = (ask: AskLines, over: Partial<RunEnv> = {}): RunEnv => ({ store, repo, ask, options: OPTIONS, live: () => true, ...over });
const asked = (ask: { mock: { calls: Parameters<AskLines>[] } }): string[] => ask.mock.calls.map(([, id]) => id);
const plan = async () => planRun(repo, await myOwnReceipts(store), OPTIONS);
const agree = async (): Promise<boolean> => startRun(store, await plan(), SPACE);
const stored = async (id: string): Promise<ReceiptRow> => (await store.get('receipt', id))!;
const history = async () => (await store.bySpace('activity', SPACE)).filter((row) => row.deleted === 0).map((row) => [row.kind, row.detail]);
const later = (iso: string) => vi.setSystemTime(Date.parse(iso) + 1);

describe('what the person is told before a run', () => {
  const allowance = (over: Partial<Allowance> = {}): Allowance => ({ dayLeft: 20, dayBack: TOMORROW, monthLeft: 800, monthBack: NEXT_MONTH, cost: { currency: 'USD', perRead: 0.031 }, ...over });
  const twelve = { receipts: Array.from({ length: 12 }, (_, n) => ({ id: `r${n}`, reads: 1 })), reads: 12 };

  it('all of them now, and what that costs at most', () => {
    expect(outlookOf(twelve, allowance())).toEqual({ receipts: 12, reads: 12, left: 20, by: 'day', now: 12, later: 0, back: TOMORROW, cost: { currency: 'USD', cents: 37 } });
  });

  it('so many now and the rest when reading is back: the person’s day, or the month where less is left of that', () => {
    expect(outlookOf(twelve, allowance({ dayLeft: 5 }))).toMatchObject({ left: 5, by: 'day', now: 5, later: 7, back: TOMORROW });
    expect(outlookOf(twelve, allowance({ monthLeft: 3 }))).toMatchObject({ left: 3, by: 'month', now: 3, later: 9, back: NEXT_MONTH });
    expect(outlookOf(twelve, allowance({ dayLeft: 0 }))).toMatchObject({ left: 0, now: 0, later: 12 });
  });

  it('no limit is no limit; without a cost nothing is made up, and a tiny one never reads as free', () => {
    expect(outlookOf(twelve, allowance({ dayLeft: null, monthLeft: null, cost: null }))).toMatchObject({ left: null, now: 12, later: 0, cost: null });
    expect(outlookOf(twelve, allowance({ dayLeft: null, monthLeft: 4 }))).toMatchObject({ left: 4, by: 'month', now: 4 });
    expect(outlookOf(twelve, allowance({ cost: { currency: 'USD', perRead: 0.0001 } })).cost).toEqual({ currency: 'USD', cents: 1 });
  });

  it('counts the reads a receipt takes, and only receipts with lines to ask', async () => {
    await due(1, CALL_LINES + 1);
    await repo.upsert('receipt', AH, 'r-empty', { source: 'ah', date: '2026-11-20', totalCents: 5, items: [] });
    expect(await plan()).toEqual({ receipts: [{ id: 'r01', reads: 2 }], reads: 2 });
  });
});

describe('a run', () => {
  it('reads every receipt that was agreed, oldest first and past the five of a pass, and tells of it once', async () => {
    await due(8);
    expect(await agree()).toBe(true);
    // handed over after the person agreed: not part of it
    await repo.upsert('receipt', AH, 'r-new', { source: 'ah', date: '2026-12-09', totalCents: 100, items: [{ name: 'New', totalCents: 100 }] });
    const ask = reader();
    await goOnWithRun(env(ask));

    expect(asked(ask)).toEqual(['r01', 'r02', 'r03', 'r04', 'r05', 'r06', 'r07', 'r08']);
    expect((await stored('r08')).lineCats?.['0']).toMatchObject({ s: 'cat', k: 'groceries' });
    expect(await readRun(store)).toBeNull();
    await goOnWithRun(env(ask));
    expect((await readInbox(store)).map(({ kind, payload }) => [kind, payload?.n, payload?.total])).toEqual([['receiptsRead', '8', '8']]);
    expect(await history()).toEqual([['receiptsRead', '8']]);
  });

  it('nothing is asked before the person agreed, and nothing to ask is no run', async () => {
    const ask = reader();
    expect(await agree()).toBe(false);
    await due(2);
    await plan();
    await goOnWithRun(env(ask));
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    ['limited', TOMORROW],
    ['capped', NEXT_MONTH],
  ] as const)('%s: it keeps its place, asks nothing until reading is back, and then goes on by itself', async (state, until) => {
    await due(7);
    await agree();
    let room = 3;
    const ask = vi.fn<AskLines>(async (_space, _id, lines) => (room-- > 0 ? answers(lines) : reply({ state, until })));
    await goOnWithRun(env(ask));
    expect(await readRun(store)).toMatchObject({ total: 7, wait: { why: state, until }, left: [{ id: 'r04' }, { id: 'r05' }, { id: 'r06' }, { id: 'r07' }] });

    await goOnWithRun(env(ask));
    expect(ask).toHaveBeenCalledTimes(4);
    // the automatic pass waits for the same moment
    expect(await categoriseReceipts(store, repo, [await stored('r05')], ask, { ...OPTIONS, auto: true })).toMatchObject({ state: 'limited', until });
    expect(await readInbox(store)).toEqual([]);

    later(until);
    ask.mockImplementation(async (_space, _id, lines) => answers(lines));
    await goOnWithRun(env(ask));
    expect(asked(ask).slice(4)).toEqual(['r04', 'r05', 'r06', 'r07']);
    expect(await readRun(store)).toBeNull();
  });

  it('a second start changes nothing, and two at work never ask for one receipt twice', async () => {
    await due(6);
    expect(await agree()).toBe(true);
    const run = await readRun(store);
    expect(await agree()).toBe(false);
    expect(await readRun(store)).toEqual(run);
    const ask = reader();
    await Promise.all([goOnWithRun(env(ask)), goOnWithRun(env(ask))]);
    expect(asked(ask)).toHaveLength(6);
    expect(new Set(asked(ask)).size).toBe(6);
  });

  it('stop ends it: what has an answer keeps it, the read under way still lands, the rest is not asked', async () => {
    await due(6);
    await agree();
    const ask = vi.fn<AskLines>(async (_space, id, lines) => {
      if (id === 'r02') await stopRun(store, repo);
      return answers(lines);
    });
    await goOnWithRun(env(ask));
    expect(asked(ask)).toEqual(['r01', 'r02']);
    expect((await stored('r02')).lineCats?.['0']).toMatchObject({ s: 'cat' });
    expect(await readRun(store)).toBeNull();
    expect(await readInbox(store)).toEqual([]);
    expect(await history()).toEqual([['receiptsRead', '1']]);
    await stopRun(store, repo);
    expect(await history()).toHaveLength(1);
  });

  it('a lost connection keeps the place and the read: after a restart the same read is asked for, not a second one', async () => {
    await due(6);
    await agree();
    const ask = vi.fn<AskLines>(async (_space, id, lines) => (id === 'r03' ? null : answers(lines)));
    await goOnWithRun(env(ask));
    expect(await readRun(store)).toMatchObject({ wait: { why: 'connection', until: null }, left: [{ id: 'r03' }, { id: 'r04' }, { id: 'r05' }, { id: 'r06' }] });
    const lost = ask.mock.calls[2][4];

    // all a restart keeps is the device's database
    const again = new DexieBackend(store.db);
    const next = reader();
    await goOnWithRun(env(next, { store: again }));
    expect(asked(next)).toEqual(['r03', 'r04', 'r05', 'r06']);
    expect(next.mock.calls[0][4]).toBe(lost);
    expect(new Set(next.mock.calls.map((call) => call[4])).size).toBe(4);
  });

  it('whoever drives it goes away: it ends after the read under way and goes on where it stood', async () => {
    await due(4);
    await agree();
    const ask = reader();
    await goOnWithRun(env(ask, { live: () => ask.mock.calls.length < 2 }));
    expect(asked(ask)).toEqual(['r01', 'r02']);
    await goOnWithRun(env(ask));
    expect(asked(ask)).toEqual(['r01', 'r02', 'r03', 'r04']);
  });

  it('a reader that gives nothing is left alone for a while, longer the second time; a paid read is not made again', async () => {
    await due(3);
    await agree();
    // the first was paid for and unusable, the others found the provider away
    const ask = vi.fn<AskLines>(async (_space, id, lines) => ({ ...answers(lines, 'failed'), state: 'unavailable', spent: id === 'r01' }));
    await goOnWithRun(env(ask));
    const wait = (n: number) => new Date(Date.now() + UNAVAILABLE_WAITS[n]).toISOString();
    expect(await readRun(store)).toMatchObject({ reads: 2, left: [{ id: 'r02' }, { id: 'r03' }], wait: { why: 'unavailable', until: wait(0) } });
    await goOnWithRun(env(ask));
    expect(ask).toHaveBeenCalledTimes(1);

    later(wait(0));
    await goOnWithRun(env(ask));
    // the one that got nothing goes behind the other
    expect(await readRun(store)).toMatchObject({ reads: 2, left: [{ id: 'r03' }, { id: 'r02', tries: 1 }], wait: { until: wait(1) } });
    later(wait(1));
    await goOnWithRun(env(reader()));
    expect(await readRun(store)).toBeNull();
    expect((await readInbox(store))[0].payload).toMatchObject({ n: '2', total: '3' });
  });

  it('a line that failed is not asked again in the same run, and never more reads than were agreed', async () => {
    await due(2, CALL_LINES + 3);
    await agree();
    const ask = vi.fn<AskLines>(async (_space, _id, lines) => answers(lines, 'failed'));
    await goOnWithRun(env(ask));
    expect(ask.mock.calls.map(([, id, lines]) => [id, lines[0], lines.length])).toEqual([
      ['r01', 0, CALL_LINES],
      ['r01', CALL_LINES, 3],
      ['r02', 0, CALL_LINES],
      ['r02', CALL_LINES, 3],
    ]);
    expect((await readInbox(store))[0].payload).toMatchObject({ n: '0', total: '2' });
    expect(await history()).toEqual([]);
  });

  it('a receipt answered elsewhere meanwhile or deleted costs nothing; one the server does not hold is let go after a few tries', async () => {
    await due(4);
    await agree();
    await categoriseReceipts(store, repo, [await stored('r01')], reader(), OPTIONS);
    await repo.remove('receipt', AH, 'r02');
    const ask = vi.fn<AskLines>(async (_space, id, lines) => (id === 'r03' ? 'missing' : answers(lines)));
    await goOnWithRun(env(ask));
    expect(asked(ask)).toEqual(['r03', 'r04']);
    expect(await readRun(store)).toMatchObject({ wait: { why: 'connection' }, left: [{ id: 'r03', tries: 1 }] });
    for (let n = 1; n < ENTRY_TRIES; n++) await goOnWithRun(env(ask));
    expect(asked(ask).filter((id) => id === 'r03')).toHaveLength(ENTRY_TRIES);
    expect(await readRun(store)).toBeNull();
  });
});
