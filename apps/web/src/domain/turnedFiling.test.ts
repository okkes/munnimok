import { describe, expect, it } from 'vitest';
import type { AccountType, CatDirection } from '@/db/types';
import { CATEGORY_BY_ID } from './categories';
import { turnedCategory, turnedFiling, turnedParts } from './turnedFiling';

const OWN: Record<string, { parentId?: string; direction?: CatDirection }> = { 'my-bonus': { parentId: 'income', direction: 'both' }, 'my-hobby': { parentId: 'hobby', direction: 'both' } };
const at = (direction: 'debit' | 'credit', ledger: AccountType = 'checking') => ({
  ledger,
  direction,
  typeOf: (id: string) => id as AccountType,
  catOf: (id: string) => CATEGORY_BY_ID.get(id) ?? OWN[id],
});

describe('what a payment is filed as once its money runs the other way', () => {
  it.each<[string, AccountType, string | undefined, string, string]>([
    ['Set aside', 'checking', 'savings', 'savingDeposit', 'savingWithdraw'],
    ['a loan paid', 'checking', 'loan', 'loanRepayment', 'debtBorrowed'],
    ['a transfer', 'checking', 'checking', 'transferOut', 'transferIn'],
    ['cash taken out', 'checking', 'cash', 'cashWithdraw', 'cashDeposit'],
    ['money to a funding pot', 'checking', 'funding', 'fundingOut', 'fundingIn'],
    ['money invested', 'checking', undefined, 'investContribution', 'investWithdraw'],
    ['a loan paid from a credit card', 'credit', 'loan', 'loanRepayment', 'debtBorrowed'],
    ['shares bought', 'brokerage', undefined, 'investBuy', 'investSell'],
    ['money taken out of a savings account', 'savings', undefined, 'savingWithdraw', 'savingDeposit'],
    ['money taken out of a savings account to another', 'savings', 'savings', 'savingWithdraw', 'savingDeposit'],
    ['money borrowed, on the loan', 'loan', 'checking', 'debtBorrowed', 'loanRepayment'],
    ['an expected reimbursement', 'checking', undefined, 'expenseReimburse', 'reimburse'],
  ])('%s becomes its other half, and back', (_name, ledger, counterId, out, back) => {
    expect(turnedCategory(out, counterId, at('credit', ledger))).toBe(back);
    expect(turnedCategory(back, counterId, at('debit', ledger))).toBe(out);
    expect(turnedCategory(out, counterId, at('debit', ledger))).toBe(out);
  });

  it('an expense category stays on money in: it is a refund', () => {
    for (const catId of ['groceries', 'my-hobby', 'uncategorized']) expect(turnedCategory(catId, undefined, at('credit'))).toBe(catId);
  });

  it('a category with no other half on that side is the person’s to replace', () => {
    for (const catId of ['salary', 'my-bonus']) expect(turnedCategory(catId, undefined, at('debit'))).toBeNull();
    expect(turnedCategory('savingInterest', undefined, at('debit', 'savings'))).toBeNull();
    expect(turnedCategory('investDividend', undefined, at('debit', 'brokerage'))).toBeNull();
    expect(turnedCategory('debtInterest', undefined, at('credit', 'loan'))).toBeNull();
    expect(turnedCategory('transferOut', undefined, at('debit', 'savings'))).toBeNull();
  });

  it.each<[string, AccountType, 'debit' | 'credit', string]>([
    ['interest a savings account paid', 'savings', 'credit', 'savingInterest'],
    ['fees of a savings account', 'savings', 'debit', 'savingFees'],
    ['interest of a loan', 'loan', 'debit', 'debtInterest'],
    ['fees of a loan', 'loan', 'debit', 'debtFees'],
    ['interest of a credit card', 'credit', 'debit', 'debtInterest'],
    ['fees of a credit card', 'credit', 'debit', 'debtFees'],
    ['a dividend', 'brokerage', 'credit', 'investDividend'],
    ['fees of a brokerage account', 'brokerage', 'debit', 'investFees'],
  ])('%s: stays on its own side; turned round it is no fee, no interest and no movement, also beside a named account', (_name, ledger, side, catId) => {
    const other = side === 'debit' ? 'credit' : 'debit';
    for (const counterId of [undefined, 'checking']) {
      expect(turnedCategory(catId, counterId, at(side, ledger))).toBe(catId);
      expect(turnedFiling({ catId, cats: undefined, counterId }, at(other, ledger))).toEqual({ catId: 'uncategorized', cats: undefined, lost: catId });
    }
  });

  it('a spread that still fits is the same one; an entry nothing fits for is left open and named', () => {
    const cats = [{ catId: 'groceries', amountCents: 60 }, { catId: 'my-hobby', amountCents: 40 }];
    expect(turnedFiling({ catId: 'groceries', cats, counterId: null }, at('credit')).cats).toBe(cats);
    const paid = [{ catId: 'reimburse', amountCents: 60 }, { catId: 'salary', amountCents: 40 }];
    expect(turnedFiling({ catId: 'reimburse', cats: paid, counterId: null }, at('debit'))).toEqual({
      catId: 'expenseReimburse', lost: 'salary', cats: [{ catId: 'expenseReimburse', amountCents: 60 }, { catId: 'uncategorized', amountCents: 40 }],
    });
  });

  it('each part of a split turns by its own counterparty', () => {
    const parts = [
      { id: 'a', catId: 'savingDeposit', amountCents: 60, linkedAccountId: 'savings', txType: 'saving' as const },
      { id: 'b', catId: 'groceries', amountCents: 40 },
    ];
    expect(turnedParts(parts, at('credit'))).toEqual({ lost: false, parts: [{ ...parts[0], catId: 'savingWithdraw' }, parts[1]] });
    expect(turnedParts([{ id: 'c', catId: 'salary', amountCents: 40 }], at('debit'))).toEqual({ lost: true, parts: [{ id: 'c', catId: 'uncategorized', amountCents: 40 }] });
  });
});
