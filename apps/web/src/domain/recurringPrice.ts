import type { RecurringRow } from '@/db/types';
import { costsTotal, cycleMonths } from './recurring';
import type { SpaceLens } from './spaceLens';

// derived, never stored: the linked transactions are the price history

export interface PriceChange {
  fromCents: number;
  toCents: number;
  sinceDate: string;
  /** how many charges the new price has seen so far */
  chargesSince: number;
}

// a price is what two charges in a row agree on: a lone charge of another amount (a deductible, a proration) is a
// one-off and no price to have changed from — it used to be read as the old price (#682)
function priceBefore(earlier: readonly number[]): number | null {
  for (let at = earlier.length - 1; at > 0; at--) {
    if (earlier[at] === earlier[at - 1]) return earlier[at];
  }
  // no two agree: one earlier charge is all the history there is, more than one says nothing
  return earlier.length === 1 ? earlier[0] : null;
}

// SUSTAINED = the two newest charges agree; one-off deltas (proration, a partial refund month) never trigger.
// Only charges in the cost's own `currency` (`recurringCurrency`) speak: a converted one moves with the rate every month
export function detectPriceChange(
  charges: readonly { date: string; amountCents: number; currency: string }[],
  currency: string,
): PriceChange | null {
  const paid = charges
    .filter((charge) => charge.amountCents < 0 && charge.currency === currency)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (paid.length < 3) return null;
  const amounts = paid.map((charge) => -charge.amountCents);
  const newAmount = amounts.at(-1)!;
  if (amounts.at(-2) !== newAmount) return null;

  let start = amounts.length - 2;
  while (start > 0 && amounts[start - 1] === newAmount) start--;
  if (start === 0) return null;
  const fromCents = priceBefore(amounts.slice(0, start));
  if (fromCents === null || fromCents === newAmount) return null;
  return { fromCents, toCents: newAmount, sinceDate: paid[start].date, chargesSince: amounts.length - start };
}

/** a change is news for this many charges at the new price; after them the new price is simply the price */
export const PRICE_NEWS_CHARGES = 3;

/** the cost's own amount still says the old price: there is something for the person to do */
export const priceUpdateWaits = (rec: Pick<RecurringRow, 'amountCents'>, change: PriceChange | null): boolean =>
  !!change && change.toCents !== rec.amountCents;

/** worth telling on the cost's own screen: an update that waits, or a change that is still news */
export const priceChangeTold = (rec: Pick<RecurringRow, 'amountCents'>, change: PriceChange | null): change is PriceChange =>
  !!change && (priceUpdateWaits(rec, change) || change.chargesSince <= PRICE_NEWS_CHARGES);

export const yearlyCents = (rec: Pick<RecurringRow, 'amountCents' | 'every' | 'everyN'>): number =>
  Math.round((rec.amountCents * 12) / cycleMonths(rec));

/** a year of the luxury costs among these, each by its own rhythm and counted once: a period in view is not always
 *  a month, so twelve of it is no year. In the space's currency, each cost at the newest rate */
export function luxuryYearlyCents(recs: readonly Pick<RecurringRow, 'id' | 'amountCents' | 'currency' | 'every' | 'everyN' | 'luxury'>[], space: SpaceLens) {
  const once = new Map(recs.filter((rec) => rec.luxury === 1).map((rec) => [rec.id, rec]));
  return costsTotal([...once.values()].map((rec) => ({ rec, cents: yearlyCents(rec) })), space);
}

/** a sustained change expressed as yearly impact (positive = pricier) */
export const yearlyDeltaCents = (
  rec: Pick<RecurringRow, 'every' | 'everyN'>,
  change: PriceChange,
): number => Math.round(((change.toCents - change.fromCents) * 12) / cycleMonths(rec));
