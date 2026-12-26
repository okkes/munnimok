// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { HlcClock } from '@/sync/hlc';
import { receiptLinkId, storeConnLinkId } from '@/domain/feedIds';
import { MANUAL_RATES_META_KEY, RATES_META_KEY } from '@/lib/rates';
import { reportError } from '@/lib/report';
import { writeReceiptPhoto } from './receiptFiles';
import type { ReceiptRow } from '@/db/types';
import { acceptProposal, proposedFor, rejectProposal, spaceReceipts, txReceiptEntries } from './receiptLinks';
import {
  createMatchScheduler,
  includedSpaces,
  matchInputFingerprint,
  matchReceiptEverywhere,
  matchReceiptsIntoSpace,
  reevaluateSpace,
  rematchSpace,
  rematchSpaces,
  requestReceiptMatching,
} from './receiptMatching';

vi.mock('@/lib/report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/report')>()),
  reportError: vi.fn(),
}));

const SPACE = 's1';
const CONN = 'conn-ah-1';
/** each connection's receipts live in a feed of their own */
const feedOf = (connectionId: string) => `feed-${connectionId}`;
const FEED = feedOf(CONN);
const receiptIdOf = (externalId: string, connectionId = CONN) => `rcp2:ah:${connectionId}:${externalId}`;
let counter = 0;
let db: MunniDB;
let repo: Repo;
let backend: DexieBackend;

const seedTx = (id: string, merchant: string, needsReview: 0 | 1, extra: Record<string, unknown> = {}) =>
  repo.upsert('transaction', SPACE, id, {
    accountId: 'a1',
    date: '2026-07-05',
    amountCents: -2350,
    currency: 'EUR',
    merchant,
    needsReview,
    ...extra,
  });

const seedReceipt = (externalId: string, connectionId = CONN) =>
  repo.upsert('receipt', feedOf(connectionId), receiptIdOf(externalId, connectionId), {
    source: 'ah',
    date: '2026-07-05',
    totalCents: 2350,
    merchant: 'Albert Heijn',
    storeRef: `ah:${externalId}`,
    instanceId: connectionId,
  });

const feedReceipts = async () => (await backend.bySpace('receipt', FEED)).filter((r) => r.deleted === 0);

const includeFeed = (spaceId: string, instanceId: string, feedSpaceId: string, store = 'ah') =>
  repo.upsert('storeConnLink', spaceId, storeConnLinkId(spaceId, instanceId), { instanceId, store, displayName: 'Albert Heijn', feedSpaceId });

