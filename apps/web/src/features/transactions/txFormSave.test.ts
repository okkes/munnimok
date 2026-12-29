// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { SpaceAccount } from '@/db/joined';
import type { AccountRow, TransactionRow } from '@/db/types';
import { buildCatalog } from '@/domain/catalog';
import { readForm } from './txFormReading';
import { editedTxFields, formEntry, storedValues, valuesOnRow } from './txFormSave';
import type { TxFormTouched, TxFormValues } from './txFormSave';

const account = (id: string, more: Partial<AccountRow> = {}): SpaceAccount =>
  ({ id, spaceId: 's', name: id, type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 50_000, deleted: 0, ...more }) as SpaceAccount;

const ACCOUNTS = [
  account('main'),
  account('yen', { currency: 'JPY' }),
  account('pot', { type: 'savings' }),
  account('bank', { source: 'connector', balanceAsOf: '2026-02-01' }),
];

const ROW = {
  id: 'pay', spaceId: 's', deleted: 0, needsReview: 0, accountId: 'main', date: '2026-03-01', amountCents: -10_000, currency: 'EUR', merchant: 'Garden centre', catId: 'groceries',
} as unknown as TransactionRow;

const NOTHING: TxFormTouched = {
  amount: false, isExpense: false, merchant: false, date: false, accountId: false, filing: false, linkedAccountId: false, recurringId: false, notes: false, eventId: false, countIn: false,
};

/** what a save writes on `row` once the person changed `typed` on a form that opened on `opened` */
function edit(typed: Partial<TxFormValues>, row: TransactionRow, { opened = row, adjustTarget = false } = {}) {
  const touched = { ...NOTHING, ...Object.fromEntries(Object.keys(typed).map((key) => [key, true])) };
  const values = valuesOnRow({ ...storedValues(opened, 'en'), ...typed }, touched, row, 'en');
  const reading = readForm(formEntry({ values, elsewhere: null }), {
    row, accounts: ACCOUNTS, writable: ACCOUNTS, counterAccounts: ACCOUNTS, cats: buildCatalog([], false), historyStartDate: undefined, adjustTarget, lang: 'en',
  });
  return { valid: reading.valid, fields: editedTxFields(values, touched, { ...reading, accountId: reading.accountId ?? '' }, row, adjustTarget) };
}

const filed = (catId: string, more: Partial<TxFormValues['filing']> = {}) => ({ catId, fromCounter: false, cats: null, adjustment: false, ...more });

