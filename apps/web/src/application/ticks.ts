import type { Repo } from '@/db/repo';
import type { EntityName, SpaceRow } from '@/db/types';
import { ruledWrites, tickField } from '@/domain/tickSet';
import type { RuledChange, TickWrites } from '@/domain/tickSet';

// the writes of a set of ticks (domain/tickSet): the members a person changed, never the whole set

/** fields one change carries at most: well under what the server takes */
const FIELDS_PER_WRITE = 150;

function fieldPieces<T>(entries: readonly (readonly [string, T])[]): Record<string, T>[] {
  const out: Record<string, T>[] = [];
  for (let at = 0; at < entries.length; at += FIELDS_PER_WRITE) out.push(Object.fromEntries(entries.slice(at, at + FIELDS_PER_WRITE)));
  return out;
}

export async function writeTicks(repo: Repo, entity: EntityName, spaceId: string, entityId: string, { now, held }: TickWrites): Promise<void> {
  const behind = [...held].flatMap(([hlc, fields]) => fieldPieces(Object.entries(fields)).map((part) => ({ entity, entityId, fields: part, hlc })));
  await repo.upsertStamped(spaceId, behind);
  for (const fields of fieldPieces(Object.entries(now))) await repo.upsert(entity, spaceId, entityId, fields as never);
}

/** ticks or clears one member on the space row: read fresh, so the second of two quick taps sees the first */
export function flipSpaceTick(repo: Repo, spaceId: string, set: string, member: string): Promise<void> {
  return repo.atomic(async (tx) => {
    const space = await tx.store.get('space', spaceId);
    if (!space) return;
    const field = tickField(set, member);
    await tx.upsert('space', spaceId, spaceId, { [field]: space[field as keyof SpaceRow] === 1 ? 0 : 1 } as Partial<SpaceRow>);
  });
}

/** a set on the space row that follows a rule until a person picks; the change is worked out on the row as it stands */
export function pickSpaceMembers(repo: Repo, spaceId: string, set: string, change: (space: SpaceRow) => RuledChange): Promise<void> {
  return repo.atomic(async (tx) => {
    const space = await tx.store.get('space', spaceId);
    if (space) await writeTicks(tx, 'space', spaceId, spaceId, ruledWrites(space, set, change(space)));
  });
}
