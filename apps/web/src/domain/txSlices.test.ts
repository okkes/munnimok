import { describe, expect, it } from 'vitest';
import { catsAtAmount, centsAsPcts, hasSliceOfType, partsForSibling, resizeSplits, resolvePctParts, scaleSplitsTo, txSliceViews } from './txSlices';
import { resolveSplitsFor } from './splits';
import type { TransactionRow, TxSplit } from '@/db/types';

const row = (over: Partial<TransactionRow>): Parameters<typeof txSliceViews>[0] =>
  ({ amountCents: -8740, catId: 'groceries', txType: 'expense', ...over }) as never;

describe('txSliceViews (typed-splits v2 canonical fan-out)', () => {
  it('an unsplit row is one view of the whole', () => {
    const views = txSliceViews(row({ eventId: 'ev1', linkedAccountId: 'loan' }));
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      amountCents: -8740, catId: 'groceries', effType: 'expense', eventId: 'ev1', linkedAccountId: 'loan', index: 0, count: 1,
    });
  });

  it('a split row is exactly its parts — signed, typed, the parent a container', () => {
    const views = txSliceViews(
      row({
        splits: [
          { catId: 'groceries', amountCents: 5240 },
          { id: 's2', label: "Sarah's loan", catId: 'loanRepayment', amountCents: 2500, txType: 'debtPayment', linkedAccountId: 'loan' },
          { catId: 'housingUtility', amountCents: 1000 },
        ],
      }),
    );
    expect(views).toHaveLength(3);
    expect(views[0]).toMatchObject({ amountCents: -5240, effType: 'expense', sliceId: undefined, count: 3 });
    expect(views[1]).toMatchObject({
      amountCents: -2500, effType: 'debtPayment', catId: 'loanRepayment', sliceId: 's2', label: "Sarah's loan", linkedAccountId: 'loan',
    });
    expect(views[2]).toMatchObject({ amountCents: -1000, index: 2 });
  });

  it('zero-value slices vanish; a part inherits the row event unless it names its own', () => {
    const views = txSliceViews(
      row({
        eventId: 'trip',
        splits: [
          { catId: 'restaurants', amountCents: 3000 },
          { catId: 'restaurants', amountCents: 0 },
          { id: 's3', catId: 'groceries', amountCents: 700, eventId: 'other' },
        ],
      }),
    );
    expect(views).toHaveLength(2);
    expect(views[0].eventId).toBe('trip');
    expect(views[1].eventId).toBe('other');
  });

  it('a part spread across categories fans one view per entry, the story riding each (v2.1)', () => {
    const views = txSliceViews(
      row({
        splits: [
          {
            id: 'p1',
            label: 'Weekly shop',
            catId: 'groceries',
            amountCents: 3000,
            eventId: 'trip',
            cats: [
              { catId: 'groceries', amountCents: 2000 },
              { catId: 'householdSupplies', amountCents: 1000 },
            ],
          },
          { catId: 'restaurants', amountCents: 2240 },
        ],
      }),
    );
    expect(views).toHaveLength(3);
    expect(views[0]).toMatchObject({ amountCents: -2000, catId: 'groceries', label: 'Weekly shop', eventId: 'trip', sliceId: 'p1', count: 3 });
    expect(views[1]).toMatchObject({ amountCents: -1000, catId: 'householdSupplies', label: 'Weekly shop', sliceId: 'p1', index: 1 });
    expect(views[2]).toMatchObject({ amountCents: -2240, catId: 'restaurants', index: 2 });
  });

  it('slices carry per-part recurring links, inheriting the row default (#126 r7)', () => {
    const views = txSliceViews(
      row({
        recurringId: 'rec-row',
        splits: [
          { catId: 'a', amountCents: 1, recurringId: 'rec-part' },
          { catId: 'b', amountCents: 1 },
        ],
      }),
    );
    expect(views.map((v) => v.recurringId)).toEqual(['rec-part', 'rec-row']);
    expect(txSliceViews(row({ recurringId: 'rec-row' }))[0].recurringId).toBe('rec-row');
  });

  it('#211: a row category spread fans one view per entry — the whole story riding each, fromParts false', () => {
    const views = txSliceViews(
      row({
        eventId: 'trip',
        recurringId: 'rec',
        cats: [
          { catId: 'groceries', amountCents: 6000 },
          { catId: 'householdSupplies', amountCents: 2740 },
        ],
      }),
    );
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({
      amountCents: -6000, catId: 'groceries', effType: 'expense', eventId: 'trip', recurringId: 'rec', fromParts: false, count: 2,
    });
    expect(views[1]).toMatchObject({ amountCents: -2740, catId: 'householdSupplies', fromParts: false, index: 1 });
    const refund = txSliceViews(row({ amountCents: 500, cats: [{ catId: 'a', amountCents: 300 }, { catId: 'b', amountCents: 200 }] }));
    expect(refund.map((v) => v.amountCents)).toEqual([300, 200]);
  });

  it('#228: spread entries carry the OWNER\'s one counterparty — the row\'s on row spreads, the part\'s on part spreads', () => {
    const views = txSliceViews(
      row({
        linkedAccountId: 'row-acct',
        transferPeerId: 'row-peer',
        cats: [
          { catId: 'savingDeposit', amountCents: 6000, txType: 'saving' },
          { catId: 'reimbursed', amountCents: 2740 },
        ],
      }),
    );
    expect(views[0]).toMatchObject({ effType: 'saving', linkedAccountId: 'row-acct', transferPeerId: 'row-peer' });
    expect(views[1]).toMatchObject({ linkedAccountId: 'row-acct' });

    const partViews = txSliceViews(
      row({
        splits: [
          {
            id: 'p1', catId: 'a', amountCents: 8740, linkedAccountId: 'part-acct',
            cats: [
              { catId: 'a', amountCents: 5000 },
              { catId: 'b', amountCents: 3740 },
            ],
          },
        ],
      }),
    );
    expect(partViews[0].linkedAccountId).toBe('part-acct');
    expect(partViews[1].linkedAccountId).toBe('part-acct');
  });

  it('hasSliceOfType answers filters per effective type', () => {
    const split = row({
      splits: [
        { catId: 'groceries', amountCents: 5240 },
        { catId: 'loanRepayment', amountCents: 2500, txType: 'debtPayment' },
      ],
    });
    expect(hasSliceOfType(split, 'debtPayment')).toBe(true);
    expect(hasSliceOfType(split, 'saving')).toBe(false);
    expect(hasSliceOfType(row({}), 'expense')).toBe(true);
  });
});

