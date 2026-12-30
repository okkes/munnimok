import { v5 as uuidv5 } from 'uuid';
import type { StorageBackend } from '@/db/backend';
import { visibleTransactions } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import { STAMP_ROOM, derivedOpId, stampBehind } from '@/db/repo';
import type { Repo } from '@/db/repo';
import type { AccountLinkRow, EntityName, EventFileRow, EventSpaceRow, EventTxRow, SpaceRow, TransactionRow, TxMetaRow, TxView } from '@/db/types';
import { cardFileIds, isPictureData } from '@/domain/eventCard';
import { planFollow, unitsOf, withUnitEvents } from '@/domain/eventClaims';
import type { ClaimFacts, FollowInput, FollowUnit, FollowWrite, Unit } from '@/domain/eventClaims';
import { eventScopeId, eventTxId } from '@/domain/eventIds';
import { OWN_CURRENCY, eventTotals } from '@/domain/events';
import { txMetaId } from '@/domain/feedIds';
import { netAmountCents, partNetCents } from '@/domain/reimbursement';
import { txTitle } from '@/lib/text';
import { cursorKey } from '@/sync/drain';
import { scopeSettled } from '@/sync/marks';
import { DELETED_FIELD } from '@/sync/merge';
import { feedsShown, wholeHere } from '@/sync/scopes';
import { readSpaceRoles } from '@/sync/spaceAccess';
import { logActivityAs } from './activity';
import { buildEventTxCard, cardSource, stripRow } from './eventCard';
import type { CardSource } from './eventCard';
import { claimFiles } from './eventStore';

// every device of a space writes the same claims from the same synced rows: each write lands right behind the stamps
// that call for it, under an op id those stamps decide, so a second device or a second run changes nothing

const PULLED_KEY = 'eventFollowPulled';

/** what one pass knows of the device's place in the sync */
interface Seen {
  /** the spaces and feeds a server listed for this identity */
  listed: ReadonlySet<string>;
  /** an event was left for a later pass */
  deferred: boolean;
}

/** #883: whether the rows this device holds are whole next to the event's: the claims in its scope came with the words
 *  they were made from, and (for a space) the space and the feeds it shows were read to their end. Where they are not,
 *  the event is left as it is: a claim whose payment is still on the way is not one nothing backs. Asked AFTER the rows
 *  were read, so rows laid down meanwhile are seen here */
async function wholeFor(store: StorageBackend, seen: Seen, eventId: string, spaceId?: string): Promise<boolean> {
  let whole = await scopeSettled(store, eventScopeId(eventId));
  for (const id of whole && spaceId ? [spaceId, ...(await feedsShown(store, spaceId))] : []) whole &&= await wholeHere(store, id, seen.listed);
  if (!whole) seen.deferred = true;
  return whole;
}

interface EventsByLinks {
  /** the events in two or more spaces, with their live links */
  shared: Map<string, EventSpaceRow[]>;
  /** the events back in one space after they were in more: their one live link */
  single: Map<string, EventSpaceRow>;
}

