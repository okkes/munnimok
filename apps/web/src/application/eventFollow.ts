import { v5 as uuidv5 } from 'uuid';
import type { StorageBackend } from '@/db/backend';
import { visibleTransactions } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import { STAMP_ROOM, derivedOpId, stampBehind } from '@/db/repo';
import type { Repo } from '@/db/repo';
import type { AccountLinkRow, EntityName, EventSpaceRow, EventTxRow, SpaceRow, TransactionRow, TxMetaRow, TxView } from '@/db/types';
import { planFollow, unitsOf, withUnitEvents } from '@/domain/eventClaims';
import type { ClaimFacts, FollowUnit, FollowWrite, Unit } from '@/domain/eventClaims';
import { eventScopeId } from '@/domain/eventIds';
import { eventTotals } from '@/domain/events';
import { txMetaId } from '@/domain/feedIds';
import { netAmountCents, partNetCents } from '@/domain/reimbursement';
import { txTitle } from '@/lib/text';
import { cursorKey } from '@/sync/drain';
import { DELETED_FIELD } from '@/sync/merge';
import { logActivityAs } from './activity';
import { claimFiles } from './eventStore';

// every device of a space writes the same claims from the same synced rows: each write lands right behind the stamps
// that call for it, under an op id those stamps decide, so a second device or a second run changes nothing

/** the events in two or more spaces, with their live links; an event in one space is left out unread */
async function sharedEvents(store: StorageBackend, only?: ReadonlySet<string>): Promise<Map<string, EventSpaceRow[]>> {
  const byEvent = new Map<string, EventSpaceRow[]>();
  for (const link of await store.allRows('eventSpace')) {
    if (link.deleted !== 0 || link.spaceId !== eventScopeId(link.eventId) || (only && !only.has(link.eventId))) continue;
    byEvent.set(link.eventId, [...(byEvent.get(link.eventId) ?? []), link]);
  }
  for (const [eventId, links] of byEvent) if (links.length < 2) byEvent.delete(eventId);
  return byEvent;
}

/** what a space holds of its payments: the view, and the rows its own word on each payment is stored in */
interface SpaceSide {
  space: SpaceRow;
  txs: SpaceTx[];
  metas: Map<string, TxMetaRow>;
  own: Map<string, TransactionRow>;
}

async function sideOf(store: StorageBackend, space: SpaceRow): Promise<SpaceSide> {
  const [txs, metas, own] = await Promise.all([visibleTransactions(store, space.id), store.bySpace('txMeta', space.id), store.bySpace('transaction', space.id)]);
  return { space, txs, metas: new Map(metas.map((meta) => [meta.txId, meta])), own: new Map(own.map((row) => [row.id, row])) };
}

const storedOf = (side: SpaceSide, tx: SpaceTx): TxMetaRow | TransactionRow | undefined => (tx.feedSpaceId ? side.metas.get(tx.id) : side.own.get(tx.id));

/** the stamp of the stored value that carries a unit's event; a removed overlay carries none since its removal */
function unitStamp(stored: TxMetaRow | TransactionRow | undefined, unit: Unit): string | undefined {
  const stamps = stored?.fieldVersions ?? {};
  if (stored?.deleted !== 0) return stamps[DELETED_FIELD];
  if (unit.partIndex !== undefined) return stamps.splits;
  // an unsplit payment's event can sit on its lone part: then the parts' stamp counts too
  const both = [stamps.eventId, stored.splits?.length ? stamps.splits : undefined].filter((stamp): stamp is string => !!stamp);
  return both.reduce<string | undefined>((max, stamp) => (!max || stamp > max ? stamp : max), undefined);
}

/** the payment as if only this unit were in the event */
function unitAlone(tx: SpaceTx, unit: Unit, eventId: string): TxView {
  if (unit.partIndex === undefined) return { ...tx, eventId, splits: tx.splits?.map((part) => ({ ...part, eventId })) };
  return { ...tx, eventId: undefined, splits: tx.splits?.map((part, index) => ({ ...part, eventId: index === unit.partIndex ? eventId : '' })) };
}

/** what the space's claim of one unit says: its own title and figures, as its own list shows them */
export function claimFactsOf(tx: SpaceTx, unit: Unit, eventId: string): ClaimFacts {
  const part = unit.partIndex === undefined ? undefined : tx.splits?.[unit.partIndex];
  const sign = tx.amountCents < 0 ? -1 : 1;
  const { spentCents, receivedCents } = eventTotals([unitAlone(tx, unit, eventId)], eventId);
  return {
    txId: tx.id,
    home: tx.feedSpaceId ?? tx.spaceId,
    txAbsCents: Math.abs(tx.amountCents),
    absCents: unit.absCents,
    title: txTitle(tx),
    date: tx.date,
    amountCents: part ? sign * partNetCents(part) : netAmountCents(tx),
    currency: tx.currency,
    txType: part?.txType ?? tx.txType,
    spentCents,
    receivedCents,
  };
}

