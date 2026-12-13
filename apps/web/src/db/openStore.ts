import { isNativeApp } from '@/lib/platform';
import { reportError } from '@/lib/report';
import { LAST_SYNC_KEY } from '@/sync/engine';
import { DexieBackend } from './backend';
import type { StorageBackend } from './backend';
import Dexie from 'dexie';
import { MunniDB } from './schema';
import { sqliteAvailable } from './capacitorSql';
import { adoptLegacyFlag, afterFailure, arrived, clearAway, erasedAway, readAway, writeAway } from './storeHome';
import type { Away } from './storeHome';

// native shells run the encrypted SQLCipher store, no toggle. Dexie there is the never-brick fallback: a phone whose
// encrypted store would not open runs on it, and goes back by itself (storeHome keeps where each database lives)

/** what actually opened — the truth signal: encrypted is intent, this is fact */
export type ActiveStoreBackend = 'sqlcipher' | 'dexie';
let activeBackend: ActiveStoreBackend = 'dexie';
/** the database the encrypted store was last opened for: only its fallback copy may ever be dropped */
let encryptedName: string | null = null;
export const activeStoreBackend = (): ActiveStoreBackend => activeBackend;

const onPhone = (): boolean => isNativeApp() && sqliteAvailable();

const loadEncryptedStore = () => Promise.all([import('./capacitorSql'), import('./sqlBackend')]);
type EncryptedCode = Awaited<ReturnType<typeof loadEncryptedStore>>;

const CODE_LOAD_PAUSE_MS = 200;
const CODE_LOAD_ATTEMPTS = 3;

// the store's code is a file of its own, and a web view now and then fails to hand one over at start; asked again it
// arrives (WebKit fetches it anew). One hiccup must not be what sends a phone to its fallback store
async function loaded<T>(load: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await load();
    } catch (err) {
      if (attempt >= CODE_LOAD_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, CODE_LOAD_PAUSE_MS));
    }
  }
}

export interface OpenOptions {
  /** the identity syncs with a server (see storeReturn: it decides what a store left behind still owes) */
  syncs?: boolean;
  /** told while a fallback copy moves home: a start that takes longer for it says why */
  onReturn?: (done: number, total: number) => void;
  load?: typeof loadEncryptedStore;
  now?: () => number;
}

const fallbackNames = async (): Promise<string[]> => (await Dexie.getDatabaseNames()).filter((name) => name.startsWith('munni_'));

function openFallback(name: string): StorageBackend {
  activeBackend = 'dexie';
  encryptedName = null;
  return new DexieBackend(new MunniDB(name));
}

// when to try next is a courtesy: a localStorage that takes no write must not be what keeps the app from starting
function schedule(name: string, away: Away): void {
  try {
    writeAway(name, away);
  } catch (err) {
    reportError('store', err);
  }
}

async function openEncrypted([{ openEncryptedExecutor }, { SqlStorageBackend, initSqlSchema }]: EncryptedCode, name: string) {
  const executor = await openEncryptedExecutor(name);
  try {
    await initSqlSchema(executor);
  } catch (err) {
    await executor.close();
    throw err;
  }
  return { executor, backend: new SqlStorageBackend(executor) };
}

// a copy no round has ended on may hold half of a space: what the encrypted store left unsent would be laid on rows
// that are not there yet. Such a copy stays where it is until the server has confirmed it once
async function roundEndedOn(name: string): Promise<boolean> {
  const copy = new MunniDB(name);
  try {
    return (await copy.meta.get(LAST_SYNC_KEY))?.value !== undefined;
  } finally {
    copy.close();
  }
}

// the fallback copy goes home: copied whole, read back, and only then does one write make the encrypted store the
// current one. The fallback copy stays where it is until that store has proven itself (dropFallbackCopy)
async function bringHome(name: string, away: Away, backend: Awaited<ReturnType<typeof openEncrypted>>['backend'], options: OpenOptions, now: () => number): Promise<void> {
  const { copyHome } = await loaded(() => import('./storeReturn'));
  const source = new MunniDB(name);
  try {
    await copyHome(source, backend, { syncs: options.syncs ?? false, rescue: !away.wiped, onProgress: options.onReturn });
  } finally {
    source.close();
  }
  writeAway(name, arrived(away, now()));
}

