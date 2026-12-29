import { describe, expect, it } from 'vitest';
import type { CategoryRow, LineCat, ReceiptItem } from '@/db/types';
import { buildCatalog } from './catalog';
import {
  leftoverCat,
  lineAmounts,
  linesDisagree,
  linesInPayment,
  picksSpread,
  picksStand,
  receiptBalance,
  receiptFiling,
  receiptLines,
  receiptsFiling,
  reopenedOut,
  suggestedCat,
  unpricedLines,
  suggestedPicks,
  txMoneyOf,
} from './receiptCats';
import type { ReceiptLine } from './receiptCats';
import { NO_LINE_PREFERENCES, linePreferences } from './linePreferences';
import type { LineReading } from './linePreferences';
import { lineMark } from './receiptLineCats';

// the ticket's own receipt: four lines of 110 together, 10 off, 100 paid
const ITEMS: ReceiptItem[] = [
  { name: 'Eggs', totalCents: 3000 },
  { name: 'Ice cream', totalCents: 2500 },
  { name: 'Ben & Jerry', totalCents: 4500 },
  { name: 'Gift card', totalCents: 1000 },
  { name: 'Discount', totalCents: -1000, kind: 'discount' },
];
const known: LineReading = { known: (catId) => catId !== 'gone', preferences: NO_LINE_PREFERENCES };
/** lines with the reader's key on some of them, as a reading keeps them */
const keyed = (items: readonly ReceiptItem[], keys: Record<number, string>): { items: ReceiptItem[]; lineCats: Record<string, LineCat> } => ({
  items: [...items],
  lineCats: Object.fromEntries(Object.entries(keys).map(([line, k]) => [line, { of: lineMark(items[Number(line)]), s: 'cat', k, v: 'c1' }])),
});

