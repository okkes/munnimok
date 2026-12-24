import type { EventFileRow, EventSpaceRow, EventTxRow, TransactionRow, TxSplit } from '@/db/types';
import { decodeHlc } from '@/sync/hlc';
import { DELETED_FIELD } from '@/sync/merge';
import type { SyncEnvelope } from '@/sync/merge';
import { REIMBURSED_ID } from './categories';
import { cardFileIds, maskAccountNumbers, sameCard } from './eventCard';
import type { EventTxCard } from './eventCard';
import { eventTxId, unitKey, unitKeyCents } from './eventIds';
import type { EventTotals } from './events';
import { convert } from './fx';
import type { SpaceLens } from './spaceLens';

export { maskAccountNumbers } from './eventCard';

// while an event is in two or more spaces, each space's claims say which of its payments it holds there; a payment both
// spaces show is one transaction id, so its claims are counted once, and two different splits of it are settled by who
// attached first

/** what can be attached to an event: an unsplit payment, or one part of a split payment */
export interface Unit {
  /** see `unitKey`: the amount in hundredths of the major unit "#" index among the payment's units of that key amount */
  key: string;
  /** minor units of the payment's currency */
  absCents: number;
  /** the event the space stored on the unit */
  eventId?: string;
  /** a part's index in the payment's `splits`; absent for an unsplit payment */
  partIndex?: number;
}

// the currency decides the keys of a currency without two decimals, so a source always says it: left out, a yen or
// dinar payment's units get keys no claim of theirs has
type UnitSource = Pick<TransactionRow, 'amountCents' | 'eventId' | 'splits'> & { currency: string | undefined };

// the parts a person picks: a settled slice is never attached on its own
const pickableParts = (tx: Pick<TransactionRow, 'splits'>): { part: TxSplit; index: number }[] =>
  (tx.splits ?? []).map((part, index) => ({ part, index })).filter((entry) => entry.part.catId !== REIMBURSED_ID);

/** a split payment's units are its parts (the container never is one); a part's event is its own, else the payment's */
export function unitsOf(tx: UnitSource): Unit[] {
  const parts = pickableParts(tx);
  if (parts.length <= 1) {
    const absCents = Math.abs(tx.amountCents);
    const eventId = parts.length === 1 ? (parts[0].part.eventId ?? tx.eventId) : tx.eventId;
    return [{ key: unitKey(unitKeyCents(absCents, tx.currency), 0), absCents, ...(eventId ? { eventId } : {}) }];
  }
  // counted by the key's own amount: two parts a third decimal apart would otherwise share a key
  const seen = new Map<number, number>();
  return parts.map(({ part, index }) => {
    const absCents = Math.abs(part.amountCents);
    const keyCents = unitKeyCents(absCents, tx.currency);
    const n = seen.get(keyCents) ?? 0;
    seen.set(keyCents, n + 1);
    const eventId = part.eventId ?? tx.eventId;
    return { key: unitKey(keyCents, n), absCents, partIndex: index, ...(eventId ? { eventId } : {}) };
  });
}

/** the unit a part of the payment is, by the part's index in `splits` */
export const unitOfPart = (tx: UnitSource, partIndex: number): Unit | undefined => unitsOf(tx).find((unit) => unit.partIndex === partIndex);

/** the one unit of an unsplit payment; undefined for a split one */
export const wholeUnit = (tx: UnitSource): Unit | undefined => {
  const units = unitsOf(tx);
  return units.length === 1 && units[0].partIndex === undefined ? units[0] : undefined;
};

type UnitFields = Partial<Pick<TransactionRow, 'eventId' | 'splits'>>;

function partWith(part: TxSplit, eventId: string | null, containerEvent: string | undefined): TxSplit {
  if (eventId) return { ...part, eventId };
  const { eventId: _gone, ...rest } = part;
  // a part without an event of its own takes the payment's: where the payment has one, the part says none instead
  return containerEvent ? { ...rest, eventId: '' } : rest;
}

