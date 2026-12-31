// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { HlcClock } from '@/sync/hlc';
import { storeConnLinkId } from '@/domain/feedIds';
import { autoFillSpace } from '@/application/autoFill';
import { readInbox } from '@/application/notifications';
import { prepareReviewSuggestions } from '@/application/reviewSuggestions';
import { demoReceiptFeedId } from '@/application/storeFeed';
import { NO_INGEST, catalogueOf, manifestOf } from '@/test/connectorFixtures';
import { ConnectorError, connectorApi } from './api';
import { keepBundle, readBundle } from './bundles';
import { MAX_OLDER_PASSES, handOverCustody, nextBackfill, noteSignInFailure, settleQuestion, syncConnection, syncTuning } from './connectorSync';
import { activityLine } from './ConnectionReceiptsScreen';
import { publishConnectorFrame, resetConnectorFrames, subscribeConnectorFrames } from './events';
import { sayAllStored } from './signInStored';
import { useSyncActivity } from './syncActivity';
import { logEntries } from './syncText';
import type { BindingView, ErrorEnvelope, JobView } from './types';

const SPACE = 's1';
const CONN = 'conn-1';
const PROVIDER = 'mock-store-simple';
let counter = 0;
let db: MunniDB;
let repo: Repo;
let backend: DexieBackend;

const envelope = (code: string, extra: Partial<ErrorEnvelope> = {}): ErrorEnvelope => ({
  code,
  retriable: false,
  userAction: 'none',
  messageKey: `connect.error.${code}`,
  ...extra,
});

const job = (fields: Partial<JobView>): JobView => ({ jobId: 'job_1', sessionId: 'ses_1', state: 'running', complete: false, ...fields });

beforeEach(async () => {
  db = new MunniDB(`connector_sync_${++counter}`);
  backend = new DexieBackend(db);
  repo = new Repo(backend, new HlcClock('dev'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'One', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('storeConn', 'feed', CONN, { store: PROVIDER, displayName: 'Mock', connectedAt: '2026-09-01', status: 'ok' });
  await repo.upsert('storeConnLink', SPACE, storeConnLinkId(SPACE, CONN), { instanceId: CONN, store: PROVIDER, displayName: 'Mock' });
  await backend.connectorConnPut({ id: CONN, provider: PROVIDER, bundle: 'sb_v1.old', sessionId: 'ses_1', state: 'active', refreshedAt: '2026-09-01T00:00:00Z' });
});

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  resetConnectorFrames();
});

