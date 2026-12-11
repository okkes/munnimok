import { describe, expect, it } from 'vitest';
import type { CategoryRow, LineCat, ReceiptItem } from '@/db/types';
import { buildCatalog } from './catalog';
import {
  categorisedItems,
  itemKey,
  itemMemoryOf,
  linesDisagree,
  linesInPayment,
  picksSpread,
  picksStand,
  readerCategories,
  readerListKey,
  receiptBalance,
  receiptFiling,
  receiptLines,
  suggestedCat,
  suggestedPicks,
  txMoneyOf,
  uncategorisedNames,
} from './receiptCats';
import { lineMark } from './receiptLineCats';

// the ticket's own receipt: four lines of 110 together, 10 off, 100 paid
const ITEMS: ReceiptItem[] = [
  { name: 'Eggs', totalCents: 3000 },
  { name: 'Ice cream', totalCents: 2500 },
  { name: 'Ben & Jerry', totalCents: 4500 },
  { name: 'Gift card', totalCents: 1000 },
  { name: 'Discount', totalCents: -1000, kind: 'discount' },
];
const known = (catId: string) => catId !== 'gone';

describe('receipt lines as categories', () => {
  it('a line that costs money is a line; a discount comes off the others by their size, to the cent', () => {
    const lines = receiptLines(ITEMS);
    expect(lines.map((line) => line.name)).toEqual(['Eggs', 'Ice cream', 'Ben & Jerry', 'Gift card']);
    expect(lines.map((line) => line.printedCents)).toEqual([3000, 2500, 4500, 1000]);
    expect(lines.map((line) => line.paidCents)).toEqual([2727, 2273, 4091, 909]);
    expect(lines.reduce((sum, line) => sum + line.paidCents, 0)).toBe(10_000);
    // the index is the line's place among ALL items, discount lines included
    expect(receiptLines([{ name: 'Off', totalCents: -50, kind: 'discount' }, { name: 'Milk', totalCents: 150 }])).toEqual([
      { index: 1, name: 'Milk', printedCents: 150, paidCents: 100 },
    ]);
  });

  it('a discount the shop states on a line comes off that line alone; the receipt’s own discount lines still come off all of them', () => {
    const lines = receiptLines([
      { name: 'Melk 2×', totalCents: 238, discountCents: -30, discountLabel: '2e halve prijs' },
      { name: 'Brood', totalCents: 189 },
    ]);
    expect(lines.map((line) => [line.printedCents, line.paidCents])).toEqual([[238, 208], [189, 189]]);
    const both = receiptLines([
      { name: 'Melk 2×', totalCents: 238, discountCents: -38 },
      { name: 'Brood', totalCents: 200 },
      { name: 'Bonus', totalCents: -40, kind: 'discount' },
    ]);
    expect(both.map((line) => line.paidCents)).toEqual([180, 180]);
    expect(receiptLines([{ name: 'Gratis', totalCents: 100, discountCents: -150 }])[0].paidCents).toBe(0);
  });

  it('no discount leaves every line at its printed value; a receipt without paid lines has none; a discount never pays out', () => {
    expect(receiptLines([{ name: 'Milk', totalCents: 129 }, { name: 'Bread', totalCents: 199 }]).map((line) => line.paidCents)).toEqual([129, 199]);
    expect(receiptLines(undefined)).toEqual([]);
    expect(receiptLines([{ name: 'Off', totalCents: -100, kind: 'discount' }])).toEqual([]);
    expect(receiptLines([{ name: 'Milk', totalCents: 100 }, { name: 'Off', totalCents: -500, kind: 'discount' }])[0].paidCents).toBe(0);
  });

  it('what a person filed before is remembered by product, the later receipt winning — and outranks the reader’s guess', () => {
    const memory = itemMemoryOf([
      { date: '2026-11-10', items: [{ name: 'Eggs', totalCents: 300 }], picks: { t2: [{ line: 0, catId: 'breakfast', amountCents: 300 }] } },
      { date: '2026-11-01', items: [{ name: '  EGGS ', totalCents: 300 }, { name: 'Soap', totalCents: 200 }], picks: { t1: [{ line: 0, catId: 'groceries', amountCents: 300 }, { line: 1, catId: 'gone', amountCents: 200 }, { line: 9, catId: 'x', amountCents: 1 }] } },
      { date: '2026-11-11', items: [{ name: 'Eggs', totalCents: 300 }] },
    ]);
    expect(itemKey('  EGGS   free  range ')).toBe('eggs free range');
    expect(memory.get('eggs')).toBe('breakfast');
    expect(suggestedCat({ name: 'eggs', catId: 'snacks' }, memory, known)).toBe('breakfast');
    expect(suggestedCat({ name: 'Bread', catId: 'groceries' }, memory, known)).toBe('groceries');
    expect(suggestedCat({ name: 'Soap', catId: 'household' }, memory, known)).toBe('household');
    expect(suggestedCat({ name: 'Soap' }, memory, known)).toBeUndefined();
    expect(suggestedCat({ name: 'Tea', catId: 'gone' }, memory, known)).toBeUndefined();
  });

  it('the suggestions as picks: every line with a category, at what was paid for it', () => {
    const memory = itemMemoryOf([{ date: '2026-11-01', items: ITEMS, picks: { t1: [{ line: 0, catId: 'groceries', amountCents: 2727 }] } }]);
    const items = ITEMS.map((item, index) => (index === 2 ? { ...item, catId: 'snacks' } : item));
    expect(suggestedPicks(items, memory, known)).toEqual([
      { line: 0, catId: 'groceries', amountCents: 2727 },
      { line: 2, catId: 'snacks', amountCents: 4091 },
    ]);
    expect(suggestedPicks(undefined, memory, known)).toEqual([]);
  });

  it('#710: a fee the reader gave a category (a service charge) is a pick like any line; a fee without one stays with the rest', () => {
    const bill: ReceiptItem[] = [
      { name: 'Set menu', totalCents: 4400, catId: 'restaurants' },
      { name: 'Service charge 12.5%', totalCents: 550, kind: 'fee', catId: 'tips' },
      { name: 'Bag', totalCents: 25, kind: 'fee' },
    ];
    expect(suggestedPicks(bill, new Map(), known)).toEqual([
      { line: 0, catId: 'restaurants', amountCents: 4400 },
      { line: 1, catId: 'tips', amountCents: 550 },
    ]);
  });

  it('the picks make the transaction’s categories: one entry per category, the rest under the transaction’s own', () => {
    const picks = [
      { line: 0, catId: 'groceries', amountCents: 2727 },
      { line: 1, catId: 'snacks', amountCents: 2273 },
      { line: 2, catId: 'snacks', amountCents: 4091 },
    ];
    expect(picksSpread(picks, 10_000, 'household')).toEqual([
      { catId: 'groceries', amountCents: 2727 },
      { catId: 'snacks', amountCents: 6364 },
      { catId: 'household', amountCents: 909 },
    ]);
    expect(picksSpread(picks, 10_000, 'groceries')).toEqual([
      { catId: 'groceries', amountCents: 3636 },
      { catId: 'snacks', amountCents: 6364 },
    ]);
    expect(picksSpread(picks, 9091, 'household')).toHaveLength(2);
    expect(picksSpread([], 500, 'household')).toEqual([{ catId: 'household', amountCents: 500 }]);
  });

  it('a transaction’s money: what was paid back is not there to file; the rest stays under its own ordinary category', () => {
    expect(txMoneyOf({ amountCents: -10_000, catId: 'groceries' })).toEqual({
      netCents: 10_000,
      settledCents: 0,
      held: new Map([['groceries', 10_000]]),
      restCatId: 'groceries',
    });
    // €100 paid, €75 paid back (the ticket's example): €25 to file
    const shared = txMoneyOf({
      amountCents: -10_000,
      catId: 'groceries',
      cats: [
        { catId: 'groceries', amountCents: 1500 },
        { catId: 'sweets', amountCents: 1000 },
        { catId: 'reimbursed', amountCents: 7500 },
      ],
    });
    expect(shared.netCents).toBe(2500);
    expect(shared.settledCents).toBe(7500);
    expect(shared.held).toEqual(new Map([['groceries', 1500], ['sweets', 1000]]));
    expect(txMoneyOf({ amountCents: -500 }).restCatId).toBe('uncategorized');
    expect(txMoneyOf({ amountCents: -500, catId: 'reimbursed' }).restCatId).toBe('uncategorized');
  });

  it('a receipt that says the payment’s own amount files it by its lines; anything else leaves it to the person', () => {
    const memory = itemMemoryOf([{ date: '2026-11-01', items: ITEMS, picks: { t1: [{ line: 0, catId: 'breakfast', amountCents: 2727 }] } }]);
    const items = ITEMS.map((item, index) => (index === 2 ? { ...item, catId: 'sweets' } : item));
    const payment = { amountCents: -10_000, txType: 'expense' as const, catId: 'groceries' };
    const receipt = { totalCents: 10_000, items };
    expect(receiptFiling(payment, receipt, memory, known)).toEqual({
      cats: [
        { catId: 'breakfast', amountCents: 2727 },
        { catId: 'sweets', amountCents: 4091 },
        { catId: 'groceries', amountCents: 3182 },
      ],
      picks: [
        { line: 0, catId: 'breakfast', amountCents: 2727 },
        { line: 2, catId: 'sweets', amountCents: 4091 },
      ],
    });

    expect(receiptFiling(payment, { totalCents: 9990, items }, memory, known)).toBeNull();
    expect(receiptFiling(payment, null, memory, known)).toBeNull();
    expect(receiptFiling({ ...payment, amountCents: 10_000 }, receipt, memory, known)).toBeNull();
    expect(receiptFiling({ ...payment, txType: 'transfer' }, receipt, memory, known)).toBeNull();
    expect(receiptFiling({ ...payment, splits: [{ catId: 'groceries', amountCents: 10_000 }] }, receipt, memory, known)).toBeNull();
    expect(receiptFiling({ ...payment, cats: [{ catId: 'reimbursed', amountCents: 7500 }] }, receipt, memory, known)).toBeNull();
    expect(receiptFiling({ ...payment, linkedAccountId: 'savings' }, receipt, memory, known)).toBeNull();
    expect(receiptFiling(payment, { totalCents: 10_000, items: ITEMS }, new Map(), known)).toBeNull();
    expect(receiptFiling({ ...payment, catId: undefined }, receipt, memory, known)).toBeNull();
    const over = [{ name: 'Eggs', totalCents: 12_000 }];
    expect(receiptFiling(payment, { totalCents: 10_000, items: over }, new Map([['eggs', 'breakfast']]), known)).toBeNull();
    const all = [{ name: 'Eggs', totalCents: 10_000 }];
    expect(receiptFiling({ ...payment, catId: undefined }, { totalCents: 10_000, items: all }, memory, known)?.cats).toEqual([{ catId: 'breakfast', amountCents: 10_000 }]);
    expect(receiptFiling({ ...payment, catId: 'breakfast' }, { totalCents: 10_000, items: all }, memory, known)).toBeNull();
  });

  it('#712: lines in another currency are carried over to the payment in proportion — with what they leave of the receipt, to the cent', () => {
    // £20 of which the lines name £16; paid €24.01: the lines take their share, the unnamed £4 keeps its own
    const lines = receiptLines([{ name: 'Tea', totalCents: 1000 }, { name: 'Scones', totalCents: 700, discountCents: -100 }]);
    const carried = linesInPayment(lines, 2000, 2401);
    expect(carried.map((line) => line.paidCents)).toEqual([1201, 720]);
    expect(carried.map((line) => line.printedCents)).toEqual([1201, 840]);
    expect(carried.map((line) => [line.index, line.name])).toEqual([[0, 'Tea'], [1, 'Scones']]);
    // lines that make the whole receipt make the whole payment, however the cents fall
    const whole = linesInPayment(receiptLines([{ name: 'A', totalCents: 333 }, { name: 'B', totalCents: 333 }, { name: 'C', totalCents: 334 }]), 1000, 1171);
    expect(whole.reduce((sum, line) => sum + line.paidCents, 0)).toBe(1171);
    // no total to go by: the lines themselves are the receipt
    expect(linesInPayment(lines, 0, 3200).map((line) => line.paidCents)).toEqual([2000, 1200]);
    expect(linesInPayment([], 2000, 2400)).toEqual([]);
  });

  it('#712: a receipt in another currency files its payment through the day’s rate, the parts adding up to the payment; no rate or outside the band leaves it to the person', () => {
    const pound = (cents: number, from: string, to: string) => (from === 'GBP' && to === 'EUR' ? Math.round((cents * 120) / 100) : null);
    const memory = new Map([['tea', 'coffee'], ['scones', 'sweets']]);
    const items: ReceiptItem[] = [{ name: 'Tea', totalCents: 1000 }, { name: 'Scones', totalCents: 1000 }];
    // £20.00 is €24.00 by the rate; the card was charged €24.70
    const receipt = { totalCents: 2000, items, currency: 'GBP', date: '2026-11-12' };
    const payment = { amountCents: -2470, currency: 'EUR', txType: 'expense' as const, catId: 'groceries' };
    const filed = receiptFiling(payment, receipt, memory, known, pound);
    expect(filed?.cats).toEqual([
      { catId: 'coffee', amountCents: 1235 },
      { catId: 'sweets', amountCents: 1235 },
    ]);
    expect(filed?.picks.reduce((sum, pick) => sum + pick.amountCents, 0)).toBe(2470);
    expect(receiptFiling(payment, receipt, memory, known)).toBeNull();
    expect(receiptFiling({ ...payment, amountCents: -2600 }, receipt, memory, known, pound)).toBeNull();
    // the bare number is no reason
    expect(receiptFiling({ ...payment, amountCents: -2000 }, receipt, memory, known, pound)).toBeNull();
    expect(receiptFiling(payment, { ...receipt, date: undefined }, memory, known, pound)).toBeNull();
    // a receipt without a currency is the payment's own, as ever
    expect(receiptFiling({ ...payment, amountCents: -2000 }, { totalCents: 2000, items }, memory, known)?.cats).toHaveLength(2);
  });

  it('stored picks stand while the transaction’s categories still hold them; a change by hand makes them history', () => {
    const picks = [
      { line: 0, catId: 'groceries', amountCents: 2727 },
      { line: 2, catId: 'snacks', amountCents: 4091 },
    ];
    expect(picksStand(picks, ITEMS, new Map([['groceries', 5909], ['snacks', 4091]]))).toBe(true);
    expect(picksStand(picks, ITEMS, new Map([['groceries', 10_000]]))).toBe(false);
    expect(picksStand(picks, ITEMS, new Map([['groceries', 2000], ['snacks', 8000]]))).toBe(false);
    expect(picksStand([{ line: 4, catId: 'groceries', amountCents: 1 }], ITEMS, new Map([['groceries', 10_000]]))).toBe(false);
    expect(picksStand([], ITEMS, new Map())).toBe(false);
    expect(picksStand(undefined, ITEMS, new Map())).toBe(false);
  });

  it('#642: only lines that miss the total disagree with it — a total that IS their sum (the party stated none) has nothing to tell', () => {
    const lines: ReceiptItem[] = [
      { name: 'Boek', totalCents: 1999 },
      { name: 'Kabel', totalCents: 1200, discountCents: -200, discountLabel: 'Actie' },
      { name: 'Verzending', totalCents: 299, kind: 'fee' },
    ];
    // unchecked, yet the lines with their discounts make the total to the cent: munni summed it itself
    expect(linesDisagree({ reconciled: false, totalCents: 3298, items: lines })).toBe(false);
    // a cent of the shop's own rounding is no disagreement
    expect(linesDisagree({ reconciled: false, totalCents: 3299, items: lines })).toBe(false);
    // the party stated a total its lines do not reach
    expect(linesDisagree({ reconciled: false, totalCents: 3500, items: lines })).toBe(true);
    // checked, or never judged, or nothing to add up
    expect(linesDisagree({ reconciled: true, totalCents: 3500, items: lines })).toBe(false);
    expect(linesDisagree({ totalCents: 3500, items: lines })).toBe(false);
    expect(linesDisagree({ reconciled: false, totalCents: 3500, items: [] })).toBe(false);
    expect(linesDisagree({ reconciled: false, totalCents: 3500 })).toBe(false);
  });

  it('#648: a fetched receipt’s lines show the category kept for their name, however the shop spells it; a line with its own category or kind keeps it', () => {
    const items: ReceiptItem[] = [
      { name: 'HALFVOLLE  Melk ', totalCents: 129 },
      { name: 'Chocolade', totalCents: 250, catId: 'sweets' },
      { name: 'Statiegeld', totalCents: 25, kind: 'deposit' },
      { name: 'Cadeaukaart', totalCents: 1000 },
      { name: 'Brood', totalCents: 199 },
    ];
    const itemCats = { 'halfvolle melk': 'groceryDairy', chocolade: 'groceries', statiegeld: 'groceries', cadeaukaart: '' };
    expect(categorisedItems({ items, itemCats })?.map((item) => item.catId)).toEqual(['groceryDairy', 'sweets', undefined, undefined, undefined]);
    // nothing kept: the lines are the shop's as they came
    expect(categorisedItems({ items })).toBe(items);
    expect(categorisedItems({ itemCats })).toBeUndefined();
  });

  it('#648: the lines still to ask about are the products nobody asked for — not a discount, a deposit, a line with a category or a name already answered', () => {
    const items: ReceiptItem[] = [
      { name: 'Melk', totalCents: 129 },
      { name: 'Chocolade', totalCents: 250, catId: 'sweets' },
      { name: 'Statiegeld', totalCents: 25, kind: 'deposit' },
      { name: 'Bonus', totalCents: -50, kind: 'discount' },
      { name: 'Cadeau  kaart', totalCents: 1000 },
      { name: 'Brood', totalCents: 199 },
    ];
    expect(uncategorisedNames({ items, itemCats: { 'cadeau kaart': '' }, itemCatsFor: ['list-a'] }, 'list-a')).toEqual(['Melk', 'Brood']);
    expect(uncategorisedNames({}, 'list-a')).toEqual([]);
  });

  it('#724: a "none fits" said for another list, or kept before lists were told apart, is to ask again', () => {
    const items: ReceiptItem[] = [
      { name: 'Gift Card', totalCents: 1000 },
      { name: 'Steak Pack', totalCents: 499 },
    ];
    const itemCats = { 'gift card': '', 'steak pack': 'groceryMeat' };
    expect(uncategorisedNames({ items, itemCats, itemCatsFor: ['list-a', 'list-b'] }, 'list-b')).toEqual([]);
    expect(uncategorisedNames({ items, itemCats, itemCatsFor: ['list-a'] }, 'list-b')).toEqual(['Gift Card']);
    expect(uncategorisedNames({ items, itemCats }, 'list-a')).toEqual(['Gift Card']);
  });
});

