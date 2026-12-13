// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { HlcClock } from '@/sync/hlc';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import type { StorageBackend } from './backend';
import { activeStoreBackend, destroyStorage, dropFallbackCopy, openStorageBackend } from './openStore';
import type { OpenOptions } from './openStore';
import { Repo } from './repo';
import { MunniDB } from './schema';
import type { SqlExecutor } from './sqlBackend';
import { LEGACY_FLAG_KEY, readAway, writeAway } from './storeHome';

vi.mock('@/lib/platform', () => ({ isNativeApp: () => true }));
vi.mock('@/lib/report', () => ({ reportError: vi.fn() }));

const makePlugin = () => ({
  isSecretStored: vi.fn().mockResolvedValue({ result: true }),
  setEncryptionSecret: vi.fn().mockResolvedValue(undefined),
  createConnection: vi.fn().mockResolvedValue(undefined),
  open: vi.fn().mockResolvedValue(undefined),
  run: vi.fn().mockResolvedValue(undefined),
  query: vi.fn().mockResolvedValue({ values: [] }),
  beginTransaction: vi.fn().mockResolvedValue(undefined),
  commitTransaction: vi.fn().mockResolvedValue(undefined),
  rollbackTransaction: vi.fn().mockResolvedValue(undefined),
  closeConnection: vi.fn().mockResolvedValue(undefined),
  deleteDatabase: vi.fn().mockResolvedValue(undefined),
});

const setPlugin = (plugin: unknown) => {
  (globalThis as { Capacitor?: unknown }).Capacitor = plugin ? { Plugins: { CapacitorSQLite: plugin } } : undefined;
};

const wipeIndexedDb = async () => {
  for (const db of await indexedDB.databases()) if (db.name) indexedDB.deleteDatabase(db.name);
};

const realCode = () => Promise.all([import('./capacitorSql'), import('./sqlBackend')]);

const MINUTE = 60_000;
const SPACE = 's1';
const START = 1_800_000_000_000;

// one phone's encrypted store, kept across app starts: every start opens the same database again, unless it is told
// not to open
async function encryptedStore() {
  const SQL = await sqlJs();
  const base = sqlJsExecutor(new SQL.Database());
  const executor: SqlExecutor = { ...base, close: vi.fn(async () => undefined), destroy: vi.fn(async () => undefined) };
  const state = { opens: true };
  const open = vi.fn(async () => {
    if (!state.opens) throw new Error('the encrypted store would not open');
    return executor;
  });
  const load: NonNullable<OpenOptions['load']> = async () => {
    const [capacitor, sql] = await realCode();
    return [{ ...capacitor, openEncryptedExecutor: open }, sql];
  };
  return { executor, open, load, state };
}

const writer = (store: StorageBackend, device: string) => new Repo(store, new HlcClock(device), { trackOutbox: true });
const account = (name: string) => ({ name, type: 'checking' as const, balanceCents: 100 });

beforeEach(async () => {
  localStorage.clear();
  await wipeIndexedDb();
  setPlugin(makePlugin());
});
afterEach(() => setPlugin(undefined));

describe('E4: native always opens the encrypted store', () => {
  it('opens SQLCipher with no toggle, and nothing says the database is away', async () => {
    const backend = await openStorageBackend('munni_fresh');
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(readAway('munni_fresh')).toBeNull();
    backend.close();
  });

  it('a store that will not open leaves THAT database on the fallback store, and every other one where it was', async () => {
    const plugin = makePlugin();
    plugin.open.mockRejectedValueOnce(new Error('plugin config broken'));
    setPlugin(plugin);
    const backend = await openStorageBackend('munni_broken', { now: () => START });
    expect(activeStoreBackend()).toBe('dexie');
    expect(readAway('munni_broken')).toEqual({ since: START, tries: 0, nextTryAt: START + 10 * MINUTE });
    backend.close();

    const other = await openStorageBackend('munni_other', { now: () => START });
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(readAway('munni_other')).toBeNull();
    other.close();
  });
});

describe('the encrypted store\'s code', () => {
  it('failing to load once is asked again: the phone keeps its encrypted store', async () => {
    const load = vi.fn(realCode).mockRejectedValueOnce(new TypeError('Importing a module script failed.'));
    const backend = await openStorageBackend('munni_hiccup', { load });
    expect(load).toHaveBeenCalledTimes(2);
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(readAway('munni_hiccup')).toBeNull();
    backend.close();
  });

  it('that never loads leaves the app on the fallback store', async () => {
    const load = vi.fn(realCode).mockRejectedValue(new TypeError('Importing a module script failed.'));
    const backend = await openStorageBackend('munni_nocode', { load });
    expect(load).toHaveBeenCalledTimes(3);
    expect(activeStoreBackend()).toBe('dexie');
    expect(readAway('munni_nocode')).not.toBeNull();
    backend.close();
  });
});

