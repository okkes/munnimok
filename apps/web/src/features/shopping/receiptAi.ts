import { useSyncExternalStore } from 'react';
import type { PhotoAnswer } from '@/application/photoReads';
import type { LinesAnswer, LinesReply } from '@/application/receiptCategorise';
import type { Allowance } from '@/application/receiptRun';
import type { FigureSure, LineCat, ReceiptItem } from '@/db/types';
import { NO_CATALOG, answeredLineCat } from '@/domain/receiptLineCats';
import type { LineSaid } from '@/domain/receiptLineCats';
import { useSession } from '@/app/session';
import { apiFetch } from '@/lib/api';
import { settingChanged } from '@/lib/settingsBus';
import { readOwned, writeOwned } from './receiptConsent';

/** one line as the API hands it back: checked there, in whole cents; the answer is a key of munni's own list */
export interface ReadLine extends LineSaid {
  name: string;
  quantity: number;
  /** what the quantity measures; null = a count of pieces */
  unit?: NonNullable<ReceiptItem['unit']> | null;
  unitCents?: number | null;
  /** the price per unit as printed, only where `unitCents` cannot hold it */
  unitExact?: string | null;
  /** null or absent: the reader could not read the line's price */
  totalCents?: number | null;
  /** the price was worked out (quantity times unit price), not printed */
  sure?: FigureSure | null;
  kind: 'item' | 'discount' | 'deposit' | 'fee';
}

export interface ReadReceipt {
  merchant: string | null;
  date: string | null;
  currency: string | null;
  /** null or absent: no total could be read */
  totalCents?: number | null;
  /** the total was worked out (the lines' sum), not printed */
  totalSure?: FigureSure | null;
  lines: ReadLine[];
  /** null: there was no printed total to hold the lines against */
  reconciled: boolean | null;
  /** #726: hh:mm and the receipt's own number, when printed (absent from a server that does not read them yet) */
  time?: string | null;
  number?: string | null;
  /** the version of the reader's list the lines were answered against */
  catalog?: string | null;
}

/**
 * ok; limited = this person's reads for today are used up; capped = the
 * month's for everybody; unreadable = the reader made no receipt of the
 * photo; unavailable = no answer to give; lost = no answer arrived, which
 * says nothing about whether the photo was read: it is asked for again.
 */
export type ReceiptReadState = 'ok' | 'limited' | 'capped' | 'unreadable' | 'unavailable' | 'lost';

export interface ReceiptReadReply {
  state: ReceiptReadState;
  receipt: ReadReceipt | null;
  /** limited and capped: when reading is back (ISO) */
  until: string | null;
}

const NO_READING: Omit<ReceiptReadReply, 'state'> = { receipt: null, until: null };
/** refusals that say nothing of the read itself: the same one can be asked for again */
const ASK_AGAIN: ReadonlySet<number> = new Set([401, 408, 425, 426, 429]);

/** #567: the photos go to munni's API, which has a vision model read them and checks every figure itself; the reader
 *  answers from munni's own list, so nothing of a space goes with them. `readId` is the same for every try of one read:
 *  the server answers a second try from the first */
export async function readReceiptPhotos(images: readonly string[], readId: string): Promise<ReceiptReadReply> {
  const res = await apiFetch('/receipts/read', { method: 'POST', body: JSON.stringify({ images, readId }) }).catch(() => null);
  if (!res || res.status >= 500 || ASK_AGAIN.has(res.status)) return { state: 'lost', ...NO_READING };
  if (!res.ok) return { state: 'unavailable', ...NO_READING };
  // a connection cut inside the answer is an answer that did not arrive
  return ((await res.json().catch(() => null)) as ReceiptReadReply | null) ?? { state: 'lost', ...NO_READING };
}

/** the reading is on its receipt: the server need not keep it for the rest of the day. It lets go of it by itself where
 *  this does not arrive */
export function photoReadTaken(readId: string): void {
  void apiFetch(`/receipts/read/${readId}`, { method: 'DELETE' }).catch(() => undefined);
}

export interface ReceiptReadOutcome {
  items: ReceiptItem[];
  /** the reader's answer per line, written with the lines */
  lineCats: Record<string, LineCat>;
  reconciled: boolean;
  /** null: the reading found no total */
  totalCents: number | null;
  totalSure?: FigureSure;
  currency?: string;
  /** the shop and the day as printed — a receipt kept without a transaction has no other source for them */
  merchant?: string;
  date?: string;
  /** #726: what tells two equal purchases apart */
  time?: string;
  number?: string;
}

