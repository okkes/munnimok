// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { matchTransferPairs } from '@/domain/transferMatch';
import { linkTransferPairs } from './transferMatch';
import { NO_RATES, mintMirrorForExistingLink } from './mirrorMint';
import { mirrorTxId } from '@/domain/feedIds';
import { shownBalance } from '@/test/balances';

describe('matchTransferPairs (domain rules)', () => {
  const leg = (id: string, accountId: string, amountCents: number, date: string, extra: object = {}) => ({
    id,
    accountId,
    amountCents,
    date,
    ...extra,
  });

  it('pairs opposite legs on amount + window; ambiguity leaves both alone', () => {
    const pairs = matchTransferPairs([
      leg('out1', 'A', -5000, '2026-07-10'),
      leg('in1', 'B', 5000, '2026-07-11'),
      leg('out2', 'A', -700, '2026-07-20'),
      leg('in2', 'B', 700, '2026-07-20'),
      leg('in3', 'C', 700, '2026-07-20'),
    ]);
    expect(pairs.get('out1')).toBe('in1');
    expect(pairs.has('out2')).toBe(false); // tie → a human's call
  });

  it('a deliberate linkedAccountId beats nearest-date and breaks ties', () => {
    const pairs = matchTransferPairs([
      leg('out', 'A', -700, '2026-07-20', { linkedAccountId: 'C' }),
      leg('near', 'B', 700, '2026-07-20'),
      leg('pointed', 'C', 700, '2026-07-21'),
    ]);
    expect(pairs.get('out')).toBe('pointed');
  });

  it('never pairs same-account legs, out-of-window dates, or peered rows', () => {
    const pairs = matchTransferPairs([
      leg('outA', 'A', -100, '2026-07-01'),
      leg('inA', 'A', 100, '2026-07-01'),
      leg('late', 'B', 100, '2026-07-05'),
      leg('done', 'B', 100, '2026-07-01', { transferPeerId: 'x' }),
    ]);
    expect(pairs.size).toBe(0);
  });

  it('a row of the same transfer that lands a day later pairs in order, each leg with its own', () => {
    const pairs = matchTransferPairs([
      leg('out10', 'A', -5000, '2026-07-10'),
      leg('out11', 'A', -5000, '2026-07-11'),
      leg('out12', 'A', -5000, '2026-07-12'),
      leg('in11', 'B', 5000, '2026-07-11'),
      leg('in12', 'B', 5000, '2026-07-12'),
      leg('in13', 'B', 5000, '2026-07-13'),
    ]);
    expect([...pairs]).toEqual([
      ['out10', 'in11'],
      ['out11', 'in12'],
      ['out12', 'in13'],
    ]);
  });

  it('pairs across a month end and a year end, a very large amount to the cent, and never a leg of nothing', () => {
    const pairs = matchTransferPairs([
      leg('feb', 'A', -1250, '2028-02-29'),
      leg('mar', 'B', 1250, '2028-03-01'),
      leg('dec', 'A', -999_999_999_99, '2026-12-31'),
      leg('jan', 'B', 999_999_999_99, '2027-01-01'),
      leg('cent', 'B', 999_999_999_98, '2027-01-01'),
      leg('none-out', 'A', 0, '2026-07-01'),
      leg('none-in', 'B', 0, '2026-07-01'),
      leg('far-out', 'A', -300, '2026-07-01'),
      leg('far-in', 'B', 300, '2026-07-04'),
    ]);
    expect([...pairs]).toEqual([
      ['dec', 'jan'],
      ['feb', 'mar'],
    ]);
  });

  it('two alike legs out of one account and one leg in: the first of them pairs', () => {
    const pairs = matchTransferPairs([leg('out-a', 'A', -700, '2026-07-20'), leg('out-b', 'A', -700, '2026-07-20'), leg('in', 'B', 700, '2026-07-20')]);
    expect([...pairs]).toEqual([['out-a', 'in']]);
  });

  it('a leg that names the other account gets its twin, also when an earlier leg could have taken it', () => {
    const pairs = matchTransferPairs([
      leg('earlier', 'A', -5000, '2026-07-01'),
      leg('named', 'B', -5000, '2026-07-02', { linkedAccountId: 'C' }),
      leg('in', 'C', 5000, '2026-07-02'),
    ]);
    expect([...pairs]).toEqual([['named', 'in']]);
  });

  it('two accounts that could each have sent it, equally near: a person decides', () => {
    const one = [leg('from-a', 'A', -5000, '2026-07-02'), leg('from-b', 'B', -5000, '2026-07-02'), leg('in', 'C', 5000, '2026-07-02')];
    expect(matchTransferPairs(one).size).toBe(0);
    // both name it: two deliberate links tie
    expect(matchTransferPairs(one.map((l) => (l.amountCents < 0 ? { ...l, linkedAccountId: 'C' } : l))).size).toBe(0);
    // a day apart is no tie: the earlier leg is the one that was under way
    expect([...matchTransferPairs([one[0], { ...one[1], date: '2026-07-03' }, { ...one[2], date: '2026-07-03' }])]).toEqual([['from-a', 'in']]);
  });

  it('the same figure in two currencies is no transfer', () => {
    const legs = (currency: string) => [leg('out', 'A', -10_000, '2026-07-01', { currency: 'EUR' }), leg('in', 'B', 10_000, '2026-07-02', { currency })];
    expect(matchTransferPairs(legs('USD')).size).toBe(0);
    expect([...matchTransferPairs(legs('EUR'))]).toEqual([['out', 'in']]);
  });
});

