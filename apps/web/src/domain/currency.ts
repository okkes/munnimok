// Every `…Cents` amount, stored or in code, is a whole number of minor units of its row's own currency, never hundredths of any.
// A number argument is read by its shortest round-trip text, exact for a decimal of at most 15 significant digits; pass text
// for more. Past a safe integer a function throws rather than lose digits; only toMinor, which reads outside text, answers null.

/** the codes ISO 4217 gives a minor unit other than two decimals; every other code has two. Not the runtime's CLDR
 *  digits: CLDR gives HUF and IQD none, ISO gives them two and three */
export const ISO_MINOR_UNITS: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(
    ['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'].map(
      (code) => [code, 0],
    ),
  ),
  ...Object.fromEntries(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'].map((code) => [code, 3])),
  CLF: 4,
  UYW: 4,
});

const codeOf = (currency: string | null | undefined): string => (currency ?? '').trim().toUpperCase();

// ISO 4217's own code for "no currency": what a bank states for a wallet that has none of its own
const NO_CURRENCY = 'XXX';

/** the currency a row or an account names, in capitals; '' where it names none. What names none is read in the
 *  currency it is asked in, as it stands: there is nothing to convert it from */
export const namedCurrency = (currency: string | null | undefined): string => {
  const code = codeOf(currency);
  return code === NO_CURRENCY ? '' : code;
};

/** the bank's own word for "no currency", not a value that says nothing at all */
export const statesNoCurrency = (currency: string | null | undefined): boolean => codeOf(currency) === NO_CURRENCY;

/** how many decimals the currency's minor unit has; two for any code ISO 4217 gives none (XXX) or that is unknown */
export function minorUnits(currency: string | null | undefined): number {
  return ISO_MINOR_UNITS[codeOf(currency)] ?? 2;
}

/** how many minor units make one major unit: 1 for JPY, 100 for EUR, 1000 for KWD */
export const minorFactor = (currency: string | null | undefined): number => 10 ** minorUnits(currency);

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

/** a major amount written in code (a threshold, a step) in minor units, half away from zero; throws where toMinor answers null */
export function minorOfMajor(major: number, currency: string | null | undefined): number {
  const minor = toMinor(major, currency);
  if (minor === null) throw new RangeError(`not a major amount within a safe integer: ${major}`);
  return minor;
}

/** a number as its shortest round-trip decimal text, never with an exponent: 1e-7 is "0.0000001" */
export function decimalText(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`not a number: ${value}`);
  return plainDecimal(String(value));
}

/** digits / 10^scale, so a decimal is worked on whole */
interface Exact {
  readonly digits: bigint;
  readonly scale: number;
}

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const pow10 = (exponent: number): bigint => 10n ** BigInt(exponent);

function exact(value: number | string, what: string): Exact {
  const match = typeof value === 'number' && !Number.isFinite(value) ? null : DECIMAL.exec(plainDecimal(String(value).trim()));
  if (!match || (match[2] === '' && !match[3])) throw new RangeError(`${what} is no decimal: ${value}`);
  const [, sign, whole, fraction = ''] = match;
  const magnitude = BigInt((whole || '0') + fraction);
  return { digits: sign === '-' ? -magnitude : magnitude, scale: fraction.length };
}

/** past a safe integer the number given may already be another than the one meant */
function exactMinor(minor: number): Exact {
  if (Math.abs(minor) > Number.MAX_SAFE_INTEGER) throw new RangeError(`minor amount past a safe integer: ${minor}`);
  return exact(minor, 'minor amount');
}

function positive(value: number | string, what: string): Exact {
  const read = exact(value, what);
  if (read.digits <= 0n) throw new RangeError(`${what} must be above zero: ${value}`);
  return read;
}

/** a quotient to a whole number, half away from zero; the denominator is above zero */
function divideRounded(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const rest = numerator % denominator;
  if (2n * (rest < 0n ? -rest : rest) < denominator) return quotient;
  return numerator < 0n ? quotient - 1n : quotient + 1n;
}

function safe(value: bigint, what: string): number {
  if (value > SAFE || value < -SAFE) throw new RangeError(`${what} past a safe integer: ${value}`);
  return Number(value);
}

/** a minor amount to the nearest whole `step` of major units, half away from zero; a step must be whole minor units */
export function roundToMajor(minor: number, currency: string | null | undefined, step: number | string = 1): number {
  const amount = exactMinor(minor);
  const size = positive(step, 'step');
  const scaled = size.digits * pow10(minorUnits(currency));
  if (scaled % pow10(size.scale) !== 0n) throw new RangeError(`step ${step} is no whole number of minor units of ${currency}`);
  const unit = scaled / pow10(size.scale);
  return safe(divideRounded(amount.digits, unit * pow10(amount.scale)) * unit, 'rounded amount');
}

/**
 * Minor units of `from` in minor units of `to`, exact on the decimal digits and rounded once, half away from zero. Each rate
 * is the units of its currency one euro buys; a manual pair where one `from` buys r `to` is the rates 1 and r.
 */
export function convertMinor(
  minor: number,
  from: string,
  to: string,
  ratePerEurFrom: number | string,
  ratePerEurTo: number | string,
): number {
  const amount = exactMinor(minor);
  if (codeOf(from) === codeOf(to)) return safe(divideRounded(amount.digits, pow10(amount.scale)), 'amount');
  const rateFrom = positive(ratePerEurFrom, 'rate');
  const rateTo = positive(ratePerEurTo, 'rate');
  const numerator = amount.digits * rateTo.digits * pow10(rateFrom.scale + minorUnits(to));
  const denominator = rateFrom.digits * pow10(amount.scale + rateTo.scale + minorUnits(from));
  return safe(divideRounded(numerator, denominator), 'converted amount');
}

/**
 * amount × factor ÷ divisor in minor units of the currency, rounded once, half away from zero: a quantity times a unit
 * price, a percent (divisor 100), a period's loan interest (divisor 100 × periods a year). A number amount is minor
 * units; text is a major amount, such as a unit price finer than the currency's minor unit.
 */
export function mulDecimal(
  amount: number | string,
  factor: number | string,
  currency: string | null | undefined,
  divisor: number | string = 1,
): number {
  const base = typeof amount === 'number' ? exactMinor(amount) : exact(amount, 'major amount');
  const shift = typeof amount === 'number' ? 0 : minorUnits(currency);
  const by = exact(factor, 'factor');
  const per = positive(divisor, 'divisor');
  const numerator = base.digits * by.digits * pow10(shift + per.scale);
  const denominator = per.digits * pow10(base.scale + by.scale);
  return safe(divideRounded(numerator, denominator), 'product');
}

/** a minor amount in hundredths of the major unit, the scale every currency had before its own: identities built from an
 *  amount (statement refs, import ids) keep it, so a statement imported again finds the rows it made before */
export function legacyHundredths(minor: number, currency: string | null | undefined): number {
  const amount = exactMinor(minor);
  return safe(divideRounded(amount.digits * 100n, pow10(amount.scale + minorUnits(currency))), 'hundredths');
}
