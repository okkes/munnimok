import { MunniDB, identityDbName } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import type { StorageBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { autoFillSpaces } from '@/application/autoFill';
import { memoViews } from '@/application/prediction';
import { preparePass } from '@/application/reviewPass';
import type { ConvertOnDay } from '@/domain/storeReceipts';
import { HlcClock } from './hlc';
import { readSpaceRoles } from './spaceAccess';
import { readSwSession } from './swSync';
import type { SwSession } from './swSync';

// #802: what munni works out about new rows (category, receipt, a proposal it takes) is written while the worker is awake
// for them, by the same pass the page runs; the page's own pass stays for every platform the worker cannot wake on.
// Trap: nothing here may import '@/app/data' (or a module that does) — it brings the page's router into the worker
// bundle, and its `window.history` read at load stops the worker from starting

/** from the event's start: the pull has 20 s of it, the alerts and this pass the rest; some platforms end it at 30 s */
export const SW_FILL_BY_MS = 25_000;

/** the worker's own name in the stamps it writes: one per device, kept beside the identity's rows */
const NODE_KEY = 'swFillNode';

async function workerNode(store: StorageBackend): Promise<string> {
  const kept = (await store.metaGet(NODE_KEY))?.value;
  if (typeof kept === 'string' && kept) return kept;
  const node = `w${crypto.randomUUID().replaceAll('-', '').slice(0, 11)}`;
  await store.metaPut(NODE_KEY, node);
  return node;
}

const noRates = async (): Promise<ConvertOnDay> => () => null;

export interface SwFillDeps {
  session?: SwSession | null;
  /** the moment the worker's event must be done by */
  deadline: number;
  now?: () => number;
}

/** prepares the named spaces (all, without names) and writes what they say into the rows that wait; says how many writes
 *  it made. Only a signed-in identity has a session here: an offline or demo profile never reaches this */
export async function fillFromWorker(spaceIds: readonly string[] | undefined, deps: SwFillDeps): Promise<number> {
  // 'in' on purpose: tests inject an explicit null to mean "no session"
  const session = 'session' in deps ? deps.session : await readSwSession();
  const now = deps.now ?? Date.now;
  if (!session || now() >= deps.deadline) return 0;
  const store = new DexieBackend(new MunniDB(identityDbName(session.identityKey)));
  try {
    const roles = await readSpaceRoles(store);
    // a space this identity only reads is filled by its writers, as on the page
    const repo = new Repo(store, new HlcClock(await workerNode(store)), { trackOutbox: true, readOnly: (spaceId) => roles[spaceId] === 'reader' }).upkeep();
    const views = memoViews(store);
    const prepared: string[] = [];
    // the worker has no rates: a receipt in another currency waits for the page, which prepares these spaces again
    await preparePass(store, { spaceIds, always: spaceIds ?? [], preparedIds: prepared, views, rates: noRates, whole: false });
    if (prepared.length === 0) return 0;
    // the pull before reached its end (time is left), so the copy is whole: every waiting row may be written
    return await autoFillSpaces(store, repo, prepared, views, 'all', () => now() < deps.deadline);
  } finally {
    store.close();
  }
}