/** the stored fields that put units of a payment into an event (null: out of any): a part writes the parts, an unsplit
 *  payment its own event ('' for none, as the payment's own picker writes it) */
export function withUnitEvents(tx: UnitSource, changes: ReadonlyMap<string, string | null>): UnitFields {
  const units = unitsOf(tx).filter((unit) => changes.has(unit.key));
  if (units.length === 0) return {};
  const parts = new Map(units.filter((unit) => unit.partIndex !== undefined).map((unit) => [unit.partIndex!, changes.get(unit.key) ?? null]));
  const whole = units.find((unit) => unit.partIndex === undefined);
  const fields: UnitFields = {};
  if (whole) {
    const eventId = changes.get(whole.key) ?? null;
    fields.eventId = eventId ?? '';
    // a lone part that carries an event of its own follows the payment
    const lone = pickableParts(tx);
    if (lone.length === 1 && lone[0].part.eventId !== undefined) parts.set(lone[0].index, eventId);
  }
  if (parts.size > 0) {
    const containerEvent = whole ? undefined : tx.eventId || undefined;
    fields.splits = (tx.splits ?? []).map((part, index) => (parts.has(index) ? partWith(part, parts.get(index) ?? null, containerEvent) : part));
  }
  return fields;
}

export const withUnitEvent = (tx: UnitSource, key: string, eventId: string | null): UnitFields => withUnitEvents(tx, new Map([[key, eventId]]));

/** the stored fields that take every unit of a payment out of one event; null when none is in it */
export function withoutEvent(row: Pick<TransactionRow, 'eventId' | 'splits'>, eventId: string): UnitFields | null {
  // the units are picked by their event, not their key: an overlay that knows no amount names them alike
  const source = { amountCents: 0, currency: undefined, ...row };
  const changes = new Map(unitsOf(source).filter((unit) => unit.eventId === eventId).map((unit) => [unit.key, null]));
  return changes.size === 0 ? null : withUnitEvents(source, changes);
}

/** what acceptance reads of a claim */
export type ClaimLike = Pick<EventTxRow, 'id' | 'txId' | 'key' | 'claimSpaceId' | 'absCents' | 'txAbsCents' | 'at'>;

export interface Accepted<C extends ClaimLike = EventTxRow> {
  key: string;
  absCents: number;
  /** every live claim of the unit, the earliest first */
  claims: C[];
}

const byAttach = (a: ClaimLike, b: ClaimLike): number => a.at.localeCompare(b.at) || a.id.localeCompare(b.id);

/** the units of one payment that count in one event: the same unit claimed by two spaces is one unit; the earliest
 *  attach goes first, and a unit that no longer fits in what the payment is worth has lost */
export function acceptClaims<C extends ClaimLike>(claims: readonly C[], txAbsCents: number): Accepted<C>[] {
  const groups = new Map<string, C[]>();
  for (const claim of [...claims].sort(byAttach)) groups.set(claim.key, [...(groups.get(claim.key) ?? []), claim]);
  const accepted: Accepted<C>[] = [];
  let used = 0;
  for (const [key, group] of [...groups.entries()].sort(([, a], [, b]) => byAttach(a[0], b[0]))) {
    const absCents = group[0].absCents;
    if (used + absCents > txAbsCents) continue;
    used += absCents;
    accepted.push({ key, absCents, claims: group });
  }
  return accepted;
}

/** the payment's worth as its claims state it */
const txAbsOf = (claims: readonly ClaimLike[]): number => claims.reduce((max, claim) => Math.max(max, claim.txAbsCents), 0);

/** the accepted units of every payment in a set of live claims */
export function acceptedByTx<C extends ClaimLike>(claims: readonly C[]): Map<string, Accepted<C>[]> {
  const byTx = new Map<string, C[]>();
  for (const claim of claims) byTx.set(claim.txId, [...(byTx.get(claim.txId) ?? []), claim]);
  return new Map([...byTx.entries()].map(([txId, group]) => [txId, acceptClaims(group, txAbsOf(group))]));
}

