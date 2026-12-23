import { createContext, useCallback, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@/db/useQuery';
import { useData } from '@/app/data';
import { useSession } from '@/app/session';
import { useRateBook } from '@/application/fxBook';
import { convert } from '@/domain/fx';
import type { RateBook } from '@/domain/fx';
import { useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { fmtCents } from '@/lib/money';
import { dayView, readFxCache, readManualRates } from '@/lib/rates';
import type { DisplayContext } from '@/lib/rates';
import { MASK, useHideSensitive } from '@/features/privacy/sensitive';

export interface DisplayMoney {
  displayCurrency: string | null;
  display: DisplayContext | null;
  fmt: (cents: number, currency: string, opts?: { sign?: boolean; date?: string }) => string;
  /** the rate book fills every day the device holds; kept for the lists that still name their dates */
  ensureDates: (dates: readonly string[]) => void;
  /** #530: the device hides the sensitive figures */
  hideSensitive: boolean;
  /** `fmt` for a sensitive figure (balances and totals built from them): stars while hidden;
   * `asRecorded` keeps the figure in its own currency, skipping the display lens */
  fmtSensitive: (cents: number, currency: string, opts?: { sign?: boolean; date?: string; asRecorded?: boolean }) => string;
  /** the same rule for a formatter a screen already holds (a chart's scale, a currency-bound `money`) */
  sensitive: <A extends unknown[]>(format: (...args: A) => string) => (...args: A) => string;
}

/** an amount in the display currency: a dated row at its own day's rate, a balance at the latest, an estimate marked ≈;
 *  with no rate the amount stays in its own currency */
export function fmtThroughLens(
  cents: number,
  currency: string,
  lang: Lang,
  target: string | null,
  book: RateBook,
  opts?: { sign?: boolean; date?: string },
): string {
  if (!target || !Number.isFinite(cents)) return fmtCents(cents, currency, lang, opts);
  const out = convert({ cents, currency }, target, opts?.date ?? 'latest', book);
  if (out.kind === 'estimated') return `≈ ${fmtCents(out.cents, target, lang, opts)}`;
  return out.kind === 'noRate' ? fmtCents(cents, currency, lang, opts) : fmtCents(out.cents, target, lang, opts);
}

const NO_DAYS = { days: {} };
const NO_FETCH = (): void => undefined;

// subscriptions live once in the provider: per-row hooks re-read the rates cache on every write and slowed sync pulls
function useDisplayMoneyStandalone(): DisplayMoney {
  const { lang } = useLang();
  const { store } = useData();
  const online = useSession((s) => s.identity?.kind === 'user');
  const profile = useQuery(
    store,
    async () => (await store.metaGet('profile'))?.value as { displayCurrency?: string } | undefined,
    [],
  );
  const displayCurrency = profile?.displayCurrency ?? null;
  const book = useRateBook();
  const cache = useQuery(store, async () => readFxCache(store), [], undefined, 'rates:fx');
  const manual = useQuery(store, async () => readManualRates(store), [], undefined, 'rates:manual');

  // the older sums read the same sources as the book: an identity that never calls out has its typed pairs only
  const display: DisplayContext | null = useMemo(
    () => (displayCurrency && cache ? { currency: displayCurrency, cache: online ? dayView(cache) : NO_DAYS, manual: manual ?? {} } : null),
    [displayCurrency, cache, manual, online],
  );

  const fmt = useCallback(
    (cents: number, currency: string, opts?: { sign?: boolean; date?: string }) =>
      fmtThroughLens(cents, currency, lang, displayCurrency, book, opts),
    [book, displayCurrency, lang],
  );

  const hideSensitive = useHideSensitive((s) => s.on);
  const fmtSensitive = useCallback<DisplayMoney['fmtSensitive']>(
    (cents, currency, opts) => {
      if (hideSensitive) return MASK;
      return opts?.asRecorded ? fmtCents(cents, currency, lang, opts) : fmt(cents, currency, opts);
    },
    [hideSensitive, fmt, lang],
  );
  const sensitive = useCallback(
    <A extends unknown[]>(format: (...args: A) => string) =>
      (...args: A): string => (hideSensitive ? MASK : format(...args)),
    [hideSensitive],
  );

  return useMemo(
    () => ({ displayCurrency, display, fmt, ensureDates: NO_FETCH, hideSensitive, fmtSensitive, sensitive }),
    [displayCurrency, display, fmt, hideSensitive, fmtSensitive, sensitive],
  );
}

const DisplayMoneyContext = createContext<DisplayMoney | null>(null);

export function DisplayMoneyProvider({ children }: Readonly<{ children: ReactNode }>) {
  const value = useDisplayMoneyStandalone();
  return <DisplayMoneyContext.Provider value={value}>{children}</DisplayMoneyContext.Provider>;
}

export function useDisplayMoney(): DisplayMoney {
  const ctx = useContext(DisplayMoneyContext);
  const { lang } = useLang();
  // outside the provider (odd mounts, isolated tests): plain fmtCents,
  // zero store subscriptions — never silently recreate the heavy path
  const fallback = useMemo<DisplayMoney>(() => {
    const fmt: DisplayMoney['fmt'] = (cents, currency, opts) => fmtCents(cents, currency, lang, opts);
    return {
      displayCurrency: null,
      display: null,
      fmt,
      ensureDates: NO_FETCH,
      hideSensitive: false,
      fmtSensitive: fmt,
      sensitive: (format) => format,
    };
  }, [lang]);
  return ctx ?? fallback;
}