beforeEach(async () => {
  db = new MunniDB(`receipt_matching_${++counter}`);
  backend = new DexieBackend(db);
  repo = new Repo(backend, new HlcClock('dev'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'One', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('storeConn', 'feed-stores', CONN, { store: 'ah', displayName: 'Albert Heijn', connectedAt: '2026-07-01', status: 'ok' });
  await includeFeed(SPACE, CONN, FEED);
});

describe('matchReceiptsIntoSpace (#367 §5.7)', () => {
  it('a clear match on a transaction still to review is PROPOSED, never attached by itself (user rule 2026-10-05) — the review card asks', async () => {
    await seedTx('tx-ah', 'Albert Heijn', 1);
    await seedReceipt('t-100');
    const outcome = await matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts());
    expect(outcome).toEqual({ linked: 0, proposed: 1 });
    const link = await backend.get('receiptLink', receiptLinkId(SPACE, receiptIdOf('t-100')));
    expect(link).toMatchObject({ proposedTxId: 'tx-ah', auto: 0, receiptId: receiptIdOf('t-100'), feedSpaceId: FEED });
    expect(link?.txId).toBeFalsy();
    expect(await matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts())).toEqual({ linked: 0, proposed: 0 });
  });

  it('a reviewed transaction is proposed, never attached behind the human — yes attaches, no forgets it', async () => {
    await seedTx('tx-reviewed', 'Albert Heijn', 0);
    await seedReceipt('t-200');
    expect(await matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts())).toEqual({ linked: 0, proposed: 1 });
    const id = receiptLinkId(SPACE, receiptIdOf('t-200'));
    let link = (await backend.get('receiptLink', id))!;
    expect(link.proposedTxId).toBe('tx-reviewed');
    expect(link.txId).toBeFalsy();
    expect(await matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts())).toEqual({ linked: 0, proposed: 0 });

    await acceptProposal(repo, SPACE, link);
    link = (await backend.get('receiptLink', id))!;
    expect(link.txId).toBe('tx-reviewed');
    expect(link.proposedTxId).toBeFalsy();

    await repo.upsert('receiptLink', SPACE, id, { txId: null as never, proposedTxId: 'tx-reviewed' });
    await rejectProposal(repo, SPACE, (await backend.get('receiptLink', id))!);
    link = (await backend.get('receiptLink', id))!;
    expect(link.rejectedTxIds).toEqual(['tx-reviewed']);
    expect(await matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts())).toEqual({ linked: 0, proposed: 0 });
    expect((await backend.get('receiptLink', id))!.proposedTxId).toBeFalsy();
  });

  it('never asks twice about one transaction: a second receipt that fits the same row waits', async () => {
    await seedTx('tx-one', 'Albert Heijn', 1);
    await seedReceipt('t-300');
    await seedReceipt('t-301');
    const outcome = await matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts());
    expect(outcome.proposed).toBe(1);
    const links = (await backend.bySpace('receiptLink', SPACE)).filter((l) => l.proposedTxId === 'tx-one');
    expect(links).toHaveLength(1);
  });

  it('a transaction holding a receipt as one of several (user 2026-10-08) is spoken for: no other receipt is proposed for it', async () => {
    await seedTx('tx-first', 'Albert Heijn', 0, { date: '2026-07-04' });
    await seedTx('tx-held', 'Albert Heijn', 1);
    await seedReceipt('t-500');
    const sharedId = receiptIdOf('t-500');
    await repo.upsert('receiptLink', SPACE, receiptLinkId(SPACE, sharedId), {
      receiptId: sharedId,
      feedSpaceId: FEED,
      txId: 'tx-first',
      alsoTxIds: ['tx-held'],
      auto: 0,
    });
    await seedReceipt('t-501');
    expect(await matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts())).toEqual({ linked: 0, proposed: 0 });
    expect((await backend.bySpace('receiptLink', SPACE)).filter((l) => l.proposedTxId)).toHaveLength(0);
  });

  it('reevaluateSpace walks every feed the space reads and narrows to one feed', async () => {
    await seedTx('tx-a', 'Albert Heijn', 1);
    await seedReceipt('t-400');
    await seedReceipt('t-401', 'conn-other');
    await includeFeed(SPACE, 'conn-other', feedOf('conn-other'));
    expect(await reevaluateSpace(backend, repo, SPACE, feedOf('conn-other'))).toEqual({ linked: 0, proposed: 1 });
    const proposed = (await backend.bySpace('receiptLink', SPACE)).filter((l) => l.proposedTxId);
    expect(proposed.map((l) => l.feedSpaceId)).toEqual([feedOf('conn-other')]);
    expect(await includedSpaces(backend, CONN)).toEqual([SPACE]);
  });
});

