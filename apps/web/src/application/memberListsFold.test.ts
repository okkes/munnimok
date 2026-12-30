// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DexieBackend, StorageBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { SqlStorageBackend } from '@/db/sqlBackend';
import { initSqlSchema } from '@/db/sqlSchema';
import type { EntityName, PlanRow } from '@/db/types';
import { IGNORED_SET } from '@/domain/events';
import { MEMBER_LISTS, memberListWrites } from '@/domain/memberListsFold';
import { oneOffsOf } from '@/domain/planning';
import type { FoldWrite, FoldedRow } from '@/domain/rowFold';
import { tickedIn } from '@/domain/tickSet';
import { HlcClock } from '@/sync/hlc';
import type { Op } from '@/sync/merge';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import { skipSuggestion } from '@/features/splits/splitEvents';
import { foldMemberLists } from './memberListsFold';
import { buildOps } from './planning';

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
      expect(await foldMemberLists(store, repo, { confirmed: true })).toBe(0);
      expect(await stored(store, vector.entity, vector.entityId)).toEqual(once);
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

  if (['transaction', 'receiptLink'].includes(entity)) return;
  it('a change an older build queued after the move leaves what was changed later as it is', async () => {
    const { a } = await inStep(sample.on);
    await drop(a, first);
    await a.repo.applyRemoteOps([{ opId: 'late', spaceId, entity, entityId: id, fields: { [field]: old([first, second, sample.off]) }, hlc: '0mj4k2c00-0000-devC' }]);

    await foldMemberLists(a.store, a.repo, { confirmed: false });

    expect(await reads(a)).toEqual(holding([second, sample.off]));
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
