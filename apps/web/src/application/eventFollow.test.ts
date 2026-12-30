import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { OutboxRow } from '@/db/types';
import { heldElsewhere } from '@/domain/eventClaims';
import { eventScopeId, eventSpaceId, eventTxId } from '@/domain/eventIds';
import { accountLinkId, txMetaId } from '@/domain/feedIds';
import { cursorKey, layDown } from '@/sync/drain';
import { broughtOf, openKey, scopeSettled, settleScope } from '@/sync/marks';
import { SPACE_ROLES_KEY } from '@/sync/spaceAccess';
import { HlcClock } from '@/sync/hlc';
import { setUnitEvent, setUnitsEvent } from './eventAttach';
import { followEvents, followEventsAfterSync, followEventsNow } from './eventFollow';
import { followTrigger } from './followTrigger';
import type { FollowScheduler } from './followTrigger';
import { saveEvent, shareEvent } from './eventStore';

// two spaces show one bank account: Home (a person's own) and Family; the same payment is one transaction id in both
const HOME = 'space-home';
const FAMILY = 'space-family';
const FEED = 'feed-joint';
const ACCOUNT = 'acct-joint';
const E = 'ev-lake';
const SCOPE = eventScopeId(E);
const BOAT = 'tx-boat';
const WHOLE = '10000#0';

let seq = 0;
const opened: MunniDB[] = [];
afterEach(async () => {
  for (const db of opened.splice(0)) await db.delete();
});

/** a clock that moves only when the test says so: attach order is the test's, not the machine's */
const time = { now: Date.UTC(2026, 6, 1, 9, 0) };
const tick = () => (time.now += 60_000);

interface Device {
  db: MunniDB;
  store: DexieBackend;
  repo: Repo;
}

interface DeviceOptions {
  name?: string;
  readOnly?: readonly string[];
  deviceId?: string;
  /** the shared payment; 100 euro unless given */
  payment?: { amountCents: number; currency: string };
}

