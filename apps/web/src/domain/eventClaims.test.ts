import { describe, expect, it } from 'vitest';
import type { EventSpaceRow, EventTxRow } from '@/db/types';
import { encodeHlc } from '@/sync/hlc';
import { DELETED_FIELD } from '@/sync/merge';
import {
  acceptClaims,
  heldElsewhere,
  maskAccountNumbers,
  planFollow,
  stampTime,
  unitRefsIn,
  unitsOf,
  wholeEvent,
  withUnitEvent,
  withoutEvent,
} from './eventClaims';
import type { ClaimFacts, FollowInput, FollowUnit } from './eventClaims';
import { eventScopeId, eventSpaceId, eventTxId } from './eventIds';
import { NO_RATES, datedBook } from '@/test/rateBooks';

const E = 'ev-lake';
const SCOPE = eventScopeId(E);
const at = (minute: number, device = 'd') => encodeHlc({ wallMs: Date.UTC(2026, 6, 1, 10, minute), counter: 0, deviceId: device });

function claim(space: string, txId: string, key: string, minute: number, over: Partial<EventTxRow> = {}): EventTxRow {
  const absCents = Number(key.split('#')[0]);
  const stamp = at(minute, space);
  return {
    id: eventTxId(E, txId, key, space),
    spaceId: SCOPE,
    eventId: E,
    txId,
    key,
    claimSpaceId: space,
    home: 'feed-joint',
    txAbsCents: 10_000,
    absCents,
    at: stampTime(stamp),
    title: 'Boat rental',
    date: '2026-07-01',
    amountCents: -absCents,
    currency: 'EUR',
    txType: 'expense',
    spentCents: absCents,
    receivedCents: 0,
    deleted: 0,
    fieldVersions: { eventId: stamp, at: stamp, title: stamp },
    ...over,
  };
}

const ended = (row: EventTxRow, minute: number): EventTxRow => ({ ...row, deleted: 1, fieldVersions: { ...row.fieldVersions, [DELETED_FIELD]: at(minute, 'end') } });

function link(space: string, minute = 0, name = space): EventSpaceRow {
  return { id: eventSpaceId(E, space), spaceId: SCOPE, eventId: E, linkedSpaceId: space, spaceName: name, deleted: 0, fieldVersions: { linkedSpaceId: at(minute, 'link'), spaceName: at(minute, 'link') } };
}

const facts = (txId: string, absCents: number): ClaimFacts => ({
  txId, home: 'feed-joint', txAbsCents: 10_000, absCents, title: 'Boat rental', date: '2026-07-01', amountCents: -absCents, currency: 'EUR', txType: 'expense', spentCents: absCents, receivedCents: 0,
});

const unit = (key: string, eventId: string | undefined, minute: number | undefined, txId = 'tx-boat'): FollowUnit => ({
  key, absCents: Number(key.split('#')[0]), txId, ...(eventId === undefined ? {} : { eventId }), ...(minute === undefined ? {} : { stamp: at(minute, 'own') }), facts: facts(txId, Number(key.split('#')[0])),
});

const input = (over: Partial<FollowInput>): FollowInput => ({ spaceId: 'home', spaceName: 'home', eventId: E, units: [], claims: [], links: [link('home'), link('family')], mayEnd: () => true, ...over });
function kindOf(write: ReturnType<typeof planFollow>[number]): string {
  if (write.kind === 'publish' || write.kind === 'end') return `${write.kind}:${write.claimId}`;
  if (write.kind === 'unit') return `unit:${write.txId}:${write.key}:${write.eventId}`;
  return write.kind;
}
const kinds = (writes: ReturnType<typeof planFollow>) => writes.map(kindOf);