describe('resolvePctParts: percent parts turned into amounts, each with its own spread', () => {
  const spread = (a: number, b: number) => [{ catId: 'groceries', amountCents: a }, { catId: 'household', amountCents: b }];
  const parts = (cats?: TxSplit['cats']): TxSplit[] => [
    { id: 'p1', catId: 'groceries', amountCents: 0, pct: 60, ...(cats ? { cats } : {}) },
    { id: 'p2', catId: 'restaurants', amountCents: 0, pct: 40, label: 'Lunch' },
  ];

  it('a part without a spread comes out as the plain percent rule gives it, for every amount', () => {
    for (const amount of [0, 1, -1, 99, 100, -10_000, 12_345, 9_999_999_999_99]) {
      expect(resolvePctParts(amount, parts())).toEqual(resolveSplitsFor(amount, parts()));
    }
  });

  it('a spread that fits its part is kept as it is', () => {
    const [first, second] = resolvePctParts(-10_000, parts(spread(4000, 2000)));
    expect(first).toMatchObject({ id: 'p1', amountCents: 6000, pct: 60, catId: 'groceries', cats: spread(4000, 2000) });
    expect(second).toEqual({ id: 'p2', catId: 'restaurants', amountCents: 4000, pct: 40, label: 'Lunch' });
  });

  it('a spread is shared out again over what the part comes to, to the cent, and the larger side names the part', () => {
    // 60 % of 100.01 comes to 60.01: the odd cent goes to the side with the larger claim on it
    const [odd] = resolvePctParts(10_001, parts(spread(4000, 2000)));
    expect(odd.amountCents).toBe(6001);
    expect(odd.cats).toEqual(spread(4001, 2000));

    const [flipped] = resolvePctParts(10_000, parts(spread(1000, 5000)));
    expect(flipped.catId).toBe('household');
    expect(flipped.cats!.reduce((sum, c) => sum + c.amountCents, 0)).toBe(6000);

    const [large] = resolvePctParts(9_999_999_999_99, parts(spread(1, 2)));
    expect(large.cats!.reduce((sum, c) => sum + c.amountCents, 0)).toBe(large.amountCents);
  });

  it('a part that comes to nothing, or a spread of nothing, holds no spread', () => {
    expect(resolvePctParts(0, parts(spread(4000, 2000)))[0].cats).toBeUndefined();
    expect(resolvePctParts(10_000, parts(spread(0, 0)))[0]).toEqual({ id: 'p1', catId: 'groceries', amountCents: 6000, pct: 60 });
  });
});

