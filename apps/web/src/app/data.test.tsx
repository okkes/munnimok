// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setOidcSignIn } from '@/app/authToken';
import { useBootStep } from '@/app/bootStep';
import { connectTuning } from '@/app/diagnose';
import { useSession } from '@/app/session';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { storeProven } from '@/db/openStore';
import { writeTxTransform } from '@/db/joined';
import { defaultAccountId, retireDefaultAccounts } from '@/application/defaultAccounts';
import { settlePristineLoans } from '@/application/loanBalance';
import { saveEvent, shareEvent } from '@/application/eventStore';
import { DEMO_SPACE_ID } from '@/db/seed';
import { wasDeviceDisconnected } from '@/features/auth/deviceDisconnected';
import { mintId } from '@/domain/feedIds';
import type { Op } from '@/sync/merge';
import { USER_TEST_DB, renderApp, renderAppAsUser } from '@/test/harness';
import { shownBalance } from '@/test/balances';
import { usePulledRounds } from '@/app/data';
import { realignRecurringCategories } from '@/application/recurring';
import { reportError } from '@/lib/report';

// logto stays unconfigured whatever .env.local says: the real TokenBridge would overwrite the setOidcSignIn spy
vi.mock('@/app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/config')>()),
  logtoConfigured: false,
}));

vi.mock('@/lib/report', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/report')>();
  return { ...real, reportError: vi.fn(real.reportError) };
});

vi.mock('@/application/recurring', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/application/recurring')>();
  return { ...real, realignRecurringCategories: vi.fn(real.realignRecurringCategories) };
});

// the real store, with an ear on the one call that lets go of what a phone's database took the place of
vi.mock('@/db/openStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/db/openStore')>();
  return { ...real, storeProven: vi.fn(real.storeProven) };
});

