// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB, identityDbName } from '@/db/schema';
import { settingsArrived } from '@/lib/settingsBus';
import { HlcClock } from '@/sync/hlc';
import { RESTORED_KEY } from '@/sync/generation';
import type { RestoredNotice } from '@/sync/generation';
import { HELD_CONNECTIONS_KEY, noteHeld } from '@/application/heldConnections';
import { storeFeedId } from '@/domain/feedIds';
import { USER_TEST_DB, USER_TEST_SUB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';

const SPACE = 's-home';
const spaces = [{ id: SPACE, name: 'Home', kind: 'shared' as const, role: 'owner' as const }];

async function seed(notice?: RestoredNotice) {
  const db = new MunniDB(USER_TEST_DB);
  await db.meta.put({ key: 'activeSpaceId', value: SPACE });
  if (notice) await db.meta.put({ key: RESTORED_KEY, value: notice });
  const repo = new Repo(new DexieBackend(db), new HlcClock('seed829'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
  db.close();
}

async function storedNotice(): Promise<unknown> {
  const db = new MunniDB(USER_TEST_DB);
  try {
    return (await db.meta.get(RESTORED_KEY))?.value;
  } finally {
    db.close();
  }
}

describe('#829: what a device says after the server was put back from a backup', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('says once what it sent back and what stays on this device only, and nothing again after it was read', async () => {
    await seed({ mode: 'recover', sent: 3, taken: 7, kept: ['Trip', ''], removed: [] });
    renderAppAsUser('/', { spaces });

    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    expect(document.body.textContent).toContain('The server was restored from a backup');
    expect(sheet.textContent).toContain('This device still held 3 changes the backup did not have, and sent them back.');
    expect(sheet.textContent).toContain('“Trip” is not on the server any more.');
    expect(sheet.textContent).toContain('Some of your data is not on the server any more.');
    // rows that went back to the server's own are no news after a recovery
    expect(sheet.textContent).not.toContain('7');

    fireEvent.click(screen.getByTestId('server-restored-ok'));
    await waitFor(() => expect(screen.queryByTestId('server-restored-sheet')).toBeNull());
    expect(await storedNotice()).toBeUndefined();
  }, 25_000);

  it('after a rollback it says what went back and what was taken off, in the person’s language and with a singular', async () => {
    await seed({ mode: 'rollback', sent: 0, taken: 1, kept: [], removed: ['Reis'] });
    renderAppAsUser('/', { spaces });
    localStorage.setItem('munni_lang', 'nl');
    act(() => settingsArrived());

    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    await waitFor(() => expect(document.body.textContent).toContain('De server is teruggezet naar een eerdere stand'));
    expect(sheet.textContent).toContain('Eén onderdeel op dit apparaat is mee teruggegaan.');
    expect(sheet.textContent).toContain('‘Reis’ hoorde niet bij die stand en is van dit apparaat gehaald.');
  }, 25_000);

  it('changes that were never sent are named first, with the way to where the person decides', async () => {
    await seed({ mode: 'rollback', sent: 0, taken: 0, kept: [], removed: [] });
    const db = new MunniDB(USER_TEST_DB);
    const op = { opId: 'op-h1', spaceId: SPACE, entity: 'goal', entityId: 'g-made-up', fields: { name: 'Made up' }, hlc: new HlcClock('seed829').now() };
    await db.meta.put({ key: `heldOps_${SPACE}`, value: { ops: [op], lacking: [], mine: true } });
    db.close();
    renderAppAsUser('/', { spaces });

    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    expect(sheet.textContent).toContain('One change made on this device before that was not sent. It stays here until you decide on the Sync page.');
    fireEvent.click(screen.getByTestId('server-restored-to-sync'));
    expect(await screen.findByTestId('sync-page-held-changes', undefined, { timeout: 5000 })).toBeTruthy();
    await waitFor(async () => expect(await storedNotice()).toBeUndefined());
  }, 25_000);

  it('an owner whose server stands with the access of the backup is asked to look at it, with the way to the spaces', async () => {
    await seed({ mode: 'recover', sent: 0, taken: 0, kept: [], removed: [], checkAccess: true });
    renderAppAsUser('/', { spaces });
    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    expect(sheet.textContent).toContain('Check who has access to your shared spaces');
    fireEvent.click(screen.getByTestId('server-restored-to-spaces'));
    expect(await screen.findByTestId('screen-spaces', undefined, { timeout: 5000 })).toBeTruthy();
  }, 25_000);

  it('a device with nothing to tell shows nothing', async () => {
    await seed();
    renderAppAsUser('/', { spaces });
    await screen.findByTestId('home-screen', undefined, { timeout: 8000 }).catch(() => null);
    expect(screen.queryByTestId('server-restored-sheet')).toBeNull();
  }, 25_000);
});

describe('#890: the notice says that connections wait for their owner', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  const LINE = 'on hold until you say';
  const NOTHING_ELSE: RestoredNotice = { mode: 'recover', sent: 0, taken: 0, kept: [], removed: [] };

  async function withStore<T>(work: (backend: DexieBackend) => Promise<T>): Promise<T> {
    const db = new MunniDB(USER_TEST_DB);
    try {
      return await work(new DexieBackend(db));
    } finally {
      db.close();
    }
  }

  const connect = (ids: string[]) =>
    withStore(async (backend) => {
      const repo = new Repo(backend, new HlcClock('seed890'), { trackOutbox: false });
      for (const id of ids) await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), id, { store: 'mock-shop', kind: 'store', displayName: id, connectedAt: '2026-09-01', status: 'ok' });
    });
  const hold = (id: string, held: boolean) => withStore((backend) => noteHeld(backend, id, held));

  it('the line leads to the sheet that lists them, from any screen, and the notice is read with it', async () => {
    await seed({ ...NOTHING_ELSE, sent: 3, checkAccess: true });
    await connect(['c-shop', 'c-other']);
    await hold('c-shop', true);
    await hold('c-other', true);
    const { router } = renderAppAsUser('/spaces', { spaces });

    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    await waitFor(() => expect(sheet.textContent).toContain('Your connections are on hold until you say they are still wanted.'));
    expect(sheet.textContent).toContain('sent them back');
    expect(screen.getByTestId('server-restored-to-spaces')).toBeTruthy();
    fireEvent.click(screen.getByTestId('server-restored-to-connections'));
    await screen.findByTestId('quick-sync-held-c-shop', undefined, { timeout: 8000 });
    expect(screen.getByTestId('quick-sync-held-c-other')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/home');
    await waitFor(() => expect(screen.queryByTestId('server-restored-sheet')).toBeNull());
    expect(await storedNotice()).toBeUndefined();
  }, 25_000);

  it('read on Home it opens the sheet right there', async () => {
    await seed({ ...NOTHING_ELSE, sent: 3 });
    await connect(['c-shop']);
    await hold('c-shop', true);
    renderAppAsUser('/', { spaces });
    fireEvent.click(await screen.findByTestId('server-restored-to-connections', undefined, { timeout: 8000 }));
    await screen.findByTestId('quick-sync-held-c-shop', undefined, { timeout: 8000 });
    await waitFor(async () => expect(await storedNotice()).toBeUndefined());
  }, 25_000);

  it('a hold learned or lifted while the notice stands brings the line and takes it away', async () => {
    await seed({ ...NOTHING_ELSE, sent: 3 });
    await connect(['c-shop']);
    renderAppAsUser('/', { spaces });
    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    expect(sheet.textContent).not.toContain(LINE);
    expect(screen.queryByTestId('server-restored-to-connections')).toBeNull();

    await hold('c-shop', true);
    await waitFor(() => expect(sheet.textContent).toContain('One of your connections is on hold'), { timeout: 8000 });
    await hold('c-shop', false);
    await waitFor(() => expect(sheet.textContent).not.toContain(LINE), { timeout: 8000 });
    expect(screen.queryByTestId('server-restored-to-connections')).toBeNull();
    expect(sheet.textContent).toContain('sent them back');
  }, 30_000);

  it('a restore that had nothing else to tell is told once a hold is known, and not before', async () => {
    await seed(NOTHING_ELSE);
    await connect(['c-shop']);
    renderAppAsUser('/', { spaces });
    await screen.findByTestId('screen-home', undefined, { timeout: 8000 });
    expect(screen.queryByTestId('server-restored-sheet')).toBeNull();
    await hold('c-shop', true);
    expect((await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 })).textContent).toContain(LINE);
  }, 25_000);

  it('a connection that is not the person’s own is not in the notice', async () => {
    await seed({ ...NOTHING_ELSE, sent: 3 });
    await withStore(async (backend) => {
      const repo = new Repo(backend, new HlcClock('seed891'), { trackOutbox: false });
      await repo.upsert('storeConnLink', SPACE, 'link-theirs', { instanceId: 'c-theirs', store: 'mock-shop', displayName: 'Van een ander', feedSpaceId: 'feed-theirs' });
    });
    await connect(['c-shop']);
    await hold('c-theirs', true);
    renderAppAsUser('/', { spaces });
    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    // the count follows what is remembered, and stays at the one that is theirs
    await hold('c-shop', true);
    await waitFor(() => expect(sheet.textContent).toContain('One of your connections is on hold'), { timeout: 8000 });
  }, 25_000);

  it('a profile that lives on this device alone is told nothing of a hold it once had', async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('storeConn', 'feed-old', 'c-shop', { store: 'mock-shop', displayName: 'c-shop', connectedAt: '2026-09-01', status: 'ok' });
    });
    if (identity.kind !== 'offline') throw new Error('not an offline profile');
    const db = new MunniDB(identityDbName(`offline_${identity.profileId}`));
    await db.meta.put({ key: HELD_CONNECTIONS_KEY, value: ['c-shop'] });
    await db.meta.put({ key: RESTORED_KEY, value: { ...NOTHING_ELSE, sent: 3 } });
    db.close();
    renderApp('/', { identity });
    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    await screen.findByTestId('screen-home', undefined, { timeout: 8000 });
    expect(sheet.textContent).not.toContain(LINE);
    expect(screen.queryByTestId('home-quick-sync')).toBeNull();
  }, 25_000);
});
