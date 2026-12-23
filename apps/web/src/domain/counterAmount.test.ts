import { describe, expect, it } from 'vitest';
import { suggestCounter } from './counterAmount';
import type { RateBook } from './fx';

const book = (rate: number, on = '2026-11-02', source: 'ECB' | 'manual' = 'ECB'): RateBook => ({
  between: (from, to) => (from === 'EUR' && to === 'USD' ? { rate, on, source } : null),
});

describe('the other side of an amount, suggested from a rate', () => {
  it('names the figure with the rate, day and source it came from', () => {
    expect(suggestCounter({ cents: 5_000, currency: 'EUR' }, 'USD', '2026-11-03', book(1.08))).toEqual({
      cents: 5_400,
      rate: '1.08',
      on: '2026-11-02',
      source: 'ECB',
    });
  });

  it('without a rate there is no figure, never the same number', () => {
    expect(suggestCounter({ cents: 5_000, currency: 'EUR' }, 'JPY', '2026-11-03', book(1.08))).toBeNull();
  });

  it('a rate the person typed is named as theirs', () => {
    expect(suggestCounter({ cents: 1_000, currency: 'EUR' }, 'USD', '2026-11-03', book(1.1, '2026-11-03', 'manual'))?.source).toBe('manual');
  });
});
