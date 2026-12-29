import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import type { SpaceGraphs } from '@/test/graphs';
import { graphsOf, putGraphs } from '@/test/graphs';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import { saveGraph } from './graphs';

const SPACE = 's1';
const ACCOUNTS = ['main', 'save', 'cash', 'card'];
const FOOD = { id: 'g1', name: 'Food', catIds: ['health', 'transport'], accountIds: ['cash', 'main'] };

const devices: Device[] = [];
afterEach(async () => {
  for (const { store } of devices.splice(0)) await (store as DexieBackend).destroy();
});

const put = (device: Device, graphs: Partial<SpaceGraphs>) => putGraphs(device.repo, SPACE, graphs, { accounts: ACCOUNTS, kinds: ['fixed', 'subscription'] });
const read = (device: Device) => graphsOf(device.store, SPACE);
const spending = async (device: Device) => (await read(device)).spending;

/** two devices in step on the same graphs */
async function inStep(graphs: Partial<SpaceGraphs>) {
  const a = newDevice('devA');
  const b = newDevice('devB');
  devices.push(a, b);
  const log = new OpLog();
  await a.repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await put(a, graphs);
  await log.sync(a, b);
  a.at(2_000_000);
  b.at(3_000_000);
  return { a, b, log };
}

/** both change something offline, then come back in either order: what each of them reads afterwards */
async function apart(graphs: Partial<SpaceGraphs>, first: 'a' | 'b', onA: (a: Device) => Promise<unknown>, onB: (b: Device) => Promise<unknown>) {
  const { a, b, log } = await inStep(graphs);
  await onA(a);
  await onB(b);
  await (first === 'a' ? log.sync(a, b) : log.sync(b, a));
  const seen = await read(a);
  expect(await read(b)).toEqual(seen);
  return seen;
}

