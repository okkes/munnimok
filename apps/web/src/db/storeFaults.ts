// what is wrong with a phone's database, and what the person is asked

/** full: no room; damaged: the engine says so; suspect: an answer a damaged database gives, and others too */
export type Fault = 'full' | 'damaged' | 'suspect' | 'unknown';

// the two SQLite plugins pass the engine's words or its code on, each in its own sentence. An extended code holds the
// plain one in its low byte (a page whose seal is broken reads as 26, "not a database")
const CODE = /\b(?:code|rc:?)\s*(\d+)/i;
const FULL = /disk is full|no space left|SQLITE_FULL/i;
const DAMAGED = /malformed|not a database|SQLITE_(?:CORRUPT|NOTADB)/i;
// after a damaged page the engine answers every write of that connection with this
const SUSPECT = /out of memory/i;

export const faultText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function faultOf(err: unknown): Fault {
  const text = faultText(err);
  const code = Number(CODE.exec(text)?.[1] ?? 0) & 0xff;
  if (FULL.test(text) || code === 13) return 'full';
  if (DAMAGED.test(text) || code === 11 || code === 26) return 'damaged';
  if (SUSPECT.test(text)) return 'suspect';
  return 'unknown';
}

export type TroubleReason =
  /** the phone has not been unlocked since it started: it opens by itself then */
  | 'locked'
  /** nothing was changed: there is no room to work in */
  | 'full'
  /** the phone holds the key and does not give it */
  | 'key'
  /** the database cannot be read, and munni found no way back it may take by itself */
  | 'damaged'
  /** the profile was on this phone and its database is not (a new phone filled from a backup) */
  | 'missing'
  | 'unknown';

/** the app cannot start on this database; the screen says why and what can be done (StoreTroubleScreen) */
export class StoreTrouble extends Error {
  constructor(
    readonly reason: TroubleReason,
    readonly detail = '',
    /** what the identity holds can still be read, on the copy an earlier build ran on: only the way to it is blocked */
    readonly readable = false,
  ) {
    const words = detail ? ` (${detail})` : '';
    super(`the phone's database: ${reason}${words}`);
    this.name = 'StoreTrouble';
  }
}
