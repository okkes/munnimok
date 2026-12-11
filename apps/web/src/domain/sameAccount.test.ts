import { describe, expect, it } from 'vitest';
import type { AccountRow, TransactionRow } from '@/db/types';
import { hasIban, lastDigitsOf, pairKeyOf, partyOf, recentPayments, refPrefixOf, sameAccountEvidence, toldApartNames, verdictOf } from './sameAccount';
import type { AccountSide, PartyNaming } from './sameAccount';

const naming: PartyNaming = {
  aggregator: (provider) => provider === 'open-party',
  nameOf: (id) => ({ 'card-party': 'Card Party', ing: 'ING', 'ing-nl': 'ING' })[id] ?? id,
};

const account = (id: string, over: Partial<AccountRow> = {}): AccountRow =>
  ({ id, spaceId: `feed-${id}`, name: 'Wallet', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, deleted: 0, fieldVersions: {}, ...over }) as AccountRow;

let counter = 0;
const row = (accountId: string, date: string, amountCents: number, over: Partial<TransactionRow> = {}): TransactionRow =>
  ({ id: `${accountId}-${(counter += 1)}`, spaceId: `feed-${accountId}`, accountId, date, amountCents, merchant: 'SHOP', currency: 'EUR', deleted: 0, fieldVersions: {}, ...over }) as TransactionRow;

/** four payments both sources booked, a day apart */
const paidTwice = (a: string, b: string): [TransactionRow[], TransactionRow[]] => {
  const days = ['2026-05-02', '2026-05-09', '2026-05-16', '2026-05-23'];
  return [days.map((day, i) => row(a, day, -1000 - i)), days.map((day, i) => row(b, day.replace(/\d\d$/, (d) => String(Number(d) + 1).padStart(2, '0')), -1000 - i))];
};

const side = (acct: AccountRow, rows: TransactionRow[] = []): AccountSide => ({ account: acct, rows });