/** the facts a space publishes of one unit of its payment */
export interface ClaimFacts {
  txId: string;
  /** the feed of a bank payment, else the space of the row */
  home: string;
  txAbsCents: number;
  absCents: number;
  title: string;
  date: string;
  amountCents: number;
  /** the payment's own: every amount of the claim is in its minor units, while the key keeps hundredths */
  currency: string;
  txType: string;
  spentCents: number;
  receivedCents: number;
}

/** a whole claim: a re-attach writes every field again, since an ended claim keeps only its ids and attach time */
export type ClaimFields = ClaimFacts & { eventId: string; key: string; claimSpaceId: string; at: string; card?: EventTxCard };

export const claimFields = (eventId: string, spaceId: string, key: string, facts: ClaimFacts, at: string): ClaimFields => ({
  ...facts,
  eventId,
  key,
  claimSpaceId: spaceId,
  at,
  title: maskAccountNumbers(facts.title),
});

/** when a stamp was written; a missing stamp reads as the start of time */
export function stampTime(stamp: string | undefined): string {
  const wallMs = stamp ? decodeHlc(stamp).wallMs : 0;
  return new Date(Number.isFinite(wallMs) ? wallMs : 0).toISOString();
}

type Stamps = readonly (string | undefined)[];

const stampsOf = (row: SyncEnvelope): string[] => Object.values(row.fieldVersions ?? {});
const defined = (stamps: Stamps): string[] => stamps.filter((stamp): stamp is string => !!stamp);
const newest = (stamps: Stamps): string | undefined => defined(stamps).reduce<string | undefined>((max, stamp) => (!max || stamp > max ? stamp : max), undefined);
const later = (a: string | undefined, b: string | undefined): boolean => !!a && (!b || a > b);

/** a unit of a payment a space shows, with what its claim would say */
export interface FollowUnit extends Unit {
  txId: string;
  /** the stamp of the stored value that carries the unit's event: `eventId`, or `splits` for a part */
  stamp?: string;
  facts: ClaimFacts;
  /** what the other spaces read of the payment, as it is now */
  card?: EventTxCard;
  /** the receipt pictures the card names: each one's row in the event, and the picture it is copied from */
  pictures?: readonly CardPicture[];
  /** the newest stamp of what the card was made of: a rewrite lands behind it */
  cardStamp?: string;
}

export interface CardPicture {
  fileId: string;
  sourceId: string;
}

export interface FollowInput {
  spaceId: string;
  /** the space's own name, for its link row */
  spaceName?: string;
  eventId: string;
  /** every unit of every payment the space shows */
  units: readonly FollowUnit[];
  /** every claim row of the event, ended ones too */
  claims: readonly EventTxRow[];
  /** the event's live links */
  links: readonly EventSpaceRow[];
  /** whether this space's writer may end a claim of another space (the server's rule, checked on the device) */
  mayEnd: (claim: EventTxRow) => boolean;
  /** the picture rows of the event that were read: those a card may need and does not name yet, or no longer needs */
  files?: ReadonlyMap<string, EventFileRow>;
  /** a picture a stored card names is taken to be there; checking reads each of them */
  checkFiles?: boolean;
}

/** a write of the pass; `after` = the stamps it must land behind */
export type FollowWrite =
  | { kind: 'publish'; claimId: string; fields: ClaimFields; after: string[] }
  | { kind: 'end'; claimId: string; after: string[] }
  | { kind: 'unit'; txId: string; key: string; eventId: string | null; after: string[] }
  | { kind: 'lost'; txId: string; key: string; title: string }
  | { kind: 'name'; linkId: string; name: string; after: string[] }
  | { kind: 'card'; claimId: string; card: EventTxCard; after: string[] }
  | { kind: 'file'; fileId: string; claimId: string; sourceId: string; after: string[] }
  | { kind: 'fileEnd'; fileId: string; after: string[] };

/** a claim this space would publish: judged with every other claim of the payment before it is written */
interface Candidate extends ClaimLike {
  unit: FollowUnit;
  stamps: string[];
}

