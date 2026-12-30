// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DexieBackend, StorageBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { SqlStorageBackend } from '@/db/sqlBackend';
import { initSqlSchema } from '@/db/sqlSchema';
import type { EntityName, GoalRow, PlanRow, PlanSegmentKind, ReceiptLinkRow, SpaceRow, TransactionRow } from '@/db/types';
import { HOME_HIDDEN_SET, TX_DETAIL_HIDDEN_SET } from '@/domain/blockOrder';
import { autoLinks } from '@/domain/entryMatch';
import { IGNORED_SET } from '@/domain/events';
import { cashOutOf } from '@/domain/goals';
import { declinedField } from '@/domain/catalog';
import { MEMBER_LISTS, memberListWrites } from '@/domain/memberListsFold';
import { SEGMENT_ORDER, oneOffsOf } from '@/domain/planning';
import { REJECTED_SET, firstTxId, linkedTxIds } from '@/domain/receiptLink';
import type { FoldWrite, FoldedRow } from '@/domain/rowFold';
import { tickedIn } from '@/domain/tickSet';
import { HlcClock } from '@/sync/hlc';
import type { Op } from '@/sync/merge';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import { copyDeclineKey, declineCopyGroup, restoreCopyOffers, withoutDeclined } from '@/features/categories/categoryOps';
import type { CopyGroup } from '@/features/categories/categoryOps';
import { HOME_BLOCK_IDS, resolveHomeBlocks } from '@/features/home/HomeCustomizeScreen';
import { TX_DETAIL_BLOCK_IDS, resolveTxDetailBlocks } from '@/features/transactions/TxDetailCustomizeScreen';
import { skipSuggestion } from '@/features/splits/splitEvents';
import { cashOutGoal, nameGoalPurchases, undoGoalCashOut } from './goals';
import { openBackup, writeBackup } from './backupFile';
import { unlinkEntry } from './entryLink';
import { acceptProposal, attachReceiptTo, detachReceiptFrom, rejectProposal, writeProposedLink } from './receiptLinks';
import { flipSpaceTick } from './ticks';
import { MOVED_KEY, foldMemberLists } from './memberListsFold';
import { buildOps, segmentsOf } from './planning';

// the vectors the server's MemberListsFoldTests read too: the server and every device must write the identical changes
interface Vector {
  name: string;
  spaceId: string;
  entity: EntityName;
  entityId: string;
  field: string;
  row: Record<string, unknown>;
  fieldVersions: Record<string, string>;
  deleted?: 1;
  ops: FoldWrite[];
  /** what the app reads once it moved */
  reads: string[];
}
const VECTORS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../server/tests/fixtures/member-lists-vectors.json'), 'utf8')) as { cases: Vector[] };
const SPACE = 'space-1';
const CASES = VECTORS.cases.map((vector) => [`${vector.entity}.${vector.field}: ${vector.name}`, vector] as const);

const sorted = (ids: Iterable<string>): string[] => [...ids].sort((a, b) => (a < b ? -1 : Number(a > b)));

type Row = Record<string, unknown>;

interface ListUnderTest {
  entity: EntityName;
  field: string;
  /** what the row must hold besides for the app to use it */
  rest: Row;
  /** the list in the old shape, holding these members */
  old: (members: readonly string[]) => unknown;
  /** what the app reads, through the list's own reader */
  now: (row: Row) => string[];
  /** a person's own acts, through the list's own writers; a list nothing is ever taken off has no \`drop\` */
  add: (device: Device, member: string) => Promise<void>;
  drop?: (device: Device, member: string) => Promise<void>;
  /** two members both devices start from, and one that is new */
  sample: { on: readonly [string, string]; off: string };
}

const oneOffs = (device: Device) => buildOps(device.store, device.repo, SPACE, '2026-03-15');

const goalOf = async (store: StorageBackend) => (await stored(store, 'goal', 'goal-1')) as unknown as GoalRow;
const boughtOf = async (store: StorageBackend) => cashOutOf(await goalOf(store))?.purchaseTxIds ?? [];

/** the mains other spaces have on offer here, each with a sub */
const OFFERS = ['Padel', 'Garden', 'Sailing'].map((name) => ({ main: { name }, subs: [{ name: 'Lessons' }] }) as unknown as CopyGroup);
const offerOf = (key: string) => OFFERS.find((group) => copyDeclineKey(group) === key)!;

