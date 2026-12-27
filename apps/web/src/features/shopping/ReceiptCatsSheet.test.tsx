// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LineCat, ReceiptItem, ReceiptPick } from '@/db/types';
import { lineMark } from '@/domain/receiptLineCats';
import { renderWithData } from '@/test/harness';
import { ReceiptCatsSheet } from './ReceiptCatsSheet';

// the picker is its own feature (and wants a router): here it only has to hand a category back
const picker = vi.hoisted(() => ({ next: 'groceries' }));
vi.mock('@/features/categories/CategoryPicker', () => ({
  CategoryPicker: ({ open, onPick }: { open: boolean; onPick: (catId: string) => void }) =>
    open ? <button data-testid="picker-pick" onClick={() => onPick(picker.next)} /> : null,
}));

// the ticket's own receipt: four lines of 110 together, 10 off, 100 paid
const ITEMS: ReceiptItem[] = [
  { name: 'Eggs', totalCents: 3000 },
  { name: 'Ice cream', totalCents: 2500 },
  { name: 'Ben & Jerry', totalCents: 4500 },
  { name: 'Gift card', totalCents: 1000 },
  { name: 'Discount', totalCents: -1000, kind: 'discount' },
];

const text = (testId: string) => screen.getByTestId(testId).textContent ?? '';

type SheetProps = Parameters<typeof ReceiptCatsSheet>[0];
/** one receipt's part of the sheet, as most of these tests hand it */
interface OneReceipt {
  items?: ReceiptItem[];
  lineCats?: Record<string, LineCat>;
  receiptCents?: number | null;
  initial?: ReceiptPick[];
  suggestions?: Map<number, string>;
}

function open(props: Partial<Omit<SheetProps, 'receipts' | 'onApply'>> & OneReceipt = {}) {
  const onApply = vi.fn<(picks: ReceiptPick[]) => void>();
  const { items = ITEMS, lineCats, receiptCents, initial = [], suggestions = new Map(), ...rest } = props;
  renderWithData(
    <ReceiptCatsSheet
      open
      onOpenChange={() => undefined}
      receipts={[{ key: 'r1', items, lineCats, receiptCents, initial, suggestions }]}
      currency="EUR"
      netCents={10_000}
      onApply={(groups) => onApply(groups[0]?.picks ?? [])}
      {...rest}
    />,
  );
  return onApply;
}

