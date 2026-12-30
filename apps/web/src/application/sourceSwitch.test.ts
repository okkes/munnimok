// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnreachableError } from '@/lib/unreachable';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import type { AccountSourceEntry, SourceSwitch } from '@/db/types';
import { accountLinkId, txMetaId } from '@/domain/feedIds';
import { readInbox } from './notifications';

const apiFetch = vi.fn();
vi.mock('@/lib/api', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

const { makePrimary, settleSourceSwitches } = await import('./sourceSwitch');

const SPACE = 'space_switch';
const READER = 'space_switch_reader';
const FEED = 'feed_switch';
const ACCOUNT = 'acct_switch';
const DAY_MS = 86_400_000;
let counter = 0;
const open: MunniDB[] = [];

const daysAgo = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);
const from = daysAgo(14);
const inWindow = (days: number): string => new Date(Date.parse(from) + days * DAY_MS).toISOString().slice(0, 10);

const lead: AccountSourceEntry = { id: 'src-gc', kind: 'aggregator', provider: 'gocardless', connectionId: 'conn-gc', role: 'primary' };
const waiting: AccountSourceEntry = { id: 'src-eb', kind: 'aggregator', provider: 'enablebanking', connectionId: 'conn-eb', role: 'standby' };

function device() {
  const db = new MunniDB(`munni_switch_${++counter}`);
  open.push(db);
  const store = new DexieBackend(db);
  const clock = new HlcClock(`device-${counter}`);
  return { store, repo: new Repo(store, clock, { trackOutbox: true, readOnly: (id) => id === READER }), seeder: new Repo(store, clock, { trackOutbox: true }) };
}

type Device = ReturnType<typeof device>;

async function seed({ seeder: repo }: Device, change: SourceSwitch | null) {
  for (const [id, kind] of [[SPACE, 'personal'], [READER, 'shared']] as const) {
    await repo.upsert('space', id, id, { name: id, kind, currency: 'EUR', periodType: 'month', periodDay: 1 } as never);
    await repo.upsert('accountLink', id, accountLinkId(id, FEED), { feedSpaceId: FEED, accountId: ACCOUNT, historyFrom: '2020-01-01' });
  }
  await repo.upsert('account', FEED, ACCOUNT, {
    name: 'Joint · 0001',
    type: 'checking',
    source: 'connector',
    currency: 'EUR',
    balanceCents: 0,
    sources: [lead, waiting],
    sourceSwitch: change,
  });
  // the person named the connection that stopped; the one that took over is not theirs
  await repo.upsert('storeConn', 'feed_conns', 'conn-eb', { store: 'enablebanking', kind: 'bank', displayName: 'My bank', connectedAt: '2026-01-01', status: 'ok' } as never);
  const row = (id: string, date: string, amountCents: number, merchant: string, extra: Record<string, unknown> = {}) =>
    repo.upsert('transaction', FEED, id, { accountId: ACCOUNT, date, amountCents, currency: 'EUR', merchant, needsReview: 1, importRef: id, ...extra });
  await row('E-old', daysAgo(30), -1000, 'Old shop', { fetchedBy: 'conn-eb' });
  await row('E1', inWindow(2), -2500, 'Bakery', { fetchedBy: 'conn-eb' });
  await row('E2', inWindow(4), -4000, 'Garage', { fetchedBy: 'conn-eb' });
  await row('E-held', inWindow(5), -700, 'Parking', { fetchedBy: 'conn-eb', pending: 1 });
  await row('G1', inWindow(3), -2500, 'BAKERY', { fetchedBy: 'conn-gc' });
  await row('G2', inWindow(6), -900, 'Late booking', { fetchedBy: 'conn-gc' });
  await row('G-held', inWindow(5), -700, 'PARKING', { fetchedBy: 'conn-gc' });
  await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'E1'), { txId: 'E1', catId: 'groceries', needsReview: 0 });
}

const ended = (): SourceSwitch => ({
  at: new Date(Date.now() - DAY_MS).toISOString(),
  reason: 'ended',
  from: { provider: 'enablebanking', connectionId: 'conn-eb' },
  to: { provider: 'gocardless', connectionId: 'conn-gc' },
  countsFrom: from,
});

const linesOf = async (store: DexieBackend, space: string) =>
  (await store.bySpace('activity', space)).filter((row) => row.deleted === 0).map((row) => [row.kind, row.detail, row.detail2]);
const switchedEntries = async (store: DexieBackend) => (await readInbox(store)).filter((entry) => entry.kind === 'sourceSwitched').map((entry) => entry.payload);

beforeEach(() => apiFetch.mockReset());

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