interface Plan {
  input: FollowInput;
  /** when this space's link was made: a claim it ended before that was ended by its leaving, not by a detach */
  linkedAt: string | undefined;
  mine: (unit: FollowUnit) => EventTxRow | undefined;
  claimIdOf: (unit: FollowUnit) => string;
  accepted: ReadonlyMap<string, Accepted<ClaimLike>[]>;
  writes: FollowWrite[];
  /** this space's claims a unit stored in the event backs */
  held: Set<string>;
  ended: Set<string>;
}

/** what one space writes so its stored attachments and its claims in one shared event agree with every space's word */
export function planFollow(input: FollowInput): FollowWrite[] {
  const { spaceId, eventId, links } = input;
  const own = links.find((link) => link.linkedSpaceId === spaceId);
  // an event in one space has no claims: nothing is read and nothing is written
  if (!own || links.length < 2) return [];
  const linked = new Set(links.map((link) => link.linkedSpaceId));
  const claims = input.claims.filter((claim) => claim.eventId === eventId && linked.has(claim.claimSpaceId));
  const byId = new Map(claims.map((claim) => [claim.id, claim]));
  const claimIdOf = (unit: FollowUnit) => eventTxId(eventId, unit.txId, unit.key, spaceId);
  const mine = (unit: FollowUnit) => byId.get(claimIdOf(unit));
  const linkedAt = own.fieldVersions?.linkedSpaceId;

  const inEvent = input.units.filter((unit) => unit.eventId === eventId);
  const candidates = inEvent.flatMap((unit) => candidateOf(unit, mine(unit), linkedAt, claimIdOf(unit), spaceId));
  // this space's word is its units in the event: a claim of its own that none of them backs any more is about to end
  const backed = new Set(inEvent.map(claimIdOf));
  const live = claims.filter((claim) => claim.deleted === 0 && (claim.claimSpaceId !== spaceId || backed.has(claim.id)));
  const plan: Plan = { input, linkedAt, mine, claimIdOf, accepted: acceptedByTx<ClaimLike>([...live, ...candidates]), writes: [], held: new Set(), ended: new Set() };

  const candidateIds = new Set(candidates.map((candidate) => candidate.id));
  for (const unit of input.units) {
    if (unit.eventId === eventId) followAttached(plan, unit, candidateIds.has(claimIdOf(unit)));
    else if (!unit.eventId) followDetached(plan, unit);
  }
  // a claim no unit of the space backs any more: detached by another path, split anew, replaced or out of view
  const stampOf = new Map(input.units.map((unit) => [claimIdOf(unit), unit.stamp]));
  for (const claim of claims) {
    if (claim.claimSpaceId === spaceId && claim.deleted === 0 && !plan.held.has(claim.id)) endClaim(plan, claim, [stampOf.get(claim.id)]);
  }
  followCards(plan);
  if (input.spaceName && own.spaceName !== input.spaceName) {
    plan.writes.push({ kind: 'name', linkId: own.id, name: input.spaceName, after: defined([own.fieldVersions?.spaceName]) });
  }
  return plan.writes;
}

/** P1 and P2's re-attach: the unit is in the event and its claim is missing, or ended before the space attached it again
 *  (or before the space was linked anew, when the end was its leaving) */
function candidateOf(unit: FollowUnit, mine: EventTxRow | undefined, linkedAt: string | undefined, id: string, spaceId: string): Candidate[] {
  if (mine?.deleted === 0) return [];
  const ended = mine?.fieldVersions?.[DELETED_FIELD];
  if (mine && later(ended, unit.stamp) && later(ended, linkedAt)) return [];
  const { absCents, txAbsCents } = unit.facts;
  return [{ id, txId: unit.txId, key: unit.key, claimSpaceId: spaceId, absCents, txAbsCents, at: stampTime(unit.stamp), unit, stamps: defined([unit.stamp, ...(mine ? stampsOf(mine) : [])]) }];
}

