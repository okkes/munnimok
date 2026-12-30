import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { linkedTxIds } from '@/domain/receiptLink';
import { spaceAccountLinks, spaceReadRows, visibleTransactions } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { TransactionRow, TxMetaRow } from '@/db/types';
import { TWIN_DAYS_AFTER, TWIN_DAYS_BEFORE, pairReservedWithBooked } from '@/domain/reservedTwin';
import { cursorKey } from '@/sync/drain';
import { decodeHlc } from '@/sync/hlc';
import { DELETED_FIELD } from '@/sync/merge';
import { carry, personsKeys, repointEntries, repointReceiptLinks, retireLegs } from './rowCarry';

// #533: what a person set on a reserved charge follows to its booked twin (domain/reservedTwin pairs them)
// the twin keeps waiting in the review (the booked amount may differ); rows that pointed at the hold point at the twin
// the hold's overlay is retired once carried, so devices converge, or when no booking can follow any more

const DAY_MS = 86_400_000;
/** a reserved row gone longer than a booking may follow was released, not booked */
export const GIVE_UP_MS = TWIN_DAYS_AFTER * DAY_MS;
/** how far apart two reservations can lie and still claim the same booking */
const REACH_MS = (TWIN_DAYS_BEFORE + TWIN_DAYS_AFTER) * DAY_MS;
const FINGERPRINT_KEY = 'reservedCarryFingerprint';

const holdsOpinion = (meta: TxMetaRow): boolean => personsKeys(meta, meta.txId).size > 0;

export const tombstoneMs = (row: TransactionRow): number => {
  const stamp = row.fieldVersions[DELETED_FIELD];
  return stamp ? decodeHlc(stamp).wallMs : 0;
};

interface GoneHold {
  raw: TransactionRow;
}

async function feedRows(store: StorageBackend, spaceId: string): Promise<{ gone: Map<string, GoneHold>; booked: Map<string, TransactionRow[]> }> {
  const gone = new Map<string, GoneHold>();
  const booked = new Map<string, TransactionRow[]>();
  for (const link of await spaceAccountLinks(store, spaceId)) {
    for (const row of await store.bySpace('transaction', link.feedSpaceId)) {
      if (row.accountId === link.accountId && row.pending === 1 && row.deleted === 1) gone.set(row.id, { raw: row });
    }
  }
  if (gone.size === 0) return { gone, booked };
  // a booking is a twin where the lists show it: one another source replaced still is, in a space that keeps it
  for (const { link, rows } of (await spaceReadRows(store, spaceId)).linked) {
    for (const row of rows) {
      if (row.accountId === link.accountId && row.pending !== 1) booked.set(row.accountId, [...(booked.get(row.accountId) ?? []), row]);
    }
  }
  return { gone, booked };
}

async function freeProposals(store: StorageBackend, repo: Repo, spaceId: string, txId: string): Promise<void> {
  for (const link of await store.bySpace('receiptLink', spaceId)) {
    // the matcher passes over a receipt that still asks about a row: the question must go before it can ask again
    if (link.deleted === 0 && link.proposedTxId === txId) await repo.upsert('receiptLink', spaceId, link.id, { proposedTxId: null as never });
  }
}

async function retire(store: StorageBackend, repo: Repo, spaceId: string, raw: TransactionRow, meta: TxMetaRow | undefined): Promise<void> {
  if (!meta) return;
  await retireLegs(store, repo, raw, meta);
  await repo.remove('txMeta', spaceId, meta.id);
}

function twinsOf(waiting: readonly GoneHold[], gone: readonly GoneHold[], booked: readonly TransactionRow[]): Map<string, TransactionRow> {
  const days = waiting.map((hold) => Date.parse(hold.raw.date)).filter((ms) => !Number.isNaN(ms));
  if (days.length === 0) return new Map();
  // only the rows near the waiting ones: years of reservations and bookings need not meet each other
  const from = Math.min(...days) - REACH_MS;
  const to = Math.max(...days) + REACH_MS;
  const within = (row: TransactionRow, slack: number): boolean => {
    const day = Date.parse(row.date);
    return day >= from - slack && day <= to + slack;
  };
  // every reservation in reach claims its own booking — with a story or not, filed or not —
  // so none of them is left to take a look-alike's
  const claimants = gone.map((hold) => hold.raw).filter((raw) => within(raw, 0));
  const candidates = booked.filter((row) => within(row, REACH_MS));
  const pairs = pairReservedWithBooked(claimants, candidates);
  const byId = new Map(candidates.map((row) => [row.id, row]));
  const twins = new Map<string, TransactionRow>();
  for (const { raw } of waiting) {
    const twin = byId.get(pairs.get(raw.id) ?? '');
    if (twin) twins.set(raw.id, twin);
  }
  return twins;
}

