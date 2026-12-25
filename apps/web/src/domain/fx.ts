import { convertMinor, namedCurrency } from './currency';

// The one way an amount reaches another currency. A figure never comes without a rate: no rate is `noRate`, and a
// sum lists such amounts as missing instead of adding them as they stand.

/** minor units of its own currency */
export interface Money {
  cents: number;
  currency: string;
}

export type RateSource = 'ECB' | 'manual';

export interface RateBook {
  /** units of `to` one `from` buys, the fixing day it stands for and where it came from; null when nothing is known.
   *  `on` is the flow's 'YYYY-MM-DD', or 'latest' for the newest fixing */
  between(from: string, to: string, on: string): { rate: number; on: string; source: RateSource } | null;
}

export type Converted =
  | { kind: 'same'; cents: number }
  | { kind: 'confirmed'; cents: number }
  | { kind: 'estimated'; cents: number; rate: number; on: string; source: RateSource }
  | { kind: 'noRate' };

/** `actual` is a stated counterpart in `to` (a link's other side, a transfer's other leg): it wins over any rate */
export function convert(money: Money, to: string, on: string, book: RateBook, actual?: Money): Converted {
  const [from, target] = [namedCurrency(money.currency), namedCurrency(to)];
  // an amount that names no currency was never in another one: it is read as it stands, not left out for want of a rate
  if (!from || !target || from === target) return { kind: 'same', cents: money.cents };
  if (actual && namedCurrency(actual.currency) === target && Number.isFinite(actual.cents)) return { kind: 'confirmed', cents: actual.cents };
  if (!Number.isFinite(money.cents)) return { kind: 'noRate' };
  const found = book.between(money.currency, to, on);
  if (!found || !Number.isFinite(found.rate) || found.rate <= 0) return { kind: 'noRate' };
  try {
    const cents = convertMinor(money.cents, money.currency, to, 1, found.rate);
    return { kind: 'estimated', cents, rate: found.rate, on: found.on, source: found.source };
  } catch {
    // past a safe integer no figure is exact enough to show
    return { kind: 'noRate' };
  }
}

/** a sum in one currency; an amount without a rate is in `missing`, never in `cents` */
export function sumIn(
  items: readonly { money: Money; on: string; actual?: Money }[],
  to: string,
  book: RateBook,
): { cents: number; estimated: boolean; missing: Money[] } {
  let cents = 0;
  let estimated = false;
  const missing: Money[] = [];
  for (const item of items) {
    // an account whose bank states no balance carries none: it adds nothing and is not missing a rate
    if (!Number.isFinite(item.money.cents) || item.money.cents === 0) continue;
    const out = convert(item.money, to, item.on, book, item.actual);
    if (out.kind === 'noRate') {
      missing.push(item.money);
    } else {
      cents += out.cents;
      estimated = estimated || out.kind === 'estimated';
    }
  }
  return { cents, estimated, missing };
}
