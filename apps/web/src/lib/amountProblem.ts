import type { Lang, TFunc } from '@/i18n';
import type { AmountEntry } from '@/lib/amountTyping';
import { evalAmountCents, fieldCents, finerThanCurrency } from '@/lib/money';

/** missing: nothing typed; unreadable: typed, but no amount; tooFine: more decimals than the currency has; range: an
 *  amount the form does not take, such as zero */
export type AmountProblem = 'missing' | 'unreadable' | 'tooFine' | 'range';

export interface AmountReading {
  currency: string;
  lang: Lang;
  entry?: AmountEntry;
  /** the amounts the form takes; above zero unless it says otherwise */
  allows?: (cents: number) => boolean;
}

const aboveZero = (cents: number): boolean => cents > 0;

/** the one answer to "what is wrong with this amount field", for the field and for its form; null: nothing */
export function amountProblem(text: string, { currency, lang, entry = 'decimal', allows = aboveZero }: AmountReading): AmountProblem | null {
  if (text.trim() === '') return 'missing';
  if (finerThanCurrency(text, currency, lang)) return 'tooFine';
  const cents = entry === 'sum' ? evalAmountCents(text, currency, lang) : fieldCents(text, currency, lang);
  if (cents === null) return 'unreadable';
  return allows(cents) ? null : 'range';
}

/** what a form says under its amount field; nothing where the field itself already says what is wrong */
export function amountSays(t: TFunc, problem: AmountProblem | null, range: string = t('form.amountAboveZero')): string {
  if (problem === 'missing') return t('form.needAmount');
  return problem === 'range' ? range : '';
}
