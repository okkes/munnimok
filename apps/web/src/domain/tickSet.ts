import { FLOOR_STAMP, STAMP_ROOM, behindStamp } from '@/sync/hlc';

// A set a person ticks, kept on a synced row member by member: every member is a field of its own (`<set>/<member>`) with
// a stamp of its own, so what two devices ticked apart from each other both stands and the later word on ONE member wins.
// A cleared member is stored as 0, never left out: an absent field could not outrank another device's tick.
// A set that can stand for everything, what comes later included, says so in the field `<set>` itself

/** 1 = ticked, 0 = cleared by somebody, null = nobody's word (any more) */
export type Tick = 0 | 1 | null;
export type TickScope = 'all' | 'some';

type Fields = Record<string, unknown>;
type Stamped = Readonly<{ fieldVersions?: Readonly<Record<string, string>> }>;

/** ends the stamp of a tick nobody set by hand: it was held by "everything", or by its main category, until that let go */
const HELD_MARK = 'w';

export const tickField = (set: string, member: string): string => `${set}/${member}`;

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

function membersAt(row: object, set: string, value: Tick): string[] {
  const prefix = tickField(set, '');
  const members = Object.entries(row)
    .filter(([field, at]) => field.startsWith(prefix) && at === value)
    .map(([field]) => field.slice(prefix.length));
  members.sort(byCodeUnit);
  return members;
}

/** the members ticked one by one */
export const tickedIn = (row: object, set: string): string[] => membersAt(row, set, 1);

/** the ticked members, or null for everything. Everything with a member somebody cleared meanwhile is a list again */
export function pickIn(row: object, set: string): string[] | null {
  const some = (row as Fields)[set] === 'some' || membersAt(row, set, 0).length > 0;
  return some ? tickedIn(row, set) : null;
}

/** a new row's set: null = everything */
export function newTicks(set: string, picked: readonly string[] | null): Fields {
  if (picked === null) return { [set]: 'all' };
  return { [set]: 'some', ...Object.fromEntries(picked.map((member) => [tickField(set, member), 1])) };
}

/** what a person made of a set; null = everything */
export interface PickChange {
  /** the set as it stood under their changes */
  base: readonly string[] | null;
  draft: readonly string[] | null;
  /** every member they could tick */
  offered: readonly string[];
  /** the members a member stands for while it is ticked itself (a main category's subs) */
  partsOf?: (member: string) => readonly string[];
}

export interface TickWrites {
  /** the person's own changes, for a write of this moment */
  now: Fields;
  /** by stamp: the ticks that only became visible, each right behind the field that held it */
  held: Map<string, Fields>;
}

function writer(row: Stamped, set: string) {
  const writes: TickWrites = { now: {}, held: new Map() };
  return {
    writes,
    put: (member: string, tick: Tick) => {
      writes.now[tickField(set, member)] = tick;
    },
    /** stamped behind its holder, two devices that each take another member out of one holder leave both out */
    keep: (member: string, holder: string) => {
      const field = tickField(set, member);
      const stamp = `${behindStamp(row.fieldVersions?.[holder] ?? FLOOR_STAMP)}${HELD_MARK}`;
      if (stamp.length > STAMP_ROOM) writes.now[field] = 1;
      else writes.held.set(stamp, { ...writes.held.get(stamp), [field]: 1 });
    },
  };
}

function toEverything(row: Stamped, set: string, change: PickChange): TickWrites {
  const { writes, put } = writer(row, set);
  const base = new Set(change.base);
  const offered = new Set(change.offered);
  writes.now[set] = 'all';
  for (const member of offered) if (!base.has(member)) put(member, 1);
  // one that is no longer offered cannot be ticked again, and cleared it would keep the set from being everything
  for (const member of membersAt(row, set, 0)) if (!offered.has(member)) put(member, null);
  return writes;
}

function fromEverything(row: Stamped, set: string, draft: ReadonlySet<string>, offered: readonly string[]): TickWrites {
  const { writes, put, keep } = writer(row, set);
  // a list whose members are all gone also reads as everything: nothing in the row holds the others then
  const holds = pickIn(row, set) === null;
  writes.now[set] = 'some';
  for (const member of offered) if (!draft.has(member)) put(member, 0);
  for (const member of draft) {
    if (holds) keep(member, set);
    else put(member, 1);
  }
  return writes;
}

function betweenLists(row: Stamped, set: string, base: ReadonlySet<string>, draft: ReadonlySet<string>, partsOf: PickChange['partsOf']): TickWrites {
  const { writes, put, keep } = writer(row, set);
  if ((row as Fields)[set] === 'all') writes.now[set] = 'some';
  const cleared = [...base].filter((member) => !draft.has(member));
  for (const member of cleared) put(member, 0);
  // a part goes with the member that stood for it, unless it is ticked by itself from here on
  const parts = cleared.flatMap((member) => (partsOf?.(member) ?? []).map((part) => ({ part, holder: tickField(set, member) })));
  for (const { part } of parts) if (!draft.has(part)) put(part, 0);
  const holderOf = new Map(parts.map(({ part, holder }) => [part, holder]));
  for (const member of [...draft].filter((id) => !base.has(id))) {
    const holder = holderOf.get(member);
    if (holder) keep(member, holder);
    else put(member, 1);
  }
  return writes;
}

/** the writes that turn `base` into `draft`: the members that changed, and nothing about the others */
export function tickWrites(row: Stamped, set: string, change: PickChange): TickWrites {
  const { base, draft } = change;
  if (draft === null) return base === null ? { now: {}, held: new Map() } : toEverything(row, set, change);
  if (base === null) return fromEverything(row, set, new Set(draft), change.offered);
  return betweenLists(row, set, new Set(base), new Set(draft), change.partsOf);
}

/** ids that became other ids: a tick goes along, and the old id is left without a word */
export function movedTicks(row: object, set: string, moves: ReadonlyMap<string, string>): Record<string, Tick> {
  const moved = tickedIn(row, set).filter((member) => moves.has(member));
  return {
    ...Object.fromEntries(moved.map((member) => [tickField(set, member), null] as const)),
    ...Object.fromEntries(moved.map((member) => [tickField(set, moves.get(member) as string), 1] as const)),
  };
}