const answer = (items: readonly ReceiptItem[], line: number, rest: Omit<LineCat, 'of' | 'v'>): Record<string, LineCat> => ({
  [String(line)]: { of: lineMark(items[line]), v: 'c1', ...rest },
});
const offOf = (items: readonly ReceiptItem[], line: number, off: LineCat['off']) => answer(items, line, { s: 'na', off });
const paidOf = (items: readonly ReceiptItem[], lineCats?: Record<string, LineCat>): number[] =>
  receiptLines(items, lineCats).map((line) => line.paidCents);

describe('discounts over a receipt’s lines', () => {
  const COFFEE: ReceiptItem[] = [
    { name: 'Coffee beans', totalCents: 1000 },
    { name: 'Tea', totalCents: 500 },
    { name: 'Coffee bonus', totalCents: -100, kind: 'discount' },
  ];

  it('a discount that belongs to a product comes off that product alone: the coffee costs €9, the tea stays whole', () => {
    expect(paidOf(COFFEE, offOf(COFFEE, 2, [0]))).toEqual([900, 500]);
    // nobody said which product it belongs to: it comes off both by their size
    expect(paidOf(COFFEE)).toEqual([933, 467]);
    expect(paidOf(COFFEE, offOf(COFFEE, 2, 'r'))).toEqual([933, 467]);
  });

  it('a discount over several products comes off those, by their size', () => {
    const items: ReceiptItem[] = [
      { name: 'Yoghurt', totalCents: 200 },
      { name: 'Yoghurt', totalCents: 200 },
      { name: 'Cheese', totalCents: 300 },
      { name: 'Second at half price', totalCents: -200, kind: 'discount' },
    ];
    expect(paidOf(items, offOf(items, 3, [0, 1]))).toEqual([100, 100, 300]);
  });

  it('a receipt-wide discount comes off the products only, to the cent, a tie going to the earlier line; deposits and fees keep theirs', () => {
    const items: ReceiptItem[] = [
      { name: 'Bread', totalCents: 300 },
      { name: 'Butter', totalCents: 300 },
      { name: 'Deposit', totalCents: 15, kind: 'deposit' },
      { name: 'Bag', totalCents: 25, kind: 'fee' },
      { name: 'Member discount', totalCents: -61, kind: 'discount' },
    ];
    expect(paidOf(items)).toEqual([269, 270, 15, 25]);
    expect(paidOf(items, offOf(items, 4, 'r'))).toEqual([269, 270, 15, 25]);
  });

  it('a tie is a tie in whole cents: the earlier line takes the cent, whatever a float would say', () => {
    const items: ReceiptItem[] = [
      { name: 'Cake', totalCents: 400 },
      { name: 'Milk', totalCents: 100 },
      { name: 'Eggs', totalCents: 100 },
      { name: 'Discount', totalCents: -200, kind: 'discount' },
    ];
    expect(paidOf(items)).toEqual([266, 67, 67]);
  });

  it('returned bottles lower the whole receipt, whatever the reader said they belong to', () => {
    const items: ReceiptItem[] = [
      { name: 'Cola', totalCents: 300 },
      { name: 'Crisps', totalCents: 200 },
      { name: 'Bottles returned', totalCents: -50, kind: 'deposit' },
    ];
    expect(paidOf(items, offOf(items, 2, [0]))).toEqual([270, 180]);
  });

  it('a relation said for a line the shop changed since, or naming no product, counts as unknown', () => {
    const stale = { '2': { of: lineMark({ name: 'Coffee bonus', totalCents: -150 }), s: 'na' as const, off: [0], v: 'c1' } };
    expect(paidOf(COFFEE, stale)).toEqual([933, 467]);
    const items: ReceiptItem[] = [...COFFEE.slice(0, 2), { name: 'Deposit', totalCents: 25, kind: 'deposit' }, { ...COFFEE[2] }];
    expect(paidOf(items, offOf(items, 3, [2, 3, 9]))).toEqual([933, 467, 25]);
  });

  it('a product’s own discounts first, the receipt’s after, over what each line has left', () => {
    const items: ReceiptItem[] = [...COFFEE, { name: 'Ten percent off', totalCents: -140, kind: 'discount' }];
    expect(paidOf(items, offOf(items, 2, [0]))).toEqual([810, 450]);
  });

  it('what a discount cannot take from its own lines comes off the rest of the receipt; nothing goes below nothing', () => {
    const items: ReceiptItem[] = [
      { name: 'Coffee beans', totalCents: 100 },
      { name: 'Tea', totalCents: 500 },
      { name: 'Coffee bonus', totalCents: -150, kind: 'discount' },
    ];
    expect(paidOf(items, offOf(items, 2, [0]))).toEqual([0, 450]);
    const more = [...items.slice(0, 2), { name: 'Delivery', totalCents: 50, kind: 'fee' as const }, { name: 'Voucher', totalCents: -5000, kind: 'discount' as const }];
    expect(paidOf(more)).toEqual([0, 0, 0]);
  });

  it('once no product has money left the rest comes off deposits and fees — and a receipt of nothing else spreads over those', () => {
    const items: ReceiptItem[] = [
      { name: 'Coffee beans', totalCents: 100 },
      { name: 'Delivery', totalCents: 300, kind: 'fee' },
      { name: 'Voucher', totalCents: -200, kind: 'discount' },
    ];
    expect(paidOf(items)).toEqual([0, 200]);
    const noGoods: ReceiptItem[] = [
      { name: 'Delivery', totalCents: 300, kind: 'fee' },
      { name: 'Deposit', totalCents: 100, kind: 'deposit' },
      { name: 'Voucher', totalCents: -100, kind: 'discount' },
    ];
    expect(paidOf(noGoods)).toEqual([225, 75]);
  });

  it('the receipt balances: what was paid by category and without one makes its total, the discounts apart', () => {
    const items: ReceiptItem[] = [...COFFEE, { name: 'Deposit', totalCents: 30, kind: 'deposit' }, { name: 'Bag', totalCents: 20, kind: 'fee' }];
    const lineCats = { ...answer(items, 0, { s: 'cat', k: 'groceryCoffee' }), ...offOf(items, 2, [0]) };
    expect(receiptBalance({ totalCents: 1450, items, lineCats })).toEqual({
      categorised: 900,
      uncategorised: 550,
      deposits: 30,
      fees: 20,
      discounts: 100,
      sum: 1450,
      ok: true,
    });
    // a space's own choices instead of the reader's
    const chosen = new Map([[1, 'grocerySnacks'], [4, 'household']]);
    expect(receiptBalance({ totalCents: 1450, items, lineCats }, chosen)).toMatchObject({ categorised: 520, uncategorised: 930, ok: true });
    expect(receiptBalance({ totalCents: 1500, items, lineCats }).ok).toBe(false);
    expect(receiptBalance({ totalCents: 1451, items, lineCats }).ok).toBe(true);
    // a discount bigger than its line: the lines cannot hold what is printed
    expect(receiptBalance({ totalCents: -50, items: [{ name: 'Gratis', totalCents: 100, discountCents: -150 }] }).ok).toBe(false);
    expect(receiptBalance({ totalCents: 0 })).toEqual({ categorised: 0, uncategorised: 0, deposits: 0, fees: 0, discounts: 0, sum: 0, ok: true });
  });

  it('a payment filed from its receipt files each product after its own discount', () => {
    const items: ReceiptItem[] = [{ ...COFFEE[0], catId: 'groceryCoffee' }, { ...COFFEE[1], catId: 'grocerySnacks' }, COFFEE[2]];
    const payment = { amountCents: -1400, txType: 'expense' as const, catId: 'groceries' };
    expect(receiptFiling(payment, { totalCents: 1400, items, lineCats: offOf(items, 2, [0]) }, new Map(), known)?.cats).toEqual([
      { catId: 'groceryCoffee', amountCents: 900 },
      { catId: 'grocerySnacks', amountCents: 500 },
    ]);
  });
});