/** the units that can matter to one event: those in it, and those of payments some space claims there */
function followUnits(side: SpaceSide, eventId: string, claimed: ReadonlySet<string>): FollowUnit[] {
  const out: FollowUnit[] = [];
  for (const tx of side.txs) {
    for (const unit of unitsOf(tx)) {
      if (unit.eventId !== eventId && !claimed.has(tx.id)) continue;
      out.push({ ...unit, txId: tx.id, stamp: unitStamp(storedOf(side, tx), unit), facts: claimFactsOf(tx, unit, eventId) });
    }
  }
  return out;
}

/** one write, stamped right behind what calls for it; where no stamp room is left it is an ordinary edit */
async function stamped(repo: Repo, spaceId: string, entity: EntityName, entityId: string, fields: Record<string, unknown>, deleted: boolean, after: readonly (string | undefined)[]): Promise<number> {
  const hlc = stampBehind(after, [entity, entityId, fields, deleted]);
  if (hlc.length > STAMP_ROOM) {
    if (deleted) await repo.remove(entity, spaceId, entityId);
    else await repo.upsert(entity, spaceId, entityId, fields as never);
    return 1;
  }
  return repo.upsertStamped(spaceId, [{ entity, entityId, fields, hlc, opId: derivedOpId(spaceId, entity, entityId, hlc), ...(deleted ? { deleted: true } : {}) }]);
}

/** the space's word on a payment, written where its other word on that payment is kept */
async function writeUnits(repo: Repo, side: SpaceSide, tx: SpaceTx, writes: readonly Extract<FollowWrite, { kind: 'unit' }>[]): Promise<number> {
  const stored = storedOf(side, tx);
  const live = stored?.deleted === 0;
  const fields = withUnitEvents({ amountCents: tx.amountCents, eventId: live ? stored.eventId : undefined, splits: live ? stored.splits : undefined }, new Map(writes.map((w) => [w.key, w.eventId])));
  if (Object.keys(fields).length === 0) return 0;
  const after = [...writes.flatMap((w) => w.after), ...Object.keys(fields).map((field) => stored?.fieldVersions?.[field]), stored?.fieldVersions?.[DELETED_FIELD]];
  if (!tx.feedSpaceId) return stamped(repo, side.space.id, 'transaction', tx.id, fields, false, after);
  // a first overlay brings the row's id and its review flag, as every overlay write does
  const overlay = live ? fields : { txId: tx.id, needsReview: tx.needsReview, ...fields };
  return stamped(repo, side.space.id, 'txMeta', txMetaId(side.space.id, tx.id), overlay, false, after);
}

const LOST_NS = '5e0f3c7a-91d2-4b86-a4e5-2f7c8b1d9a03';

async function applyWrites(store: StorageBackend, repo: Repo, side: SpaceSide, eventId: string, writes: readonly FollowWrite[]): Promise<number> {
  const scope = eventScopeId(eventId);
  let changed = 0;
  const units = new Map<string, Extract<FollowWrite, { kind: 'unit' }>[]>();
  for (const write of writes) {
    if (write.kind === 'unit') units.set(write.txId, [...(units.get(write.txId) ?? []), write]);
    else if (write.kind === 'publish') changed += await stamped(repo, scope, 'eventTx', write.claimId, write.fields as unknown as Record<string, unknown>, false, write.after);
    else if (write.kind === 'end') changed += await endWithFiles(store, repo, scope, write.claimId, write.after);
    else if (write.kind === 'name') changed += await stamped(repo, scope, 'eventSpace', write.linkId, { spaceName: write.name }, false, write.after);
  }
  const txById = new Map(side.txs.map((tx) => [tx.id, tx]));
  for (const [txId, unitWrites] of units) {
    const tx = txById.get(txId);
    if (tx) changed += await writeUnits(repo, side, tx, unitWrites);
  }
  const eventName = (await store.get('eventInfo', eventId))?.name;
  for (const write of writes) {
    if (write.kind !== 'lost') continue;
    // one line per space and unit, whichever of the space's devices saw it lose
    const id = uuidv5(`eventTxLost:${side.space.id}:${eventId}:${write.txId}:${write.key}`, LOST_NS);
    await logActivityAs(store, repo, side.space.id, id, 'eventTxLost', write.title, eventName ? { detail2: eventName } : undefined);
  }
  return changed;
}

/** a claim ends with its pictures */
async function endWithFiles(store: StorageBackend, repo: Repo, scope: string, claimId: string, after: readonly string[]): Promise<number> {
  let changed = 0;
  for (const file of await claimFiles(store, scope, [claimId])) changed += await stamped(repo, scope, 'eventFile', file.id, {}, true, [...after, ...Object.values(file.fieldVersions ?? {})]);
  return changed + (await stamped(repo, scope, 'eventTx', claimId, {}, true, after));
}

/** may this identity end another space's claim: as a writer of that space, or as a writer of one of the event's spaces
 *  that shows the payment's account (the server's rule) */
