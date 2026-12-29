// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DexieBackend, StorageBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { SqlStorageBackend } from '@/db/sqlBackend';
import { initSqlSchema } from '@/db/sqlSchema';
import type { AccountRow, SpaceRow, SpendSetAside } from '@/db/types';
import { BAND_ACCOUNTS_SET, bandIncludes } from '@/domain/balanceBand';
import { MAINS_OFF_SET, visibleCategoryRows } from '@/domain/catalog';
import { poolAccounts } from '@/domain/goals';
import { planPoolAccounts } from '@/domain/planning';
import type { FoldWrite } from '@/domain/rowFold';
import { SET_ASIDES_SET, SET_ASIDE_KINDS, isSpendAccount } from '@/domain/safeToSpend';
import { tickedIn } from '@/domain/tickSet';
import type { RuledChange } from '@/domain/tickSet';
import { OLD_LISTS, tickSetWrites } from '@/domain/tickSetsFold';
import { HlcClock } from '@/sync/hlc';
import type { Op } from '@/sync/merge';
import { sqlJs, sqlJsExecutor } from '@/test/sqlJsExecutor';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import { toggleGoalPoolAccount } from './goals';
import { buildOps } from './planning';
import { buildSafeToSpendOps } from './safeToSpend';
import { flipSpaceTick } from './ticks';
import { foldTickSets } from './tickSetsFold';

// the vectors the server's TickSetsFoldTests read too: the server and every device must write the identical changes
interface Vector {
  name: string;
  field: string;
  row: Record<string, unknown>;
  fieldVersions: Record<string, string>;
  ops: FoldWrite[];
  /** what counts as picked once it moved */
  counts: string[];
}
const VECTORS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../server/tests/fixtures/tick-sets-vectors.json'), 'utf8')) as { spaceId: string; cases: Vector[] };
const SPACE = VECTORS.spaceId;
const CASES = VECTORS.cases.map((vector) => [vector.name, vector] as const);

const sorted = (ids: Iterable<string>): string[] => [...ids].sort((a, b) => (a < b ? -1 : Number(a > b)));
/** one account of each kind a picker offers; what the vectors call acc-gone is none of them */
const ACCOUNTS = ([['acc-main', 'checking'], ['acc-cash', 'cash'], ['acc-save', 'savings'], ['acc-nest', 'savings'], ['acc-pot', 'savings'], ['acc-card', 'credit']] as const).map(
  ([id, type]) => ({ id, type, name: id, spaceId: SPACE, source: 'manual', currency: 'EUR', balanceCents: 0, deleted: 0, fieldVersions: {} }) as AccountRow,
);
const idsWhere = (counts: (account: AccountRow) => boolean): string[] => ACCOUNTS.filter(counts).map((account) => account.id);

type OldRow = Record<string, unknown>;
const listOf = (row: OldRow, field: string) => row[field] as string[] | null | undefined;

/** what a sheet saves after one tap: the members on show, and whether they are what the rule takes */
function flipped(base: readonly string[], member: string, rule: readonly string[]): RuledChange {
  const draft = base.includes(member) ? base.filter((id) => id !== member) : [...base, member];
  return { base, draft, ruled: draft.length === rule.length && rule.every((id) => draft.includes(id)) };
}

interface Setting {
  field: string;
  /** what the app before read of the row in the old shape */
  before: (row: OldRow) => string[];
  /** what the app reads now, through the setting's own reader */
  now: (space: SpaceRow) => string[];
  /** the person ticks or clears one member, through the setting's own writer */
  flip: (device: Device, member: string) => Promise<void>;
  /** two members ticked in the list both devices start from, one that is not, and the picks nobody made */
  sample: { on: readonly [string, string]; off: string; untouched: readonly string[] };
}

