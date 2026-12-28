import { useEffect, useMemo, useRef } from 'react';
import { localToday } from './recurring';
import { refreshRates, useRateBook } from './fxBook';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { readSessionIdentity } from '@/app/session';
import { holdingView, portfolioTotals, quoteKey } from '@/domain/portfolio';
import type { HoldingView, PortfolioTotals } from '@/domain/portfolio';
import { parseDegiroPortfolio, parseDegiroTransactions } from '@/domain/degiro';
import { logActivity, logRowActivity } from './activity';
import type { ParsedHolding } from '@/domain/degiro';
import type { HoldingRow, LotRow } from '@/db/types';
import { apiFetch } from '@/lib/api';

const QUOTE_STALE_MS = 15 * 60 * 1000;
const CURRENCY = /^[A-Z]{3}$/;

/** live quotes are a signed-in convenience: demo/offline stay silent */
export const quotesAvailable = (): boolean => readSessionIdentity()?.kind === 'user';

export interface PortfolioModel {
  views: HoldingView[];
  totals: PortfolioTotals;
  /** the currency of the totals: the space's own; each holding's figures are in the holding's currency */
  currency: string;
}

export function usePortfolio(): PortfolioModel | undefined {
  const { store, spaceId } = useData();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const holdings = useQuery(
    store,
    async () => {
      const rows = (await store.bySpace('holding', spaceId)).filter((h) => h.deleted === 0);
      rows.sort((a, b) => (a.archived ?? 0) - (b.archived ?? 0) || a.name.localeCompare(b.name));
      return rows;
    },
    [spaceId],
  );
  const lots = useQuery(
    store,
    async () => (await store.bySpace('lot', spaceId)).filter((l) => l.deleted === 0),
    [spaceId],
  );
  const quotes = useQuery(store, async () => store.quoteCacheAll(), []);
  const book = useRateBook();

  // the device's rates cover the currencies its accounts hold; a holding or a quote may name another
  const wanted = useMemo(() => {
    const codes = new Set([...(holdings ?? []).map((h) => h.currency), ...(quotes ?? []).map((q) => q.currency)]);
    return [...codes].filter((code) => CURRENCY.test(code)).sort((a, b) => a.localeCompare(b)).join(',');
  }, [holdings, quotes]);
  useEffect(() => {
    if (wanted) void refreshRates(store, { from: localToday(), currencies: wanted.split(',') }).catch(() => undefined);
  }, [store, wanted]);

  return useMemo(() => {
    if (!holdings || !lots || !quotes) return undefined;
    const quoteMap = new Map(quotes.map((q) => [q.key, q]));
    const currency = space?.currency ?? 'EUR';
    const byHolding = new Map<string, LotRow[]>();
    for (const lot of lots) {
      const list = byHolding.get(lot.holdingId) ?? [];
      list.push(lot);
      byHolding.set(lot.holdingId, list);
    }
    const views = holdings.map((h) => holdingView(h, byHolding.get(h.id) ?? [], quoteMap, book));
    return { views, totals: portfolioTotals(views, currency, book), currency };
  }, [holdings, lots, quotes, space?.currency, book]);
}

interface QuotePayload {
  quotes: { key: string; price: number; currency: string; dayChangePct?: number }[];
}

export function useQuoteRefresh(): void {
  const { store, spaceId } = useData();
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current || !quotesAvailable() || !navigator.onLine) return;
    ran.current = true;
    void (async () => {
      const holdings = (await store.bySpace('holding', spaceId)).filter((h) => h.deleted === 0);
      const keys = new Set(holdings.map(quoteKey).filter((k): k is string => k !== null));
      if (keys.size === 0) return;

      const now = Date.now();
      const cached = new Map((await store.quoteCacheAll()).map((q) => [q.key, q]));
      const stale = [...keys].filter((key) => {
        const hit = cached.get(key);
        return !hit || now - Date.parse(hit.at) > QUOTE_STALE_MS;
      });
      if (stale.length === 0) return;

      const symbols = stale.filter((k) => k.startsWith('yahoo:')).map((k) => k.slice('yahoo:'.length));
      const coins = stale.filter((k) => k.startsWith('coingecko:')).map((k) => k.slice('coingecko:'.length));
      const params = new URLSearchParams();
      if (symbols.length > 0) params.set('symbols', symbols.join(','));
      if (coins.length > 0) params.set('coins', coins.join(','));
      const response = await apiFetch(`/quotes?${params.toString()}`);
      if (!response.ok) return;
      const payload = (await response.json()) as QuotePayload;
      const at = new Date().toISOString();
      await store.quoteCachePutAll(payload.quotes.map((q) => ({ key: q.key, price: q.price, currency: q.currency, dayChangePct: q.dayChangePct, at })));
    })().catch(() => undefined); // quotes are decoration; failures stay silent
  }, [store, spaceId]);
}

export interface DegiroImportResult {
  holdings: number;
  lots: number;
  /** entries the file gives no currency for, or another than their holding's */
  skipped: number;
}