describe('resizeSplits: the parts of a payment whose amount was corrected', () => {
  const parts: TxSplit[] = [
    { id: 'a', catId: 'groceries', amountCents: 6000, label: 'Food', eventId: 'ev', notes: 'n' },
    { id: 'b', catId: 'savingDeposit', amountCents: 4000, txType: 'saving', linkedAccountId: 'pot', transferPeerId: 'peer', recurringId: 'rec' },
  ];

  it('shares the new amount out as the parts stood, and every part keeps its id and its story', () => {
    const resized = resizeSplits(parts, 8000)!;
    expect(resized.map((s) => s.amountCents)).toEqual([4800, 3200]);
    expect(resized[0]).toEqual({ ...parts[0], amountCents: 4800 });
    expect(resized[1]).toEqual({ ...parts[1], amountCents: 3200 });
  });

  it('adds up to the cent: odd cents land by largest remainder, the earlier part first', () => {
    const thirds: TxSplit[] = [{ id: 'a', catId: 'g', amountCents: 100 }, { id: 'b', catId: 'h', amountCents: 100 }, { id: 'c', catId: 'i', amountCents: 100 }];
    expect(resizeSplits(thirds, 100)!.map((s) => s.amountCents)).toEqual([34, 33, 33]);
    expect(resizeSplits(thirds, 1)!.map((s) => s.amountCents)).toEqual([1, 0, 0]);
    const large = resizeSplits(thirds, 9_999_999_999_99)!.map((s) => s.amountCents);
    expect(large.reduce((a, b) => a + b, 0)).toBe(9_999_999_999_99);
  });

  it('resizes the category spread inside a part with it', () => {
    const spread: TxSplit[] = [
      { id: 'a', catId: 'telecom', amountCents: 40, cats: [{ catId: 'coffee', amountCents: 15 }, { catId: 'telecom', amountCents: 25 }] },
      { id: 'b', catId: 'groceries', amountCents: 60 },
    ];
    const resized = resizeSplits(spread, 200)!;
    expect(resized.map((s) => s.amountCents)).toEqual([80, 120]);
    expect(resized[0].cats).toEqual([{ catId: 'coffee', amountCents: 30 }, { catId: 'telecom', amountCents: 50 }]);
  });

  it('leaves what was paid back as it is, as long as the rest has room', () => {
    const settled: TxSplit[] = [
      { id: 'a', catId: 'restaurants', amountCents: 6000 },
      { id: 'b', catId: 'groceries', amountCents: 2000 },
      { id: 'r', catId: 'reimbursed', amountCents: 2000 },
    ];
    expect(resizeSplits(settled, 6000)!.map((s) => s.amountCents)).toEqual([3000, 1000, 2000]);
    // less than what was paid back: everything shrinks alike, and the links settle it again
    expect(resizeSplits(settled, 1000)!.map((s) => s.amountCents)).toEqual([600, 200, 200]);
  });

  it('a part that was paid back in part keeps that amount inside its own spread', () => {
    const settled: TxSplit[] = [
      { id: 'a', catId: 'restaurants', amountCents: 6000, cats: [{ catId: 'restaurants', amountCents: 2000 }, { catId: 'reimbursed', amountCents: 4000 }] },
      { id: 'b', catId: 'groceries', amountCents: 4000 },
    ];
    const resized = resizeSplits(settled, 20_000)!;
    expect(resized.map((s) => s.amountCents)).toEqual([12_000, 8000]);
    expect(resized[0].cats).toEqual([{ catId: 'restaurants', amountCents: 8000 }, { catId: 'reimbursed', amountCents: 4000 }]);
  });

  it('is null where there is nothing to do: the parts already add up, no parts, or nothing to share out', () => {
    expect(resizeSplits(parts, 10_000)).toBeNull();
    expect(resizeSplits([], 500)).toBeNull();
    expect(resizeSplits(undefined, 500)).toBeNull();
    expect(resizeSplits(parts, 0)).toBeNull();
    expect(resizeSplits([{ id: 'a', catId: 'g', amountCents: 0 }], 500)).toBeNull();
  });
});