// a fixed seed: the same receipts on every run and every machine
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function generatedReceipt(next: () => number): { items: ReceiptItem[]; lineCats: Record<string, LineCat> } {
  const cents = (most: number) => 1 + Math.floor(next() * most);
  const items: ReceiptItem[] = Array.from({ length: cents(12) }, (_, at): ReceiptItem => {
    const roll = next();
    if (roll < 0.55) {
      const totalCents = cents(5000);
      // a shop never states more off a line than the line
      return { name: `Product ${at}`, totalCents, ...(next() < 0.2 ? { discountCents: -cents(Math.min(300, totalCents)) } : {}) };
    }
    if (roll < 0.65) return { name: `Fee ${at}`, totalCents: cents(500), kind: 'fee' };
    if (roll < 0.75) return { name: `Deposit ${at}`, totalCents: (next() < 0.3 ? -1 : 1) * cents(150), kind: 'deposit' };
    if (roll < 0.95) return { name: `Discount ${at}`, totalCents: -cents(1500), kind: 'discount' };
    return { name: `Adjustment ${at}`, totalCents: -cents(200), kind: 'adjustment' };
  });
  const lineCats: Record<string, LineCat> = {};
  items.forEach((item, at) => {
    if (item.totalCents >= 0 || next() < 0.3) return;
    const named = items.flatMap((_, line) => (next() < 0.3 ? [line] : []));
    const off = next() < 0.25 ? 'r' : [...named, items.length + 2];
    lineCats[String(at)] = { of: next() < 0.1 ? 'stale' : lineMark(item), s: 'na', off, v: 'c1' };
  });
  return { items, lineCats };
}

