import { describe, expect, it } from 'vitest';
import type { TxReimbursement } from '@/db/types';
import {
  carriedLinks,
  catsAroundSettled,
  clampLinkSides,
  confirmedLink,
  creditPartGivenCents,
  currencyIndex,
  creditRemainingCents,
  givenByCredit,
  givenCents,
  hasUnsettledReimbursement,
  largestOpenPartId,
  linkCreditCents,
  linkExpenseCents,
  linksToConfirm,
  mergedLink,
  netAmountCents,
  netCreditCents,
  netCentsOf,
  openCentsOf,
  partNetCents,
  reimbCentsByPart,
  reimbSettleFields,
  reimbursedCentsOf,
  sameLinkKey,
  remainingCents,
  rowNetCents,
  settleContainerParts,
  settledCats,
  totalReimbursedCents,
  withLink,
} from './reimbursement';

const expense = (amountCents: number, reimbursements?: { txId: string; amountCents: number }[]) => ({
  amountCents,
  reimbursements,
});

describe('#197: credit-part links', () => {
  it('withLink keys on (txId, partId, creditPartId) and stores the credit part', () => {
    const links = withLink(undefined, { txId: 'c1', amountCents: 1000, creditPartId: 'cp1' });
    expect(links).toEqual([{ txId: 'c1', amountCents: 1000, creditPartId: 'cp1' }]);
    const both = withLink(links, { txId: 'c1', amountCents: 500, creditPartId: 'cp2' });
    expect(both).toHaveLength(2);
    expect(withLink(both, { txId: 'c1', amountCents: 700, creditPartId: 'cp1' }).find((l) => l.creditPartId === 'cp1')?.amountCents).toBe(700);
  });

  it('creditPartGivenCents counts only the links naming the part; whole-credit math is unchanged', () => {
    const txs = [
      { reimbursements: [{ txId: 'c1', amountCents: 1000, creditPartId: 'cp1' }] },
      { reimbursements: [{ txId: 'c1', amountCents: 400 }] },
      { reimbursements: [{ txId: 'c2', amountCents: 900, creditPartId: 'cp1' }] },
    ];
    expect(creditPartGivenCents(txs, 'c1', 'cp1')).toBe(1000);
    expect(givenCents(txs, 'c1')).toBe(1400);
  });
});