describe('#739: a phone on its fallback store goes back by itself', () => {
  const NAME = 'munni_away';

  // the phone falls back at START and its person goes on working on the fallback copy
  async function fallenBack(phone: Awaited<ReturnType<typeof encryptedStore>>) {
    phone.state.opens = false;
    const fallback = await openStorageBackend(NAME, { load: phone.load, now: () => START });
    expect(activeStoreBackend()).toBe('dexie');
    await writer(fallback, 'on-fallback').upsert('account', SPACE, 'a1', account('Made on the fallback copy'));
    await fallback.metaPut('activeSpaceId', SPACE);
    await fallback.metaPut('lastSyncAt', START);
    fallback.close();
    phone.state.opens = true;
  }

  it('not before its wait is over; then the copy moves, the store is the encrypted one, and the fallback copy still stands', async () => {
    const phone = await encryptedStore();
    await fallenBack(phone);
    phone.open.mockClear();

    const early = await openStorageBackend(NAME, { load: phone.load, now: () => START + 9 * MINUTE });
    expect(activeStoreBackend()).toBe('dexie');
    expect(phone.open).not.toHaveBeenCalled();
    early.close();

    const steps: number[] = [];
    const home = await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 11 * MINUTE, onReturn: (done) => steps.push(done) });
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(await home.get('account', 'a1')).toMatchObject({ name: 'Made on the fallback copy' });
    expect((await home.metaGet('activeSpaceId'))?.value).toBe(SPACE);
    expect(await home.outboxAll()).toHaveLength(1);
    expect(steps.at(-1)).toBe(4);
    expect(readAway(NAME)).toMatchObject({ since: START, movedAt: START + 11 * MINUTE });
    expect(await Dexie.exists(NAME)).toBe(true);
  });

  it('a copy no round with the server has ended on stays where it is, and that is not counted as a try', async () => {
    const phone = await encryptedStore();
    phone.state.opens = false;
    (await openStorageBackend(NAME, { load: phone.load, now: () => START })).close();
    phone.state.opens = true;
    phone.open.mockClear();

    const half = await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 11 * MINUTE });
    expect(activeStoreBackend()).toBe('dexie');
    expect(phone.open).not.toHaveBeenCalled();
    expect(readAway(NAME)).toEqual({ since: START, tries: 0, nextTryAt: START + 10 * MINUTE });
    await half.metaPut('lastSyncAt', START + 12 * MINUTE);
    half.close();

    await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 13 * MINUTE });
    expect(activeStoreBackend()).toBe('sqlcipher');
  });

  it('the fallback copy is dropped only once the encrypted store has proven itself — and then the database is home', async () => {
    const phone = await encryptedStore();
    await fallenBack(phone);

    await dropFallbackCopy(NAME);
    expect(await Dexie.exists(NAME)).toBe(true);
    expect(readAway(NAME)).not.toBeNull();

    await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 11 * MINUTE });
    await dropFallbackCopy(NAME);
    expect(await Dexie.exists(NAME)).toBe(false);
    expect(readAway(NAME)).toBeNull();

    await dropFallbackCopy(NAME);
    expect(readAway(NAME)).toBeNull();
  });

  it('a way back cut short counts as one that did not arrive: the next start waits, and the fallback copy is whole', async () => {
    const phone = await encryptedStore();
    await fallenBack(phone);
    let closed: (reason: Error) => void = () => undefined;
    phone.open.mockImplementationOnce(() => new Promise<SqlExecutor>((_, reject) => (closed = reject)));

    const cutShort = openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 11 * MINUTE });
    await vi.waitFor(() => expect(phone.open).toHaveBeenCalledTimes(2));
    // the app is closed here: what the next start reads is already written
    expect(readAway(NAME)).toEqual({ since: START, tries: 1, nextTryAt: START + 11 * MINUTE + 60 * MINUTE });
    closed(new Error('the app was closed'));
    (await cutShort).close();

    const next = await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 30 * MINUTE });
    expect(activeStoreBackend()).toBe('dexie');
    expect(await next.get('account', 'a1')).toMatchObject({ name: 'Made on the fallback copy' });
    next.close();
  });

  it('a copy that does not arrive whole leaves the phone on its fallback copy, and asks again later', async () => {
    const phone = await encryptedStore();
    await fallenBack(phone);
    const run = phone.executor.run.bind(phone.executor);
    phone.executor.run = async (sql, params) => {
      if (sql.startsWith('INSERT') && sql.includes('meta')) throw new Error('disk full');
      await run(sql, params);
    };
    phone.executor.batch = async (statements) => {
      for (const statement of statements) await phone.executor.run(statement.sql, statement.params);
    };

    const stays = await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 11 * MINUTE });
    expect(activeStoreBackend()).toBe('dexie');
    expect(phone.executor.close).toHaveBeenCalled();
    expect(readAway(NAME)).toMatchObject({ tries: 1 });
    expect(readAway(NAME)?.movedAt).toBeUndefined();
    expect(await stays.get('account', 'a1')).toMatchObject({ name: 'Made on the fallback copy' });
    stays.close();
  });

  it('a store that fails again after the move: the phone runs on the fallback copy it kept, and what was made in between comes along on the next way back', async () => {
    const phone = await encryptedStore();
    await fallenBack(phone);
    const home = await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 11 * MINUTE });
    await writer(home, 'at-home').upsert('account', SPACE, 'a2', account('Made after the move, never sent'));

    phone.state.opens = false;
    const again = await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 20 * MINUTE });
    expect(activeStoreBackend()).toBe('dexie');
    expect(readAway(NAME)).toEqual({ since: START + 20 * MINUTE, tries: 0, nextTryAt: START + 30 * MINUTE });
    expect(await again.get('account', 'a1')).toBeDefined();
    expect(await again.get('account', 'a2')).toBeUndefined();
    again.close();

    phone.state.opens = true;
    const back = await openStorageBackend(NAME, { load: phone.load, syncs: true, now: () => START + 31 * MINUTE });
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(await back.get('account', 'a2')).toMatchObject({ name: 'Made after the move, never sent' });
    expect(await back.outboxAll()).toHaveLength(2);
  });

  it('the old device-wide switch: the copy it left on the fallback store goes home at the next start, and the switch is gone', async () => {
    const phone = await encryptedStore();
    const old = new MunniDB('munni_old');
    await old.meta.put({ key: 'activeSpaceId', value: SPACE });
    await old.meta.put({ key: 'lastSyncAt', value: START });
    old.close();
    const second = new MunniDB('munni_second');
    await second.open();
    second.close();
    localStorage.setItem(LEGACY_FLAG_KEY, '0');

    const home = await openStorageBackend('munni_old', { load: phone.load, syncs: true, now: () => START });
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect((await home.metaGet('activeSpaceId'))?.value).toBe(SPACE);
    expect(readAway('munni_old')).toMatchObject({ since: 0, movedAt: START });
    expect(readAway('munni_second')).toEqual({ since: 0, tries: 0, nextTryAt: 0 });
    expect(localStorage.getItem(LEGACY_FLAG_KEY)).toBeNull();
  });
});