describe('syncConnection — one pass through the relay', () => {
  it('a settled sync keeps the rotated bundle, marks the connection synced and counts what landed', async () => {
    vi.spyOn(connectorApi, 'sync').mockResolvedValue({
      accepted: false,
      outcome: { sessionId: 'ses_1', state: 'active', ingested: { ...NO_INGEST, records: 2, receipts: 2 }, session: { bundle: 'sb_v1.new', rotated: true } },
    });
    const report = await syncConnection(backend, repo, CONN);
    expect(report).toMatchObject({ status: 'ok', added: 2, linked: 0, proposed: 0 });
    expect(connectorApi.sync).toHaveBeenCalledWith(PROVIDER, { connectionId: CONN, bundle: 'sb_v1.old', since: undefined });
    expect(await readBundle(backend, CONN)).toBe('sb_v1.new');
    const row = (await backend.connectorConnGet(CONN))!;
    expect(row.state).toBe('active');
    expect(row.lastSyncAt).toBeTruthy();
    expect(row.lastError).toBeUndefined();
  });

  it("a bank's sync re-reads every space with a shop against the shop's receipts (user 2026-10-09: proposals before the review)", async () => {
    await repo.upsert('storeConn', 'feed', 'conn-ah', { store: 'ah', kind: 'store', displayName: 'Albert Heijn', connectedAt: '2026-09-01', status: 'ok' });
    await repo.upsert('storeConnLink', SPACE, storeConnLinkId(SPACE, 'conn-ah'), { instanceId: 'conn-ah', store: 'ah', displayName: 'Albert Heijn', feedSpaceId: 'feed-ah' });
    await repo.upsert('receipt', 'feed-ah', 'rcp2:ah:conn-ah:1', { source: 'ah', instanceId: 'conn-ah', date: '2026-07-05', totalCents: 2350, merchant: 'Albert Heijn', storeRef: 'ah:1' });
    await repo.upsert('transaction', SPACE, 'tx-ah', { accountId: 'a1', date: '2026-07-05', amountCents: -2350, currency: 'EUR', merchant: 'Albert Heijn', needsReview: 0 });
    // the bank is included nowhere (its accounts attach, its connection does not): the pass walks the spaces with a shop
    await repo.upsert('storeConn', 'feed', 'conn-bank', { store: 'mock-bank', kind: 'bank', displayName: 'Mock bank', connectedAt: '2026-09-01', status: 'ok' });
    await backend.connectorConnPut({ id: 'conn-bank', provider: 'mock-bank', bundle: 'sb_v1.bank', sessionId: 'ses_b', state: 'active', refreshedAt: '2026-09-01T00:00:00Z' });
    vi.spyOn(connectorApi, 'sync').mockResolvedValue({
      accepted: false,
      outcome: { sessionId: 'ses_b', state: 'active', ingested: { ...NO_INGEST, records: 3, transactions: 3 } },
    });
    const report = await syncConnection(backend, repo, 'conn-bank');
    expect(report).toMatchObject({ status: 'ok', transactions: 3, proposed: 1 });
    expect((await backend.bySpace('receiptLink', SPACE)).find((l) => l.proposedTxId === 'tx-ah')?.feedSpaceId).toBe('feed-ah');
  });

  it('a shop’s sync matches the receipts of that shop’s own feed, in every space that reads it (#648)', async () => {
    localStorage.setItem('munni_session', JSON.stringify({ kind: 'demo' }));
    try {
      const ownFeed = demoReceiptFeedId(CONN);
      await repo.upsert('storeConnLink', SPACE, storeConnLinkId(SPACE, CONN), { feedSpaceId: ownFeed });
      await repo.upsert('storeConnLink', SPACE, storeConnLinkId(SPACE, 'conn-ah'), { instanceId: 'conn-ah', store: 'ah', displayName: 'Albert Heijn', feedSpaceId: 'feed-ah' });
      // each receipt fits a payment of its own: only the synced shop's is asked about
      const payment = { accountId: 'a1', date: '2026-07-05', currency: 'EUR', merchant: 'Albert Heijn', needsReview: 0 as const };
      await repo.upsert('receipt', ownFeed, 'rcp2:mock:conn-1:1', { date: '2026-07-05', totalCents: 2350, merchant: 'Albert Heijn', source: PROVIDER, instanceId: CONN });
      await repo.upsert('receipt', 'feed-ah', 'rcp2:ah:conn-ah:1', { date: '2026-07-05', totalCents: 1100, merchant: 'Albert Heijn', source: 'ah', instanceId: 'conn-ah' });
      await repo.upsert('transaction', SPACE, 'tx-1', { ...payment, amountCents: -2350 });
      await repo.upsert('transaction', SPACE, 'tx-2', { ...payment, amountCents: -1100 });
      vi.spyOn(connectorApi, 'sync').mockResolvedValue({
        accepted: false,
        outcome: { sessionId: 'ses_1', state: 'active', ingested: { ...NO_INGEST, records: 1, receipts: 1 } },
      });
      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', proposed: 1 });
      expect((await backend.bySpace('receiptLink', SPACE)).map((l) => l.feedSpaceId)).toEqual([ownFeed]);
    } finally {
      localStorage.removeItem('munni_session');
    }
  });

  it('a shop’s first fetch matches its receipts while the server still brings the older ones in, and the device asks for none of those', async () => {
    localStorage.setItem('munni_session', JSON.stringify({ kind: 'demo' }));
    try {
      const feed = demoReceiptFeedId(CONN);
      await repo.upsert('storeConnLink', SPACE, storeConnLinkId(SPACE, CONN), { feedSpaceId: feed });
      await repo.upsert('receipt', feed, 'rcp2:mock:conn-1:1', { date: '2026-07-05', totalCents: 2350, merchant: 'Mock', source: PROVIDER, instanceId: CONN });
      await repo.upsert('transaction', SPACE, 'tx-1', { accountId: 'a1', date: '2026-07-05', amountCents: -2350, currency: 'EUR', merchant: 'Mock', needsReview: 1 });
      const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue({
        accepted: false,
        outcome: { sessionId: 'ses_1', state: 'active', ingested: { ...NO_INGEST, records: 1, receipts: 1 }, complete: true, history: { state: 'filling', until: '2026-06-28' } },
      });

      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', added: 1, proposed: 1, olderPending: false });

      expect(sync).toHaveBeenCalledTimes(1);
      expect((await backend.connectorConnGet(CONN))?.backfill).toBeUndefined();
      // the pass that fills waiting payments takes it from there, long before the older receipts are in
      await prepareReviewSuggestions(backend, [SPACE]);
      expect(await autoFillSpace(backend, repo.upkeep(), SPACE)).toBeGreaterThan(0);
      expect((await backend.bySpace('receiptLink', SPACE)).map((l) => l.txId)).toEqual(['tx-1']);
    } finally {
      localStorage.removeItem('munni_session');
    }
  });

  it('a dead session drops the bundle and asks for a sign-in; a budget refusal asks for patience', async () => {
    vi.spyOn(connectorApi, 'sync').mockRejectedValueOnce(new ConnectorError(401, envelope('session_expired', { userAction: 'reauth' })));
    const refused = await syncConnection(backend, repo, CONN);
    expect(refused.status).toBe('signin');
    expect(await readBundle(backend, CONN)).toBeUndefined();
    expect((await backend.connectorConnGet(CONN))?.state).toBe('needs_reauth');
    expect((await backend.connectorConnGet(CONN))?.lastError?.code).toBe('session_expired');

    expect((await syncConnection(backend, repo, CONN)).status).toBe('signin');

    await backend.connectorConnPut({ id: CONN, provider: PROVIDER, bundle: 'sb_v1.b', sessionId: 'ses_1', state: 'active', refreshedAt: '2026-09-01T00:00:00Z' });
    vi.spyOn(connectorApi, 'sync').mockRejectedValueOnce(new ConnectorError(429, envelope('rate_limited', { retriable: true, userAction: 'wait', retryAfterSeconds: 900 })));
    const waited = await syncConnection(backend, repo, CONN);
    expect(waited).toMatchObject({ status: 'wait', retryAfterSeconds: 900 });
    expect((await backend.connectorConnGet(CONN))?.state).toBe('active');
  });

  describe('the custody of a renewed sign-in', () => {
    const renewed = (number: number) => ({
      accepted: false as const,
      outcome: { sessionId: 'ses_1', state: 'active' as const, ingested: NO_INGEST, session: { bundle: `sb_v1.${number}`, number, rotated: true } },
    });

    it('is said to be stored after the store has written, and only for what is held', async () => {
      vi.spyOn(connectorApi, 'sync').mockResolvedValue(renewed(4));
      const heldThen: (string | undefined)[] = [];
      const stored = vi.spyOn(connectorApi, 'stored').mockImplementation(async () => {
        heldThen.push(await readBundle(backend, CONN));
      });

      await syncConnection(backend, repo, CONN);

      expect(stored.mock.calls).toEqual([[PROVIDER, 'ses_1', 4]]);
      expect(heldThen).toEqual(['sb_v1.4']);
      expect((await backend.connectorConnGet(CONN))?.bundleUnsaid).toBeUndefined();
    });

    it('a sync asked for while "stored" is still being said is a sync of its own', async () => {
      const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue(renewed(4));
      let said: () => void = () => {};
      const saying = new Promise<void>((resolve) => {
        said = resolve;
      });
      const stored = vi.spyOn(connectorApi, 'stored').mockImplementationOnce(() => saying).mockResolvedValue();

      const first = syncConnection(backend, repo, CONN);
      await vi.waitFor(() => expect(stored).toHaveBeenCalledTimes(1));
      // the fetch is over and its row is free again: this ask is not answered with the sync before it
      const second = syncConnection(backend, repo, CONN);
      await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
      said();

      expect((await first).status).toBe('ok');
      expect((await second).status).toBe('ok');
      expect((await backend.connectorConnGet(CONN))?.bundleUnsaid).toBeUndefined();
    });

    it('a store that refuses it says nothing, so the connector keeps its copy', async () => {
      vi.spyOn(connectorApi, 'sync').mockResolvedValue(renewed(4));
      const stored = vi.spyOn(connectorApi, 'stored').mockResolvedValue();
      const refusing = { getItem: () => null, removeItem: () => undefined, clear: () => undefined, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
      vi.stubGlobal('sessionStorage', refusing);
      try {
        expect((await syncConnection(backend, repo, CONN)).status).toBe('error');
      } finally {
        vi.unstubAllGlobals();
      }
      expect(stored).not.toHaveBeenCalled();
      // what it held before is still there for the next sync, which is run on the waiting one
      expect(await readBundle(backend, CONN)).toBe('sb_v1.old');
      expect((await backend.connectorConnGet(CONN))?.state).toBe('active');
    });

    it('unheard, or cut off by an app that closed, it is said the next time', async () => {
      vi.spyOn(connectorApi, 'sync').mockResolvedValue(renewed(4));
      const stored = vi.spyOn(connectorApi, 'stored').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue();
      expect((await syncConnection(backend, repo, CONN)).status).toBe('ok');
      expect((await backend.connectorConnGet(CONN))?.bundleUnsaid).toBe(true);

      await sayAllStored(backend);
      await sayAllStored(backend);

      expect(stored).toHaveBeenCalledTimes(2);
      expect((await backend.connectorConnGet(CONN))?.bundleUnsaid).toBeUndefined();
    });

    it('a session the connector no longer has is owed nothing', async () => {
      await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, bundleNumber: 4, bundleUnsaid: true });
      const stored = vi.spyOn(connectorApi, 'stored').mockRejectedValue(new ConnectorError(400, envelope('unsupported_resource')));
      await sayAllStored(backend);
      await sayAllStored(backend);
      expect(stored).toHaveBeenCalledTimes(1);
    });

    it('a refusal of a sign-in that was replaced meanwhile is tried once more with the newer one, and only once', async () => {
      const sync = vi.spyOn(connectorApi, 'sync').mockImplementation(async (_provider, body) => {
        if (body.bundle === 'sb_v1.old') await keepBundle(backend, CONN, { bundle: 'sb_v1.9', number: 9 });
        throw new ConnectorError(401, envelope('session_expired', { userAction: 'reauth' }));
      });
      vi.spyOn(connectorApi, 'stored').mockResolvedValue();

      expect((await syncConnection(backend, repo, CONN)).status).toBe('signin');

      expect(sync.mock.calls.map(([, body]) => body.bundle)).toEqual(['sb_v1.old', 'sb_v1.9']);
      expect(await readBundle(backend, CONN)).toBeUndefined();
    });

    it('a job refused with an older sign-in is not resumed again by the try with the newer one', async () => {
      await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, pendingJob: { jobId: 'job_1', startedAt: '2026-09-01T00:00:00Z' } });
      vi.spyOn(connectorApi, 'job').mockImplementation(async () => {
        await keepBundle(backend, CONN, { bundle: 'sb_v1.9', number: 9 });
        return job({ state: 'failed', error: envelope('session_expired') });
      });
      const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue(renewed(10));
      vi.spyOn(connectorApi, 'stored').mockResolvedValue();

      expect((await syncConnection(backend, repo, CONN)).status).toBe('ok');

      expect(sync.mock.calls.map(([, body]) => body.bundle)).toEqual(['sb_v1.9']);
      expect(await readBundle(backend, CONN)).toBe('sb_v1.10');
    });
  });

  it('#640: a sync that failed lands in the bell, once per failure and day — a pause the party asked for and a session that ended do not', async () => {
    vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(502, envelope('provider_changed')));
    expect((await syncConnection(backend, repo, CONN)).status).toBe('error');
    await syncConnection(backend, repo, CONN);
    const inbox = await readInbox(backend);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: 'syncFailed', payload: { name: 'Mock', code: 'provider_changed', hub: 'connections', connectionId: CONN } });
    // the session is not the failure's: nothing asks for a sign-in
    expect((await backend.connectorConnGet(CONN))?.state).toBe('active');

    vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(429, envelope('rate_limited', { retriable: true, userAction: 'wait', retryAfterSeconds: 900 })));
    await syncConnection(backend, repo, CONN);
    expect(await readInbox(backend)).toHaveLength(1);

    // ING ends its session after every sync: the card asks for the sign-in, the bell stays quiet
    vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(401, envelope('session_expired', { userAction: 'reauth' })));
    expect((await syncConnection(backend, repo, CONN)).status).toBe('signin');
    expect(await readInbox(backend)).toHaveLength(1);
  });

  it("what munni's own side broke off is no failure of the party's: no bell, no sign-in asked, and the row says whose it was", async () => {
    for (const code of ['munni_unavailable', 'internal']) {
      vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(503, envelope(code, { retriable: true, userAction: 'wait' })));
      expect((await syncConnection(backend, repo, CONN)).status).toBe('error');
      expect(await backend.connectorConnGet(CONN)).toMatchObject({ state: 'active', lastError: { code } });
    }
    expect(await readInbox(backend)).toHaveLength(0);
    expect(await readBundle(backend, CONN)).toBeTruthy();
  });

  it("munni's own limit (a bare 429 with Retry-After) is a pause to wait out like a party's: no failure in the bell, the session untouched", async () => {
    localStorage.setItem('munni_session', JSON.stringify({ kind: 'user', sub: 'paced-user', testAuth: true }));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '10' } }));
    try {
      const waited = await syncConnection(backend, repo, CONN);

      expect(waited).toMatchObject({ status: 'wait', retryAfterSeconds: 10 });
      expect(waited.error).toMatchObject({ code: 'rate_limited', userAction: 'wait' });
      expect(await readInbox(backend)).toHaveLength(0);
      expect((await backend.connectorConnGet(CONN))?.state).toBe('active');
      expect(await readBundle(backend, CONN)).toBe('sb_v1.old');
    } finally {
      localStorage.removeItem('munni_session');
    }
  });

  it('a fetch that became a job is followed to its end and collected — the poll keeps a rotated bundle', async () => {
    vi.spyOn(connectorApi, 'sync').mockResolvedValue({ accepted: true, job: job({ state: 'running' }) });
    vi.spyOn(connectorApi, 'job').mockResolvedValue(job({ state: 'succeeded', complete: true, session: { bundle: 'sb_v1.rotated', rotated: true } }));
    const collect = vi.spyOn(connectorApi, 'collect').mockResolvedValue({ running: false, job: job({ state: 'succeeded', complete: true, ingested: { ...NO_INGEST, receipts: 1 } }) });
    // the stream says "something moved" the moment the follow subscribes — no poll wait
    const publishSoon = setInterval(() => publishConnectorFrame({ kind: 'connector', provider: PROVIDER, sessionId: 'ses_1', jobId: 'job_1', state: 'succeeded' }), 20);
    try {
      const report = await syncConnection(backend, repo, CONN);
      expect(report).toMatchObject({ status: 'ok', added: 1 });
    } finally {
      clearInterval(publishSoon);
    }
    // the collect carries the sync's window too (none here: the row was never synced)
    expect(collect).toHaveBeenCalledWith(PROVIDER, 'job_1', 'sb_v1.rotated', undefined, undefined);
    expect(await readBundle(backend, CONN)).toBe('sb_v1.rotated');
  });

  it('a collect that answers 202 is the next resource’s job: followed and collected in turn, until the walk is done', async () => {
    vi.spyOn(connectorApi, 'sync').mockResolvedValue({ accepted: true, job: job({ state: 'running' }) });
    vi.spyOn(connectorApi, 'job')
      .mockResolvedValueOnce(job({ state: 'succeeded', complete: true }))
      .mockResolvedValue(job({ jobId: 'job_2', state: 'succeeded', complete: true }));
    const collect = vi.spyOn(connectorApi, 'collect')
      .mockResolvedValueOnce({ running: true, job: job({ jobId: 'job_2', state: 'running', ingested: { ...NO_INGEST, accounts: 1 } }) })
      .mockResolvedValue({ running: false, job: job({ jobId: 'job_2', state: 'succeeded', complete: true, ingested: { ...NO_INGEST, accounts: 1, transactions: 3 } }) });
    const publishSoon = setInterval(() => {
      publishConnectorFrame({ kind: 'connector', provider: PROVIDER, sessionId: 'ses_1', jobId: 'job_1', state: 'succeeded' });
      publishConnectorFrame({ kind: 'connector', provider: PROVIDER, sessionId: 'ses_1', jobId: 'job_2', state: 'succeeded' });
    }, 20);
    try {
      const report = await syncConnection(backend, repo, CONN);
      expect(report).toMatchObject({ status: 'ok', accounts: 1, transactions: 3 });
    } finally {
      clearInterval(publishSoon);
    }
    expect(collect.mock.calls.map((c) => c[1])).toEqual(['job_1', 'job_2']);
  });

  it('a question mid-fetch is answered through the caller, or left for the hub when nobody is there', async () => {
    const asking = job({ state: 'awaiting_input', challenge: { id: 'ch_1', type: 'mfa_code', answerKind: 'text', expiresAt: '2030-01-01T00:00:00Z' } });
    vi.spyOn(connectorApi, 'sync').mockResolvedValue({ accepted: true, job: asking });
    const answer = vi.spyOn(connectorApi, 'answerJob').mockResolvedValue(job({ state: 'succeeded', complete: true }));
    vi.spyOn(connectorApi, 'collect').mockResolvedValue({ running: false, job: job({ state: 'succeeded', complete: true, ingested: NO_INGEST }) });

    const report = await syncConnection(backend, repo, CONN, { onChallenge: async () => '123456' });
    expect(report.status).toBe('ok');
    expect(answer).toHaveBeenCalledWith(PROVIDER, 'job_1', 'ch_1', '123456');

    const unattended = await syncConnection(backend, repo, CONN);
    expect(unattended).toMatchObject({ status: 'asking', jobId: 'job_1' });
  });

  it('a job that failed speaks the connector envelope', async () => {
    vi.spyOn(connectorApi, 'sync').mockResolvedValue({
      accepted: true,
      job: job({ state: 'failed', complete: true, error: envelope('blocked_by_provider', { userAction: 'wait' }) }),
    });
    const report = await syncConnection(backend, repo, CONN);
    expect(report).toMatchObject({ status: 'blocked' });
    expect((await backend.connectorConnGet(CONN))?.state).toBe('blocked');
  });

  it('prod 2026-10-06: a job accepted earlier is remembered on the row and resumed before any new fetch — gone, it is let go', async () => {
    const pace = { ...syncTuning };
    Object.assign(syncTuning, { pollMs: 1, pollMisses: 2 });
    try {
      vi.spyOn(connectorApi, 'sync').mockResolvedValue({ accepted: true, job: job({ state: 'running' }) });
      vi.spyOn(connectorApi, 'job').mockRejectedValue(new TypeError('the phone slept'));
      await expect(syncConnection(backend, repo, CONN)).rejects.toThrow(/stopped answering/);
    } finally {
      Object.assign(syncTuning, pace);
    }
    expect((await backend.connectorConnGet(CONN))?.pendingJob).toMatchObject({ jobId: 'job_1' });

    const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue({ accepted: true, job: job({ jobId: 'job_2', state: 'running' }) });
    sync.mockClear();
    vi.spyOn(connectorApi, 'job').mockResolvedValue(job({ state: 'succeeded', complete: true }));
    const collect = vi.spyOn(connectorApi, 'collect').mockResolvedValue({ running: false, job: job({ state: 'succeeded', complete: true, ingested: { ...NO_INGEST, receipts: 3 } }) });
    const report = await syncConnection(backend, repo, CONN);
    expect(report).toMatchObject({ status: 'ok', added: 3 });
    expect(sync).not.toHaveBeenCalled();
    expect(collect).toHaveBeenCalledWith(PROVIDER, 'job_1', 'sb_v1.old', undefined, undefined);
    expect((await backend.connectorConnGet(CONN))?.pendingJob).toBeUndefined();

    await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, pendingJob: { jobId: 'job_gone', startedAt: '2026-10-05T00:00:00Z' } });
    vi.spyOn(connectorApi, 'job').mockRejectedValue(new ConnectorError(404, envelope('unsupported_resource')));
    sync.mockClear();
    sync.mockResolvedValue({ accepted: false, outcome: { sessionId: 'ses_1', state: 'active', ingested: { ...NO_INGEST } } });
    expect((await syncConnection(backend, repo, CONN)).status).toBe('ok');
    expect(sync).toHaveBeenCalledTimes(1);
    expect((await backend.connectorConnGet(CONN))?.pendingJob).toBeUndefined();
  }, 15_000);

  it('a look at a run that a stalled server answers "later" is a miss, not the end of the run', async () => {
    const pace = { ...syncTuning };
    Object.assign(syncTuning, { pollMs: 1, pollMisses: 3 });
    try {
      vi.spyOn(connectorApi, 'sync').mockResolvedValue({ accepted: true, job: job({ state: 'running' }) });
      vi.spyOn(connectorApi, 'job')
        .mockRejectedValueOnce(new ConnectorError(503, envelope('provider_unavailable')))
        .mockResolvedValue(job({ state: 'succeeded', complete: true }));
      vi.spyOn(connectorApi, 'collect').mockResolvedValue({ running: false, job: job({ state: 'succeeded', complete: true, ingested: { ...NO_INGEST, receipts: 2 } }) });
      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', added: 2 });
    } finally {
      Object.assign(syncTuning, pace);
    }
  });

  it('one sync per connection at a time: a second ask joins the one running', async () => {
    let release: (answer: Awaited<ReturnType<typeof connectorApi.sync>>) => void = () => {};
    const gate = new Promise<Awaited<ReturnType<typeof connectorApi.sync>>>((resolve) => {
      release = resolve;
    });
    const sync = vi.spyOn(connectorApi, 'sync').mockImplementation(() => gate);
    const first = syncConnection(backend, repo, CONN);
    const second = syncConnection(backend, repo, CONN);
    expect(second).toBe(first);
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    release({ accepted: false, outcome: { sessionId: 'ses_1', state: 'active', ingested: { ...NO_INGEST, records: 1, receipts: 1 } } });
    expect((await first).added).toBe(1);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('#441 L1: a failed job that left a picture puts the question on the row — or answers it where the person said "always"', async () => {
    vi.spyOn(connectorApi, 'sync').mockResolvedValue({
      accepted: true,
      job: job({ state: 'failed', complete: true, error: envelope('provider_changed'), artifactsJobId: 'job_1' }),
    });
    await syncConnection(backend, repo, CONN);
    expect((await backend.connectorConnGet(CONN))?.lastError?.artifactsJobId).toBe('job_1');

    await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, reportFailures: true });
    const share = vi.spyOn(connectorApi, 'shareArtifacts').mockResolvedValue();
    await syncConnection(backend, repo, CONN);
    expect(share).toHaveBeenCalledWith(PROVIDER, 'job_1');
    expect((await backend.connectorConnGet(CONN))?.lastError?.artifactsJobId).toBeUndefined();
  });

  it('user 2026-10-07: a sign-in that failed in the sheet leaves its question on the row — shared at once where the person said "always"; a connection without a row keeps it in the sheet', async () => {
    const failure = envelope('provider_changed');
    expect(await noteSignInFailure(backend, 'conn-new', failure, 'job_n')).toBe('none');
    expect(await noteSignInFailure(backend, CONN, failure, 'job_1')).toBe('asked');
    expect((await backend.connectorConnGet(CONN))?.lastError).toMatchObject({ code: 'provider_changed', artifactsJobId: 'job_1' });
    await settleQuestion(backend, CONN, 'job_1');
    const settled = (await backend.connectorConnGet(CONN))?.lastError;
    expect(settled?.code).toBe('provider_changed');
    expect(settled?.artifactsJobId).toBeUndefined();

    await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, reportFailures: true });
    const share = vi.spyOn(connectorApi, 'shareArtifacts').mockResolvedValue();
    expect(await noteSignInFailure(backend, CONN, failure, 'job_2')).toBe('shared');
    expect(share).toHaveBeenCalledWith(PROVIDER, 'job_2');
    expect((await backend.connectorConnGet(CONN))?.lastError?.artifactsJobId).toBeUndefined();
    expect(await noteSignInFailure(backend, CONN, failure)).toBe('none');
    expect(share).toHaveBeenCalledTimes(1);
  });
});