describe('reimbursement math', () => {
  it('sums totals; empty and missing are zero', () => {
    expect(totalReimbursedCents(expense(-1000))).toBe(0);
    expect(totalReimbursedCents(expense(-1000, []))).toBe(0);
    expect(totalReimbursedCents(expense(-1000, [{ txId: 'a', amountCents: 300 }, { txId: 'b', amountCents: 200 }]))).toBe(500);
  });

  it('net amount moves toward zero, never past it', () => {
    expect(netAmountCents(expense(-1000))).toBe(-1000);
    expect(netAmountCents(expense(-1000, [{ txId: 'a', amountCents: 400 }]))).toBe(-600);
    expect(netAmountCents(expense(-1000, [{ txId: 'a', amountCents: 1000 }]))).toBe(0);
    expect(netAmountCents(expense(-1000, [{ txId: 'a', amountCents: 1500 }]))).toBe(0);
  });

  it('net amount of income/credit rows is untouched', () => {
    expect(netAmountCents(expense(2200))).toBe(2200);
  });

  it('the credit side derives what it gave and what it is still worth', () => {
    const all = [
      expense(-1000, [{ txId: 'credit-1', amountCents: 400 }]),
      expense(-500, [{ txId: 'credit-1', amountCents: 500 }, { txId: 'other', amountCents: 100 }]),
      expense(2200),
    ];
    expect(givenCents(all, 'credit-1')).toBe(900);
    expect(givenCents(all, 'unknown')).toBe(0);
    expect(netCreditCents(expense(1010), 900)).toBe(110);
    expect(netCreditCents(expense(900), 900)).toBe(0);
    expect(netCreditCents(expense(900), 1200)).toBe(0);
    expect(netCreditCents(expense(-500), 0)).toBe(-500);
    expect(creditRemainingCents(expense(1010), 900)).toBe(110);
  });

  it('a row\'s net reads its own side: an expense by its links, a credit by what it gave', () => {
    expect(rowNetCents(expense(-5000, [{ txId: 'a', amountCents: 2000 }]), 9999)).toBe(-3000);
    expect(rowNetCents(expense(2000), 2000)).toBe(0);
    expect(rowNetCents(expense(2000), 500)).toBe(1500);
    expect(rowNetCents(expense(0), 0)).toBe(0);
  });

  it('remaining shrinks with links and never goes negative', () => {
    expect(remainingCents(expense(-1000))).toBe(1000);
    expect(remainingCents(expense(-1000, [{ txId: 'a', amountCents: 999 }]))).toBe(1);
    expect(remainingCents(expense(-1000, [{ txId: 'a', amountCents: 1500 }]))).toBe(0);
    expect(remainingCents(expense(500))).toBe(0);
  });

  it('in one currency a link is held to the smallest of request, what the expense has open and what the credit can give', () => {
    const same = (requested: number, open: number, giveable: number) =>
      clampLinkSides({ expenseCents: requested, creditCents: requested }, { expenseCents: open, creditCents: giveable }, true);
    expect(same(999, 1000, 400)).toEqual({ expenseCents: 400, creditCents: 400 });
    expect(same(999, 300, 400)).toEqual({ expenseCents: 300, creditCents: 300 });
    expect(same(250, 1000, 400)).toEqual({ expenseCents: 250, creditCents: 250 });
    expect(same(400, 100, 400)).toEqual({ expenseCents: 100, creditCents: 100 });
  });

  it('refuses impossible links', () => {
    const none = { expenseCents: 0, creditCents: 0 };
    expect(clampLinkSides({ expenseCents: 400, creditCents: 400 }, { expenseCents: 1000, creditCents: -50 }, true)).toEqual(none);
    expect(clampLinkSides({ expenseCents: 0, creditCents: 0 }, { expenseCents: 1000, creditCents: 400 }, true)).toEqual(none);
    expect(clampLinkSides({ expenseCents: 100, creditCents: 100 }, { expenseCents: 0, creditCents: 400 }, true)).toEqual(none);
    expect(clampLinkSides({ expenseCents: 100, creditCents: 0 }, { expenseCents: 500, creditCents: 400 }, false)).toEqual(none);
  });

  it('withLink adds, replaces, and removes', () => {
    const one = withLink(undefined, { txId: 'a', amountCents: 300 });
    expect(one).toEqual([{ txId: 'a', amountCents: 300 }]);
    const replaced = withLink(one, { txId: 'a', amountCents: 200 });
    expect(replaced).toEqual([{ txId: 'a', amountCents: 200 }]);
    const two = withLink(replaced, { txId: 'b', amountCents: 100 });
    expect(two).toHaveLength(2);
    expect(withLink(two, { txId: 'a', amountCents: 0 })).toEqual([{ txId: 'b', amountCents: 100 }]);
  });
});

