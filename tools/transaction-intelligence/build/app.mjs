import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BUILD = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(BUILD, '..');
const WEB = path.resolve(ROOT, '..', '..', 'apps', 'web');

/** the app's own modules and the reading function, loaded the way the benchmark loads them: through the web app's vite */
export async function openApp() {
  const { createServer } = await import(pathToFileURL(createRequire(path.join(WEB, 'package.json')).resolve('vite')).href);
  const server = await createServer({
    root: WEB,
    configFile: false,
    // out of node_modules: in a worktree that folder is another checkout's
    cacheDir: path.join(os.tmpdir(), 'munni-knowledge-vite'),
    logLevel: 'error',
    appType: 'custom',
    resolve: { alias: { '@': path.join(WEB, 'src') } },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const own = (name) => server.ssrLoadModule(`/@fs/${path.join(BUILD, name).replaceAll('\\', '/')}`);
  const [categories, catalog, reader, tree] = await Promise.all([
    server.ssrLoadModule('/src/domain/categories.ts'),
    server.ssrLoadModule('/src/domain/catalog.ts'),
    own('readPack.ts'),
    own('treeVersion.ts'),
  ]);
  return {
    categories: categories.BUILTIN_CATEGORIES,
    isOther: catalog.isOtherSub,
    treeVersion: tree.treeVersion,
    ...reader,
    close: () => server.close(),
  };
}