/** a returning device renders from its database; a hanging server/OIDC endpoint must not hold it on the connecting screen */
describe('DataProvider startup (local-first)', () => {
  beforeEach(() => {
    connectTuning.patienceMs = 20_000;
    connectTuning.probeMs = 300;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('renders the app from local data while every server request hangs forever', async () => {
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('space', 's-local', 's-local', {
      name: 'Mine',
      kind: 'personal',
      currency: 'EUR',
      periodType: 'month',
      periodDay: 1,
    });
    db.close();

    const hang = () => new Promise<never>(() => undefined);
    renderAppAsUser('/', {
      api: {
        'GET /health': hang,
        'GET /me/spaces': hang,
        'GET /me': hang,
      },
    });

    expect(await screen.findByTestId('screen-home', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByTestId('data-loading')).toBeNull();
  });

  it('a brand-new device (no local data) keeps waiting on the connecting screen', async () => {
    const hang = () => new Promise<never>(() => undefined);
    renderAppAsUser('/', {
      api: {
        'GET /health': hang,
        'GET /me/spaces': hang,
        'GET /me': hang,
      },
    });

    expect(await screen.findByTestId('data-loading', {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByTestId('screen-home')).toBeNull();
  });

  it('#594: a first start that gets no answer at all still says where it waits, and offers its exits once the patience is over', async () => {
    connectTuning.patienceMs = 400;
    const hang = () => new Promise<never>(() => undefined);
    renderAppAsUser('/', {
      api: {
        'GET /health': hang,
        'GET /me/spaces': hang,
        'GET /me': hang,
      },
    });

    // #741: one plain line while it goes; the steps come with the warning
    const now = await screen.findByTestId('connect-now', {}, { timeout: 4000 });
    await waitFor(() => expect(now.textContent).toBe('Connecting…'));
    const steps = await screen.findByTestId('connect-steps', {}, { timeout: 4000 });
    expect(steps.querySelector('[data-step="server"]')?.getAttribute('data-state')).toBe('now');
    expect(steps.querySelector('[data-step="signin"]')?.getAttribute('data-state')).toBe('done');
    expect(steps.querySelector('[data-step="spaces"]')?.getAttribute('data-state')).toBe('ahead');

    // no attempt ever failed (nothing answered): the exits come all the same
    expect(await screen.findByTestId('connect-waiting', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('connect-signout')).toBeTruthy();
    fireEvent.click(screen.getByTestId('connect-diagnose'));
    const report = await screen.findByTestId('connect-diagnose-report', {}, { timeout: 4000 });
    expect((report as HTMLTextAreaElement).value).toContain('waitingAt: server');

    // one large space keeps the space count at 0 a long while: the changes fetched so far show it moves (screen and report)
    act(() => useBootStep.getState().set({ step: 'spaces', done: 0, total: 24, changes: 12_000 }));
    await waitFor(() => expect(now.textContent).toBe('Downloading your data…0 of 24 spaces · 12,000 items'));
    // #741: a start that moves is slow, not stuck — the warning and its exits leave, and return only once it stops moving
    await waitFor(() => expect(screen.queryByTestId('connect-waiting')).toBeNull());
    expect(screen.queryByTestId('connect-signout')).toBeNull();
    expect(screen.queryByTestId('connect-steps')).toBeNull();
    expect(await screen.findByTestId('connect-waiting', {}, { timeout: 4000 })).toBeTruthy();
    fireEvent.click(screen.getByTestId('connect-diagnose'));
    await waitFor(() =>
      expect((screen.getByTestId('connect-diagnose-report') as HTMLTextAreaElement).value).toContain('waitingAt: spaces 0/24, 12000 changes'),
    );
  }, 15_000);

  it('#739: a start that moves or rebuilds a phone’s database says so on its line, and the report names it', async () => {
    connectTuning.patienceMs = 400;
    const hang = () => new Promise<never>(() => undefined);
    renderAppAsUser('/', { api: { 'GET /health': hang, 'GET /me/spaces': hang, 'GET /me': hang } });

    const now = await screen.findByTestId('connect-now', {}, { timeout: 4000 });
    await waitFor(() => expect(now.dataset.step).toBe('server'));
    act(() => useBootStep.getState().set({ step: 'opening', work: { work: 'repair', done: 0, total: 0 } }));
    await waitFor(() => expect(now.textContent).toBe('Putting your data right…'));
    act(() => useBootStep.getState().set({ step: 'opening', work: { work: 'move', done: 120, total: 3400 } }));
    await waitFor(() => expect(now.textContent).toBe('Moving your data to munni’s encrypted database…120 of 3400'));

    fireEvent.click(await screen.findByTestId('connect-diagnose', {}, { timeout: 4000 }));
    const report = (await screen.findByTestId('connect-diagnose-report', {}, { timeout: 4000 })) as HTMLTextAreaElement;
    expect(report.value).toContain('waitingAt: opening, move 120/3400');
    expect(report.value).toContain('store: browser');
  }, 15_000);

  it(
    'repeated failures surface Diagnose, whose report includes the auth probes',
    async () => {
      // a refusing server (vs the hang above): rounds fail fast and failedAttempts climbs
      const refuse = () => Promise.reject(new Error('connection refused'));
      renderAppAsUser('/', {
        api: {
          'GET /health': refuse,
          'GET /me/spaces': refuse,
          'GET /me': refuse,
        },
      });

      // round 1 fails instantly, round 2 after the 2s base backoff, then Diagnose is offered
      fireEvent.click(await screen.findByTestId('connect-diagnose', {}, { timeout: 9000 }));

      const report = await screen.findByTestId('connect-diagnose-report', {}, { timeout: 4000 });
      const text = (report as HTMLTextAreaElement).value;
      expect(text).toContain('logtoKeys: 0');
      expect(text).toContain('accessToken: ABSENT'); // no OIDC getter registered in tests
      expect(text).toContain('GET /me threw');
      expect(text).toContain('session: user');
      expect(text).toContain('lsWrite: true');
      expect(text).toContain('lastLogtoWipe: -');
    },
    15_000,
  );

  function installSubscription() {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    const subscription = { endpoint: 'https://push.example/held', toJSON: () => ({}), unsubscribe };
    const pushManager = { getSubscription: () => Promise.resolve(subscription) };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager }) } });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: function PushManager() {} });
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'default' } });
    const remove = () => {
      Reflect.deleteProperty(navigator, 'serviceWorker');
      Reflect.deleteProperty(window, 'PushManager');
      Reflect.deleteProperty(window, 'Notification');
    };
    return { unsubscribe, remove };
  }

  const askedToForget = (fetchMock: { mock: { calls: unknown[][] } }) =>
    fetchMock.mock.calls.some(
      ([input, init]) => String(input).includes('/me/push-subscriptions') && (init as RequestInit | undefined)?.method === 'DELETE',
    );

  it(
    'the connecting screen’s sign-out lets go of this device’s notifications — the server it cannot reach is not asked',
    async () => {
      const held = installSubscription();
      const refuse = () => Promise.reject(new Error('connection refused'));
      const assign = vi.spyOn(globalThis.location, 'assign').mockImplementation(() => undefined);
      try {
        const { fetchMock } = renderAppAsUser('/', {
          api: { 'GET /health': refuse, 'GET /me/spaces': refuse, 'GET /me': refuse },
        });
        fireEvent.click(await screen.findByTestId('connect-signout', {}, { timeout: 9000 }));
        await waitFor(() => expect(held.unsubscribe).toHaveBeenCalled());
        expect(useSession.getState().identity).toBeNull();
        expect(assign).toHaveBeenCalledWith('/#/login');
        expect(askedToForget(fetchMock)).toBe(false);
        // a sign-out of one's own leaves the sign-in screen nothing to explain
        expect(wasDeviceDisconnected()).toBe(false);
      } finally {
        assign.mockRestore();
        held.remove();
      }
    },
    15_000,
  );

  it(
    'a device disconnected from elsewhere lets go of its notifications as it wipes — the server refuses it already',
    async () => {
      const held = installSubscription();
      const assign = vi.spyOn(globalThis.location, 'assign').mockImplementation(() => undefined);
      try {
        const { fetchMock } = renderAppAsUser('/home');
        await screen.findByTestId('screen-home', {}, { timeout: 5000 });
        const { getDeviceId } = await import('@/db/device');
        const disconnected = getDeviceId();
        expect(wasDeviceDisconnected()).toBe(false);
        globalThis.dispatchEvent(new CustomEvent('munni:device-revoked'));
        await waitFor(() => expect(held.unsubscribe).toHaveBeenCalled());
        await waitFor(() => expect(assign).toHaveBeenCalledWith('/#/login'));
        expect(askedToForget(fetchMock)).toBe(false);
        // #685: the server refuses the disconnected id for good — the next sign-in here comes as a new device
        expect(getDeviceId()).not.toBe(disconnected);
        // #685: the sign-in screen it lands on (the page may reload on the way) learns why
        expect(wasDeviceDisconnected()).toBe(true);
      } finally {
        assign.mockRestore();
        held.remove();
      }
    },
    15_000,
  );

  it(
    '#685: a disconnected device whose session ran out asks whether it was disconnected, and erases itself on a yes',
    async () => {
      const { markSessionExpired, resetSessionExpiryForTests } = await import('@/app/sessionExpiry');
      const assign = vi.spyOn(globalThis.location, 'assign').mockImplementation(() => undefined);
      const asked: unknown[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (!String(input).endsWith('/devices/standing')) return new Response('', { status: 401 });
          asked.push(JSON.parse(String(init?.body)));
          return new Response(JSON.stringify({ revoked: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }),
      );
      await new Promise((resolve) => {
        const req = indexedDB.deleteDatabase('munni_user_gone-user');
        req.onsuccess = req.onerror = req.onblocked = () => resolve(undefined);
      });
      const seeded = new MunniDB('munni_user_gone-user');
      await new Repo(new DexieBackend(seeded), new HlcClock('seed'), { trackOutbox: false }).upsert('space', 's-gone', 's-gone', {
        name: 'Mine',
        kind: 'personal',
        currency: 'EUR',
        periodType: 'month',
        periodDay: 1,
      });
      seeded.close();
      const { getDeviceId } = await import('@/db/device');
      const disconnected = getDeviceId();
      try {
        // the sign-in service refused the refresh: the grant was ended with the disconnect
        markSessionExpired();
        renderApp('/', { identity: { kind: 'user', sub: 'gone-user' } });

        await waitFor(() => expect(assign).toHaveBeenCalledWith('/#/login'), { timeout: 8000 });
        expect(asked).toEqual([{ sub: 'gone-user', deviceId: disconnected }]);
        expect(useSession.getState().identity).toBeNull();
        expect(wasDeviceDisconnected()).toBe(true);
        expect(getDeviceId()).not.toBe(disconnected);
        expect(await Dexie.exists('munni_user_gone-user')).toBe(false);
      } finally {
        assign.mockRestore();
        resetSessionExpiryForTests();
        vi.unstubAllGlobals();
      }
    },
    15_000,
  );

  it(
    'a signed-in OIDC user with 401s and no mintable token silently re-enters sign-in (capped)',
    async () => {
      const calls: string[] = [];
      setOidcSignIn(async (uri) => {
        calls.push(uri);
      });
      // the version question needs no sign-in and is answered; everything asked as the person is refused
      const health = JSON.stringify({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 });
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => (String(input).endsWith('/health') ? new Response(health) : new Response('', { status: 401 }))));
      await new Promise((resolve) => {
        const req = indexedDB.deleteDatabase('munni_user_heal-user');
        req.onsuccess = req.onerror = req.onblocked = () => resolve(undefined);
      });
      // a non-testAuth user: the self-heal only fires for real OIDC sessions whose client keys are gone while the server 401s
      renderApp('/', { identity: { kind: 'user', sub: 'heal-user' } });

      await waitFor(() => expect(calls.length).toBeGreaterThan(0), { timeout: 8000 });
      expect(calls[0]).toContain('/auth-callback');
      expect(sessionStorage.getItem('munni_auth_reheal')).toBe('1');
      setOidcSignIn(null);
    },
    15_000,
  );
});

