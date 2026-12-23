import { describe, expect, it } from 'vitest';
import { betterReading, findDuplicate, lineOverlap, sameness, shopKey } from './receiptDuplicates';
import type { KeptReceipt, ReceiptFacts } from './receiptDuplicates';

// made-up purchases: a corner shop, one day, one amount
const lines = [{ totalCents: 129 }, { totalCents: 249 }, { totalCents: 72 }];
const reading = (over: Partial<ReceiptFacts> = {}): ReceiptFacts => ({
  merchant: 'Corner Shop',
  date: '2026-11-12',
  totalCents: 450,
  currency: 'EUR',
  reconciled: true,
  items: lines,
  ...over,
});
const kept = (over: Partial<KeptReceipt> = {}): KeptReceipt => ({ id: 'kept', source: 'photo', ...reading(), ...over });

describe('the same receipt, decided from what was read (#726)', () => {
  it('is "same" when the shop, the day and the amount agree and the receipt’s own number or its time does too', () => {
    expect(sameness(reading({ number: '0042-1187' }), kept({ number: '00421187' }))).toBe('same');
    expect(sameness(reading({ time: '14:32' }), kept({ time: '14:33' }))).toBe('same');
    // a number wins over a time either side lacks
    expect(sameness(reading({ number: 'T7781', time: '09:05' }), kept({ number: 't-7781' }))).toBe('same');
  });

  it('is only "probably" when nothing tells two equal purchases apart: one shop, one day, one amount, no time or number', () => {
    expect(sameness(reading(), kept())).toBe('probably');
    expect(sameness(reading({ time: '14:32' }), kept())).toBe('probably');
    expect(sameness(reading({ number: '1187' }), kept({ time: '14:32' }))).toBe('probably');
  });

  it('two identical purchases on one day are two receipts as soon as their times or their numbers differ', () => {
    expect(sameness(reading({ time: '09:05' }), kept({ time: '17:40' }))).toBeNull();
    expect(sameness(reading({ number: '1187' }), kept({ number: '1188' }))).toBeNull();
    // the same time, but numbers that differ: two tills at once
    expect(sameness(reading({ time: '09:05', number: '1187' }), kept({ time: '09:05', number: '2290' }))).toBeNull();
  });

  it('another shop, another day, another amount or another currency is another receipt', () => {
    expect(sameness(reading({ merchant: 'Market Stall' }), kept())).toBeNull();
    expect(sameness(reading({ date: '2026-11-13' }), kept())).toBeNull();
    expect(sameness(reading({ totalCents: 451 }), kept())).toBeNull();
    expect(sameness(reading({ currency: 'GBP' }), kept())).toBeNull();
    // a reading with no total proves nothing
    expect(sameness(reading({ totalCents: 0 }), kept({ totalCents: 0 }))).toBeNull();
    expect(sameness(reading({ totalCents: null }), kept({ totalCents: null }))).toBeNull();
  });

  it('#797: a line without a price shares no amount with anything, yet it is still one of the lines', () => {
    expect(lineOverlap([{ totalCents: null }, { totalCents: 129 }], [{ totalCents: null }, { totalCents: 129 }])).toBe(0.5);
  });

  it('lines that hardly share an amount are two purchases that happen to cost the same', () => {
    const other = [{ totalCents: 300 }, { totalCents: 150 }];
    expect(sameness(reading({ number: '1187' }), kept({ number: '1187', items: other }))).toBeNull();
    // a second reading that misses one line is still the same receipt
    expect(sameness(reading({ number: '1187' }), kept({ number: '1187', items: lines.slice(0, 2) }))).toBe('same');
    expect(lineOverlap(lines, lines.slice(0, 2))).toBeCloseTo(2 / 3);
    expect(lineOverlap([], lines)).toBe(0);
  });

  it('a shop is its name, whatever the receipt or the bank adds to it', () => {
    expect(shopKey('Jumbo Supermarkten B.V.')).toBe('jumbo');
    expect(shopKey('JUMBO 4711 Utrecht')).toBe('jumboutrecht');
    expect(shopKey('Café Noir')).toBe('cafenoir');
    expect(sameness(reading({ merchant: 'Jumbo', time: '10:00' }), kept({ merchant: 'JUMBO 4711 Utrecht', time: '10:00' }))).toBe('same');
    // a shop's own receipt is known by its provider when it names no shop
    expect(sameness(reading({ merchant: 'Amazon.nl', number: '1187' }), kept({ source: 'amazon-nl', merchant: undefined, number: '1187' }))).toBe('same');
  });

  it('a photo taken on a payment wears the booking day, a day or three after the purchase', () => {
    expect(sameness(reading({ time: '10:00' }), kept({ date: '2026-11-14', standIn: true, time: '10:00' }))).toBe('same');
    expect(sameness(reading({ time: '10:00' }), kept({ date: '2026-11-16', standIn: true, time: '10:00' }))).toBeNull();
    expect(sameness(reading({ time: '10:00' }), kept({ date: '2026-11-14', time: '10:00' }))).toBeNull();
  });

  it('the most surely same receipt is found: "same" before "probably", then the one sharing most lines', () => {
    const probable = kept({ id: 'probable' });
    const same = kept({ id: 'same', number: '1187' });
    const half = kept({ id: 'half', items: [{ totalCents: 129 }, { totalCents: 321 }] });
    expect(findDuplicate(reading({ number: '1187' }), [probable, same])).toEqual({ receipt: same, sameness: 'same' });
    expect(findDuplicate(reading(), [half, probable])?.receipt.id).toBe('probable');
    expect(findDuplicate(reading({ merchant: 'Elsewhere' }), [probable, same])).toBeNull();
  });
});

describe('the better reading (#726)', () => {
  it('is the one whose lines make the total, else the one with more lines, else the one that knows more', () => {
    expect(betterReading(reading({ reconciled: true }), kept({ reconciled: false }))).toBe(true);
    expect(betterReading(reading({ reconciled: false }), kept({ reconciled: true }))).toBe(false);
    expect(betterReading(reading({ reconciled: false, items: lines }), kept({ reconciled: false, items: lines.slice(0, 1) }))).toBe(true);
    expect(betterReading(reading({ time: '10:00' }), kept())).toBe(true);
    expect(betterReading(reading(), kept())).toBe(false);
    // a photo never read has no lines: any reading with lines is better
    expect(betterReading(reading({ reconciled: false }), kept({ items: [], reconciled: undefined }))).toBe(true);
  });
});
