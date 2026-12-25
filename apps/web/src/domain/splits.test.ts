import { describe, expect, it } from 'vitest';
import { balanceOpenRow, balanceTargetIndex, pctLeft, pctRemainder, primaryCatId, resolveSplitsFor, splitRemainderCents, splitsArePct, splitsTotalCents, validatePctSplits, validateSplits } from './splits';

const split = (catId: string, amountCents: number) => ({ catId, amountCents });
const pct = (catId: string, value: number) => ({ catId, amountCents: 0, pct: value });

describe('split math', () => {
  it('totals and remainder (works for negative expense amounts)', () => {
    expect(splitsTotalCents([])).toBe(0);
    expect(splitsTotalCents([split('a', 300), split('b', 700)])).toBe(1000);
    expect(splitRemainderCents(-1000, [split('a', 300)])).toBe(700);
    expect(splitRemainderCents(-1000, [split('a', 300), split('b', 900)])).toBe(-200);
    expect(splitRemainderCents(1000, [split('a', 1000)])).toBe(0);
  });

  it('validates: needs 2+, positive, unique categories, exact balance', () => {
    expect(validateSplits(-1000, [split('a', 1000)])).toBe('tooFew');
    expect(validateSplits(-1000, [split('a', 1000), split('b', 0)])).toBe('emptyAmount');
    expect(validateSplits(-1000, [split('a', 500), split('a', 500)])).toBe('duplicateCategory');
    expect(validateSplits(-1000, [split('a', 500), split('b', 400)])).toBe('notBalanced');
    expect(validateSplits(-1000, [split('a', 500), split('b', 501)])).toBe('notBalanced');
    expect(validateSplits(-1000, [split('a', 500), split('b', 500)])).toBeNull();
    expect(validateSplits(-1000, [split('a', 1), split('b', 1), split('c', 998)])).toBeNull();
  });

  it('primary category is the largest slice', () => {
    expect(primaryCatId([])).toBeUndefined();
    expect(primaryCatId([split('small', 100), split('big', 900)])).toBe('big');
  });

  it('balanceOpenRow fills exactly the open remainder, floored at zero', () => {
    expect(balanceOpenRow(-1000, [split('a', 300), split('b', 0)])).toEqual([split('a', 300), split('b', 700)]);
    expect(balanceOpenRow(-1000, [split('a', 1200), split('b', 500)])).toEqual([split('a', 1200), split('b', 0)]);
    expect(balanceOpenRow(-1000, [])).toEqual([]);
    const balanced = balanceOpenRow(-1000, [split('a', 250), split('b', 1)]);
    expect(validateSplits(-1000, balanced)).toBeNull();
  });

  it('balanceOpenRow targets the row being worked on: the FIRST empty one (#130)', () => {
    expect(balanceOpenRow(-1000, [split('a', 0), split('b', 500)])).toEqual([split('a', 500), split('b', 500)]);
    expect(balanceTargetIndex([0, 500])).toBe(0);
    expect(balanceTargetIndex([300, 700])).toBe(1);
  });
});