describe('the same account without an IBAN', () => {
  it('an IBAN is told from a card’s, a wallet’s or a file’s own reference', () => {
    expect(hasIban({ iban: 'NL00TEST0123456789' })).toBe(true);
    expect(hasIban({ iban: 'nl00 test 0123 4567 89' })).toBe(true);
    expect(hasIban({ iban: '12345678' })).toBe(false);
    expect(hasIban({ iban: 'CARD-REFERENCE' })).toBe(false);
    expect(hasIban({})).toBe(false);
  });

  it('the last digits come from a masked number or a file’s reference, never from an IBAN', () => {
    expect(lastDigitsOf({ maskedNumber: '**** **** **** 4321' })).toBe('4321');
    expect(lastDigitsOf({ iban: '1111****5678' })).toBe('5678');
    expect(lastDigitsOf({ iban: 'NL00TEST0123456789' })).toBeNull();
    expect(lastDigitsOf({ iban: 'CARD-REFERENCE' })).toBeNull();
  });

  it('the party is the bank an open-banking party names, a connector’s party, or a file’s format', () => {
    expect(partyOf(account('a', { bankId: 'Card Party|NL', provider: 'open-party' }), naming)).toEqual({ word: 'card', label: 'Card Party' });
    expect(partyOf(account('a', { bankId: 'CARD_CARDNL2A', provider: 'open-party' }), naming)?.word).toBe('card');
    expect(partyOf(account('a', { provider: 'ing-nl' }), naming)).toEqual({ word: 'ing', label: 'ING' });
    expect(partyOf(account('a', { provider: 'open-party' }), naming)).toBeNull();
    expect(partyOf(account('a', { source: 'camt053' }), naming, 'ing')).toEqual({ word: 'ing', label: 'ING' });
    expect(refPrefixOf([{ importRef: 'BANK-REF' }, { importRef: 'ing:key:1' }])).toBe('ing');
  });

  it('the pairs say match, apart or too few to tell; the merge’s warning asks for fewer payments', () => {
    expect(verdictOf({ pairs: 4, here: 5, there: 6 })).toBe('match');
    expect(verdictOf({ pairs: 0, here: 5, there: 5 })).toBe('apart');
    expect(verdictOf({ pairs: 2, here: 5, there: 5 })).toBe('unclear');
    expect(verdictOf({ pairs: 0, here: 2, there: 2 })).toBe('unclear');
    expect(verdictOf({ pairs: 0, here: 2, there: 1 }, 1)).toBe('apart');
    expect(verdictOf({ pairs: 0, here: 0, there: 0 }, 1)).toBe('unclear');
  });

  it('a wallet connected twice: the same bank, the same name and its payments pairing up', () => {
    const first = account('w1', { name: 'J Doe', bankId: 'Card Party|NL', provider: 'open-party' });
    const second = account('w2', { name: 'j  doe', bankId: 'Card Party|NL', provider: 'open-party' });
    const [rowsA, rowsB] = paidTwice('w2', 'w1');
    const evidence = sameAccountEvidence(side(second, rowsA), side(first, rowsB), naming);
    expect(evidence).toMatchObject({ kind: 'checking', party: { label: 'Card Party' }, digits: null, name: 'j  doe' });
    // the days both cover: the first payment, a day before the other source begins, is not compared
    expect(evidence?.payments).toEqual({ pairs: 3, here: 3, there: 3, from: '2026-05-03', to: '2026-05-23' });
  });

  it('a card from a statement file and from a connector: the same last digits and the same bank, no days in common', () => {
    const file = account('f', { name: 'Card export', source: 'camt053', type: 'credit', iban: '1111****5678' });
    const fetched = account('c', { name: 'Credit card', provider: 'ing-nl', partyType: 'credit', type: 'checking', maskedNumber: '**** 5678' });
    const evidence = sameAccountEvidence(side(fetched, [row('c', '2026-06-01', -500)]), side(file, [row('f', '2026-01-01', -500, { importRef: 'ing:k:1' })]), naming);
    expect(evidence).toMatchObject({ kind: 'credit', digits: '5678', party: { word: 'ing' }, name: null, payments: null });
  });

  it('other last digits, or payments that do not pair, tell two accounts apart whatever else they share', () => {
    const a = account('a', { name: 'Card', bankId: 'Card Party|NL', maskedNumber: '**** 1111' });
    const b = account('b', { name: 'Card', bankId: 'Card Party|NL', maskedNumber: '**** 2222' });
    const [rowsA, rowsB] = paidTwice('a', 'b');
    expect(sameAccountEvidence(side(a, rowsA), side(b, rowsB), naming)).toBeNull();

    const c = account('c', { name: 'Savings pot', bankId: 'Card Party|NL' });
    const d = account('d', { name: 'Savings pot', bankId: 'Card Party|NL' });
    const days = ['2026-05-02', '2026-05-09', '2026-05-16', '2026-05-23'];
    expect(sameAccountEvidence(side(c, days.map((day) => row('c', day, -100))), side(d, days.map((day) => row('d', day, -999))), naming)).toBeNull();
  });

  it('a shared name or bank alone asks nothing: the digits or the payments must speak too', () => {
    const a = account('a', { name: 'Savings pot', bankId: 'Card Party|NL' });
    const b = account('b', { name: 'Savings pot', bankId: 'Card Party|NL' });
    expect(sameAccountEvidence(side(a), side(b), naming)).toBeNull();
    // the payments pair up, but nothing else is shared: an open-banking party is no bank of its own
    const c = account('c', { name: 'One', provider: 'open-party' });
    const d = account('d', { name: 'Two', provider: 'open-party' });
    const [rowsC, rowsD] = paidTwice('c', 'd');
    expect(sameAccountEvidence(side(c, rowsC), side(d, rowsD), naming)).toBeNull();
  });

  it('never an account with an IBAN, of another currency or kind, kept apart or merged already', () => {
    const base = { name: 'Wallet', bankId: 'Card Party|NL', maskedNumber: '**** 4321' };
    const a = account('a', base);
    const cases: Partial<AccountRow>[] = [{ iban: 'NL00TEST0123456789' }, { currency: 'USD' }, { type: 'savings' }, { keptApart: 1 }, { mergedInto: 'a' }, { archived: 1 }];
    for (const over of cases) expect(sameAccountEvidence(side(a), side(account('b', { ...base, ...over })), naming)).toBeNull();
    expect(sameAccountEvidence(side(a), side(account('b', base)), naming)?.digits).toBe('4321');
  });

  it('only the recent days both accounts cover are compared', () => {
    const a = account('a');
    const b = account('b');
    const old = row('a', '2025-01-10', -700);
    const oldTwin = row('b', '2025-01-10', -700);
    const recent = recentPayments(side(a, [old, row('a', '2026-05-01', -100), row('a', '2026-06-01', -200)]), side(b, [oldTwin, row('b', '2026-05-02', -100), row('b', '2026-06-01', -200)]));
    expect(recent).toEqual({ from: '2026-03-03', to: '2026-06-01', pairs: 2, here: 2, there: 2 });
    expect(recentPayments(side(a, [row('a', '2026-01-01', -1)]), side(b, [row('b', '2026-02-01', -1)]))).toBeNull();
  });

  it('two accounts called alike are named with the number each states; other names stay as they are', () => {
    expect(toldApartNames({ name: 'Card', iban: '11114321' }, { name: 'CARD', iban: '33339876' })).toEqual(['Card (…4321)', 'CARD (…9876)']);
    expect(toldApartNames({ name: 'Card', iban: '11114321' }, { name: 'Card', maskedNumber: '2222 **** 4321' })).toEqual(['Card (11114321)', 'Card (2222****4321)']);
    expect(toldApartNames({ name: 'Card', iban: '11114321' }, { name: 'Card' })).toEqual(['Card (…4321)', 'Card']);
    expect(toldApartNames({ name: 'Card', iban: '11114321' }, { name: 'Card', iban: '1111 4321' })).toEqual(['Card', 'Card']);
    expect(toldApartNames({ name: 'Card', iban: '11114321' }, { name: 'Wallet', iban: '33339876' })).toEqual(['Card', 'Wallet']);
  });

  it('a pair has one key whichever account comes first', () => {
    expect(pairKeyOf('b', 'a')).toBe(pairKeyOf('a', 'b'));
  });
});