describe('the fields a save writes on a stored payment', () => {
  it('nothing touched writes nothing', () => {
    expect(edit({}, { ...ROW, notes: 'kept', recurringId: 'rec', cats: [{ catId: 'groceries', amountCents: 10_000 }] }).fields).toEqual({});
  });

  it('a note and an event taken off are stored as cleared, over what another device wrote there', () => {
    const theirs = { ...ROW, notes: 'their note', eventId: 'their-event' };
    expect(edit({ notes: ' ', eventId: null }, theirs, { opened: { ...ROW, notes: 'mine', eventId: 'ev' } }).fields).toEqual({ notes: null, eventId: null });
    expect(edit({ notes: '', eventId: null }, ROW).fields).toEqual({});
  });

  it('a payment turned into money in lets its recurring cost go', () => {
    expect(edit({ isExpense: false }, { ...ROW, recurringId: 'rec' }).fields).toEqual({ amountCents: 10_000, currency: 'EUR', recurringId: null });
  });

  it('a payment turned around keeps a category that fits, takes the other half of a pair, and is held until one is picked where nothing fits', () => {
    const turned = (row: Partial<TransactionRow>, more: Partial<TxFormValues> = {}) => edit({ isExpense: (row.amountCents ?? -10_000) > 0, ...more }, { ...ROW, ...row });
    const aside = turned({ catId: 'savingDeposit', linkedAccountId: 'pot' });
    expect(aside).toEqual({ valid: true, fields: { amountCents: 10_000, currency: 'EUR', catId: 'savingWithdraw', adjustment: 0 } });
    // money in on an expense category is a refund
    expect(turned({}).fields).toEqual({ amountCents: 10_000, currency: 'EUR' });
    expect(turned({ catId: 'expenseReimburse' }).fields).toMatchObject({ catId: 'reimburse' });
    expect(turned({ amountCents: 10_000, catId: 'salary' }).valid).toBe(false);
    expect(turned({ amountCents: 10_000, catId: 'salary' }, { filing: filed('groceries') })).toMatchObject({ valid: true, fields: { catId: 'groceries', amountCents: -10_000 } });
    // on the pot's own side interest has no other half
    expect(turned({ accountId: 'pot', amountCents: 10_000, catId: 'savingInterest' }).valid).toBe(false);
    expect(turned({ accountId: 'pot', catId: 'savingWithdraw', linkedAccountId: 'main' }).fields).toMatchObject({ catId: 'savingDeposit' });
  });

  it('a spread turned around is judged entry by entry', () => {
    const cats = [{ catId: 'groceries', amountCents: 6_000 }, { catId: 'expenseReimburse', amountCents: 4_000 }];
    expect(edit({ isExpense: false }, { ...ROW, cats }).fields).toMatchObject({ catId: 'groceries', cats: [cats[0], { catId: 'reimburse', amountCents: 4_000 }] });
    const income = { ...ROW, amountCents: 10_000, catId: 'salary', cats: [{ catId: 'salary', amountCents: 6_000 }, { catId: 'reimburse', amountCents: 4_000 }] };
    expect(edit({ isExpense: true }, income).valid).toBe(false);
  });

  it('a payment that stands wrong already is judged only once it is turned, moved or filed', () => {
    expect(edit({ merchant: 'Renamed' }, { ...ROW, amountCents: 10_000, catId: 'savingDeposit', linkedAccountId: 'pot' })).toEqual({ valid: true, fields: { merchant: 'Renamed' } });
  });

  it('the amount and its currency go with an account in another currency, read off the amount another device stored', () => {
    const theirs = { ...ROW, amountCents: -300, currency: 'JPY', accountId: 'yen' };
    expect(edit({ accountId: 'main' }, theirs, { opened: ROW }).fields).toEqual({ accountId: 'main', amountCents: -30_000, currency: 'EUR' });
    expect(edit({ accountId: 'pot' }, { ...ROW, catId: 'uncategorized' }).fields).toEqual({ accountId: 'pot', catId: 'savingWithdraw', adjustment: 0 });
  });

  it('a movement picked while another device took the counterparty off cannot be saved without one', () => {
    expect(edit({ filing: filed('savingDeposit') }, ROW, { opened: { ...ROW, linkedAccountId: 'pot' } }).valid).toBe(false);
  });

  it('a payment made a balance correction drops its spread, counterparty and recurring cost', () => {
    const row = { ...ROW, linkedAccountId: 'pot', recurringId: 'rec', cats: [{ catId: 'groceries', amountCents: 10_000 }] };
    expect(edit({ filing: filed('groceries', { adjustment: true }) }, row).fields).toEqual({
      catId: 'balanceAdjustment', adjustment: 1, cats: null, needsReview: 0, linkedAccountId: null, recurringId: null,
    });
  });

  it('a correction lands on the typed balance from the balance without the payment as it is stored now', () => {
    const theirs = { ...ROW, adjustment: 1 as const, catId: 'balanceAdjustment', amountCents: -20_000 };
    expect(edit({ amount: '100.00', isExpense: false }, theirs, { opened: ROW, adjustTarget: true }).fields).toEqual({ amountCents: 10_000 - 70_000, currency: 'EUR' });
  });

  it('a new day on a bank account settles whether the entry counts, and keeps the tick another device took off', () => {
    const entry = { ...ROW, accountId: 'bank', enteredAt: '2026-03-01T10:00:00Z', inBalance: 1 as const };
    expect(edit({ date: '2026-01-01' }, entry).fields).toEqual({ date: '2026-01-01', enteredAt: entry.enteredAt, inBalance: 0 });
    expect(edit({ date: '2026-03-02' }, { ...entry, inBalance: 0 }, { opened: entry }).fields).toEqual({ date: '2026-03-02', enteredAt: entry.enteredAt, inBalance: 0 });
  });

  it('a spread two devices left short of the amount is made to add up by the next save, whatever it changes', () => {
    const torn = { ...ROW, cats: [{ catId: 'groceries', amountCents: 3_000 }, { catId: 'transport', amountCents: 1_000 }] };
    expect(edit({ merchant: 'Renamed' }, torn).fields).toEqual({
      merchant: 'Renamed', catId: 'groceries', adjustment: 0, cats: [{ catId: 'groceries', amountCents: 7_500 }, { catId: 'transport', amountCents: 2_500 }],
    });
  });
});