describe('units: what can be attached', () => {
  it('an unsplit payment is one unit of its whole amount; a split payment is its parts, numbered among the parts of the same amount', () => {
    expect(unitsOf({ currency: 'EUR', amountCents: -10_000, eventId: E })).toEqual([{ key: '10000#0', absCents: 10_000, eventId: E }]);
    const split = { currency: 'EUR', amountCents: -10_000, eventId: '', splits: [
      { id: 'a', catId: 'restaurants', amountCents: 3_000, eventId: E },
      { id: 'b', catId: 'groceries', amountCents: 4_000 },
      { id: 'c', catId: 'transport', amountCents: 3_000 },
      { id: 'r', catId: 'reimbursed', amountCents: 500 },
    ] };
    expect(unitsOf(split)).toEqual([
      { key: '3000#0', absCents: 3_000, partIndex: 0, eventId: E },
      { key: '4000#0', absCents: 4_000, partIndex: 1 },
      { key: '3000#1', absCents: 3_000, partIndex: 2 },
    ]);
  });

  it('attaching and detaching write only the unit: a part its own event, an unsplit payment its event or none', () => {
    expect(withUnitEvent({ currency: 'EUR', amountCents: -10_000 }, '10000#0', E)).toEqual({ eventId: E });
    expect(withUnitEvent({ currency: 'EUR', amountCents: -10_000, eventId: E }, '10000#0', null)).toEqual({ eventId: '' });
    const split = { currency: 'EUR', amountCents: -10_000, splits: [{ id: 'a', catId: 'restaurants', amountCents: 6_000 }, { id: 'b', catId: 'groceries', amountCents: 4_000, eventId: E }] };
    expect(withUnitEvent(split, '6000#0', E).splits?.map((part) => part.eventId)).toEqual([E, E]);
    expect(withUnitEvent(split, '4000#0', null).splits?.map((part) => part.eventId)).toEqual([undefined, undefined]);
    // a part that takes the payment's event says "none" of its own
    expect(withUnitEvent({ ...split, eventId: E }, '6000#0', null).splits?.map((part) => part.eventId)).toEqual(['', E]);
    expect(withUnitEvent(split, '9999#0', E)).toEqual({});
    expect(withoutEvent({ eventId: E }, E)).toEqual({ eventId: '' });
    expect(withoutEvent({ splits: split.splits }, E)?.splits?.map((part) => part.eventId)).toEqual([undefined, undefined]);
    expect(withoutEvent({ eventId: 'other' }, E)).toBeNull();
  });

  it('the units a space holds in an event', () => {
    const txs = [
      { id: 't1', deleted: 0 as const, currency: 'EUR', amountCents: -500, eventId: E },
      { id: 't2', deleted: 0 as const, currency: 'EUR', amountCents: -500, eventId: 'other' },
      { id: 't3', deleted: 1 as const, currency: 'EUR', amountCents: -500, eventId: E },
    ];
    expect([...unitRefsIn(txs, E)]).toEqual(['t1|500#0']);
  });

  it('a unit’s key holds its amount in hundredths of the major unit, whatever the decimals of its currency', () => {
    // two decimals: the keys are what they always were
    expect(unitsOf({ amountCents: -10_000, currency: 'EUR' })[0].key).toBe('10000#0');
    expect(unitsOf({ amountCents: 1_250, currency: 'GBP' })[0].key).toBe('1250#0');
    const usd = { amountCents: -6_000, currency: 'USD', splits: [{ id: 'a', catId: 'restaurants', amountCents: 3_000 }, { id: 'b', catId: 'groceries', amountCents: 3_000 }] };
    expect(unitsOf(usd).map((one) => one.key)).toEqual(['3000#0', '3000#1']);
    // 1234 yen: the key its claims were made of when yen were kept in hundredths
    expect(unitsOf({ amountCents: -1_234, currency: 'JPY', eventId: E })).toEqual([{ key: '123400#0', absCents: 1_234, eventId: E }]);
    expect(withUnitEvent({ amountCents: -1_234, currency: 'JPY' }, '123400#0', E)).toEqual({ eventId: E });
    // 1.234 dinar
    expect(unitsOf({ amountCents: -1_234, currency: 'KWD' })).toEqual([{ key: '123#0', absCents: 1_234 }]);
  });

  it('parts that differ only in the third decimal share the key’s amount and are told apart by the count', () => {
    const tx = { amountCents: -2_465, currency: 'KWD', splits: [{ id: 'a', catId: 'restaurants', amountCents: 1_231 }, { id: 'b', catId: 'groceries', amountCents: 1_234 }] };
    expect(unitsOf(tx)).toEqual([
      { key: '123#0', absCents: 1_231, partIndex: 0 },
      { key: '123#1', absCents: 1_234, partIndex: 1 },
    ]);
    expect(withUnitEvent(tx, '123#1', E).splits?.map((part) => part.eventId)).toEqual([undefined, E]);
  });
});

