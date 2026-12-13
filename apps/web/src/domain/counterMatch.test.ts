import { describe, expect, it } from 'vitest';
import { clearCounterRow, counterDuplicates, counterOpenRows, counterSameSignCandidates, showsFundedPurchases } from './counterMatch';
import type { TransactionRow } from '@/db/types';

const base = (over: Partial<TransactionRow>): TransactionRow =>
  ({
    id: 'x', accountId: 'counter', date: '2026-03-10', amountCents: 5240, currency: 'EUR',
    merchant: 'M', catId: 'uncategorized', txType: 'income', needsReview: 0, deleted: 0,
    ...over,
  }) as TransactionRow;

const anchor = { id: 'src', amountCents: -5240, date: '2026-03-10' };

describe('the mirror row (user ss 2026-10-07: the card repayment filed as a transfer from checking never showed in the checking row\'s picker)', () => {
  const rows: TransactionRow[] = [
    base({ id: 'loose' }),
    base({ id: 'mirror', linkedAccountId: 'src-account' }), // points back at the anchor's own account, no peer yet
    base({ id: 'linked-elsewhere', linkedAccountId: 'somewhere' }),
    base({ id: 'mirror-paired', linkedAccountId: 'src-account', transferPeerId: 'p' }),
  ];

  it('a row pointing back at the anchor\'s account without a peer is offered, and first', () => {
    const near = counterDuplicates(rows, 'counter', { ...anchor, accountId: 'src-account' });
    expect(near.map((row) => row.id)).toEqual(['mirror', 'loose']);
    const open = counterOpenRows(rows, 'counter', { id: anchor.id, accountId: 'src-account' });
    expect(open.map((row) => row.id)).toEqual(['mirror', 'loose']);
  });

  it('without the anchor\'s account a linked row stays out, as before', () => {
    expect(counterDuplicates(rows, 'counter', anchor).map((row) => row.id)).toEqual(['loose']);
    expect(counterOpenRows(rows, 'counter', anchor.id).map((row) => row.id)).toEqual(['loose']);
  });
});

describe('counterDuplicates (#133 B pick-existing)', () => {
  it('offers only opposite-sign, unlinked, close-in-amount-and-date rows on the counter account', () => {
    const rows: TransactionRow[] = [
      base({ id: 'hit-exact' }),
      base({ id: 'hit-near', amountCents: 5300, date: '2026-03-12' }), // 60 cents off — inside the 2% tolerance
      base({ id: 'wrong-sign', amountCents: -5240 }),
      base({ id: 'other-account', accountId: 'elsewhere' }),
      base({ id: 'linked', linkedAccountId: 'somewhere' }),
      base({ id: 'peered', transferPeerId: 'p' }),
      base({ id: 'far-amount', amountCents: 9000 }),
      base({ id: 'far-date', date: '2026-05-01' }),
      base({ id: 'container', splits: [{ catId: 'a', amountCents: 3000 }, { catId: 'b', amountCents: 2240 }] }),
      base({ id: 'tombstone', deleted: 1 }),
      base({ id: anchor.id }),
    ];
    const found = counterDuplicates(rows, 'counter', anchor);
    expect(found.map((row) => row.id)).toEqual(['hit-exact', 'hit-near']);
  });

  it('sorts exact amounts first, then by date distance, and honors the limit', () => {
    const rows = [
      base({ id: 'near-amount', amountCents: 5290, date: '2026-03-10' }),
      base({ id: 'exact-far', date: '2026-03-16' }),
      base({ id: 'exact-close', date: '2026-03-11' }),
    ];
    expect(counterDuplicates(rows, 'counter', anchor).map((row) => row.id)).toEqual([
      'exact-close', 'exact-far', 'near-amount',
    ]);
    expect(counterDuplicates(rows, 'counter', anchor, 2)).toHaveLength(2);
  });
});

describe('#237: the wallet story + the browse-all door', () => {
  it('counterSameSignCandidates offers SAME-sign near rows — the wallet purchase behind a bank debit', () => {
    const rows: TransactionRow[] = [
      base({ id: 'purchase', amountCents: -5240 }),
      base({ id: 'opposite' }),
      base({ id: 'linked-out', amountCents: -5240, linkedAccountId: 'x' }),
      base({ id: 'far', amountCents: -9000 }),
    ];
    expect(counterSameSignCandidates(rows, 'counter', anchor).map((row) => row.id)).toEqual(['purchase']);
  });

  it('counterOpenRows lists every open row newest first — linked, peered and containers filtered out', () => {
    const rows: TransactionRow[] = [
      base({ id: 'old', date: '2026-01-05', amountCents: -100 }),
      base({ id: 'new', date: '2026-03-01', amountCents: 900 }),
      base({ id: 'linked', linkedAccountId: 'x' }),
      base({ id: 'peered', transferPeerId: 'p' }),
      base({ id: 'container', splits: [{ catId: 'a', amountCents: 100 }, { catId: 'b', amountCents: 5140 }] }),
      base({ id: anchor.id }),
    ];
    expect(counterOpenRows(rows, 'counter', anchor.id).map((row) => row.id)).toEqual(['new', 'old']);
  });

  it('#237 r2: a row some OTHER row (or split part) points at is never offered — one-way pairs are spoken for', () => {
    // being POINTED AT disqualifies a row everywhere: the other half of a one-way pair was being offered
    const rows: TransactionRow[] = [
      base({ id: 'free', amountCents: -5240 }),
      base({ id: 'taken', amountCents: -5240 }),
      base({ id: 'taken-by-part', amountCents: -5240 }),
      // the pointing rows live on ANOTHER account (the bank side)
      base({ id: 'bank-leg', accountId: 'bank', amountCents: -5240, transferPeerId: 'taken' }),
      base({
        id: 'bank-container', accountId: 'bank', amountCents: -5240,
        splits: [{ id: 'p1', catId: 'a', amountCents: 5240, transferPeerId: 'taken-by-part' } as never],
      }),
    ];
    expect(counterSameSignCandidates(rows, 'counter', anchor).map((row) => row.id)).toEqual(['free']);
    expect(counterOpenRows(rows, 'counter', anchor.id).map((row) => row.id)).toEqual(['free']);
    expect(counterDuplicates(rows, 'counter', { ...anchor, amountCents: 5240 }).map((row) => row.id)).toEqual(['free']);
  });
});

