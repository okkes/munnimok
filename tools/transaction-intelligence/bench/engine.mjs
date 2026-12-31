import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BENCH = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(BENCH, '..', '..', '..');
const WEB = path.join(REPO, 'apps', 'web');
const BUILD = path.resolve(BENCH, '..', 'build');
export const BUILT_PACK = path.resolve(BENCH, '..', 'out', 'pack.json');

/** who is asked after the person's own history: today's predictor, the knowledge pack, or one where the other knows nothing */
export const ORDERS = ['app', 'pack', 'pack+app', 'app+pack'];

/** the app's own modules, never a copy: the only file here that knows how the app is asked */
export async function openEngine({ order = 'app', packFile = BUILT_PACK } = {}) {
  if (!ORDERS.includes(order)) throw new Error(`--with is one of ${ORDERS.join(', ')}`);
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
  const built = (name) => server.ssrLoadModule(`/@fs/${path.join(BUILD, name).replaceAll('\\', '/')}`);
  const [categories, catalog, keys, memory, prediction, suggest, matrix] = await Promise.all(
    ['categories', 'catalog', 'merchantKey', 'merchantMemory', 'predictCategory', 'reviewSuggest', 'txType'].map(load),
  );
  const cats = catalog.buildCatalog([], false);
  const scope = prediction.guessScope(cats, null);

  let fromPack = () => null;
  if (order !== 'app') {
    if (!fs.existsSync(packFile)) throw new Error('there is no pack to ask: run build/build.mjs first, or name one with --pack');
    const [{ readPack }, { treeVersion }] = await Promise.all([built('readPack.ts'), built('treeVersion.ts')]);
    const pack = JSON.parse(fs.readFileSync(packFile, 'utf8'));
    if (pack.tree !== treeVersion(categories.BUILTIN_CATEGORIES)) throw new Error('the pack was built against another category tree: run build/build.mjs again');
    // a pack's category goes the way a keyword's does: it has to be one this space shows, on this side of this account
    fromPack = (row) => {
      const side = row.amountCents >= 0 ? 'credit' : 'debit';
      const found = readPack(pack, { merchant: row.merchant, description: row.description, direction: side === 'credit' ? 'in' : 'out' });
      const fits = found && [side, 'both'].includes(scope.find(found.cat)?.direction);
      const catId = fits ? matrix.fitToMatrix(found.cat, 'checking', side) : null;
      return catId ? { prediction: { catId, source: 'keyword' }, way: `pack ${found.how}, ${found.origin}` } : null;
    };
  }

  function fromApp(row, own) {
    const facts = { merchant: row.merchant, description: row.description, amountCents: row.amountCents };
    const found = prediction.predictTx({ ...facts, scope, memory: { own, others: new Map() }, sourceAccountType: 'checking' });
    return found && { prediction: found, way: found.source === 'keyword' ? 'keyword' : 'history' };
  }

  /** the person's own history speaks first, whoever is asked after it */
  function found(row, own) {
    const app = fromApp(row, own);
    if (order === 'app' || app?.way === 'history') return app;
    if (order === 'pack') return fromPack(row);
    return order === 'pack+app' ? (fromPack(row) ?? app) : (app ?? fromPack(row));
  }

  /** what the review pass would file a payment under, for a person with one checking account and nothing else */
  function told(row, own) {
    const hit = found(row, own);
    const tx = { merchant: row.merchant, description: row.description, amountCents: row.amountCents, id: row.id, accountId: 'bench', txType: row.amountCents < 0 ? 'expense' : 'income' };
    const draft = suggest.suggestDraft(tx, { cats, accounts: [], sourceType: 'checking', prediction: hit?.prediction ?? null });
    const catId = draft.catId ?? categories.UNCATEGORIZED_ID;
    return { catId, way: hit && catId === hit.prediction.catId ? hit.way : 'nobody' };
  }

  return {
    order,
    answer: (row, own) => told(row, own).catId,
    /** who gave the answer: "history", "keyword", "pack <how>, <origin>", or "nobody" */
    way: (row, own) => told(row, own).way,
    speaksFor: (country) => prediction.setPredictionCountry(country),
    merchantKey: keys.merchantKey,
    remember: (rows) => memory.buildMerchantMemory(rows.map((row) => ({ merchant: row.merchant, catId: row.expect, needsReview: 0, date: row.date, amountCents: row.amountCents }))),
    mainOf: categories.mainCatOf,
    /** a category a payment can be filed under: a main is a heading */
    isSub: (id) => !!categories.CATEGORY_BY_ID.get(id)?.parentId,
    close: () => server.close(),
  };
}
