// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { currencyOfRows, nameRowCurrencies, namesNoCurrency } from './accountCurrency';

const FEED = 'feed-wallet';
const SEEN = '0mxa00001-0000-server';

describe('an account whose bank states no currency', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function opened(accountCurrency: string) {
    const store = new DexieBackend(new MunniDB(`munni_account_currency_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('ac'), { trackOutbox: true });
    const row = (id: string, currency: string | undefined, accountId = 'wallet') => ({
      entity: 'transaction' as const,
      entityId: id,
      hlc: SEEN,
      fields: { accountId, date: '2026-07-05', amountCents: -1_250, merchant: 'Shop', needsReview: 0, ...(currency === undefined ? {} : { currency }) },
    });
    await repo.upsertStamped(FEED, [
      { entity: 'account', entityId: 'wallet', hlc: SEEN, fields: { name: 'Wallet', type: 'cash', source: 'connector', currency: accountCurrency, balanceCents: 5_000 } },
      { entity: 'account', entityId: 'yen', hlc: SEEN, fields: { name: 'Yen', type: 'checking', source: 'connector', currency: 'JPY', balanceCents: 5_000 } },
      row('stated-none', 'XXX'),
      row('stated-euro', 'EUR'),
      row('says-nothing', undefined),
      row('yen-none', 'XXX', 'yen'),
    ]);
    await store.outboxDelete((await store.outboxAll()).map((op) => op.opId));
    const currencyOf = async (id: string) => (await store.get('transaction', id))?.currency;
    return { store, repo, currencyOf };
  }

  it('is told by its own row: "XXX", an empty value or none at all', () => {
    expect(namesNoCurrency({ currency: 'XXX' })).toBe(true);
    expect(namesNoCurrency({ currency: '' })).toBe(true);
    expect(namesNoCurrency({ currency: undefined as unknown as string })).toBe(true);
    expect(namesNoCurrency({ currency: 'EUR' })).toBe(false);
  });

  it('is offered the currency its payments name, where they name one and agree on it', () => {
    const rows = (...currencies: (string | undefined)[]) => currencies.map((currency) => ({ currency: currency as string, deleted: 0 as const }));
    expect(currencyOfRows(rows('EUR', 'XXX', 'eur', undefined))).toBe('EUR');
    expect(currencyOfRows(rows('EUR', 'USD'))).toBeUndefined();
    expect(currencyOfRows(rows('XXX', undefined))).toBeUndefined();
    expect(currencyOfRows([{ currency: 'USD', deleted: 1 }, { currency: 'EUR', deleted: 0 }])).toBe('EUR');
  });

  it('once it names a currency, its payments the bank stated none for say it too, as every device writes it', async () => {
    const { store, repo, currencyOf } = await opened('XXX');
    await repo.upsert('account', FEED, 'wallet', { currency: 'EUR' });
    await store.outboxDelete((await store.outboxAll()).map((op) => op.opId));

    expect(await nameRowCurrencies(store, repo)).toBe(1);

    expect(await currencyOf('stated-none')).toBe('EUR');
    expect((await store.get('transaction', 'stated-none'))?.amountCents).toBe(-1_250);
    const [op] = await store.outboxAll();
    expect(op).toMatchObject({ entityId: 'stated-none', fields: { currency: 'EUR' } });
    expect(op.hlc.startsWith(`${SEEN}~`)).toBe(true);
    // a second pass, or a second device, changes nothing
    expect(await nameRowCurrencies(store, repo)).toBe(0);
  });

  it('leaves a payment that says nothing about its currency, and one in a currency of its own', async () => {
    const { store, repo, currencyOf } = await opened('EUR');

    await nameRowCurrencies(store, repo);

    expect(await currencyOf('says-nothing')).toBeUndefined();
    expect(await currencyOf('stated-euro')).toBe('EUR');
  });

  it('leaves the payments of an account that names none yet', async () => {
    const { store, repo, currencyOf } = await opened('XXX');

    expect(await nameRowCurrencies(store, repo)).toBe(0);

    expect(await currencyOf('stated-none')).toBe('XXX');
  });

  it('leaves a payment whose account is kept in a currency without two decimals: its figure is in two', async () => {
    const { store, repo, currencyOf } = await opened('EUR');

    await nameRowCurrencies(store, repo);

    expect(await currencyOf('yen-none')).toBe('XXX');
  });
});