describe('clearCounterRow (#745): the one row that is plainly the other side', () => {
  // a debit at the bank that funds a wallet purchase: the wallet shows the purchase, on its own day, as a payment too
  const debit = { id: 'debit', accountId: 'bank', amountCents: -1899, date: '2026-03-10', currency: 'EUR' };
  const purchase = (over: Partial<TransactionRow> = {}): TransactionRow =>
    base({ id: 'purchase', accountId: 'wallet', amountCents: -1899, date: '2026-03-08', ...over });
  const found = (rows: TransactionRow[]) => clearCounterRow(rows, 'wallet', debit, true)?.id;

  it('finds the wallet purchase of the same amount a few days before the debit', () => {
    expect(found([purchase()])).toBe('purchase');
  });

  it('finds a transfer\'s real other leg, and prefers it to a payment that happens to cost the same', () => {
    const leg = base({ id: 'leg', accountId: 'wallet', amountCents: 1899, date: '2026-03-10' });
    expect(found([leg])).toBe('leg');
    expect(found([leg, purchase()])).toBe('leg');
  });

  it('wants the amount to the cent and the days close: what the picker merely offers is not linked', () => {
    expect(found([purchase({ amountCents: -1900 })])).toBeUndefined();
    expect(found([purchase({ date: '2026-03-06' })])).toBeUndefined();
    expect(found([purchase({ currency: 'USD' })])).toBeUndefined();
  });

  it('leaves it to a person when a second row fits as well — unless one is nearer in days, alone', () => {
    expect(found([purchase(), purchase({ id: 'twice', date: '2026-03-12' })])).toBeUndefined();
    expect(found([purchase(), purchase({ id: 'nearer', date: '2026-03-09' })])).toBe('nearer');
  });

  it('leaves it to a person when another debit on the anchor\'s side could be meant as well', () => {
    const other = base({ id: 'other-debit', accountId: 'bank', amountCents: -1899, date: '2026-03-09' });
    expect(found([purchase(), other])).toBeUndefined();
    // one that found its pair, or lies further from the purchase than the anchor, is no rival
    expect(found([purchase(), { ...other, transferPeerId: 'elsewhere' }])).toBe('purchase');
    expect(found([purchase(), { ...other, date: '2026-03-14' }])).toBe('purchase');
  });

  it('never takes a payment while a transfer leg is near that does not fit to the cent', () => {
    const offLeg = base({ id: 'off-leg', accountId: 'wallet', amountCents: 1910, date: '2026-03-10' });
    expect(found([offLeg, purchase()])).toBeUndefined();
  });

  it('takes no row that is spoken for: paired, pointed at, linked elsewhere or split in parts', () => {
    expect(found([purchase({ transferPeerId: 'p' })])).toBeUndefined();
    expect(found([purchase({ linkedAccountId: 'somewhere' })])).toBeUndefined();
    expect(found([purchase(), base({ id: 'pointer', accountId: 'bank', amountCents: -500, transferPeerId: 'purchase' })])).toBeUndefined();
    const parts = [{ id: 'a', catId: 'groceries', amountCents: 1000 }, { id: 'b', catId: 'household', amountCents: 899 }];
    expect(found([purchase({ splits: parts })])).toBeUndefined();
  });

  it('takes a payment of the same amount only on a wallet\'s feed: elsewhere money that arrives is an income row, and only that leg counts', () => {
    const leg = base({ id: 'leg', accountId: 'wallet', amountCents: 1899, date: '2026-03-10' });
    expect(clearCounterRow([purchase()], 'wallet', debit)).toBeUndefined();
    expect(clearCounterRow([purchase(), leg], 'wallet', debit)?.id).toBe('leg');
  });

  it('knows a wallet by its name, or by a same-sign pair the person linked there before', () => {
    expect(showsFundedPurchases([], { id: 'wallet', name: 'PayPal' })).toBe(true);
    expect(showsFundedPurchases([], { id: 'wallet', name: 'Savings' })).toBe(false);
    const funded = base({ id: 'funded', accountId: 'bank', amountCents: -700, transferPeerId: 'bought' });
    const bought = purchase({ id: 'bought', amountCents: -700, transferPeerId: 'funded' });
    expect(showsFundedPurchases([funded, bought], { id: 'wallet', name: 'Savings' })).toBe(true);
    // a transfer's two legs teach nothing: that is what every account shows
    const arrived = purchase({ id: 'bought', amountCents: 700, transferPeerId: 'funded' });
    expect(showsFundedPurchases([funded, arrived], { id: 'wallet', name: 'Savings' })).toBe(false);
  });

  it('lets a row that already names the anchor\'s account win a tie', () => {
    expect(found([purchase(), purchase({ id: 'naming', date: '2026-03-12', linkedAccountId: 'bank' })])).toBe('naming');
  });
});