describe('catsAtAmount: a spread of categories at a corrected amount', () => {
  const paidBack = { catId: 'reimbursed', amountCents: 10_000 };

  it('nothing paid back: a spread that adds up stays as it is, another is shared out as it stood, to the cent', () => {
    const spread = [{ catId: 'coffee', amountCents: 6000 }, { catId: 'telecom', amountCents: 4000 }];
    expect(catsAtAmount(spread, 'coffee', 10_000)).toEqual(spread);
    expect(catsAtAmount(spread, 'coffee', 15_000)).toEqual([{ catId: 'coffee', amountCents: 9000 }, { catId: 'telecom', amountCents: 6000 }]);
    const thirds = [{ catId: 'a', amountCents: 1 }, { catId: 'b', amountCents: 1 }, { catId: 'c', amountCents: 1 }];
    expect(catsAtAmount(thirds, 'a', 100)!.map((c) => c.amountCents)).toEqual([34, 33, 33]);
    const large = catsAtAmount(thirds, 'a', 9_999_999_999_99)!.map((c) => c.amountCents);
    expect(large.reduce((a, b) => a + b, 0)).toBe(9_999_999_999_99);
  });

  it('no spread, or a spread of nothing, gives none', () => {
    expect(catsAtAmount(undefined, 'coffee', 500)).toBeUndefined();
    expect(catsAtAmount(null, 'coffee', 500)).toBeUndefined();
    expect(catsAtAmount([], 'coffee', 500)).toBeUndefined();
    expect(catsAtAmount([{ catId: 'coffee', amountCents: 0 }], 'coffee', 500)).toBeUndefined();
  });

  it('what was paid back keeps its amount: a raise goes to the rest, a cut comes off the rest', () => {
    const spread = [{ catId: 'coffee', amountCents: 2000 }, paidBack];
    expect(catsAtAmount(spread, 'coffee', 15_000)).toEqual([{ catId: 'coffee', amountCents: 5000 }, paidBack]);
    expect(catsAtAmount(spread, 'coffee', 10_500)).toEqual([{ catId: 'coffee', amountCents: 500 }, paidBack]);
    expect(catsAtAmount(spread, 'coffee', 12_000)).toEqual(spread);
  });

  it('the rest is shared out over several categories as it stood, odd cents by largest remainder', () => {
    const spread = [{ catId: 'a', amountCents: 1 }, { catId: 'b', amountCents: 1 }, { catId: 'c', amountCents: 1 }, paidBack];
    expect(catsAtAmount(spread, 'a', 10_100)).toEqual([{ catId: 'a', amountCents: 34 }, { catId: 'b', amountCents: 33 }, { catId: 'c', amountCents: 33 }, paidBack]);
  });

  it('everything had been paid back: what is new goes to the entry\'s own category', () => {
    expect(catsAtAmount([paidBack], 'groceries', 12_000)).toEqual([{ catId: 'groceries', amountCents: 2000 }, paidBack]);
    expect(catsAtAmount([paidBack], 'reimbursed', 12_000)).toEqual([{ catId: 'uncategorized', amountCents: 2000 }, paidBack]);
    expect(catsAtAmount([paidBack], 'groceries', 10_000)).toEqual([paidBack]);
  });

  it('cut down to exactly what was paid back, nothing else is left', () => {
    expect(catsAtAmount([{ catId: 'coffee', amountCents: 2000 }, paidBack], 'coffee', 10_000)).toEqual([paidBack]);
  });

  it('cut below what was paid back: everything shrinks alike, and the links settle it again', () => {
    expect(catsAtAmount([{ catId: 'coffee', amountCents: 2000 }, paidBack], 'coffee', 6000)).toEqual([
      { catId: 'coffee', amountCents: 1000 },
      { catId: 'reimbursed', amountCents: 5000 },
    ]);
    expect(catsAtAmount([paidBack], 'coffee', 0)).toEqual([{ catId: 'reimbursed', amountCents: 0 }]);
  });
});

