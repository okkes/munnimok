import { minorUnits, toMinor } from '@/domain/currency';

/** "1", "234", "567" is "1234567"; null unless every group after the first has three digits */
const joinGroups = (groups: readonly string[]): string | null =>
  /^\d{1,3}$/.test(groups[0]) && groups.slice(1).every((group) => /^\d{3}$/.test(group)) ? groups.join('') : null;

/** the number with '.' as its decimal mark and no grouping. Both marks: the last one is the decimal mark. One mark groups
 *  thousands when it repeats, or stands before exactly three digits after one to three that do not start with 0, unless
 *  the currency has three decimals or more: there "1,234" is one and a bit */
function plainNumber(body: string, decimals: number): string | null {
  if (!/^[\d.,]+$/.test(body) || !/\d/.test(body)) return null;
  const point = body.lastIndexOf('.');
  const comma = body.lastIndexOf(',');
  if (point >= 0 && comma >= 0) {
    const mark = point > comma ? '.' : ',';
    const pieces = body.split(mark);
    if (pieces.length !== 2) return null;
    const whole = joinGroups(pieces[0].split(mark === '.' ? ',' : '.'));
    return whole === null ? null : `${whole}.${pieces[1]}`;
  }
  const pieces = body.split(point >= 0 ? '.' : ',');
  if (pieces.length > 2) return joinGroups(pieces);
  const [whole, fraction = ''] = pieces;
  if (fraction.length === 3 && decimals < 3 && /^[1-9]\d{0,2}$/.test(whole)) return whole + fraction;
  return fraction ? `${whole}.${fraction}` : whole;
}

/** a statement's amount in minor units of its currency, whichever language the export was made in; half away from
 *  zero past the currency's decimals; null for what is no amount */
export function statementMinor(raw: string, currency: string): number | null {
  const text = raw.trim();
  const unsigned = text.startsWith('-') || text.startsWith('+') ? text.slice(1) : text;
  const plain = plainNumber(unsigned, minorUnits(currency));
  if (plain === null) return null;
  return toMinor(text.startsWith('-') ? `-${plain}` : plain, currency);
}