const ENTRY = { accountId: 'acc-main', date: '2026-10-12', amountCents: -1_250, currency: 'EUR', merchant: 'Lunch', enteredAt: '2026-10-12T12:00:00.000Z' };
const BANK_ROWS = ['tx-a', 'tx-b', 'tx-c', 'tx-gone'].map((id) => ({ ...ENTRY, id, deleted: 0 }) as unknown as TransactionRow);

const hiddenOf = (blocks: readonly { id: string; hidden: boolean }[]) => blocks.filter((block) => block.hidden).map((block) => block.id);
const planOf = async (store: StorageBackend) => (await stored(store, 'plan', 'plan-1')) as unknown as PlanRow;
const arrangedSegments = (row: Row) => segmentsOf(row as unknown as PlanRow).map(({ kind, hidden }) => ({ id: kind, hidden: hidden === 1 }));
const switchSegment = async (device: Device, kind: string, hidden: boolean) =>
  oneOffs(device).setSegments(await planOf(device.store), { hidden: new Map([[kind as PlanSegmentKind, hidden]]) });
const saidOf = (ids: readonly string[], hidden: readonly string[]) => ids.map((id) => ({ id, hidden: hidden.includes(id) ? 1 : 0 }));

const LINK = VECTORS.cases.find((one) => one.entity === 'receiptLink')!;
const linkOf = async (store: StorageBackend) => (await stored(store, 'receiptLink', LINK.entityId)) as unknown as ReceiptLinkRow;

const RECEIPT = { id: LINK.row.receiptId as string, spaceId: LINK.row.feedSpaceId as string };

