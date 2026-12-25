import { MunniDB, identityDbName } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import type { StorageBackend } from '@/db/backend';
import { visibleTransactions } from '@/db/joined';
import { readSwSession } from './swSync';
import { budgetOptsFor, budgetStatus } from '@/domain/budgets';
import { buildCatalog, visibleCategoryRows } from '@/domain/catalog';
import { localIsoDay } from '@/domain/periods';
import { storedRateBook } from '@/application/storedRates';
import { fmtCents } from '@/lib/money';
import type { Lang } from '@/i18n';

const LANGS: readonly Lang[] = ['en', 'nl', 'tr'];

// the server never learns about budgets, so evaluation runs on the device: the service worker after a bank-push
// pre-sync, the app once per open for typed spending; one alert per budget per period, marked in shared meta

interface BudgetTexts {
  title: string;
  /** placeholders: name, pct */
  warn: string;
  /** placeholders: name, amount */
  over: string;
}

const TEXTS: Record<string, BudgetTexts> = {
  en: {
    title: 'munni',
    warn: '{name}: {pct}% of the budget used',
    over: '{name} is {amount} over budget',
  },
  nl: {
    title: 'munni',
    warn: '{name}: {pct}% van het budget gebruikt',
    over: '{name} is {amount} over het budget',
  },
  tr: {
    title: 'munni',
    warn: '{name}: bütçenin %{pct}’i kullanıldı',
    over: '{name} bütçeyi {amount} aştı',
  },
};

export interface BudgetAlert {
  title: string;
  body: string;
  /** coalescing tag, unique per budget+period */
  tag: string;
  url: string;
}

const markerKey = (budgetId: string, periodStart: string) => `budgetNotified_${budgetId}_${periodStart}`;

export async function collectBudgetAlerts(
  store: StorageBackend,
  spaceId: string,
  lang: string,
  today = localIsoDay(),
): Promise<BudgetAlert[]> {
  const safeLang: Lang = LANGS.find((known) => known === lang) ?? 'en';
  const texts = TEXTS[safeLang];
  const budgets = (await store.bySpace('budget', spaceId)).filter(
    (b) => b.deleted === 0 && b.active === 1 && (b.notifyAtPct ?? 0) > 0,
  );
  if (budgets.length === 0) return [];

  // the space's VIEW (own rows + attached feeds), the same rows the budgets screen counts
  const [allSpaces, allCategories, txs, space] = await Promise.all([
    store.allRows('space'),
    store.allRows('category'),
    visibleTransactions(store, spaceId),
    store.get('space', spaceId),
  ]);
  const spaces = allSpaces.filter((s) => s.deleted === 0);
  const categoryRows = allCategories.filter((c) => c.deleted === 0);
  const visible = visibleCategoryRows(spaces, categoryRows, spaceId);
  const doc = ((await store.metaGet('catalog'))?.value as import('@/domain/catalogDoc').CatalogDoc | undefined) ?? (await import('@/generated/catalogBaseline')).CATALOG_BASELINE;
  const catalog = buildCatalog(visible.rows, visible.sharedScope, visible.hiddenMains, doc);
  const currency = space?.currency ?? 'EUR';
  // the rates the device already holds: a worker asks the server for none, and a budget holding a payment it has no
  // rate for is never warned about on a partial figure
  const lens = { currency, book: await storedRateBook(store, today) };

  const alerts: BudgetAlert[] = [];
  for (const budget of budgets) {
    const status = budgetStatus(budget, txs, catalog, today, lens, budgetOptsFor(space));
    if (status.missing.length > 0) continue;
    if (status.ratio * 100 < (budget.notifyAtPct ?? 0)) continue;
    const key = markerKey(budget.id, status.period.start);
    if (await store.metaGet(key)) continue;
    await store.metaPut(key, Date.now());
    const over = status.ratio > 1;
    const body = over
      ? texts.over.replace('{name}', budget.name).replace('{amount}', fmtCents(-status.leftCents, currency, safeLang))
      : texts.warn.replace('{name}', budget.name).replace('{pct}', String(Math.round(status.ratio * 100)));
    alerts.push({
      title: space?.name?.trim() || texts.title,
      body,
      tag: `budget-${budget.id}-${status.period.start}`,
      url: `./#/budgets/${budget.id}?space=${spaceId}`,
    });
  }
  return alerts;
}

export async function evaluateBudgetAlertsFromWorker(spaceId: string | undefined, lang: string): Promise<BudgetAlert[]> {
  if (!spaceId) return [];
  const session = await readSwSession();
  if (!session) return [];
  const store = new DexieBackend(new MunniDB(identityDbName(session.identityKey)));
  try {
    return await collectBudgetAlerts(store, spaceId, lang);
  } finally {
    store.close();
  }
}
