import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { LineCat, ReceiptRow } from '@/db/types';
import { localIsoDay } from '@/domain/periods';
import { answeredLineCat, dueLines, lineMark } from '@/domain/receiptLineCats';
import { decodeHlc } from '@/sync/hlc';
import { myReceiptFeeds } from './storeFeed';

// The reader answers for the lines of one receipt it sees whole, from munni's own list; the device keeps each answer
// on the receipt (`lineCats`), the same in every space that reads it. A pass asks a few receipts one after the other,
// and of each only the lines that are due: never asked, "none fits" said against another list, a failure whose wait
// is over. Categorising writes nothing else: a person's picks and a payment's categories stay as they are

/** receipts per pass: each may cost one of the person's reads */
export const PASS_RECEIPTS = 5;
/** lines per call: what the API answers at once */
export const CALL_LINES = 120;

export type LinesState = 'ok' | 'limited' | 'capped' | 'unavailable';

/** one asked line's outcome, as the API says it */
export interface LineResult {
  line: number;
  result: LineCat['s'];
  key: string | null;
  offLines: number[] | null;
  offReceipt: boolean;
  /** answered from what is known of the product, not read now */
  cached: boolean;
}

/** limited / capped: the reader is back at `until`. unavailable: the reader gave no usable answer. In every state
 *  `lines` may hold answers known for a product; a line it does not name stays as it was */
export interface LinesReply {
  state: LinesState;
  /** the version of the reader's list the answers were given against */
  catalog: string;
  lines: LineResult[];
  /** lines were left for a next call */
  more: boolean;
  until: string | null;
  /** this answer cost one of the person's reads */
  spent: boolean;
}

/** null: no answer at all (offline, a server that is away). missing: the server holds no such receipt this identity may
 *  ask about, or not yet. Nothing is kept of either */
export type LinesAnswer = LinesReply | 'missing' | null;

/** `readId` names a read the reader may be asked for (null: it may not): sent again under it, a read whose answer was
 *  lost on the way costs nothing and brings the first answer */
export type AskLines = (spaceId: string, receiptId: string, lines: readonly number[], ai: boolean, readId: string | null) => Promise<LinesAnswer>;

/** none: nothing was due */
export type CategoriseState = 'ok' | 'none' | Exclude<LinesState, 'ok'>;

export interface CategoriseOutcome {
  state: CategoriseState;
  /** receipts whose lines got an answer */
  receipts: number;
  /** another pass would find more to ask */
  more: boolean;
  /** limited and capped: when the reader is back (ISO) */
  until?: string | null;
}

export interface PassOptions {
  /** the reader's list now: what was said against another is due again */
  version: string;
  /** an automatic pass: it tries less often, and waits while the reader is paused */
  auto: boolean;
  /** whether the reader itself may be asked about this receipt; else only what is known of its products answers */
  ai: (receipt: ReceiptRow) => boolean;
  /** whether the list still offers a key */
  offered?: (key: string) => boolean;
}

// device-local: a limit the reader said holds for every automatic pass, across restarts
const PAUSED_META = 'receiptCats.pausedUntil';
// device-local: a receipt only what is known of its products could answer is not looked up again on every pass
const KNOWN_META = 'receiptCats.knownAsked';
/** how long an automatic pass leaves a receipt it looked up without the reader */
export const KNOWN_WAIT_MS = 24 * 60 * 60 * 1000;

async function pausedUntil(store: StorageBackend, now: number): Promise<string | null> {
  const until = (await store.metaGet(PAUSED_META))?.value;
  return typeof until === 'string' && Date.parse(until) > now ? until : null;
}

async function knownAsked(store: StorageBackend, now: number): Promise<Record<string, number>> {
  const kept = (await store.metaGet(KNOWN_META))?.value as Record<string, number> | undefined;
  return Object.fromEntries(Object.entries(kept ?? {}).filter(([, at]) => now - at < KNOWN_WAIT_MS));
}

// device-local: the reads that were asked and have no answer yet, by receipt
const READS_META = 'receiptCats.reads';
/** as long as the server keeps what a read came to: an id older than that names nothing any more */
export const READ_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

