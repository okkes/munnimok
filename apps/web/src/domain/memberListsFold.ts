import type { EntityName } from '@/db/types';
import { DELETED_FIELD } from '@/sync/merge';
import { NOT_BANK_SET } from './entryMatch';
import { IGNORED_SET } from './events';
import { HOME_HIDDEN_SET, SEGMENT_HIDDEN_SET, TX_DETAIL_HIDDEN_SET } from './blockOrder';
import { COPY_DECLINED_SET, declinedField } from './catalog';
import { importOpId } from './feedIds';
import { BOUGHT_SET, PAID_BY_SET, cashOutFields } from './goals';
import { ONE_OFF_SET } from './planning';
import { ATTACHED_SET, REJECTED_SET } from './receiptLink';
import { behind, hasMoved, isFolded, leftTicks, listStamp, texts } from './rowFold';
import type { FoldWrite, FoldedRow } from './rowFold';
import { tickField, tickFields } from './tickSet';

// Builds before kept several lists of independent answers whole in one field. Each becomes a field per member on the
// same row. The server's MemberListsFold writes the very same changes, with the same ids and stamps (right behind the
// list they replace), so whichever comes second changes nothing and a later write wins over both

interface MemberList {
  entity: EntityName;
  /** the list as it was kept */
  field: string;
  /** the sets its members are in now */
  sets: readonly string[];
  /** the new field that keeps the list's null, where null was somebody's word and not just nothing yet */
  word?: string;
  /** the fields a list becomes; null for what is no list */
  fields: (value: unknown) => Record<string, unknown> | null;
}

/** a row's fields in one change; the server cuts them at the same place */
const PIECE = 150;
/** the longest field name the server takes: a member that needs more is none the app ever wrote */
const NAME_ROOM = 128;

const objects = (value: unknown[]): Record<string, unknown>[] => value.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null);

function oneOffFields(value: unknown): Record<string, unknown> | null {
  if (!Array.isArray(value)) return null;
  const given = objects(value).filter(({ key, fundedCents }) => typeof key === 'string' && Number.isSafeInteger(fundedCents) && fundedCents !== 0);
  return Object.fromEntries(given.map(({ key, fundedCents }) => [tickField(ONE_OFF_SET, key as string), fundedCents]));
}

function ticksOf(set: string, value: unknown): Record<string, unknown> | null {
  const members = texts(value);
  return members && tickFields(set, members);
}

/** null was the undo of a cash-out */
function cashOutMembers(value: unknown): Record<string, unknown> {
  const old = (value ?? {}) as Record<string, unknown>;
  if (typeof old.date !== 'string' || old.date === '') return { cashedOut: null };
  return cashOutFields(old.date, texts(old.txIds) ?? [], texts(old.purchaseTxIds) ?? []);
}

function declinedFields(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const answers = Object.entries(value).map(([key, names]) => [declinedField(key), texts(names)] as const);
  return Object.fromEntries(answers.filter(([, names]) => names !== null));
}

/** an order that carried a hide switch per entry: the order stays one list, each switch that was said is a tick */
function arrangement(value: unknown, order: string, hidden: string, id: string): Record<string, unknown> | null {
  if (!Array.isArray(value)) return null;
  const entries = objects(value).filter((entry, at, all) => typeof entry[id] === 'string' && all.findIndex((other) => other[id] === entry[id]) === at);
  const switched = entries.filter((entry) => entry.hidden === 0 || entry.hidden === 1);
  return {
    [order]: entries.map((entry) => entry[id]),
    ...Object.fromEntries(switched.map((entry) => [tickField(hidden, entry[id] as string), entry.hidden])),
  };
}

