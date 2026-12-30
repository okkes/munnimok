// an amount is typed as it is written: digits are whole units and the language's decimal mark starts the fraction, the same
// in an empty field, over a selected amount and at a caret in the middle. The other mark is taken as well, since a phone's
// keypad offers only its own region's: it starts a fraction too, until three digits follow it. Then it groups a thousand,
// or, in a currency with three decimals, is left for the person to settle (`openTwoWays`)
import { minorUnits } from '@/domain/currency';
import type { Lang } from '@/i18n';
import { centsToInput, decimalMark, evalAmountCents, fieldCents, finerThanCurrency } from '@/lib/money';

/** decimal: digits and marks only; sum: a little sum as well; plain: the text as typed, for a screen that marks what it
 *  cannot read rather than refuse the key */
export type AmountEntry = 'decimal' | 'sum' | 'plain';

const isGroups = (groups: readonly string[]): boolean => /^[1-9]\d{0,2}$/u.test(groups[0]) && groups.slice(1).every((group) => /^\d{3}$/u.test(group));

/** a thousand still being typed: "1." and "1.2" on the way to "1.234" */
const mayBecomeGroups = (groups: readonly string[]): boolean => isGroups(groups.slice(0, -1)) && (groups.at(-1) ?? '').length <= 3;

/** whether a number can stand in the field, or can still become one that does: never more decimals than the currency has */
function fits(token: string, decimals: number, lang: Lang): boolean {
  if (decimals === 0) return /^\d*$/u.test(token);
  const mark = decimalMark(lang);
  const other = mark === ',' ? '.' : ',';
  const [whole, fraction, ...more] = token.split(mark);
  const groups = whole.split(other);
  if (more.length > 0) return false;
  if (fraction !== undefined) return /^\d*$/u.test(fraction) && fraction.length <= decimals && (groups.length === 1 || isGroups(groups));
  if (groups.length === 1 || (groups.length === 2 && groups[1].length <= decimals)) return true;
  return mayBecomeGroups(groups);
}

/** where one key was typed, also over a selection; null for a paste, a deletion or anything longer */
function keyAt(before: string, after: string): number | null {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  return after.length - end - start === 1 ? start : null;
}

const numbersIn = (text: string): string[] => text.split(/[^\d.,]+/u).filter(Boolean);

/** a factor is no amount: "3*12,345" is left to the sum, which says what it cannot hold */
const holdsKeys = (entry: AmountEntry, text: string): boolean => (entry === 'plain' ? /^-?[\d.,]*$/u.test(text) : !/[*/]/u.test(text));

function kept(entry: AmountEntry, raw: string): string {
  if (entry === 'plain') return raw;
  return raw.replaceAll(entry === 'sum' ? /[^\d.,+\-*/() ]/gu : /[^\d.,]/gu, '');
}

/** the field's text after a change; the text before it when the key can stand in no amount of this currency */
export function typeAmount(entry: AmountEntry, before: string, raw: string, currency: string, lang: Lang): string {
  const after = kept(entry, raw);
  if (keyAt(before, after) === null || !holdsKeys(entry, after)) return after;
  const decimals = minorUnits(currency);
  const stands = (text: string) => numbersIn(text).every((token) => fits(token, decimals, lang));
  // a text that did not fit before the key (pasted, or typed in another currency) is the person's to mend: no key is refused
  return stands(after) || !stands(before) ? after : before;
}

const isSum = (text: string): boolean => /[+*/]|.-/u.test(text);

/** the amount in the language's form once the field is left, a sum worked out; a text that reads as no amount stays as typed */
export function leaveAmount(entry: AmountEntry, text: string, currency: string, lang: Lang): string {
  // a number finer than the currency stays as typed and shows as invalid: a sum would round it away
  if (!/\d/u.test(text) || finerThanCurrency(text, currency, lang)) return text;
  const cents = entry === 'sum' && isSum(text) ? evalAmountCents(text, currency, lang) : fieldCents(text, currency, lang);
  return cents === null ? text : centsToInput(cents, currency, lang);
}