describe('discounts over generated receipts', () => {
  const next = seeded(20_261_211);
  const receipts = Array.from({ length: 400 }, () => generatedReceipt(next));
  const own = (item: ReceiptItem) => Math.max(0, item.totalCents + Math.min(0, item.discountCents ?? 0));
  const positive = (items: readonly ReceiptItem[]) => items.filter((item) => item.totalCents > 0);
  const off = (items: readonly ReceiptItem[]) => items.reduce((sum, item) => sum - Math.min(0, item.totalCents), 0);

  it('what was paid is what the lines cost less every discount — never below nothing, never above a line’s own price', () => {
    for (const { items, lineCats } of receipts) {
      const lines = receiptLines(items, lineCats);
      const owed = positive(items).reduce((sum, item) => sum + own(item), 0);
      expect(lines.reduce((sum, line) => sum + line.paidCents, 0)).toBe(owed - Math.min(owed, off(items)));
      for (const line of lines) {
        expect(line.paidCents).toBeGreaterThanOrEqual(0);
        expect(line.paidCents).toBeLessThanOrEqual(own(items[line.index]));
      }
    }
  });

  it('while the products can carry the discounts, deposits and fees keep their whole amount', () => {
    for (const { items, lineCats } of receipts) {
      const goods = positive(items).filter((item) => !item.kind).reduce((sum, item) => sum + own(item), 0);
      if (goods < off(items)) continue;
      for (const line of receiptLines(items, lineCats).filter((at) => items[at.index].kind)) expect(line.paidCents).toBe(line.printedCents);
    }
  });

  it('the receipt balances to its total whenever the discounts fit inside it, and comes out the same every time', () => {
    let balanced = 0;
    for (const { items, lineCats } of receipts) {
      const totalCents = items.reduce((sum, item) => sum + item.totalCents + (item.discountCents ?? 0), 0);
      const balance = receiptBalance({ totalCents, items, lineCats });
      expect(balance.categorised + balance.uncategorised + balance.discounts).toBe(positive(items).reduce((sum, item) => sum + item.totalCents, 0));
      const owed = positive(items).reduce((sum, item) => sum + own(item), 0);
      if (off(items) <= owed) {
        expect(balance.ok).toBe(true);
        balanced += 1;
      }
      expect(receiptLines(structuredClone(items), structuredClone(lineCats))).toEqual(receiptLines(items, lineCats));
    }
    expect(balanced).toBeGreaterThan(200);
  });
});

