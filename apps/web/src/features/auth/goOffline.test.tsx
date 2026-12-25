// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repo } from '@/db/repo';
import type { MunniDB } from '@/db/schema';
import { USER_TEST_DB, USER_TEST_SUB, renderAppAsUser } from '@/test/harness';
import { useSession, identityKey } from '@/app/session';
import { listOfflineProfiles } from './offlineProfiles';
import { pendingConversion } from './goOfflineProgress';

// the device's profile registry can refuse a write (storage full, or blocked by the browser)
const registry = vi.hoisted(() => ({ refuses: false }));
vi.mock('./offlineProfiles', async (importOriginal) => {
  const real = await importOriginal<typeof import('./offlineProfiles')>();
  return {
    ...real,
    adoptOfflineProfile: (...args: Parameters<typeof real.adoptOfflineProfile>) => {
      if (registry.refuses) throw new DOMException('quota', 'QuotaExceededError');
      return real.adoptOfflineProfile(...args);
    },
  };
});

describe('Go offline (user identity, scripted server)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  const seedStore = async (more?: (repo: Repo, db: MunniDB) => Promise<void>) => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 'sh-1', 'sh-1', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('transaction', 'sh-1', 'tx-sh', { accountId: 'feedacct-1', date: '2026-07-01', amountCents: -500, currency: 'EUR', merchant: 'Bakery' });
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'ING Betaal',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    await more?.(repo, db);
    db.close();
  };

  /** the roles the server names: own space, a shared space, the own bank feed, and a partner's feed reached only through the shared space */
  const ROLES = { 's-user': 'owner', 'sh-1': 'contributor', 'feed-1': 'owner', 'feed-partner': 'reader' } as const;

  const seedPartnerAccount = () =>
    seedStore(async (repo, db) => {
      await repo.upsert('account', 'feed-partner', 'partneracct-1', {
        name: 'Partner ING',
        type: 'checking',
        source: 'connector',
        currency: 'EUR',
        balanceCents: 900,
      });
      await repo.upsert('accountLink', 'sh-1', 'link-partner', { feedSpaceId: 'feed-partner', accountId: 'partneracct-1' });
      await db.meta.put({ key: 'spaceRoles', value: ROLES });
    });

  const withPartnerFeed = (calls: string[]) => ({
    spaces: [{ id: 's-user', name: 'Personal' }],
    roles: ROLES,
    api: { ...api(calls), 'GET /me/spaces': () => Object.keys(ROLES) },
  });

  const api = (calls: string[]) => ({
    'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
    'GET /me/spaces': () => ['s-user', 'sh-1', 'feed-1'],
    'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
    'GET /me': () => ({ userId: '00000000-0000-0000-0000-000000000001', displayName: 'Okkes', picture: null }),
    'DELETE /me': () => {
      calls.push('delete-me');
      return { deleted: true };
    },
  });

  it('converts: rebinds the store, flips bank accounts to manual, purges dropped spaces, deletes server data', async () => {
    await seedStore(async (repo, db) => {
      await db.meta.put({ key: 'notifyOffSpaces', value: ['s-user'] });
      // events as an app before the update held them; they move into their own scopes at the start
      await repo.upsert('event', 'sh-1', 'ev-family', { name: 'Family trip' });
      await repo.upsert('event', 's-user', 'ev-mine', { name: 'Own trip' });
    });
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', { spaces: [{ id: 's-user', name: 'Personal' }], api: api(calls) });

    await screen.findByTestId('screen-go-offline');
    expect(screen.getByTestId('gooffline-keep-card')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('gooffline-drop-sh-1', {}, { timeout: 5000 }));

    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));

    await waitFor(() => expect(useSession.getState().identity?.kind).toBe('offline'), { timeout: 8000 });
    await screen.findByTestId('screen-home', {}, { timeout: 8000 });

    await waitFor(() => expect(calls).toContain('delete-me'));

    // the worker keeps no session of the account to sync the adopted store with
    const { readSwSession } = await import('@/sync/swSync');
    await waitFor(async () => expect(await readSwSession()).toBeNull());

    const profile = listOfflineProfiles()[0];
    expect(profile?.storeKey).toBe(`user_${USER_TEST_SUB}`);
    expect(identityKey({ kind: 'offline', profileId: profile.id })).toBe(`user_${USER_TEST_SUB}`);

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(
      async () => {
        expect((await db.accounts.get('feedacct-1'))?.source).toBe('manual');
        expect(await db.spaces.get('sh-1')).toBeUndefined();
        expect(await db.transactions.get('tx-sh')).toBeUndefined();
        // the account's muted spaces are not the profile's: no switch reaches them offline
        expect(await db.meta.get('notifyOffSpaces')).toBeUndefined();
        // an event goes with the space it was in; the kept space keeps its own
        expect(await db.eventInfos.get('ev-family')).toBeUndefined();
        expect((await db.eventInfos.get('ev-mine'))?.name).toBe('Own trip');
        expect((await db.activities.toArray()).filter((a) => a.kind === 'goOffline').map((a) => a.spaceId)).toEqual(['s-user']);
      },
      { timeout: 5000 },
    );
    db.close();
  }, 20_000);

  it('keeping the snapshot leaves the space locally; the server account is deleted either way', async () => {
    await seedStore();
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', { spaces: [{ id: 's-user', name: 'Personal' }], api: api(calls) });

    await screen.findByTestId('screen-go-offline');
    await screen.findByTestId('gooffline-keep-sh-1', {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));

    await waitFor(() => expect(useSession.getState().identity?.kind).toBe('offline'), { timeout: 8000 });
    // always a clean exit (user ruling) — but keepIdentity spares the login
    await waitFor(() => expect(calls).toContain('delete-me'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      expect((await db.spaces.get('sh-1'))?.name).toBe('Family');
      expect((await db.transactions.get('tx-sh'))?.merchant).toBe('Bakery');
    });
    db.close();
  }, 20_000);

  it('converts with another member’s connected account on the device: it continues by hand too, and the kept space stays whole', async () => {
    await seedPartnerAccount();
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', withPartnerFeed(calls));

    await screen.findByTestId('screen-go-offline');
    await screen.findByTestId('gooffline-keep-sh-1', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));

    await waitFor(() => expect(useSession.getState().identity?.kind).toBe('offline'), { timeout: 8000 });
    await waitFor(() => expect(calls).toContain('delete-me'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      expect((await db.accounts.get('feedacct-1'))?.source).toBe('manual');
      expect((await db.accounts.get('partneracct-1'))?.source).toBe('manual');
      expect((await db.spaces.get('sh-1'))?.name).toBe('Family');
      expect((await db.transactions.get('tx-sh'))?.merchant).toBe('Bakery');
    });
    db.close();
  }, 20_000);

  it('a device step that fails after the server confirmed stays where it was and finishes on try again', async () => {
    await seedPartnerAccount();
    const calls: string[] = [];
    registry.refuses = true;
    try {
      renderAppAsUser('/settings/go-offline', withPartnerFeed(calls));
      await screen.findByTestId('screen-go-offline');
      await screen.findByTestId('gooffline-keep-sh-1', {}, { timeout: 5000 });
      fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
      fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));

      expect(await screen.findByTestId('gooffline-step-device', {}, { timeout: 8000 })).toBeTruthy();
      await screen.findByTestId('gooffline-failed', {}, { timeout: 8000 });
      expect(calls).toEqual(['delete-me']);
      expect(listOfflineProfiles()).toHaveLength(0);
      expect(pendingConversion({ kind: 'user', sub: USER_TEST_SUB })?.step).toBe('device');
    } finally {
      registry.refuses = false;
    }
    fireEvent.click(screen.getByTestId('gooffline-retry'));
    await waitFor(() => expect(useSession.getState().identity?.kind).toBe('offline'), { timeout: 8000 });
    expect(calls).toEqual(['delete-me']);
    expect(pendingConversion({ kind: 'user', sub: USER_TEST_SUB })).toBeNull();
  }, 20_000);

  it('without a connection nothing starts: the screen says so and offers to try again', async () => {
    await seedStore();
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', { spaces: [{ id: 's-user', name: 'Personal' }], api: api(calls) });
    await screen.findByTestId('screen-go-offline');
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
      fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));
      expect(await screen.findByTestId('gooffline-no-connection', {}, { timeout: 8000 })).toBeTruthy();
      expect(screen.getByTestId('gooffline-retry')).toBeTruthy();
      expect(useSession.getState().identity?.kind).toBe('user');
      expect(calls).not.toContain('delete-me');
      expect(listOfflineProfiles()).toHaveLength(0);
      expect(pendingConversion({ kind: 'user', sub: USER_TEST_SUB })).toBeNull();
    } finally {
      online.mockRestore();
    }
  }, 20_000);

  it('a server that refuses the deletion leaves the account as it was and says so', async () => {
    await seedStore();
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: { ...api(calls), 'DELETE /me': () => new Response(null, { status: 500 }) },
    });
    await screen.findByTestId('screen-go-offline');
    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));

    expect(await screen.findByTestId('gooffline-refused', {}, { timeout: 8000 })).toBeTruthy();
    expect(useSession.getState().identity?.kind).toBe('user');
    expect(listOfflineProfiles()).toHaveLength(0);
    expect(pendingConversion({ kind: 'user', sub: USER_TEST_SUB })).toBeNull();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    expect((await db.accounts.get('feedacct-1'))?.source).toBe('connector');
    expect((await db.spaces.get('sh-1'))?.name).toBe('Family');
    db.close();
  }, 20_000);

  it('a deletion that got no answer is not counted: the step stays and is asked again', async () => {
    await seedStore();
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        ...api(calls),
        'DELETE /me': () => {
          throw new TypeError('Failed to fetch');
        },
      },
    });
    await screen.findByTestId('screen-go-offline');
    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));

    expect(await screen.findByTestId('gooffline-unconfirmed', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByTestId('gooffline-step-server')).toBeTruthy();
    expect(useSession.getState().identity?.kind).toBe('user');
    expect(listOfflineProfiles()).toHaveLength(0);
    expect(pendingConversion({ kind: 'user', sub: USER_TEST_SUB })?.step).toBe('server');
  }, 20_000);

  it('a conversion interrupted after the server confirmed is finished at the next start', async () => {
    await seedStore();
    localStorage.setItem(
      'munni_go_offline',
      JSON.stringify({ sub: USER_TEST_SUB, storeKey: `user_${USER_TEST_SUB}`, step: 'device', dropSpaceIds: ['sh-1'], profileName: 'Mine' }),
    );
    const calls: string[] = [];
    renderAppAsUser('/home', { spaces: [{ id: 's-user', name: 'Personal' }], api: api(calls) });

    await waitFor(() => expect(useSession.getState().identity?.kind).toBe('offline'), { timeout: 8000 });
    expect(calls).not.toContain('delete-me');
    expect(listOfflineProfiles()[0]?.name).toBe('Mine');
    expect(pendingConversion({ kind: 'user', sub: USER_TEST_SUB })).toBeNull();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      expect((await db.accounts.get('feedacct-1'))?.source).toBe('manual');
      expect(await db.spaces.get('sh-1')).toBeUndefined();
    });
    db.close();
  }, 20_000);

  it('the same login signing in again leaves the profile’s data alone: the fresh account gets a store of its own', async () => {
    await seedStore();
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', { spaces: [{ id: 's-user', name: 'Personal' }], api: api(calls) });
    await screen.findByTestId('screen-go-offline');
    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));
    await waitFor(() => expect(useSession.getState().identity?.kind).toBe('offline'), { timeout: 8000 });
    await screen.findByTestId('screen-home', {}, { timeout: 8000 });
    await waitFor(() => expect(calls).toContain('delete-me'));
    cleanup();

    // the server made the login a fresh account: another user id answers /me
    renderAppAsUser('/home', {
      spaces: [],
      api: {
        ...api(calls),
        'GET /me/spaces': () => [],
        'GET /me/feeds': () => [],
        'GET /me': () => ({ userId: '00000000-0000-0000-0000-000000000002', displayName: 'Okkes', picture: null }),
      },
    });
    const { MunniDB, identityDbName } = await import('@/db/schema');
    const fresh = identityDbName(identityKey({ kind: 'user', sub: USER_TEST_SUB }));
    expect(fresh).not.toBe(USER_TEST_DB);
    const own = new MunniDB(fresh);
    await waitFor(async () => expect((await own.meta.get('boundUserId'))?.value).toBe('00000000-0000-0000-0000-000000000002'), { timeout: 8000 });
    own.close();

    const kept = new MunniDB(USER_TEST_DB);
    expect((await kept.accounts.get('feedacct-1'))?.source).toBe('manual');
    expect(await kept.spaces.get('s-user')).toBeTruthy();
    kept.close();
    expect(listOfflineProfiles()).toHaveLength(1);
  }, 30_000);

  it('fetches what the server holds before its copy is deleted: a space another device made is on this one first (#499)', async () => {
    await seedStore();
    const calls: string[] = [];
    const server = [{ id: 's-user', name: 'Personal' }];
    renderAppAsUser('/settings/go-offline', {
      spaces: server,
      api: { ...api(calls), 'GET /me/spaces': () => [...server.map((s) => s.id), 'sh-1', 'feed-1'] },
    });
    await screen.findByTestId('screen-go-offline');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    // the device's own round is past asking the server what exists
    await waitFor(async () => expect(await db.spaces.get('s-user')).toBeTruthy(), { timeout: 8000 });
    server.push({ id: 's-late', name: 'Made on the phone' });

    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));
    await waitFor(() => expect(useSession.getState().identity?.kind).toBe('offline'), { timeout: 8000 });
    await waitFor(() => expect(calls).toContain('delete-me'));

    expect((await db.spaces.get('s-late'))?.name).toBe('Made on the phone');
    db.close();
  }, 30_000);

  it('a server that cannot be asked keeps the account as it is: nothing converted, nothing deleted, and the screen says why (#499)', async () => {
    await seedStore();
    const calls: string[] = [];
    renderAppAsUser('/settings/go-offline', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        ...api(calls),
        'GET /sync/heads': () => {
          throw new TypeError('Failed to fetch');
        },
      },
    });
    await screen.findByTestId('screen-go-offline');
    fireEvent.click(screen.getByTestId('gooffline-open-confirm'));
    fireEvent.click(await screen.findByTestId('gooffline-confirm', {}, { timeout: 5000 }));

    expect(await screen.findByTestId('gooffline-behind', {}, { timeout: 8000 })).toBeTruthy();
    expect(useSession.getState().identity?.kind).toBe('user');
    expect(calls).not.toContain('delete-me');
    expect(listOfflineProfiles()).toHaveLength(0);
  }, 30_000);

  it('converts happily next to an existing offline profile (arc 8)', async () => {
    await seedStore();
    localStorage.setItem(
      'munni_offline_profiles',
      JSON.stringify([{ id: 'p1', name: 'Existing', createdAt: 1 }]),
    );
    renderAppAsUser('/settings/go-offline', { spaces: [{ id: 's-user', name: 'Personal' }], api: api([]) });

    await screen.findByTestId('screen-go-offline');
    expect(screen.queryByTestId('gooffline-blocked')).toBeNull();
    expect((screen.getByTestId('gooffline-open-confirm') as HTMLButtonElement).disabled).toBe(false);
  }, 15_000);
});
