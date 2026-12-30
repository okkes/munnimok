import type { AssetClass, HoldingRow, LotRow, QuoteCacheRow } from '@/db/types';
import { decimalText, mulDecimal } from './currency';
import { convert, sumIn } from './fx';
import type { Money, RateBook } from './fx';
import { addExact, exactPrice } from './unitPrice';
import type { UnitPrice } from './unitPrice';

// average-cost method: sells release cost proportionally; dividends and fees do not touch the cost basis

export interface Position {
  qty: number;
  costCents: number;
  realizedCents: number;
  dividendCents: number;
  feeCents: number;
}

export function positionOf(lots: readonly LotRow[]): Position {
  const ordered = [...lots].filter((l) => l.deleted === 0).sort((a, b) => a.date.localeCompare(b.date));
  let qty = 0;
  let cost = 0;
  let realized = 0;
  let dividends = 0;
  let fees = 0;
  for (const lot of ordered) {
    switch (lot.kind) {
      case 'buy': {
        qty = addExact(qty, lot.quantity ?? 0);
        cost += Math.abs(lot.totalCents);
        break;
      }
      case 'sell': {
        const sold = Math.min(lot.quantity ?? 0, qty);
        const avg = qty > 0 ? cost / qty : 0;
        const released = avg * sold;
        realized += Math.abs(lot.totalCents) - released;
        qty = addExact(qty, -sold);
        cost -= released;
        break;
      }
      case 'dividend':
        dividends += Math.abs(lot.totalCents);
        break;
      case 'fee':
        fees += Math.abs(lot.totalCents);
        break;
    }
  }
  return {
    qty,
    costCents: Math.round(cost),
    realizedCents: Math.round(realized),
    dividendCents: dividends,
    feeCents: fees,
  };
}


export const quoteKey = (holding: Pick<HoldingRow, 'priceSource' | 'priceKey'>): string | null =>
  holding.priceSource && holding.priceSource !== 'manual' && holding.priceKey
    ? `${holding.priceSource}:${holding.priceKey}`
    : null;

const CURRENCY = /^[A-Z]{3}$/;

/** a quote's price as it was quoted, in its own currency; null for a code that is no plain currency (a price in pence) */
function quotedPrice(quote: QuoteCacheRow): UnitPrice | null {
  if (!Number.isFinite(quote.price) || !CURRENCY.test(quote.currency)) return null;
  return { text: decimalText(quote.price), currency: quote.currency };
}

/** the quote in its own currency first; the hand-typed price, kept in the holding's currency, as the fallback */
export function holdingPrice(holding: HoldingRow, quotes: ReadonlyMap<string, QuoteCacheRow>): { price: UnitPrice; dayChangePct?: number } | null {
  const key = quoteKey(holding);
  const quote = key ? quotes.get(key) : undefined;
  const quoted = quote ? quotedPrice(quote) : null;
  if (quote && quoted) return { price: quoted, dayChangePct: quote.dayChangePct };
  // a price taken off by hand is stored as null
  if (holding.manualPriceCents == null) return null;
  const { currency } = holding;
  return { price: { text: exactPrice(holding.manualPriceCents, holding.manualPriceExact, currency), currency } };
}

export interface HoldingView {
  holding: HoldingRow;
  /** cost, realized, dividends and fees, in the holding's currency: the one its cost was booked in */
  position: Position;
  /** per unit, in the price's own currency, with every decimal it has */
  price: UnitPrice | null;
  /** quantity × price in the price's currency: what a total converts */
  worth: Money | null;
  /** the day's move of `worth`, in the same currency */
  dayChange: Money | null;
  /** the worth in the holding's currency; null while no price is known or no rate reaches that currency */
  valueCents: number | null;
  /** the value was converted from the price's currency */
  valueEstimated: boolean;
  dayChangeCents: number | null;
  /** value less cost, both in the holding's currency */
  gainCents: number | null;
  gainPct: number | null;
}

const dayMove = (cents: number, pct: number | undefined): number | null =>
  pct === undefined ? null : Math.round(cents - cents / (1 + pct / 100));

