import { decimalText } from './currency';
import { convert } from './fx';
import type { Money, RateBook, RateSource } from './fx';

/** a figure a rate worked out for the other side of an amount, with what it came from */
export interface CounterSuggestion {
  cents: number;
  /** decimal text: units of the other currency one unit of the first buys */
  rate: string;
  on: string;
  source: RateSource;
}

/** the other side's amount a rate suggests at the day given; null without a rate, so nothing is ever assumed */
export function suggestCounter(money: Money, to: string, on: string, book: RateBook): CounterSuggestion | null {
  const out = convert(money, to, on, book);
  return out.kind === 'estimated' ? { cents: out.cents, rate: decimalText(out.rate), on: out.on, source: out.source } : null;
}