describe('S6-01: an order that is no completed purchase', () => {
  const setState = (externalId: string, orderState: ReceiptRow['orderState']) => repo.upsert('receipt', FEED, receiptIdOf(externalId), { orderState });
  const match = async () => matchReceiptsIntoSpace(backend, repo, SPACE, await feedReceipts());

  it('a cancelled order is proposed to no payment; confirmed after all it is', async () => {
    await seedTx('tx-ah', 'Albert Heijn', 0);
    await seedReceipt('c-1');
    await setState('c-1', 'cancelled');
    expect(await match()).toEqual({ linked: 0, proposed: 0 });
    await setState('c-1', null);
    expect(await match()).toEqual({ linked: 0, proposed: 1 });
  });

  it.each(['pending', 'refunded', 'unknown'] as const)('an order that is %s is proposed like any receipt', async (state) => {
    await seedTx('tx-ah', 'Albert Heijn', 0);
    await seedReceipt('c-2');
    await setState('c-2', state);
    expect(await match()).toEqual({ linked: 0, proposed: 1 });
  });

  it('a match that was asked is dropped once the order is cancelled, and the payment is free for the order made instead', async () => {
    await seedTx('tx-ah', 'Albert Heijn', 0);
    await seedReceipt('c-3');
    await match();
    const asks = async () => (await spaceReceipts(backend, SPACE)).map(proposedFor);
    expect(await asks()).toEqual(['tx-ah']);

    await setState('c-3', 'cancelled');
    expect(await asks()).toEqual([undefined]);

    await seedReceipt('c-4');
    expect(await match()).toEqual({ linked: 0, proposed: 1 });
    expect((await backend.get('receiptLink', receiptLinkId(SPACE, receiptIdOf('c-4'))))?.proposedTxId).toBe('tx-ah');
  });

  it('a receipt already on a payment stays there when its order is cancelled', async () => {
    await seedTx('tx-ah', 'Albert Heijn', 0);
    await seedReceipt('c-5');
    await match();
    const id = receiptLinkId(SPACE, receiptIdOf('c-5'));
    await acceptProposal(repo, SPACE, (await backend.get('receiptLink', id))!);
    await setState('c-5', 'cancelled');
    await match();
    const [held] = await txReceiptEntries(backend, SPACE, 'tx-ah');
    expect(held.data).toMatchObject({ id: receiptIdOf('c-5'), orderState: 'cancelled' });
  });
});

