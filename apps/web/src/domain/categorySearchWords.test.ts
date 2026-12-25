import { describe, expect, it } from 'vitest';
import { searchWordHit } from './categorySearchWords';

describe('searchWordHit', () => {
  it('finds the loan family by the words people use for it, in each language', () => {
    expect(searchWordHit('debt', 'en', 'loan')).toBe(true);
    expect(searchWordHit('loanRepayment', 'en', 'repay')).toBe(true);
    expect(searchWordHit('debt', 'nl', 'lening')).toBe(true);
    expect(searchWordHit('debt', 'tr', 'kredi')).toBe(true);
  });

  it('finds cash, transfers, savings, investments and paybacks by their other words', () => {
    expect(searchWordHit('cashWithdraw', 'en', 'atm')).toBe(true);
    expect(searchWordHit('cashWithdraw', 'nl', 'contant')).toBe(true);
    expect(searchWordHit('transfer', 'en', 'move')).toBe(true);
    expect(searchWordHit('saving', 'en', 'aside')).toBe(true);
    expect(searchWordHit('investment', 'tr', 'hisse')).toBe(true);
    expect(searchWordHit('reimbursement', 'en', 'refund')).toBe(true);
    expect(searchWordHit('reimbursement', 'en', 'pay back')).toBe(true);
    expect(searchWordHit('reimbursement', 'nl', 'tikkie')).toBe(true);
    expect(searchWordHit('reimbursement', 'nl', 'terugbetalen')).toBe(true);
    expect(searchWordHit('transfer', 'tr', 'eft')).toBe(true);
  });

  it('matches the start of a word, not any letters inside it', () => {
    expect(searchWordHit('debt', 'en', 'lo')).toBe(true);
    expect(searchWordHit('debt', 'en', 'oan')).toBe(false);
  });

  it('keeps each language to its own words and knows nothing of other categories', () => {
    expect(searchWordHit('debt', 'nl', 'loan')).toBe(false);
    expect(searchWordHit('groceries', 'en', 'loan')).toBe(false);
    expect(searchWordHit('debt', 'en', '')).toBe(false);
  });
});
