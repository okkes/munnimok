// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TEST_DB, USER_TEST_SUB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import type { UserAppOptions } from '@/test/harness';
import { useSession } from '@/app/session';
import { readRun, startRun } from '@/application/receiptRun';
import type { Allowance } from '@/application/receiptRun';
import { readInbox } from '@/application/notifications';
import { receiptFeedId, storeFeedId } from '@/domain/feedIds';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { HlcClock } from '@/sync/hlc';
import * as api from '@/lib/api';
import { setReceiptAiChoice } from './receiptAi';

const FEED = receiptFeedId('c-run', USER_TEST_SUB);
const TOMORROW = '2026-12-11T00:00:00Z';
const LONG = { timeout: 8000 };

async function onDevice<T>(work: (store: DexieBackend, repo: Repo) => Promise<T>): Promise<T> {
  const db = new MunniDB(USER_TEST_DB);
  const store = new DexieBackend(db);
  try {
    return await work(store, new Repo(store, new HlcClock('t'), { trackOutbox: false }));
  } finally {
    db.close();
  }
}

const runNow = () => onDevice((store) => readRun(store));

/** receipts of a shop connection of the person's own, each with one line nobody answered */
const seedDue = (count: number) =>
  onDevice(async (_store, repo) => {
    await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-run', { store: 'mock-store-simple', displayName: 'Corner shop', connectedAt: '2026-09-01', status: 'ok' });
    for (let n = 1; n <= count; n++) {
      await repo.upsert('receipt', FEED, `r${n}`, { source: 'mock-store-simple', date: `2026-09-0${n}`, totalCents: 125, merchant: 'Corner shop', instanceId: 'c-run', items: [{ name: `Product ${n}`, totalCents: 125 }] });
    }
  });

const allowance = (over: Partial<Allowance> = {}): Allowance => ({ dayLeft: 20, dayBack: TOMORROW, monthLeft: 900, monthBack: '2027-01-01T00:00:00Z', cost: { currency: 'USD', perRead: 0.03 }, ...over });

interface Asked {
  receiptId: string;
  readId?: string;
  ai: boolean;
}

/** the reader answers each receipt; a lookup without it (the automatic pass) knows nothing */
function reader(asked: Asked[], answer: (body: Asked) => unknown = () => null) {
  return (body: unknown) => {
    const { lines, ...rest } = body as Asked & { lines: number[] };
    if (!rest.ai) return { state: 'ok', catalog: 'c1', lines: [], more: false, until: null, spent: false };
    asked.push(rest);
    return (
      answer(rest) ?? {
        state: 'ok',
        catalog: 'c1',
        lines: lines.map((line) => ({ line, result: 'cat', key: 'groceryDairy', offLines: null, offReceipt: false, cached: false })),
        more: false,
        until: null,
        spent: true,
      }
    );
  };
}

function open(handlers: NonNullable<UserAppOptions['api']>, path = '/connections/receipts') {
  return renderAppAsUser(path, {
    api: { 'GET /connectors/providers': () => [], 'GET /me/spaces': () => ['s-user', FEED], 'GET /receipts/allowance': () => allowance(), ...handlers },
  });
}

const textOf = (testId: string) => screen.getByTestId(testId).textContent;