const LISTS: readonly ListUnderTest[] = [
  {
    entity: 'plan',
    field: 'oneOffs',
    rest: { kind: 'actual', periodStart: '2026-03-01' },
    old: (members) => members.map((key) => ({ key, fundedCents: 5_000 })),
    now: (row) => [...oneOffsOf(row)].map(([key, cents]) => `${key} ${cents}`),
    add: async (device, key) => oneOffs(device).fundOneOff((await stored(device.store, 'plan', 'plan-1')) as unknown as PlanRow, key, 5_000),
    drop: async (device, key) => oneOffs(device).fundOneOff((await stored(device.store, 'plan', 'plan-1')) as unknown as PlanRow, key, 0),
    sample: { on: ['category:pet', 'recurring:rent'], off: 'goal:bike' },
  },
  {
    entity: 'eventSplit',
    field: 'skips',
    rest: { eventId: 'trip', splitId: 'split-1' },
    old: (members) => [...members],
    now: (row) => tickedIn(row, IGNORED_SET),
    add: ({ store, repo }, txId) => skipSuggestion(store, repo, 'trip', 'split-1', txId),
    sample: { on: ['tx-boat', 'tx-hotel'], off: 'tx-taxi' },
  },
  {
    entity: 'goal',
    field: 'cashOut',
    rest: { name: 'Bike', archived: 1 },
    old: (members) => ({ date: '2026-10-14', txIds: ['tx-out'], purchaseTxIds: [...members] }),
    now: (row) => {
      const cashOut = cashOutOf(row as unknown as GoalRow);
      return cashOut ? [cashOut.date, ...cashOut.txIds.map((id) => `paid by ${id}`), ...cashOut.purchaseTxIds.map((id) => `bought ${id}`)] : [];
    },
    add: async ({ store, repo }, txId) => nameGoalPurchases(repo, SPACE, await goalOf(store), [...(await boughtOf(store)), txId]),
    drop: async ({ store, repo }, txId) => nameGoalPurchases(repo, SPACE, await goalOf(store), (await boughtOf(store)).filter((id) => id !== txId)),
    sample: { on: ['tx-bike', 'tx-helmet'], off: 'tx-lock' },
  },
  {
    entity: 'space',
    field: 'copyDeclined',
    rest: { name: 'Home' },
    old: (members) => Object.fromEntries(members.map((key) => [key, ['lessons']])),
    now: (row) => OFFERS.filter((group) => withoutDeclined([group], row).length === 0).map(copyDeclineKey),
    add: ({ repo }, key) => declineCopyGroup(repo, SPACE, offerOf(key)),
    // the app takes them all back at once; one alone is the mechanism's own word
    drop: ({ repo }, key) => repo.upsert('space', SPACE, SPACE, { [declinedField(key)]: null }),
    sample: { on: ['main:garden', 'main:padel'], off: 'main:sailing' },
  },
  {
    entity: 'plan',
    field: 'segments',
    rest: { kind: 'actual', periodStart: '2026-03-01' },
    old: (members) => SEGMENT_ORDER.map((kind) => ({ kind, hidden: members.includes(kind) ? 1 : 0 })),
    now: (row) => hiddenOf(arrangedSegments(row)),
    add: (device, kind) => switchSegment(device, kind, true),
    drop: (device, kind) => switchSegment(device, kind, false),
    sample: { on: ['budgets', 'goals'], off: 'events' },
  },
  {
    entity: 'space',
    field: 'homeBlocks',
    rest: { name: 'Home' },
    old: (members) => saidOf(HOME_BLOCK_IDS, members),
    now: (row) => hiddenOf(resolveHomeBlocks(row as unknown as SpaceRow)),
    add: ({ repo }, id) => flipSpaceTick(repo, SPACE, HOME_HIDDEN_SET, id),
    drop: ({ repo }, id) => flipSpaceTick(repo, SPACE, HOME_HIDDEN_SET, id),
    sample: { on: ['goals', 'trends'], off: 'splits' },
  },
  {
    entity: 'space',
    field: 'txDetailBlocks',
    rest: { name: 'Home' },
    old: (members) => saidOf(TX_DETAIL_BLOCK_IDS, members),
    now: (row) => hiddenOf(resolveTxDetailBlocks(row as unknown as SpaceRow)),
    add: ({ repo }, id) => flipSpaceTick(repo, SPACE, TX_DETAIL_HIDDEN_SET, id),
    drop: ({ repo }, id) => flipSpaceTick(repo, SPACE, TX_DETAIL_HIDDEN_SET, id),
    sample: { on: ['actions', 'notes'], off: 'receipts' },
  },
  {
    entity: 'transaction',
    field: 'noBankTxIds',
    rest: ENTRY,
    old: (members) => [...members],
    // the bank rows the matcher would not pair with the entry any more
    now: (row) => BANK_ROWS.filter((bank) => autoLinks([{ ...row, deleted: 0 } as unknown as TransactionRow], [bank], new Set()).size === 0).map((bank) => bank.id),
    add: async ({ store, repo }, bankTxId) => {
      await repo.upsert('transaction', SPACE, 'tx-entry', { bankTxId });
      await unlinkEntry(repo, SPACE, (await stored(store, 'transaction', 'tx-entry')) as unknown as TransactionRow, undefined);
    },
    sample: { on: ['tx-a', 'tx-b'], off: 'tx-c' },
  },
  {
    entity: 'receiptLink',
    field: 'alsoTxIds',
    rest: { ...LINK.row, txId: 'tx-first' },
    old: (members) => [...members],
    now: (row) => linkedTxIds(row as unknown as ReceiptLinkRow),
    add: async ({ repo }, txId) => void (await attachReceiptTo(repo, SPACE, RECEIPT, txId)),
    drop: async ({ store, repo }, txId) => detachReceiptFrom(repo, SPACE, await linkOf(store), txId),
    sample: { on: ['tx-a', 'tx-b'], off: 'tx-c' },
  },
  {
    entity: 'receiptLink',
    field: 'rejectedTxIds',
    rest: LINK.row,
    old: (members) => [...members],
    now: (row) => tickedIn(row, REJECTED_SET),
    add: async ({ store, repo }, proposedTxId) => {
      await repo.upsert('receiptLink', SPACE, LINK.entityId, { proposedTxId });
      await rejectProposal(repo, SPACE, await linkOf(store));
    },
    sample: { on: ['tx-a', 'tx-b'], off: 'tx-c' },
  },
];
const LIST_OF = new Map(LISTS.map((list) => [`${list.entity}.${list.field}`, list]));
const listOf = (vector: Vector) => LIST_OF.get(`${vector.entity}.${vector.field}`)!;

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

function browser(name = 'fold'): Device {
  const device = newDevice(name);
  closers.push(() => (device.store as DexieBackend).destroy());
  return device;
}

/** the phone's store, on sql.js in place of SQLCipher */
async function phone(): Promise<Device> {
  const executor = sqlJsExecutor(new (await sqlJs()).Database());
  await initSqlSchema(executor);
  const store = new SqlStorageBackend(executor);
  closers.push(() => store.close());
  return newDevice('fold', store);
}

