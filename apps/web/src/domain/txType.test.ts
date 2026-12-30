import { describe, expect, it } from 'vitest';
import {
  accountStamp,
  allowedSpecialCats,
  applyTypeChange,
  categoryConflictsWithType,
  counterGoesWith,
  counterTypesFor,
  familyForCounter,
  fitToMatrix,
  movementCatFor,
  movementCatOn,
  movementCatsForCounter,
  pickedCounterCat,
  typeForLinkedAccount,
} from './txType';
import type { AccountType, TxType } from '@/db/types';

describe('typeForLinkedAccount (R2 inversion, 2026-08-05)', () => {
  // any tracked counterparty makes the source leg a plain transfer; the special meaning lives on the counter's own ledger
  const cases: AccountType[] = ['savings', 'credit', 'mortgage', 'loan', 'brokerage', 'checking', 'cash'];
  it.each(cases)('%s account -> transfer', (accountType) => {
    expect(typeForLinkedAccount(accountType)).toBe('transfer');
  });
});

describe('accountStamp (R1)', () => {
  const cases: [AccountType, TxType | undefined][] = [
    ['savings', 'saving'],
    ['mortgage', 'debtPayment'],
    ['loan', 'debtPayment'],
    ['brokerage', 'investment'],
    // credit deliberately unstamped: its feed rows are purchases
    ['credit', undefined],
    ['checking', undefined],
    ['cash', undefined],
  ];
  it.each(cases)('%s account -> %s', (accountType, expected) => {
    expect(accountStamp(accountType)).toBe(expected);
  });
  it('no account, no stamp', () => {
    expect(accountStamp(undefined)).toBeUndefined();
  });
});

