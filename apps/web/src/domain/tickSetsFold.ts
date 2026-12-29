import type { SpaceRow } from '@/db/types';
import { BAND_ACCOUNTS_SET } from './balanceBand';
import { MAINS_OFF_SET } from './catalog';
import { importOpId } from './feedIds';
import { GOAL_POOL_SET } from './goals';
import { PLAN_POOL_SET } from './planning';
import { behind, hasMoved, isFolded, leftTicks, listStamp, texts } from './rowFold';
import type { FoldWrite } from './rowFold';
import { SET_ASIDES_SET, SPEND_ACCOUNTS_SET } from './safeToSpend';
import { newTicks, tickField } from './tickSet';

// Builds before kept what a person picks for a space (the accounts of a pool, the main categories switched off) as one
// list in one field. Each becomes a set of ticks on the same row. The server's TickSetsFold writes the very same
// changes, with the same ids and stamps (right behind the list they replace), so whichever comes second changes nothing

interface OldList {
  /** the list as it was kept */
  field: string;
  set: string;
  /** no list meant a rule there (every savings account), not that nothing is picked */
  ruled: boolean;
}

export const OLD_LISTS: readonly OldList[] = [
  { field: 'spendSetAsides', set: SET_ASIDES_SET, ruled: false },
  { field: 'balanceBandAccounts', set: BAND_ACCOUNTS_SET, ruled: false },
  { field: 'goalPoolAccountIds', set: GOAL_POOL_SET, ruled: true },
  { field: 'planPoolAccountIds', set: PLAN_POOL_SET, ruled: true },
  { field: 'spendAccountIds', set: SPEND_ACCOUNTS_SET, ruled: true },
  { field: 'hiddenMains', set: MAINS_OFF_SET, ruled: false },
];

const ticked = (set: string, picked: readonly string[]): Record<string, unknown> => Object.fromEntries(picked.map((member) => [tickField(set, member), 1]));

function listWrites(space: SpaceRow, { field, set, ruled }: OldList): FoldWrite[] {
  const stamp = space.fieldVersions[field];
  const picked = texts((space as unknown as Record<string, unknown>)[field]);
  if (!stamp || (picked === null && (!ruled || hasMoved(space, field, set)))) return [];
  const hlc = behind(stamp);
  return [
    {
      entity: 'space',
      entityId: space.id,
      fields: { [field]: null, ...(ruled ? newTicks(set, picked) : ticked(set, picked ?? [])) },
      hlc,
      opId: importOpId(`fold:tick-sets:${space.id}:${field}:${hlc}`),
    },
  ];
}

/** what a space row in the old shape writes; nothing for one in the new shape */
export const tickSetWrites = (space: SpaceRow): FoldWrite[] => OLD_LISTS.flatMap((list) => listWrites(space, list));

/** a device that was behind moved an older list: what that one alone ticked goes again, what a person ticked stands.
 *  Only for a copy that holds everything the server does */
export function settleTickSets(space: SpaceRow): FoldWrite[] {
  return OLD_LISTS.flatMap(({ field, set }) => {
    const newest = space.fieldVersions[field];
    if (!isFolded(newest)) return [];
    // in a set that follows a rule null would leave the member to that rule
    const listed = (space as unknown as Record<string, unknown>)[set] === 'some';
    const fields = leftTicks(space, [set], newest, listed ? 0 : null);
    return Object.keys(fields).length > 0 ? [{ entity: 'space' as const, entityId: space.id, fields, hlc: listStamp(newest) }] : [];
  });
}