describe('which claims count: the first attach wins', () => {
  it('the same unit claimed by two spaces is one unit, its first claim leading', () => {
    const accepted = acceptClaims([claim('family', 'tx-boat', '10000#0', 5), claim('home', 'tx-boat', '10000#0', 2)], 10_000);
    expect(accepted).toHaveLength(1);
    expect(accepted[0].claims.map((one) => one.claimSpaceId)).toEqual(['home', 'family']);
  });

  it('a different split attached later no longer fits and has lost; a part that still fits counts', () => {
    const accepted = acceptClaims([claim('home', 'tx-boat', '6000#0', 1), claim('family', 'tx-boat', '10000#0', 2), claim('home', 'tx-boat', '4000#0', 3)], 10_000);
    expect(accepted.map((group) => group.key)).toEqual(['6000#0', '4000#0']);
  });

  it('two attaches in the same millisecond are ordered by id, the same way on every device', () => {
    const one = claim('home', 'tx-boat', '10000#0', 1);
    const two = claim('family', 'tx-boat', '6000#0', 1);
    const expected = [one, two].sort((a, b) => a.id.localeCompare(b.id))[0].key;
    expect(acceptClaims([one, two], 10_000).map((group) => group.key)).toEqual([expected]);
    expect(acceptClaims([two, one], 10_000).map((group) => group.key)).toEqual([expected]);
  });
});