describe('#133 r5 — the bijection: category ⟺ counter kind ⟺ sign', () => {
  describe('familyForCounter', () => {
    const cases: [AccountType, TxType][] = [
      ['savings', 'saving'],
      ['loan', 'debtPayment'],
      ['mortgage', 'debtPayment'],
      ['brokerage', 'investment'],
      ['funding', 'funding'],
      ['checking', 'transfer'],
      ['cash', 'transfer'],
      ['credit', 'transfer'],
    ];
    it.each(cases)('%s counter -> %s', (accountType, family) => {
      expect(familyForCounter(accountType)).toBe(family);
    });
  });

  describe('movementCatFor — the write side', () => {
    const out: [AccountType, string][] = [
      ['savings', 'savingDeposit'],
      ['loan', 'loanRepayment'],
      ['mortgage', 'loanRepayment'],
      // #252: Bought/Sold are brokerage-internal; the movement pair is Invested/Withdrawn
      ['brokerage', 'investContribution'],
      ['funding', 'fundingOut'],
      ['checking', 'transferOut'],
      ['credit', 'transferOut'],
      ['cash', 'cashWithdraw'],
    ];
    it.each(out)('money out to a %s account files %s', (accountType, catId) => {
      expect(movementCatFor(accountType, -1200)).toBe(catId);
    });
    const inn: [AccountType, string][] = [
      ['savings', 'savingWithdraw'],
      ['loan', 'debtBorrowed'],
      ['brokerage', 'investWithdraw'],
      ['funding', 'fundingIn'],
      ['checking', 'transferIn'],
      ['cash', 'cashDeposit'],
    ];
    it.each(inn)('money in from a %s account files %s', (accountType, catId) => {
      expect(movementCatFor(accountType, 1200)).toBe(catId);
    });
  });

  describe('allowedSpecialCats — what the picker may offer', () => {
    it('a regular account offers exactly ONE sub per family and side (#252: the movement pair, never Bought/Sold)', () => {
      expect([...allowedSpecialCats('checking', 'debit')].sort()).toEqual(
        ['cashWithdraw', 'fundingOut', 'investContribution', 'loanRepayment', 'savingDeposit', 'transferOut'].sort(),
      );
      expect([...allowedSpecialCats('checking', 'credit')].sort()).toEqual(
        ['cashDeposit', 'fundingIn', 'investWithdraw', 'debtBorrowed', 'savingWithdraw', 'transferIn'].sort(),
      );
    });
    it('Take out, Interest, Fees and the broker-internal picks never appear on a regular row (#252 user ss)', () => {
      const debit = allowedSpecialCats('checking', 'debit');
      for (const hidden of ['savingWithdraw', 'savingInterest', 'savingFees', 'debtInterest', 'debtFees', 'investDividend', 'investFees', 'investBuy', 'investSell']) {
        expect(debit.has(hidden)).toBe(false);
      }
    });
    it('the savings ledger runs sign-inverted: money in = Set aside or Interest', () => {
      expect([...allowedSpecialCats('savings', 'credit')].sort()).toEqual(['savingDeposit', 'savingInterest']);
      expect([...allowedSpecialCats('savings', 'debit')].sort()).toEqual(['savingFees', 'savingWithdraw']);
    });
    it('the loan ledger: + is the repayment arriving, − grows the debt', () => {
      expect([...allowedSpecialCats('loan', 'credit')]).toEqual(['loanRepayment']);
      expect([...allowedSpecialCats('loan', 'debit')].sort()).toEqual(['debtBorrowed', 'debtFees', 'debtInterest']);
    });
    it('the credit card (user 2026-10-06): the debt story AND the regular cell — a card is a regular account too', () => {
      const incoming = allowedSpecialCats('credit', 'credit');
      for (const id of ['loanRepayment', 'transferIn', 'savingWithdraw']) expect(incoming.has(id)).toBe(true);
      const outgoing = allowedSpecialCats('credit', 'debit');
      for (const id of ['debtBorrowed', 'debtInterest', 'debtFees', 'transferOut', 'savingDeposit', 'cashWithdraw']) expect(outgoing.has(id)).toBe(true);
    });
    it('the brokerage ledger (#252): Invested/Sold/Dividends land, Withdrawn/Bought/Fees drain', () => {
      expect([...allowedSpecialCats('brokerage', 'credit')].sort()).toEqual(['investContribution', 'investDividend', 'investSell']);
      expect([...allowedSpecialCats('brokerage', 'debit')].sort()).toEqual(['investBuy', 'investFees', 'investWithdraw']);
    });
    it('the generic Invest sub is in NO cell — hidden wherever context filters', () => {
      for (const type of ['checking', 'savings', 'brokerage'] as AccountType[]) {
        expect(allowedSpecialCats(type, 'debit').has('invest')).toBe(false);
        expect(allowedSpecialCats(type, 'credit').has('invest')).toBe(false);
      }
    });
  });

  describe('which accounts may stand on the other side: account × direction × category', () => {
    const OUT = 'debit' as const;
    const IN = 'credit' as const;
    const POT: AccountType[] = ['brokerage', 'cash', 'checking', 'credit', 'savings'];
    const DEBT: AccountType[] = [...POT, 'loan', 'mortgage'];
    const OWED: AccountType[] = ['credit', 'loan', 'mortgage'];
    const SHARED: AccountType[] = ['brokerage', 'cash', 'checking', 'funding', 'savings'];
    const sorted = (types: readonly AccountType[] | undefined) => types && [...types].sort((a, b) => a.localeCompare(b));

    // every category a picker offers on that account and side is a row here, and nothing else is
    const REGULAR_OUT: Record<string, AccountType[]> = {
      savingDeposit: ['savings'], loanRepayment: OWED, investContribution: ['brokerage'], fundingOut: SHARED, transferOut: ['checking', 'credit'], cashWithdraw: ['cash'],
    };
    const REGULAR_IN: Record<string, AccountType[]> = {
      savingWithdraw: ['savings'], debtBorrowed: OWED, investWithdraw: ['brokerage'], fundingIn: SHARED, transferIn: ['checking', 'credit'], cashDeposit: ['cash'],
    };
    const DEBT_OUT = { debtBorrowed: DEBT, debtInterest: DEBT, debtFees: DEBT };
    const TABLE: [AccountType, 'debit' | 'credit', Record<string, AccountType[]>][] = [
      ['checking', OUT, REGULAR_OUT],
      ['checking', IN, REGULAR_IN],
      ['cash', OUT, REGULAR_OUT],
      ['cash', IN, REGULAR_IN],
      ['funding', OUT, REGULAR_OUT],
      ['funding', IN, REGULAR_IN],
      // money taken off a card lands on an account that holds money; its interest and fees come from the bank itself
      ['credit', OUT, { ...REGULAR_OUT, debtBorrowed: POT, debtInterest: [], debtFees: [] }],
      ['credit', IN, { ...REGULAR_IN, loanRepayment: POT }],
      ['savings', OUT, { savingWithdraw: POT, savingFees: POT }],
      ['savings', IN, { savingDeposit: POT, savingInterest: POT }],
      ['brokerage', OUT, { investWithdraw: POT, investBuy: POT, investFees: POT }],
      ['brokerage', IN, { investContribution: POT, investSell: POT, investDividend: POT }],
      ['loan', OUT, DEBT_OUT],
      ['loan', IN, { loanRepayment: DEBT }],
      ['mortgage', OUT, DEBT_OUT],
      ['mortgage', IN, { loanRepayment: DEBT }],
    ];
    const rows = TABLE.flatMap(([ledger, side, cells]) => Object.entries(cells).map(([catId, types]) => [ledger, side, catId, types] as const));
    it.each(rows)('on a %s account, %s, filed %s', (ledger, side, catId, types) => {
      expect(sorted(counterTypesFor(catId, ledger, side))).toEqual(sorted(types));
    });
    it.each(TABLE)('on a %s account, %s: the picker offers the categories of the table', (ledger, side, cells) => {
      expect([...allowedSpecialCats(ledger, side)].sort()).toEqual(Object.keys(cells).sort());
    });

    it('a repayment arriving on a credit card came from a current, savings or cash account', () => {
      const from = counterTypesFor('loanRepayment', 'credit', IN);
      for (const type of ['checking', 'savings', 'cash'] as const) expect(from).toContain(type);
      expect(from).not.toContain('loan');
    });
    it('the same repayment leaving the current account goes to the card', () => {
      expect(counterTypesFor('loanRepayment', 'checking', OUT)).toContain('credit');
      expect(counterTypesFor('loanRepayment', 'checking', OUT)).not.toContain('savings');
    });

    it('a category stored for the other direction asks as its other side does', () => {
      expect(counterTypesFor('savingWithdraw', 'checking', OUT)).toEqual(['savings']);
      expect(counterTypesFor('loanRepayment', 'checking', IN)).toEqual(counterTypesFor('debtBorrowed', 'checking', IN));
    });
    it('a value story read off its own account asks for the kind of account it belongs to', () => {
      expect(counterTypesFor('savingInterest', 'checking', IN)).toEqual(['savings']);
      expect(counterTypesFor('investBuy', 'checking', OUT)).toEqual(['brokerage']);
      expect(sorted(counterTypesFor('debtFees', undefined, OUT))).toEqual(OWED);
    });
    it('a payment no special category was given to may name any account, on a pot’s or a loan’s own ledger what fits it', () => {
      for (const ledger of ['checking', 'cash', 'credit', undefined] as const) {
        for (const catId of ['groceries', 'uncategorized', undefined]) expect(counterTypesFor(catId, ledger, OUT)).toBeUndefined();
      }
      for (const side of [IN, OUT]) {
        expect(sorted(counterTypesFor('uncategorized', 'savings', side))).toEqual(POT);
        expect(sorted(counterTypesFor('transferOut', 'brokerage', side))).toEqual(POT);
        expect(sorted(counterTypesFor(undefined, 'loan', side))).toEqual(sorted(DEBT));
      }
    });
  });

  describe('movementCatsForCounter — what a standing counterparty can mean', () => {
    const KINDS: AccountType[] = ['savings', 'loan', 'mortgage', 'credit', 'brokerage', 'funding', 'checking', 'cash'];
    const meant = (counter: AccountType, side: 'debit' | 'credit', ledger: AccountType) => [...movementCatsForCounter(counter, side, ledger)].sort();
    it('#218: a credit counter can mean TWO things — transfer or debt payment', () => {
      expect(meant('credit', 'debit', 'checking')).toEqual(['loanRepayment', 'transferOut']);
      expect(meant('credit', 'credit', 'checking')).toEqual(['debtBorrowed', 'transferIn']);
      expect(meant('loan', 'debit', 'checking')).toEqual(['loanRepayment']);
    });
    it('an account that holds money can be a shared pot beside what its kind means', () => {
      expect(meant('savings', 'debit', 'checking')).toEqual(['fundingOut', 'savingDeposit']);
      // #574: a cash counter is never "Transfer out"
      expect(meant('cash', 'debit', 'checking')).toEqual(['cashWithdraw', 'fundingOut']);
      expect(meant('cash', 'credit', 'checking')).toEqual(['cashDeposit', 'fundingIn']);
    });
    it('money arriving on a card from an account that holds money can be a repayment too', () => {
      expect(meant('checking', 'credit', 'credit')).toEqual(['fundingIn', 'loanRepayment', 'transferIn']);
      expect(meant('savings', 'credit', 'credit')).toEqual(['fundingIn', 'loanRepayment', 'savingWithdraw']);
      expect(meant('loan', 'credit', 'credit')).toEqual(['debtBorrowed']);
      expect(meant('checking', 'debit', 'credit')).toEqual(['debtBorrowed', 'fundingOut', 'transferOut']);
    });
    it.each<[AccountType, string, string]>([
      ['savings', 'savingDeposit', 'savingWithdraw'],
      ['brokerage', 'investContribution', 'investWithdraw'],
      ['loan', 'loanRepayment', 'debtBorrowed'],
      ['mortgage', 'loanRepayment', 'debtBorrowed'],
    ])('%s: any standing counterparty means the ledger’s own movement, and a pick files it', (ledger, moneyIn, moneyOut) => {
      for (const counter of KINDS) {
        expect([...movementCatsForCounter(counter, 'credit', ledger)]).toEqual([moneyIn]);
        expect([...movementCatsForCounter(counter, 'debit', ledger)]).toEqual([moneyOut]);
        expect(movementCatOn(ledger, counter, 1200)).toBe(moneyIn);
        expect(movementCatOn(ledger, counter, -1200)).toBe(moneyOut);
      }
    });
    it('on a regular account the pick files what the counter’s kind means', () => {
      for (const counter of KINDS) expect(movementCatOn('checking', counter, -1200)).toBe(movementCatFor(counter, -1200));
    });
  });

  it('counterGoesWith — an account fits a category on its side, and an ordinary category has no other side', () => {
    expect(counterGoesWith('loanRepayment', 'credit', 'checking', 'credit')).toBe(true);
    expect(counterGoesWith('loanRepayment', 'credit', 'loan', 'credit')).toBe(false);
    expect(counterGoesWith('savingInterest', 'savings', 'checking', 'credit')).toBe(true);
    for (const catId of ['groceries', 'uncategorized', undefined]) expect(counterGoesWith(catId, 'savings', 'checking', 'credit')).toBe(false);
  });

  describe('pickedCounterCat — what a payment is filed as once its counterparty is picked', () => {
    it('a movement the account can stand for stays as the person filed it', () => {
      expect(pickedCounterCat('loanRepayment', 'credit', 'checking', 1200)).toBe('loanRepayment');
      expect(pickedCounterCat('loanRepayment', 'checking', 'credit', -1200)).toBe('loanRepayment');
      expect(pickedCounterCat('transferOut', 'checking', 'credit', -1200)).toBe('transferOut');
      expect(pickedCounterCat('fundingOut', 'checking', 'savings', -1200)).toBe('fundingOut');
    });
    it('any other is filed by the kind of the account', () => {
      expect(pickedCounterCat('loanRepayment', 'checking', 'savings', -1200)).toBe('savingDeposit');
      expect(pickedCounterCat('uncategorized', 'checking', 'credit', -1200)).toBe('transferOut');
      expect(pickedCounterCat(undefined, 'credit', 'checking', 1200)).toBe('transferIn');
      expect(pickedCounterCat('savingInterest', 'savings', 'checking', 1200)).toBe('savingDeposit');
    });
  });

  describe('#564 fitToMatrix — a suggestion obeys the cell the picker shows', () => {
    it('a movement read from the wrong side turns into its sibling on this side', () => {
      expect(fitToMatrix('savingDeposit', 'checking', 'credit')).toBe('savingWithdraw');
      expect(fitToMatrix('savingWithdraw', 'checking', 'debit')).toBe('savingDeposit');
      expect(fitToMatrix('loanRepayment', 'checking', 'credit')).toBe('debtBorrowed');
      expect(fitToMatrix('cashDeposit', 'checking', 'debit')).toBe('cashWithdraw');
      expect(fitToMatrix('transferIn', undefined, 'debit')).toBe('transferOut');
      // the pot's own ledger runs sign-inverted
      expect(fitToMatrix('savingWithdraw', 'savings', 'credit')).toBe('savingDeposit');
    });
    it('what the cell allows, and every ordinary category, passes untouched', () => {
      expect(fitToMatrix('savingWithdraw', 'checking', 'credit')).toBe('savingWithdraw');
      expect(fitToMatrix('groceries', 'savings', 'credit')).toBe('groceries');
    });
    it('a value story that only lives on the pot is no suggestion on an ordinary account', () => {
      expect(fitToMatrix('savingInterest', 'checking', 'credit')).toBeNull();
      // fees are no other half of interest; what was bought is sold again
      expect(fitToMatrix('savingInterest', 'savings', 'debit')).toBeNull();
      expect(fitToMatrix('investBuy', 'brokerage', 'credit')).toBe('investSell');
    });
  });
});

