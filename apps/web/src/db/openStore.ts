import Dexie from 'dexie';
import { isNativeApp } from '@/lib/platform';
import { DexieBackend } from './backend';
import type { StorageBackend } from './backend';
import { sqliteAvailable } from './capacitorSql';
import { destroyPhoneStore, dropReplaced, openPhoneStore, rebuildPhoneStore, replacePhoneStore } from './phoneStore';
import type { OpenOptions, StoreUse } from './phoneStore';
import { MunniDB } from './schema';
import { readNote, writeNote } from './storeNote';
import type { StoreNote } from './storeNote';

// a browser keeps an identity in its own database, a phone in an encrypted one of its own (phoneStore); nothing above
// this file knows which. The phone's code is imported here, never loaded as a file of its own: a web view that failed
// to hand that file over at a start left the phone without its data (#754)

export type { OpenOptions, StoreUse, StoreWork } from './phoneStore';
export type { StoreRepair } from './storeNote';

export const onPhone = (): boolean => isNativeApp() && sqliteAvailable();

export async function openStorageBackend(name: string, options: OpenOptions = {}): Promise<StorageBackend> {
  return onPhone() ? openPhoneStore(name, options) : new DexieBackend(new MunniDB(name));
}

/** see rebuildPhoneStore; a browser's database is not munni's to repair */
export async function rebuildStore(name: string, options: OpenOptions & { newKey?: boolean } = {}): Promise<void> {
  if (onPhone()) await rebuildPhoneStore(name, options);
}

/** fills a database under this name from scratch, in place of whatever stood there; `fill` null leaves it empty */
export async function replaceStore(name: string, options: OpenOptions & { newKey?: boolean }, fill: ((store: StorageBackend) => Promise<void>) | null): Promise<void> {
  if (onPhone()) return replacePhoneStore(name, options, fill);
  await new MunniDB(name).delete();
  const store = new DexieBackend(new MunniDB(name));
  try {
    await fill?.(store);
  } catch (err) {
    await store.db.delete();
    throw err;
  }
  store.close();
}

/** the store has proven itself: what it took the place of goes */
export async function storeProven(name: string, use: StoreUse): Promise<void> {
  if (onPhone()) await dropReplaced(name, use);
}

export async function destroyStorage(name: string): Promise<void> {
  if (onPhone()) return destroyPhoneStore(name);
  await new MunniDB(name).delete();
  // #363: a wipe that silently left the database behind is worse than a loud one: the caller shows the failure
  if (await Dexie.exists(name)) throw new Error(`local database ${name} survived the wipe`);
}

const ago = (at: number | undefined, now: number): string => (at === undefined ? 'never' : `${Math.round((now - at) / 3_600_000)} h ago`);

/** what a phone remembers about its database; null in a browser */
export const phoneStoreNote = (name: string): StoreNote | null => (onPhone() ? readNote(name) : null);

export const repairSeen = (name: string): void => writeNote(name, { tell: undefined });

/** for the Diagnose text: dates, counts and the engine's words, never a name */
export function storeStateText(name: string, now: number = Date.now()): string {
  const note = phoneStoreNote(name);
  if (!note) return 'browser';
  const parts = ['sqlcipher', `checked ${ago(note.checkedAt, now)}`];
  if (note.copyAt !== undefined) parts.push(`copy ${ago(note.copyAt, now)}`);
  if (note.tight) parts.push('no room for a copy');
  if (note.suspect) parts.push('suspect');
  for (const done of note.repairs ?? []) parts.push(`rebuilt ${ago(done.at, now)}: ${done.reason}, from ${done.from}, ${done.changes} changes${done.gaps ? ' with gaps' : ''}`);
  return parts.join(', ');
}