function claimEnder(store: StorageBackend, repo: Repo, held: ReadonlySet<string>, links: readonly EventSpaceRow[]): (claim: EventTxRow) => Promise<boolean> {
  const writes = (spaceId: string) => held.has(spaceId) && repo.canWrite(spaceId);
  const accountLinks = new Map<string, AccountLinkRow[]>();
  const shows = async (spaceId: string, home: string) => {
    if (!accountLinks.has(spaceId)) accountLinks.set(spaceId, await store.bySpace('accountLink', spaceId));
    return (accountLinks.get(spaceId) ?? []).some((link) => link.deleted === 0 && link.archived !== 1 && link.feedSpaceId === home);
  };
  return async (claim) => {
    if (writes(claim.claimSpaceId)) return true;
    for (const link of links) if (writes(link.linkedSpaceId) && (await shows(link.linkedSpaceId, claim.home))) return true;
    return false;
  };
}

/** which other spaces' claims this space's writer may end: decided before the pure plan reads them */
async function enders(claims: readonly EventTxRow[], spaceId: string, mayEnd: (claim: EventTxRow) => Promise<boolean>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const claim of claims) if (claim.deleted === 0 && claim.claimSpaceId !== spaceId && (await mayEnd(claim))) out.add(claim.id);
  return out;
}

// one space's writes can call for another's on the same device (Home attaches, then Family adopts): a few rounds settle it
const ROUNDS = 4;

/** every space this identity may write keeps its stored attachments and its claims in each of its shared events in step
 *  with every space's word; `eventIds` narrows it to those events. Returns the rows it changed */
export async function followEvents(store: StorageBackend, repo: Repo, eventIds?: readonly string[]): Promise<number> {
  let changed = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const now = await followOnce(store, repo, eventIds ? new Set(eventIds) : undefined);
    changed += now;
    if (now === 0) break;
  }
  return changed;
}

async function followOnce(store: StorageBackend, repo: Repo, only: ReadonlySet<string> | undefined): Promise<number> {
  const shared = await sharedEvents(store, only);
  if (shared.size === 0) return 0;
  const spaces = (await store.allRows('space')).filter((space) => space.deleted === 0 && !!space.kind).sort((a, b) => a.id.localeCompare(b.id));
  const held = new Set(spaces.map((space) => space.id));
  let changed = 0;
  for (const space of spaces) {
    // a reader writes nothing: the space's writers do this work
    if (!repo.canWrite(space.id)) continue;
    const events = [...shared].filter(([, links]) => links.some((link) => link.linkedSpaceId === space.id));
    if (events.length === 0) continue;
    let side = await sideOf(store, space);
    for (const [eventId, links] of events) {
      const claims = (await store.bySpace('eventTx', eventScopeId(eventId))).filter((claim) => claim.eventId === eventId);
      const endable = await enders(claims, space.id, claimEnder(store, repo, held, links));
      const writes = planFollow({
        spaceId: space.id,
        spaceName: space.name,
        eventId,
        units: followUnits(side, eventId, new Set(claims.map((claim) => claim.txId))),
        claims,
        links,
        mayEnd: (claim) => endable.has(claim.id),
      });
      if (writes.length === 0) continue;
      changed += await applyWrites(store, repo, side, eventId, writes);
      // the next event of the space reads its payments as this one left them
      side = await sideOf(store, space);
    }
  }
  return changed;
}

let running = false;
const PULLED_KEY = 'eventFollowPulled';

/** one pass at a time on a device: the passes after a write and after a sync round read what the other may be writing */
async function alone<T>(busy: T, pass: () => Promise<T>): Promise<T> {
  if (running) return busy;
  running = true;
  try {
    return await pass();
  } finally {
    running = false;
  }
}

/** right after a local write: false when another pass was running, so the caller tries again */
export const followEventsNow = (store: StorageBackend, repo: Repo): Promise<boolean> =>
  alone(false, async () => {
    await followEvents(store, repo);
    return true;
  });

/** what a sync round can have changed for the pass: the cursors of the spaces in shared events, their feeds and the
 *  events' scopes */
async function pulledState(store: StorageBackend): Promise<string> {
  const shared = await sharedEvents(store);
  const ids = new Set<string>();
  for (const [eventId, links] of shared) {
    ids.add(eventScopeId(eventId));
    for (const link of links) ids.add(link.linkedSpaceId);
  }
  for (const spaceId of [...ids]) for (const link of await store.bySpace('accountLink', spaceId)) ids.add(link.feedSpaceId);
  const parts: string[] = [];
  for (const id of [...ids].sort((a, b) => a.localeCompare(b))) parts.push(`${id}:${Number((await store.metaGet(cursorKey(id)))?.value ?? 0)}`);
  return parts.join('|');
}

/** after a sync round that ended idle: what another space or device did reaches this one's spaces */
export function followEventsAfterSync(store: StorageBackend, repo: Repo): Promise<number> {
  return alone(0, async () => {
    const pulled = await pulledState(store);
    if (pulled === '' || (await store.metaGet(PULLED_KEY))?.value === pulled) return 0;
    const changed = await followEvents(store, repo);
    await store.metaPut(PULLED_KEY, pulled);
    return changed;
  });
}
