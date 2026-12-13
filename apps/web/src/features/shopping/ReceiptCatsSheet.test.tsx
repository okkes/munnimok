// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReceiptItem, ReceiptPick } from '@/db/types';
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

function open(props: Partial<Parameters<typeof ReceiptCatsSheet>[0]> = {}) {
  const onApply = vi.fn<(picks: ReceiptPick[]) => void>();
  renderWithData(
    <ReceiptCatsSheet
      open
      onOpenChange={() => undefined}
      items={ITEMS}
      currency="EUR"
      netCents={10_000}
      restCatId="uncategorized"
      initial={[]}
      suggestions={new Map()}
      onApply={onApply}
      {...props}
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
    expect(text('receiptcats-rest')).toContain('Uncategorized');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([
      { line: 0, catId: 'groceries', amountCents: 2727 },
      { line: 1, catId: 'groceries', amountCents: 2273 },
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
    expect(text('receiptcats-draft')).toBe('Your changes stay here until you apply them.');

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

  it('a line’s value is the person’s to choose — after discount, as printed, typed, or what is left — and lines never claim more than the transaction holds', async () => {
    // €100 paid, €75 paid back by friends: €25 is left to file (the ticket's example)
    open({ netCents: 2500, settledCents: 7500, initial: [{ line: 0, catId: 'groceries', amountCents: 2727 }] });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-settled')).toMatch(/75\.00 .*paid back.*25\.00/);
    expect(screen.getByTestId('receiptcats-left').getAttribute('data-over')).toBe('true');
    expect(screen.getByTestId('receiptcats-left').getAttribute('data-state')).toBe('over');
    expect(text('receiptcats-left')).toBe('€2.27 too much');
    expect(text('receiptcats-over')).toContain('2.27');
    expect(screen.queryByTestId('receiptcats-rest')).toBeNull();
    expect((screen.getByTestId('receiptcats-apply') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('receiptcats-amount-0'));
    expect(text('receiptcats-fill-0')).toContain('25.00');
    fireEvent.click(screen.getByTestId('receiptcats-fill-0'));
    expect(text('receiptcats-amount-0')).toContain('25.00');
    expect(text('receiptcats-left')).toBe('Fully categorised');
    expect(screen.getByTestId('receiptcats-left').getAttribute('data-state')).toBe('done');
    expect(screen.getByTestId('receiptcats-left').getAttribute('data-over')).toBeNull();
    expect(screen.queryByTestId('receiptcats-over')).toBeNull();
    expect(screen.queryByTestId('receiptcats-rest')).toBeNull();
    expect((screen.getByTestId('receiptcats-apply') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('receiptcats-printed-0'));
    expect(text('receiptcats-amount-0')).toContain('30.00');
    expect(screen.getByTestId('receiptcats-over')).toBeTruthy();
    fireEvent.click(screen.getByTestId('receiptcats-paid-0'));
    expect(text('receiptcats-amount-0')).toContain('27.27');

    fireEvent.change(screen.getByTestId('receiptcats-typed-0'), { target: { value: '12,50' } });
    expect(text('receiptcats-amount-0')).toContain('12.50');
    expect(text('receiptcats-left')).toContain('12.50');
    fireEvent.change(screen.getByTestId('receiptcats-typed-0'), { target: { value: 'x' } });
    expect(text('receiptcats-amount-0')).toContain('12.50');
    fireEvent.click(screen.getByTestId('receiptcats-amount-0'));
    expect(screen.queryByTestId('receiptcats-values-0')).toBeNull();
  });

  it('a suggestion is one tap, all of them one more; a category comes off again; every open line can be selected at once', async () => {
    const onApply = open({ suggestions: new Map([[0, 'groceries'], [2, 'sweets']]) });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-suggest-0')).toBe('Suggested: Groceries');
    fireEvent.click(screen.getByTestId('receiptcats-suggest-0'));
    expect(text('receiptcats-cat-0')).toBe('Groceries');
    expect(text('receiptcats-suggest-all')).toBe('Use the suggestions (1)');
    fireEvent.click(screen.getByTestId('receiptcats-suggest-all'));
    expect(text('receiptcats-cat-2')).toBe('Eating out › Treats');
    expect(screen.queryByTestId('receiptcats-suggest-all')).toBeNull();

    fireEvent.click(screen.getByTestId('receiptcats-clear-0'));
    expect(screen.queryByTestId('receiptcats-cat-0')).toBeNull();
    expect(screen.getByTestId('receiptcats-suggest-0')).toBeTruthy();

    // #648: with lines ticked, the suggestions are taken for those alone
    fireEvent.click(screen.getByTestId('receiptcats-clear-2'));
    expect(text('receiptcats-suggest-all')).toBe('Use the suggestions (2)');
    fireEvent.click(screen.getByTestId('receiptcats-tick-2'));
    expect(text('receiptcats-suggest-all')).toBe('Use the suggestions for the ticked lines (1)');
    fireEvent.click(screen.getByTestId('receiptcats-suggest-all'));
    expect(text('receiptcats-cat-2')).toBe('Eating out › Treats');
    expect(screen.queryByTestId('receiptcats-cat-0')).toBeNull();
    expect((screen.getByTestId('receiptcats-tick-2') as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByTestId('receiptcats-select-open'));
    expect(text('receiptcats-count')).toBe('3 of 4 selected');
    fireEvent.click(screen.getByTestId('receiptcats-tick-3'));
    expect(text('receiptcats-count')).toBe('2 of 4 selected');
    picker.next = 'coffee';
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(screen.getByTestId('picker-pick'));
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
    fireEvent.click(screen.getByTestId('receiptcats-amount-0'));
    expect(text('receiptcats-printed-0')).toContain('35.10');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply.mock.calls[0][0].reduce((sum, pick) => sum + pick.amountCents, 0)).toBe(11_700);
  });

  it('it reopens on the picks the transaction stands on; a line worth nothing is left out of them; a receipt without paid lines says so', async () => {
    const onApply = open({
      initial: [
        { line: 0, catId: 'groceries', amountCents: 1000 },
        { line: 3, catId: 'sweets', amountCents: 909 },
      ],
    });
    await screen.findByTestId('receiptcats-sheet');
    expect(text('receiptcats-amount-0')).toContain('10.00');
    expect(text('receiptcats-cat-3')).toBe('Eating out › Treats');
    expect(text('receiptcats-placed')).toContain('19.09');
    fireEvent.click(screen.getByTestId('receiptcats-amount-3'));
    fireEvent.change(screen.getByTestId('receiptcats-typed-3'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    expect(onApply).toHaveBeenCalledWith([{ line: 0, catId: 'groceries', amountCents: 1000 }]);

    cleanup();
    open({ items: [{ name: 'Discount', totalCents: -100, kind: 'discount' }] });
    expect(await screen.findByTestId('receiptcats-empty')).toBeTruthy();
    expect((screen.getByTestId('receiptcats-apply') as HTMLButtonElement).disabled).toBe(true);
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