const SPACE = 's-user';
const OTHER_DEVICE_DB = 'munni_other_device';

const dropDatabase = (name: string) =>
  new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });

const own = (id: string, needsReview: 0 | 1 = 0) => ({ id, spaceId: SPACE, feedSpaceId: undefined, needsReview });

const bootChain = () => (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;

/** the person's other device: its outbox is what this device's next pull brings */
function otherDevice() {
  const store = new DexieBackend(new MunniDB(OTHER_DEVICE_DB));
  return { store, repo: new Repo(store, new HlcClock('other'), { trackOutbox: true }) };
}

/** both devices start from one copy: the other device's ops so far land in this device's database */
async function shareCopy(other: ReturnType<typeof otherDevice>): Promise<Set<string>> {
  const ops = await other.store.outboxAll();
  const mine = new MunniDB(USER_TEST_DB);
  await new Repo(new DexieBackend(mine), new HlcClock('seed'), { trackOutbox: false }).applyRemoteOps(ops);
  mine.close();
  return new Set(ops.map((op) => op.opId));
}

/** a server that is unreachable until `reach()`, then hands on the other device's later ops and keeps what this device pushes */
function serverBehind(elsewhere: Op[]) {
  const state = { online: false, pushed: [] as Op[] };
  const head = elsewhere.length;
  const api = {
    'GET /sync/heads': () => (state.online ? [{ spaceId: SPACE, latestSeq: head }] : Promise.reject(new TypeError('Failed to fetch'))),
    [`GET /sync/${SPACE}/pull`]: (_body: unknown, url: URL) => {
      const since = Number(url.searchParams.get('since') ?? 0);
      return since < head ? { ops: elsewhere.slice(since), latestSeq: head, nextSince: head } : { ops: [], latestSeq: head };
    },
    [`POST /sync/${SPACE}/push`]: (body: unknown) => {
      state.pushed.push(...(body as { ops: Op[] }).ops);
      return { lastSeq: head };
    },
  };
  const reach = () => {
    state.online = true;
    window.dispatchEvent(new Event('online'));
  };
  return { api, state, reach };
}

const laterOps = async (other: ReturnType<typeof otherDevice>, shared: ReadonlySet<string>): Promise<Op[]> =>
  (await other.store.outboxAll()).filter((op) => !shared.has(op.opId)).sort((a, b) => a.hlc.localeCompare(b.hlc));

describe('DataProvider boot heals: the one-way folds need a copy the server confirmed', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await dropDatabase(USER_TEST_DB);
    await dropDatabase(OTHER_DEVICE_DB);
  });

  async function seedSpace(repo: Repo) {
    await repo.upsert('space', SPACE, SPACE, { name: 'Personal', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', SPACE, 'main', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
  }

  it('a start-up pass over the recurring costs that fails is reported to monitoring', async () => {
    vi.mocked(realignRecurringCategories).mockRejectedValueOnce(new Error('pass failed'));
    renderApp('/');
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await bootChain();
    expect(reportError).toHaveBeenCalledWith('recurring-realign', expect.any(Error));
  });

  it('a device that starts offline keeps its default accounts, so the review made on another device survives the next sync', async () => {
    const other = otherDevice();
    const pot = defaultAccountId(SPACE, 'saving');
    await seedSpace(other.repo);
    await other.repo.upsert('account', SPACE, 'real', { name: 'ASN Sparen', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await other.repo.upsert('account', SPACE, pot, { name: 'Default savings', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0, defaultFor: 'saving' });
    await other.repo.upsert('transaction', SPACE, 'aside1', {
      accountId: 'main', date: '2026-07-01', amountCents: -5000, currency: 'EUR', merchant: 'Set aside', catId: 'savingDeposit', needsReview: 0,
    });
    await writeTxTransform(other.repo, own('aside1'), { linkedAccountId: pot });
    const shared = await shareCopy(other);
    await retireDefaultAccounts(other.store, other.repo);
    await writeTxTransform(other.repo, own('aside1', 1), { linkedAccountId: 'real', needsReview: 0 });
    const server = serverBehind(await laterOps(other, shared));

    renderAppAsUser('/', { api: server.api });
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await bootChain();
    const db = new MunniDB(USER_TEST_DB);
    try {
      expect((await db.accounts.get(pot))?.deleted).toBe(0);
      expect(await db.transactions.get('aside1')).toMatchObject({ linkedAccountId: pot, needsReview: 0 });

      server.reach();
      await waitFor(async () => expect((await db.transactions.get('aside1'))?.linkedAccountId).toBe('real'), { timeout: 5000 });
      expect((await db.transactions.get('aside1'))?.needsReview).toBe(0);
      expect(await db.transactions.get(mintId('aside1', 'real'))).toMatchObject({ deleted: 0, accountId: 'real' });
      expect((await shownBalance(db, 'real'))).toBe(5000);
      expect(server.state.pushed.filter((op) => op.entityId === 'aside1' || op.entityId === mintId('aside1', pot) || op.entityId === mintId('aside1', 'real'))).toEqual([]);
    } finally {
      db.close();
      await other.store.destroy();
    }
  }, 20_000);

  it('a device that starts offline does not settle a loan from its old copy, so a payment linked on another device stays in the balance', async () => {
    const other = otherDevice();
    await seedSpace(other.repo);
    await other.repo.upsert('account', SPACE, 'loan', {
      name: 'ING Loan 1', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -1_000_000, openingCents: -1_000_000, originalCents: 1_000_000, balanceAsOf: '2026-10-01',
    });
    for (const [id, date] of [['p1', '2026-08-24'], ['p2', '2026-09-24'], ['p3', '2026-07-24']] as const) {
      await other.repo.upsert('transaction', SPACE, id, {
        accountId: 'main', date, amountCents: -6324, currency: 'EUR', merchant: 'Incasso lening', catId: 'loanRepayment', needsReview: 0,
      });
    }
    await writeTxTransform(other.repo, own('p1'), { linkedAccountId: 'loan' });
    await writeTxTransform(other.repo, own('p2'), { linkedAccountId: 'loan' });
    const shared = await shareCopy(other);
    await settlePristineLoans(other.store, other.repo);
    await writeTxTransform(other.repo, own('p3'), { linkedAccountId: 'loan' });
    const server = serverBehind(await laterOps(other, shared));

    renderAppAsUser('/', { api: server.api });
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await bootChain();
    const db = new MunniDB(USER_TEST_DB);
    try {
      expect(await db.accounts.get('loan')).toMatchObject({ balanceCents: -1_000_000, balanceAsOf: '2026-10-01' });

      server.reach();
      await waitFor(async () => expect((await db.transactions.get(mintId('p3', 'loan')))?.deleted).toBe(0), { timeout: 5000 });
      const legs = (await db.transactions.toArray()).filter((t) => t.deleted === 0 && t.accountId === 'loan');
      expect(legs).toHaveLength(3);
      expect((await shownBalance(db, 'loan'))).toBe(-1_000_000 + 3 * 6324);
      // only the move to an opening, which every writer derives alike, leaves the device for the loan
      const loanOps = server.state.pushed.filter((op) => op.entityId === 'loan');
      expect(loanOps.every((op) => Object.keys(op.fields).every((field) => field === 'openingCents' || field === 'openingDate'))).toBe(true);
    } finally {
      db.close();
      await other.store.destroy();
    }
  }, 20_000);

  it('a device that starts offline links no bare movement from its old copy, so the account picked on another device stays the counterparty', async () => {
    const other = otherDevice();
    await seedSpace(other.repo);
    await other.repo.upsert('account', SPACE, 'vak', { name: 'Vakantiepot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await other.repo.upsert('account', SPACE, 'real', { name: 'ASN Sparen', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await other.repo.upsert('transaction', SPACE, 'move1', {
      accountId: 'main', date: '2026-07-15', amountCents: -12_000, currency: 'EUR', merchant: 'Overboeking naar Vakantiepot', catId: 'transferOut', needsReview: 1,
    });
    const shared = await shareCopy(other);
    await writeTxTransform(other.repo, own('move1', 1), { linkedAccountId: 'real', catId: 'savingDeposit', needsReview: 0 });
    const server = serverBehind(await laterOps(other, shared));

    renderAppAsUser('/', { api: server.api });
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await bootChain();
    const db = new MunniDB(USER_TEST_DB);
    try {
      expect((await db.transactions.get('move1'))?.linkedAccountId ?? undefined).toBeUndefined();
      expect((await shownBalance(db, 'vak'))).toBe(0);

      server.reach();
      await waitFor(async () => expect((await db.transactions.get('move1'))?.linkedAccountId).toBe('real'), { timeout: 5000 });
      expect(await db.transactions.get(mintId('move1', 'real'))).toMatchObject({ deleted: 0, accountId: 'real' });
      expect((await shownBalance(db, 'real'))).toBe(12_000);
      expect((await shownBalance(db, 'vak'))).toBe(0);
      expect(server.state.pushed.filter((op) => op.entityId === 'move1' || op.entityId === mintId('move1', 'real') || op.entityId === mintId('move1', 'vak'))).toEqual([]);
    } finally {
      db.close();
      await other.store.destroy();
    }
  }, 20_000);

  it('#739: what a phone’s database took the place of goes only after a whole round with the server', async () => {
    const other = otherDevice();
    await seedSpace(other.repo);
    await shareCopy(other);
    const server = serverBehind([]);
    vi.mocked(storeProven).mockClear();

    renderAppAsUser('/', { api: server.api });
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await bootChain();
    try {
      expect(storeProven).not.toHaveBeenCalled();
      server.reach();
      await waitFor(() => expect(storeProven).toHaveBeenCalledWith(USER_TEST_DB, 'synced'), { timeout: 5000 });
    } finally {
      await other.store.destroy();
    }
  }, 20_000);

  it('#739: for an identity that never syncs, a start on the new one is enough', async () => {
    vi.mocked(storeProven).mockClear();
    renderApp('/');
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await waitFor(() => expect(storeProven).toHaveBeenCalledWith(expect.stringMatching(/^munni_/), 'demo'));
  }, 20_000);

  it('a device whose first round finished retires the defaults on the copy it pulled', async () => {
    const other = otherDevice();
    const pot = defaultAccountId(SPACE, 'saving');
    await seedSpace(other.repo);
    await other.repo.upsert('account', SPACE, pot, { name: 'Default savings', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0, defaultFor: 'saving' });
    await other.repo.upsert('transaction', SPACE, 'aside1', {
      accountId: 'main', date: '2026-07-01', amountCents: -5000, currency: 'EUR', merchant: 'Set aside', catId: 'savingDeposit', needsReview: 0,
    });
    await writeTxTransform(other.repo, own('aside1'), { linkedAccountId: pot });
    await shareCopy(other);
    const server = serverBehind([]);
    server.state.online = true;

    renderAppAsUser('/', { api: server.api });
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    const db = new MunniDB(USER_TEST_DB);
    try {
      await waitFor(async () => expect((await db.accounts.get(pot))?.deleted).toBe(1), { timeout: 5000 });
      await bootChain();
      expect(await db.transactions.get('aside1')).toMatchObject({ catId: 'savingDeposit', needsReview: 1 });
    } finally {
      db.close();
      await other.store.destroy();
    }
  }, 20_000);

  it('#804: a device whose first round finished reads a payment its bank stated no currency for in its account’s own', async () => {
    const other = otherDevice();
    await seedSpace(other.repo);
    await other.repo.upsert('transaction', SPACE, 'unstated', { accountId: 'main', date: '2026-07-01', amountCents: -1_250, currency: 'XXX', merchant: 'Corner shop', needsReview: 0 });
    await shareCopy(other);
    const server = serverBehind([]);
    server.state.online = true;

    renderAppAsUser('/', { api: server.api });
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    const db = new MunniDB(USER_TEST_DB);
    try {
      await waitFor(async () => expect(await db.transactions.get('unstated')).toMatchObject({ currency: 'EUR', amountCents: -1_250 }), { timeout: 5000 });
    } finally {
      db.close();
      await other.store.destroy();
    }
  }, 20_000);
});

describe('DataProvider: a write that changes what a shared event holds reaches the event’s other spaces while the app is open', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('a payment created with a shared event chosen in the form shows in the event’s other space without a restart', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events', {}, { timeout: 8000 });
    await bootChain();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('seed-picnic'), { trackOutbox: false });
    await seedRepo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await saveEvent(seedRepo, DEMO_SPACE_ID, 'ev-picnic', { name: 'Park picnic' });
    await shareEvent(seedRepo, 'ev-picnic', 'family');
    seed.close();
    cleanup();

    const app = renderApp('/transactions');
    await screen.findByTestId('tx-list', {}, { timeout: 8000 });
    // the start's own pass is over: what follows is the form's write alone
    await bootChain();
    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '12,50' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Picnic basket' } });
    fireEvent.click(screen.getByTestId('txform-event'));
    fireEvent.click(await screen.findByTestId('txform-event-ev-picnic'));
    await waitFor(() => expect(screen.getByTestId('txform-event').textContent).toContain('Park picnic'));
    fireEvent.click(screen.getByTestId('txform-save'));

    const db = new MunniDB('munni_demo');
    try {
      const claimed = async () => (await db.eventTxs.toArray()).find((claim) => claim.deleted === 0 && claim.title === 'Picnic basket');
      await waitFor(async () => expect((await claimed())?.claimSpaceId).toBe(DEMO_SPACE_ID), { timeout: 8000 });
      const claim = (await claimed())!;
      await app.router.navigate({ to: '/events/$eventId', params: { eventId: 'ev-picnic' }, search: { space: 'family' } as never });
      expect((await screen.findByTestId(`eventdetail-other-${claim.id}`, {}, { timeout: 8000 })).textContent).toContain('Picnic basket');
      // the space's name comes from a query of its own, which can land after the row
      await waitFor(() => expect(screen.getByTestId(`eventdetail-other-space-${claim.id}`).textContent).toBe('Demo'));
    } finally {
      db.close();
    }
  }, 30_000);
});

describe('usePulledRounds', () => {
  it('counts each round that brought rows, and lets go of the engine when unmounted', () => {
    let tell: ((rows: number) => void) | null = null;
    const engine = {
      onPulled: (listener: (rows: number) => void) => {
        tell = listener;
        return () => {
          tell = null;
        };
      },
    };
    const { result, unmount } = renderHook(() => usePulledRounds(engine));
    expect(result.current).toBe(0);
    act(() => tell!(3));
    expect(result.current).toBe(1);
    act(() => tell!(1));
    expect(result.current).toBe(2);
    unmount();
    expect(tell).toBeNull();
  });
});