/** one read of the links: an event that was only ever in one space is left out unread */
async function eventsByLinks(store: StorageBackend, only?: ReadonlySet<string>): Promise<EventsByLinks> {
  const live = new Map<string, EventSpaceRow[]>();
  const rows = new Map<string, number>();
  for (const link of await store.allRows('eventSpace')) {
    if (link.spaceId !== eventScopeId(link.eventId) || (only && !only.has(link.eventId))) continue;
    rows.set(link.eventId, (rows.get(link.eventId) ?? 0) + 1);
    if (link.deleted === 0) live.set(link.eventId, [...(live.get(link.eventId) ?? []), link]);
  }
  const out: EventsByLinks = { shared: new Map(), single: new Map() };
  for (const [eventId, links] of live) {
    if (links.length > 1) out.shared.set(eventId, links);
    else if ((rows.get(eventId) ?? 0) > 1) out.single.set(eventId, links[0]);
  }
  return out;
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
  const { spentCents, receivedCents } = eventTotals([unitAlone(tx, unit, eventId)], eventId, OWN_CURRENCY);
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

/** one event as one space sees it, for the plan */
interface EventView {
  side: SpaceSide;
  source: CardSource;
  eventId: string;
  claims: ReadonlyMap<string, EventTxRow>;
  /** the event's picture rows read so far */
  files: Map<string, EventFileRow>;
  checkFiles: boolean;
}

/** the unit with what the other spaces would read of it now */
async function withCard(store: StorageBackend, view: EventView, unit: FollowUnit): Promise<FollowUnit> {
  const tx = view.side.txs.find((row) => row.id === unit.txId);
  if (!tx) return unit;
  const claimId = eventTxId(view.eventId, unit.txId, unit.key, view.side.space.id);
  const mine = view.claims.get(claimId);
  const listed = mine?.deleted === 0 ? cardFileIds(mine.card) : [];
  const built = await buildEventTxCard(store, view.source, { tx, unit, eventId: view.eventId, claimId, files: view.files, named: new Set(view.checkFiles ? [] : listed) });
  // a picture the stored card names and the card no longer has: its row, so the plan can end it
  const wanted = new Set(built.pictures.map((picture) => picture.fileId));
  const gone = listed.filter((fileId) => !wanted.has(fileId) && !view.files.has(fileId));
  for (const row of gone.length > 0 ? await store.getMany('eventFile', gone) : []) view.files.set(row.id, row);
  return { ...unit, card: built.card, pictures: built.pictures, cardStamp: built.stamp };
}

/** the plan of one event; a card is made for the units in it, and for a unit the plan takes from another space */
async function planEvent(store: StorageBackend, view: EventView, input: Omit<FollowInput, 'units' | 'files' | 'checkFiles'>): Promise<FollowWrite[]> {
  const base = followUnits(view.side, view.eventId, new Set([...view.claims.values()].map((claim) => claim.txId)));
  const units: FollowUnit[] = [];
  for (const unit of base) units.push(unit.eventId === view.eventId ? await withCard(store, view, unit) : unit);
  const planned = { ...input, units, files: view.files, checkFiles: view.checkFiles };
  const writes = planFollow(planned);
  const bare = new Set(writes.flatMap((write) => (write.kind === 'publish' && !write.fields.card ? [write.claimId] : [])));
  if (bare.size === 0) return writes;
  const carded: FollowUnit[] = [];
  for (const unit of units) carded.push(bare.has(eventTxId(view.eventId, unit.txId, unit.key, view.side.space.id)) ? await withCard(store, view, unit) : unit);
  return planFollow({ ...planned, units: carded });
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
  const source = { amountCents: tx.amountCents, currency: tx.currency, eventId: live ? stored.eventId : undefined, splits: live ? stored.splits : undefined };
  const fields = withUnitEvents(source, new Map(writes.map((w) => [w.key, w.eventId])));
  if (Object.keys(fields).length === 0) return 0;
  const after = [...writes.flatMap((w) => w.after), ...Object.keys(fields).map((field) => stored?.fieldVersions?.[field]), stored?.fieldVersions?.[DELETED_FIELD]];
  if (!tx.feedSpaceId) return stamped(repo, side.space.id, 'transaction', tx.id, fields, false, after);
  // a first overlay brings the row's id and its review flag, as every overlay write does
  const overlay = live ? fields : { txId: tx.id, needsReview: tx.needsReview, ...fields };
  return stamped(repo, side.space.id, 'txMeta', txMetaId(side.space.id, tx.id), overlay, false, after);
}

const LOST_NS = '5e0f3c7a-91d2-4b86-a4e5-2f7c8b1d9a03';

/** a receipt picture copied into the event: after its claim in every way, so the server, which takes a picture only of a
 *  claim it holds, gets the claim first; a source that is gone or no picture is not copied */
async function copyPicture(store: StorageBackend, repo: Repo, scope: string, eventId: string, write: Extract<FollowWrite, { kind: 'file' }>): Promise<number> {
  const source = await store.get('receiptFile', write.sourceId);
  if (source?.deleted !== 0 || !isPictureData(source.dataUrl)) return 0;
  const claim = await store.get('eventTx', write.claimId);
  const after = [...write.after, ...Object.values(claim?.fieldVersions ?? {})];
  return stamped(repo, scope, 'eventFile', write.fileId, { eventId, claimId: write.claimId, dataUrl: source.dataUrl }, false, after);
}

/** the writes of the scope itself, in the plan's order: a claim before its pictures */
async function applyScopeWrite(store: StorageBackend, repo: Repo, eventId: string, write: FollowWrite): Promise<number> {
  const scope = eventScopeId(eventId);
  switch (write.kind) {
    case 'publish':
      return stamped(repo, scope, 'eventTx', write.claimId, write.fields as unknown as Record<string, unknown>, false, write.after);
    case 'end':
      return endWithFiles(store, repo, scope, write.claimId, write.after);
    case 'name':
      return stamped(repo, scope, 'eventSpace', write.linkId, { spaceName: write.name }, false, write.after);
    case 'card':
      return stamped(repo, scope, 'eventTx', write.claimId, { card: write.card }, false, write.after);
    case 'file':
      return copyPicture(store, repo, scope, eventId, write);
    case 'fileEnd': {
      const changed = await stamped(repo, scope, 'eventFile', write.fileId, {}, true, write.after);
      await stripRow(store, 'eventFile', write.fileId);
      return changed;
    }
    default:
      return 0;
  }
}

async function applyWrites(store: StorageBackend, repo: Repo, side: SpaceSide, eventId: string, writes: readonly FollowWrite[]): Promise<number> {
  let changed = 0;
  const units = new Map<string, Extract<FollowWrite, { kind: 'unit' }>[]>();
  for (const write of writes) if (write.kind === 'unit') units.set(write.txId, [...(units.get(write.txId) ?? []), write]);
  // #883: the space's word before the claim made from it, here as on the way to the server: a claim is never the
  // only one of the two that is queued
  const txById = new Map(side.txs.map((tx) => [tx.id, tx]));
  for (const [txId, unitWrites] of units) {
    const tx = txById.get(txId);
    if (tx) changed += await writeUnits(repo, side, tx, unitWrites);
  }
  for (const write of writes) if (write.kind !== 'unit') changed += await applyScopeWrite(store, repo, eventId, write);
  const eventName = (await store.get('eventInfo', eventId))?.name;
  for (const write of writes) {
    if (write.kind !== 'lost') continue;
    // one line per space and unit, whichever of the space's devices saw it lose
    const id = uuidv5(`eventTxLost:${side.space.id}:${eventId}:${write.txId}:${write.key}`, LOST_NS);
    await logActivityAs(store, repo, side.space.id, id, 'eventTxLost', write.title, eventName ? { detail2: eventName } : undefined);
  }
  return changed;
}

/** a claim ends with its pictures; what they held leaves this device at once */
async function endWithFiles(store: StorageBackend, repo: Repo, scope: string, claimId: string, after: readonly string[]): Promise<number> {
  let changed = 0;
  for (const file of await claimFiles(store, scope, [claimId])) {
    changed += await stamped(repo, scope, 'eventFile', file.id, {}, true, [...after, ...Object.values(file.fieldVersions ?? {})]);
    await stripRow(store, 'eventFile', file.id);
  }
  changed += await stamped(repo, scope, 'eventTx', claimId, {}, true, after);
  await stripRow(store, 'eventTx', claimId);
  return changed;
}

/** back in one space, an event's claims keep no card and no pictures: the other spaces that read them are gone */
async function dropCards(store: StorageBackend, repo: Repo, single: ReadonlyMap<string, EventSpaceRow>, held: ReadonlySet<string>, seen: Seen): Promise<number> {
  // the index alone says which events hold claims at all: an event that never had one is not read
  const holding = new Set(await store.spaceIdsOf('eventTx'));
  let changed = 0;
  for (const [eventId, link] of single) {
    const scope = eventScopeId(eventId);
    if (!holding.has(scope) || !held.has(link.linkedSpaceId) || !repo.canWrite(link.linkedSpaceId)) continue;
    const claims = await store.bySpace('eventTx', scope);
    if (!(await wholeFor(store, seen, eventId))) continue;
    for (const claim of claims) {
      if (claim.deleted === 0 && claim.eventId === eventId && claim.claimSpaceId === link.linkedSpaceId && claim.card) changed += await dropCard(store, repo, scope, claim);
    }
  }
  return changed;
}

async function dropCard(store: StorageBackend, repo: Repo, scope: string, claim: EventTxRow): Promise<number> {
  const stamps = Object.values(claim.fieldVersions ?? {});
  let changed = 0;
  for (const file of await store.getMany('eventFile', cardFileIds(claim.card))) {
    if (file.deleted !== 0) continue;
    changed += await stamped(repo, scope, 'eventFile', file.id, {}, true, [...Object.values(file.fieldVersions ?? {}), ...stamps]);
    await stripRow(store, 'eventFile', file.id);
  }
  return changed + (await stamped(repo, scope, 'eventTx', claim.id, { card: null }, false, stamps));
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

export interface FollowOptions {
  /** read every picture a stored card names, not only those it does not name yet: once a start, so a picture a pass cut
   *  short never wrote is copied after all */
  checkFiles?: boolean;
}

/** every space this identity may write keeps its stored attachments and its claims in each of its shared events in step
 *  with every space's word; `eventIds` narrows it to those events. Returns the rows it changed */
export async function followEvents(store: StorageBackend, repo: Repo, eventIds?: readonly string[], options: FollowOptions = {}): Promise<number> {
  const { changed, deferred } = await followAll(store, repo, eventIds, options);
  // an event left for later is taken up by the pass after the next round, whatever that round pulls
  if (deferred) await store.metaDelete(PULLED_KEY);
  return changed;
}

async function followAll(store: StorageBackend, repo: Repo, eventIds?: readonly string[], options: FollowOptions = {}): Promise<{ changed: number; deferred: boolean }> {
  const seen: Seen = { listed: new Set(Object.keys(await readSpaceRoles(store))), deferred: false };
  let changed = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const now = await followOnce(store, repo, eventIds ? new Set(eventIds) : undefined, round === 0 && options.checkFiles === true, seen);
    changed += now;
    if (now === 0) break;
  }
  return { changed, deferred: seen.deferred };
}

async function followOnce(store: StorageBackend, repo: Repo, only: ReadonlySet<string> | undefined, checkFiles: boolean, seen: Seen): Promise<number> {
  const { shared, single } = await eventsByLinks(store, only);
  if (shared.size === 0 && single.size === 0) return 0;
  const spaces = (await store.allRows('space')).filter((space) => space.deleted === 0 && !!space.kind).sort((a, b) => a.id.localeCompare(b.id));
  const held = new Set(spaces.map((space) => space.id));
  let changed = single.size > 0 ? await dropCards(store, repo, single, held, seen) : 0;
  for (const space of shared.size > 0 ? spaces : []) {
    // a reader writes nothing: the space's writers do this work
    if (!repo.canWrite(space.id)) continue;
    const events = [...shared].filter(([, links]) => links.some((link) => link.linkedSpaceId === space.id));
    if (events.length > 0) changed += await followSpace(store, repo, space, events, held, checkFiles, seen);
  }
  return changed;
}

/** every claim row of each of the events, ended ones too */
async function claimsOf(store: StorageBackend, events: readonly [string, EventSpaceRow[]][]): Promise<Map<string, EventTxRow[]>> {
  const out = new Map<string, EventTxRow[]>();
  for (const [eventId] of events) out.set(eventId, (await store.bySpace('eventTx', eventScopeId(eventId))).filter((claim) => claim.eventId === eventId));
  return out;
}

async function followSpace(store: StorageBackend, repo: Repo, space: SpaceRow, events: readonly [string, EventSpaceRow[]][], held: ReadonlySet<string>, checkFiles: boolean, seen: Seen): Promise<number> {
  // the claims are read before the payments they are held against: a claim written meanwhile, by a screen's own pass or
  // another tab, from a payment read too early here, would look like one nothing backs and be ended
  let claimsBy = await claimsOf(store, events);
  let side = await sideOf(store, space);
  let source = await cardSource(store, space.id, side.txs);
  let changed = 0;
  for (const [eventId, links] of events) {
    if (!(await wholeFor(store, seen, eventId, space.id))) continue;
    const claims = claimsBy.get(eventId) ?? [];
    const endable = await enders(claims, space.id, claimEnder(store, repo, held, links));
    const view: EventView = { side, source, eventId, claims: new Map(claims.map((claim) => [claim.id, claim])), files: new Map(), checkFiles };
    const writes = await planEvent(store, view, { spaceId: space.id, spaceName: space.name, eventId, claims, links, mayEnd: (claim) => endable.has(claim.id) });
    if (writes.length === 0) continue;
    changed += await applyWrites(store, repo, side, eventId, writes);
    // the next event of the space reads the claims and its payments as this one left them, in that order again
    claimsBy = await claimsOf(store, events);
    side = await sideOf(store, space);
    source = { ...source, txs: side.txs };
  }
  return changed;
}

let running = false;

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

/** what a sync round can have changed for the pass: the cursors of the spaces in shared events (and in events that were
 *  shared), their bank and receipt feeds and the events' scopes */
async function pulledState(store: StorageBackend): Promise<string> {
  const { shared, single } = await eventsByLinks(store);
  const ids = new Set<string>();
  for (const [eventId, links] of [...shared, ...[...single].map(([id, link]): [string, EventSpaceRow[]] => [id, [link]])]) {
    ids.add(eventScopeId(eventId));
    for (const link of links) ids.add(link.linkedSpaceId);
  }
  // a copy: the walk adds the feeds to the set it reads from
  const found = Array.from(ids);
  for (const spaceId of found) {
    for (const link of await store.bySpace('accountLink', spaceId)) ids.add(link.feedSpaceId);
    for (const link of await store.bySpace('storeConnLink', spaceId)) if (link.feedSpaceId) ids.add(link.feedSpaceId);
  }
  const parts: string[] = [];
  for (const id of [...ids].sort((a, b) => a.localeCompare(b))) parts.push(`${id}:${Number((await store.metaGet(cursorKey(id)))?.value ?? 0)}`);
  return parts.join('|');
}

/** after a sync round that ended idle: what another space or device did reaches this one's spaces */
export function followEventsAfterSync(store: StorageBackend, repo: Repo): Promise<number> {
  return alone(0, async () => {
    const pulled = await pulledState(store);
    if (pulled === '' || (await store.metaGet(PULLED_KEY))?.value === pulled) return 0;
    const { changed, deferred } = await followAll(store, repo);
    // with an event left for later the next round's pass runs whatever that round pulls
    if (deferred) await store.metaDelete(PULLED_KEY);
    else await store.metaPut(PULLED_KEY, pulled);
    return changed;
  });
}