export function holdingView(holding: HoldingRow, lots: readonly LotRow[], quotes: ReadonlyMap<string, QuoteCacheRow>, book: RateBook): HoldingView {
  const position = positionOf(lots);
  const priced = holdingPrice(holding, quotes);
  const view: HoldingView = {
    holding,
    position,
    price: priced?.price ?? null,
    worth: null,
    dayChange: null,
    valueCents: null,
    valueEstimated: false,
    dayChangeCents: null,
    gainCents: null,
    gainPct: null,
  };
  if (!priced) return view;
  const currency = priced.price.currency;
  if (position.qty === 0) return { ...view, worth: { cents: 0, currency }, valueCents: 0 };
  const worthCents = mulDecimal(priced.price.text, position.qty, currency);
  const dayCents = dayMove(worthCents, priced.dayChangePct);
  const withWorth: HoldingView = { ...view, worth: { cents: worthCents, currency }, dayChange: dayCents === null ? null : { cents: dayCents, currency } };
  // a balance, not a flow: the value converts at the newest rate
  const inHolding = convert({ cents: worthCents, currency }, holding.currency, 'latest', book);
  if (inHolding.kind === 'noRate') return withWorth;
  const valueCents = inHolding.cents;
  const gainCents = valueCents - position.costCents;
  return {
    ...withWorth,
    valueCents,
    valueEstimated: inHolding.kind === 'estimated',
    dayChangeCents: dayMove(valueCents, priced.dayChangePct),
    gainCents,
    gainPct: position.costCents > 0 ? (gainCents / position.costCents) * 100 : null,
  };
}

export interface PortfolioTotals {
  /** the space's currency, as are the day change and the gain */
  totalCents: number;
  dayChangeCents: number | null;
  gainCents: number;
  /** a converted amount is part of the figures */
  estimated: boolean;
  /** priced holdings no rate brings into the space's currency: left out of every figure */
  notCounted: number;
  allocation: { assetClass: AssetClass; valueCents: number; share: number }[];
  /** a single holding above 40% of the pot */
  concentrated?: string;
  unpricedCount: number;
}

interface Counted {
  view: HoldingView;
  worth: Money;
  cents: number;
}

/** minor units of `to` at the newest rate; nothing is nothing in any currency, so zero asks no rate */
function atLatest(money: Money, to: string, book: RateBook): number | null {
  if (money.cents === 0) return 0;
  const out = convert(money, to, 'latest', book);
  return out.kind === 'noRate' ? null : out.cents;
}

/** a holding counts only when its value, in its own currency and in the space's, and its gain all have a rate */
function countable(view: HoldingView, currency: string, book: RateBook): Counted | null {
  if (!view.worth || view.valueCents === null) return null;
  const cents = atLatest(view.worth, currency, book);
  if (cents === null) return null;
  if (view.gainCents !== null && atLatest({ cents: view.gainCents, currency: view.holding.currency }, currency, book) === null) return null;
  return { view, worth: view.worth, cents };
}

export function portfolioTotals(views: readonly HoldingView[], currency: string, book: RateBook): PortfolioTotals {
  const active = views.filter((v) => v.holding.archived !== 1);
  const counted: Counted[] = [];
  let notCounted = 0;
  for (const view of active) {
    if (!view.worth) continue;
    const entry = countable(view, currency, book);
    if (entry) counted.push(entry);
    else notCounted += 1;
  }
  const latest = (money: Money) => ({ money, on: 'latest' });
  const value = sumIn(counted.map((c) => latest(c.worth)), currency, book);
  const gain = sumIn(
    counted.flatMap((c) => (c.view.gainCents === null ? [] : [latest({ cents: c.view.gainCents, currency: c.view.holding.currency })])),
    currency,
    book,
  );
  const moved = counted.flatMap((c) => (c.view.dayChange ? [latest(c.view.dayChange)] : []));
  const day = sumIn(moved, currency, book);

  const totalCents = value.cents;
  const byClass = new Map<AssetClass, number>();
  for (const { view, cents } of counted) byClass.set(view.holding.assetClass, (byClass.get(view.holding.assetClass) ?? 0) + cents);
  const allocation = [...byClass.entries()].map(([assetClass, valueCents]) => ({ assetClass, valueCents, share: totalCents > 0 ? valueCents / totalCents : 0 }));
  allocation.sort((a, b) => b.valueCents - a.valueCents);
  const concentrated = counted.find((c) => totalCents > 0 && c.cents / totalCents > 0.4)?.view.holding.name;
  return {
    totalCents,
    dayChangeCents: moved.length > 0 ? day.cents : null,
    gainCents: gain.cents,
    estimated: value.estimated || gain.estimated || day.estimated || counted.some((c) => c.view.valueEstimated),
    notCounted,
    allocation,
    concentrated,
    unpricedCount: active.filter((v) => v.worth === null).length,
  };
}