describe('partsForSibling: a decision\'s parts for another payment', () => {
  const spread = [
    { catId: 'g', amountCents: 1500 },
    { catId: 'h', amountCents: 1000 },
  ];
  const halves: TxSplit[] = [
    { id: 'p1', catId: 'g', amountCents: 2500, pct: 50, cats: spread },
    { id: 'p2', catId: 'e', amountCents: 2500, pct: 50 },
  ];
  const addsUp = (parts: TxSplit[]) => parts.every((p) => !p.cats || p.cats.reduce((sum, c) => sum + c.amountCents, 0) === p.amountCents);

  it('percent parts take the other payment\'s amounts, and a part\'s own spread is shared out over what it comes to there', () => {
    const parts = partsForSibling(-8000, halves);
    expect(parts.map((p) => [p.id, p.amountCents, p.pct])).toEqual([
      ['p1', 4000, 50],
      ['p2', 4000, 50],
    ]);
    expect(parts[0].cats).toEqual([
      { catId: 'g', amountCents: 2400 },
      { catId: 'h', amountCents: 1600 },
    ]);
    expect(parts[1].cats).toBeUndefined();
  });

  it('adds up at every amount: one cent, an odd cent, a very large amount, and a part of nothing', () => {
    for (const amount of [-1, -3, -101, -999_999_999_99, 7777]) expect(addsUp(partsForSibling(amount, halves))).toBe(true);
    // one cent over two halves: one part is nothing and carries no spread
    const tiny = partsForSibling(-1, halves);
    expect(tiny.map((p) => p.amountCents).sort()).toEqual([0, 1]);
    expect(tiny.find((p) => p.amountCents === 0)?.cats).toBeUndefined();
    expect(partsForSibling(0, halves).every((p) => p.amountCents === 0 && !p.cats)).toBe(true);
  });

  it('what was paid back is the first payment\'s alone: the other payment\'s part is open for its whole amount', () => {
    const settled: TxSplit[] = [
      { id: 'p1', catId: 'g', amountCents: 2500, pct: 50, cats: [{ catId: 'g', amountCents: 1500 }, { catId: 'h', amountCents: 500 }, { catId: 'reimbursed', amountCents: 500 }] },
      { id: 'p2', catId: 'e', amountCents: 2500, pct: 50, cats: [{ catId: 'reimbursed', amountCents: 2500 }] },
    ];
    const parts = partsForSibling(-8000, settled);
    expect(parts[0].cats).toEqual([
      { catId: 'g', amountCents: 3000 },
      { catId: 'h', amountCents: 1000 },
    ]);
    expect(parts[1]).toEqual({ id: 'p2', catId: 'e', amountCents: 4000, pct: 50 });
  });

  it('parts in amounts travel as they are, with a spread that already fits', () => {
    const exact: TxSplit[] = [
      { id: 'p1', catId: 'g', amountCents: 2500, cats: spread },
      { id: 'p2', catId: 'e', amountCents: 2500 },
    ];
    expect(partsForSibling(-5000, exact)).toEqual(exact);
  });
});

