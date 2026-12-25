// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { shownBalanceIn } from '@/test/balances';
import { applyCatalogTombstones, normalizeReimbursements, settleSpaceReimbursements } from './catalogMaintenance';

const SPACE = 's1';

describe('catalog tombstone pass (AC3)', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function seeded() {
    const store = new DexieBackend(new MunniDB(`munni_ac3_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('ac3'), { trackOutbox: false });
    await repo.upsert('category', SPACE, 'sub1', {
      parentId: 'gift', name: 'Wrapping', icon: 'gift', color: '', txType: 'expense', sortOrder: 1, builtin: 0,
    });
    await repo.upsert('transaction', SPACE, 't-gift', { accountId: 'a', date: '2026-01-01', amountCents: -100, currency: 'EUR', merchant: 'X', catId: 'gift', needsReview: 0 });
    await repo.upsert('transaction', SPACE, 't-sub', { accountId: 'a', date: '2026-01-02', amountCents: -200, currency: 'EUR', merchant: 'Y', catId: 'sub1', needsReview: 0 });
    await repo.upsert('transaction', SPACE, 't-keep', { accountId: 'a', date: '2026-01-03', amountCents: -300, currency: 'EUR', merchant: 'Z', catId: 'groceries', needsReview: 0 });
    await repo.upsert('txMeta', SPACE, 'm1', { txId: 'raw1', catId: 'gift', needsReview: 0 });
    await store.metaPut('catalog', {
      version: 4,
      categories: [{ id: 'gift', deleted: true, names: { en: 'Gift', nl: 'Cadeau', tr: 'Hediye' }, icon: 'gift-outline' }],
      keywords: [],
    });
    return { store, repo };
  }

  it('detaches retired builtins, cascades custom subs, leaves the rest', async () => {
    const { store, repo } = await seeded();
    const touched = await applyCatalogTombstones(store, repo);
    expect(touched).toBe(4); // sub cascade + 2 transactions + 1 overlay

    expect((await store.get('category', 'sub1'))?.deleted).toBe(1);
    expect(await store.get('transaction', 't-gift')).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
    expect(await store.get('transaction', 't-sub')).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
    expect(await store.get('transaction', 't-keep')).toMatchObject({ catId: 'groceries', needsReview: 0 });
    expect(await store.get('txMeta', 'm1')).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
  });

  it('runs once per version (marker), and not at all without a document', async () => {
    const { store, repo } = await seeded();
    await applyCatalogTombstones(store, repo);
    expect(await applyCatalogTombstones(store, repo)).toBe(0);

    const fresh = new DexieBackend(new MunniDB(`munni_ac3_${Math.random().toString(36).slice(2)}`));
    stores.push(fresh);
    const freshRepo = new Repo(fresh, new HlcClock('ac3b'), { trackOutbox: false });
    expect(await applyCatalogTombstones(fresh, freshRepo)).toBe(0);
  });
});

describe('#228: the every-boot reimbursement normalizer', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  it('a link made before the credit was split NAMES its part, and both sides settle in their own cats', async () => {
    const store = new DexieBackend(new MunniDB(`munni_rbn_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rbn'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    // a +2400 credit that gave 4.20 while whole, then got split in two
    await repo.upsert('transaction', SPACE, 'salary', {
      accountId: 'a', date: '2026-07-24', amountCents: 240_000, currency: 'EUR', merchant: 'Demo Corp BV',
      catId: 'salary', needsReview: 0,
      splits: [
        { id: 'p1', catId: 'salary', amountCents: 120_000 },
        { id: 'p2', catId: 'incomeOther', amountCents: 120_000 },
      ],
    });
    // the koffie expense's link points at the whole credit — no part yet
    await repo.upsert('transaction', SPACE, 'koffie', {
      accountId: 'a', date: '2026-07-25', amountCents: -420, currency: 'EUR', merchant: 'Koffie',
      catId: 'eatingOut', needsReview: 0,
      reimbursements: [{ txId: 'salary', amountCents: 420 }],
    });
    await repo.upsert('transaction', SPACE, 'plain', {
      accountId: 'a', date: '2026-01-03', amountCents: -500, currency: 'EUR', merchant: 'Z',
      catId: 'coffee', needsReview: 0,
    });

    expect(await normalizeReimbursements(store, repo)).toBeGreaterThan(0);

    const koffie = await store.get('transaction', 'koffie');
    expect(koffie?.reimbursements?.[0]?.creditPartId).toBe('p1');
    expect(koffie?.cats).toMatchObject([{ catId: 'reimbursed', amountCents: 420 }]);

    const salary = await store.get('transaction', 'salary');
    const parts = salary?.splits ?? [];
    expect(parts.map((p) => p.amountCents)).toEqual([120_000, 120_000]);
    expect(parts[0].cats).toMatchObject([
      { catId: 'salary', amountCents: 119_580 },
      { catId: 'reimbursed', amountCents: 420 },
    ]);
    expect(parts[1].cats ?? undefined).toBeFalsy();
    expect((await store.get('transaction', 'plain'))?.cats).toBeUndefined();

    expect(await normalizeReimbursements(store, repo)).toBe(0);
  });

  /** a 12.00 lunch that a 800.00 payment paid 1.00 back for, settled on both sides the way the link screen leaves them */
  async function linkedPair(repo: Repo) {
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('transaction', SPACE, 'lunch', {
      accountId: 'a', date: '2026-11-10', amountCents: -1_200, currency: 'EUR', merchant: 'Lunch', catId: 'eatingOut', needsReview: 0,
      reimbursements: [{ txId: 'payback', amountCents: 100 }],
      cats: [{ catId: 'eatingOut', amountCents: 1_100 }, { catId: 'reimbursed', amountCents: 100 }],
    });
    await repo.upsert('transaction', SPACE, 'payback', {
      accountId: 'a', date: '2026-11-12', amountCents: 80_000, currency: 'EUR', merchant: 'A friend', catId: 'uncategorized', needsReview: 0,
      cats: [{ catId: 'uncategorized', amountCents: 79_900 }, { catId: 'reimbursed', amountCents: 100 }],
    });
  }

  it('#617: the expense of a pair is deleted — the money that paid it back no longer reads Reimbursed', async () => {
    const store = new DexieBackend(new MunniDB(`munni_rbd_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rbd'), { trackOutbox: false });
    await linkedPair(repo);
    expect(await settleSpaceReimbursements(store, repo, SPACE)).toBe(0);

    await repo.remove('transaction', SPACE, 'lunch');
    expect(await settleSpaceReimbursements(store, repo, SPACE)).toBe(1);
    const payback = await store.get('transaction', 'payback');
    expect(payback?.cats ?? null).toBeNull();
    expect(payback?.catId).toBe('uncategorized');
  });

  it('#617: the money of a pair is deleted — the expense lets go of the link and of its Reimbursed part', async () => {
    const store = new DexieBackend(new MunniDB(`munni_rbd_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rbd'), { trackOutbox: false });
    await linkedPair(repo);
    // a link to a transaction this device does not hold stays: it may simply not have arrived yet
    await repo.upsert('transaction', SPACE, 'taxi', {
      accountId: 'a', date: '2026-11-11', amountCents: -2_000, currency: 'EUR', merchant: 'Taxi', catId: 'transport', needsReview: 0,
      reimbursements: [{ txId: 'not-here', amountCents: 500 }],
      cats: [{ catId: 'transport', amountCents: 1_500 }, { catId: 'reimbursed', amountCents: 500 }],
    });

    await repo.remove('transaction', SPACE, 'payback');
    expect(await settleSpaceReimbursements(store, repo, SPACE)).toBeGreaterThan(0);
    const lunch = await store.get('transaction', 'lunch');
    expect(lunch?.reimbursements).toEqual([]);
    // what was settled comes back as uncategorized (the rule of every unlink), the rest keeps its category
    expect(lunch?.cats).toMatchObject([{ catId: 'eatingOut', amountCents: 1_100 }, { catId: 'uncategorized', amountCents: 100 }]);
    expect((await store.get('transaction', 'taxi'))?.reimbursements).toEqual([{ txId: 'not-here', amountCents: 500 }]);
    expect(await settleSpaceReimbursements(store, repo, SPACE)).toBe(0);
  });
});

describe('the every-boot settle of links between two currencies', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  const device = (name: string, trackOutbox = false) => {
    const store = new DexieBackend(new MunniDB(`munni_rbx_${name}_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    return { store, repo: new Repo(store, new HlcClock(name), { trackOutbox }) };
  };

  const row = (accountId: string, amountCents: number, currency: string, merchant: string, extra: Record<string, unknown> = {}) => ({
    accountId, date: '2026-11-10', amountCents, currency, merchant, catId: 'uncategorized', needsReview: 0 as const, ...extra,
  });

  const reimbursedOf = (cats: readonly { catId: string; amountCents: number }[] | undefined | null) =>
    cats?.find((c) => c.catId === 'reimbursed')?.amountCents ?? 0;

  it('each side settles in its own currency: the euro expense its euro side, the dollar refund on another account its dollar side', async () => {
    const { store, repo } = device('rbx');
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('transaction', SPACE, 'trip', row('eur-acct', -5_000, 'EUR', 'Hotel', {
      reimbursements: [{ txId: 'usd-back', amountCents: 2_000, creditCents: 2_200, creditCurrency: 'USD' }],
    }));
    await repo.upsert('transaction', SPACE, 'usd-back', row('usd-acct', 9_000, 'USD', 'Refund'));

    expect(await normalizeReimbursements(store, repo)).toBeGreaterThan(0);
    expect(reimbursedOf((await store.get('transaction', 'trip'))?.cats)).toBe(2_000);
    expect(reimbursedOf((await store.get('transaction', 'usd-back'))?.cats)).toBe(2_200);
    expect(await normalizeReimbursements(store, repo)).toBe(0);
  });

  it('a link made earlier between two currencies settles nothing on either side and is kept as it was', async () => {
    const { store, repo } = device('rbo');
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('transaction', SPACE, 'trip', row('eur-acct', -3_000, 'EUR', 'Hotel', {
      reimbursements: [{ txId: 'usd-old', amountCents: 1_000 }],
      cats: [{ catId: 'uncategorized', amountCents: 2_000 }, { catId: 'reimbursed', amountCents: 1_000 }],
    }));
    await repo.upsert('transaction', SPACE, 'usd-old', row('usd-acct', 5_000, 'USD', 'Refund', {
      cats: [{ catId: 'uncategorized', amountCents: 4_000 }, { catId: 'reimbursed', amountCents: 1_000 }],
    }));

    await normalizeReimbursements(store, repo);
    const trip = await store.get('transaction', 'trip');
    expect(reimbursedOf(trip?.cats)).toBe(0);
    expect(reimbursedOf((await store.get('transaction', 'usd-old'))?.cats)).toBe(0);
    expect(trip?.reimbursements).toEqual([{ txId: 'usd-old', amountCents: 1_000 }]);
  });

  it('two devices that link one dollar refund to two euro expenses, and hear of each other in a different order, end equal', async () => {
    const a = device('rba', true);
    const b = device('rbb', true);
    await a.repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await a.repo.upsert('transaction', SPACE, 'dinner', row('eur-acct', -2_000, 'EUR', 'Dinner'));
    await a.repo.upsert('transaction', SPACE, 'taxi', row('eur-acct', -1_000, 'EUR', 'Taxi'));
    await a.repo.upsert('transaction', SPACE, 'usd-back', row('usd-acct', 4_000, 'USD', 'Refund'));
    const base = await a.store.outboxAll();
    await b.repo.applyRemoteOps(base);
    const sentBy = async (side: typeof a, skip: number) => (await side.store.outboxAll()).slice(skip);

    // each links one expense while the other is out of reach
    await a.repo.upsert('transaction', SPACE, 'dinner', {
      reimbursements: [{ txId: 'usd-back', amountCents: 2_000, creditCents: 2_150, creditCurrency: 'USD' }],
    });
    await b.repo.upsert('transaction', SPACE, 'taxi', {
      reimbursements: [{ txId: 'usd-back', amountCents: 600, creditCents: 650, creditCurrency: 'USD', fx: { derived: 'creditCents', rate: '1.0833', on: '2026-11-10', source: 'ECB' } }],
    });
    const fromA = await sentBy(a, base.length);
    const fromB = await sentBy(b, 0);
    await a.repo.applyRemoteOps([...fromB].reverse());
    await b.repo.applyRemoteOps(fromA);
    const settledA = (await a.store.outboxAll()).length;
    const settledB = (await b.store.outboxAll()).length;
    await normalizeReimbursements(a.store, a.repo);
    await normalizeReimbursements(b.store, b.repo);
    await a.repo.applyRemoteOps((await sentBy(b, settledB)).reverse());
    await b.repo.applyRemoteOps(await sentBy(a, settledA));

    const picture = async (side: typeof a) =>
      Promise.all(['dinner', 'taxi', 'usd-back'].map(async (id) => {
        const tx = await side.store.get('transaction', id);
        return { id, reimbursements: tx?.reimbursements ?? null, cats: tx?.cats ?? null, catId: tx?.catId };
      }));
    expect(await picture(a)).toEqual(await picture(b));
    expect(reimbursedOf((await a.store.get('transaction', 'usd-back'))?.cats)).toBe(2_800);
    expect(reimbursedOf((await a.store.get('transaction', 'dinner'))?.cats)).toBe(2_000);
    expect(reimbursedOf((await a.store.get('transaction', 'taxi'))?.cats)).toBe(600);
  });
});

describe('a reimbursement never moves a balance', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  const twoSided = { amountCents: 2_000, creditCents: 2_200, creditCurrency: 'USD' };
  const combos = [
    { name: 'the same account and currency', creditAccount: 'wallet', currency: 'EUR', link: { amountCents: 2_000 }, creditSide: 2_000 },
    { name: 'another account in the same currency', creditAccount: 'purse', currency: 'EUR', link: { amountCents: 2_000 }, creditSide: 2_000 },
    { name: 'the same account in another currency', creditAccount: 'wallet', currency: 'USD', link: twoSided, creditSide: 2_200 },
    { name: 'another account in another currency', creditAccount: 'dollars', currency: 'USD', link: twoSided, creditSide: 2_200 },
  ];

  it.each(combos)('linked and unlinked between $name', async ({ creditAccount, currency, link, creditSide }) => {
    const store = new DexieBackend(new MunniDB(`munni_rbal_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rbal'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    for (const [id, cur] of [['wallet', 'EUR'], ['purse', 'EUR'], ['dollars', 'USD']] as const) {
      await repo.upsert('account', SPACE, id, { name: id, type: 'cash', source: 'manual', currency: cur, balanceCents: 0, openingCents: 10_000 });
    }
    await repo.upsert('transaction', SPACE, 'hotel', {
      accountId: 'wallet', date: '2026-11-10', amountCents: -5_000, currency: 'EUR', merchant: 'Hotel', catId: 'uncategorized', needsReview: 0,
    });
    await repo.upsert('transaction', SPACE, 'back', {
      accountId: creditAccount, date: '2026-11-12', amountCents: 9_000, currency, merchant: 'Refund', catId: 'uncategorized', needsReview: 0,
    });
    const balances = () => Promise.all(['wallet', 'purse', 'dollars'].map((id) => shownBalanceIn(store, id)));
    const before = await balances();
    const reimbursed = async (id: string) => (await store.get('transaction', id))?.cats?.find((c) => c.catId === 'reimbursed')?.amountCents ?? 0;

    await repo.upsert('transaction', SPACE, 'hotel', { reimbursements: [{ txId: 'back', ...link }] });
    await normalizeReimbursements(store, repo);
    expect([await reimbursed('hotel'), await reimbursed('back')]).toEqual([2_000, creditSide]);
    expect(await balances()).toEqual(before);

    await repo.upsert('transaction', SPACE, 'hotel', { reimbursements: [] });
    await normalizeReimbursements(store, repo);
    expect([await reimbursed('hotel'), await reimbursed('back')]).toEqual([0, 0]);
    expect(await balances()).toEqual(before);
  });
});
