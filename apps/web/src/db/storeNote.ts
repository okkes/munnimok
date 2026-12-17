import type { TroubleReason } from './storeFaults';

// what a phone remembers about one identity's database outside it. Nothing here decides which file is current (their
// names do): a storage that lost this note costs a check too many, never data

export interface StoreRepair {
  at: number;
  reason: TroubleReason;
  /** what it was rebuilt from */
  from: 'server' | 'copy' | 'changes' | 'salvage' | 'file' | 'nothing';
  /** the copy's own date */
  copyAt?: number;
  /** changes laid over it, or taken along for the server */
  changes: number;
  /** some of what was changed after that copy, or not sent to the server yet, is missing */
  gaps?: true;
}

export interface StoreNote {
  /** a database of this identity has been open here */
  known?: true;
  /** last found whole */
  checkedAt?: number;
  /** when the newest copy that was found whole was made */
  copyAt?: number;
  /** what the changes are counted from: the last copy taken, or the profile's empty start, and the build that took it */
  base?: { at: number; build: number };
  /** the next start makes a copy whatever the day says */
  copyDue?: true;
  /** the last copy that was due found no room */
  tight?: true;
  /** something said the database is damaged: the next open looks at all of it. `again`: it was just found whole, and the
   *  engine still says so */
  suspect?: { again?: true };
  /** the key that opened its files is gone: whatever does not open any more is not damaged, and no file here helps */
  keyGone?: true;
  /** the database with this name started over: the copies and changes beside it are of the one before it */
  startedOver?: string;
  /** moves and repairs that began and did not end: they may be what ends the app */
  cutShort?: number;
  /** an erase has begun: the next start ends it before it opens anything */
  erasing?: true;
  /** newest first */
  repairs?: StoreRepair[];
  /** the newest one is still to be told to the person */
  tell?: true;
}

const PREFIX = 'munni_store:';
const REPAIRS_KEPT = 5;

export function readNote(name: string): StoreNote {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFIX + name) ?? '{}') as StoreNote | null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** `undefined` takes a field out. Never throws: a storage that takes no write must not keep the app from starting */
export function writeNote(name: string, change: { [K in keyof StoreNote]?: StoreNote[K] | undefined }): void {
  try {
    localStorage.setItem(PREFIX + name, JSON.stringify({ ...readNote(name), ...change }));
  } catch {
    // the note is a courtesy to the next start
  }
}

export function noteRepair(name: string, repair: StoreRepair): void {
  // a file or an empty start was the person's own doing; an account filled again by its server lost nothing
  const tell = repair.gaps === true || repair.from === 'copy' || repair.from === 'changes' || repair.from === 'salvage';
  writeNote(name, { repairs: [repair, ...(readNote(name).repairs ?? [])].slice(0, REPAIRS_KEPT), suspect: undefined, keyGone: undefined, tell: tell || undefined });
}

/** identities whose erase has begun */
export const halfErased = (): string[] =>
  Object.keys(localStorage)
    .filter((key) => key.startsWith(PREFIX))
    .map((key) => key.slice(PREFIX.length))
    .filter((name) => readNote(name).erasing === true);

export function clearNote(name: string): void {
  try {
    localStorage.removeItem(PREFIX + name);
  } catch {
    // see writeNote
  }
}
