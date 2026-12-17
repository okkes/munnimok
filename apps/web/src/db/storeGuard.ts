import { nativePlatform } from '@/lib/platform';
import { sqlitePlugin } from './capacitorSql';

// the shells' own plugin beside the SQLite plugin (StoreGuardPlugin.swift / .java): the key's real state, and the files.
// Names are the databases' own, without what the SQLite plugin puts behind them

export interface StoreFile {
  name: string;
  bytes: number;
  /** when it was last written; of a copy: when it was made */
  at: number;
}

export interface KeyState {
  /** locked: the phone has not been unlocked since it started; unreadable: it holds a key and will not give it */
  state: 'present' | 'absent' | 'locked' | 'unreadable';
  detail?: string;
  /** absent, but the SQLite plugin stumbled over what is left of the old one: it takes no new key until `dropKey` */
  remains?: true;
}

interface StoreGuardPlugin {
  key(): Promise<KeyState>;
  /** restarts: the shell starts its screen again by itself, and this page is gone */
  dropKey(): Promise<{ restarts?: boolean }>;
  files(): Promise<{ files: StoreFile[]; free: number }>;
  copy(options: { from: string; to: string }): Promise<void>;
  move(options: { from: string; to: string }): Promise<void>;
  remove(options: { name: string }): Promise<void>;
  /** iOS: the engine's answer to an open; Android's SQLite plugin passes that on by itself */
  diagnose?(options: { name: string }): Promise<{ code: number; message: string }>;
}

function plugin(): StoreGuardPlugin {
  const found = (globalThis as { Capacitor?: { Plugins?: { StoreGuard?: StoreGuardPlugin } } }).Capacitor?.Plugins?.StoreGuard;
  if (!found) throw new Error('the StoreGuard plugin is not available');
  return found;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** why there is or is no key. iOS answers the SQLite plugin's question with "none" also when it may not read it yet */
export async function keyState(): Promise<KeyState> {
  let refused: string | null = null;
  try {
    const stored = (await sqlitePlugin().isSecretStored()).result === true;
    // asked on iOS all the same: it makes a key of earlier versions readable for a start in the background
    if (nativePlatform() !== 'ios') return { state: stored ? 'present' : 'absent' };
  } catch (err) {
    refused = said(err);
  }
  const state = await plugin().key();
  if (state.state === 'present' && refused !== null) return { state: 'unreadable', detail: refused };
  if (refused === null) return state;
  return { detail: refused, ...state, ...(state.state === 'absent' ? { remains: true as const } : {}) };
}

const newSecret = (): string => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** only ever called where `keyState` said there is none. A key made beside databases it does not open makes the SQLite
 *  plugin complain about those after it stored the key: what counts is whether it stands */
export async function mintKey(): Promise<void> {
  const sqlite = sqlitePlugin();
  try {
    await sqlite.setEncryptionSecret({ passphrase: newSecret() });
  } catch (err) {
    if ((await sqlite.isSecretStored()).result !== true) throw err;
  }
  // moves the new key out of the phone's backups
  if (nativePlatform() === 'ios') await plugin().key();
}

/** the key goes, and with it whatever it opened. Never returns where the shell starts its screen again */
export async function dropKey(): Promise<void> {
  const { restarts } = await plugin().dropKey();
  if (restarts) await new Promise<never>(() => undefined);
}

export const storeFiles = () => plugin().files();
export const copyFile = (from: string, to: string) => plugin().copy({ from, to });
export const moveFile = (from: string, to: string) => plugin().move({ from, to });
export const removeFile = (name: string) => plugin().remove({ name });

/** what the engine says about a database that would not open; null where nobody can say more than the error did */
export async function engineAnswer(name: string): Promise<string | null> {
  const ask = plugin().diagnose;
  if (nativePlatform() !== 'ios' || !ask) return null;
  return ask({ name }).then(
    (answer) => (answer.code === 0 ? null : `code ${answer.code}: ${answer.message}`),
    () => null,
  );
}