const groupOf = (plan: Plan, unit: FollowUnit): Accepted<ClaimLike> | undefined => (plan.accepted.get(unit.txId) ?? []).find((group) => group.key === unit.key);

function endClaim(plan: Plan, claim: EventTxRow, also: Stamps = []): void {
  if (plan.ended.has(claim.id)) return;
  plan.ended.add(claim.id);
  plan.writes.push({ kind: 'end', claimId: claim.id, after: defined([...stampsOf(claim), ...also]) });
}

/** the other spaces' live claims of the same unit, when that unit counts */
function othersOf(plan: Plan, unit: FollowUnit): EventTxRow[] {
  const ids = new Set((groupOf(plan, unit)?.claims ?? []).filter((claim) => claim.claimSpaceId !== plan.input.spaceId).map((claim) => claim.id));
  return plan.input.claims.filter((claim) => ids.has(claim.id));
}

const unitWrite = (unit: FollowUnit, eventId: string | null, stamps: Stamps): FollowWrite => ({ kind: 'unit', txId: unit.txId, key: unit.key, eventId, after: defined(stamps) });

function publishClaim(plan: Plan, unit: FollowUnit, at: string, stamps: Stamps): void {
  const { eventId, spaceId } = plan.input;
  const claimId = plan.claimIdOf(unit);
  plan.held.add(claimId);
  const fields = claimFields(eventId, spaceId, unit.key, unit.facts, at);
  plan.writes.push({ kind: 'publish', claimId, fields: unit.card ? { ...fields, card: unit.card } : fields, after: defined(stamps) });
}

/** the pictures a stored card names: taken to be there, unless the pass checks each one */
function namedFiles(plan: Plan, mine: EventTxRow | undefined): ReadonlySet<string> {
  return new Set(mine?.deleted === 0 && !plan.input.checkFiles ? cardFileIds(mine.card) : []);
}

/** P6, the pictures: a missing one is copied, one the card no longer names ends; one that is there is never copied again */
function followFiles(plan: Plan, unit: FollowUnit, claimId: string, named: ReadonlySet<string>): void {
  const files = plan.input.files ?? new Map<string, EventFileRow>();
  const wanted = new Set((unit.pictures ?? []).map((picture) => picture.fileId));
  for (const picture of unit.pictures ?? []) {
    const row = files.get(picture.fileId);
    if (named.has(picture.fileId) || row?.deleted === 0) continue;
    plan.writes.push({ kind: 'file', fileId: picture.fileId, claimId, sourceId: picture.sourceId, after: defined([...(row ? stampsOf(row) : []), unit.cardStamp]) });
  }
  for (const row of files.values()) {
    if (row.claimId === claimId && row.deleted === 0 && !wanted.has(row.id)) plan.writes.push({ kind: 'fileEnd', fileId: row.id, after: defined([...stampsOf(row), unit.cardStamp]) });
  }
}

/** P6: a claim this space keeps says what the payment's own page says now; a card that holds the same is not written */
function followCards(plan: Plan): void {
  const published = new Set(plan.writes.flatMap((write) => (write.kind === 'publish' ? [write.claimId] : [])));
  for (const unit of plan.input.units) {
    const claimId = plan.claimIdOf(unit);
    if (!unit.card || !plan.held.has(claimId) || plan.ended.has(claimId)) continue;
    const mine = plan.mine(unit);
    // behind what the card was made of as well: a copy that saw a later edit writes the card that wins
    if (mine && !published.has(claimId) && !sameCard(mine.card, unit.card)) {
      plan.writes.push({ kind: 'card', claimId, card: unit.card, after: defined([...stampsOf(mine), unit.cardStamp]) });
    }
    followFiles(plan, unit, claimId, published.has(claimId) ? new Set() : namedFiles(plan, mine));
  }
}