describe('the identity wipe', () => {
  it('#363: removes the database even while another handle still holds it open, and says so when it could not', async () => {
    const name = `munni_wipe_${Math.random().toString(36).slice(2)}`;
    const open = new MunniDB(name);
    await open.open();
    await open.meta.put({ key: 'probe', value: 1 });
    await destroyStorage(name);
    expect(await Dexie.exists(name)).toBe(false);
  }, 10_000);

  it('#739: takes both copies of a database that is on its way back, and its key', async () => {
    const plugin = makePlugin();
    setPlugin(plugin);
    const fallback = new MunniDB('munni_both');
    await fallback.meta.put({ key: 'probe', value: 1 });
    fallback.close();
    writeAway('munni_both', { since: 1, tries: 2, nextTryAt: 3 });

    await destroyStorage('munni_both');

    expect(plugin.deleteDatabase).toHaveBeenCalledTimes(1);
    expect(await Dexie.exists('munni_both')).toBe(false);
    expect(readAway('munni_both')).toBeNull();
  });

  it('#739: an encrypted store out of reach is marked, and the way back empties it without bringing its rows to the next person', async () => {
    const phone = await encryptedStore();
    const earlier = await openStorageBackend('munni_erased', { load: phone.load, now: () => START });
    await writer(earlier, 'earlier').upsert('account', SPACE, 'theirs', account('The erased person'));

    const plugin = makePlugin();
    plugin.open.mockRejectedValue(new Error('the encrypted store would not open'));
    setPlugin(plugin);
    writeAway('munni_erased', { since: START, tries: 0, nextTryAt: START + 10 * MINUTE });
    await destroyStorage('munni_erased');
    expect(readAway('munni_erased')).toMatchObject({ wiped: true, nextTryAt: 0 });

    const next = await openStorageBackend('munni_erased', { load: phone.load, now: () => START + MINUTE });
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(await next.get('account', 'theirs')).toBeUndefined();
    expect(await next.outboxAll()).toEqual([]);
  });

  it('#739: a store the app runs on that cannot be reached fails the wipe out loud', async () => {
    const plugin = makePlugin();
    plugin.open.mockRejectedValue(new Error('the encrypted store would not open'));
    setPlugin(plugin);
    await expect(destroyStorage('munni_current')).rejects.toThrow('would not open');
  });
});
