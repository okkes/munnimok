import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { ReceiptRow } from '@/db/types';
import { readReceiptFile, receiptImageIds } from './receiptFiles';

// TEMPORARY, on this device only: the photo reads that were asked and whose answer is not on the receipt yet. A read has
// one id for every try, so a lost answer is fetched again, never read again. The pictures are not in here: the record
// names the receipt's own files, which stay where they are whatever becomes of the read

export interface PendingPhotoRead {
  id: string;
  receiptId: string;
  /** the space it was asked in: its payment, its categories and its history are the ones the reading lands in */
  spaceId: string;
  /** the receipt's files that were sent, in order */
  pictures: string[];
  /** the receipt's lines when it was asked: a reading never lands over lines written since */
  itemsStamp: string;
  /** when it was first asked (epoch ms) */
  at: number;
  /** an answer did not arrive: the person is told that munni asks again */
  lost?: 1;
  /** epoch ms: not asked again by itself before */
  notBefore?: number;
}

const PENDING_META = 'receiptPhoto.reads';
/** as long as the server keeps what a photo's reading came to: an id older than that names nothing any more */
export const PHOTO_READ_KEPT_MS = 24 * 60 * 60 * 1000;
/** how long a read waits by itself after the reader had nothing to give */
export const READER_AWAY_WAIT_MS = 10 * 60 * 1000;

type Pending = Record<string, PendingPhotoRead>;

/** by receipt; one past its day is not there any more */
export async function pendingPhotoReads(store: Pick<StorageBackend, 'metaGet'>): Promise<Pending> {
  const kept = (await store.metaGet(PENDING_META))?.value as Pending | undefined;
  const now = Date.now();
  return Object.fromEntries(Object.entries(kept ?? {}).filter(([, read]) => now - read.at < PHOTO_READ_KEPT_MS));
}

async function change(store: StorageBackend, next: (pending: Pending) => void): Promise<void> {
  await store.transact(['meta'], async (tx) => {
    const pending = await pendingPhotoReads(tx);
    next(pending);
    await tx.metaPut(PENDING_META, pending);
  });
}

const itemsStampOf = (receipt: ReceiptRow | undefined): string => receipt?.fieldVersions.items ?? '';
const samePictures = (a: readonly string[], b: readonly string[]): boolean => a.join('|') === b.join('|');

/** the read of this receipt's pictures: the one under way while it has no answer, over a restart too, else a new one */
export async function openPhotoRead(store: StorageBackend, receiptId: string, spaceId: string): Promise<PendingPhotoRead> {
  const receipt = await store.get('receipt', receiptId);
  const pictures: string[] = [];
  for (const id of receiptImageIds(receipt)) if (await readReceiptFile(store, id)) pictures.push(id);
  let read: PendingPhotoRead = { id: crypto.randomUUID(), receiptId, spaceId, pictures, itemsStamp: itemsStampOf(receipt), at: Date.now() };
  await change(store, (pending) => {
    const before = pending[receiptId];
    if (before && samePictures(before.pictures, pictures)) read = { ...read, id: before.id, at: before.at };
    pending[receiptId] = read;
  });
  return read;
}

export const isPending = async (store: StorageBackend, read: PendingPhotoRead): Promise<boolean> => (await pendingPhotoReads(store))[read.receiptId]?.id === read.id;

/** the read is over: its reading is on the receipt, or there is none to wait for */
export const settlePhotoRead = (store: StorageBackend, read: PendingPhotoRead): Promise<void> =>
  change(store, (pending) => {
    if (pending[read.receiptId]?.id === read.id) delete pending[read.receiptId];
  });

/** no answer arrived: it is asked for again */
export const notePhotoReadLost = (store: StorageBackend, read: PendingPhotoRead, notBefore?: number): Promise<void> =>
  change(store, (pending) => {
    if (pending[read.receiptId]?.id !== read.id) return;
    pending[read.receiptId] = { ...pending[read.receiptId], lost: 1, ...(notBefore ? { notBefore } : {}) };
  });

const held = new Map<string, Promise<unknown>>();