const SETTINGS: readonly Setting[] = [
  {
    field: 'spendSetAsides',
    before: (row) => SET_ASIDE_KINDS.filter((kind) => (listOf(row, 'spendSetAsides') ?? []).includes(kind)),
    now: (space) => SET_ASIDE_KINDS.filter((kind) => tickedIn(space, SET_ASIDES_SET).includes(kind)),
    flip: ({ store, repo }, member) => buildSafeToSpendOps(store, repo, SPACE).toggleSetAside(member as SpendSetAside),
    sample: { on: ['goals', 'events'], off: 'budgets', untouched: [] },
  },
  {
    field: 'balanceBandAccounts',
    before: (row) => idsWhere((a) => (listOf(row, 'balanceBandAccounts') ?? []).includes(a.id)),
    now: (space) => idsWhere((a) => bandIncludes('custom', a, space)),
    flip: ({ repo }, member) => flipSpaceTick(repo, SPACE, BAND_ACCOUNTS_SET, member),
    sample: { on: ['acc-main', 'acc-save'], off: 'acc-card', untouched: [] },
  },
  {
    field: 'goalPoolAccountIds',
    before: (row) => idsWhere((a) => a.type === 'savings' && (listOf(row, 'goalPoolAccountIds')?.includes(a.id) ?? true)),
    now: (space) => poolAccounts(ACCOUNTS, space).map((a) => a.id),
    flip: ({ repo }, member) => toggleGoalPoolAccount(repo, SPACE, ACCOUNTS, member),
    sample: { on: ['acc-save', 'acc-nest'], off: 'acc-pot', untouched: ['acc-save', 'acc-nest', 'acc-pot'] },
  },
  {
    field: 'planPoolAccountIds',
    before: (row) => idsWhere((a) => listOf(row, 'planPoolAccountIds')?.includes(a.id) ?? ['checking', 'cash'].includes(a.type)),
    now: (space) => planPoolAccounts(ACCOUNTS, space).map((a) => a.id),
    flip: async (device, member) => {
      const base = planPoolAccounts(ACCOUNTS, await stored(device.store)).map((a) => a.id);
      await buildOps(device.store, device.repo, SPACE).setPoolAccounts(flipped(base, member, ['acc-main', 'acc-cash']));
    },
    sample: { on: ['acc-main', 'acc-cash'], off: 'acc-card', untouched: ['acc-main', 'acc-cash'] },
  },
  {
    field: 'spendAccountIds',
    before: (row) => idsWhere((a) => listOf(row, 'spendAccountIds')?.includes(a.id) ?? ['checking', 'cash'].includes(a.type)),
    now: (space) => idsWhere((a) => isSpendAccount(a, space)),
    flip: async ({ store, repo }, member) => {
      const space = await stored(store);
      const change = flipped(idsWhere((a) => isSpendAccount(a, space)), member, ['acc-main', 'acc-cash']);
      await buildSafeToSpendOps(store, repo, SPACE).setAccounts(change);
    },
    sample: { on: ['acc-main', 'acc-save'], off: 'acc-card', untouched: ['acc-main', 'acc-cash'] },
  },
  {
    field: 'hiddenMains',
    // read as a set of ids: a double or an entry that is no id switched nothing off
    before: (row) => [...new Set(listOf(row, 'hiddenMains') ?? [])].filter((id) => typeof id === 'string'),
    now: (space) => visibleCategoryRows([space], [], SPACE).hiddenMains,
    flip: ({ repo }, member) => flipSpaceTick(repo, SPACE, MAINS_OFF_SET, member),
    sample: { on: ['transport', 'grocery'], off: 'health', untouched: [] },
  },
];
const SETTING_OF = new Map(SETTINGS.map((setting) => [setting.field, setting]));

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

const oldRow = (vector: Pick<Vector, 'row' | 'fieldVersions'>) => ({ id: SPACE, spaceId: SPACE, deleted: 0, name: 'Home', ...structuredClone(vector.row), fieldVersions: { name: '0mj4k2a00-0000-devA', ...vector.fieldVersions } }) as unknown as SpaceRow & OldRow;
const stored = async (store: StorageBackend) => (await store.get('space', SPACE))!;
const serverOps = (writes: readonly FoldWrite[]): Op[] => writes.map((write) => ({ ...write, spaceId: SPACE, opId: write.opId as string }));

it('every list that moves has its setting here, and its vectors', () => {
  const fields = sorted(OLD_LISTS.map((list) => list.field));
  expect(sorted(SETTING_OF.keys())).toEqual(fields);
  expect(sorted(new Set(VECTORS.cases.map((vector) => vector.field)))).toEqual(fields);
});

describe('foldTickSets', () => {
  it.each(CASES)('%s: the pinned changes', (_name, vector) => {
    expect(tickSetWrites(oldRow(vector))).toEqual(vector.ops);
  });

  it.each(CASES)('%s: reads the same before and after', async (_name, vector) => {
    const { before, now } = SETTING_OF.get(vector.field)!;
    const { store, repo } = browser();
    await store.put('space', oldRow(vector));

    await foldTickSets(store, repo, { confirmed: false });

    const counts = sorted(now(await stored(store)));
    expect(counts).toEqual(vector.counts);
    // a row only the old shape was ever written to: what the app before showed
    const { set } = OLD_LISTS.find((list) => list.field === vector.field)!;
    const mixed = Object.keys(vector.row).some((field) => field === set || field.startsWith(`${set}/`));
    if (!mixed) expect(counts).toEqual(sorted(before(vector.row)));
  });

  it.each(CASES.flatMap(([name, vector]) => (['browser', 'phone'] as const).map((on) => [name, on, vector] as const)))(
    '%s, in the %s store: moved once under the pinned ids; a second start changes nothing',
    async (_name, on, vector) => {
      const { store, repo } = on === 'phone' ? await phone() : browser();
      await store.put('space', oldRow(vector));

      expect(await foldTickSets(store, repo, { confirmed: false })).toBe(vector.ops.length);

      const queued = await store.outboxAll();
      expect(queued.map((op) => op.opId)).toEqual(vector.ops.map((op) => op.opId));
      const once = await stored(store);
      expect(await foldTickSets(store, repo, { confirmed: false })).toBe(0);
      expect(await foldTickSets(store, repo, { confirmed: true })).toBe(0);
      expect(await stored(store)).toEqual(once);
      expect(await store.outboxAll()).toHaveLength(queued.length);
    },
  );

  it.each(CASES)('%s: a device that moved itself and one that got the server’s changes hold the same', async (_name, vector) => {
    const own = browser('own');
    const fresh = browser('fresh');
    for (const { store } of [own, fresh]) await store.put('space', oldRow(vector));
    await foldTickSets(own.store, own.repo, { confirmed: false });
    const log = new OpLog();
    log.take(serverOps(vector.ops));

    await log.sync(own, fresh);

    expect(log.ops).toHaveLength(vector.ops.length);
    expect(await stored(own.store)).toEqual(await stored(fresh.store));
  });

  it('a space this person only reads moves on this device alone: nothing is queued', async () => {
    const { store } = browser();
    const reader = new Repo(store, new HlcClock('reader'), { trackOutbox: true, readOnly: () => true });
    const vector = VECTORS.cases.find((one) => one.ops.length > 0 && one.counts.length > 0)!;
    await store.put('space', oldRow(vector));

    await foldTickSets(store, reader.upkeep(), { confirmed: false });

    expect(sorted(SETTING_OF.get(vector.field)!.now(await stored(store)))).toEqual(vector.counts);
    expect(await store.outboxAll()).toEqual([]);
  });
});