describe('the follow plan of one space in one shared event', () => {
  it('an event in one space writes nothing, whatever its payments', () => {
    expect(planFollow(input({ links: [link('home')], units: [unit('10000#0', E, 1)] }))).toEqual([]);
  });

  it('P1: a unit in the event without a claim publishes the whole claim, its attach time that of the stored value', () => {
    const writes = planFollow(input({ units: [unit('10000#0', E, 7)] }));
    expect(kinds(writes)).toEqual([`publish:${eventTxId(E, 'tx-boat', '10000#0', 'home')}`]);
    const publish = writes[0] as Extract<(typeof writes)[number], { kind: 'publish' }>;
    expect(publish.fields).toMatchObject({ eventId: E, txId: 'tx-boat', key: '10000#0', claimSpaceId: 'home', home: 'feed-joint', at: '2026-07-01T10:07:00.000Z', title: 'Boat rental', spentCents: 10_000 });
    expect(publish.after).toEqual([at(7, 'own')]);
  });

  it('P2: attached again after the claim ended brings the whole claim back; ended after the attach, the space lets go too', () => {
    const mine = ended(claim('home', 'tx-boat', '10000#0', 1), 5);
    const revived = planFollow(input({ units: [unit('10000#0', E, 9)], claims: [mine] }));
    expect(kinds(revived)).toEqual([`publish:${mine.id}`]);
    expect((revived[0] as { fields: { title: string } }).fields.title).toBe('Boat rental');
    expect((revived[0] as { after: string[] }).after).toContain(at(5, 'end'));

    const followed = planFollow(input({ units: [unit('10000#0', E, 3)], claims: [mine] }));
    expect(kinds(followed)).toEqual(['unit:tx-boat:10000#0:null']);
  });

  it('P2: a claim ended by the space leaving the event, before it was linked again, is no detach', () => {
    const mine = ended(claim('home', 'tx-boat', '10000#0', 1), 5);
    const writes = planFollow(input({ units: [unit('10000#0', E, 3)], claims: [mine], links: [link('home', 8), link('family')] }));
    expect(kinds(writes)).toEqual([`publish:${mine.id}`]);
  });

  it('P3: another space has the same unit in the event and this one has it in none: it is adopted, its claim whole', () => {
    const theirs = claim('family', 'tx-boat', '10000#0', 4);
    const writes = planFollow(input({ units: [unit('10000#0', undefined, 2)], claims: [theirs] }));
    expect(kinds(writes)).toEqual([`unit:tx-boat:10000#0:${E}`, `publish:${eventTxId(E, 'tx-boat', '10000#0', 'home')}`]);
    expect((writes[1] as { fields: { at: string } }).fields.at).toBe(stampTime(at(4, 'family')));
  });

  it('P3: this space let go after the other attached: the other space’s claim ends, where this writer may end it', () => {
    const theirs = claim('family', 'tx-boat', '10000#0', 2);
    const mine = ended(claim('home', 'tx-boat', '10000#0', 1), 6);
    expect(kinds(planFollow(input({ units: [unit('10000#0', undefined, 6)], claims: [theirs, mine] })))).toEqual([`end:${theirs.id}`]);
    // where the server would refuse the end, nothing is written: no end, and no adopt either
    expect(planFollow(input({ units: [unit('10000#0', undefined, 6)], claims: [theirs, mine], mayEnd: () => false }))).toEqual([]);
  });

  it('P3: never into a unit that is in another event, and never a different split', () => {
    const theirs = claim('family', 'tx-boat', '10000#0', 4);
    expect(planFollow(input({ units: [unit('10000#0', 'ev-other', 2)], claims: [theirs] }))).toEqual([]);
    const split = [unit('6000#0', undefined, 2), unit('4000#0', undefined, 2)];
    expect(planFollow(input({ units: split, claims: [theirs] }))).toEqual([]);
  });

  it('P4: a claim no unit in the event backs ends — detached, split anew or out of view', () => {
    const mine = claim('home', 'tx-boat', '10000#0', 1);
    expect(kinds(planFollow(input({ units: [unit('10000#0', 'ev-other', 3)], claims: [mine] })))).toEqual([`end:${mine.id}`]);
    expect(kinds(planFollow(input({ units: [unit('6000#0', undefined, 3), unit('4000#0', undefined, 3)], claims: [mine] })))).toEqual([`end:${mine.id}`]);
    expect(kinds(planFollow(input({ units: [], claims: [mine] })))).toEqual([`end:${mine.id}`]);
  });

  it('P5: a claim another space’s earlier, different split leaves no room for: the unit goes, the claim ends, a line says why', () => {
    const theirs = claim('family', 'tx-boat', '6000#0', 1);
    const mine = claim('home', 'tx-boat', '10000#0', 3);
    const writes = planFollow(input({ units: [unit('10000#0', E, 3)], claims: [theirs, mine] }));
    expect(kinds(writes)).toEqual(['unit:tx-boat:10000#0:null', `end:${mine.id}`, 'lost']);
    expect(writes[2]).toMatchObject({ kind: 'lost', txId: 'tx-boat', title: 'Boat rental' });
    // a unit attached later than the other split's claim never publishes one
    expect(kinds(planFollow(input({ units: [unit('10000#0', E, 3)], claims: [theirs] })))).toEqual(['unit:tx-boat:10000#0:null', 'lost']);
    // attached first, it is the other split that loses
    expect(kinds(planFollow(input({ units: [unit('10000#0', E, 0)], claims: [theirs] })))).toEqual([`publish:${mine.id}`]);
  });

  it('a split anew does not lose against its own claim from before', () => {
    const before = claim('home', 'tx-boat', '10000#0', 1);
    const writes = planFollow(input({ units: [unit('6000#0', E, 4), unit('4000#0', E, 4)], claims: [before] }));
    expect(kinds(writes)).toEqual([`publish:${eventTxId(E, 'tx-boat', '6000#0', 'home')}`, `publish:${eventTxId(E, 'tx-boat', '4000#0', 'home')}`, `end:${before.id}`]);
  });

  it('P7: the link carries the space’s name as it is now', () => {
    const writes = planFollow(input({ spaceName: 'Home sweet home' }));
    expect(writes).toEqual([{ kind: 'name', linkId: eventSpaceId(E, 'home'), name: 'Home sweet home', after: [at(0, 'link')] }]);
  });

  it('a settled state plans nothing', () => {
    const mine = claim('home', 'tx-boat', '10000#0', 1);
    const theirs = claim('family', 'tx-boat', '10000#0', 2);
    expect(planFollow(input({ units: [unit('10000#0', E, 1)], claims: [mine, theirs] }))).toEqual([]);
  });

  it('a claim of 1234 yen made when its key was 123400 still backs its unit: nothing is ended or written anew', () => {
    const yen = { absCents: 1_234, txAbsCents: 1_234, amountCents: -1_234, spentCents: 1_234, currency: 'JPY' };
    const units = unitsOf({ amountCents: -1_234, currency: 'JPY', eventId: E }).map((one): FollowUnit => ({
      ...one, txId: 'tx-ramen', stamp: at(1, 'own'), facts: { ...facts('tx-ramen', one.absCents), ...yen },
    }));
    const mine = claim('home', 'tx-ramen', '123400#0', 1, yen);
    const theirs = claim('family', 'tx-ramen', '123400#0', 2, yen);
    expect(planFollow(input({ units, claims: [mine, theirs] }))).toEqual([]);
  });
});

