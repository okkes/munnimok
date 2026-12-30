import { describe, expect, it } from 'vitest';
import type { TransactionRow } from '@/db/types';
import { NOT_BANK_SET, autoLinks, canCountInBalance, countsInBalance, fitsExactly, fitsLoosely, linkCandidates } from './entryMatch';
import { tickFields } from './tickSet';

const row = (over: Partial<TransactionRow>): TransactionRow =>
  ({ id: 'x', spaceId: 's1', accountId: 'bank', date: '2026-11-10', amountCents: -1250, currency: 'EUR', merchant: 'Lunch', needsReview: 0, deleted: 0, hlc: '', fieldVersions: {}, ...over }) as TransactionRow;

describe('your entry and the bank’s transaction', () => {
  const entry = row({ id: 'e1', merchant: 'Lunch at Bagels' });

  it('fits exactly on the same account, the same amount and within three days (two weeks on an ING card); wider only within a week and 2 %', () => {
    expect(fitsExactly(entry, row({ id: 'b', date: '2026-11-13' }))).toBe(true);
    expect(fitsExactly(entry, row({ id: 'b', date: '2026-11-07' }))).toBe(true);
    expect(fitsExactly(entry, row({ id: 'b', date: '2026-11-14' }))).toBe(false);
    expect(fitsExactly(entry, row({ id: 'b', date: '2026-11-24' }), true)).toBe(true);
    expect(fitsExactly(entry, row({ id: 'b', amountCents: -1251 }))).toBe(false);
    expect(fitsExactly(entry, row({ id: 'b', amountCents: 1250 }))).toBe(false);
    expect(fitsExactly(entry, row({ id: 'b', accountId: 'other' }))).toBe(false);

    expect(fitsLoosely(entry, row({ id: 'b', date: '2026-11-17', amountCents: -1270 }))).toBe(true);
    expect(fitsLoosely(entry, row({ id: 'b', date: '2026-11-18' }))).toBe(false);
    expect(fitsLoosely(entry, row({ id: 'b', amountCents: -1300 }))).toBe(false);
    expect(fitsLoosely(entry, row({ id: 'b', amountCents: 1250 }))).toBe(false);
  });

  it('one exact fit is linked without asking; the nearer day wins, then the title', () => {
    const near = row({ id: 'b-near', date: '2026-11-11', merchant: 'SOMETHING ELSE' });
    const far = row({ id: 'b-far', date: '2026-11-12', merchant: 'BAGELS' });
    expect([...autoLinks([entry], [far, near], new Set())]).toEqual([['e1', 'b-near']]);
    const sameDayOther = row({ id: 'b-other', date: '2026-11-11', merchant: 'PARKING' });
    const sameDayBagels = row({ id: 'b-bagels', date: '2026-11-11', merchant: 'BAGELS & BEANS' });
    expect([...autoLinks([entry], [sameDayOther, sameDayBagels], new Set())]).toEqual([['e1', 'b-bagels']]);
  });

  it('two different rows that fit an entry equally well are left to the person — and so are two different entries after one row', () => {
    const north = row({ id: 'b-a', date: '2026-11-11', merchant: 'SHOP NORTH' });
    const south = row({ id: 'b-b', date: '2026-11-11', merchant: 'SHOP SOUTH' });
    expect(autoLinks([row({ id: 'e1', merchant: 'Shop' })], [north, south], new Set()).size).toBe(0);

    const one = row({ id: 'b-one', date: '2026-11-10', merchant: 'SHOP' });
    const different = [row({ id: 'e1', merchant: 'Shop' }), row({ id: 'e2', merchant: 'Shop', titleOverride: 'Shop Rotterdam' })];
    expect(autoLinks(different, [one], new Set()).size).toBe(0);
    const nearer = [row({ id: 'e1', merchant: 'Shop' }), row({ id: 'e2', merchant: 'Shop', date: '2026-11-09' })];
    expect([...autoLinks(nearer, [one], new Set())]).toEqual([['e1', 'b-one']]);
  });

  it('rows nothing tells apart are interchangeable: one of them links, the first by id', () => {
    const twins = [row({ id: 'b-b', date: '2026-11-11', merchant: 'SHOP' }), row({ id: 'b-a', date: '2026-11-11', merchant: 'SHOP' })];
    expect([...autoLinks([row({ id: 'e1', merchant: 'Shop' })], twins, new Set())]).toEqual([['e1', 'b-a']]);
    const same = [row({ id: 'e2', merchant: 'Shop' }), row({ id: 'e1', merchant: 'Shop' })];
    expect([...autoLinks(same, [row({ id: 'b-one', date: '2026-11-10', merchant: 'SHOP' })], new Set())]).toEqual([['e1', 'b-one']]);
  });

  it('the shared rule: two entries nothing tells apart take two bank rows nothing tells apart, and the one a nearer entry beat takes the next fit', () => {
    const twins = [row({ id: 'e1', merchant: 'Parking' }), row({ id: 'e2', merchant: 'Parking' })];
    const bankTwins = [row({ id: 'b1', merchant: 'PARKING' }), row({ id: 'b2', merchant: 'PARKING' })];
    expect([...autoLinks(twins, bankTwins, new Set())]).toEqual([['e1', 'b1'], ['e2', 'b2']]);

    const early = row({ id: 'e-early', date: '2026-11-09', merchant: 'Gym' });
    const late = row({ id: 'e-late', date: '2026-11-10', merchant: 'Gym' });
    const banks = [row({ id: 'b-10', date: '2026-11-10', merchant: 'GYM' }), row({ id: 'b-12', date: '2026-11-12', merchant: 'GYM' })];
    expect([...autoLinks([early, late], banks, new Set())]).toEqual([['e-early', 'b-12'], ['e-late', 'b-10']]);
  });

  it('an ING card row may lie two weeks from the entry', () => {
    const card = row({ id: 'b-card', date: '2026-11-20', merchant: 'WEBSHOP' });
    expect(autoLinks([entry], [card], new Set()).size).toBe(0);
    expect([...autoLinks([entry], [card], new Set(), (r) => r.id === 'b-card')]).toEqual([['e1', 'b-card']]);
  });

  it('linked entries, deleted rows, taken bank rows and a pair a person took apart are left alone', () => {
    const bank = row({ id: 'b1', merchant: 'BAGELS' });
    expect(autoLinks([row({ id: 'e1', bankTxId: 'b0' })], [bank], new Set()).size).toBe(0);
    expect(autoLinks([row({ id: 'e1', deleted: 1 })], [bank], new Set()).size).toBe(0);
    expect(autoLinks([entry], [{ ...bank, deleted: 1 }], new Set()).size).toBe(0);
    expect(autoLinks([entry], [bank], new Set(['b1'])).size).toBe(0);
    expect(autoLinks([{ ...row({ id: 'e1' }), ...tickFields(NOT_BANK_SET, ['b1']) }], [bank], new Set()).size).toBe(0);
    // …but a person may still pick that very row by hand
    expect(linkCandidates({ ...row({ id: 'e1' }), ...tickFields(NOT_BANK_SET, ['b1']) }, [bank], new Set()).map((b) => b.id)).toEqual(['b1']);
  });

  it('the rows offered for a link by hand: the exact fits first, then the wider ones, nearest first', () => {
    const exactLate = row({ id: 'exact-late', date: '2026-11-12' });
    const exactSame = row({ id: 'exact-same', date: '2026-11-10' });
    const wide = row({ id: 'wide', date: '2026-11-11', amountCents: -1260 });
    const tooFar = row({ id: 'too-far', date: '2026-12-01' });
    const taken = row({ id: 'taken' });
    expect(linkCandidates(entry, [wide, exactLate, tooFar, taken, exactSame], new Set(['taken'])).map((b) => b.id)).toEqual(['exact-same', 'exact-late', 'wide']);
  });

  it('on an ING card the rows offered by hand reach two weeks, the exact fits first', () => {
    const settled = row({ id: 'settled', date: '2026-11-22' });
    const near = row({ id: 'near', date: '2026-11-19', amountCents: -1260 });
    const beyond = row({ id: 'beyond', date: '2026-11-26' });
    expect(linkCandidates(entry, [near, settled, beyond], new Set()).map((b) => b.id)).toEqual([]);
    const card = () => true;
    expect(linkCandidates(entry, [near, settled, beyond], new Set(), card).map((b) => b.id)).toEqual(['settled', 'near']);
  });
});