describe('settledCats (redesign: gross slices + explicit reimbursed)', () => {
  const names: Record<string, string> = { food: 'Food', coffee: 'Coffee', sweets: 'Sweets', eatingOut: 'Eating out', fun: 'Fun', incomeOther: 'Other income', reimburse: 'Received reimbursement', expenseReimburse: 'Expected reimbursement', reimbursed: 'Reimbursed', uncategorized: 'Uncategorized' };
  const nameOf = (id: string) => names[id] ?? id;
  const by = (out: { catId: string; amountCents: number }[]) =>
    Object.fromEntries(out.map((s) => [s.catId, s.amountCents]));

  it('use case 1: plain expense + uncategorized credit, full link', () => {
    const x = settledCats({ amountCents: -10_000, catId: 'food', cats: undefined }, 5_000, nameOf);
    expect(by(x)).toEqual({ food: 5_000, reimbursed: 5_000 });
    const y = settledCats({ amountCents: 5_000, catId: 'uncategorized', cats: undefined }, 5_000, nameOf);
    expect(by(y)).toEqual({ reimbursed: 5_000 });
  });

  it('use case 2: expected + received sides settle into reimbursed', () => {
    const x = settledCats(
      { amountCents: -10_000, catId: 'food', cats: [{ catId: 'food', amountCents: 5_000 }, { catId: 'expenseReimburse', amountCents: 5_000 }] },
      6_000,
      nameOf,
    );
    expect(by(x)).toEqual({ food: 4_000, reimbursed: 6_000 });
    const y = settledCats({ amountCents: 6_000, catId: 'reimburse', cats: undefined }, 6_000, nameOf);
    expect(by(y)).toEqual({ reimbursed: 6_000 });
  });

  it('use case 3: partial settlement leaves the expectation open', () => {
    const x = settledCats({ amountCents: -10_000, catId: 'expenseReimburse', cats: undefined }, 5_000, nameOf);
    expect(by(x)).toEqual({ expenseReimburse: 5_000, reimbursed: 5_000 });
    const y = settledCats({ amountCents: 8_000, catId: 'incomeOther', cats: undefined }, 5_000, nameOf);
    expect(by(y)).toEqual({ incomeOther: 3_000, reimbursed: 5_000 });
  });

  it('use case 4: deduction order expected → uncategorized → largest', () => {
    const x = settledCats(
      {
        amountCents: -10_000,
        catId: 'coffee',
        cats: [
          { catId: 'coffee', amountCents: 3_000 },
          { catId: 'sweets', amountCents: 1_500 },
          { catId: 'uncategorized', amountCents: 500 },
          { catId: 'expenseReimburse', amountCents: 5_000 },
        ],
      },
      5_100,
      nameOf,
    );
    expect(by(x)).toEqual({ coffee: 3_000, sweets: 1_500, uncategorized: 400, reimbursed: 5_100 });
  });

  it('largest-first with alphabetical tie-break', () => {
    const out = settledCats(
      { amountCents: -6_000, catId: 'fun', cats: [{ catId: 'fun', amountCents: 3_000 }, { catId: 'eatingOut', amountCents: 3_000 }] },
      4_000,
      nameOf,
    );
    expect(by(out)).toEqual({ fun: 2_000, reimbursed: 4_000 });
  });

  it('a removed settlement frees value onto uncategorized, never the original category', () => {
    const out = settledCats(
      { amountCents: -10_000, catId: 'food', cats: [{ catId: 'food', amountCents: 5_000 }, { catId: 'reimbursed', amountCents: 5_000 }] },
      0,
      nameOf,
    );
    expect(by(out)).toEqual({ food: 5_000, uncategorized: 5_000 });
  });

  it('#228: a SPECIAL category claims the whole — settle is canonical and unlink returns to IT, never uncategorized', () => {
    const settled = settledCats({ amountCents: -10_000, catId: 'savingDeposit', cats: undefined }, 4_000, nameOf);
    expect(by(settled)).toEqual({ savingDeposit: 6_000, reimbursed: 4_000 });
    const freed = settledCats(
      { amountCents: -10_000, catId: 'savingDeposit', cats: [{ catId: 'savingDeposit', amountCents: 6_000 }, { catId: 'reimbursed', amountCents: 4_000 }] },
      0,
      nameOf,
    );
    expect(by(freed)).toEqual({ savingDeposit: 10_000 });
  });

  it('#211 settledCats: a WHOLE row settles inside its own category partition, same rules', () => {
    const plain = settledCats({ amountCents: -10_000, catId: 'food', cats: undefined }, 3_000, nameOf);
    expect(by(plain)).toEqual({ food: 7_000, reimbursed: 3_000 });
    const spread = settledCats(
      {
        amountCents: -10_000,
        catId: 'food',
        cats: [
          { catId: 'food', amountCents: 6_000, pct: 60 },
          { catId: 'fun', amountCents: 4_000, pct: 40 },
        ],
      },
      2_000,
      nameOf,
    );
    expect(by(spread)).toEqual({ food: 4_000, fun: 4_000, reimbursed: 2_000 });
    expect(spread.every((c) => c.pct === undefined)).toBe(true);
    const freed = settledCats(
      { amountCents: -10_000, catId: 'food', cats: [{ catId: 'food', amountCents: 7_000 }, { catId: 'reimbursed', amountCents: 3_000 }] },
      0,
      nameOf,
    );
    expect(by(freed)).toEqual({ food: 7_000, uncategorized: 3_000 });
  });

  it('#211 hasUnsettledReimbursement reads the partition wherever it lives', () => {
    expect(hasUnsettledReimbursement({ amountCents: -100, catId: 'expenseReimburse', cats: undefined, splits: undefined })).toBe(true);
    expect(
      hasUnsettledReimbursement({
        amountCents: -100,
        catId: 'food',
        cats: [{ catId: 'expenseReimburse', amountCents: 40 }, { catId: 'food', amountCents: 60 }],
        splits: undefined,
      }),
    ).toBe(true);
    expect(
      hasUnsettledReimbursement({
        amountCents: -100,
        catId: 'food',
        cats: [{ catId: 'food', amountCents: 60 }, { catId: 'reimbursed', amountCents: 40 }],
        splits: undefined,
      }),
    ).toBe(false);
    expect(
      hasUnsettledReimbursement({
        amountCents: -100,
        catId: 'food',
        cats: undefined,
        splits: [
          { id: 'p1', catId: 'food', amountCents: 60 },
          { id: 'p2', catId: 'food', amountCents: 40, cats: [{ catId: 'expenseReimburse', amountCents: 40 }] },
        ],
      }),
    ).toBe(true);
    expect(
      hasUnsettledReimbursement({
        amountCents: -100,
        catId: 'food',
        cats: undefined,
        splits: [{ id: 'p1', catId: 'food', amountCents: 60 }, { id: 'p2', catId: 'fun', amountCents: 40 }],
      }),
    ).toBe(false);
  });
});