async function openSheet() {
  fireEvent.click(await screen.findByTestId('receipts-categorise-all', {}, LONG));
  return screen.findByTestId('receipt-run-plan', {}, LONG);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  indexedDB.deleteDatabase(USER_TEST_DB);
  vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true, receiptAiCatalog: 'c1' });
  // the consent is the account's own: given while it is signed in
  useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB });
  setReceiptAiChoice('yes');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('every receipt in one go', () => {
  it('says what it takes before anything is read; "not now" reads nothing, "go ahead" reads them all and tells once', async () => {
    await seedDue(7);
    const asked: Asked[] = [];
    open({ 'POST /receipts/lines': reader(asked) });

    expect((await openSheet()).textContent).toBe('All of them are read now.');
    expect([textOf('receipt-run-receipts'), textOf('receipt-run-reads'), textOf('receipt-run-left')]).toEqual(['7', 'at most 7', '20']);
    expect(textOf('receipt-run-cost')).toMatch(/^at most about USD\s0\.21$/);
    fireEvent.click(screen.getByTestId('receipt-run-not-now'));
    await waitFor(async () => expect(await runNow()).toBeNull());
    expect(asked).toEqual([]);

    await openSheet();
    fireEvent.click(screen.getByTestId('receipt-run-go'));
    await waitFor(async () => expect((await onDevice(readInbox)).map((entry) => [entry.kind, entry.payload?.n])).toEqual([['receiptsRead', '7']]), LONG);
    expect(asked.map(({ receiptId }) => receiptId)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);
    expect(new Set(asked.map(({ readId }) => readId)).size).toBe(7);

    // every line has an answer now: nothing to agree to
    fireEvent.click(await screen.findByTestId('receipts-categorise-all', {}, LONG));
    await waitFor(() => expect(textOf('receipts-categorise-all')).toContain('every line has an answer'));
    expect(asked).toHaveLength(7);
  }, 30_000);

  it('with fewer reads than receipts it says how many now and from when the rest; without a price it says so', async () => {
    await seedDue(4);
    open({ 'GET /receipts/allowance': () => allowance({ dayLeft: 3, cost: null }) });
    expect((await openSheet()).textContent).toBe('3 now, the other 1 by themselves when reading is back, from 11 December.');
    expect([textOf('receipt-run-left'), textOf('receipt-run-cost')]).toEqual(['3', 'no estimate available']);
  }, 20_000);

  it('a server that cannot say how many reads are left: nothing to agree to until it can', async () => {
    await seedDue(1);
    let up = false;
    open({ 'GET /receipts/allowance': () => (up ? allowance({ dayLeft: null, monthLeft: null }) : new Response(null, { status: 503 })) });
    fireEvent.click(await screen.findByTestId('receipts-categorise-all', {}, LONG));
    await screen.findByTestId('receipt-run-unknown', {}, LONG);
    expect(screen.queryByTestId('receipt-run-go')).toBeNull();
    up = true;
    fireEvent.click(screen.getByTestId('receipt-run-retry'));
    await screen.findByTestId('receipt-run-go', {}, LONG);
    expect(textOf('receipt-run-left')).toBe('no limit');
  }, 20_000);

  it('whoever was never asked whether receipts may be sent is asked that first, in words about lines: no photo goes anywhere here', async () => {
    await seedDue(1);
    localStorage.clear();
    open({});
    fireEvent.click(await screen.findByTestId('receipts-categorise-all', {}, LONG));
    const asked = (await screen.findByTestId('receipt-ai-ask')).textContent ?? '';
    expect(asked).toContain('shop, date, lines and amounts');
    expect(asked).toContain('Claude, by Anthropic');
    expect(asked).not.toMatch(/this photo|No, don’t send photos/);
    expect(screen.queryByTestId('receipt-run-plan')).toBeNull();
    fireEvent.click(screen.getByTestId('receipt-ai-yes'));
    await screen.findByTestId('receipt-run-plan', {}, LONG);
  }, 20_000);
});

describe('a run that is under way', () => {
  /** agreed to earlier, as a closed app left it */
  const agreed = (count: number) =>
    onDevice((store) => startRun(store, { receipts: Array.from({ length: count }, (_, n) => ({ id: `r${n + 1}`, reads: 1 })), reads: count }, 's-user'));

  it('goes on at the next start, on whatever screen', async () => {
    await seedDue(6);
    await agreed(6);
    const asked: Asked[] = [];
    open({ 'POST /receipts/lines': reader(asked) }, '/settings');
    await waitFor(async () => expect(await runNow()).toBeNull(), LONG);
    expect(asked.map(({ receiptId }) => receiptId)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  }, 20_000);

  it('at the end of the day’s reads it says how far it is and from when it goes on; stop ends it', async () => {
    await seedDue(3);
    await agreed(3);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const asked: Asked[] = [];
    open({ 'POST /receipts/lines': reader(asked, ({ receiptId }) => (receiptId === 'r1' ? null : { state: 'limited', catalog: 'c1', lines: [], more: false, until, spent: false })) });

    await waitFor(() => expect(textOf('receipt-run-standing')).toContain('Today’s reads are used up.'), LONG);
    expect(textOf('receipt-run-progress')).toBe('1 of 3 done');
    expect(screen.queryByTestId('receipts-categorise-all')).toBeNull();
    fireEvent.click(screen.getByTestId('receipt-run-stop'));
    await screen.findByTestId('receipts-categorise-all', {}, LONG);
    expect(await runNow()).toBeNull();
    expect(asked).toHaveLength(2);
  }, 20_000);

  it('ends when the person no longer wants anything sent to the reader', async () => {
    await seedDue(2);
    await agreed(2);
    setReceiptAiChoice('no');
    const asked: Asked[] = [];
    open({ 'POST /receipts/lines': reader(asked) });
    await waitFor(async () => expect(await runNow()).toBeNull(), LONG);
    expect(asked).toEqual([]);
  }, 20_000);
});

it.each([
  [
    'an offline profile',
    () =>
      seedOfflineProfile(async (repo) => {
        await startRun(repo.store, { receipts: [{ id: 'r1', reads: 1 }], reads: 1 }, 's-offline');
      }),
  ],
  ['the demo', async () => ({ kind: 'demo' }) as const],
])('%s has no door to it and sends nothing, a run that came along with its data included', async (_who, who) => {
  const identity = await who();
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(api.getApiCapabilities).mockRestore();
  renderApp('/connections/receipts', { identity });
  await screen.findByTestId('receipts-global-note', {}, LONG);
  expect(screen.queryByTestId('receipts-categorise-all')).toBeNull();
  expect(screen.queryByTestId('receipt-run')).toBeNull();
  expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/receipts/'))).toEqual([]);
}, 20_000);
