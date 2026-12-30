import type { Lang } from '@/i18n';
import { fromMinor, majorValue, minorUnits, mulDecimal, namedCurrency, toMinor } from '@/domain/currency';

const LOCALE: Record<Lang, string> = { en: 'en-IE', nl: 'nl-NL', tr: 'tr-TR' };

/** the decimal mark of every editable amount and share: the app's language decides it, never a screen */
export const decimalMark = (lang: Lang): '.' | ',' => (lang === 'en' ? '.' : ',');

/** "1", "234", "567" is 1234567; null unless every group after the first has three digits */
const ungrouped = (groups: readonly string[]): string | null =>
  /^\d{1,3}$/.test(groups[0]) && groups.slice(1).every((group) => /^\d{3}$/.test(group)) ? groups.join('') : null;

export interface TypedDigits {
  whole: string;
  decimals: string;
  /**
   * The text fits two ways of writing. settled: the language's own way decides, and the field says what it read
   * ("1,234" euro in English is 1234). open: it groups a thousand in the language and is a fraction the currency holds
   * ("1,234" dinar in English): the two are a thousand times apart, so the person picks one.
   */
  twoWays?: 'settled' | 'open';
}

const SPACED_GROUPS = /(^|[^\d.,])(\d{1,3}(?:[ \u00A0\u202F'’]\d{3})+)(?!\d)/gu;

/** "1 234,50" and "1'234.50" group with a mark that is never a decimal mark: it says nothing the digits do not */
export const withoutSpacedGroups = (text: string): string => text.replaceAll(SPACED_GROUPS, (_, before: string, groups: string) => before + groups.replaceAll(/\D/gu, ''));

/** The digits of a typed amount; null when it is no number.
 *  Both marks: the last one is the decimal mark, the other groups thousands. One mark: it groups thousands when it
 *  repeats, and is the decimal mark in every language otherwise, except before exactly three digits after one to three
 *  that do not start with 0: that text reads two ways (`twoWays`). */
export function typedDigits(token: string, currencyDecimals: number, lang: Lang): TypedDigits | null {
  if (!/^[\d.,]+$/.test(token) || !/\d/.test(token)) return null;
  const point = token.lastIndexOf('.');
  const comma = token.lastIndexOf(',');
  if (point >= 0 && comma >= 0) return withBothMarks(token, point > comma ? '.' : ',');
  const mark = point >= 0 ? '.' : ',';
  return withOneMark(token.split(mark), currencyDecimals, mark !== decimalMark(lang));
}

function withBothMarks(token: string, decimal: '.' | ','): TypedDigits | null {
  const pieces = token.split(decimal);
  if (pieces.length !== 2) return null;
  const whole = ungrouped(pieces[0].split(decimal === '.' ? ',' : '.'));
  return whole === null ? null : { whole, decimals: pieces[1] };
}

function withOneMark(pieces: readonly string[], currencyDecimals: number, groupsInLang: boolean): TypedDigits | null {
  if (pieces.length > 2) {
    const whole = ungrouped(pieces);
    return whole === null ? null : { whole, decimals: '' };
  }
  const [whole, decimals = ''] = pieces;
  if (decimals.length !== 3 || !/^[1-9]\d{0,2}$/.test(whole)) return { whole, decimals };
  if (currencyDecimals >= 3) return groupsInLang ? { whole, decimals, twoWays: 'open' } : { whole, decimals };
  return groupsInLang ? { whole: whole + decimals, decimals: '', twoWays: 'settled' } : { whole, decimals, twoWays: 'settled' };
}

/** one typed amount's digits in the currency; null as well where a reading would be a guess: "1,234" dinar in English,
 *  and a fraction the currency cannot hold, such as "12,5" yen or "1.234" euro in English */
function amountDigits(token: string, currency: string, lang: Lang): TypedDigits | null {
  const decimals = minorUnits(currency);
  const digits = typedDigits(token, decimals, lang);
  if (!digits || digits.twoWays === 'open') return null;
  const tooFine = /[1-9]/.test(digits.decimals.slice(decimals));
  return tooFine && (decimals === 0 || digits.twoWays) ? null : digits;
}

const amountTokens = (input: string): string[] => withoutSpacedGroups(input).split(/[^\d.,]+/u).filter(Boolean);

/** a text the language settled between two readings: what it was read as is said beside it */
export const settledTwoWays = (input: string, currency: string, lang: Lang): boolean =>
  amountTokens(input).some((token) => typedDigits(token, minorUnits(currency), lang)?.twoWays === 'settled');

/** the first amount in the text only the person can settle, with it written out both ways; null: there is none */
export function openTwoWays(input: string, currency: string, lang: Lang): { token: string; grouped: number; fraction: number } | null {
  const token = amountTokens(input).find((one) => typedDigits(one, minorUnits(currency), lang)?.twoWays === 'open');
  if (token === undefined) return null;
  const fraction = toMinor(token.replace(',', '.'), currency);
  const grouped = toMinor(token.replace(/[.,]/u, ''), currency);
  return fraction === null || grouped === null ? null : { token, grouped, fraction };
}

/** a typed amount in the currency's minor units; null when it is no number */
export function parseCents(input: string, currency: string, lang: Lang): number | null {
  const s = withoutSpacedGroups(input.trim());
  const digits = amountDigits(s.startsWith('-') || s.startsWith('+') ? s.slice(1) : s, currency, lang);
  if (!digits) return null;
  const minor = toMinor(`${digits.whole || '0'}.${digits.decimals}`, currency);
  if (minor === null) return null;
  return s.startsWith('-') ? -minor : minor;
}

/** a typed amount, or any number of a typed sum, with digits past the currency's minor unit: "5,50" yen, "0,125" euro */
export function finerThanCurrency(input: string, currency: string, lang: Lang): boolean {
  const decimals = minorUnits(currency);
  return amountTokens(input).some((token) => {
    const digits = typedDigits(token, decimals, lang);
    return !!digits && /[1-9]/.test(digits.decimals.slice(decimals));
  });
}

/** what an amount field holds in minor units: null for a fraction the currency cannot hold, never cut to fit it */
export const fieldCents = (input: string, currency: string, lang: Lang): number | null =>
  finerThanCurrency(input, currency, lang) ? null : parseCents(input, currency, lang);

/** a typed rate, percentage or quantity: one comma or point is the decimal mark (a third decimal is real here, so no
 *  mark groups thousands); null for anything else, text after the number included */
export function parseDecimal(input: string): number | null {
  const s = input.trim();
  if (!/^[-+]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(s)) return null;
  const value = Number(s.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

/** a typed share in percent, to two decimals; 0 for what is no number */
export function parsePct(input: string): number {
  const value = parseDecimal(input);
  return value === null ? 0 : Math.round(value * 100) / 100;
}

/** minor units as the text of an amount field: the currency's decimals, no grouping (an editable "1.234,56" is a trap),
 *  so parseCents reads it back in any language */
export const centsToInput = (cents: number, currency: string, lang: Lang): string =>
  Number.isFinite(cents) ? fromMinor(cents, currency).replace('.', decimalMark(lang)) : String(cents);

/** the hint of an empty amount field, so it shows the decimals the currency takes: "0" yen, "0.00" euro, "0.000" dinar */
export const amountPlaceholder = (currency: string, lang: Lang): string => centsToInput(0, currency, lang);

/** a rate, percentage or quantity as the text of its field, the other half of parseDecimal: every decimal it has */
export const decimalToInput = (value: number, lang: Lang): string => String(value).replace('.', decimalMark(lang));

/** the hint of an empty rate or percentage field: "0.0" with one decimal, "0,00" in Dutch with two */
export const decimalPlaceholder = (decimals: number, lang: Lang): string =>
  decimals > 0 ? `0${decimalMark(lang)}${'0'.repeat(decimals)}` : '0';

/** n / d with d above zero: the sum is worked on whole digits, so 0,1 + 0,2 is 0,3 and no float rounds a half */
interface Ratio {
  readonly n: bigint;
  readonly d: bigint;
}

const ratioOf = (digits: TypedDigits): Ratio => ({ n: BigInt((digits.whole || '0') + digits.decimals), d: 10n ** BigInt(digits.decimals.length) });

function combine(a: Ratio, op: string, b: Ratio): Ratio {
  if (op === '+') return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
  if (op === '-') return { n: a.n * b.d - b.n * a.d, d: a.d * b.d };
  if (op === '*') return { n: a.n * b.n, d: a.d * b.d };
  if (b.n === 0n) throw new Error('division by zero');
  return b.n < 0n ? { n: -a.n * b.d, d: a.d * -b.n } : { n: a.n * b.d, d: a.d * b.n };
}

// recursive-descent, never eval; every number in it is read as an amount field reads one; null when not an expression or /0
export function evalAmountCents(input: string, currency: string, lang: Lang): number | null {
  const s = withoutSpacedGroups(input.trim());
  if (!s) return null;
  if (!/^[\d.,+\-*/() ]+$/.test(s)) return null;
  let pos = 0;
  const peek = () => s[pos];
  const eat = () => s[pos++];
  const skip = () => {
    while (s[pos] === ' ') pos++;
  };
  // eslint-disable-next-line sonarjs/cognitive-complexity
  const parsePrimary = (): Ratio => {
    skip();
    if (peek() === '(') {
      eat();
      const inner = parseSum();
      skip();
      if (peek() !== ')') throw new Error('unbalanced');
      eat();
      return inner;
    }
    if (peek() === '-') {
      eat();
      const negated = parsePrimary();
      return { n: -negated.n, d: negated.d };
    }
    const start = pos;
    while (/[\d.,]/.test(s[pos] ?? '')) pos++;
    if (pos === start) throw new Error('number expected');
    const digits = amountDigits(s.slice(start, pos), currency, lang);
    if (!digits) throw new Error('bad number');
    return ratioOf(digits);
  };
  const parseProduct = (): Ratio => {
    let value = parsePrimary();
    for (;;) {
      skip();
      const op = peek();
      if (op !== '*' && op !== '/') return value;
      eat();
      value = combine(value, op, parsePrimary());
    }
  };
  const parseSum = (): Ratio => {
    let value = parseProduct();
    for (;;) {
      skip();
      const op = peek();
      if (op !== '+' && op !== '-') return value;
      eat();
      value = combine(value, op, parseProduct());
    }
  };
  try {
    const result = parseSum();
    skip();
    if (pos !== s.length) return null;
    return mulDecimal(result.n.toString(), 1, currency, result.d.toString());
  } catch {
    return null;
  }
}

/** what stands where an amount is not known */
export const NO_AMOUNT = '—';

// a bank that states no balance for an account leaves the field out: its sums read it as nothing
export const knownCents = (cents: number | undefined): number => (typeof cents === 'number' && Number.isFinite(cents) ? cents : 0);

export function fmtCents(cents: number, currency: string, lang: Lang, opts?: { sign?: boolean }): string {
  // an account whose bank states no balance carries none: a dash, never "NaN"
  if (!Number.isFinite(cents)) return NO_AMOUNT;
  const formatted = fmtDecimals(majorValue(cents, currency), currency, lang, minorUnits(currency));
  if (opts?.sign && cents > 0) return `+${formatted}`;
  return formatted;
}

/** a major amount in the currency's writing with up to `decimals`, never fewer than the currency has: for a price per piece */
export function fmtDecimals(major: number, currency: string, lang: Lang, decimals: number): string {
  // the ISO digits stated outright: Intl's own come from CLDR, which gives HUF and IQD none
  const digits = { minimumFractionDigits: minorUnits(currency), maximumFractionDigits: decimals };
  // a wallet whose bank names no currency shows the bare amount, not "XXX 12.34"
  const named = namedCurrency(currency) !== '';
  // #150: bare symbol: en-IE spells USD as "US$1.00", the prefix reads as noise in-app
  const style = named ? ({ style: 'currency', currency, currencyDisplay: 'narrowSymbol' } as const) : {};
  return new Intl.NumberFormat(LOCALE[lang], { ...style, ...digits }).format(major);
}

export function fmtSignedPct(pct: number, decimals = 1): string {
  const v = pct.toFixed(decimals);
  return pct > 0 ? `+${v}%` : `${v}%`;
}