describe.each(SETTINGS.map((setting) => [setting.field, setting] as const))('%s on two devices', (field, { now, flip, sample }) => {
  const [first, second] = sample.on;

  /** both devices from one row in the old shape, each moved by itself */
  async function inStep(list?: readonly string[]) {
    const a = browser('devA');
    const b = browser('devB');
    for (const { store, repo } of [a, b]) {
      await store.put('space', oldRow({ row: list ? { [field]: list } : {}, fieldVersions: list ? { [field]: '0mj4k2b00-0000-devB' } : {} }));
      await foldTickSets(store, repo, { confirmed: false });
    }
    a.at(Date.parse('2027-01-01'));
    b.at(Date.parse('2027-01-02'));
    return { a, b, log: new OpLog() };
  }
  const reads = async ({ store }: Device) => sorted(now(await stored(store)));

  it.each(['A', 'B'])('one ticks, the other clears another, and both stand; %s sends first', async (sender) => {
    const { a, b, log } = await inStep(sample.on);
    await flip(a, sample.off);
    await flip(b, first);

    await (sender === 'A' ? log.sync(a, b) : log.sync(b, a));

    expect(await reads(a)).toEqual(sorted([second, sample.off]));
    expect(await stored(a.store)).toEqual(await stored(b.store));
  });

  it.each(['A', 'B'])('from what nobody picked yet, each its own change, and both stand; %s sends first', async (sender) => {
    const { a, b, log } = await inStep();
    expect(await reads(a)).toEqual(sorted(sample.untouched));
    await flip(a, first);
    await flip(b, sample.off);

    await (sender === 'A' ? log.sync(a, b) : log.sync(b, a));

    const changed = [first, sample.off];
    const picked = [...sample.untouched.filter((id) => !changed.includes(id)), ...changed.filter((id) => !sample.untouched.includes(id))];
    expect(await reads(a)).toEqual(sorted(picked));
    expect(await stored(a.store)).toEqual(await stored(b.store));
  });

  it('one member cleared on one device and ticked again on the other: the later word wins for it alone', async () => {
    const { a, b, log } = await inStep(sample.on);
    await flip(b, first);
    await flip(b, first);
    await flip(a, first);
    await flip(a, sample.off);
    expect(await reads(a)).toEqual(sorted([second, sample.off]));

    await log.sync(a, b);

    expect(await reads(a)).toEqual(sorted([first, second, sample.off]));
    expect(await stored(a.store)).toEqual(await stored(b.store));
  });

  it('a device that held an older list brings nothing back for good, and what was ticked there since stays', async () => {
    const behind = browser('devA');
    const other = browser('devB');
    await behind.store.put('space', oldRow({ row: { [field]: [first, second] }, fieldVersions: { [field]: '0mj4k2a00-0000-devB' } }));
    const row = oldRow({ row: { [field]: [second] }, fieldVersions: { [field]: '0mj4k2b00-0000-devB' } });
    await other.store.put('space', row);
    const log = new OpLog();
    log.take(serverOps(tickSetWrites(row)));

    await foldTickSets(behind.store, behind.repo, { confirmed: false });
    behind.at(Date.parse('2027-01-01'));
    await flip(behind, sample.off);
    await log.sync(behind, other);
    await foldTickSets(behind.store, behind.repo, { confirmed: true });
    await log.sync(behind, other);

    expect(await reads(behind)).toEqual(sorted([second, sample.off]));
    expect(await stored(behind.store)).toEqual(await stored(other.store));
    expect(await foldTickSets(other.store, other.repo, { confirmed: true })).toBe(0);
  });
});