export async function openStorageBackend(name: string, options: OpenOptions = {}): Promise<StorageBackend> {
  if (!onPhone()) return openFallback(name);
  const now = options.now ?? Date.now;
  await adoptLegacyFlag(fallbackNames);
  const away = readAway(name);
  const returning = away !== null && away.movedAt === undefined;
  if (returning && now() < away.nextTryAt) return openFallback(name);
  // not a try: nothing was attempted, and the schedule stays as it is
  if (returning && options.syncs && !(await roundEndedOn(name))) return openFallback(name);
  // written before the try, not after: a way back the person cut short by closing the app is a try that did not
  // arrive, and the next start must not walk into the same wall at once
  if (returning) schedule(name, afterFailure(away, now()));
  // never brick the app on the encrypted path: a plugin config error once left the shell stuck on connecting until reinstall
  let opened: Awaited<ReturnType<typeof openEncrypted>>;
  try {
    opened = await openEncrypted(await loaded(options.load ?? loadEncryptedStore), name);
  } catch (err) {
    console.error('encrypted store failed to open — running on the fallback store', err);
    // #554: static — a dynamic import of the SDK kept every export (Replay, Feedback) in the first load
    reportError('store', err);
    // a store that had been home starts a schedule of its own: its earlier ways back say nothing about this fault
    if (!returning) schedule(name, afterFailure(null, now()));
    return openFallback(name);
  }
  if (returning) {
    try {
      await bringHome(name, away, opened.backend, options, now);
    } catch (err) {
      console.error('the fallback copy could not be moved to the encrypted store — staying on it', err);
      reportError('store-return', err);
      await opened.executor.close();
      return openFallback(name);
    }
  }
  activeBackend = 'sqlcipher';
  encryptedName = name;
  return opened.backend;
}

/** where a phone's database stands, for the person: home, back home with its spare copy still kept, or away */
export type StoreStanding = 'home' | 'proving' | 'away';
export function storeStanding(name: string): StoreStanding {
  const away = readAway(name);
  if (!away) return 'home';
  return away.movedAt === undefined ? 'away' : 'proving';
}

/** for the Diagnose text: which store the app runs on and how a way back stands — states and counts, never a name */
export function storeStateText(name: string, now: number = Date.now()): string {
  const away = readAway(name);
  if (!away) return activeBackend;
  if (away.movedAt !== undefined) return `${activeBackend}, moved, fallback copy kept`;
  const wait = Math.max(0, Math.ceil((away.nextTryAt - now) / 60_000));
  return `${activeBackend}, away, ${away.tries} tries, next in ${wait} min`;
}

/**
 * The encrypted store has proven itself (a whole sync round ended on it; for an identity that never syncs, the app
 * started on it): the fallback copy it was filled from is dropped, and the database is home.
 */
export async function dropFallbackCopy(name: string): Promise<void> {
  // only ever the copy of the database this start opened encrypted: anything else may be what the app runs on
  if (activeBackend !== 'sqlcipher' || encryptedName !== name) return;
  if (readAway(name)?.movedAt === undefined) return;
  await new MunniDB(name).delete();
  // kept while the copy survives: the next proof tries again
  if (await Dexie.exists(name)) throw new Error('the fallback copy survived its delete');
  clearAway(name);
}

export async function destroyStorage(name: string): Promise<void> {
  let unreached = false;
  if (onPhone()) {
    const away = readAway(name);
    try {
      const { openEncryptedExecutor } = await import('./capacitorSql');
      const executor = await openEncryptedExecutor(name);
      await executor.destroy();
    } catch (err) {
      // the store the app runs on must go, or the wipe failed; one the phone had left already is out of reach by
      // definition — it is marked, so nothing of it is ever read again
      if (away === null || away.movedAt !== undefined) throw err;
      unreached = true;
    }
  }
  await new DexieBackend(new MunniDB(name)).destroy();
  // #363: a wipe that silently left the database behind is worse than a loud one: the caller shows the failure
  if (await Dexie.exists(name)) throw new Error(`local database ${name} survived the wipe`);
  if (unreached) writeAway(name, erasedAway(Date.now()));
  else clearAway(name);
}
