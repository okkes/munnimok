import type { StoreFile } from './storeGuard';

// the files of one identity on a phone, told apart by their names alone: which one is current needs no note elsewhere
// that could say otherwise.
//   munni_x              the database                  munni_x.g2        the same, rebuilt: the highest number counts
//   munni_x.g2.new       one being built               munni_x.s5        a copy of it, checked
//   munni_x.s5.new       a copy nobody checked yet
//   munni_x.changes      every change since the copies munni_x.unsent    what no server holds yet

const UNFINISHED = '.new';

export const databaseName = (name: string, generation: number): string => (generation === 0 ? name : `${name}.g${generation}`);
export const copyName = (name: string, epoch: number): string => `${name}.s${epoch}`;
export const unfinished = (file: string): string => `${file}${UNFINISHED}`;
export const changesName = (name: string): string => `${name}.changes`;
export const unsentName = (name: string): string => `${name}.unsent`;

/** whose databases these files are */
export const identitiesOf = (files: readonly StoreFile[]): string[] => [...new Set(files.map((file) => file.name.replace(/\.new$/, '').replace(/\.(g\d+|s\d+|changes|unsent)$/, '')))];

export interface StoreCopy {
  file: StoreFile;
  /** it holds every change noted before this epoch began */
  epoch: number;
}

export interface StoreSet {
  /** the current database */
  main: StoreFile | null;
  generation: number;
  /** databases a rebuilt one took the place of */
  older: StoreFile[];
  /** databases whose building was cut short */
  drafts: StoreFile[];
  /** checked copies, newest first */
  copies: StoreCopy[];
  unchecked: StoreCopy[];
  changes: StoreFile | null;
  unsent: StoreFile | null;
}

/** what stands behind the identity's name: a number under its letter, or what a side file holds; and whether it is finished */
const PARTS = /^(?:\.([gs])(\d+)|\.(changes|unsent))?(\.new)?$/;

export function storeSet(name: string, files: readonly StoreFile[]): StoreSet {
  const set: StoreSet = { main: null, generation: -1, older: [], drafts: [], copies: [], unchecked: [], changes: null, unsent: null };
  const databases: { file: StoreFile; generation: number }[] = [];
  for (const file of files) {
    const parts = file.name.startsWith(name) ? PARTS.exec(file.name.slice(name.length)) : null;
    if (!parts) continue;
    const [, letter, number, side, draft] = parts;
    if (letter === 's') (draft ? set.unchecked : set.copies).push({ file, epoch: Number(number) });
    else if (draft) set.drafts.push(file);
    else if (side) set[side as 'changes' | 'unsent'] = file;
    else databases.push({ file, generation: Number(number ?? 0) });
  }
  databases.sort((a, b) => b.generation - a.generation);
  const [current, ...older] = databases;
  if (current) Object.assign(set, { main: current.file, generation: current.generation });
  set.older = older.map((one) => one.file);
  const newestFirst = (a: StoreCopy, b: StoreCopy) => b.epoch - a.epoch;
  set.copies.sort(newestFirst);
  set.unchecked.sort(newestFirst);
  return set;
}

/** the epoch changes are noted under: that of the newest copy, checked or not */
export const currentEpoch = (set: StoreSet): number => Math.max(0, ...set.copies.map((copy) => copy.epoch), ...set.unchecked.map((copy) => copy.epoch));

/** the database itself last: an erase cut short leaves it whole, never the changes or a copy without it */
export const allFiles = (set: StoreSet): StoreFile[] =>
  [set.unsent, set.changes, ...set.unchecked.map((c) => c.file), ...set.copies.map((c) => c.file), ...set.drafts, ...set.older, set.main].filter((file): file is StoreFile => file !== null);