describe('P6: the card and the pictures of a claim this space keeps', () => {
  const card = { account: 'Joint', notes: 'Two hours', receipts: [{ merchant: 'Lake kiosk', fileIds: ['file-a'] }] };
  const carded = (over: Partial<FollowUnit> = {}): FollowUnit => ({ ...unit('10000#0', E, 1), card, pictures: [{ fileId: 'file-a', sourceId: 'photo-a' }], cardStamp: at(9, 'note'), ...over });
  const file = (id: string, deleted: 0 | 1 = 0) => ({ id, spaceId: SCOPE, eventId: E, claimId: eventTxId(E, 'tx-boat', '10000#0', 'home'), dataUrl: 'data:image/jpeg;base64,AA==', deleted, fieldVersions: { dataUrl: at(2, 'file') } });

  it('a new claim carries its card, and its pictures follow it', () => {
    const writes = planFollow(input({ units: [carded()] }));
    expect(writes.map((write) => write.kind)).toEqual(['publish', 'file']);
    expect(writes[0]).toMatchObject({ kind: 'publish', fields: { card } });
    expect(writes[1]).toMatchObject({ kind: 'file', fileId: 'file-a', sourceId: 'photo-a' });
  });

  it('a card that holds the same, in any order of its fields, is not written; one that differs is, behind what it was made of', () => {
    const mine = claim('home', 'tx-boat', '10000#0', 1, { card: { receipts: [{ fileIds: ['file-a'], merchant: 'Lake kiosk' }], notes: 'Two hours', account: 'Joint' } });
    expect(planFollow(input({ units: [carded()], claims: [mine] }))).toEqual([]);
    const writes = planFollow(input({ units: [carded({ card: { ...card, notes: 'Three hours' } })], claims: [mine] }));
    expect(writes).toEqual([{ kind: 'card', claimId: mine.id, card: { ...card, notes: 'Three hours' }, after: [at(1, 'home'), at(1, 'home'), at(1, 'home'), at(9, 'note')] }]);
  });

  it('a picture the stored card names is taken to be there; checked, a missing one is copied and one no longer named ends', () => {
    const mine = claim('home', 'tx-boat', '10000#0', 1, { card });
    expect(planFollow(input({ units: [carded()], claims: [mine] }))).toEqual([]);
    expect(planFollow(input({ units: [carded()], claims: [mine], checkFiles: true })).map((write) => write.kind)).toEqual(['file']);
    expect(planFollow(input({ units: [carded()], claims: [mine], checkFiles: true, files: new Map([['file-a', file('file-a')]]) }))).toEqual([]);
    const without = carded({ card: { ...card, receipts: [{ merchant: 'Lake kiosk' }] }, pictures: [] });
    const writes = planFollow(input({ units: [without], claims: [mine], files: new Map([['file-a', file('file-a')]]) }));
    expect(writes.map((write) => write.kind)).toEqual(['card', 'fileEnd']);
  });

  it('a claim that ends takes no card, and an unshared event plans none', () => {
    const mine = claim('home', 'tx-boat', '10000#0', 1, { card });
    expect(planFollow(input({ units: [carded({ eventId: undefined, card: { notes: 'new' } })], claims: [mine] })).map((write) => write.kind)).toEqual(['end']);
    expect(planFollow(input({ units: [carded({ card: { notes: 'new' } })], claims: [mine], links: [link('home')] }))).toEqual([]);
  });
});

