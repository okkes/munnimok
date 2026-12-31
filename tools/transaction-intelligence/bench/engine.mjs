import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BENCH = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(BENCH, '..', '..', '..');
const WEB = path.join(REPO, 'apps', 'web');

/** the app's own modules, never a copy: the only file here that knows how the app is asked */
export async function openEngine() {
  const { createServer } = await import(pathToFileURL(createRequire(path.join(WEB, 'package.json')).resolve('vite')).href);
  const server = await createServer({
    root: WEB,
    configFile: false,
    // out of node_modules: in a worktree that folder is another checkout's
    cacheDir: path.join(os.tmpdir(), 'munni-bench-vite'),
    logLevel: 'error',
    appType: 'custom',
    resolve: { alias: { '@': path.join(WEB, 'src') } },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const load = (name) => server.ssrLoadModule(`/src/domain/${name}.ts`);
  const [categories, catalog, keys, memory, prediction, suggest] = await Promise.all(
    ['categories', 'catalog', 'merchantKey', 'merchantMemory', 'predictCategory', 'reviewSuggest'].map(load),
  );
  const cats = catalog.buildCatalog([], false);
  const scope = prediction.guessScope(cats, null);

  /** what the review pass would file a payment under, for a person with one checking account and nothing else */
  function answer(row, own) {
    const facts = { merchant: row.merchant, description: row.description, amountCents: row.amountCents };
    const found = prediction.predictTx({ ...facts, scope, memory: { own, others: new Map() }, sourceAccountType: 'checking' });
    const tx = { ...facts, id: row.id, accountId: 'bench', txType: row.amountCents < 0 ? 'expense' : 'income' };
    const draft = suggest.suggestDraft(tx, { cats, accounts: [], sourceType: 'checking', prediction: found });
    return draft.catId ?? categories.UNCATEGORIZED_ID;
  }

  return {
    answer,
    speaksFor: (country) => prediction.setPredictionCountry(country),
    merchantKey: keys.merchantKey,
    remember: (rows) => memory.buildMerchantMemory(rows.map((row) => ({ merchant: row.merchant, catId: row.expect, needsReview: 0, date: row.date, amountCents: row.amountCents }))),
    mainOf: categories.mainCatOf,
    /** a category a payment can be filed under: a main is a heading */
    isSub: (id) => !!categories.CATEGORY_BY_ID.get(id)?.parentId,
    close: () => server.close(),
  };
}