describe('categoryConflictsWithType', () => {
  it('flags a category that does not support the type', () => {
    expect(categoryConflictsWithType(['expense'], 'saving')).toBe(true);
    expect(categoryConflictsWithType(['expense'], 'expense')).toBe(false);
    expect(categoryConflictsWithType(['saving'], 'saving')).toBe(false);
  });
  it('multi-type and typeless categories never conflict with a matching type', () => {
    expect(categoryConflictsWithType(['income', 'expense'], 'expense')).toBe(false);
    expect(categoryConflictsWithType([], 'transfer')).toBe(false); // universal fallback
  });
});

describe('applyTypeChange', () => {
  it('keeps a compatible category', () => {
    const fields = applyTypeChange({
      nextType: 'expense',
      linkedAccountId: null,
      currentCatId: 'groceries',
      catTxTypes: ['expense'],
    });
    expect(fields).toEqual({ linkedAccountId: undefined });
  });

  it('resets a conflicting category to uncategorized and flags review', () => {
    const fields = applyTypeChange({
      nextType: 'transfer',
      linkedAccountId: 'acc-2',
      currentCatId: 'groceries',
      catTxTypes: ['expense'],
    });
    expect(fields).toEqual({
      linkedAccountId: 'acc-2',
      catId: 'uncategorized',
      needsReview: 1,
    });
  });

  describe('the locked family sub at the write edge (arc 2)', () => {
    it('a conflicting category files the sign-picked sub instead of review', () => {
      const fields = applyTypeChange({
        nextType: 'transfer',
        linkedAccountId: 'acc-2',
        currentCatId: 'groceries',
        catTxTypes: ['expense'],
        amountCents: -5000,
      });
      expect(fields).toEqual({ linkedAccountId: 'acc-2', catId: 'transferOut' });
    });

    it('a placeholder category files too — both signs', () => {
      const bare = { linkedAccountId: null, catTxTypes: [] as TxType[] };
      expect(applyTypeChange({ ...bare, nextType: 'saving', currentCatId: undefined, amountCents: -100 }).catId).toBe('savingDeposit');
      expect(applyTypeChange({ ...bare, nextType: 'saving', currentCatId: 'uncategorized', amountCents: 100 }).catId).toBe('savingWithdraw');
      expect(applyTypeChange({ ...bare, nextType: 'debtPayment', currentCatId: undefined, amountCents: -100 }).catId).toBe('loanRepayment');
    });

    it('a deliberate compatible category survives; standard types never file', () => {
      const kept = applyTypeChange({
        nextType: 'saving',
        linkedAccountId: 'acc-2',
        currentCatId: 'savingWithdraw',
        catTxTypes: ['saving'],
        amountCents: -100,
      });
      expect(kept.catId).toBeUndefined();
      const standard = applyTypeChange({
        nextType: 'expense',
        linkedAccountId: null,
        currentCatId: undefined,
        catTxTypes: [],
        amountCents: -100,
      });
      expect(standard.catId).toBeUndefined();
    });

    it('without the sign the old review fallback stands', () => {
      const fields = applyTypeChange({
        nextType: 'transfer',
        linkedAccountId: 'acc-2',
        currentCatId: 'groceries',
        catTxTypes: ['expense'],
      });
      expect(fields.catId).toBe('uncategorized');
      expect(fields.needsReview).toBe(1);
    });
  });
});