describe('the event from one space', () => {
  const own = { spentCents: 2_500, receivedCents: 0, netCents: 2_500 };

  it('#804: another space’s payment in another currency counts at the rate of its own day, marked; with no rate it is listed and not counted', () => {
    const pounds = claim('family', 'tx-pub', '1200#0', 3, { txAbsCents: 1_200, currency: 'GBP', date: '2026-07-02' });
    const book = datedBook({ '2026-07-01': { GBP: 0.8 }, '2026-07-20': { GBP: 0.5 } });
    const counted = wholeEvent(own, new Set(), [pounds], 'home', { currency: 'EUR', book });
    expect(counted.totals).toEqual({ spentCents: 4_000, receivedCents: 0, netCents: 4_000 });
    expect([counted.estimated, counted.uncounted, counted.others[0].counted]).toEqual([true, 0, true]);
    expect(counted.fromSpaces).toEqual([{ spaceId: 'family', spentCents: 1_500 }]);
    const without = wholeEvent(own, new Set(), [pounds], 'home', { currency: 'EUR', book: NO_RATES });
    expect([without.totals.spentCents, without.estimated, without.uncounted]).toEqual([2_500, false, 1]);
  });

  it('a payment both spaces hold counts once, this space’s own; another space’s counts beside it; another currency is listed and not counted', () => {
    const shared = claim('family', 'tx-boat', '10000#0', 1);
    const theirs = claim('family', 'tx-fuel', '4000#0', 2, { txAbsCents: 4_000, date: '2026-07-03' });
    const pounds = claim('family', 'tx-pub', '1200#0', 3, { txAbsCents: 1_200, currency: 'GBP', date: '2026-07-02' });
    const whole = wholeEvent(own, new Set(['tx-boat|10000#0']), [shared, theirs, pounds, ended(claim('family', 'tx-gone', '900#0', 1, { txAbsCents: 900 }), 2)], 'home', { currency: 'EUR', book: NO_RATES });
    expect(whole.others.map((other) => [other.claim.txId, other.counted])).toEqual([['tx-fuel', true], ['tx-pub', false]]);
    expect(whole.totals).toEqual({ spentCents: 6_500, receivedCents: 0, netCents: 6_500 });
    expect(whole.uncounted).toBe(1);
    expect(whole.fromSpaces).toEqual([{ spaceId: 'family', spentCents: 4_000 }]);
    expect(wholeEvent(own, new Set(), undefined, 'home', { currency: 'EUR', book: NO_RATES }).totals).toEqual(own);
  });

  it('a unit another space’s different split leaves no room for says which space holds it; the same split or room enough does not', () => {
    const theirs = [claim('family', 'tx-boat', '6000#0', 1)];
    expect(heldElsewhere(theirs, 'home', 'tx-boat', { key: '10000#0', absCents: 10_000 }, 10_000)?.claimSpaceId).toBe('family');
    expect(heldElsewhere(theirs, 'home', 'tx-boat', { key: '5000#0', absCents: 5_000 }, 10_000)?.claimSpaceId).toBe('family');
    expect(heldElsewhere(theirs, 'home', 'tx-boat', { key: '6000#0', absCents: 6_000 }, 10_000)).toBeUndefined();
    expect(heldElsewhere(theirs, 'home', 'tx-boat', { key: '4000#0', absCents: 4_000 }, 10_000)).toBeUndefined();
    expect(heldElsewhere(theirs, 'home', 'tx-other', { key: '10000#0', absCents: 10_000 }, 10_000)).toBeUndefined();
  });
});

describe('account numbers are masked as the server masks them', () => {
  it.each([
    ['Transfer NL00TEST0123456789 to savings', 'Transfer •••• to savings'],
    ['NL00 TEST 0123 4567 89', '••••'],
    ['iban:nl00test0123456789.', 'iban:••••.'],
    ['Paid with 4111 1111 1111 1111', 'Paid with ••••'],
    ['Ref 1234-5678-9012-3456', 'Ref ••••'],
    ['Account 1234567890123', 'Account ••••'],
    ['AB12 near main hall', 'AB12 near main hall'],
    ['Table 12 on 2026-12-11, call 0612345678', 'Table 12 on 2026-12-11, call 0612345678'],
    ['Groceries', 'Groceries'],
  ])('%s', (text, shown) => {
    expect(maskAccountNumbers(text)).toBe(shown);
  });
});