/** P1, P2, P5: the space has the unit in the event */
function followAttached(plan: Plan, unit: FollowUnit, candidate: boolean): void {
  const mine = plan.mine(unit);
  const counts = !!groupOf(plan, unit)?.claims.some((claim) => claim.id === plan.claimIdOf(unit));
  if (candidate) {
    if (counts) publishClaim(plan, unit, stampTime(unit.stamp), [unit.stamp, ...(mine ? stampsOf(mine) : [])]);
    else loseUnit(plan, unit, mine);
    return;
  }
  // a missing claim is always a candidate
  if (!mine) return;
  if (mine.deleted === 0) {
    if (counts) plan.held.add(mine.id);
    else loseUnit(plan, unit, mine);
    return;
  }
  settleEnded(plan, unit, mine);
}

/** P2: the claim ended after the space attached, while it was linked: another space let go of the payment */
function settleEnded(plan: Plan, unit: FollowUnit, mine: EventTxRow): void {
  const ended = mine.fieldVersions?.[DELETED_FIELD];
  const others = othersOf(plan, unit);
  const attachedLast = newest(others.map((claim) => claim.fieldVersions?.at));
  if (later(attachedLast, ended)) {
    // and a space attached it again since: this space keeps it, with its claim back
    const stamps = [unit.stamp, attachedLast, ...stampsOf(mine)];
    publishClaim(plan, unit, stampTime(newest(stamps)), stamps);
    return;
  }
  plan.writes.push(unitWrite(unit, null, [unit.stamp, ended]));
  for (const claim of others) if (plan.input.mayEnd(claim)) endClaim(plan, claim, [ended]);
}

/** P5: another space attached the payment first, split differently: this space's attachment goes, with a line saying why */
function loseUnit(plan: Plan, unit: FollowUnit, mine: EventTxRow | undefined): void {
  plan.writes.push(unitWrite(unit, null, [unit.stamp, ...(mine ? stampsOf(mine) : [])]));
  if (mine?.deleted === 0) endClaim(plan, mine);
  plan.writes.push({ kind: 'lost', txId: unit.txId, key: unit.key, title: unit.facts.title });
}

/** P3: the space has the unit in no event, while another space has the same unit in this one */
function followDetached(plan: Plan, unit: FollowUnit): void {
  const others = othersOf(plan, unit);
  if (others.length === 0) return;
  const mine = plan.mine(unit);
  const attachedLast = newest(others.map((claim) => claim.fieldVersions?.at));
  // when this space let go: its claim's end, or (still live, let go by another path) the stored value's change
  const letGo = mine?.deleted === 1 ? mine.fieldVersions?.[DELETED_FIELD] : mine && unit.stamp;
  if (later(letGo, plan.linkedAt) && later(letGo, attachedLast)) {
    // the latest word is this space's detach: the other spaces' claims end too, where the server lets this writer
    for (const claim of others) if (plan.input.mayEnd(claim)) endClaim(plan, claim, [letGo]);
    return;
  }
  const stamps = [unit.stamp, attachedLast, ...(mine ? stampsOf(mine) : [])];
  plan.writes.push(unitWrite(unit, plan.input.eventId, stamps));
  if (mine?.deleted === 0) plan.held.add(mine.id);
  else publishClaim(plan, unit, stampTime(newest(stamps)), stamps);
}

/** `txId|key`: one unit of one payment */
export const unitRef = (txId: string, key: string): string => `${txId}|${key}`;

/** the units a space's payments have in an event */
export function unitRefsIn(txs: readonly (UnitSource & { id: string; deleted: 0 | 1 })[], eventId: string): Set<string> {
  const refs = new Set<string>();
  for (const tx of txs) {
    if (tx.deleted !== 0) continue;
    for (const unit of unitsOf(tx)) if (unit.eventId === eventId) refs.add(unitRef(tx.id, unit.key));
  }
  return refs;
}

/** a payment another space holds in the event and this one does not */
export interface OtherPayment {
  claim: EventTxRow;
  /** in the viewing space's currency, or converted at its own day's rate, so in the totals */
  counted: boolean;
}

