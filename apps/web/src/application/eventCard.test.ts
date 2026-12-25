import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { writeTxTransform } from '@/db/joined';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { sameCard } from '@/domain/eventCard';
import { eventFileId, eventScopeId, eventSpaceId, eventTxId } from '@/domain/eventIds';
import { accountLinkId, receiptLinkId } from '@/domain/feedIds';
import { HlcClock } from '@/sync/hlc';
import { stripGone } from './eventCard';
import { followEvents } from './eventFollow';
import { saveEvent, shareEvent } from './eventStore';

// made-up data: Home and Family both show one bank account; Home holds a boat rental in the lake event, with a receipt,
// a refund and a note. Every number that looks like an account number is a test fixture
const HOME = 'space-home';
const FAMILY = 'space-family';
const FEED = 'feed-joint';
const E = 'ev-lake';
const SCOPE = eventScopeId(E);
const BOAT = 'tx-boat';
const WHOLE = '4200#0';
const IBAN = 'NL00TEST0123456789';
const PHOTO = 'data:image/jpeg;base64,bGFrZS1waG90bw==';
const INVOICE = 'data:application/pdf;base64,aW52b2ljZQ==';
const CLAIM = eventTxId(E, BOAT, WHOLE, HOME);
const PICTURE = eventFileId(CLAIM, 'rf-photo');

let seq = 0;
const opened: MunniDB[] = [];
afterEach(async () => {
  for (const db of opened.splice(0)) await db.delete();
});

const time = { now: Date.UTC(2026, 6, 1, 9, 0) };
const tick = () => (time.now += 60_000);