async function device(spaces: readonly string[], options: DeviceOptions = {}): Promise<Device> {
  const { name = `event_follow_${++seq}`, readOnly = [], deviceId = name, payment = { amountCents: -10_000, currency: 'EUR' } } = options;
  const db = new MunniDB(name);
  opened.push(db);
  const store = new DexieBackend(db);
  // the rows as every member's device holds them after a sync: the same values under the same stamps
  const seedClock = new HlcClock('seed', undefined, (() => {
    let at = Date.UTC(2026, 5, 1);
    return () => (at += 1_000);
  })());
  const seeder = new Repo(store, seedClock, { trackOutbox: false });
  for (const space of spaces) {
    await seeder.upsert('space', space, space, { name: space === HOME ? 'Home' : 'Family', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await seeder.upsert('accountLink', space, accountLinkId(space, FEED), { feedSpaceId: FEED, accountId: ACCOUNT, historyFrom: '2026-01-01' });
  }
  await seeder.upsert('account', FEED, ACCOUNT, { name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
  await seeder.upsert('transaction', FEED, BOAT, { accountId: ACCOUNT, date: '2026-07-01', ...payment, merchant: 'Boat rental', needsReview: 1 });
  await saveEvent(seeder, HOME, E, { name: 'Lake weekend' });
  await shareEvent(seeder, E, FAMILY);
  const repo = new Repo(store, new HlcClock(deviceId, undefined, () => time.now), { trackOutbox: true, readOnly: (id) => readOnly.includes(id) });
  return { db, store, repo };
}

const view = (space: string) => ({ id: BOAT, spaceId: space, feedSpaceId: FEED, needsReview: 1 as const, amountCents: -10_000 });
const meta = (d: Device, space: string) => d.store.get('txMeta', txMetaId(space, BOAT));
const claimOf = (d: Device, space: string, key = WHOLE, txId = BOAT) => d.store.get('eventTx', eventTxId(E, txId, key, space));

async function attach(d: Device, space: string, eventId: string | null, splits?: { amount: number; inEvent: boolean }[]) {
  tick();
  if (!splits) return writeTxTransform(d.repo, view(space), { eventId: eventId ?? '' });
  return writeTxTransform(d.repo, view(space), {
    splits: splits.map((part, index) => ({ id: `p${index}`, catId: 'restaurants', amountCents: part.amount, ...(part.inEvent && eventId ? { eventId } : {}) })),
  });
}

/** what reached the server from one device lands on another, the way a pull lays it down */
async function relay(from: Device, to: Device, spaces: readonly string[]) {
  const ops = (await from.store.outboxAll()).filter((op) => spaces.includes(op.spaceId));
  await to.repo.applyRemoteOps(ops);
}

const queued = async (d: Device): Promise<OutboxRow[]> => d.store.outboxAll();

/** the event's rows as one device sent them, laid down on another the way a pull does */
async function pullEvent(from: Device, to: Device) {
  await layDown(to.store, to.repo, SCOPE, (await queued(from)).filter((op) => op.spaceId === SCOPE));
}

/** the round read the event's spaces to their end after the rows it laid down */
const spacesRead = async (d: Device) => settleScope(d.store, SCOPE, await broughtOf(d.store, SCOPE));

/** a clock for the trigger that moves only when the test fires it */
function manualTimers() {
  const waiting = new Map<number, () => void>();
  let next = 0;
  const scheduler: FollowScheduler = {
    set: (fire) => {
      waiting.set(++next, fire);
      return next;
    },
    clear: (handle) => waiting.delete(handle as number),
  };
  return {
    scheduler,
    waiting: () => waiting.size,
    fire: () => {
      const [entry] = waiting.entries();
      if (!entry) throw new Error('no pass waits');
      waiting.delete(entry[0]);
      entry[1]();
    },
  };
}

describe('the spaces of a shared event follow each other', () => {
  it('attached in one space it is attached in the other; let go of there, it leaves the first too', async () => {
    const home = await device([HOME]);
    const family = await device([FAMILY]);
    await attach(home, HOME, E);
    await followEvents(home.store, home.repo.upkeep());
    expect(await claimOf(home, HOME)).toMatchObject({ deleted: 0, claimSpaceId: HOME, home: FEED, title: 'Boat rental', amountCents: -10_000, spentCents: 10_000, txAbsCents: 10_000 });

    await relay(home, family, [SCOPE, FEED]);
    await followEvents(family.store, family.repo.upkeep());
    expect((await meta(family, FAMILY))?.eventId).toBe(E);
    expect(await claimOf(family, FAMILY)).toMatchObject({ deleted: 0, title: 'Boat rental', spentCents: 10_000 });

    // Family lets go: its own claim ends, and Home's ends too, since Family shows the payment's account
    await attach(family, FAMILY, null);
    await followEvents(family.store, family.repo.upkeep());
    expect((await claimOf(family, FAMILY))?.deleted).toBe(1);
    expect((await claimOf(family, HOME))?.deleted).toBe(1);

    await relay(family, home, [SCOPE, FEED]);
    await followEvents(home.store, home.repo.upkeep());
    expect((await meta(home, HOME))?.eventId).toBe('');
  });

  it.each([
    ['no decimals', { amountCents: -1_234, currency: 'JPY' }, '123400#0'],
    ['two decimals', { amountCents: -1_234, currency: 'EUR' }, '1234#0'],
    ['three decimals', { amountCents: -1_234, currency: 'KWD' }, '123#0'],
  ])('a payment in a currency with %s is claimed under its key in hundredths, and attached in the other space too', async (_, payment, key) => {
    const home = await device([HOME], { payment });
    const family = await device([FAMILY], { payment });
    await attach(home, HOME, E);
    await followEvents(home.store, home.repo.upkeep());
    expect(await claimOf(home, HOME, key)).toMatchObject({ deleted: 0, key, absCents: 1_234, txAbsCents: 1_234, currency: payment.currency });

    await relay(home, family, [SCOPE, FEED]);
    await followEvents(family.store, family.repo.upkeep());
    expect((await meta(family, FAMILY))?.eventId).toBe(E);
    expect(await claimOf(family, FAMILY, key)).toMatchObject({ deleted: 0, absCents: 1_234 });
  });

  it('a claim of a payment in a currency without two decimals says so, as its payment does', async () => {
    const home = await device([HOME]);
    const claimIn = async (id: string, currency: string) => {
      await home.repo.upsert('transaction', FEED, id, { accountId: ACCOUNT, date: '2026-07-02', amountCents: -1234, currency, merchant: 'Test Ferry', needsReview: 1 });
      tick();
      await writeTxTransform(home.repo, { id, spaceId: HOME, feedSpaceId: FEED, needsReview: 1, amountCents: -1234 }, { eventId: E });
      await followEvents(home.store, home.repo.upkeep());
      return (await home.store.allRows('eventTx')).find((claim) => claim.txId === id && claim.deleted === 0) as unknown as Record<string, unknown>;
    };
    expect(await claimIn('tx-yen', 'JPY')).toMatchObject({ currency: 'JPY', txAbsCents: 1234, minorUnits: 0 });
    expect(await claimIn('tx-dinar', 'KWD')).toMatchObject({ currency: 'KWD', txAbsCents: 1234, minorUnits: 3 });
    expect(await claimIn('tx-euro', 'EUR')).not.toHaveProperty('minorUnits');
  });

  it('one device holding both spaces follows on its own, with no network and no queue', async () => {
    const d = await device([HOME, FAMILY]);
    const offline = new Repo(d.store, new HlcClock('offline', undefined, () => time.now), { trackOutbox: false });
    tick();
    await writeTxTransform(offline, view(HOME), { eventId: E });
    await followEvents(d.store, offline.upkeep());
    expect((await meta(d, FAMILY))?.eventId).toBe(E);
    expect((await claimOf(d, FAMILY))?.deleted).toBe(0);
    expect(await d.store.outboxAll()).toEqual([]);
  });

  it('a different split leaves the other space’s payment as it is, and says it is held from there', async () => {
    const home = await device([HOME]);
    const family = await device([FAMILY]);
    await attach(home, HOME, E, [{ amount: 6_000, inEvent: true }, { amount: 4_000, inEvent: false }]);
    await followEvents(home.store, home.repo.upkeep());
    expect((await claimOf(home, HOME, '6000#0'))?.deleted).toBe(0);

    await relay(home, family, [SCOPE, FEED]);
    const before = await meta(family, FAMILY);
    await followEvents(family.store, family.repo.upkeep());
    expect(await meta(family, FAMILY)).toEqual(before);
    expect(await claimOf(family, FAMILY)).toBeUndefined();
    const claims = await family.store.bySpace('eventTx', SCOPE);
    expect(heldElsewhere(claims, FAMILY, BOAT, { key: WHOLE, absCents: 10_000 }, 10_000)?.claimSpaceId).toBe(HOME);
  });

  it('two spaces attach different splits: the later one loses, its attachment and claim go, and its history says why', async () => {
    const home = await device([HOME]);
    const family = await device([FAMILY]);
    await attach(home, HOME, E, [{ amount: 6_000, inEvent: true }, { amount: 4_000, inEvent: false }]);
    await followEvents(home.store, home.repo.upkeep());
    // Family attaches the whole payment a minute later, before Home's claim reached it
    await attach(family, FAMILY, E);
    await followEvents(family.store, family.repo.upkeep());
    expect((await claimOf(family, FAMILY))?.deleted).toBe(0);

    await relay(home, family, [SCOPE]);
    await relay(family, home, [SCOPE]);
    await followEvents(home.store, home.repo.upkeep());
    expect((await claimOf(home, HOME, '6000#0'))?.deleted).toBe(0);
    await followEvents(family.store, family.repo.upkeep());
    expect((await meta(family, FAMILY))?.eventId).toBe('');
    expect((await claimOf(family, FAMILY))?.deleted).toBe(1);
    const lines = (await family.store.bySpace('activity', FAMILY)).filter((line) => line.deleted === 0);
    expect(lines.map((line) => [line.kind, line.detail, line.detail2])).toEqual([['eventTxLost', 'Boat rental', 'Lake weekend']]);
  });

  it('run twice the pass writes nothing the second time, and two devices of one space write the very same ops', async () => {
    const one = await device([HOME, FAMILY], { name: `event_follow_same_${++seq}`, deviceId: 'phone' });
    const two = await device([HOME, FAMILY], { name: `event_follow_same_${++seq}`, deviceId: 'laptop' });
    const seedMeta = new Repo(one.store, new HlcClock('person', undefined, () => Date.UTC(2026, 6, 2)), { trackOutbox: false });
    await writeTxTransform(seedMeta, view(HOME), { eventId: E });
    await writeTxTransform(new Repo(two.store, new HlcClock('person', undefined, () => Date.UTC(2026, 6, 2)), { trackOutbox: false }), view(HOME), { eventId: E });

    expect(await followEvents(one.store, one.repo.upkeep())).toBeGreaterThan(0);
    expect(await followEvents(two.store, two.repo.upkeep())).toBeGreaterThan(0);
    const ops = async (d: Device) => (await queued(d)).map((op) => `${op.spaceId}|${op.entity}|${op.entityId}|${op.hlc}|${op.opId}`).sort((a, b) => a.localeCompare(b));
    expect(await ops(one)).toEqual(await ops(two));
    expect(await ops(one)).toHaveLength(3);

    const count = (await queued(one)).length;
    expect(await followEvents(one.store, one.repo.upkeep())).toBe(0);
    expect(await queued(one)).toHaveLength(count);
  });

  it('P6: a payment edited after it was attached rewrites its card once, and two devices of the space write the very same op', async () => {
    const one = await device([HOME, FAMILY], { name: `event_follow_card_${++seq}`, deviceId: 'phone' });
    const two = await device([HOME, FAMILY], { name: `event_follow_card_${++seq}`, deviceId: 'laptop' });
    const person = (d: Device, day: number) => new Repo(d.store, new HlcClock('person', undefined, () => Date.UTC(2026, 6, day)), { trackOutbox: false });
    for (const d of [one, two]) {
      await writeTxTransform(person(d, 2), view(HOME), { eventId: E });
      await followEvents(d.store, d.repo.upkeep());
    }
    const before = (await queued(one)).length;
    expect(await queued(two)).toHaveLength(before);
    for (const d of [one, two]) {
      await writeTxTransform(person(d, 3), view(HOME), { notes: 'Two hours on the lake' });
      expect(await followEvents(d.store, d.repo.upkeep())).toBe(1);
      expect((await claimOf(d, HOME))?.card).toMatchObject({ notes: 'Two hours on the lake' });
    }
    const latest = async (d: Device) => (await queued(d)).slice(before).map((op) => `${op.entity}|${op.entityId}|${op.hlc}|${op.opId}|${JSON.stringify(op.fields)}`);
    expect(await latest(one)).toEqual(await latest(two));
    expect(await followEvents(one.store, one.repo.upkeep())).toBe(0);
  });

  it('an event in one space writes no claim and reads none, so the update starts no rush of writes', async () => {
    const d = await device([HOME, FAMILY]);
    await d.repo.remove('eventSpace', SCOPE, eventSpaceId(E, FAMILY));
    await attach(d, HOME, E);
    await attach(d, FAMILY, E);
    const before = (await queued(d)).length;
    const reads = vi.spyOn(d.store, 'bySpace');
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(0);
    expect(await followEventsAfterSync(d.store, d.repo.upkeep())).toBe(0);
    expect(reads.mock.calls.some(([entity]) => entity === 'eventTx' || entity === 'transaction' || entity === 'txMeta')).toBe(false);
    expect(await queued(d)).toHaveLength(before);
    expect(await d.store.bySpace('eventTx', SCOPE)).toEqual([]);
  });

  it('a reader of a space writes nothing there: no claim, no attachment', async () => {
    const d = await device([HOME, FAMILY], { readOnly: [FAMILY] });
    await attach(d, HOME, E);
    await followEvents(d.store, d.repo.upkeep());
    expect((await claimOf(d, HOME))?.deleted).toBe(0);
    expect(await meta(d, FAMILY)).toBeUndefined();
    expect(await claimOf(d, FAMILY)).toBeUndefined();
    expect((await queued(d)).some((op) => op.spaceId === FAMILY)).toBe(false);
  });

  it('a payment the other space keeps in another event stays there', async () => {
    const d = await device([HOME, FAMILY]);
    await saveEvent(d.repo, FAMILY, 'ev-other', { name: 'Birthday' });
    await attach(d, FAMILY, 'ev-other');
    await attach(d, HOME, E);
    await followEvents(d.store, d.repo.upkeep());
    expect((await meta(d, FAMILY))?.eventId).toBe('ev-other');
    expect(await claimOf(d, FAMILY)).toBeUndefined();
    expect((await claimOf(d, HOME))?.deleted).toBe(0);
  });

  it('let go of in a space whose view of the account is archived, the other space keeps it: the server would refuse that end', async () => {
    const d = await device([HOME, FAMILY], { readOnly: [HOME] });
    await new Repo(d.store, new HlcClock('seed2'), { trackOutbox: false }).upsert('accountLink', FAMILY, accountLinkId(FAMILY, FEED), { archived: 1 });
    // Home's claim as Home's writers published it
    const homeWriter = new Repo(d.store, new HlcClock('home-writer', undefined, () => time.now), { trackOutbox: false, readOnly: (id) => id === FAMILY });
    tick();
    await writeTxTransform(homeWriter, view(HOME), { eventId: E });
    await followEvents(d.store, homeWriter.upkeep());
    await attach(d, FAMILY, E);
    await followEvents(d.store, d.repo.upkeep());
    await attach(d, FAMILY, null);
    await followEvents(d.store, d.repo.upkeep());
    expect((await claimOf(d, FAMILY))?.deleted).toBe(1);
    expect((await claimOf(d, HOME))?.deleted).toBe(0);
    expect((await queued(d)).some((op) => op.entityId === eventTxId(E, BOAT, WHOLE, HOME))).toBe(false);
  });

  it('the link carries a renamed space’s new name', async () => {
    const d = await device([HOME, FAMILY]);
    tick();
    await d.repo.upsert('space', FAMILY, FAMILY, { name: 'The Family' });
    await followEvents(d.store, d.repo.upkeep());
    expect((await d.store.get('eventSpace', eventSpaceId(E, FAMILY)))?.spaceName).toBe('The Family');
  });

  it('attached from a screen, the payment, its claim and the other space on the device move in one step', async () => {
    const d = await device([HOME, FAMILY]);
    const tx = (await visibleTransactions(d.store, HOME)).find((row) => row.id === BOAT)!;
    tick();
    expect(await setUnitEvent(d.repo, tx, WHOLE, E)).toBe(1);
    expect((await meta(d, HOME))?.eventId).toBe(E);
    expect((await claimOf(d, HOME))?.deleted).toBe(0);
    expect((await meta(d, FAMILY))?.eventId).toBe(E);

    // taken out of it in Family, it leaves Home as well
    const theirs = (await visibleTransactions(d.store, FAMILY)).find((row) => row.id === BOAT)!;
    tick();
    await setUnitEvent(d.repo, theirs, WHOLE, null);
    expect((await meta(d, FAMILY))?.eventId).toBe('');
    expect((await meta(d, HOME))?.eventId).toBe('');
    expect((await claimOf(d, HOME))?.deleted).toBe(1);
    expect((await claimOf(d, FAMILY))?.deleted).toBe(1);
  });

  it('attached while another pass is under way, the payment keeps its claim and stays in the event', async () => {
    const d = await device([HOME, FAMILY]);
    // only Family shows the payment: no other space's claim of it can stand in for Family's own
    await d.repo.remove('accountLink', HOME, accountLinkId(HOME, FEED));
    const tx = (await visibleTransactions(d.store, FAMILY)).find((row) => row.id === BOAT)!;
    const read = d.store.bySpace.bind(d.store);
    let attached: Promise<number> | undefined;
    vi.spyOn(d.store, 'bySpace').mockImplementation((async (entity: string, spaceId: string) => {
      // the pass under way has read Family's payments by now; the screen attaches one, with its own pass, before it goes on
      if (entity === 'receiptLink' && spaceId === FAMILY && !attached) {
        tick();
        attached = setUnitEvent(d.repo, tx, WHOLE, E);
        await attached;
      }
      return read(entity as never, spaceId);
    }) as typeof d.store.bySpace);

    await followEvents(d.store, d.repo.upkeep());
    expect(await attached).toBe(1);
    expect((await claimOf(d, FAMILY))?.deleted).toBe(0);
    expect((await meta(d, FAMILY))?.eventId).toBe(E);
  });

  it.each([
    ['no decimals', { amountCents: -1_234, currency: 'JPY' }, '123400#0'],
    ['three decimals', { amountCents: -1_234, currency: 'KWD' }, '123#0'],
  ])('attached from a screen, a payment in a currency with %s moves under its key in hundredths', async (_, payment, key) => {
    const d = await device([HOME, FAMILY], { payment });
    const tx = (await visibleTransactions(d.store, HOME)).find((row) => row.id === BOAT)!;
    tick();
    expect(await setUnitEvent(d.repo, tx, key, E)).toBe(1);
    expect((await meta(d, HOME))?.eventId).toBe(E);
    expect(await claimOf(d, HOME, key)).toMatchObject({ deleted: 0, key, absCents: 1_234 });
    expect((await meta(d, FAMILY))?.eventId).toBe(E);
  });

  it('moved to another event in one space, the payment stays in the shared event of the other space', async () => {
    const d = await device([HOME, FAMILY]);
    await saveEvent(d.repo, HOME, 'ev-other', { name: 'Birthday' });
    tick();
    await setUnitEvent(d.repo, (await visibleTransactions(d.store, HOME)).find((row) => row.id === BOAT)!, WHOLE, E);
    tick();
    await setUnitEvent(d.repo, (await visibleTransactions(d.store, HOME)).find((row) => row.id === BOAT)!, WHOLE, 'ev-other');
    expect((await meta(d, HOME))?.eventId).toBe('ev-other');
    expect((await claimOf(d, HOME))?.deleted).toBe(1);
    expect((await meta(d, FAMILY))?.eventId).toBe(E);
    expect((await claimOf(d, FAMILY))?.deleted).toBe(0);
  });

  it('picked parts of a split payment go in one write, each with a claim of its own; the space’s stored parts are written, not the view’s', async () => {
    const d = await device([HOME, FAMILY]);
    await attach(d, HOME, null, [{ amount: 6_000, inEvent: false }, { amount: 4_000, inEvent: false }]);
    const tx = (await visibleTransactions(d.store, HOME)).find((row) => row.id === BOAT)!;
    expect(await setUnitsEvent(d.repo, [{ tx, keys: ['6000#0', '4000#0'] }], E)).toBe(2);
    expect((await meta(d, HOME))?.splits).toEqual([
      { id: 'p0', catId: 'restaurants', amountCents: 6_000, eventId: E },
      { id: 'p1', catId: 'restaurants', amountCents: 4_000, eventId: E },
    ]);
    expect((await claimOf(d, HOME, '6000#0'))?.deleted).toBe(0);
    expect((await claimOf(d, HOME, '4000#0'))?.deleted).toBe(0);
    // Family shows the payment unsplit: held from Home in a different split, it is left as it is
    expect(await meta(d, FAMILY)).toBeUndefined();
  });

  it('a burst of writes runs one pass a moment later, and the pass’s own writes end in a pass that writes nothing', async () => {
    const d = await device([HOME, FAMILY]);
    const timers = manualTimers();
    let passes = 0;
    const trigger = followTrigger(
      async () => {
        passes += 1;
        return followEventsNow(d.store, written.upkeep());
      },
      { scheduler: timers.scheduler },
    );
    const written = new Repo(d.store, new HlcClock('person', undefined, () => time.now), { trackOutbox: true, onWrite: (entities) => trigger.wrote(entities) });
    trigger.open();

    // what a form's confirm writes: the payment, then its note, then its title
    tick();
    await writeTxTransform(written, view(HOME), { eventId: E });
    await writeTxTransform(written, view(HOME), { notes: 'Two hours on the lake' });
    await writeTxTransform(written, view(HOME), { titleOverride: 'Rowing boat' });
    expect(timers.waiting()).toBe(1);
    expect(passes).toBe(0);

    timers.fire();
    await vi.waitFor(() => expect(passes === 1 && timers.waiting() === 1).toBe(true));
    expect((await meta(d, FAMILY))?.eventId).toBe(E);
    expect((await claimOf(d, HOME))?.title).toBe('Rowing boat');

    timers.fire();
    await vi.waitFor(() => expect(trigger.settled()).toBe(true));
    expect(passes).toBe(2);
    expect(timers.waiting()).toBe(0);
  });

  it('closed until the copy may run the pass: writes before that wait, and opening runs them once', async () => {
    const d = await device([HOME, FAMILY]);
    const timers = manualTimers();
    let passes = 0;
    const trigger = followTrigger(
      async () => {
        passes += 1;
        return followEventsNow(d.store, d.repo.upkeep());
      },
      { scheduler: timers.scheduler },
    );
    const written = new Repo(d.store, new HlcClock('person', undefined, () => time.now), { trackOutbox: true, onWrite: (entities) => trigger.wrote(entities) });
    tick();
    await writeTxTransform(written, view(HOME), { eventId: E });
    expect(timers.waiting()).toBe(0);
    expect((await claimOf(d, HOME))).toBeUndefined();

    trigger.open();
    expect(timers.waiting()).toBe(1);
    timers.fire();
    await vi.waitFor(async () => expect((await claimOf(d, HOME))?.deleted).toBe(0));
    expect(passes).toBe(1);
  });

  it('closed for good, a waiting pass never runs, and a write of something no claim is made of starts none', () => {
    const timers = manualTimers();
    let passes = 0;
    const trigger = followTrigger(
      async () => {
        passes += 1;
        return true;
      },
      { scheduler: timers.scheduler },
    );
    trigger.open();
    trigger.wrote(['budget', 'goal']);
    expect(timers.waiting()).toBe(0);
    trigger.wrote(['txMeta']);
    expect(timers.waiting()).toBe(1);
    trigger.close();
    expect(timers.waiting()).toBe(0);
    trigger.wrote(['transaction']);
    expect(timers.waiting()).toBe(0);
    expect(passes).toBe(0);
    expect(trigger.settled()).toBe(true);
  });

  it('a pass after a write that finds another pass running is tried again', async () => {
    const timers = manualTimers();
    const answers = [false, true];
    const trigger = followTrigger(async () => answers.shift() ?? true, { scheduler: timers.scheduler });
    trigger.open();
    trigger.wrote(['transaction']);
    timers.fire();
    await vi.waitFor(() => expect(timers.waiting()).toBe(1));
    timers.fire();
    await vi.waitFor(() => expect(trigger.settled()).toBe(true));
    expect(answers).toEqual([]);
  });

  it('after a sync round the pass runs only when something was pulled since its last run', async () => {
    const d = await device([HOME, FAMILY]);
    await attach(d, HOME, E);
    expect(await followEventsAfterSync(d.store, d.repo.upkeep())).toBeGreaterThan(0);
    await attach(d, HOME, null);
    expect(await followEventsAfterSync(d.store, d.repo.upkeep())).toBe(0);
    await d.store.metaPut(cursorKey(SCOPE), 7);
    await spacesRead(d);
    expect(await followEventsAfterSync(d.store, d.repo.upkeep())).toBeGreaterThan(0);
    expect((await meta(d, FAMILY))?.eventId).toBe('');
  });

  it('#883: a claim that arrives ahead of its word is left alone until the space was read after it; then the payment stays', async () => {
    const a = await device([FAMILY]);
    const b = await device([FAMILY]);
    await attach(a, FAMILY, E);
    await followEvents(a.store, a.repo.upkeep());

    await pullEvent(a, b);
    tick();
    expect(await scopeSettled(b.store, SCOPE)).toBe(false);
    expect(await followEvents(b.store, b.repo.upkeep())).toBe(0);
    expect((await claimOf(b, FAMILY))?.deleted).toBe(0);
    expect(await queued(b)).toEqual([]);

    await relay(a, b, [FAMILY]);
    await spacesRead(b);
    tick();
    expect(await followEvents(b.store, b.repo.upkeep())).toBe(0);
    expect((await claimOf(b, FAMILY))?.deleted).toBe(0);
    expect((await meta(b, FAMILY))?.eventId).toBe(E);
    expect(await queued(b)).toEqual([]);
  });

  it('#883: an event left alone is taken up by the pass after the next round, whatever that round pulls', async () => {
    const d = await device([HOME, FAMILY]);
    const other = await device([HOME, FAMILY]);
    await saveEvent(other.repo, HOME, E, { name: 'Lake days' });
    expect((await queued(other)).some((op) => op.spaceId === SCOPE)).toBe(true);

    await attach(d, HOME, E);
    await pullEvent(other, d);
    expect(await followEventsAfterSync(d.store, d.repo.upkeep())).toBe(0);
    expect((await meta(d, FAMILY))?.eventId ?? '').toBe('');
    // the cursors stand where they stood: the pass runs for the event it left
    await spacesRead(d);
    expect(await followEventsAfterSync(d.store, d.repo.upkeep())).toBeGreaterThan(0);
    expect((await meta(d, FAMILY))?.eventId).toBe(E);

    // the pass after a write of the person's own leaves it the same way
    await attach(d, HOME, null);
    await pullEvent(other, d);
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(0);
    expect((await meta(d, FAMILY))?.eventId).toBe(E);
    await spacesRead(d);
    expect(await followEventsAfterSync(d.store, d.repo.upkeep())).toBeGreaterThan(0);
    expect((await meta(d, FAMILY))?.eventId).toBe('');
  });

  it('#883: a space the server lists is left alone while its own first pull has not finished, and while a feed it shows is being read from its start', async () => {
    const a = await device([FAMILY]);
    const b = await device([FAMILY]);
    await attach(a, FAMILY, E);
    await followEvents(a.store, a.repo.upkeep());
    await relay(a, b, [SCOPE]);
    await b.store.metaPut(SPACE_ROLES_KEY, { [FAMILY]: 'owner', [FEED]: 'owner' });
    tick();

    // listed and never read to its end: the payment's word may still be on the way
    await b.store.metaPut(cursorKey(FEED), 3);
    expect(await followEvents(b.store, b.repo.upkeep())).toBe(0);
    expect((await claimOf(b, FAMILY))?.deleted).toBe(0);

    await b.store.metaPut(cursorKey(FAMILY), 5);
    await b.store.metaPut(openKey(FEED), 1);
    expect(await followEvents(b.store, b.repo.upkeep())).toBe(0);
    expect((await claimOf(b, FAMILY))?.deleted).toBe(0);

    // both read to their end and still no word: the claim is one nothing backs
    await b.store.metaDelete(openKey(FEED));
    expect(await followEvents(b.store, b.repo.upkeep())).toBeGreaterThan(0);
    expect((await claimOf(b, FAMILY))?.deleted).toBe(1);
  });

  it('#883: the pass writes a space’s word before the claim made from it', async () => {
    const d = await device([HOME, FAMILY]);
    await attach(d, HOME, E);
    await followEvents(d.store, d.repo.upkeep());
    const written = (await queued(d)).sort((x, y) => x.hlc.localeCompare(y.hlc));
    const word = written.findIndex((op) => op.entity === 'txMeta' && op.spaceId === FAMILY);
    const claim = written.findIndex((op) => op.entity === 'eventTx' && op.entityId === eventTxId(E, BOAT, WHOLE, FAMILY));
    expect(word).toBeGreaterThanOrEqual(0);
    expect(claim).toBeGreaterThan(word);
  });
});