const oldRow = (vector: Pick<Vector, 'entityId' | 'spaceId' | 'row' | 'fieldVersions' | 'deleted'>): Row & FoldedRow => ({
  id: vector.entityId,
  spaceId: vector.spaceId,
  deleted: vector.deleted ?? 0,
  ...structuredClone(vector.row),
  fieldVersions: { ...vector.fieldVersions },
});
const stored = async (store: StorageBackend, entity: EntityName, id: string) => (await store.get(entity, id)) as unknown as Row;
const put = (store: StorageBackend, vector: Vector) => store.put(vector.entity, oldRow(vector));
const readOf = async (store: StorageBackend, vector: Vector) => sorted(listOf(vector).now(await stored(store, vector.entity, vector.entityId)));
const serverOps = (spaceId: string, writes: readonly FoldWrite[]): Op[] => writes.map((write) => ({ ...write, spaceId, opId: write.opId as string }));

it('every list that moves is under test here, and has its vectors', () => {
  const names = sorted(MEMBER_LISTS.map((list) => `${list.entity}.${list.field}`));
  expect(sorted(LIST_OF.keys())).toEqual(names);
  expect(sorted(new Set(VECTORS.cases.map((vector) => `${vector.entity}.${vector.field}`)))).toEqual(names);
});

describe('foldMemberLists', () => {
  it.each(CASES)('%s: the pinned changes', (_name, vector) => {
    expect(memberListWrites(vector.entity, oldRow(vector))).toEqual(vector.ops);
  });

  it.each(CASES.flatMap(([name, vector]) => (['browser', 'phone'] as const).map((on) => [name, on, vector] as const)))(
    '%s, in the %s store: moved once under the pinned ids and read as before; a second start changes nothing',
    async (_name, on, vector) => {
      const { store, repo } = on === 'phone' ? await phone() : browser();
      await put(store, vector);

      expect(await foldMemberLists(store, repo, { confirmed: false })).toBe(vector.ops.length);

      const queued = await store.outboxAll();
      expect(sorted(queued.map((op) => op.opId))).toEqual(sorted(vector.ops.map((op) => op.opId as string)));
      expect(await readOf(store, vector)).toEqual(vector.reads);
      const once = await stored(store, vector.entity, vector.entityId);
      expect(once.deleted).toBe(vector.deleted ?? 0);
      expect(await foldMemberLists(store, repo, { confirmed: false })).toBe(0);
      expect(await stored(store, vector.entity, vector.entityId)).toEqual(once);
      // confirmed, what only an older list left goes: nothing the app reads
      await foldMemberLists(store, repo, { confirmed: true });
      expect(await readOf(store, vector)).toEqual(vector.reads);
      expect(await foldMemberLists(store, repo, { confirmed: true })).toBe(0);
    },
  );

  it.each(CASES)('%s: a device that moved itself and one that got the server’s changes hold the same', async (_name, vector) => {
    const own = browser('own');
    const fresh = browser('fresh');
    for (const { store } of [own, fresh]) await put(store, vector);
    await foldMemberLists(own.store, own.repo, { confirmed: false });
    const log = new OpLog();
    log.take(serverOps(vector.spaceId, vector.ops));

    await log.sync(own, fresh);

    expect(log.ops).toHaveLength(vector.ops.length);
    expect(await stored(own.store, vector.entity, vector.entityId)).toEqual(await stored(fresh.store, vector.entity, vector.entityId));
  });

  it('a space this person only reads moves on this device alone: nothing is queued', async () => {
    const { store } = browser();
    const reader = new Repo(store, new HlcClock('reader'), { trackOutbox: true, readOnly: () => true });
    const vector = VECTORS.cases.find((one) => one.ops.length > 0 && one.reads.length > 0)!;
    await put(store, vector);

    await foldMemberLists(store, reader.upkeep(), { confirmed: false });

    expect(await readOf(store, vector)).toEqual(vector.reads);
    expect(await store.outboxAll()).toEqual([]);
  });
});