export const MEMBER_LISTS: readonly MemberList[] = [
  { entity: 'plan', field: 'oneOffs', sets: [ONE_OFF_SET], fields: oneOffFields },
  { entity: 'eventSplit', field: 'skips', sets: [IGNORED_SET], fields: (value) => ticksOf(IGNORED_SET, value) },
  { entity: 'goal', field: 'cashOut', sets: [PAID_BY_SET, BOUGHT_SET], word: 'cashedOut', fields: cashOutMembers },
  { entity: 'space', field: 'copyDeclined', sets: [COPY_DECLINED_SET], fields: declinedFields },
  { entity: 'space', field: 'homeBlocks', sets: [HOME_HIDDEN_SET], fields: (value) => arrangement(value, 'homeOrder', HOME_HIDDEN_SET, 'id') },
  { entity: 'space', field: 'txDetailBlocks', sets: [TX_DETAIL_HIDDEN_SET], fields: (value) => arrangement(value, 'txDetailOrder', TX_DETAIL_HIDDEN_SET, 'id') },
  // null there was the default order, taken over with the rest of a plan
  { entity: 'plan', field: 'segments', sets: [SEGMENT_HIDDEN_SET], word: 'segmentOrder', fields: (value) => arrangement(value, 'segmentOrder', SEGMENT_HIDDEN_SET, 'kind') ?? { segmentOrder: null } },
  { entity: 'transaction', field: 'noBankTxIds', sets: [NOT_BANK_SET], fields: (value) => ticksOf(NOT_BANK_SET, value) },
  { entity: 'receiptLink', field: 'rejectedTxIds', sets: [REJECTED_SET], fields: (value) => ticksOf(REJECTED_SET, value) },
  // the payment `txId` names is on the receipt without a tick, so a link to one payment alone writes nothing
  { entity: 'receiptLink', field: 'alsoTxIds', sets: [ATTACHED_SET], fields: (value) => ticksOf(ATTACHED_SET, value) },
];

const listsOf = (entity: EntityName): MemberList[] => MEMBER_LISTS.filter((list) => list.entity === entity);

function listWrites(row: FoldedRow & { spaceId?: string }, { entity, field, word, fields }: MemberList): FoldWrite[] {
  const stamp = row.fieldVersions[field];
  if (!stamp || (word && hasMoved(row, field, word))) return [];
  const members = fields((row as unknown as Record<string, unknown>)[field]);
  const hlc = behind(stamp);
  const removed = row.fieldVersions[DELETED_FIELD];
  // a removed row may come back with what it held, but never by its move
  if (!members || ((row as { deleted?: 0 | 1 }).deleted === 1 && hlc > removed)) return [];
  const all = Object.entries({ [field]: null, ...members }).filter(([name]) => name.length <= NAME_ROOM);
  const writes: FoldWrite[] = [];
  for (let at = 0; at < all.length; at += PIECE) {
    const opId = importOpId(`fold:member-lists:${row.spaceId ?? row.id}:${entity}:${row.id}:${field}:${writes.length}:${hlc}`);
    writes.push({ entity, entityId: row.id, fields: Object.fromEntries(all.slice(at, at + PIECE)), hlc, opId });
  }
  return writes;
}

/** what a row in the old shape writes; nothing for one in the new shape */
export const memberListWrites = (entity: EntityName, row: FoldedRow): FoldWrite[] => listsOf(entity).flatMap((list) => listWrites(row, list));

/** a device that was behind moved an older list: what that one alone held goes again, what a person did since stands.
 *  Only for a copy that holds everything the server does */
export const settleMemberLists = (entity: EntityName, row: FoldedRow): FoldWrite[] =>
  listsOf(entity).flatMap(({ field, sets }) => {
    const newest = row.fieldVersions[field];
    // a list an older build emptied by null has nothing to move, but it outranks what one before it left
    const emptied = !!newest && !isFolded(newest) && (row as unknown as Record<string, unknown>)[field] === null;
    if (!isFolded(newest) && !emptied) return [];
    const fields = leftTicks(row, sets, newest);
    return Object.keys(fields).length > 0 ? [{ entity, entityId: row.id, fields, hlc: emptied ? newest : listStamp(newest) }] : [];
  });