describe('#460 — older history after a partial pass', () => {
  const outcome = (fields: { transactions?: number; receipts?: number; complete: boolean; oldest?: string }) => ({
    accepted: false as const,
    outcome: {
      sessionId: 'ses_1',
      state: 'active' as const,
      ingested: { ...NO_INGEST, transactions: fields.transactions ?? 0, receipts: fields.receipts ?? 0 },
      complete: fields.complete,
      ...(fields.oldest ? { oldest: fields.oldest } : {}),
    },
  });

  it('goes on to older history right away, pass after pass, the hub line following how far back it reached', async () => {
    const reached: (string | undefined)[] = [];
    const sync = vi.spyOn(connectorApi, 'sync').mockImplementation(async () => {
      reached.push(useSyncActivity.getState().activity[CONN]?.older);
      switch (sync.mock.calls.length) {
        case 1:
          return outcome({ transactions: 200, complete: false, oldest: '2026-03-10' });
        case 2:
          return outcome({ transactions: 200, complete: false, oldest: '2025-11-02' });
        default:
          return outcome({ transactions: 40, complete: true });
      }
    });

    const report = await syncConnection(backend, repo, CONN);

    expect(sync.mock.calls.map((c) => c[1])).toEqual([
      { connectionId: CONN, bundle: 'sb_v1.old', since: undefined },
      // the frontier day is asked again: a pass's cap can cut a day in half
      { connectionId: CONN, bundle: 'sb_v1.old', since: undefined, until: '2026-03-10' },
      { connectionId: CONN, bundle: 'sb_v1.old', since: undefined, until: '2025-11-02' },
    ]);
    expect(reached).toEqual([undefined, '2026-03-10', '2025-11-02']);
    expect(report).toMatchObject({ status: 'ok', transactions: 440, partial: false, olderPending: false });
    expect((await backend.connectorConnGet(CONN))?.backfill).toBeUndefined();
  });

  it('a regular sync that comes back partial reaches down to its own since, never past it', async () => {
    await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, lastSyncAt: '2026-11-01T10:00:00Z' });
    const sync = vi.spyOn(connectorApi, 'sync')
      .mockResolvedValueOnce(outcome({ receipts: 2000, complete: false, oldest: '2026-11-04' }))
      .mockResolvedValue(outcome({ receipts: 12, complete: true }));

    await syncConnection(backend, repo, CONN);

    expect(sync.mock.calls[1][1]).toEqual({ connectionId: CONN, bundle: 'sb_v1.old', since: '2026-10-31', until: '2026-11-04' });
  });

  it('a refusal mid-way leaves the rest on the row, and the next sync goes on with it', async () => {
    const sync = vi.spyOn(connectorApi, 'sync')
      .mockResolvedValueOnce(outcome({ transactions: 200, complete: false, oldest: '2026-03-10' }))
      .mockRejectedValueOnce(new ConnectorError(429, envelope('rate_limited', { retriable: true, userAction: 'wait', retryAfterSeconds: 600 })));

    const first = await syncConnection(backend, repo, CONN);
    // the newest rows landed and say so; the party's pause is no failure of the sync
    expect(first).toMatchObject({ status: 'ok', transactions: 200, olderPending: true });
    expect((await backend.connectorConnGet(CONN))?.backfill).toEqual({ until: '2026-03-10' });

    sync.mockReset();
    sync.mockResolvedValueOnce(outcome({ complete: true })).mockResolvedValue(outcome({ transactions: 80, complete: true }));
    const second = await syncConnection(backend, repo, CONN);
    expect(sync.mock.calls[1][1]).toMatchObject({ until: '2026-03-10' });
    expect(second).toMatchObject({ status: 'ok', transactions: 80, olderPending: false });
    expect((await backend.connectorConnGet(CONN))?.backfill).toBeUndefined();
  });

  it('a pass that reaches no further ends it; a party that stops the session mid-way is the sync’s to speak', async () => {
    const sync = vi.spyOn(connectorApi, 'sync')
      .mockResolvedValueOnce(outcome({ transactions: 200, complete: false, oldest: '2026-03-10' }))
      // a cap filled by the frontier day alone: nothing older came
      .mockResolvedValueOnce(outcome({ transactions: 200, complete: false, oldest: '2026-03-10' }));
    expect((await syncConnection(backend, repo, CONN)).olderPending).toBe(false);
    expect(sync).toHaveBeenCalledTimes(2);

    sync.mockReset();
    sync
      .mockResolvedValueOnce(outcome({ transactions: 5, complete: false, oldest: '2026-03-10' }))
      .mockRejectedValueOnce(new ConnectorError(403, envelope('blocked_by_provider', { userAction: 'wait' })));
    expect((await syncConnection(backend, repo, CONN)).status).toBe('blocked');
    expect((await backend.connectorConnGet(CONN))?.state).toBe('blocked');
  });

  describe('#730 — a party whose session ends after one pass', () => {
    const ended = () => new ConnectorError(401, envelope('session_expired', { userAction: 'reauth' }));
    const signInAgain = async (backfill: Record<string, unknown>) =>
      backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, bundle: 'sb_v1.again', state: 'active', backfill: backfill as never });

    it('an older pass the party refuses right after the regular pass is a miss: what the regular pass brought is reported, the row asks for a sign-in, the days stay', async () => {
      vi.spyOn(connectorApi, 'sync').mockResolvedValueOnce(outcome({ transactions: 5, complete: false, oldest: '2026-03-10' })).mockRejectedValueOnce(ended());

      const report = await syncConnection(backend, repo, CONN);

      expect(report).toMatchObject({ status: 'ok', transactions: 5, olderPending: true });
      const row = await backend.connectorConnGet(CONN);
      expect(row?.state).toBe('needs_reauth');
      expect(row?.lastError).toBeUndefined();
      expect(row?.lastSyncAt).toBeTruthy();
      expect(row?.backfill).toEqual({ until: '2026-03-10', misses: 1 });
      expect(await readBundle(backend, CONN)).toBeUndefined();
      expect(await readInbox(backend)).toEqual([]);
    });

    it('after two misses in a row the older history waits: no sync spends a run on it, the days stay, and the line says so', async () => {
      await signInAgain({ until: '2026-03-10', misses: 1 });
      const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValueOnce(outcome({ transactions: 3, complete: true })).mockRejectedValueOnce(ended());
      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', olderPending: false, olderWaits: '2026-03-10' });
      expect((await backend.connectorConnGet(CONN))?.backfill).toEqual({ until: '2026-03-10', misses: 2 });

      await signInAgain({ until: '2026-03-10', misses: 2 });
      sync.mockReset();
      sync.mockResolvedValue(outcome({ transactions: 2, complete: true }));
      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', transactions: 2, olderPending: false, olderWaits: '2026-03-10' });
      expect(sync).toHaveBeenCalledTimes(1);
      expect((await backend.connectorConnGet(CONN))?.state).toBe('active');
    });

    it('a sync the person spends on older history that waits asks older passes only, from where it left off: the last fetch and the waiting stay', async () => {
      await repo.upsert('storeConn', 'feed', CONN, { fetchedOn: '2026-11-20' });
      await signInAgain({ until: '2026-03-10', misses: 2, first: true });
      const lastSyncAt = (await backend.connectorConnGet(CONN))?.lastSyncAt;
      const sync = vi.spyOn(connectorApi, 'sync')
        .mockResolvedValueOnce(outcome({ transactions: 200, complete: false, oldest: '2025-11-02' }))
        .mockRejectedValueOnce(ended());

      const report = await syncConnection(backend, repo, CONN);

      expect(sync.mock.calls.map((c) => c[1])).toEqual([
        { connectionId: CONN, bundle: 'sb_v1.again', until: '2026-03-10' },
        { connectionId: CONN, bundle: 'sb_v1.again', until: '2025-11-02' },
      ]);
      expect(report).toMatchObject({ status: 'ok', transactions: 200, olderPending: false, olderWaits: '2025-11-02' });
      const row = await backend.connectorConnGet(CONN);
      expect(row?.backfill).toEqual({ until: '2025-11-02', misses: 2 });
      expect(row?.state).toBe('needs_reauth');
      expect(row?.lastSyncAt).toBe(lastSyncAt);
      expect((await backend.allRows('storeConn')).find((c) => c.id === CONN)?.fetchedOn).toBe('2026-11-20');
    });

    it('a sign-in refused at that first older pass is the sync’s to speak, and the person’s choice stays for the next one', async () => {
      await signInAgain({ until: '2026-03-10', misses: 2, first: true });
      vi.spyOn(connectorApi, 'sync').mockRejectedValueOnce(ended());

      expect((await syncConnection(backend, repo, CONN)).status).toBe('signin');
      expect((await backend.connectorConnGet(CONN))?.backfill).toEqual({ until: '2026-03-10', misses: 2, first: true });
    });

    it('an older pass that moves the frontier clears the misses', async () => {
      await signInAgain({ until: '2026-03-10', misses: 1 });
      vi.spyOn(connectorApi, 'sync')
        .mockResolvedValueOnce(outcome({ complete: true }))
        .mockResolvedValueOnce(outcome({ transactions: 200, complete: false, oldest: '2025-11-02' }))
        .mockRejectedValueOnce(new ConnectorError(503, envelope('provider_unavailable', { retriable: true, userAction: 'retry' })));

      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', olderPending: true });
      expect((await backend.connectorConnGet(CONN))?.backfill).toEqual({ until: '2025-11-02' });
    });
  });

  it('an older pass whose job failed is not remembered: the next sync starts with its regular pass and tries that window again', async () => {
    const sync = vi.spyOn(connectorApi, 'sync')
      .mockResolvedValueOnce(outcome({ transactions: 200, complete: false, oldest: '2026-03-10' }))
      .mockResolvedValueOnce({
        accepted: true,
        job: job({ jobId: 'job_old', state: 'failed', error: envelope('provider_unavailable', { retriable: true, userAction: 'retry' }) }),
      });

    expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', transactions: 200, olderPending: true });
    const row = await backend.connectorConnGet(CONN);
    expect(row?.pendingJob).toBeUndefined();
    expect(row?.backfill).toEqual({ until: '2026-03-10' });

    sync.mockReset();
    sync.mockResolvedValueOnce(outcome({ complete: true })).mockResolvedValue(outcome({ transactions: 80, complete: true }));
    const resumed = vi.spyOn(connectorApi, 'job');
    expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', transactions: 80, olderPending: false });
    expect(resumed).not.toHaveBeenCalled();
    expect(sync.mock.calls.map((c) => c[1].until)).toEqual([undefined, '2026-03-10']);
  });

  it('a pass over older history that became a job is collected with its window — and remembered with it', async () => {
    vi.spyOn(connectorApi, 'sync')
      .mockResolvedValueOnce(outcome({ transactions: 200, complete: false, oldest: '2026-03-10' }))
      .mockResolvedValueOnce({ accepted: true, job: job({ jobId: 'job_old', state: 'running' }) });
    vi.spyOn(connectorApi, 'job').mockImplementation(async () => {
      expect((await backend.connectorConnGet(CONN))?.pendingJob).toMatchObject({ jobId: 'job_old', until: '2026-03-10' });
      return job({ jobId: 'job_old', state: 'succeeded', complete: true });
    });
    const collect = vi.spyOn(connectorApi, 'collect').mockResolvedValue({
      running: false,
      job: job({ jobId: 'job_old', state: 'succeeded', complete: true, ingested: { ...NO_INGEST, transactions: 31 } }),
    });
    const publishSoon = setInterval(() => publishConnectorFrame({ kind: 'connector', provider: PROVIDER, sessionId: 'ses_1', jobId: 'job_old', state: 'succeeded' }), 20);
    try {
      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', transactions: 231, olderPending: false });
    } finally {
      clearInterval(publishSoon);
    }
    expect(collect).toHaveBeenCalledWith(PROVIDER, 'job_old', 'sb_v1.old', undefined, '2026-03-10');
  });

  it('one sync makes a bounded number of passes; the rest follows on the next sync', async () => {
    // every pass partial and reaching a month further back: only the cap stops the run
    let month = 12;
    const sync = vi.spyOn(connectorApi, 'sync').mockImplementation(async () => {
      month -= 1;
      return outcome({ transactions: 10, complete: false, oldest: `2025-${String(month).padStart(2, '0')}-01` });
    });
    const report = await syncConnection(backend, repo, CONN);
    expect(sync).toHaveBeenCalledTimes(1 + MAX_OLDER_PASSES);
    expect(report.olderPending).toBe(true);
    expect((await backend.connectorConnGet(CONN))?.backfill).toEqual({ until: '2025-01-01' });
  });

  it('the rule: a whole pass leaves a pending backfill as it was; a new partial one joins it; a pass over older history moves or ends it', () => {
    const pending = { since: '2025-01-01', until: '2025-06-01' };
    expect(nextBackfill(pending, { since: '2026-11-01' }, { partial: false })).toBe(pending);
    expect(nextBackfill(pending, { since: '2026-11-01' }, { partial: true, oldest: '2026-11-05' })).toEqual({ since: '2025-01-01', until: '2026-11-05' });
    expect(nextBackfill(pending, {}, { partial: true, oldest: '2026-11-05' })).toEqual({ until: '2026-11-05' });
    expect(nextBackfill(undefined, { since: '2026-11-01' }, { partial: true })).toBeUndefined();
    expect(nextBackfill(pending, pending, { partial: true, oldest: '2025-03-01' })).toEqual({ since: '2025-01-01', until: '2025-03-01' });
    expect(nextBackfill(pending, pending, { partial: false, oldest: '2025-03-01' })).toBeUndefined();
    expect(nextBackfill(pending, pending, { partial: true })).toBeUndefined();
    // a regular pass says nothing about the older passes' misses; an older pass that moved the frontier does
    const waiting = { ...pending, misses: 2 };
    expect(nextBackfill(waiting, { since: '2026-11-01' }, { partial: true, oldest: '2026-11-05' })).toEqual({ since: '2025-01-01', until: '2026-11-05', misses: 2 });
    expect(nextBackfill({ ...waiting, first: true }, { since: '2026-11-01' }, { partial: true, oldest: '2026-11-05' })).toMatchObject({ misses: 2, first: true });
    expect(nextBackfill(waiting, { since: '2026-11-01' }, { partial: false })).toBe(waiting);
    expect(nextBackfill(waiting, waiting, { partial: true, oldest: '2025-03-01' })).toEqual({ since: '2025-01-01', until: '2025-03-01' });
  });

  it('the receipts screen says how far back a running sync reached, and that older history follows', () => {
    const t = (key: string, vars?: Record<string, unknown>) => `${key}${vars ? JSON.stringify(vars) : ''}`;
    const base = { connectionId: CONN, jobs: [], found: 5, startedAt: 0 };
    expect(activityLine({ ...base, phase: 'fetching', older: '2025-11-02' }, t as never, 'en')?.text).toContain('conn.syncOlder');
    const done = { ...base, phase: 'done' as const, finishedAt: Date.now(), report: { status: 'ok' as const, added: 3, accounts: 0, transactions: 0, linked: 0, proposed: 0, olderPending: true } };
    expect(activityLine(done, t as never, 'en')?.text).toContain('conn.syncOlderLater');
    const waiting = { ...done, report: { ...done.report, olderPending: false, olderWaits: '2026-03-10' } };
    const line = activityLine(waiting, t as never, 'en')?.text ?? '';
    expect(line).toContain('conn.syncOlderWaits');
    expect(line).not.toContain('conn.syncOlderLater');
  });
});