describe('an entry and the balance (#547)', () => {
  const account = { balanceAsOf: '2026-11-10' };

  it('the tick starts on for an entry dated on or after the bank’s balance; an older one is in the bank’s number already', () => {
    expect(canCountInBalance('2026-11-10', account)).toBe(true);
    expect(canCountInBalance('2026-11-12', account)).toBe(true);
    expect(canCountInBalance('2026-11-09', account)).toBe(false);
    expect(canCountInBalance('2020-01-01', {})).toBe(true);
  });

  it('it counts while the person lets it, until the bank books it or its balance has clearly passed it', () => {
    const entry = { date: '2026-11-10', inBalance: 1 as const };
    expect(countsInBalance(entry, account, null)).toBe(true);
    expect(countsInBalance({ ...entry, inBalance: 0 }, account, null)).toBe(false);
    expect(countsInBalance({ date: '2026-11-10' }, account, null)).toBe(false);
    // linked to a reserved amount: the bank's balance does not hold it yet; booked: it does
    expect(countsInBalance(entry, account, { pending: 1 })).toBe(true);
    expect(countsInBalance(entry, account, { pending: 0 })).toBe(false);
    expect(countsInBalance(entry, account, {})).toBe(false);
    // a balance two days on may still miss it; three days on has passed it
    expect(countsInBalance(entry, { balanceAsOf: '2026-11-12' }, null)).toBe(true);
    expect(countsInBalance(entry, { balanceAsOf: '2026-11-13' }, null)).toBe(false);
    expect(countsInBalance(entry, {}, null)).toBe(true);
  });
});
