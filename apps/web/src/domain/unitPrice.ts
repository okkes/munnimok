import { decimalText, fromMinor, minorUnits, toMinor } from './currency';

// what one piece, one coin or one kilo costs is no sum of money: it is quoted finer than the currency's smallest coin,
// and rounded there a thousand pieces are off by whole units. It is kept as exact decimal text in major units, "1234.5678";
// what it comes to is money, and is rounded as money once, at the end.

/** per unit, in major units of `currency` */
export interface UnitPrice {
  text: string;
  currency: string;
}

/** the exact price of a row that keeps one beside its minor units; one that no longer belongs to them is not read */
export const exactPrice = (cents: number, exact: string | null | undefined, currency: string): string =>
  exact && toMinor(exact, currency) === cents ? exact : fromMinor(cents, currency);

/** what a row keeps of a price: its minor units, and the price itself only where those cannot hold it */
export function keptPrice(text: string, currency: string): { cents: number; exact: string | null } | null {
  const cents = toMinor(text, currency);
  if (cents === null) return null;
  const finer = /[1-9]/u.test((text.split('.')[1] ?? '').slice(minorUnits(currency)));
  return { cents, exact: finer ? text : null };
}

/** a + b on their decimal digits: a tenth and two tenths of a piece are three tenths, and no digit of a coin is lost */
export function addExact(a: number, b: number): number {
  const [x, y] = [decimalText(a), decimalText(b)];
  const decimalsOf = (text: string): number => (text.split('.')[1] ?? '').length;
  const scale = Math.max(decimalsOf(x), decimalsOf(y));
  const digits = (text: string): bigint => BigInt(text.replace('.', '') + '0'.repeat(scale - decimalsOf(text)));
  const sum = digits(x) + digits(y);
  const body = (sum < 0n ? -sum : sum).toString().padStart(scale + 1, '0');
  const value = Number(scale === 0 ? body : `${body.slice(0, -scale)}.${body.slice(-scale)}`);
  return sum < 0n ? -value : value;
}