describe('the kinds of row a store holds many of', () => {
  const vector = VECTORS.cases.find((one) => one.entity === 'transaction' && one.reads.length > 1)!;

  it('are read at the first start, once more on the first copy the server confirmed, and never again', async () => {
    const { store, repo } = browser();
    await put(store, vector);
    const read = vi.spyOn(store, 'allRows');
    const readMany = () => read.mock.calls.filter(([entity]) => entity === 'transaction').length;

    expect(await foldMemberLists(store, repo, { confirmed: false })).toBe(1);
    await foldMemberLists(store, repo, { confirmed: false });
    expect(readMany()).toBe(1);
    await foldMemberLists(store, repo, { confirmed: true });
    expect(readMany()).toBe(2);
    await foldMemberLists(store, repo, { confirmed: false });
    await foldMemberLists(store, repo, { confirmed: true });
    expect(readMany()).toBe(2);
  });

  it('move in a backup file an older build wrote, at the first start it is opened on', async () => {
    const old = browser('old');
    await put(old.store, vector);
    const pieces: Uint8Array[] = [];
    await writeBackup(old.store, { name: 'Sam' }, 'a long password', 1, async (bytes) => void pieces.push(bytes));

    const { store, repo } = browser('new');
    await (await openBackup(new Blob(pieces as BlobPart[]), 'a long password')).fill(store);
    expect(await store.metaGet(MOVED_KEY)).toBeUndefined();
    await foldMemberLists(store, repo, { confirmed: false });

    expect(await readOf(store, vector)).toEqual(vector.reads);
  });
});

describe.each(LISTS.map((list) => [`${list.entity}.${list.field}`, list] as const))('%s on two devices', (_name, list) => {
  const { entity, field, rest, old, now, add, sample } = list;
  const [first, second] = sample.on;
  const { entityId: id, spaceId } = VECTORS.cases.find((one) => one.entity === entity)!;
  // where the app never takes a member off, another build still could: the mechanism's own word for it
  const set = MEMBER_LISTS.find((one) => one.entity === entity && one.field === field)!.sets[0];
  const drop = list.drop ?? ((device: Device, member: string) => device.repo.upsert(entity, spaceId, id, { [`${set}/${member}`]: 0 } as never));

  const inOldShape = (members: readonly string[], stamp: string) =>
    oldRow({
      entityId: id,
      spaceId,
      row: { ...rest, [field]: old(members) },
      fieldVersions: { ...Object.fromEntries(Object.keys(rest).map((name) => [name, '0mj4k2a00-0000-devA'])), [field]: stamp },
    });
  /** both devices from one row in the old shape, each moved by itself */
  async function inStep(members: readonly string[]) {
    const a = browser('devA');
    const b = browser('devB');
    for (const { store, repo } of [a, b]) {
      await store.put(entity, inOldShape(members, '0mj4k2b00-0000-devB'));
      await foldMemberLists(store, repo, { confirmed: false });
    }
    a.at(Date.parse('2027-01-01'));
    b.at(Date.parse('2027-01-02'));
    return { a, b, log: new OpLog() };
  }
  const reads = async ({ store }: Device) => sorted(now(await stored(store, entity, id)));
  /** what the app reads of a list that never moved and holds these */
  const holding = (members: readonly string[]) =>
    sorted(now({ ...rest, ...Object.fromEntries(memberListWrites(entity, inOldShape(members, '0mj4k2b00-0000-devB')).flatMap((write) => Object.entries(write.fields))) }));

  it.each(['A', 'B'])('one adds, the other takes another off, and both stand; %s sends first', async (sender) => {
    const { a, b, log } = await inStep(sample.on);
    await add(a, sample.off);
    await drop(b, first);

    await (sender === 'A' ? log.sync(a, b) : log.sync(b, a));

    expect(await reads(a)).toEqual(holding([second, sample.off]));
    expect(await stored(a.store, entity, id)).toEqual(await stored(b.store, entity, id));
  });

  it('each adds its own: both stand', async () => {
    const { a, b, log } = await inStep([]);
    await add(a, first);
    await add(b, second);

    await log.sync(a, b);

    expect(await reads(a)).toEqual(holding(sample.on));
    expect(await reads(b)).toEqual(holding(sample.on));
  });

  it('one takes a member off while the other adds it again: the later word wins for it alone', async () => {
    const { a, b, log } = await inStep(sample.on);
    await drop(b, first);
    await add(b, first);
    await drop(a, first);
    await add(a, sample.off);
    expect(await reads(a)).toEqual(holding([second, sample.off]));

    await log.sync(a, b);

    expect(await reads(a)).toEqual(holding([first, second, sample.off]));
    expect(await stored(a.store, entity, id)).toEqual(await stored(b.store, entity, id));
  });

  it('a device that held an older list brings nothing back for good, and what was added there since stays', async () => {
    const behind = browser('devA');
    const other = browser('devB');
    await behind.store.put(entity, inOldShape([first, second], '0mj4k2a00-0000-devB'));
    const row = inOldShape([second], '0mj4k2b00-0000-devB');
    await other.store.put(entity, row);
    const log = new OpLog();
    log.take(serverOps(spaceId, memberListWrites(entity, row)));

    await foldMemberLists(behind.store, behind.repo, { confirmed: false });
    behind.at(Date.parse('2027-01-01'));
    await add(behind, sample.off);
    await log.sync(behind, other);
    await foldMemberLists(behind.store, behind.repo, { confirmed: true });
    await log.sync(behind, other);

    expect(await reads(behind)).toEqual(holding([second, sample.off]));
    expect(await stored(behind.store, entity, id)).toEqual(await stored(other.store, entity, id));
    expect(await foldMemberLists(other.store, other.repo, { confirmed: true })).toBe(0);
  });

  // a row of these is read once: such a change comes with the one that moves it, from the device that queued it
  if (['transaction', 'receiptLink'].includes(entity)) return;
  it('a change an older build queued after the move leaves what was changed later as it is', async () => {
    const { a } = await inStep(sample.on);
    await drop(a, first);
    await a.repo.applyRemoteOps([{ opId: 'late', spaceId, entity, entityId: id, fields: { [field]: old([first, second, sample.off]) }, hlc: '0mj4k2c00-0000-devC' }]);

    await foldMemberLists(a.store, a.repo, { confirmed: false });

    expect(await reads(a)).toEqual(holding([second, sample.off]));
  });
});

