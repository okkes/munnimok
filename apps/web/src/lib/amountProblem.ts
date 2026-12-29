import type { Lang, TFunc } from '@/i18n';
import type { AmountEntry } from '@/lib/amountTyping';
import { evalAmountCents, fieldCents, finerThanCurrency, openTwoWays } from '@/lib/money';

/** missing: nothing typed; unreadable: typed, but no amount; tooFine: more decimals than the currency has; twoWays: two
 *  amounts fit the text and the person has to say which; range: an amount the form does not take, such as zero */
export type AmountProblem = 'missing' | 'unreadable' | 'tooFine' | 'twoWays' | 'range';

/** aboveZero: a payment, a part of one, a goal's target. zeroToo: nothing is an answer (a budget set to nothing, a
 *  worthless holding's price). anySign: a balance or a correction, which can stand below zero as well */
export type AmountTakes = 'aboveZero' | 'zeroToo' | 'anySign';

const TAKES: Readonly<Record<AmountTakes, (cents: number) => boolean>> = {
  aboveZero: (cents) => cents > 0,
  zeroToo: (cents) => cents >= 0,
  anySign: () => true,
};

export interface AmountReading {
  currency: string;
  lang: Lang;
  entry?: AmountEntry;
  /** the amounts the field takes, from what it means; a function where that hangs on the rest of the form */
  allows?: AmountTakes | ((cents: number) => boolean);
}

/** the one answer to "what is wrong with this amount field", for the field and for its form; null: nothing */
export function amountProblem(text: string, { currency, lang, entry = 'decimal', allows = 'aboveZero' }: AmountReading): AmountProblem | null {
  if (text.trim() === '') return 'missing';
  if (finerThanCurrency(text, currency, lang)) return 'tooFine';
  if (openTwoWays(text, currency, lang)) return 'twoWays';
  const cents = entry === 'sum' ? evalAmountCents(text, currency, lang) : fieldCents(text, currency, lang);
  if (cents === null) return 'unreadable';
  const takes = typeof allows === 'string' ? TAKES[allows] : allows;
  return takes(cents) ? null : 'range';
}

/** what a form says under its amount field; nothing where the field itself already says what is wrong */
export function amountSays(t: TFunc, problem: AmountProblem | null, range: string = t('form.amountAboveZero')): string {
  if (problem === 'missing') return t('form.needAmount');
  return problem === 'range' ? range : '';
}