const customRow = (over: Partial<CategoryRow> & Pick<CategoryRow, 'id'>): CategoryRow => ({
  spaceId: 's1',
  icon: 'tag-outline',
  color: '',
  txType: 'expense',
  sortOrder: 0,
  builtin: 0,
  deleted: 0,
  fieldVersions: {},
  ...over,
});

describe('#724: the categories the reader may answer with', () => {
  const rows = [
    customRow({ id: 'c-craft', name: 'Workshop', isParent: 1 }),
    customRow({ id: 'c-wood', parentId: 'c-craft', name: 'Wood' }),
    customRow({ id: 'c-craft-other', parentId: 'c-craft', name: 'Other', isOther: 1 }),
    customRow({ id: 'c-presents', name: 'Presents', isParent: 1 }),
  ];
  const catalog = buildCatalog(rows, false);
  const offered = new Map(readerCategories(catalog).map((entry) => [entry.id, entry.path.map((cat) => cat.id)]));

  it('the list’s key ignores order and the app’s language, and moves when a category of the person’s is added or renamed', () => {
    const entries = readerCategories(catalog);
    const key = readerListKey(entries);
    expect(readerListKey([...entries].reverse())).toBe(key);
    const translated = entries.map((entry) => ({ ...entry, path: entry.path.map((cat) => (cat.custom ? cat : { ...cat, names: { en: 'Food', nl: 'Eten', tr: 'Yemek' } })) }));
    expect(readerListKey(translated)).toBe(key);

    const renamed = rows.map((row) => (row.id === 'c-wood' ? { ...row, name: 'Timber' } : row));
    expect(readerListKey(readerCategories(buildCatalog(renamed, false)))).not.toBe(key);
    const added = [...rows, customRow({ id: 'c-metal', parentId: 'c-craft', name: 'Metal' })];
    expect(readerListKey(readerCategories(buildCatalog(added, false)))).not.toBe(key);
  });

  it('a main that has subcategories is offered as a whole — its catch-all, under the main’s own name — before its subcategories', () => {
    expect(offered.get('groceries')).toEqual(['grocery']);
    expect(offered.get('groceryMeat')).toEqual(['grocery', 'groceryMeat']);
    expect(offered.get('c-craft-other')).toEqual(['c-craft']);
    expect(offered.get('c-wood')).toEqual(['c-craft', 'c-wood']);
    const ids = [...offered.keys()];
    expect(ids.indexOf('groceries')).toBeLessThan(ids.indexOf('groceryAlcohol'));
    // a main without subcategories is itself; the main's own id is never a second name for its catch-all
    expect(offered.get('c-presents')).toEqual(['c-presents']);
    expect(offered.has('grocery')).toBe(false);
  });

  it('only spending is offered, and never one of munni’s bookkeeping families', () => {
    for (const id of ['salary', 'reimbursed', 'expenseReimburse', 'fundingOut', 'transferOut']) expect(offered.has(id)).toBe(false);
  });
});
