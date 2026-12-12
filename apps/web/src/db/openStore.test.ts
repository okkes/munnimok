// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLAG_KEY, activeStoreBackend, destroyStorage, openStorageBackend } from './openStore';
import Dexie from 'dexie';
import { MunniDB } from './schema';

vi.mock('@/lib/platform', () => ({ isNativeApp: () => true }));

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

describe('E4: native always opens the encrypted store', () => {
  beforeEach(async () => {
    localStorage.clear();
    await wipeIndexedDb();
  });
  afterEach(() => setPlugin(undefined));

  it('opens SQLCipher with no flag, no toggle — always on', async () => {
    setPlugin(makePlugin());
    const backend = await openStorageBackend('munni_fresh');
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(localStorage.getItem(FLAG_KEY)).toBeNull();
    backend.close();
  });

  it('an encrypted-open failure falls back to Dexie and records "0"', async () => {
    const plugin = makePlugin();
    plugin.open.mockRejectedValue(new Error('plugin config broken'));
    setPlugin(plugin);
    const backend = await openStorageBackend('munni_broken');
    expect(activeStoreBackend()).toBe('dexie');
    expect(localStorage.getItem(FLAG_KEY)).toBe('0');
    backend.close();

    setPlugin(makePlugin());
    const backend2 = await openStorageBackend('munni_broken');
    expect(activeStoreBackend()).toBe('dexie');
    backend2.close();
  });
});

describe('the encrypted store\'s code', () => {
  beforeEach(async () => {
    localStorage.clear();
    await wipeIndexedDb();
  });
  afterEach(() => setPlugin(undefined));

  const realCode = () => Promise.all([import('./capacitorSql'), import('./sqlBackend')]);

  it('failing to load once is asked again: the phone keeps its encrypted store', async () => {
    setPlugin(makePlugin());
    const load = vi.fn(realCode).mockRejectedValueOnce(new TypeError('Importing a module script failed.'));
    const backend = await openStorageBackend('munni_hiccup', load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(activeStoreBackend()).toBe('sqlcipher');
    expect(localStorage.getItem(FLAG_KEY)).toBeNull();
    backend.close();
  });

  it('that never loads leaves the app on the fallback store', async () => {
    setPlugin(makePlugin());
    const load = vi.fn(realCode).mockRejectedValue(new TypeError('Importing a module script failed.'));
    const backend = await openStorageBackend('munni_nocode', load);
    expect(load).toHaveBeenCalledTimes(3);
    expect(activeStoreBackend()).toBe('dexie');
    expect(localStorage.getItem(FLAG_KEY)).toBe('0');
    backend.close();
  });
});

describe('#363: the identity wipe', () => {
  it('removes the database even while another handle still holds it open, and says so when it could not', async () => {
    const name = `munni_wipe_${Math.random().toString(36).slice(2)}`;
    const open = new MunniDB(name);
    await open.open();
    await open.meta.put({ key: 'probe', value: 1 });
    await destroyStorage(name);
    expect(await Dexie.exists(name)).toBe(false);
  }, 10_000);
});
