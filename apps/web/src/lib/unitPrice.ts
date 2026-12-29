import { minorUnits, toMinor } from '@/domain/currency';
import type { UnitPrice } from '@/domain/unitPrice';
import type { Lang } from '@/i18n';
import type { AmountProblem } from '@/lib/amountProblem';
import { decimalMark, fmtDecimals, typedDigits, withoutSpacedGroups } from '@/lib/money';

/** the most decimals a price per piece is typed with: a coin is quoted to eight, some to ten */
export const UNIT_PRICE_DECIMALS = 10;

export interface TypedUnitPrice {
  /** exact, in major units; null while there is a problem */
  price: string | null;
  problem: Exclude<AmountProblem, 'range'> | null;
  /** the two prices a thousands mark before three digits may mean: a price holds the fraction in every currency */
  open?: { grouped: string; fraction: string };
}

const refused = (problem: Exclude<AmountProblem, 'range'>): TypedUnitPrice => ({ price: null, problem });

const withoutEndingZeros = (digits: string): string => {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === '0') end -= 1;
  return digits.slice(0, end);
};

const plain = (whole: string, decimals: string): string => {
  const kept = withoutEndingZeros(decimals);
  const units = whole.replace(/^0+(?=\d)/u, '') || '0';
  return kept ? `${units}.${kept}` : units;
};

/** a typed price per piece: read as an amount is, with every decimal it was typed with */
export function readUnitPrice(input: string, currency: string, lang: Lang): TypedUnitPrice {
  const text = withoutSpacedGroups(input.trim());
  if (text === '') return refused('missing');
  const digits = typedDigits(text, UNIT_PRICE_DECIMALS, lang);
  if (!digits) return refused('unreadable');
  const { whole, decimals, twoWays } = digits;
  if (twoWays === 'open') return { ...refused('twoWays'), open: { grouped: whole + decimals, fraction: plain(whole, decimals) } };
  const price = plain(whole, decimals);
  if ((price.split('.')[1] ?? '').length > UNIT_PRICE_DECIMALS) return refused('tooFine');
  return toMinor(price, currency) === null ? refused('unreadable') : { price, problem: null };
}

/** an exact price as the text of its field: at least the currency's decimals, and every one it has */
export function unitPriceToInput(price: string, currency: string, lang: Lang): string {
  const [whole, decimals = ''] = price.split('.');
  const shown = decimals.padEnd(minorUnits(currency), '0');
  return shown ? `${whole}${decimalMark(lang)}${shown}` : whole;
}

export const fmtUnitPrice = (price: UnitPrice, lang: Lang): string =>
  fmtDecimals(Number(price.text), price.currency, lang, Math.max(minorUnits(price.currency), (price.text.split('.')[1] ?? '').length));

/** a price worked out (what a piece cost on average): four digits that count, never fewer decimals than the currency has */
export function fmtWorkedPrice(major: number, currency: string, lang: Lang): string {
  const size = major === 0 ? 0 : Math.floor(Math.log10(Math.abs(major)));
  return fmtDecimals(major, currency, lang, Math.max(minorUnits(currency), Math.min(UNIT_PRICE_DECIMALS, 3 - size)));
}