describe('a receipt kept without a transaction (#567)', () => {
  const SCANS = 'feed-scans';
  const photo = async (id: string, fields: Record<string, unknown>) =>
    repo.upsert('receipt', SCANS, id, { source: 'photo', date: '2026-07-04', totalCents: 0, imageId: await writeReceiptPhoto(repo, SCANS, id, 'data:image/jpeg;base64,ZmFrZQ=='), ...fields } as never);

  beforeEach(async () => {
    // a space that includes no shop, but reads the person's scans
    await repo.upsert('space', 's2', 's2', { name: 'No shops', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await includeFeed('s2', SCANS, SCANS, 'photo');
    await repo.upsert('transaction', 's2', 'coffee', { accountId: 'a1', date: '2026-07-05', amountCents: -420, currency: 'EUR', merchant: 'Koffiebar', needsReview: 1 });
  });

  it('a scan is proposed to the payment it fits in a space that reads the scans — once it has an amount, never before', async () => {
    await photo('photo1', {});
    expect((await rematchSpaces(backend, repo)).proposed).toBe(0);

    await photo('photo1', { totalCents: 420 });
    expect((await rematchSpaces(backend, repo)).proposed).toBe(1);
    const link = await backend.get('receiptLink', receiptLinkId('s2', 'photo1'));
    expect(link).toMatchObject({ proposedTxId: 'coffee', receiptId: 'photo1', feedSpaceId: SCANS });
    expect(link?.txId ?? null).toBeNull();
    expect((await rematchSpaces(backend, repo)).proposed).toBe(0);
  });

  it('one scan against every space that reads it, and none that does not; a pass about one feed leaves the scans out; the fingerprint counts them', async () => {
    await repo.upsert('transaction', SPACE, 'coffee-s1', { accountId: 'a1', date: '2026-07-05', amountCents: -420, currency: 'EUR', merchant: 'Koffiebar', needsReview: 1 });
    const before = await matchInputFingerprint(backend);
    await photo('photo2', { totalCents: 420, merchant: 'Koffiebar Centraal' });
    expect(await matchInputFingerprint(backend)).not.toBe(before);

    expect((await reevaluateSpace(backend, repo, 's2', FEED)).proposed).toBe(0);
    const row = (await backend.get('receipt', 'photo2'))!;
    expect((await matchReceiptEverywhere(backend, repo, row)).proposed).toBe(1);
    expect((await backend.get('receiptLink', receiptLinkId('s2', 'photo2')))?.proposedTxId).toBe('coffee');
    expect(await backend.get('receiptLink', receiptLinkId(SPACE, 'photo2'))).toBeUndefined();
  });

  it('a name that fits no payment keeps the photo waiting', async () => {
    await photo('photo3', { totalCents: 420, merchant: 'Bakker Bart' });
    expect((await rematchSpaces(backend, repo)).proposed).toBe(0);
  });
});

describe('#712: a receipt in another currency', () => {
  const SCANS = 'feed-scans';
  /** £24.00 photographed abroad: at a pound of 1.25 euro it is €30.00, and a payment from €29.40 to €31.50 fits */
  const scan = (id: string, fields: Record<string, unknown> = {}) =>
    repo.upsert('receipt', SCANS, id, { source: 'photo', date: '2026-07-04', totalCents: 2400, currency: 'GBP', merchant: 'Harbour Deli', ...fields } as never);
  const pay = (id: string, amountCents: number, extra: Record<string, unknown> = {}) =>
    repo.upsert('transaction', SPACE, id, { accountId: 'a1', date: '2026-07-05', amountCents, currency: 'EUR', merchant: 'HARBOUR DELI LONDON', needsReview: 1, ...extra });
  /** the ECB fixings a device keeps, by day: units of pound per euro */
  const fixings = (days: Record<string, number>) =>
    backend.metaPut(RATES_META_KEY, { days: Object.fromEntries(Object.entries(days).map(([date, gbp]) => [date, { date, rates: { EUR: 1, GBP: gbp } }])) });
  const proposedFor = async (receiptId: string) => (await backend.get('receiptLink', receiptLinkId(SPACE, receiptId)))?.proposedTxId ?? null;

  beforeEach(() => includeFeed(SPACE, SCANS, SCANS, 'photo'));
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('is proposed to the one payment its day’s rate puts in the band — never to the payment of its bare number', async () => {
    await fixings({ '2026-07-04': 0.8 });
    await pay('bare', -2400);
    await pay('card', -3060);
    await scan('gbp1');
    expect((await rematchSpaces(backend, repo)).proposed).toBe(1);
    expect(await proposedFor('gbp1')).toBe('card');
  });

  it('two payments in the band are the person’s to tell apart; with no rate known nothing is matched', async () => {
    await fixings({ '2026-07-04': 0.8 });
    await pay('a', -3060);
    await pay('b', -3100);
    await scan('gbp2');
    expect((await rematchSpaces(backend, repo)).proposed).toBe(0);

    await scan('gbp3', { date: '2026-07-20' });
    await pay('c', -3060, { date: '2026-07-20' });
    expect((await rematchSpaces(backend, repo)).proposed).toBe(0);
    expect(await proposedFor('gbp3')).toBeNull();
  });

  it('an offline profile goes by the pair it pinned', async () => {
    await backend.metaPut(MANUAL_RATES_META_KEY, { 'GBP>EUR': 1.25 });
    await pay('card', -3060);
    await scan('gbp4');
    expect((await matchReceiptEverywhere(backend, repo, (await backend.get('receipt', 'gbp4'))!)).proposed).toBe(1);
    expect(await proposedFor('gbp4')).toBe('card');
  });

  it('a device that missed the day takes the nearest fixing before it — not one weeks old', async () => {
    await fixings({ '2026-07-17': 0.8 });
    await scan('gbp5', { date: '2026-07-20' });
    await pay('week', -3060, { date: '2026-07-21' });
    await scan('gbp6', { date: '2026-08-20' });
    await pay('later', -3060, { date: '2026-08-20' });
    expect((await rematchSpaces(backend, repo)).proposed).toBe(1);
    expect(await proposedFor('gbp5')).toBe('week');
    expect(await proposedFor('gbp6')).toBeNull();
  });

  it('a signed-in device fetches the receipt’s day before it matches', async () => {
    localStorage.setItem('munni_session', JSON.stringify({ kind: 'user', sub: 'fx-test', name: 'F', testAuth: true }));
    const fetched: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetched.push(String(url));
      return Promise.resolve(new Response(JSON.stringify({ days: [{ date: '2026-07-03', rates: { GBP: '0.8' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    await pay('card', -3060);
    await scan('gbp7');
    expect((await rematchSpaces(backend, repo)).proposed).toBe(1);
    expect(fetched.filter((url) => url.includes('/rates/range') && url.includes('currencies=GBP'))).toHaveLength(1);
    expect(await proposedFor('gbp7')).toBe('card');
  });
});

describe('the upfront pass (user 2026-10-09: proposals before the review opens)', () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('rematchSpace reads only the receipts of the feeds the space includes; rematchSpaces walks every space with one', async () => {
    await seedTx('tx-inc', 'Albert Heijn', 0);
    await seedReceipt('t-600');
    await seedReceipt('t-601', 'conn-other'); // in the feed, included nowhere yet
    expect(await rematchSpace(backend, repo, SPACE)).toEqual({ linked: 0, proposed: 1 });
    expect((await backend.bySpace('receiptLink', SPACE)).filter((l) => l.proposedTxId).map((l) => l.feedSpaceId)).toEqual([FEED]);
    await repo.upsert('space', 's2', 's2', { name: 'Two', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('transaction', 's2', 'tx-s2', { accountId: 'a2', date: '2026-07-05', amountCents: -2350, currency: 'EUR', merchant: 'Albert Heijn', needsReview: 0 });
    expect(await rematchSpace(backend, repo, 's2')).toEqual({ linked: 0, proposed: 0 });
    await includeFeed('s2', 'conn-other', feedOf('conn-other'));
    expect(await rematchSpaces(backend, repo)).toEqual({ linked: 0, proposed: 1 });
    expect((await backend.bySpace('receiptLink', 's2')).map((l) => [l.feedSpaceId, l.proposedTxId])).toEqual([[feedOf('conn-other'), 'tx-s2']]);
    expect(await rematchSpaces(backend, repo, [SPACE])).toEqual({ linked: 0, proposed: 0 });
  });

  it('the fingerprint moves with the rows the matcher reads and with the gates, never with its own proposals', async () => {
    const before = await matchInputFingerprint(backend);
    await seedTx('tx-fp', 'Albert Heijn', 1);
    const withTx = await matchInputFingerprint(backend);
    expect(withTx).not.toBe(before);
    await seedReceipt('t-700');
    const withReceipt = await matchInputFingerprint(backend);
    expect(withReceipt).not.toBe(withTx);
    expect(await rematchSpace(backend, repo, SPACE)).toEqual({ linked: 0, proposed: 1 });
    expect(await matchInputFingerprint(backend)).toBe(withReceipt);
    await repo.upsert('space', SPACE, SPACE, { historyStartDate: '2026-01-01' });
    expect(await matchInputFingerprint(backend)).not.toBe(withReceipt);
  });

  it('the scheduler folds asks into one pass at idle time, serves an ask that lands mid-pass with one more, and drops a waiting one on dispose', async () => {
    const runs: (readonly string[] | undefined)[] = [];
    let release: () => void = () => undefined;
    const scheduler = createMatchScheduler(
      async (spaceIds) => {
        runs.push(spaceIds);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      { delayMs: 5, idle: (callback) => callback() },
    );
    scheduler.request('s1');
    scheduler.request('s2');
    scheduler.request('s1');
    await sleep(25);
    expect(runs).toEqual([['s1', 's2']]);
    scheduler.request();
    scheduler.request('s9');
    await sleep(25);
    expect(runs).toHaveLength(1);
    release();
    await sleep(25);
    expect(runs).toEqual([['s1', 's2'], undefined]);
    release();
    await scheduler.settled();
    scheduler.request('s3');
    scheduler.dispose();
    await scheduler.settled();
    await sleep(25);
    expect(runs).toHaveLength(2);
    expect(() => requestReceiptMatching('s1')).not.toThrow();
  });

  it('a pass that fails is reported under its scope, and the next ask still gets a pass', async () => {
    vi.mocked(reportError).mockClear();
    const broken = new Error('pass broke');
    let calls = 0;
    const scheduler = createMatchScheduler(
      async () => {
        calls += 1;
        if (calls === 1) throw broken;
      },
      { delayMs: 5, idle: (callback) => callback(), scope: 'test-pass' },
    );
    scheduler.request('s1');
    await scheduler.settled();
    expect(reportError).toHaveBeenCalledWith('test-pass', broken);
    scheduler.request('s1');
    await scheduler.settled();
    expect(calls).toBe(2);
    expect(reportError).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });
});