/** a read asked for again by itself: no screen is there to say what came of it */
export async function askPhotoAgain(images: readonly string[], readId: string): Promise<PhotoAnswer<ReceiptReadOutcome>> {
  const reply = await readReceiptPhotos(images, readId);
  if (reply.state === 'ok' && reply.receipt) return { state: 'read', reading: outcomeOf(reply.receipt) };
  if (reply.state === 'lost') return { state: 'lost' };
  return { state: reply.state === 'unavailable' ? 'away' : 'none' };
}

const figure = (cents: number | null | undefined): number | null => (typeof cents === 'number' ? cents : null);

/** the receipt's total as the reading found it: missing, worked out or stated; a 0 is no total found */
export function readTotal(receipt: Pick<ReadReceipt, 'totalCents' | 'totalSure'>): { totalCents: number | null; totalSure?: FigureSure } {
  const cents = figure(receipt.totalCents);
  if (cents === null || cents <= 0) return { totalCents: null };
  return receipt.totalSure === 'est' ? { totalCents: cents, totalSure: 'est' } : { totalCents: cents };
}

function priceOf(line: ReadLine): Pick<ReceiptItem, 'totalCents' | 'sure'> {
  const cents = figure(line.totalCents);
  return cents !== null && line.sure === 'est' ? { totalCents: cents, sure: 'est' } : { totalCents: cents };
}

const unitPriceOf = (line: ReadLine): Pick<ReceiptItem, 'unitCents' | 'unitExact'> => ({
  ...(typeof line.unitCents === 'number' ? { unitCents: line.unitCents } : {}),
  ...(line.unitExact ? { unitExact: line.unitExact } : {}),
});

/** a plain product carries no kind, a single piece no quantity; a weight or a volume keeps its amount */
const itemOf = (line: ReadLine): ReceiptItem => ({
  name: line.name,
  ...(line.quantity === 1 && !line.unit ? {} : { qty: line.quantity, ...unitPriceOf(line) }),
  ...(line.unit ? { unit: line.unit } : {}),
  ...priceOf(line),
  ...(line.kind === 'item' ? {} : { kind: line.kind }),
});

/** the reader's lines as the receipt keeps them, and its answer for each — said of the line as it is stored, so the
 *  answer holds until the line itself changes */
export function itemsFromRead(receipt: ReadReceipt, at: string): { items: ReceiptItem[]; lineCats: Record<string, LineCat> } {
  const items = receipt.lines.map(itemOf);
  const version = receipt.catalog || NO_CATALOG;
  const lineCats = Object.fromEntries(receipt.lines.map((line, index) => [String(index), answeredLineCat(items[index], line, undefined, version, at)]));
  return { items, lineCats };
}

/** what a reading says of its receipt, as the receipt keeps it */
export const outcomeOf = (receipt: ReadReceipt): ReceiptReadOutcome => ({
  ...itemsFromRead(receipt, new Date().toISOString()),
  reconciled: receipt.reconciled === true,
  ...readTotal(receipt),
  ...(receipt.currency ? { currency: receipt.currency } : {}),
  ...(receipt.merchant ? { merchant: receipt.merchant } : {}),
  ...(receipt.date ? { date: receipt.date } : {}),
  ...(receipt.time ? { time: receipt.time } : {}),
  ...(receipt.number ? { number: receipt.number } : {}),
});

const NOT_THERE: ReadonlySet<number> = new Set([400, 403, 404]);

/** the lines of a receipt munni's server holds, answered with the whole receipt as context; `ai` lets the reader be
 *  asked (one of the day's reads, named by `readId`), else only what is known of its products answers */
export async function askLines(spaceId: string, receiptId: string, lines: readonly number[], ai: boolean, readId: string | null): Promise<LinesAnswer> {
  const res = await apiFetch('/receipts/lines', { method: 'POST', body: JSON.stringify({ spaceId, receiptId, lines, ai, ...(readId ? { readId } : {}) }) }).catch(() => null);
  if (res && NOT_THERE.has(res.status)) return 'missing';
  if (!res?.ok) return null;
  return (await res.json()) as LinesReply;
}