/** an order with a hide switch per block, as its screen reads it */
const ORDERS = [
  { field: 'homeBlocks', order: 'homeOrder', set: HOME_HIDDEN_SET, ids: HOME_BLOCK_IDS as readonly string[], read: resolveHomeBlocks },
  { field: 'txDetailBlocks', order: 'txDetailOrder', set: TX_DETAIL_HIDDEN_SET, ids: TX_DETAIL_BLOCK_IDS as readonly string[], read: resolveTxDetailBlocks },
] as const;

it.each(ORDERS.flatMap((one) => (['the one that hid', 'the one that reordered'] as const).map((sender) => [one.field, sender, one] as const)))(
  '%s: hidden on one device, reordered on the other: hidden, in the new order; %s sends first',
  async (field, sender, { order, set, ids, read }) => {
    const a = browser('devA');
    const b = browser('devB');
    for (const { store, repo } of [a, b]) {
      await store.put('space', oldRow({ entityId: SPACE, spaceId: SPACE, row: { name: 'Home', [field]: saidOf(ids, [ids[0]]) }, fieldVersions: { name: '0mj4k2a00-0000-devA', [field]: '0mj4k2b00-0000-devB' } }));
      await foldMemberLists(store, repo, { confirmed: false });
    }
    const layout = async ({ store }: Device) => read((await stored(store, 'space', SPACE)) as unknown as SpaceRow);
    expect((await layout(a)).map((block) => block.id)).toEqual(ids);
    a.at(Date.parse('2027-01-02'));
    b.at(Date.parse('2027-01-01'));
    const reversed = [...ids].reverse();
    await flipSpaceTick(a.repo, SPACE, set, ids[2]);
    await b.repo.upsert('space', SPACE, SPACE, { [order]: reversed } as never);

    await (sender === 'the one that hid' ? new OpLog().sync(a, b) : new OpLog().sync(b, a));

    for (const device of [a, b]) expect(await layout(device)).toEqual(reversed.map((id) => ({ id, hidden: id === ids[0] || id === ids[2] })));
  },
);

it('plan.segments: hidden on one device, reordered on the other: hidden, in the new order, and what the plan held under it is let go', async () => {
  const a = browser('devA');
  const b = browser('devB');
  const log = new OpLog();
  await a.repo.upsert('plan', SPACE, 'plan-1', { kind: 'actual', periodStart: '2026-03-01' });
  await a.repo.upsert('planSubject', SPACE, 'sub-goal', { planId: 'plan-1', segment: 'goals', order: 0, name: 'Bike', sourceId: 'bike', fundedCents: 5_000 });
  await log.sync(a, b);
  await switchSegment(a, 'goals', true);
  await oneOffs(b).setSegments(await planOf(b.store), { order: [...SEGMENT_ORDER].reverse(), hidden: new Map() });
  await log.sync(b, a);
  for (const { store } of [a, b]) {
    expect(arrangedSegments(await stored(store, 'plan', 'plan-1'))).toEqual([...SEGMENT_ORDER].reverse().map((id) => ({ id, hidden: id === 'goals' })));
    expect((await store.get('planSubject', 'sub-goal'))?.deleted).toBe(1);
  }
});