describe('catsAroundSettled', () => {
  it('gives the pick what was not paid back and keeps the paid-back slice', () => {
    expect(catsAroundSettled(-10_000, 4_000, 'food')).toEqual([
      { catId: 'food', amountCents: 6_000 },
      { catId: 'reimbursed', amountCents: 4_000 },
    ]);
  });

  it('leaves no empty entry for the pick when everything was paid back', () => {
    expect(catsAroundSettled(-4_000, 4_000, 'food')).toEqual([{ catId: 'reimbursed', amountCents: 4_000 }]);
  });
});

describe('#228: reimbursement stays ON the split (user ss)', () => {
  const nameOf = (id: string) => id;
  const by = (out: { catId: string; amountCents: number }[]) =>
    Object.fromEntries(out.map((s) => [s.catId, s.amountCents]));

  it('settleContainerParts: the named part settles inside its OWN cats; siblings untouched', () => {
    const out = settleContainerParts(
      {
        amountCents: 240_000,
        splits: [
          { id: 'p1', catId: 'salary', amountCents: 120_000 },
          { id: 'p2', catId: 'other', amountCents: 120_000 },
        ],
      },
      new Map([['p1', 420]]),
      nameOf,
    );
    expect(out).toHaveLength(2);
    expect(out[0].amountCents).toBe(120_000);
    expect(by(out[0].cats!)).toEqual({ salary: 119_580, reimbursed: 420 });
    expect(out[1].amountCents).toBe(120_000);
    expect(out[1].cats).toBeUndefined();
  });

  it('a fully reimbursed part STAYS a part (user rule: we keep it splitted)', () => {
    const out = settleContainerParts(
      {
        amountCents: -10_000,
        splits: [
          { id: 'p1', catId: 'food', amountCents: 6_000 },
          { id: 'p2', catId: 'fun', amountCents: 4_000 },
        ],
      },
      new Map([['p2', 4_000]]),
      nameOf,
    );
    expect(out).toHaveLength(2);
    expect(by(out[1].cats!)).toEqual({ reimbursed: 4_000 });
    expect(partNetCents(out[1])).toBe(0);
    expect(partNetCents(out[0])).toBe(6_000);
  });

  it('unlinking frees the part\'s settled value onto uncategorized (the whole-row rule)', () => {
    const settledPartShape = {
      id: 'p1',
      catId: 'food',
      amountCents: 6_000,
      cats: [{ catId: 'food', amountCents: 5_000 }, { catId: 'reimbursed', amountCents: 1_000 }],
    };
    const out = settleContainerParts(
      { amountCents: -10_000, splits: [settledPartShape, { id: 'p2', catId: 'fun', amountCents: 4_000 }] },
      new Map(),
      nameOf,
    );
    expect(by(out[0].cats!)).toEqual({ food: 5_000, uncategorized: 1_000 });
  });

  it('reimbCentsByPart groups by name and lands container-level cents (a link older than the split) on the largest open part', () => {
    const splits = [
      { id: 'p1', catId: 'food', amountCents: 3_000 },
      { id: 'p2', catId: 'fun', amountCents: 7_000 },
    ];
    const map = reimbCentsByPart(
      [
        { txId: 'c1', amountCents: 500, partId: 'p1' },
        { txId: 'c2', amountCents: 800 },
      ],
      'partId',
      splits,
      (link) => link.amountCents,
    );
    expect(map.get('p1')).toBe(500);
    expect(map.get('p2')).toBe(800);
    expect(largestOpenPartId(splits, new Map([['p2', 7_000]]))).toBe('p1');
  });

  it('#235 (user order): loose cents land on the expecting part first, then uncategorized, then size', () => {
    const splits = [
      { id: 'p1', catId: 'fun', amountCents: 7_000 },
      { id: 'p2', catId: 'expenseReimburse', amountCents: 1_500 },
      { id: 'p3', catId: 'uncategorized', amountCents: 1_500 },
    ];
    expect(largestOpenPartId(splits, new Map())).toBe('p2');
    expect(largestOpenPartId(splits, new Map([['p2', 1_500]]))).toBe('p3');
    expect(largestOpenPartId(splits, new Map([['p2', 1_500], ['p3', 1_500]]))).toBe('p1');
    const spread = [
      { id: 'q1', catId: 'fun', amountCents: 7_000 },
      { id: 'q2', catId: 'food', amountCents: 2_000, cats: [{ catId: 'food', amountCents: 500 }, { catId: 'expenseReimburse', amountCents: 1_500 }] },
    ];
    expect(largestOpenPartId(spread, new Map())).toBe('q2');
  });

  it('reimbSettleFields: whole rows settle in their own partition and collapse a bare single one', () => {
    const cleared = reimbSettleFields(
      { amountCents: -10_000, catId: 'food', cats: [{ catId: 'food', amountCents: 6_000 }, { catId: 'reimbursed', amountCents: 4_000 }] },
      0,
      new Map(),
      nameOf,
    );
    expect(by(cleared.cats!)).toEqual({ food: 6_000, uncategorized: 4_000 });
    expect(cleared.splits).toBeUndefined();
    const special = reimbSettleFields(
      { amountCents: -10_000, catId: 'savingDeposit', cats: [{ catId: 'savingDeposit', amountCents: 6_000 }, { catId: 'reimbursed', amountCents: 4_000 }], splits: undefined },
      0,
      new Map(),
      nameOf,
    );
    expect(special.cats).toBeNull();
    expect(special.catId).toBe('savingDeposit');
  });
});

