import { LOCALES } from '@/i18n';
import type { Lang } from '@/i18n';
import { majorValue } from '@/domain/currency';
import { localDate } from '@/domain/periods';
import type { Period } from '@/domain/periods';

/** the money locales (lib/money's choice: en-IE spells the euro the Irish way) */
const MONEY_LOCALE: Record<Lang, string> = { en: 'en-IE', nl: 'nl-NL', tr: 'tr-TR' };

/** "€808", "€1.9K", "€12K": whole units under a thousand, one decimal up to ten thousand,
 *  none beyond; ICU places the symbol */
export function compactMoney(cents: number, currency: string, lang: Lang): string {
  const major = majorValue(cents, currency);
  const abs = Math.abs(major);
  const noCurrency = !currency || currency === 'XXX'; // #254: a wallet without a bound currency
  return new Intl.NumberFormat(MONEY_LOCALE[lang], {
    ...(noCurrency ? {} : { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }),
    notation: 'compact',
    maximumFractionDigits: abs >= 10_000 || abs < 1_000 ? 0 : 1,
  }).format(major);
}

export const fmtDay = (iso: string, lang: Lang): string =>
  localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' });

export const periodRangeText = (period: Period, lang: Lang): string => `${fmtDay(period.start, lang)} – ${fmtDay(period.end, lang)}`;

export const truncateLabel = (text: string, max = 10): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

export type GraphView = 'periods' | 'compare' | 'breakdown';
export const GRAPH_VIEWS: readonly GraphView[] = ['periods', 'compare', 'breakdown'];

/** each card remembers its view on this device */
const viewKey = (spaceId: string, graphId: string) => `munni_trend_view_${spaceId}_${graphId}`;

export function recallGraphView(spaceId: string, graphId: string): GraphView {
  try {
    const stored = localStorage.getItem(viewKey(spaceId, graphId));
    return GRAPH_VIEWS.includes(stored as GraphView) ? (stored as GraphView) : 'periods';
  } catch {
    return 'periods'; // storage blocked (private mode) — the default view is fine
  }
}

export function rememberGraphView(spaceId: string, graphId: string, view: GraphView): void {
  try {
    localStorage.setItem(viewKey(spaceId, graphId), view);
  } catch {
    // storage blocked — the view simply does not persist
  }
}