interface OpenRead {
  id: string;
  /** the question: which lines, each as it read */
  of: string;
  at: number;
}

async function openReads(store: StorageBackend, now: number): Promise<Record<string, OpenRead>> {
  const kept = (await store.metaGet(READS_META))?.value as Record<string, OpenRead> | undefined;
  return Object.fromEntries(Object.entries(kept ?? {}).filter(([, read]) => now - read.at < READ_KEPT_MS));
}

/** the id of this read, the same as long as the same question has no answer: over a restart, and in a second tab */
async function readIdFor(store: StorageBackend, receipt: ReceiptRow, lines: readonly number[]): Promise<string> {
  const of = lines.map((line) => `${line}:${receipt.items?.[line] ? lineMark(receipt.items[line]) : ''}`).join();
  const now = Date.now();
  let id = '';
  await store.transact(['meta'], async (tx) => {
    const reads = await openReads(tx, now);
    if (reads[receipt.id]?.of !== of) reads[receipt.id] = { id: crypto.randomUUID(), of, at: now };
    id = reads[receipt.id].id;
    await tx.metaPut(READS_META, reads);
  });
  return id;
}

async function readAnswered(store: StorageBackend, receiptId: string, id: string): Promise<void> {
  await store.transact(['meta'], async (tx) => {
    const reads = await openReads(tx, Date.now());
    if (reads[receiptId]?.id !== id) return;
    delete reads[receiptId];
    await tx.metaPut(READS_META, reads);
  });
}

export interface Due {
  receipt: ReceiptRow;
  lines: number[];
  ai: boolean;
}

/** the receipts with lines to ask, those the reader may read first, then the oldest */
function dueOf(repo: Repo, receipts: readonly ReceiptRow[], options: PassOptions, now: number, lookedUp: Readonly<Record<string, number>>): Due[] {
  const due: Due[] = [];
  for (const receipt of receipts) {
    if (receipt.deleted !== 0 || !repo.canWrite(receipt.spaceId)) continue;
    const ai = options.ai(receipt);
    // a photo's lines are known only by reading it; a lookup the automatic pass made lately would find the same
    if (!ai && (receipt.source === 'photo' || (options.auto && receipt.id in lookedUp))) continue;
    const lines = dueLines(receipt, { version: options.version, now, auto: options.auto, offered: options.offered });
    if (lines.length > 0) due.push({ receipt, lines, ai });
  }
  return due.sort((a, b) => Number(b.ai) - Number(a.ai) || a.receipt.date.localeCompare(b.receipt.date) || a.receipt.id.localeCompare(b.receipt.id));
}

/** the answers onto the receipt, each said of the line as it was asked; a line the reply does not name stays as it was.
 *  Answers whether any line got an answer */
async function keepAnswers(store: StorageBackend, repo: Repo, asked: ReceiptRow, results: readonly LineResult[], version: string): Promise<boolean> {
  const now = await store.get('receipt', asked.id);
  if (now?.deleted !== 0 || results.length === 0) return false;
  const at = new Date().toISOString();
  const lineCats: Record<string, LineCat> = { ...now.lineCats };
  let answered = false;
  for (const said of results) {
    const item = asked.items?.[said.line];
    if (!item) continue;
    lineCats[String(said.line)] = answeredLineCat(item, said, now.lineCats?.[String(said.line)], version, at);
    answered ||= said.result !== 'failed';
  }
  await repo.upsert('receipt', now.spaceId, now.id, { lineCats });
  return answered;
}

// whatever the reply's state, its lines are kept as each says: a stopped or unavailable reader can still hand back
// answers known for a product, and only a line the reply names as failed counts a try
export async function askOne(store: StorageBackend, repo: Repo, ask: AskLines, { receipt, lines, ai }: Due, version: string): Promise<{ reply: LinesAnswer; answered: boolean }> {
  const asked = lines.slice(0, CALL_LINES);
  const readId = ai ? await readIdFor(store, receipt, asked) : null;
  const reply = await ask(receipt.spaceId, receipt.id, asked, ai, readId);
  if (!reply || reply === 'missing') return { reply, answered: false };
  const answered = await keepAnswers(store, repo, receipt, reply.lines, reply.catalog || version);
  // only once its answers are on the receipt: an app that stops in between asks for the same answer again
  if (readId) await readAnswered(store, receipt.id, readId);
  return { reply: { ...reply, more: reply.more || lines.length > asked.length }, answered };
}