export interface PortfolioOps {
  saveHolding: (id: string | null, fields: Partial<HoldingRow>) => Promise<string>;
  removeHolding: (id: string) => Promise<void>;
  addLot: (holdingId: string, fields: Partial<LotRow>) => Promise<void>;
  removeLot: (id: string) => Promise<void>;
  importDegiro: (files: readonly { name: string; text: string }[]) => Promise<DegiroImportResult>;
}

export function usePortfolioOps(): PortfolioOps {
  const { store, repo, spaceId } = useData();

  // a holding kept already is never rewritten: its lots are in its currency, whatever a later file states
  const upsertHolding = async (parsed: ParsedHolding): Promise<{ added: number; currency: string | null }> => {
    const kept = await store.get('holding', parsed.key);
    if (kept) return { added: 0, currency: kept.currency };
    if (parsed.currency === null) return { added: 0, currency: null };
    await repo.upsert('holding', spaceId, parsed.key, {
      name: parsed.name,
      isin: parsed.isin,
      assetClass: parsed.assetClass,
      currency: parsed.currency,
      priceSource: 'manual',
    });
    return { added: 1, currency: parsed.currency };
  };

  const importTransactionsFile = async (text: string): Promise<DegiroImportResult> => {
    const { holdings, lots } = parseDegiroTransactions(text);
    let holdingCount = 0;
    let lotCount = 0;
    let skipped = 0;
    const currencyOf = new Map<string, string | null>();
    for (const parsed of holdings) {
      const { added, currency } = await upsertHolding(parsed);
      holdingCount += added;
      currencyOf.set(parsed.key, currency);
    }
    for (const parsed of lots) {
      if (await store.get('lot', parsed.key)) continue;
      const totalCents = parsed.amount.cents;
      if (totalCents === null || parsed.amount.currency !== currencyOf.get(parsed.holdingKey)) {
        skipped += 1;
        continue;
      }
      await repo.upsert('lot', spaceId, parsed.key, {
        holdingId: parsed.holdingKey,
        kind: parsed.kind,
        date: parsed.date,
        quantity: parsed.quantity,
        totalCents,
      });
      lotCount += 1;
    }
    return { holdings: holdingCount, lots: lotCount, skipped };
  };

  const importPortfolioFile = async (text: string): Promise<DegiroImportResult> => {
    let holdingCount = 0;
    let lotCount = 0;
    let skipped = 0;
    for (const parsed of parseDegiroPortfolio(text)) {
      const { added, currency } = await upsertHolding(parsed);
      holdingCount += added;
      if (currency === null) {
        skipped += 1;
        continue;
      }
      // a position without transaction history opens at unknown cost
      const openKey = `deg:open:${parsed.key}`;
      const hasLots = (await store.bySpace('lot', spaceId)).some(
        (l) => l.holdingId === parsed.key && l.deleted === 0,
      );
      if (parsed.quantity && !hasLots && !(await store.get('lot', openKey))) {
        await repo.upsert('lot', spaceId, openKey, {
          holdingId: parsed.key,
          kind: 'buy',
          date: localToday(),
          quantity: parsed.quantity,
          totalCents: 0,
        });
        lotCount += 1;
      }
    }
    return { holdings: holdingCount, lots: lotCount, skipped };
  };

  const importDegiro = async (files: readonly { name: string; text: string }[]): Promise<DegiroImportResult> => {
    const total: DegiroImportResult = { holdings: 0, lots: 0, skipped: 0 };
    for (const file of files) {
      const isTransactions = /datum,tijd|date,time/i.test(file.text.slice(0, 200)) || /transaction/i.test(file.name);
      const result = isTransactions ? await importTransactionsFile(file.text) : await importPortfolioFile(file.text);
      total.holdings += result.holdings;
      total.lots += result.lots;
      total.skipped += result.skipped;
    }
    return total;
  };

  return {
    saveHolding: async (id, fields) => {
      const rowId = id ?? repo.newId();
      await repo.upsert('holding', spaceId, rowId, fields);
      void logRowActivity(store, repo, spaceId, 'holding', rowId, id ? 'holdingEdit' : 'holdingAdd', fields.name);
      return rowId;
    },
    removeHolding: async (id) => {
      await repo.atomic(async (set) => {
        await set.remove('holding', spaceId, id);
        const lots = (await set.store.bySpace('lot', spaceId)).filter((l) => l.holdingId === id && l.deleted === 0);
        for (const lot of lots) await set.remove('lot', spaceId, lot.id);
      });
      // a removed row keeps its name; the history never says "removed" of one that stayed
      await logRowActivity(store, repo, spaceId, 'holding', id, 'holdingRemove');
    },
    addLot: async (holdingId, fields) => {
      await repo.upsert('lot', spaceId, repo.newId(), { holdingId, ...fields });
      void logRowActivity(store, repo, spaceId, 'holding', holdingId, 'holdingEdit');
    },
    removeLot: async (id) => {
      const lot = await store.get('lot', id);
      await repo.remove('lot', spaceId, id);
      if (lot) void logRowActivity(store, repo, spaceId, 'holding', lot.holdingId, 'holdingEdit');
    },
    importDegiro: async (files) => {
      const total = await importDegiro(files);
      if (total.holdings + total.lots > 0) void logActivity(store, repo, spaceId, 'importRun');
      return total;
    },
  };
}