it('every suggested copy offered again on one device, another declined on the other meanwhile: that one answer stands', async () => {
  const a = browser('devA');
  const b = browser('devB');
  const log = new OpLog();
  await a.repo.upsert('space', SPACE, SPACE, { name: 'Home' });
  await declineCopyGroup(a.repo, SPACE, offerOf('main:padel'));
  await log.sync(a, b);
  await restoreCopyOffers(a.repo, SPACE);
  await declineCopyGroup(b.repo, SPACE, offerOf('main:garden'));
  await log.sync(b, a);
  for (const { store } of [a, b]) expect(LIST_OF.get('space.copyDeclined')!.now(await stored(store, 'space', SPACE))).toEqual(['main:garden']);
});

describe('a receipt and its payments on two devices', () => {
  async function inStep(txIds: readonly string[], receipt = RECEIPT) {
    const a = browser('devA');
    const b = browser('devB');
    const log = new OpLog();
    for (const txId of txIds) await attachReceiptTo(a.repo, SPACE, receipt, txId);
    await log.sync(a, b);
    a.at(Date.parse('2027-01-01'));
    b.at(Date.parse('2027-01-02'));
    return { a, b, log };
  }
  const linkedOn = async ({ store }: Device) => {
    const link = await linkOf(store);
    return { all: linkedTxIds(link), first: firstTxId(link) };
  };

  it.each(['A', 'B'])('put on a payment here and on another there, as the first of both: it is on both, one of them first everywhere; %s sends first', async (sender) => {
    const { a, b, log } = await inStep([]);
    await attachReceiptTo(a.repo, SPACE, RECEIPT, 'tx-a');
    await attachReceiptTo(b.repo, SPACE, RECEIPT, 'tx-b');
    await (sender === 'A' ? log.sync(a, b) : log.sync(b, a));
    for (const device of [a, b]) expect(await linkedOn(device)).toEqual({ all: ['tx-b', 'tx-a'], first: 'tx-b' });
  });

  it('taken off one here and off the other there: it is on neither, remembers both, and is still there to put on a payment again', async () => {
    const { a, b, log } = await inStep(['tx-a', 'tx-b']);
    await detachReceiptFrom(a.repo, SPACE, await linkOf(a.store), 'tx-a');
    await detachReceiptFrom(b.repo, SPACE, await linkOf(b.store), 'tx-b');
    await log.sync(a, b);
    for (const device of [a, b]) {
      expect(await linkedOn(device)).toEqual({ all: [], first: undefined });
      expect(tickedIn(await linkOf(device.store), REJECTED_SET)).toEqual(['tx-a', 'tx-b']);
      expect((await linkOf(device.store)).deleted).toBe(0);
    }
    await attachReceiptTo(a.repo, SPACE, RECEIPT, 'tx-a');
    expect(await linkedOn(a)).toEqual({ all: ['tx-a'], first: 'tx-a' });
  });

  it('a question the matcher asks on one device takes nothing off a payment another device put it on', async () => {
    const { a, b, log } = await inStep([]);
    await attachReceiptTo(a.repo, SPACE, RECEIPT, 'tx-a');
    await writeProposedLink(b.repo, SPACE, RECEIPT, 'tx-b');
    await log.sync(a, b);
    expect(await linkedOn(b)).toEqual({ all: ['tx-a'], first: 'tx-a' });
    await acceptProposal(b.repo, SPACE, await linkOf(b.store));
    expect((await linkedOn(b)).all).toEqual(['tx-b', 'tx-a']);
  });

  it('a link an older build released after a list had moved is on no payment, once this device’s copy is confirmed', async () => {
    const row = oldRow({ entityId: LINK.entityId, spaceId: SPACE, row: { ...LINK.row, txId: 'tx-a', alsoTxIds: ['tx-b'] }, fieldVersions: { receiptId: '0mj4k2a00-0000-devA', feedSpaceId: '0mj4k2a00-0000-devA', txId: '0mj4k2b00-0000-devB', alsoTxIds: '0mj4k2b00-0000-devB' } });
    const late = browser('late');
    await late.store.put('receiptLink', { ...row, txId: null, alsoTxIds: null, fieldVersions: { ...row.fieldVersions, txId: '0mj4k2c00-0000-devC', alsoTxIds: '0mj4k2c00-0000-devC' } });
    await foldMemberLists(late.store, late.repo, { confirmed: false });
    // what the server wrote for the list it held
    await late.repo.applyRemoteOps(serverOps(SPACE, memberListWrites('receiptLink', row)));
    await foldMemberLists(late.store, late.repo, { confirmed: true });
    expect(await linkedOn(late)).toEqual({ all: [], first: undefined });
    expect(await late.store.outboxAll()).toHaveLength(1);
  });
});