describe('#730 — what a running sync tells', () => {
  const t = ((key: string, vars?: Record<string, unknown>) => `${key}${vars ? JSON.stringify(vars) : ''}`) as never;
  const told = (kind?: 'bank' | 'store') => logEntries(useSyncActivity.getState().activity[CONN], t, 'en', { party: 'ING', kind, account: (tail) => `…${tail}` });
  const keys = (kind?: 'bank' | 'store') => told(kind).map((entry) => entry.text.replace(/\{.*/, ''));
  const period = { from: '2026-09-01', to: '2026-12-17' };

  it('the runs of one sync add up: the next account’s run starts its own count without taking the first one’s away', () => {
    const { begin, seen } = useSyncActivity.getState();
    begin(CONN);
    const found = () => useSyncActivity.getState().activity[CONN].found;
    expect(found()).toBeNull();
    seen(CONN, job({ jobId: 'job_a', progress: { step: 'downloading', stepsDone: [], found: 45 } }));
    seen(CONN, job({ jobId: 'job_b', progress: { step: 'opening_provider', stepsDone: [] } }));
    expect(found()).toBe(45);
    seen(CONN, job({ jobId: 'job_b', progress: { step: 'downloading', stepsDone: [], found: 41 } }));
    expect(found()).toBe(86);
    // a view that carries no count leaves the run's last one standing
    seen(CONN, job({ jobId: 'job_b', state: 'succeeded' }));
    expect(found()).toBe(86);
  });

  it('the steps read as one story: opening once, then each account with its days and what it brought', () => {
    const { begin, seen, saving, end } = useSyncActivity.getState();
    begin(CONN);
    expect(told()).toEqual([expect.objectContaining({ text: 'synclog.opening{"party":"ING"}', state: 'now' })]);
    seen(CONN, job({ jobId: 'job_a', state: 'queued', progress: { step: 'queued', stepsDone: [] } }));
    expect(keys()).toEqual(['synclog.opening', 'synclog.queued']);
    seen(CONN, job({ jobId: 'job_a', state: 'succeeded', progress: { step: 'finalizing', stepsDone: [], log: [{ kind: 'opening' }, { kind: 'finding_accounts' }] } }));
    seen(CONN, job({ jobId: 'job_b', progress: { step: 'downloading', stepsDone: [], found: 45, log: [
      { kind: 'opening' }, { kind: 'finding_accounts' },
      { kind: 'fetching', account: '6543', ...period }, { kind: 'fetched', account: '6543', count: 45 },
      { kind: 'fetching', account: '0042', ...period },
    ] } }));
    expect(keys()).toEqual(['synclog.opening', 'synclog.finding_accounts', 'synclog.fetching', 'synclog.fetched', 'synclog.fetching']);
    expect(told()[2].text).toContain('…6543');
    expect(told()[2].text).toMatch(/Sep.*Dec/);
    expect(told().map((entry) => entry.state)).toEqual(['done', 'done', 'done', 'done', 'now']);
    seen(CONN, job({ jobId: 'job_b', state: 'awaiting_input' }));
    expect(keys().at(-1)).toBe('synclog.asking');
    saving(CONN);
    expect(keys().at(-1)).toBe('synclog.saving');
    end(CONN, { status: 'ok', added: 0, accounts: 0, transactions: 45, linked: 0, proposed: 0 });
    expect(told().at(-1)).toMatchObject({ text: 'conn.syncAddedTx{"n":45}', state: 'done' });
    end(CONN, { status: 'signin', added: 0, accounts: 0, transactions: 0, linked: 0, proposed: 0 });
    expect(told().at(-1)).toMatchObject({ text: 'conn.state.signIn', state: 'failed' });
  });

  it('a shop’s run counts pages rather than accounts, and an export covers all accounts at once', () => {
    const { begin, seen } = useSyncActivity.getState();
    begin(CONN);
    seen(CONN, job({ jobId: 'job_s', progress: { step: 'downloading', stepsDone: [], found: 12, log: [{ kind: 'opening' }, { kind: 'searching' }] } }));
    // #783: what was found is said by what the party is; a registry's run keeps the bare word
    expect(keys('store')).toEqual(['synclog.opening', 'synclog.searching', 'synclog.foundReceipts']);
    expect(keys('bank').at(-1)).toBe('synclog.fetchedAll');
    expect(keys().at(-1)).toBe('synclog.found');
    seen(CONN, job({ jobId: 'job_s', progress: { step: 'downloading', stepsDone: [], found: 1 } }));
    expect(keys('store').at(-1)).toBe('synclog.foundReceiptsOne');
    begin(CONN);
    seen(CONN, job({ jobId: 'job_e', progress: { step: 'parsing', stepsDone: [], found: 3, log: [{ kind: 'fetching', ...period }, { kind: 'fetched', count: 3 }] } }));
    expect(keys()).toEqual(['synclog.opening', 'synclog.fetchingAll', 'synclog.fetchedAll']);
  });

  it('the stamp the person reads moves when the whole sync is over, not when its first pass landed', async () => {
    const stamps: (string | undefined)[] = [];
    vi.spyOn(connectorApi, 'sync').mockImplementation(async () => {
      stamps.push((await backend.connectorConnGet(CONN))?.lastSyncAt);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const partial = stamps.length === 1;
      return { accepted: false, outcome: { sessionId: 'ses_1', state: 'active', ingested: { ...NO_INGEST, transactions: 2 }, complete: !partial, ...(partial ? { oldest: '2026-11-01' } : {}) } };
    });
    await syncConnection(backend, repo, CONN);
    expect(stamps).toHaveLength(2);
    const afterFirstPass = stamps[1]!;
    const atTheEnd = (await backend.connectorConnGet(CONN))!.lastSyncAt!;
    expect(Date.parse(atTheEnd)).toBeGreaterThan(Date.parse(afterFirstPass));
  });
});

describe('#730 — a sync asks from the connection’s last fetch', () => {
  const whole = (transactions = 0) => ({
    accepted: false as const,
    outcome: { sessionId: 'ses_1', state: 'active' as const, ingested: { ...NO_INGEST, transactions }, complete: true },
  });
  const metaOf = async () => (await backend.allRows('storeConn')).find((c) => c.id === CONN);
  const today = () => new Date().toISOString().slice(0, 10);

  it('a device that never synced the connection (another phone, a sign-in that wrote a new row) asks from its last fetch, not from the floor', async () => {
    await repo.upsert('storeConn', 'feed', CONN, { fetchedOn: '2026-11-20' });
    const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue(whole());

    await syncConnection(backend, repo, CONN);

    expect(sync.mock.calls[0][1]).toEqual({ connectionId: CONN, bundle: 'sb_v1.old', since: '2026-11-19' });
  });

  it('the later of this device’s own sync and the connection’s last fetch decides', async () => {
    await repo.upsert('storeConn', 'feed', CONN, { fetchedOn: '2026-11-02' });
    await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, lastSyncAt: '2026-11-20T08:00:00Z' });
    const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue(whole());

    await syncConnection(backend, repo, CONN);

    expect(sync.mock.calls[0][1]).toMatchObject({ since: '2026-11-19' });
  });

  it('a landed pass tells every device: the connection’s last fetch moves to today, once a day and never backwards', async () => {
    vi.spyOn(connectorApi, 'sync').mockResolvedValue(whole(3));

    await syncConnection(backend, repo, CONN);
    const stamped = await metaOf();
    expect(stamped?.fetchedOn).toBe(today());

    await syncConnection(backend, repo, CONN);
    expect((await metaOf())?.fieldVersions).toEqual(stamped?.fieldVersions);

    // a day another device wrote that lies past this one's today stays as it is
    await repo.upsert('storeConn', 'feed', CONN, { fetchedOn: '2099-01-01' });
    await syncConnection(backend, repo, CONN);
    expect((await metaOf())?.fetchedOn).toBe('2099-01-01');
  });

  it('a pass over older history resumed at the next sync is no regular pass: the sync goes on with one, and only that stamps the last fetch', async () => {
    await repo.upsert('storeConn', 'feed', CONN, { fetchedOn: '2026-11-01' });
    await backend.connectorConnPut({
      ...(await backend.connectorConnGet(CONN))!,
      lastSyncAt: '2026-11-01T10:00:00Z',
      backfill: { until: '2026-03-10' },
      pendingJob: { jobId: 'job_old', until: '2026-03-10', startedAt: '2026-11-01T10:05:00Z' },
    });
    vi.spyOn(connectorApi, 'job').mockResolvedValue(job({ jobId: 'job_old', state: 'succeeded', complete: true }));
    vi.spyOn(connectorApi, 'collect').mockResolvedValue({ running: false, job: job({ jobId: 'job_old', state: 'succeeded', complete: true, ingested: { ...NO_INGEST, transactions: 31 } }) });
    const sync = vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(503, envelope('provider_unavailable', { retriable: true, userAction: 'retry' })));

    await syncConnection(backend, repo, CONN);

    expect(sync.mock.calls.map((c) => c[1])).toEqual([{ connectionId: CONN, bundle: 'sb_v1.old', since: '2026-10-31' }]);
    const row = await backend.connectorConnGet(CONN);
    // the older history it brought is done; the days since the last regular pass are still to fetch
    expect(row?.backfill).toBeUndefined();
    expect(row?.lastSyncAt).toBe('2026-11-01T10:00:00Z');
    expect((await metaOf())?.fetchedOn).toBe('2026-11-01');
  });

  describe('an account a bank connection reaches for the first time', () => {
    const link = (accountId: string) => ({ connectionId: CONN, provider: PROVIDER, feedSpaceId: `feed-${accountId}`, accountId });

    beforeEach(async () => {
      await repo.upsert('storeConn', 'feed', CONN, { kind: 'bank', fetchedOn: '2026-11-20' });
    });

    it('gets its history: the sync goes on below its window, down to the party’s floor', async () => {
      vi.spyOn(connectorApi, 'accounts')
        .mockResolvedValueOnce([link('acct-current')])
        .mockResolvedValue([link('acct-current'), link('acct-savings')]);
      const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValueOnce(whole(4)).mockResolvedValue(whole(120));

      const report = await syncConnection(backend, repo, CONN);

      expect(sync.mock.calls.map((c) => c[1])).toEqual([
        { connectionId: CONN, bundle: 'sb_v1.old', since: '2026-11-19' },
        { connectionId: CONN, bundle: 'sb_v1.old', until: '2026-11-19' },
      ]);
      expect(report).toMatchObject({ status: 'ok', transactions: 124, olderPending: false });
    });

    it('older history that waits keeps waiting, now down to the floor: no sync spends a run on it by itself', async () => {
      await backend.connectorConnPut({ ...(await backend.connectorConnGet(CONN))!, backfill: { until: '2026-03-10', misses: 2 } });
      vi.spyOn(connectorApi, 'accounts').mockResolvedValueOnce([link('acct-current')]).mockResolvedValue([link('acct-current'), link('acct-savings')]);
      const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue(whole(4));

      expect(await syncConnection(backend, repo, CONN)).toMatchObject({ status: 'ok', olderWaits: '2026-11-19' });
      expect(sync).toHaveBeenCalledTimes(1);
      expect((await backend.connectorConnGet(CONN))?.backfill).toEqual({ until: '2026-11-19', misses: 2 });
    });

    it('the accounts it already reached ask nothing older, and a relay that cannot say asks nothing either', async () => {
      const accounts = vi.spyOn(connectorApi, 'accounts').mockResolvedValue([link('acct-current')]);
      const sync = vi.spyOn(connectorApi, 'sync').mockResolvedValue(whole(4));
      await syncConnection(backend, repo, CONN);
      expect(sync).toHaveBeenCalledTimes(1);

      accounts.mockReset();
      accounts.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue([link('acct-current'), link('acct-savings')]);
      sync.mockClear();
      await syncConnection(backend, repo, CONN);
      expect(sync).toHaveBeenCalledTimes(1);
    });
  });

  it('a sync that landed nothing leaves the connection’s last fetch where it was', async () => {
    await repo.upsert('storeConn', 'feed', CONN, { fetchedOn: '2026-11-20' });
    vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(502, envelope('provider_changed')));

    await syncConnection(backend, repo, CONN);

    expect((await metaOf())?.fetchedOn).toBe('2026-11-20');
  });
});