describe('a new primary connection: the overlap’s rows paired by the one matcher, the switch told once', () => {
  it('the old connection’s twin of a payment hides behind the new one’s, its work moves along, and the rest stays', async () => {
    const a = device();
    await seed(a, ended());

    expect(await settleSourceSwitches(a.store, a.repo)).toBe(1);

    expect((await a.store.get('transaction', 'E1'))?.replacedBy).toBe('G1');
    for (const id of ['E-old', 'E2', 'E-held', 'G1', 'G2', 'G-held']) expect((await a.store.get('transaction', id))?.replacedBy ?? null).toBeNull();
    expect(await a.store.get('txMeta', txMetaId(SPACE, 'G1'))).toMatchObject({ catId: 'groceries', carriedFrom: 'E1' });

    // a second pass finds nothing new and tells nothing again
    expect(await settleSourceSwitches(a.store, a.repo)).toBe(0);
  });

  it('a switch munni made is written once to each space’s history its writers keep, and each space showing the account is told', async () => {
    const a = device();
    await seed(a, ended());
    await settleSourceSwitches(a.store, a.repo);
    await settleSourceSwitches(a.store, a.repo);

    expect(await linesOf(a.store, SPACE)).toEqual(expect.arrayContaining([['sourceSwitch', 'Joint · 0001', 'GoCardless']]));
    expect((await linesOf(a.store, SPACE)).filter(([kind]) => kind === 'sourceSwitch')).toHaveLength(1);
    expect(await linesOf(a.store, READER)).toEqual([]);
    const told = await switchedEntries(a.store);
    expect(told).toHaveLength(2);
    expect(told).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ spaceId: SPACE, account: 'Joint · 0001', from: 'My bank', to: 'GoCardless', reason: 'ended' }),
        expect.objectContaining({ spaceId: READER, reason: 'ended' }),
      ]),
    );
  });

  it('a switch the person chose is not told again, and one older than a month is left alone', async () => {
    const chosen = device();
    await seed(chosen, { ...ended(), reason: 'chosen' });
    expect(await settleSourceSwitches(chosen.store, chosen.repo)).toBe(1);
    expect(await switchedEntries(chosen.store)).toEqual([]);
    expect((await linesOf(chosen.store, SPACE)).filter(([kind]) => kind === 'sourceSwitch')).toEqual([]);

    const old = device();
    await seed(old, { ...ended(), at: new Date(Date.now() - 40 * DAY_MS).toISOString() });
    expect(await settleSourceSwitches(old.store, old.repo)).toBe(0);
    expect((await old.store.get('transaction', 'E1'))?.replacedBy ?? null).toBeNull();
    expect(await switchedEntries(old.store)).toEqual([]);
  });
});

describe('making a standby the primary by hand', () => {
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('asks the server, then writes the history line once in each space its writers keep', async () => {
    const a = device();
    await seed(a, null);
    const account = (await a.store.get('account', ACCOUNT))!;
    const since = '2026-03-02T03:00:00+00:00';
    apiFetch.mockResolvedValueOnce(answer(200, { since }));

    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('ok');
    expect(apiFetch).toHaveBeenCalledWith(`/feeds/${FEED}/accounts/${ACCOUNT}/primary`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ sourceId: 'src-eb' }) }));
    expect(await linesOf(a.store, SPACE)).toEqual(expect.arrayContaining([['sourcePrimary', 'Joint · 0001', 'My bank']]));
    expect(await linesOf(a.store, READER)).toEqual([]);

    // the switch arriving from the server is the same event: nothing more is told
    await a.seeder.upsert('account', FEED, ACCOUNT, { sourceSwitch: { at: since, reason: 'chosen', from: { provider: 'gocardless', connectionId: 'conn-gc' }, to: { provider: 'enablebanking', connectionId: 'conn-eb' } } });
    await settleSourceSwitches(a.store, a.repo);
    expect((await linesOf(a.store, SPACE)).filter(([kind]) => kind?.startsWith('source'))).toHaveLength(1);
  });

  it('says why the server refused, and offline is offline', async () => {
    const a = device();
    await seed(a, null);
    const account = (await a.store.get('account', ACCOUNT))!;
    apiFetch.mockResolvedValueOnce(answer(409, { error: 'source_unverified' }));
    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('unverified');
    apiFetch.mockResolvedValueOnce(answer(409, { error: 'source_not_live' }));
    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('notLive');
    apiFetch.mockResolvedValueOnce(answer(403, {}));
    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('refused');
    apiFetch.mockResolvedValueOnce(answer(404, {}));
    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('refused');
    apiFetch.mockResolvedValueOnce(answer(500, {}));
    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('serverError');
    apiFetch.mockRejectedValueOnce(new TypeError('offline'));
    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('offline');
    apiFetch.mockRejectedValueOnce(new UnreachableError('POST /primary', 'limit', true, null));
    expect(await makePrimary(a.store, a.repo, account, waiting)).toBe('unconfirmed');
    expect(await linesOf(a.store, SPACE)).toEqual([]);
  });
});