/** a limit the reader states is kept, so every automatic pass waits for it */
export const pauseUntil = (store: StorageBackend, until: string): Promise<void> => store.metaPut(PAUSED_META, until);

async function stoppedBy(store: StorageBackend, outcome: CategoriseOutcome, reply: LinesReply): Promise<CategoriseOutcome> {
  if (reply.state === 'unavailable') return { ...outcome, state: 'unavailable', more: true };
  if (reply.until) await pauseUntil(store, reply.until);
  return { ...outcome, state: reply.state, more: true, until: reply.until };
}

/** at most `PASS_RECEIPTS` receipts, one call each, one after the other; a reader that says stop ends the pass */
export async function categoriseReceipts(store: StorageBackend, repo: Repo, receipts: readonly ReceiptRow[], ask: AskLines, options: PassOptions): Promise<CategoriseOutcome> {
  const now = Date.now();
  const paused = options.auto ? await pausedUntil(store, now) : null;
  if (paused) return { state: 'limited', receipts: 0, more: true, until: paused };
  const lookedUp = await knownAsked(store, now);
  const due = dueOf(repo, receipts, options, now, lookedUp);
  if (due.length === 0) return { state: 'none', receipts: 0, more: false };

  // nothing reached munni's server (offline, every receipt still on its way) is "not available" as well
  const outcome: CategoriseOutcome = { state: 'unavailable', receipts: 0, more: due.length > PASS_RECEIPTS };
  for (const entry of due.slice(0, PASS_RECEIPTS)) {
    const { reply, answered } = await askOne(store, repo, ask, entry, options.version);
    if (!reply || reply === 'missing') continue;
    outcome.receipts += Number(answered);
    if (reply.state !== 'ok') return stoppedBy(store, outcome, reply);
    outcome.state = 'ok';
    outcome.more ||= reply.more;
    if (!entry.ai && options.auto) {
      lookedUp[entry.receipt.id] = now;
      await store.metaPut(KNOWN_META, lookedUp);
    }
  }
  return outcome;
}

/** the receipts a person's own word would have asked now, in the order they are asked */
export const dueNow = (repo: Repo, receipts: readonly ReceiptRow[], options: PassOptions): Due[] => dueOf(repo, receipts, options, Date.now(), {});

/** a receipt the shop handed over on or after a day (yyyy-mm-dd): told by when the row was first written, since a
 *  purchase from before that day can still arrive after it. The day is one of the person's own calendar, so the
 *  writing is read on that calendar too: read as UTC, the first hour after midnight belonged to the day before */
export function handedOverOnOrAfter(receipt: ReceiptRow, since: string): boolean {
  const first = Object.values(receipt.fieldVersions).reduce((min, stamp) => (min === '' || stamp < min ? stamp : min), '');
  return first !== '' && localIsoDay(new Date(decodeHlc(first).wallMs)) >= since;
}

/** every receipt this identity owns: its scans and what its connections fetched */
export async function myOwnReceipts(store: StorageBackend): Promise<ReceiptRow[]> {
  const rows: ReceiptRow[] = [];
  for (const feedId of await myReceiptFeeds(store)) rows.push(...(await store.bySpace('receipt', feedId)).filter((r) => r.deleted === 0));
  return rows;
}

/** what an automatic pass looks at: the fetched receipts this identity owns, and every photographed one it may write */
export async function passReceipts(store: StorageBackend, repo: Repo): Promise<ReceiptRow[]> {
  const fetched = (await myOwnReceipts(store)).filter((receipt) => receipt.source !== 'photo');
  const photos = (await store.allRows('receipt')).filter((receipt) => receipt.deleted === 0 && receipt.source === 'photo' && repo.canWrite(receipt.spaceId));
  return [...fetched, ...photos];
}