describe('the cash-out of a goal on two devices', () => {
  async function inStep(fields: Partial<GoalRow> = {}) {
    const a = browser('devA');
    const b = browser('devB');
    for (const { repo } of [a, b]) await repo.upsertStamped(SPACE, [{ entity: 'goal', entityId: 'goal-1', fields: { name: 'Bike', targetCents: 90_000, ...fields }, hlc: '0mj4k2a00-0000-devA' }]);
    a.at(Date.parse('2027-01-01'));
    b.at(Date.parse('2027-01-02'));
    return { a, b, log: new OpLog() };
  }
  const read = async (device: Device) => {
    const goal = await goalOf(device.store);
    return { archived: goal.archived, cashOut: cashOutOf(goal) };
  };

  it('undone on one while the other names a purchase: undone as a whole, and cashed out again it holds only the new picks', async () => {
    const { a, b, log } = await inStep();
    await cashOutGoal(a.repo, SPACE, 'goal-1', ['tx-out'], ['tx-bike']);
    await log.sync(a, b);
    await undoGoalCashOut(a.repo, SPACE, 'goal-1');
    await nameGoalPurchases(b.repo, SPACE, await goalOf(b.store), ['tx-bike', 'tx-helmet']);
    await log.sync(b, a);
    for (const device of [a, b]) expect(await read(device)).toEqual({ archived: 0, cashOut: null });

    await cashOutGoal(b.repo, SPACE, 'goal-1', ['tx-other'], []);
    await log.sync(b, a);
    for (const device of [a, b]) expect((await read(device)).cashOut).toMatchObject({ txIds: ['tx-other'], purchaseTxIds: [] });
  });

  it('cashed out on both, each with a payment of its own: both payments count', async () => {
    const { a, b, log } = await inStep();
    await cashOutGoal(a.repo, SPACE, 'goal-1', ['tx-out'], []);
    await cashOutGoal(b.repo, SPACE, 'goal-1', ['tx-more'], ['tx-bike']);
    await log.sync(a, b);
    for (const device of [a, b]) expect(await read(device)).toMatchObject({ archived: 1, cashOut: { txIds: ['tx-more', 'tx-out'], purchaseTxIds: ['tx-bike'] } });
  });
});

describe('the amounts of plan.oneOffs', () => {
  const amounts = async (device: Device) => Object.fromEntries(oneOffsOf(await stored(device.store, 'plan', 'plan-1')));
  const give = async (device: Device, key: string, cents: number) => oneOffs(device).fundOneOff((await stored(device.store, 'plan', 'plan-1')) as unknown as PlanRow, key, cents);

  it('two rows given an amount apart both keep theirs; one row given two amounts keeps the later one', async () => {
    const a = browser('devA');
    const b = browser('devB');
    for (const { repo } of [a, b]) await repo.upsertStamped(SPACE, [{ entity: 'plan', entityId: 'plan-1', fields: { kind: 'actual', periodStart: '2026-03-01' }, hlc: '0mj4k2a00-0000-devA' }]);
    a.at(Date.parse('2027-01-02'));
    b.at(Date.parse('2027-01-01'));
    await give(a, 'recurring:rent', 90_000);
    await give(b, 'category:pet', 4_000);
    await give(b, 'recurring:rent', 70_000);

    await new OpLog().sync(b, a);

    for (const device of [a, b]) expect(await amounts(device)).toEqual({ 'recurring:rent': 90_000, 'category:pet': 4_000 });
  });
});
