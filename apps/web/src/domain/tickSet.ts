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

/** ends the stamp of a tick nobody set by hand: it was held by "everything", by a rule, or by its main category, until
 *  that let go */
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

export const isTicked = (row: object, set: string, member: string): boolean => (row as Fields)[tickField(set, member)] === 1;

/** the ticked members, or null for everything. Everything with a member somebody cleared meanwhile is a list again */
export function pickIn(row: object, set: string): string[] | null {
  const some = (row as Fields)[set] === 'some' || membersAt(row, set, 0).length > 0;
  return some ? tickedIn(row, set) : null;
}

/** a new row's set: null = everything */
export function newTicks(set: string, picked: readonly string[] | null): Fields {
  if (picked === null) return { [set]: 'all' };
  return { [set]: 'some', ...tickFields(set, picked) };
}

/** members ticked, whatever the set holds besides */
export const tickFields = (set: string, members: readonly string[]): Record<string, Tick> =>
  Object.fromEntries(members.map((member) => [tickField(set, member), 1 as const]));

/** the set as exactly these members, on the row as it stands: what another device ticked meanwhile stays */
export const onlyTicks = (row: object | null | undefined, set: string, members: readonly string[]): Record<string, Tick> => ({
  ...Object.fromEntries(tickedIn(row ?? {}, set).map((member) => [tickField(set, member), 0 as const])),
  ...tickFields(set, members),
});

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
    keep: (member: string, holder: string, tick: Tick = 1) => {
      const field = tickField(set, member);
      const [held, own] = [row.fieldVersions?.[holder] ?? FLOOR_STAMP, row.fieldVersions?.[field] ?? ''];
      // a word the member got after its holder's would win over one right behind the holder
      const stamp = `${behindStamp(own > held ? own : held)}${HELD_MARK}`;
      if (stamp.length > STAMP_ROOM) writes.now[field] = tick;
      else writes.held.set(stamp, { ...writes.held.get(stamp), [field]: tick });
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

/** another row's words on a set, as that row has them, on `onto`: what only `onto` said is nobody's word any more */
export function copiedWords(from: object | null | undefined, onto: object | null | undefined, set: string): Record<string, Tick> {
  const words = (row: object | null | undefined): [string, Tick][] => [...valuesIn<Tick>(row, set)].map(([member, word]) => [tickField(set, member), word]);
  return { ...Object.fromEntries(words(onto).map(([field]) => [field, null])), ...Object.fromEntries(words(from)) };
}

/** ids that became other ids: a tick goes along, and the old id is left without a word */
export function movedTicks(row: object, set: string, moves: ReadonlyMap<string, string>): Record<string, Tick> {
  const moved = tickedIn(row, set).filter((member) => moves.has(member));
  return {
    ...Object.fromEntries(moved.map((member) => [tickField(set, member), null] as const)),
    ...Object.fromEntries(moved.map((member) => [tickField(set, moves.get(member) as string), 1] as const)),
  };
}

// ── a set whose members carry a value ──────────────────────────────────────────────────────────────────────────────────
// The member's field holds the value itself (an amount, a list of names); null = the member is not there

/** the members that are there, each with its value */
export function valuesIn<T>(row: object | null | undefined, set: string): Map<string, T> {
  const prefix = tickField(set, '');
  const held = Object.entries(row ?? {}).filter(([field, value]) => field.startsWith(prefix) && value !== null && value !== undefined);
  held.sort(([a], [b]) => byCodeUnit(a, b));
  return new Map(held.map(([field, value]) => [field.slice(prefix.length), value as T]));
}

/** the set as exactly `next`, on the row as it stands: what another device put in meanwhile stays */
export const onlyValues = (row: object | null | undefined, set: string, next: ReadonlyMap<string, unknown>): Fields => ({
  ...Object.fromEntries([...valuesIn(row, set).keys()].map((member) => [tickField(set, member), null])),
  ...Object.fromEntries([...next].map(([member, value]) => [tickField(set, member), value])),
});

// ── a set that follows a rule until a person picks ─────────────────────────────────────────────────────────────────────
// Its 'all' (or no word at all) is not everything on offer but what a rule takes, such as every savings account, later
// ones too. A member's own word counts there as well, so a tick on one device and a return to the rule on another both
// stand. A word taken back is null: the member is as the rule has it, also in a list another device made meanwhile

const wordOn = (row: object | null | undefined, set: string, member: string): Tick | undefined => (row as Fields | null | undefined)?.[tickField(set, member)] as Tick | undefined;

/** `byRule`: whether the rule takes this member */
export function countsIn(row: object | null | undefined, set: string, member: string, byRule: boolean): boolean {
  const word = wordOn(row, set, member);
  if (word === 1 || word === 0) return word === 1;
  return byRule && (word === null || (row as Fields | null | undefined)?.[set] !== 'some');
}

/** what a person made of such a set */
export interface RuledChange {
  /** the members that counted under their changes */
  base: readonly string[];
  draft: readonly string[];
  /** the draft is what the rule takes: the set follows it again */
  ruled: boolean;
}

function toRule(row: Stamped, set: string, changed: ReadonlySet<string>): TickWrites {
  const { writes, put, keep } = writer(row, set);
  const worded = [...membersAt(row, set, 0), ...membersAt(row, set, 1)];
  if ((row as Fields)[set] === 'some' || worded.length > 0) writes.now[set] = 'all';
  for (const member of worded) {
    if (changed.has(member)) put(member, null);
    // not touched by this person: another device's later word on it stands
    else keep(member, tickField(set, member), null);
  }
  return writes;
}

export function ruledWrites(row: Stamped, set: string, { base, draft, ruled }: RuledChange): TickWrites {
  const was = new Set(base);
  const picked = new Set(draft);
  const cleared = base.filter((member) => !picked.has(member));
  const added = draft.filter((member) => !was.has(member));
  if (ruled) return toRule(row, set, new Set([...cleared, ...added]));
  const { writes, put, keep } = writer(row, set);
  for (const member of cleared) put(member, 0);
  for (const member of added) put(member, 1);
  if ((row as Fields)[set] === 'some' || cleared.length + added.length === 0) return writes;
  // from here on each member stands by itself: what the rule took keeps its place
  writes.now[set] = 'some';
  for (const member of draft) if (was.has(member) && wordOn(row, set, member) !== 1) keep(member, set);
  return writes;
}

/** ids that became other ids, in such a set: a member's word goes along, and a cleared one's never over the other's own */
export function movedWords(row: object, set: string, moves: ReadonlyMap<string, string>): Record<string, Tick> {
  const out: Record<string, Tick> = {};
  const words = [...moves].map(([from, to]) => ({ from, to, word: wordOn(row, set, from) ?? null })).filter(({ word }) => word !== null);
  for (const { from } of words) out[tickField(set, from)] = null;
  for (const { to, word } of words) if (word === 1 || (wordOn(row, set, to) ?? null) === null) out[tickField(set, to)] = word;
  return out;
}
