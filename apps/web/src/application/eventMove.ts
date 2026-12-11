import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { LegacyEventRow, OutboxRow } from '@/db/types';
import { eventScopeId, eventSpaceId, eventSplitId } from '@/domain/eventIds';
import { importOpId } from '@/domain/feedIds';
import { compareHlc } from '@/sync/hlc';
import type { Op } from '@/sync/merge';
import { parkedKey } from '@/sync/purge';
import { goneWrite, moveWrites } from './receiptFeeds';

// the server moves every old row it holds (EventScopeFold.cs) and a device what it still holds, with the same ids, each value
// stamped right behind the stamp it had: whoever comes second changes nothing, an edit made offline stays its own change

type Stamped = Parameters<Repo['upsertStamped']>[1][number];

const ENVELOPE = new Set(['id', 'spaceId', 'fieldVersions', 'deleted']);
const SPLIT_BOND = new Set(['splitId', 'splitSkips']);
/** below every stamp: what a row without one is moved behind */
const LOWEST_STAMP = '000000000-0000-server';

const behind = (stamp: string): string => `${stamp}~`;

/** the row as the server holds it: a value kept here as `undefined` never left this device (JSON drops it), and a field
 *  whose own write was undone has no stamp */
function asServerHolds(row: LegacyEventRow): { values: Record<string, unknown>; stamps: Record<string, string> } {
  const values = Object.fromEntries(Object.entries(row).filter(([name, value]) => !ENVELOPE.has(name) && value !== undefined));
  const stamps = Object.fromEntries(Object.entries(row.fieldVersions ?? {}).filter(([name, stamp]) => !!stamp && name in values));
  return { values, stamps };
}

const oldestOf = (stamps: Record<string, string>): string =>
  Object.values(stamps).reduce((min, stamp) => (min === '' || compareHlc(stamp, min) < 0 ? stamp : min), '') || LOWEST_STAMP;

export interface EventMove {
  scopeId: string;
  /** the event's row, its link to the space it was in, its Splitser bond — into the scope */
  scopeWrites: Stamped[];
  /** the old row, removed right behind its newest value — in the space it was in */
  gone: Stamped;
}

/** what moving one live old row writes; `spaceName`: the name of the space the row was in, when known */
export function eventMoveWrites(row: LegacyEventRow, spaceName: string | undefined): EventMove {
  const eventId = row.id;
  const spaceId = row.spaceId;
  const scopeId = eventScopeId(eventId);
  const { values, stamps } = asServerHolds(row);
  const info = Object.fromEntries(Object.entries(values).filter(([name]) => !SPLIT_BOND.has(name)));
  const scopeWrites: Stamped[] = [
    ...moveWrites(scopeId, 'eventInfo', eventId, info, stamps),
    // the event was in its space from its first value on
    {
      entity: 'eventSpace',
      entityId: eventSpaceId(eventId, spaceId),
      fields: { eventId, linkedSpaceId: spaceId, ...(spaceName === undefined ? {} : { spaceName }) },
      hlc: behind(oldestOf(stamps)),
      opId: importOpId(`eventlink:${eventId}:${spaceId}`),
    },
  ];
  const splitId = values.splitId;
  if (typeof splitId === 'string' && splitId && stamps.splitId) {
    const fields = { eventId, splitId, ...('splitSkips' in values ? { skips: values.splitSkips } : {}) };
    const bondStamps = { eventId: stamps.splitId, splitId: stamps.splitId, ...(stamps.splitSkips ? { skips: stamps.splitSkips } : {}) };
    scopeWrites.push(...moveWrites(scopeId, 'eventSplit', eventSplitId(eventId, splitId), fields, bondStamps));
  }
  return { scopeId, scopeWrites, gone: goneWrite(spaceId, 'event', eventId, stamps) };
}

const asOp = (spaceId: string, write: Stamped): Op => ({
  opId: write.opId ?? '',
  spaceId,
  entity: write.entity,
  entityId: write.entityId,
  fields: write.fields,
  hlc: write.hlc,
  ...(write.deleted ? { deleted: true } : {}),
});

/** before the first screen, so a start without network shows the events as before. A space this identity only reads
 *  gets the changes laid down here alone: the server's own move brings them, and a reader's push would be refused */
export async function moveEventScopes(store: StorageBackend, repo: Repo): Promise<number> {
  let moved = 0;
  const unsent = new Map<string, Set<string>>();
  for (const row of await store.allRows('event')) {
    if (row.deleted === 0 && (await moveOne(store, repo, row, unsent))) moved += 1;
  }
  return moved;
}

async function moveOne(store: StorageBackend, repo: Repo, row: LegacyEventRow, unsent: Map<string, Set<string>>): Promise<boolean> {
  const name = (await store.get('space', row.spaceId))?.name;
  const { scopeId, scopeWrites, gone } = eventMoveWrites(row, typeof name === 'string' ? name : undefined);
  if (repo.canWrite(row.spaceId) && repo.canWrite(scopeId)) {
    // the new rows before the old one goes: a move cut short leaves the event where it was
    await repo.upsertStamped(scopeId, scopeWrites);
    await repo.upsertStamped(row.spaceId, [gone]);
    return true;
  }
  // a reader's own change that never landed is undone by the next round; moved, it would outlive that undo
  const own = unsent.get(row.spaceId) ?? (await unsentStamps(store, row.spaceId));
  unsent.set(row.spaceId, own);
  if (Object.values(row.fieldVersions ?? {}).some((stamp) => own.has(stamp))) return false;
  await repo.applyRemoteOps([...scopeWrites.map((write) => asOp(scopeId, write)), asOp(row.spaceId, gone)]);
  return true;
}

/** the stamps of this device's changes to a space the server has not taken: waiting, or refused and parked */
async function unsentStamps(store: StorageBackend, spaceId: string): Promise<Set<string>> {
  const parked = ((await store.metaGet(parkedKey(spaceId)))?.value as OutboxRow[] | undefined) ?? [];
  return new Set([...(await store.outboxBySpace(spaceId)), ...parked].map((op) => op.hlc));
}