describe('a link with an amount on each side, each in its own payment\'s currency', () => {
  const row = (id: string, amountCents: number, currency: string, reimbursements?: TxReimbursement[]) => ({ id, amountCents, currency, reimbursements });
  const estimate = { derived: 'creditCents' as const, rate: '1.08', on: '2026-11-02', source: 'ECB' as const };

  it('a link between payments of one currency reads its one amount on both sides', () => {
    const link = { txId: 'c', amountCents: 2_000 };
    expect(linkExpenseCents(link, { expenseCurrency: 'EUR', creditCurrency: 'EUR' })).toBe(2_000);
    expect(linkCreditCents(link, { expenseCurrency: 'EUR', creditCurrency: 'EUR' })).toBe(2_000);
  });

  it('a link between two currencies reads each side as stored, whatever rate it was suggested at', () => {
    const link = { txId: 'c', amountCents: 2_000, creditCents: 2_160, creditCurrency: 'USD', fx: estimate };
    const ends = { expenseCurrency: 'EUR', creditCurrency: 'USD' };
    expect(linkExpenseCents(link, ends)).toBe(2_000);
    expect(linkCreditCents(link, ends)).toBe(2_160);
    expect(linkCreditCents({ ...link, fx: { ...estimate, rate: '1.50' } }, ends)).toBe(2_160);
  });

  it('an older link between two currencies has amounts to confirm on both sides and is never rewritten', () => {
    const link = Object.freeze({ txId: 'c', amountCents: 2_000 });
    const ends = { expenseCurrency: 'EUR', creditCurrency: 'USD' };
    expect(linkExpenseCents(link, ends)).toBeNull();
    expect(linkCreditCents(link, ends)).toBeNull();
    const expense = row('e', -5_000, 'EUR', [link]);
    const currencyOf = currencyIndex([expense, row('c', 2_500, 'USD')]);
    expect(reimbursedCentsOf(expense, currencyOf)).toBe(0);
    expect(openCentsOf(expense, currencyOf)).toBe(5_000);
    expect(netCentsOf(expense, currencyOf)).toBe(-5_000);
    expect(linksToConfirm(expense, currencyOf)).toEqual([link]);
    expect(givenCents([expense, row('c', 2_500, 'USD')], 'c')).toBe(0);
    expect(expense.reimbursements).toEqual([{ txId: 'c', amountCents: 2_000 }]);
  });

  it('a link whose credit is out of sight counts as it stands', () => {
    const expense = row('e', -5_000, 'EUR', [{ txId: 'gone', amountCents: 1_000 }]);
    expect(reimbursedCentsOf(expense, currencyIndex([expense]))).toBe(1_000);
    expect(linksToConfirm(expense, currencyIndex([expense]))).toEqual([]);
  });

  it('across accounts and currencies, one euro expense paid back by a euro and a dollar credit', () => {
    const expense = row('e', -10_000, 'EUR', [
      { txId: 'eur', amountCents: 3_000 },
      { txId: 'usd', amountCents: 5_000, creditCents: 5_400, creditCurrency: 'USD' },
    ]);
    const rows = [expense, row('eur', 3_000, 'EUR'), row('usd', 9_000, 'USD')];
    const currencyOf = currencyIndex(rows);
    expect(reimbursedCentsOf(expense, currencyOf)).toBe(8_000);
    expect(openCentsOf(expense, currencyOf)).toBe(2_000);
    expect(netCentsOf(expense, currencyOf)).toBe(-2_000);
    expect(givenCents(rows, 'eur')).toBe(3_000);
    expect(givenCents(rows, 'usd')).toBe(5_400);
  });

  it('one dollar credit paying two euro expenses gives the sum of its own sides, in dollars', () => {
    const rows = [
      row('e1', -2_000, 'EUR', [{ txId: 'usd', amountCents: 2_000, creditCents: 2_150, creditCurrency: 'USD' }]),
      row('e2', -1_000, 'EUR', [{ txId: 'usd', amountCents: 600, creditCents: 650, creditCurrency: 'USD', creditPartId: 'p1' }]),
      row('usd', 4_000, 'USD'),
    ];
    expect(givenCents(rows, 'usd')).toBe(2_800);
    expect(creditPartGivenCents(rows, 'usd', 'p1')).toBe(650);
    const byPart = reimbCentsByPart(
      rows.flatMap((r) => r.reimbursements ?? []),
      'creditPartId',
      [{ id: 'p1', catId: 'incomeOther', amountCents: 1_000 }, { id: 'p2', catId: 'incomeOther', amountCents: 3_000 }],
      (link) => linkCreditCents(link, { expenseCurrency: 'EUR', creditCurrency: 'USD' }) ?? 0,
    );
    expect(byPart.get('p1')).toBe(650);
    expect(byPart.get('p2')).toBe(2_150);
  });

  it('a yen expense and a dinar credit keep their own minor units', () => {
    const expense = row('jpy', -12_345, 'JPY', [{ txId: 'kwd', amountCents: 12_000, creditCents: 24_675, creditCurrency: 'KWD' }]);
    const rows = [expense, row('kwd', 30_000, 'KWD')];
    expect(openCentsOf(expense, currencyIndex(rows))).toBe(345);
    expect(givenCents(rows, 'kwd')).toBe(24_675);
  });

  it('across currencies each side is held to its own payment, and a side cut back takes the other with it', () => {
    expect(clampLinkSides({ expenseCents: 6_000, creditCents: 6_600 }, { expenseCents: 5_000, creditCents: 9_000 }, false)).toEqual({
      expenseCents: 5_000,
      creditCents: 5_500,
    });
    expect(clampLinkSides({ expenseCents: 6_000, creditCents: 6_600 }, { expenseCents: 9_000, creditCents: 3_300 }, false)).toEqual({
      expenseCents: 3_000,
      creditCents: 3_300,
    });
    expect(clampLinkSides({ expenseCents: 6_000, creditCents: 6_600 }, { expenseCents: 9_000, creditCents: 9_000 }, false)).toEqual({
      expenseCents: 6_000,
      creditCents: 6_600,
    });
  });

  it('a second link of the pair adds both sides; an estimate stays marked until every part is typed', () => {
    const ends = { expenseCurrency: 'EUR', creditCurrency: 'USD' };
    const first = { txId: 'c', amountCents: 1_000, creditCents: 1_080, creditCurrency: 'USD', fx: estimate };
    expect(mergedLink(first, { txId: 'c', amountCents: 500, creditCents: 560, creditCurrency: 'USD' }, ends)).toEqual({
      txId: 'c',
      amountCents: 1_500,
      creditCents: 1_640,
      creditCurrency: 'USD',
      fx: estimate,
    });
    expect(mergedLink({ txId: 'c', amountCents: 300 }, { txId: 'c', amountCents: 200 }, { expenseCurrency: 'EUR', creditCurrency: 'EUR' })).toEqual({
      txId: 'c',
      amountCents: 500,
    });
  });

  it('confirming an estimate keeps both amounts and drops only the mark', () => {
    const link = { txId: 'c', amountCents: 1_000, creditCents: 1_080, creditCurrency: 'USD', fx: estimate, partId: 'p' };
    expect(confirmedLink(link)).toEqual({ txId: 'c', amountCents: 1_000, creditCents: 1_080, creditCurrency: 'USD', partId: 'p' });
    expect(sameLinkKey(link, { txId: 'c', amountCents: 1, partId: 'p' })).toBe(true);
    expect(sameLinkKey(link, { txId: 'c', amountCents: 1 })).toBe(false);
  });

  it('a link whose amounts were to confirm is answered by the next one, not added to', () => {
    const answer = { txId: 'c', amountCents: 1_000, creditCents: 1_100, creditCurrency: 'USD' };
    expect(mergedLink({ txId: 'c', amountCents: 2_000 }, answer, { expenseCurrency: 'EUR', creditCurrency: 'USD' })).toEqual(answer);
  });

  it('a row replaced by a smaller one caps the expense side and scales the credit side once', () => {
    const links = [
      { txId: 'a', amountCents: 3_000 },
      { txId: 'b', amountCents: 3_000, creditCents: 3_333, creditCurrency: 'USD', fx: estimate },
    ];
    expect(carriedLinks(links, 4_000)).toEqual([
      { txId: 'a', amountCents: 3_000 },
      { txId: 'b', amountCents: 1_000, creditCents: 1_111, creditCurrency: 'USD', fx: estimate },
    ]);
    expect(carriedLinks(links, 9_000)).toEqual(links);
    expect(carriedLinks([{ txId: 'b', amountCents: 3_000, creditCents: 2, creditCurrency: 'KWD' }], 1)).toEqual([]);
  });

  it('what every credit of a list gave reads in the credit\'s own currency, and a link to confirm gives nothing', () => {
    const rows = [
      { id: 'e1', currency: 'EUR', reimbursements: [{ txId: 'usd', amountCents: 1_000, creditCents: 1_100, creditCurrency: 'USD' }, { txId: 'eur', amountCents: 300 }] },
      { id: 'e2', currency: 'EUR', reimbursements: [{ txId: 'usd', amountCents: 2_000 }, { txId: 'eur', amountCents: 200 }, { txId: 'gone', amountCents: 70 }] },
      { id: 'usd', currency: 'USD' },
      { id: 'eur', currency: 'EUR' },
    ];
    expect([...givenByCredit(rows)]).toEqual([
      ['usd', 1_100],
      ['eur', 500],
      ['gone', 70],
    ]);
  });
});