describe('categorise by receipt', () => {
  beforeEach(() => {
    localStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    picker.next = 'groceries';
  });
  afterEach(cleanup);

  it('a discount the reader tied to one product comes off that product alone: the coffee stands for €9, the tea keeps its €5', async () => {
    const items: ReceiptItem[] = [
      { name: 'Coffee beans', totalCents: 1000 },
      { name: 'Tea', totalCents: 500 },
      { name: 'Coffee bonus', totalCents: -100, kind: 'discount' },
    ];
    open({ items, netCents: 1400, lineCats: { '2': { of: lineMark(items[2]), s: 'na', off: [0], v: 'c1' } } });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-amount-0')).toContain('9.00');
    expect(text('receiptcats-amount-1')).toContain('5.00');

    // nobody said where it belongs: it comes off both by their size
    cleanup();
    open({ items, netCents: 1400 });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-amount-0')).toContain('9.33');
    expect(text('receiptcats-amount-1')).toContain('4.67');
  });

  it('ticked lines take a category and stand for what was paid after the discount; the count of what is left follows; apply hands the picks over', async () => {
    const onApply = open();
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.queryByTestId('receiptcats-line-4')).toBeNull();
    expect(text('receiptcats-amount-0')).toContain('27.27');
    expect(text('receiptcats-net')).toContain('100.00');
    expect(text('receiptcats-left')).toBe('€100.00 left');
    expect(screen.getByTestId('receiptcats-left').getAttribute('data-state')).toBe('open');
    expect((screen.getByTestId('receiptcats-apply') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('receiptcats-hint')).toBeTruthy();
    // where the rest goes depends on the lines filed: before any, it is not said
    expect(screen.queryByTestId('receiptcats-rest')).toBeNull();
    expect(text('receiptcats-nocat-0')).toBe('No category yet');

    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    fireEvent.click(screen.getByTestId('receiptcats-tick-1'));
    expect(text('receiptcats-count')).toBe('2 of 4 selected');
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));

    expect(text('receiptcats-cat-0')).toBe('Groceries');
    expect(text('receiptcats-cat-1')).toBe('Groceries');
    expect(text('receiptcats-count')).toBe('0 of 4 selected');
    expect(text('receiptcats-placed')).toMatch(/€[1-9]/);
    expect(text('receiptcats-placed')).toContain('50.00');
    expect(text('receiptcats-left')).toBe('€50.00 left');
    // the lines share one main: the rest joins its Other, which reads as the main (#711)
    expect(screen.getByTestId('receiptcats-rest').getAttribute('data-cat')).toBe('groceries');
    expect(text('receiptcats-rest')).toBe('What is left goes under Groceries.');

    // a line of another main: the rest is the person's to say on the transaction
    fireEvent.click(screen.getByTestId('receiptcats-tick-2'));
    picker.next = 'sweets';
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(screen.getByTestId('receiptcats-rest').getAttribute('data-cat')).toBe('uncategorized');
    expect(text('receiptcats-rest')).toBe('What is left goes under Uncategorized — give it a category on the transaction afterwards.');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([
      { line: 0, catId: 'groceries', amountCents: 2727 },
      { line: 1, catId: 'groceries', amountCents: 2273 },
      { line: 2, catId: 'sweets', amountCents: 4091 },
    ]);
  });

  it('#718: the bar above the lines changes them and the footer only ever applies, carrying what the lines place', async () => {
    const onApply = open();
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-rule')).toContain('only when you apply');
    const change = () => screen.getByTestId('receiptcats-categorise') as HTMLButtonElement;
    expect(change().textContent).toBe('Change category');
    expect(change().disabled).toBe(true);
    expect(text('receiptcats-count')).toBe('0 of 4 selected');
    expect(text('receiptcats-apply')).toContain('Apply to transaction · ');

    // the line's name ticks it as its box does; the footer stays Apply with lines ticked
    fireEvent.click(screen.getByTestId('receiptcats-name-2'));
    expect((screen.getByTestId('receiptcats-tick-2') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('receiptcats-line-2').getAttribute('data-ticked')).toBe('true');
    expect(change().disabled).toBe(false);
    expect(text('receiptcats-apply')).toContain('Apply to transaction');
    fireEvent.click(screen.getByTestId('receiptcats-name-2'));
    expect((screen.getByTestId('receiptcats-tick-2') as HTMLInputElement).checked).toBe(false);
    expect(change().disabled).toBe(true);

    fireEvent.click(screen.getByTestId('receiptcats-select-all'));
    expect(text('receiptcats-count')).toBe('4 of 4 selected');
    expect(text('receiptcats-select-all')).toBe('Clear selection');
    fireEvent.click(change());
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(text('receiptcats-count')).toBe('0 of 4 selected');
    expect(text('receiptcats-select-all')).toBe('Select all');
    expect(text('receiptcats-left')).toBe('Fully categorised');
    expect(text('receiptcats-placed')).toMatch(/€[1-9]/);
    expect(text('receiptcats-apply')).toBe(`Apply to transaction · ${text('receiptcats-placed')}`);
    expect(text('receiptcats-placed')).toContain('100.00');
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('receiptcats-select-all'));
    fireEvent.click(screen.getByTestId('receiptcats-select-all'));
    expect(text('receiptcats-count')).toBe('0 of 4 selected');
    // a filed line's category ticks it too
    fireEvent.click(screen.getByTestId('receiptcats-cat-1'));
    expect((screen.getByTestId('receiptcats-tick-1') as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].reduce((sum, pick) => sum + pick.amountCents, 0)).toBe(10_000);
  });

  it('#808: lines that are certainly the payment stand; the others are struck through, filing nothing, their ticks still there to put them back', async () => {
    // the two ice creams, after the discount, are exactly the €63.64 paid
    const onApply = open({ netCents: 6364, suggestions: new Map([[0, 'groceries']]) });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-fit')).toBe('The receipt adds up to €36.36 more than the transaction. Only these lines add up to it exactly, so the others are left out.');
    expect(screen.getByTestId('receiptcats-fit').getAttribute('data-note')).toBe('certain');
    for (const index of [0, 3]) {
      expect(screen.getByTestId(`receiptcats-line-${index}`).getAttribute('data-scratched')).toBe('true');
      expect((screen.getByTestId(`receiptcats-tick-${index}`) as HTMLInputElement).disabled).toBe(false);
    }
    expect(screen.getByTestId('receiptcats-amount-0').tagName).toBe('S');
    expect(text('receiptcats-amount-1')).toBe('€22.73');
    expect(text('receiptcats-amount-2')).toBe('€40.91');
    expect(screen.getByTestId('receiptcats-line-1').getAttribute('data-scratched')).toBeNull();
    // a struck line files nothing, so its suggestion is not on offer
    expect(screen.queryByTestId('receiptcats-suggest-0')).toBeNull();

    fireEvent.click(screen.getByTestId('receiptcats-select-all'));
    expect(text('receiptcats-count')).toBe('4 of 4 selected');
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(text('receiptcats-placed')).toBe('€63.64');
    expect(text('receiptcats-left')).toBe('Fully categorised');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([
      { line: 1, catId: 'groceries', amountCents: 2273 },
      { line: 2, catId: 'groceries', amountCents: 4091 },
    ]);
  });

  it('#808: a line counted for fewer of its pieces is no line left out, and the note says lines and pieces', async () => {
    // three sodas at €4 and a bread at €5 on the receipt, €13 paid: two sodas and the bread, and no other choice
    open({
      items: [
        { name: 'Soda', qty: 3, unitCents: 400, totalCents: 1200 },
        { name: 'Bread', totalCents: 500 },
      ],
      netCents: 1300,
    });
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.getByTestId('receiptcats-fit').getAttribute('data-note')).toBe('certain');
    expect(screen.getByTestId('receiptcats-line-0').getAttribute('data-lowered')).toBe('true');
    for (const index of [0, 1]) expect(screen.getByTestId(`receiptcats-line-${index}`).getAttribute('data-scratched')).toBeNull();
    expect(text('receiptcats-fit')).toBe(
      'The receipt adds up to €4.00 more than the transaction. Only this choice of lines and pieces adds up to it exactly, so the rest is left out.',
    );
  });

  it('#808: when munni cannot tell which lines were paid, nothing is struck and every line counts for its share', async () => {
    // €50.00 is the eggs and one ice cream after the discount, or the other ice cream and the gift card
    open({ netCents: 5000 });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-fit')).toBe(
      'The receipt adds up to €50.00 more than the transaction, and munni cannot tell which lines it paid for. Every line counts for its share until you take out the lines that were not in this payment.',
    );
    expect(screen.getByTestId('receiptcats-fit').getAttribute('data-note')).toBe('unclear');
    expect(screen.queryByTestId('receiptcats-line-0')?.getAttribute('data-scratched')).toBeNull();
    expect(screen.getByTestId('receiptcats-lines').querySelectorAll('[data-scratched]')).toHaveLength(0);
    expect(text('receiptcats-amount-0')).toBe('€13.64');
    expect(text('receiptcats-was-0')).toBe('€27.27');
    expect(text('receiptcats-amount-3')).toBe('€4.54');
  });

  it('#808: ticked lines are taken out of the payment and put back through the bar; Apply files what the sheet shows', async () => {
    const onApply = open({ netCents: 5000 });
    await screen.findByTestId('receiptcats-sheet');
    const takeOut = () => screen.getByTestId('receiptcats-take-out') as HTMLButtonElement;
    expect(takeOut().textContent).toBe('Not in this payment');
    expect(takeOut().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    fireEvent.click(screen.getByTestId('receiptcats-tick-1'));
    fireEvent.click(takeOut());
    expect(screen.getByTestId('receiptcats-line-0').getAttribute('data-scratched')).toBe('true');
    expect(screen.getByTestId('receiptcats-line-1').getAttribute('data-scratched')).toBe('true');
    expect(text('receiptcats-count')).toBe('0 of 4 selected');
    // what is left in is the payment exactly: each line files its whole amount and there is nothing to say
    expect(text('receiptcats-amount-2')).toBe('€40.91');
    expect(text('receiptcats-amount-3')).toBe('€9.09');
    expect(screen.queryByTestId('receiptcats-fit')).toBeNull();

    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    expect(takeOut().textContent).toBe('Put back');
    fireEvent.click(takeOut());
    expect(screen.getByTestId('receiptcats-line-0').getAttribute('data-scratched')).toBeNull();
    expect(text('receiptcats-fit')).toBe('The lines left in add up to €27.27 more than the transaction, so each counts for its share.');
    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    expect(takeOut().textContent).toBe('Not in this payment');
    fireEvent.click(takeOut());

    fireEvent.click(screen.getByTestId('receiptcats-select-open'));
    expect(text('receiptcats-count')).toBe('2 of 4 selected');
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(text('receiptcats-placed')).toBe('€50.00');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([
      { line: 2, catId: 'groceries', amountCents: 4091 },
      { line: 3, catId: 'groceries', amountCents: 909 },
    ]);
  });

  it('#808: reopened on what was applied, the lines without a pick are out again and every amount is the one applied', async () => {
    open({
      netCents: 5000,
      initial: [
        { line: 2, catId: 'groceries', amountCents: 4091 },
        { line: 3, catId: 'sweets', amountCents: 909 },
      ],
    });
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.getByTestId('receiptcats-line-0').getAttribute('data-scratched')).toBe('true');
    expect(screen.getByTestId('receiptcats-line-1').getAttribute('data-scratched')).toBe('true');
    expect(text('receiptcats-amount-2')).toBe('€40.91');
    expect(text('receiptcats-amount-3')).toBe('€9.09');
    expect(text('receiptcats-placed')).toBe('€50.00');
    expect(screen.queryByTestId('receiptcats-fit')).toBeNull();
  });

  it('#806: several receipts on one payment: a header for each, every line in one list, the picks handed back per receipt', async () => {
    const onApply = vi.fn<SheetProps['onApply']>();
    const header = (who: string, totalCents: number) => ({ who, date: '2026-05-27', totalCents });
    renderWithData(
      <ReceiptCatsSheet
        open
        onOpenChange={() => undefined}
        currency="EUR"
        netCents={10_000}
        onApply={onApply}
        receipts={[
          { key: 'a', header: header('Made-up shop', 4000), items: [{ name: 'Made-up lamp', totalCents: 4000 }], initial: [], suggestions: new Map() },
          {
            key: 'b',
            header: header('Made-up seller', 6000),
            items: [
              { name: 'Made-up mug', totalCents: 2500 },
              { name: 'Made-up pen', totalCents: 3500 },
            ],
            initial: [{ line: 1, catId: 'sweets', amountCents: 3500 }],
            suggestions: new Map([[0, 'groceries']]),
          },
        ]}
      />,
    );
    await screen.findByTestId('receiptcats-sheet');
    const headers = screen.getAllByTestId('receiptcats-group');
    expect(headers).toHaveLength(2);
    expect(headers[0].textContent).toContain('Made-up shop');
    expect(headers[1].textContent).toContain('Made-up seller');
    expect(headers[1].textContent).toMatch(/€[1-9]/);
    expect(text('receiptcats-name-0')).toBe('Made-up lamp');
    expect(text('receiptcats-name-2')).toBe('Made-up pen');
    expect(text('receiptcats-cat-2')).toBe('Eating out › Treats');
    expect(text('receiptcats-suggest-1')).toBe('Suggested: Groceries');
    expect(text('receiptcats-count')).toBe('0 of 3 selected');

    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    fireEvent.click(screen.getByTestId('receiptcats-tick-1'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(text('receiptcats-left')).toBe('Fully categorised');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([
      { key: 'a', picks: [{ line: 0, catId: 'groceries', amountCents: 4000 }] },
      {
        key: 'b',
        picks: [
          { line: 0, catId: 'groceries', amountCents: 2500 },
          { line: 1, catId: 'sweets', amountCents: 3500 },
        ],
      },
    ]);

    // with one receipt there is no header
    cleanup();
    open();
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.queryByTestId('receiptcats-group')).toBeNull();
  });

  it('a receipt that fits the payment offers no taking out', async () => {
    open();
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.queryByTestId('receiptcats-take-out')).toBeNull();
    expect(screen.queryByTestId('receiptcats-fit')).toBeNull();
  });

  it('#718: a transaction partly paid back files every line’s share of what is yours; stored picks give the lines their categories, never their amounts', async () => {
    // €100 paid, €75 paid back by friends: €25 is left to file
    const onApply = open({ netCents: 2500, settledCents: 7500, initial: [{ line: 0, catId: 'groceries', amountCents: 2727 }] });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-settled')).toMatch(/75\.00 .*paid back.*25\.00.*your share/);
    expect(screen.queryByTestId('receiptcats-fit')).toBeNull();
    expect(text('receiptcats-cat-0')).toBe('Groceries');
    expect(text('receiptcats-amount-0')).toBe('€6.82');
    expect(text('receiptcats-was-0')).toBe('€27.27');
    expect(screen.getByTestId('receiptcats-line-3').getAttribute('data-lowered')).toBe('true');
    expect(text('receiptcats-placed')).toBe('€6.82');

    fireEvent.click(screen.getByTestId('receiptcats-select-open'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(text('receiptcats-left')).toBe('Fully categorised');
    expect(screen.getByTestId('receiptcats-left').getAttribute('data-state')).toBe('done');
    expect(screen.queryByTestId('receiptcats-rest')).toBeNull();
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply.mock.calls[0][0].map((pick) => pick.amountCents)).toEqual([682, 568, 1023, 227]);
  });

  it('#768: it opens with munni’s suggestions standing on the lines, ready to apply; checking them and leaving asks nothing', async () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const onApply = open({ suggestions: new Map([[0, 'groceries'], [2, 'sweets']]), onOpenChange });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-cat-0')).toBe('Groceries');
    expect(text('receiptcats-cat-2')).toBe('Eating out › Treats');
    // a line the reader could not name stays open
    expect(screen.getByTestId('receiptcats-nocat-1')).toBeTruthy();
    expect(text('receiptcats-placed')).toBe('€68.18');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('sheet-discard')).toBeNull();

    const apply = screen.getByTestId('receiptcats-apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith([
      { line: 0, catId: 'groceries', amountCents: 2727 },
      { line: 2, catId: 'sweets', amountCents: 4091 },
    ]);
  });

  it('what was filed before stands as it was filed: the lines it left open only offer their suggestion, one tap each or all at once', async () => {
    const onApply = open({ initial: [{ line: 1, catId: 'coffee', amountCents: 2273 }], suggestions: new Map([[0, 'groceries'], [2, 'sweets']]) });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-suggest-0')).toBe('Suggested: Groceries');
    expect(text('receiptcats-suggest-all')).toBe('Use the suggestions (2)');

    // #648: with lines ticked, the suggestions are taken for those alone
    fireEvent.click(screen.getByTestId('receiptcats-tick-2'));
    expect(text('receiptcats-suggest-all')).toBe('Use the suggestions for the ticked lines (1)');
    fireEvent.click(screen.getByTestId('receiptcats-suggest-all'));
    expect(text('receiptcats-cat-2')).toBe('Eating out › Treats');
    expect(screen.queryByTestId('receiptcats-cat-0')).toBeNull();
    expect((screen.getByTestId('receiptcats-tick-2') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('receiptcats-suggest-0'));
    expect(text('receiptcats-cat-0')).toBe('Groceries');
    expect(screen.queryByTestId('receiptcats-suggest-all')).toBeNull();

    fireEvent.click(screen.getByTestId('receiptcats-select-open'));
    expect(text('receiptcats-count')).toBe('1 of 4 selected');
    fireEvent.click(screen.getByTestId('receiptcats-tick-3'));
    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    expect(text('receiptcats-count')).toBe('1 of 4 selected');
    picker.next = 'coffee';
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(text('receiptcats-cat-0')).toBe('Eating out › Coffee & Cafés');
    // coffee and treats are both eating out: the rest joins its Other
    expect(screen.getByTestId('receiptcats-rest').getAttribute('data-cat')).toBe('consumptionOther');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([
      { line: 0, catId: 'coffee', amountCents: 2727 },
      { line: 1, catId: 'coffee', amountCents: 2273 },
      { line: 2, catId: 'sweets', amountCents: 4091 },
    ]);
  });

  it('#712: the lines of a receipt in another currency are carried over to the payment, so every amount is the payment’s money', async () => {
    // the receipt's £100 paid €117: the person files euros, not pounds
    const onApply = open({ receiptCents: 10_000, netCents: 11_700 });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-amount-0')).toContain('31.91');
    fireEvent.click(screen.getByTestId('receiptcats-select-open'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    expect(text('receiptcats-placed')).toContain('117.00');
    expect(text('receiptcats-left')).toBe('Fully categorised');
    expect(screen.queryByTestId('receiptcats-fit')).toBeNull();
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply.mock.calls[0][0].reduce((sum, pick) => sum + pick.amountCents, 0)).toBe(11_700);
  });

  it('it reopens on the categories the transaction stands on, each line at its own amount; a line worth nothing is left out of the picks; a receipt without paid lines says so', async () => {
    open({
      initial: [
        { line: 0, catId: 'groceries', amountCents: 1000 },
        { line: 3, catId: 'sweets', amountCents: 909 },
      ],
    });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-amount-0')).toBe('€27.27');
    expect(text('receiptcats-cat-0')).toBe('Groceries');
    expect(text('receiptcats-cat-3')).toBe('Eating out › Treats');
    expect(text('receiptcats-placed')).toContain('36.36');

    cleanup();
    // a free sample is free on the receipt, not scratched: it can carry a category, and files nothing
    const onApply = open({
      items: [
        { name: 'Bread', totalCents: 250 },
        { name: 'Sample', totalCents: 100, discountCents: -100 },
      ],
      netCents: 250,
      initial: [
        { line: 0, catId: 'groceries', amountCents: 250 },
        { line: 1, catId: 'groceries', amountCents: 0 },
      ],
    });
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.getByTestId('receiptcats-line-1').getAttribute('data-scratched')).toBeNull();
    expect(text('receiptcats-cat-1')).toBe('Groceries');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([{ line: 0, catId: 'groceries', amountCents: 250 }]);

    cleanup();
    open({ items: [{ name: 'Discount', totalCents: -100, kind: 'discount' }] });
    expect(await screen.findByTestId('receiptcats-empty')).toBeTruthy();
    expect((screen.getByTestId('receiptcats-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('#797: a line without its price is offered with an empty amount to type; the typed amount files under its category and is what the other lines make room for', async () => {
    const items: ReceiptItem[] = [
      { name: 'Made-up rice', totalCents: 600 },
      { name: 'Made-up spice', totalCents: null },
    ];
    const onApply = open({ items, netCents: 1000 });
    const typed = (await screen.findByTestId('receiptcats-typed-1')) as HTMLInputElement;
    expect(typed.value).toBe('');
    expect(text('receiptcats-name-1')).toContain('Made-up spice');
    fireEvent.change(typed, { target: { value: '5,00' } });
    fireEvent.click(screen.getByTestId('receiptcats-tick-1'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(await screen.findByTestId('picker-pick'));
    // the typed €5 leaves €5 of the payment for the rice
    expect(text('receiptcats-amount-0')).toBe('€5.00');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([{ line: 1, catId: 'groceries', amountCents: 500 }]);
  });

  it('#797: a typed amount stored before is there again when the sheet reopens', async () => {
    const items: ReceiptItem[] = [{ name: 'Made-up spice', totalCents: null }];
    open({ items, netCents: 1000, initial: [{ line: 0, catId: 'groceries', amountCents: 250 }] });
    expect(((await screen.findByTestId('receiptcats-typed-0')) as HTMLInputElement).value).toBe('2.50');
    expect(screen.getByTestId('receiptcats-line-0').getAttribute('data-filed')).toBe('true');
  });

  it('#797: a typed amount that is no amount is named on Apply instead of leaving its line out; the field says its currency', async () => {
    const items: ReceiptItem[] = [
      { name: 'Made-up rice', totalCents: 600 },
      { name: 'Made-up spice', totalCents: null },
    ];
    const onApply = open({ items, netCents: 1000, initial: [{ line: 0, catId: 'groceries', amountCents: 600 }] });
    const typed = (await screen.findByTestId('receiptcats-typed-1')) as HTMLInputElement;
    expect(typed.getAttribute('aria-label')).toBe('What Made-up spice cost (EUR)');
    fireEvent.change(typed, { target: { value: '1,2,3' } });
    expect(typed.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByTestId('receiptcats-typed-bad-1')).toBeNull();
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).not.toHaveBeenCalled();
    expect(text('receiptcats-typed-bad-1')).toBe('That is not an amount. Type what it cost, or leave it empty.');

    fireEvent.change(typed, { target: { value: '' } });
    expect(typed.getAttribute('aria-invalid')).toBe('false');
    expect(screen.queryByTestId('receiptcats-typed-bad-1')).toBeNull();
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([{ line: 0, catId: 'groceries', amountCents: 600 }]);
  });

  it('#797: a typed amount finer than the currency holds is refused the same way, never cut to fit', async () => {
    const items: ReceiptItem[] = [{ name: 'Made-up spice', totalCents: null }];
    const onApply = open({ items, netCents: 1000, initial: [{ line: 0, catId: 'groceries', amountCents: 250 }] });
    const typed = (await screen.findByTestId('receiptcats-typed-0')) as HTMLInputElement;
    fireEvent.change(typed, { target: { value: '0,125' } });
    expect(typed.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).not.toHaveBeenCalled();
  });

  it('#718: leaving with changes that were not applied asks first; with nothing changed the sheet just closes', async () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const onApply = open({ onOpenChange });
    await screen.findByTestId('receiptcats-sheet');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
    fireEvent.keyDown(window, { key: 'Escape' });
    await screen.findByTestId('sheet-discard');
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('sheet-keep-editing'));
    expect(text('receiptcats-cat-0')).toBe('Groceries');

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('sheet-discard'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onApply).not.toHaveBeenCalled();
  });
});