describe('percentage splits', () => {
  it('detects pct mode only when every slice carries one', () => {
    expect(splitsArePct([pct('a', 60), pct('b', 40)])).toBe(true);
    expect(splitsArePct([pct('a', 60), split('b', 400)])).toBe(false);
    expect(splitsArePct([])).toBe(false);
    expect(splitsArePct(undefined)).toBe(false);
  });

  it('materializes exactly against any amount, remainder to the big slices', () => {
    const resolved = resolveSplitsFor(-1001, [pct('a', 50), pct('b', 50)]);
    expect(resolved.reduce((sum, s) => sum + s.amountCents, 0)).toBe(1001);
    expect(Math.max(...resolved.map((s) => s.amountCents))).toBe(501);
    const thirds = resolveSplitsFor(-1000, [pct('a', 34), pct('b', 33), pct('c', 33)]);
    expect(thirds.reduce((sum, s) => sum + s.amountCents, 0)).toBe(1000);
    expect(resolveSplitsFor(-1000, [split('a', 400), split('b', 600)])).toEqual([split('a', 400), split('b', 600)]);
  });

  it('a percent with decimals lands on its own cent, and whole percents come out as they always did', () => {
    // 1.13 % of 100.00 is 1.13: counted as a fraction it came to 1.12 and the cent went to the other part
    expect(resolveSplitsFor(-10_000, [pct('a', 1.13), pct('b', 98.87)]).map((s) => s.amountCents)).toEqual([113, 9887]);
    expect(resolveSplitsFor(-10_000, [pct('a', 0.57), pct('b', 99.43)]).map((s) => s.amountCents)).toEqual([57, 9943]);
    expect(resolveSplitsFor(-10_000, [pct('a', 33.33), pct('b', 33.33), pct('c', 33.34)]).map((s) => s.amountCents)).toEqual([3333, 3333, 3334]);
    // pinned: zero, one cent, an odd amount, a very large one, money in and money out alike
    expect(resolveSplitsFor(0, [pct('a', 50), pct('b', 50)]).map((s) => s.amountCents)).toEqual([0, 0]);
    expect(resolveSplitsFor(-1, [pct('a', 50), pct('b', 50)]).map((s) => s.amountCents)).toEqual([1, 0]);
    expect(resolveSplitsFor(-1001, [pct('a', 50), pct('b', 50)]).map((s) => s.amountCents)).toEqual([501, 500]);
    expect(resolveSplitsFor(1001, [pct('a', 50), pct('b', 50)]).map((s) => s.amountCents)).toEqual([501, 500]);
    expect(resolveSplitsFor(-1000, [pct('a', 34), pct('b', 33), pct('c', 33)]).map((s) => s.amountCents)).toEqual([340, 330, 330]);
    expect(resolveSplitsFor(-99_999_999_999, [pct('a', 34), pct('b', 33), pct('c', 33)]).map((s) => s.amountCents)).toEqual([33_999_999_999, 33_000_000_000, 33_000_000_000]);
  });

  it('a left-over cent goes to the part with the largest remainder, a tie to the earlier part', () => {
    expect(resolveSplitsFor(-10, [pct('a', 50), pct('b', 25), pct('c', 25)]).map((s) => s.amountCents)).toEqual([5, 3, 2]);
    expect(resolveSplitsFor(-10, [pct('a', 25), pct('b', 50), pct('c', 25)]).map((s) => s.amountCents)).toEqual([3, 5, 2]);
    expect(resolveSplitsFor(-100, [pct('a', 60.5), pct('b', 39.5)]).map((s) => s.amountCents)).toEqual([61, 39]);
    expect(resolveSplitsFor(-7, [pct('a', 70), pct('b', 20), pct('c', 10)]).map((s) => s.amountCents)).toEqual([5, 1, 1]);
  });

  it('validates pct: 2+, positive, unique, exactly 100', () => {
    expect(validatePctSplits([pct('a', 100)])).toBe('tooFew');
    expect(validatePctSplits([pct('a', 100), pct('b', 0)])).toBe('emptyAmount');
    expect(validatePctSplits([pct('a', 50), pct('a', 50)])).toBe('duplicateCategory');
    expect(validatePctSplits([pct('a', 50), pct('b', 40)])).toBe('notBalanced');
    expect(validatePctSplits([pct('a', 60), pct('b', 40)])).toBeNull();
    // as floats 5.1 + 64.1 + 30.8 is 99.99999999999999 and 0.01 + 65.4 + 34.59 a hair over 100
    expect(validatePctSplits([pct('a', 5.1), pct('b', 64.1), pct('c', 30.8)])).toBeNull();
    expect(validatePctSplits([pct('a', 0.01), pct('b', 65.4), pct('c', 34.59)])).toBeNull();
    expect(pctRemainder([pct('a', 5.1), pct('b', 64.1), pct('c', 30.8)])).toBe(0);
    expect(pctRemainder([pct('a', 33.33), pct('b', 33.33)])).toBe(33.34);
    expect(pctRemainder([pct('a', 70.5), pct('b', 30)])).toBe(-0.5);
    expect(pctLeft([])).toBe(100);
    expect(pctRemainder([pct('a', 60), pct('b', 15)])).toBe(25);
  });
});
