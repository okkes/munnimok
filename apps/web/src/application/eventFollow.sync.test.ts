import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEvicted } from '@/app/evicted';
import { visibleTransactions } from '@/db/joined';
import { unitsOf } from '@/domain/eventClaims';
import { eventScopeId, eventTxId } from '@/domain/eventIds';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { drainPull } from '@/sync/drain';
import { scopeSettled } from '@/sync/marks';
import { HOME, Server, device, forgetDevices } from '@/test/putBackServer';
import type { Device } from '@/test/putBackServer';
import { setUnitEvent } from './eventAttach';
import { followEvents, followEventsAfterSync } from './eventFollow';
import { saveEvent, shareEvent } from './eventStore';

vi.mock('@/lib/report', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('@/lib/perf', () => ({
  measure: (_name: string, fn: (span: unknown) => unknown) => fn({ setAttribute: () => undefined, setAttributes: () => undefined }),
}));

// #883. Ann keeps "Home" and shares the event "Lake weekend" with "Family"; Ben is in Family on a phone and a laptop.
// Every device runs the real sync engine against one made-up server; the pass runs where the app runs it: after a round
// that ended well, and right after a change made on the device
const MINE = 's-home';
const FAMILY = 's-family';
const E = 'lake';
const SCOPE = eventScopeId(E);
const BOAT = 'tx-boat';
const TENT = 'tx-tent';

const payment = (merchant: string) => ({ accountId: 'acc-cash', date: '2026-07-01', amountCents: -10_000, currency: 'EUR', merchant, needsReview: 0 as const });

async function household(server: Server): Promise<{ ann: Device; phone: Device; laptop: Device }> {
  const ann = device('annPhone', 'ann', server);
  await ann.repo.upsert('space', MINE, MINE, { ...HOME, kind: 'personal' });
  await ann.repo.upsert('space', FAMILY, FAMILY, { ...HOME, name: 'Family' });
  await ann.repo.upsert('account', FAMILY, 'acc-cash', { name: 'Cash', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
  await ann.repo.upsert('transaction', FAMILY, BOAT, payment('Boat rental'));
  await ann.repo.upsert('transaction', FAMILY, TENT, payment('Tent'));
  await saveEvent(ann.repo, MINE, E, { name: 'Lake weekend' });
  await shareEvent(ann.repo, E, FAMILY);
  await ann.engine.syncAll();
  server.grant(FAMILY, 'ben', 'contributor');
  server.grant(SCOPE, 'ben', 'contributor');
  const phone = device('benPhone', 'ben', server);
  const laptop = device('benLaptop', 'ben', server);
  await round(phone);
  await round(laptop);
  return { ann, phone, laptop };
}

/** a round, the pass that follows one that ended well, and the round that sends what the pass wrote */
async function round(d: Device): Promise<void> {
  await d.engine.syncAll();
  if (!d.engine.lastRoundOk()) return;
  await followEventsAfterSync(d.store, d.repo.upkeep());
  await d.engine.syncAll();
}

async function setEvent(d: Device, txId: string, eventId: string | null): Promise<void> {
  const tx = (await visibleTransactions(d.store, FAMILY)).find((row) => row.id === txId);
  if (!tx) throw new Error(`${txId} is not on the device`);
  await setUnitEvent(d.repo, tx, unitsOf(tx)[0].key, eventId);
}

const claimOf = (d: Device, txId: string) => d.store.get('eventTx', eventTxId(E, txId, '10000#0', FAMILY));
const wordOf = async (d: Device, txId: string) => (await d.store.get('transaction', txId))?.eventId || null;
const inEvent = async (d: Device, txId: string) => ({ word: await wordOf(d, txId), claim: (await claimOf(d, txId))?.deleted ?? null });
const IN = { word: E, claim: 0 };
const endsQueued = async (d: Device) => (await d.store.outboxAll()).filter((op) => op.entity === 'eventTx' && op.deleted).length;

/** something else moved in the space and in the event, so a round asks for both */
async function annStirs(ann: Device, n: number): Promise<void> {
  await ann.repo.upsert('category', FAMILY, `cat-${n}`, { name: `Camping ${n}` });
  await saveEvent(ann.repo, MINE, E, { name: `Lake weekend ${n}` });
  await ann.engine.syncAll();
}

describe('#883: a claim never stands on a device without the word it was made from', () => {
  let server: Server;
  beforeEach(() => {
    server = new Server();
    useEvicted.getState().clear();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 })));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await forgetDevices();
  });

  it('a payment added on one device while the other is in the middle of a round stays in the event on both', async () => {
    const { ann, phone, laptop } = await household(server);
    await annStirs(ann, 1);
    await setEvent(phone, BOAT, E);
    const sent = await phone.store.outboxAll();
    expect(sent.map((op) => op.spaceId)).toEqual(expect.arrayContaining([FAMILY, SCOPE]));

    // the laptop has read the space; the phone's change lands on the server just before the laptop reads the event
    let landed = false;
    server.arriving = (request) => {
      if (landed || request !== `ben pull ${SCOPE}`) return;
      landed = true;
      server.apply(sent);
    };
    await round(laptop);
    server.arriving = null;

    expect(landed).toBe(true);
    expect(await inEvent(laptop, BOAT)).toEqual(IN);
    expect(await scopeSettled(laptop.store, SCOPE)).toBe(true);
    expect(server.row(SCOPE, 'eventTx', eventTxId(E, BOAT, '10000#0', FAMILY))?.deleted).toBe(0);

    await round(phone);
    await round(ann);
    expect(await inEvent(phone, BOAT)).toEqual(IN);
    expect((await claimOf(ann, BOAT))?.deleted).toBe(0);
  });

  it('a round cut off after the event was read leaves the event alone; the round that finishes keeps the payment', async () => {
    const { ann, phone, laptop } = await household(server);
    await annStirs(ann, 1);
    await setEvent(phone, BOAT, E);
    const sent = await phone.store.outboxAll();

    let familyPulls = 0;
    let landed = false;
    server.arriving = (request) => {
      if (request === `ben pull ${SCOPE}` && !landed) {
        landed = true;
        server.apply(sent);
      }
      // the look at the space that follows the event's rows never gets through
      if (request === `ben pull ${FAMILY}` && ++familyPulls === 2) throw new TypeError('connection lost');
    };
    await laptop.engine.syncAll();
    server.arriving = null;
    expect(laptop.engine.lastRoundOk()).toBe(false);
    expect((await claimOf(laptop, BOAT))?.deleted).toBe(0);
    expect(await wordOf(laptop, BOAT)).toBeNull();

    // a change made on the laptop meanwhile runs the pass: the claim it holds without its word is not one nothing backs
    await laptop.repo.upsert('category', FAMILY, 'cat-own', { name: 'Fuel' });
    expect(await followEvents(laptop.store, laptop.repo.upkeep())).toBe(0);
    expect((await claimOf(laptop, BOAT))?.deleted).toBe(0);
    expect(await endsQueued(laptop)).toBe(0);
    expect(await scopeSettled(laptop.store, SCOPE)).toBe(false);

    await round(laptop);
    expect(await inEvent(laptop, BOAT)).toEqual(IN);
    expect(await scopeSettled(laptop.store, SCOPE)).toBe(true);
    await round(phone);
    expect(await inEvent(phone, BOAT)).toEqual(IN);
  });

  it('the event’s rows pulled alone, as the worker does on a wake, wait for the space: no pass ends what arrived', async () => {
    const { phone, laptop } = await household(server);
    await setEvent(phone, BOAT, E);
    await round(phone);

    await drainPull(laptop.store, laptop.repo, server.for('ben'), SCOPE);
    expect((await claimOf(laptop, BOAT))?.deleted).toBe(0);
    expect(await wordOf(laptop, BOAT)).toBeNull();
    expect(await followEvents(laptop.store, laptop.repo.upkeep())).toBe(0);
    expect(await endsQueued(laptop)).toBe(0);

    await round(laptop);
    expect(await inEvent(laptop, BOAT)).toEqual(IN);
    await round(phone);
    expect(await inEvent(phone, BOAT)).toEqual(IN);
  });

  it('one device adds a payment while the other takes one out, each in the middle of a round: both end alike', async () => {
    const { ann, phone, laptop } = await household(server);
    await setEvent(phone, BOAT, E);
    await round(phone);
    await round(laptop);
    expect(await inEvent(laptop, BOAT)).toEqual(IN);

    await annStirs(ann, 2);
    await setEvent(phone, TENT, E);
    await setEvent(laptop, BOAT, null);
    const fromLaptop = await laptop.store.outboxAll();

    // the laptop's removal lands while the phone is between the space and the event
    let landed = false;
    server.arriving = (request) => {
      if (landed || request !== `ben pull ${SCOPE}`) return;
      landed = true;
      server.apply(fromLaptop);
    };
    await round(phone);
    server.arriving = null;
    for (const d of [laptop, phone, laptop, ann]) await round(d);

    for (const d of [phone, laptop]) {
      expect(await inEvent(d, TENT)).toEqual(IN);
      expect(await inEvent(d, BOAT)).toEqual({ word: null, claim: 1 });
    }
    expect((await claimOf(ann, TENT))?.deleted).toBe(0);
    expect((await claimOf(ann, BOAT))?.deleted).toBe(1);
  });

  it('a first pull cut short and an app started again end nothing; the pull that finishes brings the payment', async () => {
    const { phone } = await household(server);
    await setEvent(phone, BOAT, E);
    await round(phone);

    // a new tablet: the connection drops once the space's own row is there and its payments are not
    const rows = [...(server.db.rows.get(FAMILY)?.keys() ?? [])].sort((a, b) => (a < b ? -1 : 1));
    server.snapshotPage = 1;
    server.snapshotFailsAt = server.snapshotCalls + rows.findIndex((key) => key.startsWith('space:')) + 2;
    const name = `put_back_tablet_${crypto.randomUUID()}`;
    const tablet = device('benTablet', 'ben', server, name);
    await tablet.engine.syncAll();
    expect(tablet.engine.lastRoundOk()).toBe(false);
    expect(await tablet.store.get('space', FAMILY)).toBeTruthy();
    expect(await tablet.store.get('transaction', BOAT)).toBeUndefined();
    expect((await claimOf(tablet, BOAT))?.deleted).toBe(0);

    const again = device('benTablet', 'ben', server, name);
    expect(await followEvents(again.store, again.repo.upkeep())).toBe(0);
    expect((await claimOf(again, BOAT))?.deleted).toBe(0);
    expect(await endsQueued(again)).toBe(0);

    await round(again);
    expect(await inEvent(again, BOAT)).toEqual(IN);
    expect(server.row(SCOPE, 'eventTx', eventTxId(E, BOAT, '10000#0', FAMILY))?.deleted).toBe(0);
  });

  it('a payment removed on purpose still leaves the event: deleted on one device, its claim ends from the other', async () => {
    const { phone, laptop } = await household(server);
    await setEvent(phone, BOAT, E);
    await round(phone);
    await round(laptop);

    // removed by a path that runs no pass on the phone
    await phone.repo.remove('transaction', FAMILY, BOAT);
    await phone.engine.syncAll();
    await round(laptop);
    expect((await claimOf(laptop, BOAT))?.deleted).toBe(1);
    await round(phone);
    expect((await claimOf(phone, BOAT))?.deleted).toBe(1);
  });

  it('a claim whose word the server does not hold ends once the space was read to its end', async () => {
    const { phone, laptop } = await household(server);
    await setEvent(phone, BOAT, E);
    // only the claim reaches the server: the word was taken back with a space that was set back
    server.apply((await phone.store.outboxAll()).filter((op) => op.spaceId === SCOPE));

    await round(laptop);
    expect(await scopeSettled(laptop.store, SCOPE)).toBe(true);
    expect((await claimOf(laptop, BOAT))?.deleted).toBe(1);
    expect(server.row(SCOPE, 'eventTx', eventTxId(E, BOAT, '10000#0', FAMILY))?.deleted).toBe(1);
  });

  it('#829: after a server set back to before the payment was added, every device follows it and no claim is left standing', async () => {
    const { phone, laptop } = await household(server);
    const night = server.backup();
    await setEvent(phone, BOAT, E);
    await round(phone);
    await round(laptop);
    expect(await inEvent(laptop, BOAT)).toEqual(IN);

    server.putBack(night, 'rollback');
    for (const d of [phone, laptop, phone, laptop]) await round(d);

    for (const d of [phone, laptop]) {
      expect(await wordOf(d, BOAT)).toBeNull();
      expect((await claimOf(d, BOAT))?.deleted ?? 1).toBe(1);
      expect(await d.db.outbox.count()).toBe(0);
    }
    expect(server.row(SCOPE, 'eventTx', eventTxId(E, BOAT, '10000#0', FAMILY))?.deleted ?? 1).toBe(1);
  });

  it('a claim is not sent while the word it was made from still waits: the event’s changes go a round later', async () => {
    const { phone } = await household(server);
    await setEvent(phone, BOAT, E);
    // the space's push fails once; the event's would have gone through
    let failed = false;
    server.arriving = (request) => {
      if (failed || request !== `ben push ${FAMILY}`) return;
      failed = true;
      throw new TypeError('connection lost');
    };
    await phone.engine.syncAll();
    server.arriving = null;
    expect(server.row(FAMILY, 'transaction', BOAT)?.eventId ?? null).toBeNull();
    expect(server.row(SCOPE, 'eventTx', eventTxId(E, BOAT, '10000#0', FAMILY))).toBeUndefined();

    await round(phone);
    expect(server.row(FAMILY, 'transaction', BOAT)?.eventId).toBe(E);
    expect(server.row(SCOPE, 'eventTx', eventTxId(E, BOAT, '10000#0', FAMILY))?.deleted).toBe(0);
  });
});
