import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { LineCat, ReceiptRow } from '@/db/types';
import { answeredLineCat, dueLines } from '@/domain/receiptLineCats';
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
}

/** null: no answer at all (offline, or the receipt is not on munni's server yet) — nothing is kept of it */
export type AskLines = (spaceId: string, receiptId: string, lines: readonly number[], ai: boolean) => Promise<LinesReply | null>;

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

interface Due {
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
async function askOne(store: StorageBackend, repo: Repo, ask: AskLines, { receipt, lines, ai }: Due, version: string): Promise<{ reply: LinesReply | null; answered: boolean }> {
  const asked = lines.slice(0, CALL_LINES);
  const reply = await ask(receipt.spaceId, receipt.id, asked, ai);
  if (!reply) return { reply, answered: false };
  const answered = await keepAnswers(store, repo, receipt, reply.lines, reply.catalog || version);
  return { reply: { ...reply, more: reply.more || lines.length > asked.length }, answered };
}

/** a limit the reader states is kept, so every automatic pass waits for it */
async function stoppedBy(store: StorageBackend, outcome: CategoriseOutcome, reply: LinesReply): Promise<CategoriseOutcome> {
  if (reply.state === 'unavailable') return { ...outcome, state: 'unavailable', more: true };
  if (reply.until) await store.metaPut(PAUSED_META, reply.until);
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
    if (!reply) continue;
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

const localDay = (at: Date): string => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

/** a receipt the shop handed over on or after a day (yyyy-mm-dd): told by when the row was first written, since a
 *  purchase from before that day can still arrive after it. The day is one of the person's own calendar, so the
 *  writing is read on that calendar too: read as UTC, the first hour after midnight belonged to the day before */
export function handedOverOnOrAfter(receipt: ReceiptRow, since: string): boolean {
  const first = Object.values(receipt.fieldVersions).reduce((min, stamp) => (min === '' || stamp < min ? stamp : min), '');
  return first !== '' && localDay(new Date(decodeHlc(first).wallMs)) >= since;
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