describe('receipt lines as categories', () => {
  it('a line that costs money is a line; a discount comes off the others by their size, to the cent', () => {
    const lines = receiptLines(ITEMS);
    expect(lines.map((line) => line.name)).toEqual(['Eggs', 'Ice cream', 'Ben & Jerry', 'Gift card']);
    expect(lines.map((line) => line.printedCents)).toEqual([3000, 2500, 4500, 1000]);
    expect(lines.map((line) => line.paidCents)).toEqual([2727, 2273, 4091, 909]);
    expect(lines.reduce((sum, line) => sum + line.paidCents, 0)).toBe(10_000);
    // the index is the line's place among ALL items, discount lines included
    expect(receiptLines([{ name: 'Off', totalCents: -50, kind: 'discount' }, { name: 'Milk', totalCents: 150 }])).toEqual([
      { index: 1, name: 'Milk', printedCents: 150, ownCents: 150, paidCents: 100 },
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

  it('a line’s suggestion is the reader’s answer for that line of this receipt, where the space’s catalogue holds the key', () => {
    // a new scan of eggs the space once filed under Breakfast: its own reading says Groceries, and that is what it suggests
    const receipt = keyed(ITEMS, { 0: 'groceries', 1: 'gone', 2: 'snacks' });
    expect(suggestedCat(receipt, 0, known)).toBe('groceries');
    expect(suggestedCat(receipt, 2, known)).toBe('snacks');
    expect(suggestedCat(receipt, 1, known)).toBeUndefined();
    expect(suggestedCat(receipt, 3, known)).toBeUndefined();
    // "none fits" is no suggestion, nor an answer said for the line before the shop changed it
    expect(suggestedCat({ items: ITEMS, lineCats: answer(ITEMS, 3, { s: 'none' }) }, 3, known)).toBeUndefined();
    expect(suggestedCat({ ...receipt, items: ITEMS.map((item, index) => (index === 0 ? { ...item, totalCents: 2999 } : item)) }, 0, known)).toBeUndefined();
  });

  it('what a person of the space corrected such a line to comes before the reader’s answer, in that shop, while the space has the category', () => {
    const receipt = { merchant: 'Corner Shop', ...keyed(ITEMS, { 0: 'groceries', 2: 'snacks' }) };
    const corrected = (catId: string): LineReading => ({
      ...known,
      preferences: linePreferences([{ id: 'p', spaceId: 's', shop: 'corner shop', item: ITEMS[0].name.toUpperCase(), catId, deleted: 0, fieldVersions: {} }]),
    });
    expect(suggestedCat(receipt, 0, corrected('breakfast'))).toBe('breakfast');
    expect(suggestedCat({ ...receipt, lineCats: answer(ITEMS, 0, { s: 'none' }) }, 0, corrected('breakfast'))).toBe('breakfast');
    expect(suggestedCat(receipt, 2, corrected('breakfast'))).toBe('snacks');
    expect(suggestedCat(receipt, 0, corrected('gone'))).toBe('groceries');
    expect(suggestedCat({ ...receipt, merchant: 'Elsewhere' }, 0, corrected('breakfast'))).toBe('groceries');
    expect(suggestedPicks(receipt, corrected('breakfast')).map((pick) => pick.catId)).toEqual(['breakfast', 'snacks']);
  });

  it('the suggestions as picks: every line with a category, at what was paid for it', () => {
    expect(suggestedPicks(keyed(ITEMS, { 0: 'groceries', 2: 'snacks' }), known)).toEqual([
      { line: 0, catId: 'groceries', amountCents: 2727 },
      { line: 2, catId: 'snacks', amountCents: 4091 },
    ]);
    expect(suggestedPicks({}, known)).toEqual([]);
  });

  it('#710: a fee the reader gave a category (a service charge) is a pick like any line; a fee without one stays with the rest', () => {
    const bill: ReceiptItem[] = [
      { name: 'Set menu', totalCents: 4400 },
      { name: 'Service charge 12.5%', totalCents: 550, kind: 'fee' },
      { name: 'Bag', totalCents: 25, kind: 'fee' },
    ];
    expect(suggestedPicks(keyed(bill, { 0: 'restaurants', 1: 'tips' }), known)).toEqual([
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
    const payment = { amountCents: -10_000, txType: 'expense' as const, catId: 'groceries' };
    const receipt = { totalCents: 10_000, ...keyed(ITEMS, { 0: 'breakfast', 2: 'sweets' }) };
    const { items } = receipt;
    expect(receiptFiling(payment, receipt, known)).toEqual({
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

    expect(receiptFiling(payment, { ...receipt, totalCents: 9990, items }, known)).toBeNull();
    expect(receiptFiling(payment, null, known)).toBeNull();
    expect(receiptFiling({ ...payment, amountCents: 10_000 }, receipt, known)).toBeNull();
    expect(receiptFiling({ ...payment, txType: 'transfer' }, receipt, known)).toBeNull();
    expect(receiptFiling({ ...payment, splits: [{ catId: 'groceries', amountCents: 10_000 }] }, receipt, known)).toBeNull();
    expect(receiptFiling({ ...payment, cats: [{ catId: 'reimbursed', amountCents: 7500 }] }, receipt, known)).toBeNull();
    expect(receiptFiling({ ...payment, linkedAccountId: 'savings' }, receipt, known)).toBeNull();
    expect(receiptFiling(payment, { totalCents: 10_000, items: ITEMS }, known)).toBeNull();
    expect(receiptFiling({ ...payment, catId: undefined }, receipt, known)).toBeNull();
    expect(receiptFiling(payment, { totalCents: 10_000, ...keyed([{ name: 'Eggs', totalCents: 12_000 }], { 0: 'breakfast' }) }, known)).toBeNull();
    const all = { totalCents: 10_000, ...keyed([{ name: 'Eggs', totalCents: 10_000 }], { 0: 'breakfast' }) };
    expect(receiptFiling({ ...payment, catId: undefined }, all, known)?.cats).toEqual([{ catId: 'breakfast', amountCents: 10_000 }]);
    expect(receiptFiling({ ...payment, catId: 'breakfast' }, all, known)).toBeNull();
  });

  it('#806: the receipts of one payment that together state its amount file it by all their lines, the picks kept per receipt', () => {
    const payment = { amountCents: -10_000, currency: 'EUR', txType: 'expense' as const, catId: 'groceries' };
    const first = { totalCents: 4000, ...keyed([{ name: 'Made-up lamp', totalCents: 4000 }], { 0: 'sweets' }) };
    const second = { totalCents: 6000, ...keyed([{ name: 'Made-up mug', totalCents: 2500 }, { name: 'Made-up pen', totalCents: 3500 }], { 1: 'breakfast' }) };
    expect(receiptsFiling(payment, [first, second], known)).toEqual({
      cats: [
        { catId: 'sweets', amountCents: 4000 },
        { catId: 'breakfast', amountCents: 3500 },
        { catId: 'groceries', amountCents: 2500 },
      ],
      picks: [[{ line: 0, catId: 'sweets', amountCents: 4000 }], [{ line: 1, catId: 'breakfast', amountCents: 3500 }]],
    });
    // together they must state the amount to the cent, each in the payment's own currency with its total known
    expect(receiptsFiling(payment, [first, { ...second, totalCents: 5999 }], known)).toBeNull();
    expect(receiptsFiling(payment, [first, { ...second, currency: 'GBP', date: '2026-07-01' }], known)).toBeNull();
    expect(receiptsFiling(payment, [first, { ...second, totalCents: null }], known)).toBeNull();
    expect(receiptsFiling(payment, [], known)).toBeNull();
    // one receipt is filed as it always was
    expect(receiptsFiling(payment, [{ ...second, totalCents: 10_000 }], known)?.picks).toEqual([[{ line: 1, catId: 'breakfast', amountCents: 3500 }]]);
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
    const lines = keyed([{ name: 'Tea', totalCents: 1000 }, { name: 'Scones', totalCents: 1000 }], { 0: 'coffee', 1: 'sweets' });
    // £20.00 is €24.00 by the rate; the card was charged €24.70
    const receipt = { totalCents: 2000, ...lines, currency: 'GBP', date: '2026-11-12' };
    const payment = { amountCents: -2470, currency: 'EUR', txType: 'expense' as const, catId: 'groceries' };
    const filed = receiptFiling(payment, receipt, known, pound);
    expect(filed?.cats).toEqual([
      { catId: 'coffee', amountCents: 1235 },
      { catId: 'sweets', amountCents: 1235 },
    ]);
    expect(filed?.picks.reduce((sum, pick) => sum + pick.amountCents, 0)).toBe(2470);
    expect(receiptFiling(payment, receipt, known)).toBeNull();
    expect(receiptFiling({ ...payment, amountCents: -2600 }, receipt, known, pound)).toBeNull();
    // the bare number is no reason
    expect(receiptFiling({ ...payment, amountCents: -2000 }, receipt, known, pound)).toBeNull();
    expect(receiptFiling(payment, { ...receipt, date: undefined }, known, pound)).toBeNull();
    // a receipt without a currency is the payment's own, as ever
    expect(receiptFiling({ ...payment, amountCents: -2000 }, { totalCents: 2000, ...lines }, known)?.cats).toHaveLength(2);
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
});

describe('#797: figures a receipt does not state', () => {
  const LINES: ReceiptItem[] = [
    { name: 'Made-up bread', totalCents: 300 },
    { name: 'Made-up cheese', totalCents: null },
    { name: 'Made-up jam', totalCents: 450, sure: 'est' },
    { name: 'Made-up coupon', totalCents: null, kind: 'discount' },
    { name: 'Made-up promo', totalCents: -50, kind: 'discount' },
  ];

  it('a line without a price stays out of the lines that carry money; a worked-out price counts as any other; a discount of no known size takes nothing off', () => {
    const lines = receiptLines(LINES);
    expect(lines.map((line) => line.index)).toEqual([0, 2]);
    expect(lines.map((line) => line.paidCents)).toEqual([280, 420]);
  });

  it('the lines’ sum counts what is known, never a missing price as 0, and adds up to nothing when the total is not known', () => {
    expect(receiptBalance({ totalCents: 700, items: LINES }).sum).toBe(700);
    expect(receiptBalance({ totalCents: null, items: LINES })).toMatchObject({ sum: 700, ok: false });
  });

  it('no "lines do not add up" note for a total worked out or not known, or for lines with a price missing', () => {
    const stated: ReceiptItem[] = [{ name: 'Made-up tea', totalCents: 500 }];
    expect(linesDisagree({ reconciled: false, totalCents: 900, items: stated })).toBe(true);
    expect(linesDisagree({ reconciled: false, totalCents: 900, totalSure: 'est', items: stated })).toBe(false);
    expect(linesDisagree({ reconciled: false, totalCents: null, items: stated })).toBe(false);
    expect(linesDisagree({ reconciled: false, totalCents: 900, items: [...stated, { name: 'Made-up mug', totalCents: null }] })).toBe(false);
  });

  it('a receipt whose total is not known files no payment by itself; an estimated one files it as a stated one', () => {
    const { items, lineCats } = keyed([{ name: 'Made-up tea', totalCents: 500 }, { name: 'Made-up mug', totalCents: null }], { 0: 'groceryCoffee' });
    const payment = { amountCents: -500, txType: 'expense' as const, catId: 'groceries' };
    expect(receiptFiling(payment, { totalCents: null, items, lineCats }, known)).toBeNull();
    expect(receiptFiling({ ...payment, amountCents: -900 }, { totalCents: null, items, lineCats }, known)).toBeNull();
    expect(receiptFiling(payment, { totalCents: 500, items, lineCats }, known)?.cats).toEqual([{ catId: 'groceryCoffee', amountCents: 500 }]);
  });

  it('a line without a price is offered by its name to take a typed amount; a discount of no known size is not; a pick on it stands', () => {
    expect(unpricedLines(LINES)).toEqual([{ index: 1, name: 'Made-up cheese' }]);
    // a line that came without the field at all is one without its price
    const bare = [{ name: 'Made-up salt' } as ReceiptItem, { name: 'Made-up oil', totalCents: 500 }];
    expect(unpricedLines(bare)).toEqual([{ index: 0, name: 'Made-up salt' }]);
    expect(receiptLines(bare).map((line) => line.index)).toEqual([1]);
    const picks = [{ line: 1, catId: 'groceryCheese', amountCents: 400 }];
    expect(picksStand(picks, LINES, new Map([['groceryCheese', 400]]))).toBe(true);
    expect(picksStand([{ line: 3, catId: 'groceryCheese', amountCents: 400 }], LINES, new Map([['groceryCheese', 400]]))).toBe(false);
  });

  it('in another currency with no total the lines carry over in proportion to themselves', () => {
    const lines = receiptLines([{ name: 'Made-up scone', totalCents: 300 }, { name: 'Made-up tea', totalCents: 100 }]);
    expect(linesInPayment(lines, null, 480).map((line) => line.paidCents)).toEqual([360, 120]);
  });
});

/** lines as the receipt has them after its discounts, one per amount, top to bottom */
const lineOf = (cents: number, index: number, name = `Line ${index}`): ReceiptLine => ({ index, name, printedCents: cents, ownCents: cents, paidCents: cents });
const fitted = (paid: readonly number[], netCents: number, settledCents = 0, out: ReadonlySet<number> | null = null) =>
  lineAmounts(
    paid.map((cents, index) => lineOf(cents, index)),
    netCents,
    settledCents,
    out,
  );
const centsOf = (fit: { lines: readonly { cents: number }[] }) => fit.lines.map((line) => line.cents);
const marked = (fit: ReturnType<typeof fitted>, mark: 'lowered' | 'scratched') => fit.lines.flatMap((line) => (line[mark] ? [line.index] : []));
const total = (cents: readonly number[]) => cents.reduce((sum, each) => sum + each, 0);

describe('#718: what a line files, and where the rest goes', () => {
  it('a payment that holds more than the receipt leaves every line its own amount', () => {
    const fit = fitted([500, 200, 300], 1200);
    expect(centsOf(fit)).toEqual([500, 200, 300]);
    expect(fit.overCents).toBe(0);
    expect(fit.over).toBe(false);
    expect(fit.note).toBe('fits');
    expect(marked(fit, 'lowered')).toEqual([]);
    expect(marked(fit, 'scratched')).toEqual([]);
  });

  it('half of the payment paid back: every line files its half, to the cent', () => {
    const fit = fitted([600, 400], 500, 500);
    expect(centsOf(fit)).toEqual([300, 200]);
    expect(fit.overCents).toBe(0);
    expect(marked(fit, 'lowered')).toEqual([0, 1]);
    // cents that do not halve still add up to what is yours
    expect(total(centsOf(fitted([333, 333, 334], 500, 500)))).toBe(500);
    // a receipt short of the payment: the lines file their share and leave the rest's share open
    expect(centsOf(fitted([600, 300], 500, 500))).toEqual([300, 150]);
  });
});

describe('#808: which lines of a receipt a smaller payment was for', () => {
  it('one line that is exactly the payment is certain: it files its amount and every other line is left out', () => {
    const fit = fitted([500, 200, 300], 300);
    expect(fit.note).toBe('certain');
    expect(fit.over).toBe(true);
    expect(fit.overCents).toBe(700);
    expect(centsOf(fit)).toEqual([0, 0, 300]);
    expect(marked(fit, 'scratched')).toEqual([0, 1]);
    expect(marked(fit, 'lowered')).toEqual([]);
  });

  it('two cheaper lines of nine that add up to the payment are the only ones in it', () => {
    const fit = fitted([1299, 2499, 899, 349, 4999, 1599, 749, 2199, 3499], 1248);
    expect(fit.note).toBe('certain');
    expect(centsOf(fit)).toEqual([0, 0, 899, 349, 0, 0, 0, 0, 0]);
    expect(marked(fit, 'scratched')).toEqual([0, 1, 4, 5, 6, 7, 8]);
  });

  it('one of two pieces of a line can ship alone: it files that piece, lowered, beside the other line it came with', () => {
    const lines = receiptLines([
      { name: 'Made-up socks', qty: 2, totalCents: 1000 },
      { name: 'Made-up cap', totalCents: 700 },
      { name: 'Made-up scarf', totalCents: 450 },
    ]);
    expect(lines[0].pieces).toBe(2);
    const fit = lineAmounts(lines, 950, 0, null);
    expect(fit.note).toBe('certain');
    expect(centsOf(fit)).toEqual([500, 0, 450]);
    expect(marked(fit, 'lowered')).toEqual([0]);
    expect(marked(fit, 'scratched')).toEqual([1]);
    // weighed goods, or a count whose price does not divide, ship whole
    expect(receiptLines([{ name: 'Made-up cheese', qty: 2, unit: 'kg', totalCents: 1000 }])[0].pieces).toBeUndefined();
    expect(lineAmounts(receiptLines([{ name: 'Made-up pens', qty: 3, totalCents: 1000 }, { name: 'Made-up ink', totalCents: 200 }]), 533, 0, null).note).toBe('unclear');
  });

  describe('a receipt-wide discount, read three ways', () => {
    // 12.50 + 7.30 + 4.10 with 2.39 off the whole receipt: paid 11.25, 6.57 and 3.69
    const items: ReceiptItem[] = [
      { name: 'Made-up lamp', totalCents: 1250 },
      { name: 'Made-up mug', totalCents: 730 },
      { name: 'Made-up pen', totalCents: 410 },
      { name: 'Made-up voucher', totalCents: -239, kind: 'discount' },
    ];
    const lines = receiptLines(items);

    it('the lines at their own price add up to the payment: the discount came off another payment', () => {
      expect(lines.map((line) => [line.ownCents, line.paidCents])).toEqual([[1250, 1125], [730, 657], [410, 369]]);
      const fit = lineAmounts(lines, 1660, 0, null);
      expect(fit.note).toBe('certain');
      expect(centsOf(fit)).toEqual([1250, 0, 410]);
      expect(marked(fit, 'scratched')).toEqual([1]);
    });

    it('their own prices add up to the payment plus the whole discount: it all came off this payment, the lines carrying it by their size', () => {
      const fit = lineAmounts(lines, 1741, 0, null);
      expect(fit.note).toBe('certain');
      expect(centsOf(fit)).toEqual([1099, 642, 0]);
      expect(total(centsOf(fit))).toBe(1741);
      expect(marked(fit, 'lowered')).toEqual([0, 1]);
    });

    it('the lines after the discount spread over every product add up to the payment', () => {
      const fit = lineAmounts(lines, 1494, 0, null);
      expect(fit.note).toBe('certain');
      expect(centsOf(fit)).toEqual([1125, 0, 369]);
    });
  });

  it('two different answers leave it unclear: no line is struck and every line counts for its share', () => {
    const fit = fitted([500, 300, 200], 500);
    expect(fit.note).toBe('unclear');
    expect(fit.overCents).toBe(500);
    expect(centsOf(fit)).toEqual([250, 150, 100]);
    expect(marked(fit, 'scratched')).toEqual([]);
    expect(marked(fit, 'lowered')).toEqual([0, 1, 2]);
  });

  it('no answer at all is unclear too: the shares add up to the payment to the cent', () => {
    const fit = fitted([1001, 702, 333], 1000);
    expect(fit.note).toBe('unclear');
    expect(marked(fit, 'scratched')).toEqual([]);
    expect(total(centsOf(fit))).toBe(1000);
  });

  it('two identical lines are one answer, the upper one taken; two products at the same price are two', () => {
    const same = lineAmounts([lineOf(250, 0, 'Made-up yoghurt'), lineOf(250, 1, 'Made-up yoghurt'), lineOf(600, 2, 'Made-up cheese')], 850, 0, null);
    expect(same.note).toBe('certain');
    expect(centsOf(same)).toEqual([250, 0, 600]);
    expect(marked(same, 'scratched')).toEqual([1]);
    const byProduct = lineAmounts([{ ...lineOf(250, 0, 'Yoghurt'), productId: 'p1' }, { ...lineOf(250, 1, 'Yoghurt 500 g'), productId: 'p1' }, lineOf(600, 2)], 850, 0, null);
    expect(byProduct.note).toBe('certain');
    const different = lineAmounts([lineOf(250, 0, 'Made-up apple'), lineOf(250, 1, 'Made-up pear'), lineOf(600, 2, 'Made-up cheese')], 850, 0, null);
    expect(different.note).toBe('unclear');
  });

  it('a line free on the receipt is never part of the search and never struck', () => {
    const fit = fitted([0, 200, 300], 300);
    expect(fit.note).toBe('certain');
    expect(fit.lines[0]).toEqual({ index: 0, cents: 0, lowered: false, scratched: false });
    expect(marked(fit, 'scratched')).toEqual([1]);
  });

  it('the person’s word: the lines left in file their full amounts when they fit, else each its share', () => {
    const fits = fitted([500, 300, 200], 500, 0, new Set([0]));
    expect(fits.note).toBe('chosen');
    expect(fits.over).toBe(true);
    expect(fits.overCents).toBe(0);
    expect(centsOf(fits)).toEqual([0, 300, 200]);
    expect(marked(fits, 'scratched')).toEqual([0]);

    const over = fitted([500, 300, 200], 500, 0, new Set([2]));
    expect(over.note).toBe('chosen');
    expect(over.overCents).toBe(300);
    expect(centsOf(over)).toEqual([313, 187, 0]);
    expect(marked(over, 'scratched')).toEqual([2]);

    // every line put back: all of them count for their share, none struck
    const back = fitted([500, 300, 200], 500, 0, new Set());
    expect(centsOf(back)).toEqual([250, 150, 100]);
    expect(marked(back, 'scratched')).toEqual([]);
  });

  it('money paid back: the search is against the whole payment, then every line keeps its share of what is yours', () => {
    const fit = fitted([600, 400, 200], 500, 500);
    expect(fit.note).toBe('certain');
    expect(fit.overCents).toBe(200);
    expect(centsOf(fit)).toEqual([300, 200, 0]);
    expect(marked(fit, 'scratched')).toEqual([2]);
    expect(marked(fit, 'lowered')).toEqual([0, 1]);
  });

  it('prices that are a whole multiple of 32 minor units are found like any other: the search moves by whole words there', () => {
    const fit = fitted([320, 640, 1280], 960);
    expect(fit.note).toBe('certain');
    expect(centsOf(fit)).toEqual([320, 640, 0]);
    expect(marked(fit, 'scratched')).toEqual([2]);
  });

  it('a long receipt is searched to the end; one beyond the search’s bounds is never read as certain', () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    const paid = Array.from({ length: 80 }, () => 150 + (next() % 9_000));
    const fit = fitted(paid, 250_000);
    expect(fit.lines).toHaveLength(80);
    expect(['certain', 'unclear']).toContain(fit.note);
    expect(total(centsOf(fit))).toBe(250_000);

    const large = fitted([700_000, 500_000], 700_000);
    expect(large.note).toBe('unclear');
    expect(marked(large, 'scratched')).toEqual([]);
  });

  it('reopened on stored picks munni’s reading still gives, nothing is taken out; on picks the person changed, the lines without one are out', () => {
    const lines = [lineOf(500, 0), lineOf(300, 1), lineOf(200, 2)];
    const read = lineAmounts([lineOf(500, 0), lineOf(200, 1), lineOf(300, 2)], 300, 0, null);
    expect(reopenedOut([lineOf(500, 0), lineOf(200, 1), lineOf(300, 2)], [{ line: 2, catId: 'groceries', amountCents: 300 }], read)).toBeNull();
    const unclear = lineAmounts(lines, 500, 0, null);
    expect(reopenedOut(lines, [{ line: 0, catId: 'groceries', amountCents: 250 }], unclear)).toBeNull();
    expect(reopenedOut(lines, [{ line: 1, catId: 'groceries', amountCents: 300 }], unclear)).toEqual(new Set([0, 2]));
    // a receipt that fits the payment has nothing to take out
    expect(reopenedOut(lines, [{ line: 1, catId: 'groceries', amountCents: 300 }], lineAmounts(lines, 1000, 0, null))).toBeNull();
  });
});

describe('#718: where the rest goes', () => {
  const row = (id: string, fields: Partial<CategoryRow>): CategoryRow => ({
    id,
    spaceId: 'home',
    name: id,
    icon: 'tag-outline',
    color: '',
    txType: 'expense',
    sortOrder: 0,
    builtin: 0,
    fieldVersions: {},
    deleted: 0,
    ...fields,
  });
  const catalog = buildCatalog(
    [
      row('garden', { isParent: 1 }),
      row('gardenPlants', { parentId: 'garden' }),
      row('workshop', { isParent: 1 }),
      row('workshopTools', { parentId: 'workshop' }),
      row('workshopRest', { parentId: 'workshop', isOther: 1 }),
    ],
    false,
  );
  const restOf = (...catIds: string[]) => leftoverCat(catIds.map((catId) => ({ catId })), catalog);

  it('the rest joins the Other of the one main every filed line belongs to', () => {
    expect(restOf('groceryVegetables', 'groceryDairy')).toBe('groceries');
    expect(restOf('sweets', 'coffee', 'sweets')).toBe('consumptionOther');
    // a line filed under the main itself counts as that main, and so does one under its Other
    expect(restOf('grocery', 'groceryMeat')).toBe('groceries');
    expect(restOf('groceries')).toBe('groceries');
    expect(restOf('workshopTools')).toBe('workshopRest');
  });

  it('lines of two mains, a main without an Other, or no filed line at all leave the rest Uncategorized', () => {
    expect(restOf('groceryDairy', 'coffee')).toBe('uncategorized');
    expect(restOf('gardenPlants')).toBe('uncategorized');
    expect(restOf('garden')).toBe('uncategorized');
    expect(restOf()).toBe('uncategorized');
    expect(restOf('gone')).toBe('uncategorized');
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
    const items: ReceiptItem[] = [...COFFEE];
    const lineCats = { ...keyed(items, { 0: 'groceryCoffee', 1: 'grocerySnacks' }).lineCats, ...offOf(items, 2, [0]) };
    const payment = { amountCents: -1400, txType: 'expense' as const, catId: 'groceries' };
    expect(receiptFiling(payment, { totalCents: 1400, items, lineCats }, known)?.cats).toEqual([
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

type PricedLine = ReceiptItem & { totalCents: number };

function generatedReceipt(next: () => number): { items: PricedLine[]; lineCats: Record<string, LineCat> } {
  const cents = (most: number) => 1 + Math.floor(next() * most);
  const items: PricedLine[] = Array.from({ length: cents(12) }, (_, at): PricedLine => {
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
  const own = (item: PricedLine) => Math.max(0, item.totalCents + Math.min(0, item.discountCents ?? 0));
  const positive = (items: readonly PricedLine[]) => items.filter((item) => item.totalCents > 0);
  const off = (items: readonly PricedLine[]) => items.reduce((sum, item) => sum - Math.min(0, item.totalCents), 0);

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