// b's clock is the later one throughout
describe.each(['a', 'b'] as const)('two devices change one graph offline and %s comes back first', (first) => {
  it('two different ticks both stand', async () => {
    const seen = await apart(
      { spending: [FOOD] },
      first,
      (a) => put(a, { spending: [{ ...FOOD, catIds: ['coffee', ...FOOD.catIds], accountIds: ['main', 'cash', 'save'] }] }),
      (b) => put(b, { spending: [{ ...FOOD, catIds: ['subs', ...FOOD.catIds], accountIds: ['main', 'cash', 'card'] }] }),
    );
    expect(seen.spending).toEqual([{ ...FOOD, catIds: ['coffee', 'health', 'subs', 'transport'], accountIds: ['card', 'cash', 'main', 'save'] }]);
  });

  it('a tick and a cleared one stand beside each other', async () => {
    const seen = await apart(
      { spending: [FOOD] },
      first,
      (a) => put(a, { spending: [{ ...FOOD, catIds: ['transport'] }] }),
      (b) => put(b, { spending: [{ ...FOOD, catIds: ['subs', ...FOOD.catIds] }] }),
    );
    expect(seen.spending[0].catIds).toEqual(['subs', 'transport']);
  });

  it('the same one ticked on one and cleared on the other follows the later change', async () => {
    const twice = async (device: Device, last: readonly string[]) => {
      await put(device, { spending: [{ ...FOOD, catIds: last.includes('subs') ? ['transport'] : ['subs', 'transport'] }] });
      await put(device, { spending: [{ ...FOOD, catIds: [...last] }] });
    };
    const cleared = await apart({ spending: [FOOD] }, first, (a) => twice(a, ['subs', 'transport']), (b) => twice(b, ['transport']));
    expect(cleared.spending[0].catIds).toEqual(['transport']);
    const ticked = await apart({ spending: [FOOD] }, first, (a) => twice(a, ['transport']), (b) => twice(b, ['subs', 'transport']));
    expect(ticked.spending[0].catIds).toEqual(['subs', 'transport']);
  });

  it('each takes another account out of "every account": both stay out, the others stay in', async () => {
    const every = { id: 'g1', name: 'Food', catIds: ['transport'] };
    const seen = await apart(
      { spending: [every] },
      first,
      (a) => put(a, { spending: [{ ...every, accountIds: ['save', 'cash', 'card'] }] }),
      (b) => put(b, { spending: [{ ...every, accountIds: ['main', 'cash', 'card'] }] }),
    );
    expect(seen.spending[0].accountIds).toEqual(['card', 'cash']);
  });

  it('the last missing account ticked on one while the other clears one: every account but that one', async () => {
    const three = { ...FOOD, accountIds: ['main', 'save', 'cash'] };
    const everyOnA = { id: 'g1', name: 'Food', catIds: FOOD.catIds };
    const seen = await apart(
      { spending: [three] },
      first,
      (a) => put(a, { spending: [everyOnA] }),
      (b) => put(b, { spending: [{ ...three, accountIds: ['main', 'save'] }] }),
    );
    expect(seen.spending[0].accountIds).toEqual(['card', 'main', 'save']);
    const other = await apart(
      { spending: [three] },
      first,
      (a) => put(a, { spending: [{ ...three, accountIds: ['main', 'save'] }] }),
      (b) => put(b, { spending: [everyOnA] }),
    );
    expect(other.spending[0].accountIds).toEqual(['card', 'main', 'save']);
  });

  it('each takes another sub out of a ticked main category: both stay out', async () => {
    const whole = { id: 'g1', name: 'Food', catIds: ['consumption'] };
    const subs = ['bars', 'coffee', 'restaurants', 'takeaway'];
    const without = (device: Device, sub: string) =>
      saveGraph(device.repo, SPACE, {
        id: 'g1',
        chart: 'spending',
        base: { fields: { name: 'Food', skipGoalSpending: 0 }, picks: { cats: ['consumption'], accounts: null } },
        draft: { fields: { name: 'Food', skipGoalSpending: 0 }, picks: { cats: subs.filter((id) => id !== sub), accounts: null } },
        offered: {},
        partsOf: (id) => (id === 'consumption' ? subs : []),
      });
    const seen = await apart({ spending: [whole] }, first, (a) => without(a, 'bars'), (b) => without(b, 'coffee'));
    expect(seen.spending[0].catIds).toEqual(['restaurants', 'takeaway']);
  });

  it('the kinds of a recurring graph and the accounts of "All expenses" merge the same way', async () => {
    const all = { id: 'r1', name: 'All' };
    const seen = await apart(
      { recurring: [all], cashflow: [{ id: 'f1', name: 'Pot', accountIds: ['main'] }], allExpenses: null },
      first,
      (a) => put(a, { recurring: [{ ...all, kinds: ['fixed'] }], cashflow: [{ id: 'f1', name: 'Pot', accountIds: ['main', 'save'] }], allExpenses: ['save', 'cash', 'card'] }),
      (b) => put(b, { recurring: [{ ...all, luxury: 'only' }], cashflow: [{ id: 'f1', name: 'Pot', accountIds: ['main', 'card'] }], allExpenses: ['main', 'save', 'card'] }),
    );
    expect(seen).toMatchObject({
      recurring: [{ id: 'r1', name: 'All', kinds: ['fixed'], luxury: 'only' }],
      cashflow: [{ id: 'f1', name: 'Pot', accountIds: ['card', 'main', 'save'] }],
      allExpenses: ['card', 'save'],
    });
  });

  it('a graph added on each: both are there', async () => {
    const seen = await apart(
      { spending: [FOOD] },
      first,
      (a) => put(a, { spending: [{ id: 'g2', name: 'Fun', catIds: ['subs'] }] }),
      (b) => put(b, { spending: [{ id: 'g3', name: 'Car', catIds: ['transport'] }] }),
    );
    expect(seen.spending.map((graph) => graph.name)).toEqual(['Food', 'Fun', 'Car']);
  });

  it('a new name beside a tick: both stand', async () => {
    const seen = await apart(
      { spending: [FOOD] },
      first,
      (a) => put(a, { spending: [{ ...FOOD, name: 'Out' }] }),
      (b) => put(b, { spending: [{ ...FOOD, catIds: ['subs', ...FOOD.catIds] }] }),
    );
    expect(seen.spending).toEqual([{ ...FOOD, name: 'Out', catIds: ['health', 'subs', 'transport'] }]);
  });

  it('a graph deleted beside a tick in it: the later of the two decides, and a graph that comes back is whole', async () => {
    const tick = (device: Device) => put(device, { spending: [{ ...FOOD, catIds: ['subs', ...FOOD.catIds] }] });
    const gone = await apart({ spending: [FOOD] }, first, tick, (b) => b.repo.remove('graph', SPACE, 'g1'));
    expect(gone.spending).toEqual([]);
    const back = await apart({ spending: [FOOD] }, first, (a) => a.repo.remove('graph', SPACE, 'g1'), tick);
    expect(back.spending).toEqual([{ ...FOOD, catIds: ['health', 'subs', 'transport'] }]);
  });
});

describe('what a save writes', () => {
  it('an account that comes later joins "every account" and stays out of a list, also of one made by clearing one', async () => {
    const { a } = await inStep({ spending: [{ id: 'g1', name: 'Food', catIds: ['transport'] }] });
    expect((await spending(a))[0].accountIds).toBeUndefined();
    await put(a, { spending: [{ id: 'g1', name: 'Food', catIds: ['transport'], accountIds: ['main', 'save', 'cash'] }] });
    expect((await spending(a))[0].accountIds).toEqual(['cash', 'main', 'save']);
    // everything again, whatever was cleared before
    await put(a, { spending: [{ id: 'g1', name: 'Food', catIds: ['transport'] }] });
    expect((await spending(a))[0].accountIds).toBeUndefined();
  });

  it('"every account" chosen again forgets a cleared account that is no longer offered', async () => {
    const { a } = await inStep({ allExpenses: ['main', 'save', 'cash', 'card'] });
    await put(a, { allExpenses: ['main', 'save', 'cash'] });
    await putGraphs(a.repo, SPACE, { allExpenses: null }, { accounts: ['main', 'save', 'cash'] });
    expect((await read(a)).allExpenses).toBeNull();
  });

  it('a graph with hundreds of ticks leaves in changes the server takes', async () => {
    const { a } = await inStep({});
    const catIds = Array.from({ length: 420 }, (_, i) => `cat-${String(i).padStart(3, '0')}`);
    await put(a, { spending: [{ id: 'g1', name: 'Wide', catIds }] });
    expect((await spending(a))[0].catIds).toEqual(catIds);
    const sizes = (await a.store.outboxAll()).map((op) => Object.keys(op.fields).length);
    expect(sizes.length).toBeGreaterThan(2);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(200);
  });
});