async function carryInSpace(store: StorageBackend, repo: Repo, spaceId: string, now: number): Promise<number> {
  const { gone, booked } = await feedRows(store, spaceId);
  if (gone.size === 0) return 0;
  const metas = new Map((await store.bySpace('txMeta', spaceId)).filter((m) => m.deleted === 0).map((m) => [m.txId, m]));
  // a receipt lives on its link, not on the overlay: a reserved row may carry nothing else
  const withReceipt = new Set(
    (await store.bySpace('receiptLink', spaceId))
      .filter((link) => link.deleted === 0)
      .flatMap((link) => [...linkedTxIds(link), link.proposedTxId]),
  );
  // #547: an entry linked to a reserved row is a story too — the link must reach the booking
  const withEntry = new Set((await store.bySpace('transaction', spaceId)).filter((row) => row.deleted === 0 && !!row.bankTxId).map((row) => row.bankTxId!));
  const stories = [...gone.values()].filter(({ raw }) => {
    const meta = metas.get(raw.id);
    return (!!meta && holdsOpinion(meta)) || withReceipt.has(raw.id) || withEntry.has(raw.id);
  });
  if (stories.length === 0) return 0;

  let carried = 0;
  let viewed: SpaceTx[] | null = null;
  const view = async () => (viewed ??= await visibleTransactions(store, spaceId));
  const at: CarryAt = { store, repo, spaceId, metas };
  for (const [accountId, holds] of groupBy(stories, (hold) => hold.raw.accountId)) {
    const waiting = await stillWaiting(at, holds, now);
    const twins = twinsOf(waiting, [...gone.values()].filter((hold) => hold.raw.accountId === accountId), booked.get(accountId) ?? []);
    for (const hold of waiting) {
      const twin = twins.get(hold.raw.id);
      if (twin && (await carryHold(at, hold, twin, view))) carried += 1;
    }
  }
  return carried;
}

interface CarryAt {
  store: StorageBackend;
  repo: Repo;
  spaceId: string;
  metas: ReadonlyMap<string, TxMetaRow>;
}

/** the holds a booking may still follow; one gone longer is retired — whatever still looks like it is another payment's */
async function stillWaiting({ store, repo, spaceId, metas }: CarryAt, holds: readonly GoneHold[], now: number): Promise<GoneHold[]> {
  const waiting: GoneHold[] = [];
  for (const hold of holds) {
    if (now - tombstoneMs(hold.raw) <= GIVE_UP_MS) {
      waiting.push(hold);
      continue;
    }
    await retire(store, repo, spaceId, hold.raw, metas.get(hold.raw.id));
    await freeProposals(store, repo, spaceId, hold.raw.id);
  }
  return waiting;
}

async function carryHold({ store, repo, spaceId, metas }: CarryAt, { raw }: GoneHold, twin: TransactionRow, view: () => Promise<SpaceTx[]>): Promise<boolean> {
  // a booking the review already filed is the person's own decision: only the receipt follows it there
  if (metas.get(twin.id)?.needsReview === 0) {
    const moved = await repointReceiptLinks(store, repo, spaceId, raw.id, twin.id);
    await repointEntries(store, repo, spaceId, raw.id, twin.id);
    await retire(store, repo, spaceId, raw, metas.get(raw.id));
    return moved.length > 0;
  }
  // the booked row keeps its own review flag: the booked amount may differ from the hold's
  await carry(store, repo, spaceId, { from: raw, to: twin }, await view());
  return true;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

export async function carryReservedOpinions(store: StorageBackend, repo: Repo, now = Date.now()): Promise<number> {
  let carried = 0;
  for (const space of (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind)) {
    carried += await carryInSpace(store, repo, space.id, now);
  }
  return carried;
}

/** a space's pull position: the sequence number the engine stores (always a number), 0 before its first pull */
async function pullCursor(store: StorageBackend, spaceId: string): Promise<number> {
  const value = (await store.metaGet(cursorKey(spaceId)))?.value;
  return typeof value === 'number' ? value : 0;
}

/** what can make a carry due: a feed's pull (a reservation goes, a booking lands) or a story landing late */
async function pullFingerprint(store: StorageBackend): Promise<string> {
  const parts: string[] = [];
  const feeds = new Set<string>();
  for (const space of (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind)) {
    // the stories are counted; the space's own pull position is left out — it moves with the echo of every local write
    parts.push(`${space.id}:${await store.countBySpace('txMeta', space.id)}:${await store.countBySpace('receiptLink', space.id)}`);
    for (const link of await spaceAccountLinks(store, space.id)) feeds.add(link.feedSpaceId);
  }
  for (const feedId of [...feeds].sort((a, b) => a.localeCompare(b))) {
    parts.push(`${feedId}:${await pullCursor(store, feedId)}`);
  }
  return parts.join('|');
}

let running = false;

export async function carryReservedOpinionsWhenDue(store: StorageBackend, repo: Repo): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const fingerprint = await pullFingerprint(store);
    if ((await store.metaGet(FINGERPRINT_KEY))?.value === fingerprint) return 0;
    const carried = await carryReservedOpinions(store, repo);
    await store.metaPut(FINGERPRINT_KEY, fingerprint);
    return carried;
  } finally {
    running = false;
  }
}
