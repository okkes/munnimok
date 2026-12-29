import { describe, expect, it } from 'vitest';
import {
  COUNTERABLE_ACCOUNT_TYPES,
  accountStamp,
  allowedSpecialCats,
  applyTypeChange,
  categoryConflictsWithType,
  counterTypesFor,
  counterTypesForFamily,
  familyForCounter,
  fitToMatrix,
  movementCatFor,
  movementCatOn,
  movementCatsForCounter,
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

  describe('counterTypesFor — which accounts an ask may list', () => {
    it('Set aside points only at savings accounts', () => {
      expect(counterTypesFor('savingDeposit', 'checking')).toEqual(['savings']);
      expect(counterTypesFor('savingWithdraw', 'checking')).toEqual(['savings']);
    });
    it('the debt movements point at loan-backing accounts — credit cards included (#218)', () => {
      expect(counterTypesFor('loanRepayment', 'checking')).toEqual(['loan', 'mortgage', 'credit']);
    });
    it('#218: a credit counter can mean TWO things — transfer or debt payment', () => {
      expect([...movementCatsForCounter('credit', 'debit', 'checking')].sort()).toEqual(['loanRepayment', 'transferOut']);
      expect([...movementCatsForCounter('credit', 'credit', 'checking')].sort()).toEqual(['debtBorrowed', 'transferIn']);
      expect([...movementCatsForCounter('savings', 'debit', 'checking')]).toEqual(['savingDeposit']);
      // #574: a cash counter means the ATM pair alone — never "Transfer out" beside it
      expect([...movementCatsForCounter('cash', 'debit', 'checking')]).toEqual(['cashWithdraw']);
      expect([...movementCatsForCounter('cash', 'credit', 'checking')]).toEqual(['cashDeposit']);
    });
    it('plain Transfer lists REGULAR accounts only — the special kinds ARE the family categories (user rule)', () => {
      expect(counterTypesFor('transferOut', 'checking')).toEqual(['checking', 'credit']);
      expect(counterTypesFor('transferIn', 'checking')).toEqual(['checking', 'credit']);
    });
    it('the ATM pair points at cash wallets; funding at funding attachments', () => {
      expect(counterTypesFor('cashWithdraw', 'checking')).toEqual(['cash']);
      expect(counterTypesFor('fundingOut', 'checking')).toEqual(['funding']);
    });
    it('a plain category asks nothing', () => {
      expect(counterTypesFor('groceries', 'checking')).toBeUndefined();
    });
    it('the family read agrees with the per-category read', () => {
      expect(counterTypesForFamily('saving')).toEqual(counterTypesFor('savingDeposit', 'checking'));
      expect(counterTypesForFamily('investment')).toEqual(counterTypesFor('investBuy', 'checking'));
    });
  });

  describe('#857: on a pot’s or a loan’s own ledger the counterparty is where the money came from or went to', () => {
    const POT: AccountType[] = ['brokerage', 'cash', 'checking', 'credit', 'savings'];
    const sorted = (types: readonly AccountType[] | undefined) => [...(types ?? [])].sort((a, b) => a.localeCompare(b));
    it.each<[AccountType, string[], AccountType[]]>([
      ['savings', ['savingDeposit', 'savingWithdraw', 'savingInterest', 'savingFees', 'uncategorized'], POT],
      ['brokerage', ['investContribution', 'investWithdraw', 'investBuy', 'investSell', 'investDividend'], POT],
      ['loan', ['loanRepayment', 'debtBorrowed', 'debtInterest'], sorted([...POT, 'loan', 'mortgage'])],
      ['mortgage', ['loanRepayment', 'debtBorrowed', 'debtInterest'], sorted([...POT, 'loan', 'mortgage'])],
    ])('%s: the same list whatever the row is filed as', (ledger, catIds, types) => {
      for (const catId of catIds) expect(sorted(counterTypesFor(catId, ledger))).toEqual(types);
      expect(sorted(counterTypesFor(undefined, ledger))).toEqual(types);
    });
    it.each<AccountType>(['checking', 'cash', 'credit'])('%s: the category still names the kind', (ledger) => {
      expect(counterTypesFor('savingDeposit', ledger)).toEqual(['savings']);
      expect(counterTypesFor('uncategorized', ledger)).toBeUndefined();
    });
    it.each<[AccountType, string, string]>([
      ['savings', 'savingDeposit', 'savingWithdraw'],
      ['brokerage', 'investContribution', 'investWithdraw'],
      ['loan', 'loanRepayment', 'debtBorrowed'],
      ['mortgage', 'loanRepayment', 'debtBorrowed'],
    ])('%s: any standing counterparty means the ledger’s own movement, and a pick files it', (ledger, moneyIn, moneyOut) => {
      for (const counter of COUNTERABLE_ACCOUNT_TYPES) {
        expect([...movementCatsForCounter(counter, 'credit', ledger)]).toEqual([moneyIn]);
        expect([...movementCatsForCounter(counter, 'debit', ledger)]).toEqual([moneyOut]);
        expect(movementCatOn(ledger, counter, 1200)).toBe(moneyIn);
        expect(movementCatOn(ledger, counter, -1200)).toBe(moneyOut);
      }
    });
    it('on a regular account the pick files what the counter’s kind means', () => {
      for (const counter of COUNTERABLE_ACCOUNT_TYPES) expect(movementCatOn('checking', counter, -1200)).toBe(movementCatFor(counter, -1200));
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
