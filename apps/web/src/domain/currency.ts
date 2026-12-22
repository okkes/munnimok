// ISO 4217 minor units, not the runtime's CLDR digits: CLDR gives HUF and IQD none, ISO gives them two and three
const DIGITS: Readonly<Record<string, number>> = {
  ...Object.fromEntries(
    ['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'].map(
      (code) => [code, 0],
    ),
  ),
  ...Object.fromEntries(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'].map((code) => [code, 3])),
  CLF: 4,
  UYW: 4,
};

/** how many decimals the currency's minor unit has; two for any code ISO 4217 gives none (XXX) or that is unknown */
export function minorUnits(currency: string | null | undefined): number {
  return DIGITS[(currency ?? '').trim().toUpperCase()] ?? 2;
}

const DECIMAL = /^([-+]?)(\d*)(?:\.(\d*))?$/;
const EXPONENT = /^([-+]?)(\d+)(?:\.(\d+))?e([-+]?\d+)$/i;

/** "1.5e-7" as plain digits, so a number that prints with an exponent converts like any other */
function plainDecimal(text: string): string {
  const match = EXPONENT.exec(text);
  if (!match) return text;
  const [, sign, whole, fraction = '', exp] = match;
  const digits = whole + fraction;
  const point = whole.length + Number(exp);
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return sign + digits + '0'.repeat(point - digits.length);
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * A major amount in minor units, worked out on the decimal digits so no binary float rounds it (0.285 EUR is 29 cents,
 * not 28). Rounding is half away from zero: -0.005 EUR is -1 cent. Text uses '.' as its decimal mark and no grouping;
 * a number is read by its shortest decimal form. Null for anything else or a result past a safe integer.
 */
export function toMinor(major: string | number, currency: string | null | undefined): number | null {
  if (typeof major === 'number' && !Number.isFinite(major)) return null;
  const match = DECIMAL.exec(plainDecimal(String(major).trim()));
  if (!match || (match[2] === '' && !match[3])) return null;
  const [, sign, whole, fraction = ''] = match;
  const digits = minorUnits(currency);
  const kept = BigInt((whole || '0') + fraction.slice(0, digits).padEnd(digits, '0'));
  const magnitude = fraction.charAt(digits) >= '5' ? kept + 1n : kept;
  const minor = Number(sign === '-' ? -magnitude : magnitude);
  return Number.isSafeInteger(minor) ? minor : null;
}

/** minor units as exact decimal text with '.' as its mark and every decimal the currency has: 1234 KWD is "1.234".
 *  A fractional minor amount is first rounded half away from zero; throws for what is no number */
export function fromMinor(minor: number, currency: string | null | undefined): string {
  if (!Number.isFinite(minor)) throw new RangeError(`not an amount: ${minor}`);
  const whole = BigInt(Math.sign(minor) * Math.round(Math.abs(minor)));
  const digits = minorUnits(currency);
  const text = (whole < 0n ? -whole : whole).toString().padStart(digits + 1, '0');
  const body = digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
  return whole < 0n ? `-${body}` : body;
}

/** minor units as a major number, for Intl and charts only: never convert it back, use the minor units */
export const majorValue = (minor: number, currency: string | null | undefined): number => Number(fromMinor(minor, currency));