describe('a bank the relay alone fetches', () => {
  const EB = 'conn-eb';
  const AGGREGATOR = manifestOf({ id: 'mock-aggregator', name: 'Mock aggregator', kind: 'bank', secretCustody: 'server', unattendedFetch: true });
  const binding = (connectionId: string, scheduled: boolean): BindingView => ({
    sessionId: `ses_${connectionId}`,
    provider: AGGREGATOR.id,
    connectionId,
    state: 'active',
    createdAt: '2026-09-01T00:00:00Z',
    lastSeenAt: '2026-09-01T00:00:00Z',
    scheduled,
  });

  beforeEach(async () => {
    await repo.upsert('storeConn', 'feed', EB, { store: AGGREGATOR.id, kind: 'bank', displayName: 'Mock aggregator', connectedAt: '2026-09-01', status: 'ok' });
    await backend.connectorConnPut({ id: EB, provider: AGGREGATOR.id, bundle: 'sb_v1.eb', sessionId: 'ses_eb', state: 'active', refreshedAt: '2026-09-01T00:00:00Z', backfill: { until: '2025-06-01' } });
  });

  const knowTheParty = () => backend.metaPut('connectorCatalogue', { etag: null, catalogue: catalogueOf(AGGREGATOR), at: new Date().toISOString() });

  it('nothing on a device fetches it — Sync now, the keep-alive and older history leave the relay unasked', async () => {
    await knowTheParty();
    const sync = vi.spyOn(connectorApi, 'sync');
    expect(await syncConnection(backend, repo, EB)).toMatchObject({ status: 'server', transactions: 0 });
    expect(sync).not.toHaveBeenCalled();
    expect(useSyncActivity.getState().activity[EB]).toBeUndefined();
    const row = await backend.connectorConnGet(EB);
    expect(row).toMatchObject({ state: 'active', backfill: { until: '2025-06-01' } });
    expect(row?.lastSyncAt).toBeUndefined();
  });

  it('a connection on hold after a restore is no failure: no bell, and the sign-in on the device stays as it is', async () => {
    vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(409, envelope('connection_held')));
    expect((await syncConnection(backend, repo, EB)).status).toBe('held');
    const row = await backend.connectorConnGet(EB);
    expect(row?.state).toBe('active');
    expect(row?.lastError).toBeUndefined();
    expect(await readBundle(backend, EB)).toBe('sb_v1.eb');
    expect(await readInbox(backend)).toEqual([]);
  });

  it('a device that never read the catalogue takes the relay at its word: no failure, no bell, the consent stays', async () => {
    vi.spyOn(connectorApi, 'sync').mockRejectedValue(new ConnectorError(409, envelope('fetched_by_server')));
    expect((await syncConnection(backend, repo, EB)).status).toBe('server');
    const row = await backend.connectorConnGet(EB);
    expect(row?.state).toBe('active');
    expect(row?.lastError).toBeUndefined();
    expect(await readBundle(backend, EB)).toBe('sb_v1.eb');
    expect(await readInbox(backend)).toEqual([]);
    expect(useSyncActivity.getState().activity[EB]).toBeUndefined();
  });

  it('a consent only this device holds is handed to the relay once, nothing fetched; one the relay keeps is left alone', async () => {
    await knowTheParty();
    await repo.upsert('storeConn', 'feed', 'conn-eb2', { store: AGGREGATOR.id, kind: 'bank', displayName: 'Mock aggregator 2', connectedAt: '2026-09-01', status: 'ok' });
    await backend.connectorConnPut({ id: 'conn-eb2', provider: AGGREGATOR.id, bundle: 'sb_v1.eb2', sessionId: 'ses_eb2', state: 'active', refreshedAt: '2026-09-01T00:00:00Z' });
    vi.spyOn(connectorApi, 'sessions').mockResolvedValue([binding(EB, false), binding('conn-eb2', true)]);
    const custody = vi.spyOn(connectorApi, 'custody').mockResolvedValue();
    const sync = vi.spyOn(connectorApi, 'sync');
    await handOverCustody(backend);
    expect(custody.mock.calls).toEqual([[AGGREGATOR.id, EB, 'sb_v1.eb']]);
    expect(sync).not.toHaveBeenCalled();
  });

  it("a device with only munni's own connectors asks the relay nothing at start", async () => {
    await backend.connectorConnDelete(EB);
    await knowTheParty();
    const sessions = vi.spyOn(connectorApi, 'sessions');
    await handOverCustody(backend);
    expect(sessions).not.toHaveBeenCalled();
  });
});

describe('connector frames in-process', () => {
  it('reach only the subscriber of that session (and job), and only connector frames count', () => {
    const seen: string[] = [];
    const stop = subscribeConnectorFrames('ses_1', (frame) => seen.push(`${frame.jobId ?? '-'}:${frame.state}`));
    const stopJob = subscribeConnectorFrames('ses_1', (frame) => seen.push(`job:${frame.state}`), 'job_9');
    publishConnectorFrame({ kind: 'connector', provider: 'p', sessionId: 'ses_1', state: 'running' });
    publishConnectorFrame({ kind: 'connector', provider: 'p', sessionId: 'ses_2', state: 'running' });
    publishConnectorFrame({ kind: 'connector', provider: 'p', sessionId: 'ses_1', jobId: 'job_9', state: 'succeeded' });
    publishConnectorFrame({ spaceId: 'x' });
    publishConnectorFrame(null);
    stop();
    stopJob();
    publishConnectorFrame({ kind: 'connector', provider: 'p', sessionId: 'ses_1', state: 'failed' });
    expect(seen).toEqual(['-:running', 'job_9:succeeded', 'job:succeeded']);
  });
});