/** what this person may still have read, as the server counts it; null: it could not be asked */
export async function askAllowance(): Promise<Allowance | null> {
  const res = await apiFetch('/receipts/allowance').catch(() => null);
  return res?.ok ? ((await res.json()) as Allowance) : null;
}

// #700: the consent and the three standing orders below follow the account (application/accountSettings) and are kept
// per person on the device (receiptConsent): whoever is signed in now
const own = (name: Parameters<typeof readOwned>[0]): string | null => readOwned(name, useSession.getState().identity);
const setOwn = (name: Parameters<typeof readOwned>[0], value: string | null): void => writeOwned(name, useSession.getState().identity, value);

const CONSENT_KEY = 'munni_receipt_ai';

/** 'yes' once agreed, 'no' once switched off, null before either; a one-time notice names the provider */
export function receiptAiChoice(): 'yes' | 'no' | null {
  const value = own(CONSENT_KEY);
  return value === 'yes' || value === 'no' ? value : null;
}

export function setReceiptAiChoice(choice: 'yes' | 'no'): void {
  setOwn(CONSENT_KEY, choice);
  // "no" ends the standing orders too: nothing is sent on its own after it
  if (choice === 'no') {
    setOwn(AUTO_READ_KEY, null);
    setOwn(AUTO_CATEGORISE_KEY, null);
  }
  settingChanged();
}

const AUTO_READ_KEY = 'munni_receipt_auto_read';

/** #648: a photo is read as soon as it is taken, without the button; only ever on with the consent given */
export function receiptAutoRead(): boolean {
  return own(AUTO_READ_KEY) === 'yes' && receiptAiChoice() === 'yes';
}

export function setReceiptAutoRead(on: boolean): void {
  setOwn(AUTO_READ_KEY, on ? 'yes' : null);
  settingChanged();
}

const AUTO_CATEGORISE_KEY = 'munni_receipt_auto_categorise';

/** #648: the day (yyyy-mm-dd) from which a shop's new receipts have their lines categorised by themselves; null = off.
 *  Receipts from before that day wait for the button: a first switch-on must not send a whole history */
export function receiptAutoCategoriseFrom(): string | null {
  const since = own(AUTO_CATEGORISE_KEY);
  return since && receiptAiChoice() === 'yes' ? since : null;
}

export function setReceiptAutoCategorise(on: boolean, today: string): void {
  setOwn(AUTO_CATEGORISE_KEY, on ? today : null);
  settingChanged();
}

const PHOTO_CLEANUP_KEY = 'munni_receipt_photo_cleanup';

/** #648: what happens to a photo once it was read — kept, deleted when the person uses the reading, or deleted by
 *  itself when the reading adds up (the API checked that its lines make the printed total) */
export type PhotoCleanup = 'off' | 'verified' | 'certain';

export function receiptPhotoCleanup(): PhotoCleanup {
  const value = own(PHOTO_CLEANUP_KEY);
  return value === 'verified' || value === 'certain' ? value : 'off';
}

export function setReceiptPhotoCleanup(mode: PhotoCleanup): void {
  setOwn(PHOTO_CLEANUP_KEY, mode === 'off' ? null : mode);
  settingChanged();
}

/** a reading the photo may go on by itself: every line counted, and they make the total the receipt prints */
export const readingAddsUp = (read: { reconciled: boolean; totalCents: number | null; totalSure?: FigureSure; items: readonly unknown[] }): boolean =>
  read.reconciled && read.totalCents !== null && read.totalCents > 0 && read.totalSure !== 'est' && read.items.length > 0;

// the photos just taken on this device; the read door that shows one of them starts by itself, once
const fresh = new Set<string>();
const watchers = new Set<() => void>();
const changed = () => watchers.forEach((watcher) => watcher());

/** a photo was just taken as this receipt (or link): with the standing order on, it is read where it is shown next */
export function markFreshPhoto(id: string): void {
  if (!receiptAutoRead()) return;
  fresh.add(id);
  changed();
}

export function takeFreshPhoto(id: string): boolean {
  const taken = fresh.delete(id);
  if (taken) changed();
  return taken;
}

/** a door already on screen when its photo is marked learns of it: the row can land before the mark does */
export function useFreshPhoto(id: string | undefined): boolean {
  return useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => !!id && fresh.has(id),
  );
}