/** one at a time per receipt, over every tab: whoever asks for a read also lands it. `ifFree` does nothing while
 *  somebody is at it */
export async function holdPhotoRead(receiptId: string, work: () => Promise<void>, ifFree = false): Promise<void> {
  const name = `munni-photo-read:${receiptId}`;
  const locks = (globalThis.navigator as Partial<Navigator> | undefined)?.locks;
  if (locks) {
    await locks.request(name, { ifAvailable: ifFree }, (lock) => (lock ? work() : undefined));
    return;
  }
  const before = held.get(name);
  if (before && ifFree) return;
  const mine = (before ?? Promise.resolve()).catch(() => undefined).then(work);
  held.set(name, mine);
  try {
    await mine;
  } finally {
    if (held.get(name) === mine) held.delete(name);
  }
}

/** lost: no answer arrived. away: the reader had nothing to give, and nothing was paid. none: there is no reading to
 *  wait for */
export type PhotoAnswer<R> = { state: 'read'; reading: R } | { state: 'lost' | 'away' | 'none' };

export interface ResumeEnv<R> {
  store: StorageBackend;
  repo: Repo;
  ask: (images: readonly string[], readId: string) => Promise<PhotoAnswer<R>>;
  land: (read: PendingPhotoRead, receipt: ReceiptRow, reading: R) => Promise<void>;
  /** tells the server that the reading is taken, or that nobody waits for it any more */
  taken: (readId: string) => void;
}

/** the receipt the read is for, while the reading may still land on it as it was asked */
async function awaiting({ store, repo }: Pick<ResumeEnv<unknown>, 'store' | 'repo'>, read: PendingPhotoRead): Promise<ReceiptRow | null> {
  const receipt = await store.get('receipt', read.receiptId);
  if (receipt?.deleted !== 0 || !repo.canWrite(receipt.spaceId)) return null;
  return samePictures(receiptImageIds(receipt), read.pictures) && itemsStampOf(receipt) === read.itemsStamp ? receipt : null;
}

async function picturesOf(store: StorageBackend, read: PendingPhotoRead): Promise<string[] | null> {
  const images: string[] = [];
  for (const id of read.pictures) {
    const image = await readReceiptFile(store, id);
    if (!image) return null;
    images.push(image);
  }
  return images.length > 0 ? images : null;
}

/** false: the server gave no answer, so there is no use in asking for the others now */
async function resumeOne<R>(env: ResumeEnv<R>, read: PendingPhotoRead): Promise<boolean> {
  const { store } = env;
  if (!(await isPending(store, read))) return true;
  const over = async () => {
    await settlePhotoRead(store, read);
    env.taken(read.id);
  };
  const images = (await awaiting(env, read)) && (await picturesOf(store, read));
  if (!images) {
    await over();
    return true;
  }
  const answer = await env.ask(images, read.id);
  if (answer.state === 'lost' || answer.state === 'away') {
    await notePhotoReadLost(store, read, answer.state === 'away' ? Date.now() + READER_AWAY_WAIT_MS : undefined);
    return answer.state === 'away';
  }
  // the receipt may have gone, or been given lines, while the reader was at it
  const receipt = answer.state === 'read' ? await awaiting(env, read) : null;
  if (receipt && answer.state === 'read') await env.land(read, receipt, answer.reading);
  await over();
  return true;
}

/** asks again for every read whose answer never came, under its own id; called where the server was just reached */
export async function resumePhotoReads<R>(env: ResumeEnv<R>): Promise<void> {
  for (const read of Object.values(await pendingPhotoReads(env.store))) {
    if ((read.notBefore ?? 0) > Date.now()) continue;
    let answered = true;
    await holdPhotoRead(
      read.receiptId,
      async () => {
        answered = await resumeOne(env, read);
      },
      true,
    );
    if (!answered) return;
  }
}

/** the person said no to the reader: nothing is waited for */
export async function dropPhotoReads(store: StorageBackend): Promise<void> {
  if (Object.keys(await pendingPhotoReads(store)).length > 0) await store.metaDelete(PENDING_META);
}
