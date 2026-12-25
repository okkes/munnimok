import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROFILE_META_KEY, PROFILE_PENDING_KEY } from '@/application/profileSync';
import { setDisplayCurrency } from './displayCurrencyPref';

const memoryMeta = (seed: Record<string, unknown>) => {
  const rows = new Map(Object.entries(seed));
  return {
    rows,
    metaGet: async (key: string) => (rows.has(key) ? { key, value: rows.get(key) } : undefined),
    metaPut: async (key: string, value: unknown) => void rows.set(key, value),
    metaDelete: async (key: string) => void rows.delete(key),
  };
};

describe('the display currency picked on Home', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('applies here at once and, unsent, stays queued for the account instead of being lost', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    const store = memoryMeta({ [PROFILE_META_KEY]: { name: 'Test Person' } });
    expect(await setDisplayCurrency(store, 'user', 'USD')).toBe('local');
    expect(store.rows.get(PROFILE_META_KEY)).toMatchObject({ name: 'Test Person', displayCurrency: 'USD' });
    expect(store.rows.get(PROFILE_PENDING_KEY)).toMatchObject({ displayName: 'Test Person', displayCurrency: 'USD' });
  });

  it('a profile that never reaches an account keeps the choice on this device alone', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const store = memoryMeta({});
    expect(await setDisplayCurrency(store, 'offline', 'GBP')).toBe('saved');
    expect(store.rows.get(PROFILE_META_KEY)).toMatchObject({ displayCurrency: 'GBP' });
    expect(store.rows.has(PROFILE_PENDING_KEY)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