async function device(options: { readOnly?: readonly string[] } = {}) {
  const db = new MunniDB(`event_card_${++seq}`);
  opened.push(db);
  const store = new DexieBackend(db);
  const seedClock = new HlcClock('seed', undefined, (() => {
    let at = Date.UTC(2026, 5, 1);
    return () => (at += 1_000);
  })());
  const seed = new Repo(store, seedClock, { trackOutbox: false });
  for (const [space, name] of [[HOME, 'Home'], [FAMILY, 'Family']] as const) {
    await seed.upsert('space', space, space, { name, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await seed.upsert('accountLink', space, accountLinkId(space, FEED), { feedSpaceId: FEED, accountId: 'acct-joint', historyFrom: '2026-01-01', ...(space === HOME ? { displayName: 'Shared checking' } : {}) });
  }
  await seed.upsert('account', FEED, 'acct-joint', { name: IBAN, iban: IBAN, type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
  await seed.upsert('account', HOME, 'acct-cash', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
  await seed.upsert('account', HOME, 'acct-loan', { name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -500_000 });
  await seed.upsert('category', HOME, 'cat-picnic', { name: 'Picnics', icon: 'basket-outline', color: '#3a7d44', txType: 'expense', isParent: 1, sortOrder: 1, builtin: 0 });
  await seed.upsert('transaction', FEED, BOAT, {
    accountId: 'acct-joint', date: '2026-07-01', amountCents: -4_200, currency: 'EUR', merchant: `Boat rental ${IBAN}`, counterIban: IBAN,
    description: `counter_iban: ${IBAN} · reference: lake trip`, needsReview: 1,
  });
  await seed.upsert('transaction', FEED, 'tx-refund', { accountId: 'acct-joint', date: '2026-07-03', amountCents: 1_000, currency: 'EUR', merchant: 'Refund from Sam', needsReview: 0 });
  await seed.upsert('receipt', HOME, 'rc-boat', {
    source: 'mock-store-simple', merchant: 'Lake kiosk', date: '2026-07-01', totalCents: 4_200, imageId: 'rf-photo',
    items: [{ name: 'Boat hour', qty: 2, totalCents: 4_000 }, { name: 'Life vest', totalCents: 200 }, { name: 'Cherries', qty: 0.4, unit: 'kg', totalCents: 0 }],
    documents: [{ kind: 'invoice', mime: 'application/pdf', fileId: 'rf-invoice' }],
  });
  await seed.upsert('receiptFile', HOME, 'rf-photo', { ownerId: 'rc-boat', dataUrl: PHOTO });
  await seed.upsert('receiptFile', HOME, 'rf-invoice', { ownerId: 'rc-boat', dataUrl: INVOICE });
  await seed.upsert('receiptLink', HOME, receiptLinkId(HOME, 'rc-boat'), { receiptId: 'rc-boat', feedSpaceId: HOME, txId: BOAT });
  await saveEvent(seed, HOME, E, { name: 'Lake weekend' });
  await shareEvent(seed, E, FAMILY);
  const repo = new Repo(store, new HlcClock('phone', undefined, () => time.now), { trackOutbox: true, readOnly: (id) => (options.readOnly ?? []).includes(id) });
  return { db, store, repo };
}

type Device = Awaited<ReturnType<typeof device>>;

const view = (space: string, id = BOAT) => ({ id, spaceId: space, feedSpaceId: FEED, needsReview: 1 as const, amountCents: -4_200 });

/** Home files the boat, notes it, ties the refund to it and puts it in the event */
async function fileTheBoat(d: Device) {
  tick();
  await writeTxTransform(d.repo, view(HOME), {
    catId: 'cat-picnic', titleOverride: 'Rowing boat', notes: 'Paid with card 4111 1111 1111 1111', eventId: E, needsReview: 0,
    reimbursements: [{ txId: 'tx-refund', amountCents: 1_000 }],
  });
}

const claim = (d: Device, id = CLAIM) => d.store.get('eventTx', id);

describe('the card: what the other spaces of a shared event read of a payment', () => {
  it('holds each block of the payment’s own page, display-ready: account, details, category, notes, receipt with its lines, refund', async () => {
    const d = await device();
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    expect((await claim(d))?.card).toEqual({
      account: 'Shared checking',
      description: 'Counter iban: •••• · reference: lake trip',
      counterparty: 'Boat rental ••••',
      category: { name: 'Picnics', icon: 'basket-outline', color: '#3a7d44' },
      notes: 'Paid with card ••••',
      receipts: [
        {
          merchant: 'Lake kiosk',
          date: '2026-07-01',
          totalCents: 4_200,
          currency: 'EUR',
          items: [{ name: 'Boat hour', qty: 2, cents: 4_000 }, { name: 'Life vest', cents: 200 }, { name: 'Cherries', qty: 0.4, unit: 'kg', cents: 0 }],
          fileIds: [PICTURE],
        },
      ],
      reimbursements: [{ label: 'Refund from Sam', cents: 1_000, currency: 'EUR', date: '2026-07-03' }],
    });
  });

  it('#804: a receipt in lira on a euro payment keeps its lira figures and says so; the payment is left as it is', async () => {
    const d = await device();
    await d.repo.upsert('receipt', HOME, 'rc-boat', { currency: 'TRY', totalCents: 180_000, items: [{ name: 'Boat hour', qty: 2, totalCents: 180_000 }] });
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    const card = (await claim(d))?.card;
    expect(card?.receipts).toEqual([expect.objectContaining({ currency: 'TRY', totalCents: 180_000, items: [{ name: 'Boat hour', qty: 2, cents: 180_000 }] })]);
    expect((await d.store.get('transaction', BOAT))?.amountCents).toBe(-4_200);
    expect(sameCard(JSON.parse(JSON.stringify(card)), card ?? null)).toBe(true);
  });

  it('#804: money paid back in another currency reads on each payment in that payment’s own currency, and a link to confirm is left out', async () => {
    const d = await device();
    tick();
    await d.repo.upsert('transaction', FEED, 'tx-dollars', { accountId: 'acct-joint', date: '2026-07-04', amountCents: 1_100, currency: 'USD', merchant: 'Sam in dollars', needsReview: 0 });
    await d.repo.upsert('transaction', FEED, 'tx-older', { accountId: 'acct-joint', date: '2026-07-05', amountCents: 500, currency: 'USD', merchant: 'Older dollars', needsReview: 0 });
    tick();
    await writeTxTransform(d.repo, view(HOME), {
      catId: 'cat-picnic',
      eventId: E,
      needsReview: 0,
      reimbursements: [
        { txId: 'tx-dollars', amountCents: 1_000, creditCents: 1_100, creditCurrency: 'USD' },
        { txId: 'tx-older', amountCents: 500 },
      ],
    });
    await writeTxTransform(d.repo, { id: 'tx-dollars', spaceId: HOME, feedSpaceId: FEED, needsReview: 0, amountCents: 1_100 }, { eventId: E, needsReview: 0 });
    await followEvents(d.store, d.repo.upkeep());
    expect((await claim(d))?.card?.reimbursements).toEqual([{ label: 'Sam in dollars', cents: 1_000, currency: 'EUR', date: '2026-07-04' }]);
    const dollars = await claim(d, eventTxId(E, 'tx-dollars', '1100#0', HOME));
    expect(dollars?.card?.reimbursements).toEqual([expect.objectContaining({ cents: -1_100, currency: 'USD', date: '2026-07-01' })]);
  });

  it('carries no account number and no id of a row of the space, only the ids of its own pictures', async () => {
    const d = await device();
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    const text = JSON.stringify((await claim(d))?.card);
    for (const secret of ['0123456789', '4111', 'NL00', 'acct-joint', 'acct-loan', 'cat-picnic', 'rc-boat', 'rf-photo', 'rf-invoice', BOAT, 'tx-refund', FEED, HOME]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain(PICTURE);
  });

  it('a card with an account number in a note is written once, then left alone — also as the server stores it', async () => {
    const d = await device();
    await fileTheBoat(d);
    expect(await followEvents(d.store, d.repo.upkeep())).toBeGreaterThan(0);
    const queued = (await d.store.outboxAll()).length;
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(0);

    // the server sends the claim back as it keeps it: masked the same way, so the device has nothing to write
    const stored = await claim(d);
    const server = new Repo(d.store, new HlcClock('server', undefined, () => time.now + 3_600_000), { trackOutbox: false });
    await server.applyRemoteOps([{ opId: 'server-echo', spaceId: SCOPE, entity: 'eventTx', entityId: CLAIM, fields: { card: JSON.parse(JSON.stringify(stored?.card)) }, hlc: new HlcClock('server', undefined, () => time.now + 3_600_000).now() }]);
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(0);
    expect(await d.store.outboxAll()).toHaveLength(queued);
    expect(sameCard(stored?.card, (await claim(d))?.card as never)).toBe(true);
  });

  it('copies the receipt’s picture into the event once, never its invoice, and reads the picture again on no later pass', async () => {
    const d = await device();
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    expect(await d.store.get('eventFile', PICTURE)).toMatchObject({ deleted: 0, spaceId: SCOPE, eventId: E, claimId: CLAIM, dataUrl: PHOTO });
    const files = await d.store.bySpace('eventFile', SCOPE);
    expect(files.map((file) => file.dataUrl)).toEqual([PHOTO]);

    const reads = vi.spyOn(d.store, 'get');
    tick();
    await writeTxTransform(d.repo, view(HOME), { notes: 'Two hours on the lake' });
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(1);
    expect((await claim(d))?.card).toMatchObject({ notes: 'Two hours on the lake' });
    expect(reads.mock.calls.some(([entity]) => entity === 'receiptFile' || entity === 'eventFile')).toBe(false);
    expect(await d.store.bySpace('eventFile', SCOPE)).toHaveLength(1);
  });

  it('a picture taken off the receipt leaves the card and ends in the event, emptied on this device', async () => {
    const d = await device();
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    tick();
    await d.repo.upsert('receipt', HOME, 'rc-boat', { imageId: null as never });
    await followEvents(d.store, d.repo.upkeep());
    expect((await claim(d))?.card).not.toHaveProperty('receipts.0.fileIds');
    const file = await d.store.get('eventFile', PICTURE);
    expect(file?.deleted).toBe(1);
    expect(file).not.toHaveProperty('dataUrl');
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(0);
  });

  it('#797: a figure the receipt does not state stays out of the card, never a 0, and a worked-out one keeps its mark', async () => {
    const d = await device();
    tick();
    await d.repo.upsert('receipt', HOME, 'rc-boat', {
      totalCents: 4_200,
      totalSure: 'est',
      items: [{ name: 'Boat hour', qty: 2, totalCents: 4_000, sure: 'est' }, { name: 'Life vest', totalCents: null }],
    });
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    expect((await claim(d))?.card).toMatchObject({
      receipts: [{ totalCents: 4_200, totalSure: 'est', items: [{ name: 'Boat hour', qty: 2, cents: 4_000, sure: 'est' }, { name: 'Life vest' }] }],
    });
    expect((await claim(d))?.card).not.toHaveProperty('receipts.0.items.1.cents');

    tick();
    await d.repo.upsert('receipt', HOME, 'rc-boat', { totalCents: null, totalSure: null as never });
    await followEvents(d.store, d.repo.upkeep());
    expect((await claim(d))?.card).not.toHaveProperty('receipts.0.totalCents');
    expect((await claim(d))?.card).not.toHaveProperty('receipts.0.totalSure');
  });

  it('back in one space, the event’s claims keep no card and no pictures; shared again, both come back', async () => {
    const d = await device();
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    tick();
    await d.repo.remove('eventSpace', SCOPE, eventSpaceId(E, FAMILY));
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(2);
    expect((await claim(d))?.card).toBeNull();
    expect(await d.store.get('eventFile', PICTURE)).toMatchObject({ deleted: 1 });
    expect(await d.store.get('eventFile', PICTURE)).not.toHaveProperty('dataUrl');
    expect(await followEvents(d.store, d.repo.upkeep())).toBe(0);

    tick();
    await shareEvent(d.repo, E, FAMILY);
    await followEvents(d.store, d.repo.upkeep());
    expect((await claim(d))?.card).toMatchObject({ account: 'Shared checking' });
    expect(await d.store.get('eventFile', PICTURE)).toMatchObject({ deleted: 0, dataUrl: PHOTO });
  });

  it('a split payment shows its parts, the one in the event marked, a built-in category by its key; a loan by its name', async () => {
    const d = await device();
    tick();
    await writeTxTransform(d.repo, view(HOME), {
      splits: [
        { id: 'p1', catId: 'restaurants', amountCents: 3_000, label: 'Lunch on the boat', eventId: E },
        { id: 'p2', catId: 'cat-picnic', amountCents: 1_200 },
      ],
    });
    await d.repo.upsert('transaction', HOME, 'tx-loan', {
      accountId: 'acct-cash', date: '2026-07-02', amountCents: -25_000, currency: 'EUR', merchant: 'Loan instalment', catId: 'loanRepayment', linkedAccountId: 'acct-loan', eventId: E, needsReview: 0,
    });
    await followEvents(d.store, d.repo.upkeep());
    const part = (await claim(d, eventTxId(E, BOAT, '3000#0', HOME)))?.card as Record<string, unknown>;
    expect(part.category).toMatchObject({ nameKey: 'cat.restaurants', icon: 'room-service-outline' });
    expect(part.parts).toEqual([
      expect.objectContaining({ absCents: 3_000, note: 'Lunch on the boat', inEvent: true, category: expect.objectContaining({ nameKey: 'cat.restaurants' }) }),
      expect.objectContaining({ absCents: 1_200, inEvent: false, category: expect.objectContaining({ name: 'Picnics' }) }),
    ]);
    const loan = (await claim(d, eventTxId(E, 'tx-loan', '25000#0', HOME)))?.card as Record<string, unknown>;
    expect(loan.loan).toEqual({ name: 'Car loan', cents: 25_000 });
    expect(loan).not.toHaveProperty('counterparty');
  });

  it('a reader of the space writes no card, however the payment changes', async () => {
    const d = await device();
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    const reader = new Repo(d.store, new HlcClock('reader', undefined, () => time.now), { trackOutbox: true, readOnly: (id) => id === HOME || id === FAMILY });
    const before = (await d.store.outboxAll()).length;
    tick();
    await writeTxTransform(new Repo(d.store, new HlcClock('elsewhere', undefined, () => time.now), { trackOutbox: false }), view(HOME), { notes: 'Changed on another device' });
    expect(await followEvents(d.store, reader.upkeep())).toBe(0);
    expect(await d.store.outboxAll()).toHaveLength(before);
  });
});

describe('what an ended claim held leaves the device', () => {
  it('a claim and its picture another device ended keep only the ids, once the device strips them; the ids stay matched', async () => {
    const d = await device();
    await fileTheBoat(d);
    await followEvents(d.store, d.repo.upkeep());
    const ended = new HlcClock('family-phone', undefined, () => time.now + 3_600_000);
    await d.repo.applyRemoteOps([
      { opId: 'end-file', spaceId: SCOPE, entity: 'eventFile', entityId: PICTURE, fields: {}, hlc: ended.now(), deleted: true },
      { opId: 'end-claim', spaceId: SCOPE, entity: 'eventTx', entityId: CLAIM, fields: {}, hlc: ended.now(), deleted: true },
    ]);
    expect((await claim(d))?.card).toBeTruthy();

    expect(await stripGone(d.store)).toBe(2);
    const row = (await claim(d)) as unknown as Record<string, unknown>;
    expect(Object.keys(row).sort((a, b) => a.localeCompare(b))).toEqual(['at', 'claimSpaceId', 'deleted', 'eventId', 'fieldVersions', 'home', 'id', 'key', 'spaceId', 'txId']);
    expect(row.deleted).toBe(1);
    expect(Object.keys((await d.store.get('eventFile', PICTURE)) ?? {}).sort((a, b) => a.localeCompare(b))).toEqual(['claimId', 'deleted', 'eventId', 'fieldVersions', 'id', 'spaceId']);
    expect(await stripGone(d.store)).toBe(0);

    // a stale copy of the card arriving later loses to the stamps that stayed
    await d.repo.applyRemoteOps([{ opId: 'stale', spaceId: SCOPE, entity: 'eventTx', entityId: CLAIM, fields: { card: { notes: 'old' } }, hlc: new HlcClock('old', undefined, () => Date.UTC(2026, 5, 2)).now() }]);
    expect(await claim(d)).not.toHaveProperty('card');
  });
});