describe('linkTransferPairs (application, per space)', () => {
  const DB = 'munni_transfer_match';
  let db: MunniDB;
  let store: DexieBackend;
  let repo: Repo;

  beforeEach(async () => {
    indexedDB.deleteDatabase(DB);
    db = new MunniDB(DB);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('tm'), { trackOutbox: false });
    for (const [id, name] of [
      ['priv', 'Private'],
      ['fam', 'Family'],
    ] as const) {
      await repo.upsert('space', id, id, { name, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    }
    await repo.upsert('account', 'priv', 'checking', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'pot', { name: 'Pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'fam', 'joint', { name: 'Joint', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
  });

  it('pairs typed legs within one space; never ACROSS spaces (funding covers that)', async () => {
    await repo.upsert('transaction', 'priv', 'out', {
      accountId: 'checking',
      date: '2026-07-25',
      amountCents: -50000,
      currency: 'EUR',
      merchant: 'To the pot',
      linkedAccountId: 'pot',
      needsReview: 0,
    });
    await repo.upsert('transaction', 'priv', 'in', {
      accountId: 'pot',
      date: '2026-07-26',
      amountCents: 50000,
      currency: 'EUR',
      merchant: 'From checking',
      needsReview: 0,
    });
    // a cross-space would-be twin: same amount, in the family space —
    // spaces keep their own books, so this must never be referenced
    await repo.upsert('transaction', 'fam', 'famIn', {
      accountId: 'joint',
      date: '2026-07-26',
      amountCents: 50000,
      currency: 'EUR',
      merchant: 'From Okkes',
      needsReview: 0,
    });

    expect(await linkTransferPairs(store, repo)).toBe(1);
    expect((await db.transactions.get('out'))?.transferPeerId).toBe('in');
    expect((await db.transactions.get('in'))?.transferPeerId).toBe('out');
    expect((await db.transactions.get('famIn'))?.transferPeerId).toBeUndefined();
    expect(await linkTransferPairs(store, repo)).toBe(0);
  });

  it('a pair stands or falls whole: a second leg that cannot be written leaves the first unpaired, and a later pass pairs them', async () => {
    await repo.upsert('transaction', 'priv', 'out', {
      accountId: 'checking', date: '2026-07-25', amountCents: -50000, currency: 'EUR',
      merchant: 'To the pot', linkedAccountId: 'pot', needsReview: 0,
    });
    await repo.upsert('transaction', 'priv', 'in', {
      accountId: 'pot', date: '2026-07-26', amountCents: 50000, currency: 'EUR',
      merchant: 'From checking', needsReview: 0,
    });
    const upsert = Repo.prototype.upsert;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      return args[2] === 'in' ? Promise.reject(new Error('storage full')) : upsert.apply(this, args);
    } as typeof upsert);
    await expect(linkTransferPairs(store, repo)).rejects.toThrow('storage full');
    failing.mockRestore();
    expect((await db.transactions.get('out'))?.transferPeerId).toBeUndefined();

    expect(await linkTransferPairs(store, repo)).toBe(1);
    expect((await db.transactions.get('out'))?.transferPeerId).toBe('in');
    expect((await db.transactions.get('in'))?.transferPeerId).toBe('out');
  });

  it('#133 r5: the unstamped leg of a checking↔savings pair files Set aside — never Transfer out', async () => {
    await repo.upsert('transaction', 'priv', 'out', {
      accountId: 'checking', date: '2026-07-25', amountCents: -50000, currency: 'EUR',
      merchant: 'To the pot', catId: 'transferOut', linkedAccountId: 'pot', needsReview: 0,
    });
    await repo.upsert('transaction', 'priv', 'in', {
      accountId: 'pot', date: '2026-07-26', amountCents: 50000, currency: 'EUR',
      merchant: 'From checking', needsReview: 0,
    });
    expect(await linkTransferPairs(store, repo)).toBe(1);
    // both legs: the checking side wears the movement sub by its counter's kind, the pot its stamp (bijection)
    expect(await db.transactions.get('out')).toMatchObject({ transferPeerId: 'in', catId: 'savingDeposit' });
    expect(await db.transactions.get('in')).toMatchObject({ catId: 'savingDeposit', linkedAccountId: 'checking' });
  });

  it('#536: an attached account pairs as the SPACE reads it — the global row\'s own type says nothing', async () => {
    // the global row came in as checking; this space attached it as its savings
    await repo.upsert('account', 'feedS', 'fsav', { name: 'Oranje Spaarrekening', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('accountLink', 'priv', 'link-sav', { feedSpaceId: 'feedS', accountId: 'fsav', type: 'savings' });
    await repo.upsert('transaction', 'priv', 'out', {
      accountId: 'checking', date: '2026-07-25', amountCents: -50000, currency: 'EUR',
      merchant: 'To the spaarrekening', catId: 'transferOut', linkedAccountId: 'fsav', needsReview: 0,
    });
    await repo.upsert('transaction', 'feedS', 'fin', {
      accountId: 'fsav', date: '2026-07-26', amountCents: 50000, currency: 'EUR', merchant: 'From checking', needsReview: 1,
    });
    expect(await linkTransferPairs(store, repo)).toBe(1);
    expect(await db.transactions.get('out')).toMatchObject({ transferPeerId: 'fin', catId: 'savingDeposit' });
    const overlay = (await db.txMeta.toArray()).find((m) => m.txId === 'fin');
    expect(overlay).toMatchObject({ spaceId: 'priv', catId: 'savingDeposit', linkedAccountId: 'checking', transferPeerId: 'out' });
  });

  it('a deliberate out-leg claims its RAW income twin and types the mirror', async () => {
    await repo.upsert('transaction', 'priv', 'out', {
      accountId: 'checking',
      date: '2026-07-25',
      amountCents: -10000,
      currency: 'EUR',
      merchant: 'To savings',
      linkedAccountId: 'pot',
      needsReview: 0,
    });
    await repo.upsert('transaction', 'priv', 'twin', {
      accountId: 'pot',
      date: '2026-07-25',
      amountCents: 10000,
      currency: 'EUR',
      merchant: 'OKKES DOKER',
      needsReview: 1,
    });

    expect(await linkTransferPairs(store, repo)).toBe(1);
    const twin = await db.transactions.get('twin');
    expect(twin?.transferPeerId).toBe('out');
    expect(twin?.linkedAccountId).toBe('checking');
    // the machine paired it: the twin stays in review with the pair prefilled
    expect(twin?.needsReview).toBe(1);
  });

  it('mintMirrorForExistingLink writes the stamped mirror, peers it, moves the manual balance', async () => {
    await repo.upsert('transaction', 'priv', 'out', {
      accountId: 'checking',
      date: '2026-07-25',
      amountCents: -10000,
      currency: 'EUR',
      merchant: 'To the pot',
      linkedAccountId: 'pot',
      needsReview: 0,
    });
    const out = (await db.transactions.get('out'))!;
    const mirrorId = await mintMirrorForExistingLink(store, repo, { ...out, rates: NO_RATES }, 'pot', undefined);

    expect(mirrorId).toBe(mirrorTxId('out'));
    const mirror = await db.transactions.get(mirrorId!);
    expect(mirror).toMatchObject({
      accountId: 'pot',
      amountCents: 10000,
      catId: 'savingDeposit', // + on the pot = set aside (Q8 movement)
      linkedAccountId: 'checking',
      transferPeerId: 'out',
      needsReview: 0,
    });
    expect((await shownBalance(db, 'pot'))).toBe(10000);
    expect(await mintMirrorForExistingLink(store, repo, { ...out, rates: NO_RATES }, 'pot', mirrorId!)).toBe(mirrorId);
    expect((await shownBalance(db, 'pot'))).toBe(10000);
  });

  it('an ambiguous raw twin stays untouched', async () => {
    await repo.upsert('transaction', 'priv', 'out', {
      accountId: 'checking',
      date: '2026-07-25',
      amountCents: -10000,
      currency: 'EUR',
      merchant: 'To savings',
      linkedAccountId: 'pot',
      needsReview: 0,
    });
    for (const id of ['twin1', 'twin2']) {
      await repo.upsert('transaction', 'priv', id, {
        accountId: 'pot',
        date: '2026-07-25',
        amountCents: 10000,
        currency: 'EUR',
        merchant: 'DEPOSIT',
        needsReview: 1,
      });
    }
    expect(await linkTransferPairs(store, repo)).toBe(0);
    expect((await db.transactions.get('twin1'))?.transferPeerId).toBeUndefined();
  });

  it('the same figure in another currency is nobody\'s twin: neither a typed leg nor a raw income', async () => {
    const row = (accountId: string, amountCents: number, currency: string, more: { catId?: string; linkedAccountId?: string; needsReview?: 0 | 1 } = {}) => ({
      accountId,
      date: '2026-07-25',
      amountCents,
      currency,
      merchant: 'Made-up transfer',
      needsReview: 0 as 0 | 1,
      ...more,
    });
    await repo.upsert('transaction', 'priv', 'typed-out', row('checking', -10000, 'EUR', { catId: 'transferOut' }));
    await repo.upsert('transaction', 'priv', 'typed-in', row('pot', 10000, 'USD', { catId: 'transferIn' }));
    await repo.upsert('transaction', 'priv', 'named-out', row('checking', -2500, 'EUR', { catId: 'transferOut', linkedAccountId: 'pot' }));
    await repo.upsert('transaction', 'priv', 'raw-in', row('pot', 2500, 'USD', { needsReview: 1 }));

    expect(await linkTransferPairs(store, repo)).toBe(0);
    for (const id of ['typed-out', 'typed-in', 'named-out', 'raw-in']) expect((await db.transactions.get(id))?.transferPeerId).toBeUndefined();
  });
});