/** a claim's spending and money in, in the viewer's currency at the claim's own day; null where no rate is known */
function claimIn(claim: EventTxRow, lens: SpaceLens): { spent: number; received: number; estimated: boolean } | null {
  const spent = convert({ cents: claim.spentCents, currency: claim.currency }, lens.currency, claim.date, lens.book);
  const received = convert({ cents: claim.receivedCents, currency: claim.currency }, lens.currency, claim.date, lens.book);
  if (spent.kind === 'noRate' || received.kind === 'noRate') return null;
  return { spent: spent.cents, received: received.cents, estimated: spent.kind === 'estimated' || received.kind === 'estimated' };
}

export interface EventWhole {
  /** this space's payments and the other spaces', a payment both hold once */
  totals: EventTotals;
  /** newest first */
  others: OtherPayment[];
  /** other spaces' payments in another currency with no rate known: listed, not counted */
  uncounted: number;
  /** some other space's payment counts through a rate */
  estimated: boolean;
  /** what each other space adds to the spending, for the breakdown */
  fromSpaces: { spaceId: string; spentCents: number }[];
}

/** what a shared event comes to from one space: its own totals plus every other space's payments this space does not
 *  hold itself (this space's row is the one shown); an unshared event is its own totals */
export function wholeEvent(own: EventTotals, ownUnits: ReadonlySet<string>, claims: readonly EventTxRow[] | undefined, viewSpaceId: string, lens: SpaceLens): EventWhole {
  const others: OtherPayment[] = [];
  const worth = new Map<string, NonNullable<ReturnType<typeof claimIn>>>();
  for (const groups of acceptedByTx((claims ?? []).filter((claim) => claim.deleted === 0)).values()) {
    for (const group of groups) {
      const shown = group.claims.find((claim) => claim.claimSpaceId !== viewSpaceId);
      if (!shown || ownUnits.has(unitRef(shown.txId, group.key))) continue;
      const seen = claimIn(shown, lens);
      if (seen) worth.set(shown.id, seen);
      others.push({ claim: shown, counted: !!seen });
    }
  }
  others.sort((a, b) => b.claim.date.localeCompare(a.claim.date) || a.claim.id.localeCompare(b.claim.id));
  let spentCents = own.spentCents;
  let receivedCents = own.receivedCents;
  let estimated = false;
  const fromSpaces = new Map<string, number>();
  for (const { claim } of others) {
    const seen = worth.get(claim.id);
    if (!seen) continue;
    spentCents += seen.spent;
    receivedCents += seen.received;
    estimated ||= seen.estimated;
    if (claim.txType === 'expense') fromSpaces.set(claim.claimSpaceId, (fromSpaces.get(claim.claimSpaceId) ?? 0) + seen.spent);
  }
  return {
    totals: { spentCents, receivedCents, netCents: spentCents - receivedCents },
    others,
    uncounted: others.filter((other) => !other.counted).length,
    estimated,
    fromSpaces: [...fromSpaces.entries()].map(([spaceId, spent]) => ({ spaceId, spentCents: spent })).sort((a, b) => b.spentCents - a.spentCents),
  };
}

/** a space's unit that another space's different split leaves no room for in the event: that space's claim, for its
 *  name; undefined where the unit may be attached */
export function heldElsewhere(claims: readonly EventTxRow[], viewSpaceId: string, txId: string, unit: Pick<Unit, 'key' | 'absCents'>, txAbsCents: number): EventTxRow | undefined {
  const live = claims.filter((claim) => claim.deleted === 0 && claim.txId === txId);
  if (!live.some((claim) => claim.claimSpaceId !== viewSpaceId)) return undefined;
  const worth = Math.max(txAbsCents, txAbsOf(live));
  const accepted = acceptClaims(live, worth);
  if (accepted.some((group) => group.key === unit.key)) return undefined;
  const used = accepted.reduce((sum, group) => sum + group.absCents, 0);
  if (used + unit.absCents <= worth) return undefined;
  return accepted.flatMap((group) => group.claims).find((claim) => claim.claimSpaceId !== viewSpaceId);
}
