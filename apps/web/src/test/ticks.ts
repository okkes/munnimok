import type { SpaceRow } from '@/db/types';
import { newTicks, tickField } from '@/domain/tickSet';

/** a space row's set with these members ticked, one the rule or nothing holds otherwise */
export const pickedFields = (set: string, members: readonly string[] | null): Partial<SpaceRow> => newTicks(set, members) as Partial<SpaceRow>;

/** a space row's set that is empty until a person ticks: it has no word for "everything" */
export const tickedFields = (set: string, members: readonly string[]): Partial<SpaceRow> =>
  Object.fromEntries(members.map((member) => [tickField(set, member), 1])) as Partial<SpaceRow>;
