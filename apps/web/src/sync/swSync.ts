import { MunniDB, identityDbName } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import type { OutboxRow } from '@/db/types';
import { HlcClock, compareHlc } from './hlc';
import { ApiSyncBackend, SPACE_UNBORN, SyncHttpError } from './backend';
import type { SyncBackend } from './backend';
import { drainPull } from './drain';
import { evictedKey, pushChunks } from './push';
import { scopesLast } from './scopes';
import { readSpaceRoles } from './spaceAccess';

// a Web Push wakes the worker to pull into the app's IndexedDB; Android Background Sync also flushes the outbox
// the worker cannot read localStorage: the app mirrors url, identity and token + expiry into munni_sw; expired = skip

const SW_DB = 'munni_sw';

export interface SwSession {
  apiUrl: string;
  identityKey: string;
  /** OIDC bearer + its expiry, or the e2e test subject */
  bearer?: string;
  expiresAt?: number;
  testSub?: string;
}

function kvGet(key: string): Promise<unknown> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open(SW_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        try {
          const get = open.result.transaction('kv', 'readonly').objectStore('kv').get(key);
          get.onsuccess = () => {
            open.result.close();
            resolve(get.result);
          };
          get.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      };
    } catch {
      resolve(undefined);
    }
  });
}

export async function readSwSession(now = Date.now()): Promise<SwSession | null> {
  const raw = (await kvGet('session')) as SwSession | undefined;
  if (!raw?.apiUrl || !raw.identityKey) return null;
  if (!raw.testSub) {
    if (!raw.bearer) return null;
    // an expired token cannot be refreshed from the worker — skip quietly
    if (raw.expiresAt && raw.expiresAt <= now) return null;
  }
  return raw;
}

// a browser ends a worker's event soon (on some platforms within 30 s), and the budget alerts still run after the pull
export const SW_PULL_BUDGET_MS = 20_000;

interface SwSyncDeps {
  backend?: SyncBackend;
  session?: SwSession | null;
  now?: () => number;
  budgetMs?: number;
}

// each space is paged until drained (sync/drain.ts); a wake out of budget stops at its last applied page,
// and the next pull goes on from there
export async function backgroundPull(spaceId?: string, deps: SwSyncDeps = {}): Promise<number> {
  // 'in' on purpose: tests inject an explicit null to mean "no session"
  const session = 'session' in deps ? deps.session : await readSwSession();
  if (!session) return 0;
  const backend =
    deps.backend ??
    new ApiSyncBackend({
      baseUrl: session.apiUrl,
      getAuth: async () => (session.testSub ? { testSub: session.testSub } : { bearer: session.bearer! }),
    });

  const store = new DexieBackend(new MunniDB(identityDbName(session.identityKey)));
  const repo = new Repo(store, new HlcClock('sw'), { trackOutbox: false });
  const now = deps.now ?? Date.now;
  const deadline = now() + (deps.budgetMs ?? SW_PULL_BUDGET_MS);
  let applied = 0;
  try {
    const spaces = spaceId ? [spaceId] : await backend.listSpaces();
    for (const id of spaces) {
      applied += await drainPull(store, repo, backend, id, { deadline, now });
      if (now() >= deadline) break;
    }
    // read after the space's own pull, which may have brought a new link
    if (spaceId && now() < deadline) applied += await pullFeeds(store, repo, backend, await feedsOf(store, spaceId), { deadline, now });
  } finally {
    store.close();
  }
  return applied;
}

// a space holds only its view of bank rows and receipts: the rows themselves live in the feeds it reads, and the alerts
// that follow the pull count them
async function feedsOf(store: DexieBackend, spaceId: string): Promise<string[]> {
  const links = [...(await store.bySpace('accountLink', spaceId)), ...(await store.bySpace('storeConnLink', spaceId))];
  const feeds = links.filter((link) => link.deleted === 0 && link.feedSpaceId && link.feedSpaceId !== spaceId).map((link) => link.feedSpaceId as string);
  return [...new Set(feeds)];
}

// a feed the server no longer lets this identity read is the app's to settle: the wake goes on with the rest
async function pullFeeds(store: DexieBackend, repo: Repo, backend: SyncBackend, feeds: readonly string[], budget: { deadline: number; now: () => number }): Promise<number> {
  let applied = 0;
  for (const feed of feeds) {
    try {
      applied += await drainPull(store, repo, backend, feed, budget);
    } catch {
      continue;
    }
    if (budget.now() >= budget.deadline) break;
  }
  return applied;
}

// Android Background Sync flushes queued ops when connectivity returns; deterministic op ids make a double flush harmless
export async function flushOutbox(deps: SwSyncDeps = {}): Promise<number> {
  // 'in' on purpose: tests inject an explicit null to mean "no session"
  const session = 'session' in deps ? deps.session : await readSwSession();
  if (!session) return 0;
  const backend =
    deps.backend ??
    new ApiSyncBackend({
      baseUrl: session.apiUrl,
      getAuth: async () => (session.testSub ? { testSub: session.testSub } : { bearer: session.bearer! }),
    });

  const store = new DexieBackend(new MunniDB(identityDbName(session.identityKey)));
  let pushed = 0;
  try {
    const outbox = await store.outboxAll();
    const roles = await readSpaceRoles(store);
    const bySpace = new Map<string, typeof outbox>();
    for (const op of outbox) {
      const list = bySpace.get(op.spaceId) ?? [];
      list.push(op);
      bySpace.set(op.spaceId, list);
    }
    const spaceRows = new Set((await store.allRows('space')).map((space) => space.id));
    for (const spaceId of scopesLast([...bySpace.keys()], spaceRows)) {
      // #505: a space this identity only reads refuses the push — the app
      // undoes those ops itself and tells the person
      if (roles[spaceId] !== 'reader') pushed += await flushSpace(store, backend, spaceId, bySpace.get(spaceId) ?? []);
    }
  } finally {
    store.close();
  }
  return pushed;
}

async function flushSpace(store: DexieBackend, backend: SyncBackend, spaceId: string, ops: OutboxRow[]): Promise<number> {
  // #306: the engine marked this space evicted — pushing would 403
  // forever; stray ops written after the purge are dropped instead
  if (await store.metaGet(evictedKey(spaceId))) {
    await store.outboxDelete(ops.map((o) => o.opId));
    return 0;
  }
  ops.sort((a, b) => compareHlc(a.hlc, b.hlc));
  let pushed = 0;
  for (const chunk of pushChunks(ops)) {
    try {
      await backend.push(spaceId, 'sw-bgsync', chunk);
    } catch (err) {
      if (leftForApp(err)) return pushed;
      throw err;
    }
    await store.outboxDelete(chunk.map((o) => o.opId));
    pushed += chunk.length;
  }
  return pushed;
}

// what is left waits for the app's next round: a scope whose link names a space the server has not seen yet, and a
// change the server turns down, which only the app's push finds within its chunk and sets aside
const leftForApp = (err: unknown): boolean =>
  err instanceof SyncHttpError && ((err.status === 409 && err.reason === SPACE_UNBORN) || err.status === 400 || err.status === 413);