describe('centsAsPcts: amounts as percentages of their total', () => {
  it('amounts that add up come out as exactly a hundred percent, to the hundredth', () => {
    expect(centsAsPcts([3333, 3333, 3334], 10_000)).toEqual([33.33, 33.33, 33.34]);
    expect(centsAsPcts([6000, 4000], 10_000)).toEqual([60, 40]);
    for (const [cents, total] of [[[3333, 3333, 3333], 9999], [[1, 1, 1], 3], [[999_999_999_98, 1], 999_999_999_99], [[1, 9998], 9999]] as const) {
      expect(centsAsPcts(cents, total).reduce((sum, p) => sum + Math.round(p * 100), 0)).toBe(10_000);
    }
  });

  it('amounts that do not add up yet are each their nearest whole percent, and a total of nothing is nothing', () => {
    expect(centsAsPcts([2500, 2500], 10_000)).toEqual([25, 25]);
    expect(centsAsPcts([3333, 0], 10_000)).toEqual([33, 0]);
    expect(centsAsPcts([3145, 0], 5240)).toEqual([60, 0]);
    expect(centsAsPcts([500, 500], 0)).toEqual([0, 0]);
  });
});

describe('scaleSplitsTo (#141: the split bulk copy)', () => {
  const mint = () => {
    let n = 0;
    return () => `id-${++n}`;
  };

  it('resizes proportionally, sums exactly, mints fresh ids, drops per-transaction stories', () => {
    const source: TxSplit[] = [
      { id: 'a', catId: 'telecom', amountCents: 4000, label: 'Base', txType: 'expense' },
      {
        id: 'b', catId: 'savingDeposit', amountCents: 2500, txType: 'saving',
        linkedAccountId: 'pot', transferPeerId: 'peer', eventId: 'ev', recurringId: 'rec', notes: 'x',
      },
    ];
    const scaled = scaleSplitsTo(source, 13000, mint());
    expect(scaled.map((s) => s.amountCents)).toEqual([8000, 5000]);
    expect(scaled[0]).toMatchObject({ id: 'id-1', catId: 'telecom', label: 'Base', txType: 'expense' });
    expect(scaled[1].txType).toBeUndefined();
    expect(scaled[1].linkedAccountId).toBeUndefined();
    expect(scaled[1].transferPeerId).toBeUndefined();
    expect(scaled[1].eventId).toBeUndefined();
    expect(scaled[1].recurringId).toBeUndefined();
    expect(scaled[1].notes).toBeUndefined();
  });

  it('scales category spreads inside a part; odd cents land by largest remainder', () => {
    const source: TxSplit[] = [
      { id: 'a', catId: 'telecom', amountCents: 40, cats: [{ catId: 'coffee', amountCents: 15 }, { catId: 'telecom', amountCents: 25 }] },
      { id: 'b', catId: 'groceries', amountCents: 25 },
    ];
    const scaled = scaleSplitsTo(source, 100, () => 'x');
    expect(scaled.map((s) => s.amountCents)).toEqual([62, 38]);
    expect(scaled[0].cats).toEqual([
      { catId: 'coffee', amountCents: 23 },
      { catId: 'telecom', amountCents: 39 },
    ]);
  });

  it('an odd cent that parts are equally owed goes to the earlier part', () => {
    const source: TxSplit[] = [
      { catId: 'g', amountCents: 100 },
      { catId: 'h', amountCents: 100 },
      { catId: 'i', amountCents: 400 },
    ];
    expect(scaleSplitsTo(source, 200, () => 'x').map((s) => s.amountCents)).toEqual([34, 33, 133]);
  });

  it('refuses degenerate copies: lone parts, zero weights, zero targets, settled slices', () => {
    expect(scaleSplitsTo([{ catId: 'g', amountCents: 10 }], 100, () => 'x')).toEqual([]);
    expect(scaleSplitsTo([{ catId: 'g', amountCents: 0 }, { catId: 'h', amountCents: 0 }], 100, () => 'x')).toEqual([]);
    expect(scaleSplitsTo([{ catId: 'g', amountCents: 5 }, { catId: 'h', amountCents: 5 }], 0, () => 'x')).toEqual([]);
    const withSettled: TxSplit[] = [
      { catId: 'g', amountCents: 30 },
      { catId: 'h', amountCents: 30 },
      { catId: 'reimbursed', amountCents: 40 },
    ];
    expect(scaleSplitsTo(withSettled, 60, () => 'x').map((s) => s.catId)).toEqual(['g', 'h']);
  });
});
