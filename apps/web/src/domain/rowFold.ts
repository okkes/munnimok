import type { EntityName } from '@/db/types';
import { tickField } from './tickSet';

// what every fold of a list on a synced row shares: the list's own stamp with a "~" behind it, so the server and every
// device write the same change, and a later write wins over it

export interface FoldWrite {
  entity: EntityName;
  entityId: string;
  fields: Record<string, unknown>;
  hlc: string;
  opId?: string;
  deleted?: boolean;
}

/** a synced row as a fold reads it: its old list, which its type no longer names, is among the fields */
export interface FoldedRow {
  id: string;
  fieldVersions: Record<string, string>;
}

export const behind = (stamp: string): string => `${stamp}~`;
/** the mark of a fold: nothing else ends a stamp this way */
export const isFolded = (stamp: string | undefined): stamp is string => stamp?.endsWith('~') === true;

export const texts = (value: unknown): string[] | null =>
  Array.isArray(value) ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string'))] : null;

/** whether an old field that could be null by choice has moved: its stamps say so, not its value */
export function hasMoved(row: FoldedRow, field: string, set: string): boolean {
  const stamp = row.fieldVersions[field];
  const moved = row.fieldVersions[set];
  return isFolded(stamp) && moved !== undefined && moved >= stamp;
}

/** ticked, or a member's value */
const isThere = (value: unknown): boolean => value !== 0 && value !== null && value !== undefined;

/** the ticks (or values) of one row that an older list left and the newest one no longer has */
export function leftTicks(row: FoldedRow, sets: readonly string[], newest: string, tick: 0 | null = null): Record<string, 0 | null> {
  const prefixes = sets.map((set) => tickField(set, ''));
  const left = Object.entries(row).filter(
    ([field, value]) => isThere(value) && prefixes.some((prefix) => field.startsWith(prefix)) && isFolded(row.fieldVersions[field]) && row.fieldVersions[field] < newest,
  );
  return Object.fromEntries(left.map(([field]) => [field, tick]));
}

/** stamped as the newest list itself: ahead of what an older one left, behind what the newest one wrote */
export const listStamp = (folded: string): string => folded.slice(0, -1);
