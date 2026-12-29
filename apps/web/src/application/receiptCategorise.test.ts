// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import type { LineCat, ReceiptItem, ReceiptRow } from '@/db/types';
import { receiptLinkId } from '@/domain/feedIds';
import { HAND_TRIES, lineMark } from '@/domain/receiptLineCats';
import { DEMO_SCANS_FEED_ID, DEMO_STORE_FEED_ID, demoReceiptFeedId } from './storeFeed';
import { CALL_LINES, KNOWN_WAIT_MS, PASS_RECEIPTS, READ_KEPT_MS, categoriseReceipts, handedOverOnOrAfter, myOwnReceipts, passReceipts } from './receiptCategorise';
import type { AskLines, LineResult, LinesReply, PassOptions } from './receiptCategorise';

const AH = demoReceiptFeedId('conn-ah');
/** a feed somebody else owns that this identity only reads */
const THEIRS = 'feed-theirs';
const SPACE = 'demo_space';
const NOW = '2026-12-10T09:00:00.000Z';

let store: DexieBackend;
let repo: Repo;
/** the seed writes where the owner of each feed would */
let seed: Repo;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  // the feeds a pass looks at are this identity's own: the demo's are known without a server
  localStorage.setItem('munni_session', JSON.stringify({ kind: 'demo' }));
  store = new DexieBackend(new MunniDB(`munni_categorise_${Math.random().toString(36).slice(2)}`));
  // one clock, as on a device: the date stands still here, and a later write must still sort after an earlier one
  const clock = new HlcClock('categorise');
  repo = new Repo(store, clock, { trackOutbox: false, readOnly: (spaceId) => spaceId === THEIRS });
  seed = new Repo(store, clock, { trackOutbox: false });
  await seed.upsert('storeConn', DEMO_STORE_FEED_ID, 'conn-ah', { store: 'ah', displayName: 'Albert Heijn', connectedAt: '2026-11-01', status: 'ok' });
});

afterEach(async () => {
  vi.useRealTimers();
  await store.destroy();
  localStorage.removeItem('munni_session');
});

async function receipt(feed: string, id: string, items: ReceiptItem[], extra: Partial<ReceiptRow> = {}): Promise<ReceiptRow> {
  await seed.upsert('receipt', feed, id, { source: 'ah', date: '2026-11-02', totalCents: 1000, merchant: 'Albert Heijn', items, ...extra });
  return (await store.get('receipt', id))!;
}

const stored = async (id: string): Promise<ReceiptRow> => (await store.get('receipt', id))!;
const result = (line: number, over: Partial<LineResult> = {}): LineResult => ({ line, result: 'cat', key: null, offLines: null, offReceipt: false, cached: false, ...over });
const reply = (lines: LineResult[], over: Partial<LinesReply> = {}): LinesReply => ({ state: 'ok', catalog: 'c1', lines, more: false, until: null, spent: false, ...over });
/** a reader that answers every asked line with `answer(line)` */
const answering = (answer: (line: number) => Partial<LineResult>) => vi.fn<AskLines>(async (_space, _id, lines) => reply(lines.map((line) => result(line, answer(line)))));
const byHand: PassOptions = { version: 'c1', auto: false, ai: () => true };
const auto: PassOptions = { ...byHand, auto: true };
const said = (item: ReceiptItem, rest: Omit<LineCat, 'of'>): LineCat => ({ of: lineMark(item), ...rest });

describe('categories for the lines of a receipt', () => {
  it('one call per receipt, for the lines nobody answered; each answer is kept on its line, as the reader said it', async () => {
    const items: ReceiptItem[] = [
      { name: 'KRUIMELVLAAI', totalCents: 1299 },
      { name: 'BONUS VLAAI', totalCents: -100, kind: 'discount' },
      { name: 'POSTZEGELS', totalCents: 1100 },
      { name: 'USB-C KABEL', totalCents: 999 },
      { name: 'KIKKERERWTEN', totalCents: 89 },
    ];
    const known = said(items[4], { s: 'cat', k: 'groceryVegetables', v: 'c1' });
    const row = await receipt(AH, 'r1', items, { lineCats: { '4': known } });
    const ask = vi.fn<AskLines>(async () =>
      reply([
        result(0, { key: 'grocerySnacks' }),
        result(1, { result: 'na', offLines: [0] }),
        result(2, { result: 'none' }),
        result(3, { key: 'electronics', cached: true }),
      ]),
    );

    const outcome = await categoriseReceipts(store, repo, [row], ask, byHand);

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(AH, 'r1', [0, 1, 2, 3], true, expect.any(String));
    expect(outcome).toEqual({ state: 'ok', receipts: 1, more: false });
    expect((await stored('r1')).lineCats).toEqual({
      '0': said(items[0], { s: 'cat', k: 'grocerySnacks', v: 'c1' }),
      '1': said(items[1], { s: 'na', off: [0], v: 'c1' }),
      '2': said(items[2], { s: 'none', v: 'c1' }),
      '3': said(items[3], { s: 'cat', k: 'electronics', v: 'c1', c: 1 }),
      '4': known,
    });
  });

  it('a discount for the whole receipt says so; a line the reply leaves out stays as it was', async () => {
    const items: ReceiptItem[] = [
      { name: 'Melk', totalCents: 129 },
      { name: 'Ledenkorting', totalCents: -50, kind: 'discount' },
    ];
    const row = await receipt(AH, 'r1', items);
    await categoriseReceipts(store, repo, [row], vi.fn<AskLines>(async () => reply([result(1, { result: 'na', offReceipt: true })])), byHand);

    expect((await stored('r1')).lineCats).toEqual({ '1': said(items[1], { s: 'na', off: 'r', v: 'c1' }) });
  });

  it('an answer is said of the line it was asked about: a line the shop rewrote meanwhile reads as not asked', async () => {
    const row = await receipt(AH, 'r1', [{ name: 'Melk', totalCents: 129 }]);
    const ask = vi.fn<AskLines>(async () => {
      await seed.upsert('receipt', AH, 'r1', { items: [{ name: 'Melk', totalCents: 258, qty: 2 }] });
      return reply([result(0, { key: 'groceryDairy' })]);
    });

    await categoriseReceipts(store, repo, [row], ask, byHand);

    expect(await categoriseReceipts(store, repo, [await stored('r1')], answering(() => ({ key: 'groceryDairy' })), byHand)).toMatchObject({ state: 'ok', receipts: 1 });
  });

  it('the list version the server answered against is the one kept', async () => {
    const row = await receipt(AH, 'r1', [{ name: 'Cadeaukaart', totalCents: 1000 }]);
    await categoriseReceipts(store, repo, [row], vi.fn<AskLines>(async () => reply([result(0, { result: 'none' })], { catalog: 'c2' })), byHand);

    expect((await stored('r1')).lineCats?.['0']).toMatchObject({ s: 'none', v: 'c2' });
  });

  it('what has an answer is not asked again: "none fits" waits for another list, a category for its key to leave the list', async () => {
    const items: ReceiptItem[] = [
      { name: 'Cadeaukaart', totalCents: 1000 },
      { name: 'Melk', totalCents: 129 },
    ];
    const row = await receipt(AH, 'r1', items, {
      lineCats: { '0': said(items[0], { s: 'none', v: 'c1' }), '1': said(items[1], { s: 'cat', k: 'groceryDairy', v: 'c1' }) },
    });
    const ask = answering(() => ({ result: 'none' }));

    expect(await categoriseReceipts(store, repo, [row], ask, byHand)).toEqual({ state: 'none', receipts: 0, more: false });
    expect(ask).not.toHaveBeenCalled();

    await categoriseReceipts(store, repo, [row], ask, { ...byHand, version: 'c2', offered: (key) => key !== 'groceryDairy' });
    expect(ask).toHaveBeenCalledWith(AH, 'r1', [0, 1], true, expect.any(String));
  });

  it('an answer that arrives after a person filed the lines leaves their picks and the payment’s categories alone', async () => {
    const items: ReceiptItem[] = [{ name: 'Koffiebonen', totalCents: 1000 }];
    const row = await receipt(AH, 'r1', items, { totalCents: 1000 });
    await seed.upsert('transaction', SPACE, 'pay-1', { accountId: 'a1', date: '2026-11-02', amountCents: -1000, currency: 'EUR', merchant: 'Albert Heijn', catId: 'groceries', cats: [{ catId: 'sweets', amountCents: 1000 }] });
    const picks = { 'pay-1': [{ line: 0, catId: 'sweets', amountCents: 1000 }] };
    await seed.upsert('receiptLink', SPACE, receiptLinkId(SPACE, 'r1'), { receiptId: 'r1', feedSpaceId: AH, txId: 'pay-1', auto: 0, picks });

    await categoriseReceipts(store, repo, [row], answering(() => ({ key: 'coffee' })), byHand);

    expect((await stored('r1')).lineCats?.['0']).toMatchObject({ s: 'cat', k: 'coffee' });
    expect((await store.get('receiptLink', receiptLinkId(SPACE, 'r1')))?.picks).toEqual(picks);
    expect((await store.get('transaction', 'pay-1'))?.cats).toEqual([{ catId: 'sweets', amountCents: 1000 }]);
  });
});

describe('a line the reader gave no valid answer for', () => {
  it('is failed, its tries counted; it waits before it is asked again, and an automatic pass gives up sooner than a person', async () => {
    const items: ReceiptItem[] = [{ name: 'Bean Jar', totalCents: 199 }];
    const row = await receipt(AH, 'r1', items);
    const ask = answering(() => ({ result: 'failed' }));

    await categoriseReceipts(store, repo, [row], ask, byHand);
    expect((await stored('r1')).lineCats?.['0']).toEqual(said(items[0], { s: 'failed', v: 'c1', n: 1, at: NOW }));

    // within the hour nothing is due, then it is
    expect(await categoriseReceipts(store, repo, [await stored('r1')], ask, auto)).toEqual({ state: 'none', receipts: 0, more: false });
    vi.setSystemTime(Date.parse(NOW) + 60 * 60 * 1000);
    await categoriseReceipts(store, repo, [await stored('r1')], ask, auto);
    expect((await stored('r1')).lineCats?.['0']).toMatchObject({ s: 'failed', n: 2 });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('a reader that is unavailable: the lines it names failed count a try, an answer known for a product is kept, and the pass stops there', async () => {
    const items: ReceiptItem[] = [
      { name: 'Melk', totalCents: 129 },
      { name: 'Koffiebonen', totalCents: 999 },
      { name: 'Kaas', totalCents: 450 },
    ];
    const first = await receipt(AH, 'r1', items, { date: '2026-11-01' });
    const second = await receipt(AH, 'r2', [{ name: 'Brood', totalCents: 199 }], { date: '2026-11-02' });
    const ask = vi.fn<AskLines>(async () => reply([result(0, { result: 'failed' }), result(1, { key: 'coffee', cached: true })], { state: 'unavailable' }));

    const outcome = await categoriseReceipts(store, repo, [second, first], ask, byHand);

    expect(outcome).toEqual({ state: 'unavailable', receipts: 1, more: true });
    expect(ask).toHaveBeenCalledTimes(1);
    expect((await stored('r1')).lineCats).toEqual({
      '0': said(items[0], { s: 'failed', v: 'c1', n: 1, at: NOW }),
      '1': said(items[1], { s: 'cat', k: 'coffee', v: 'c1', c: 1 }),
    });
    expect((await stored('r2')).lineCats).toBeUndefined();
  });

  it('at the hard stop the person’s button asks it no more; a new list starts afresh', async () => {
    const items: ReceiptItem[] = [{ name: 'Bean Jar', totalCents: 199 }];
    const row = await receipt(AH, 'r1', items, { lineCats: { '0': said(items[0], { s: 'failed', v: 'c1', n: HAND_TRIES, at: '2026-01-01T00:00:00Z' }) } });
    const ask = answering(() => ({ key: 'groceryCooking' }));

    expect(await categoriseReceipts(store, repo, [row], ask, byHand)).toMatchObject({ state: 'none' });
    expect(await categoriseReceipts(store, repo, [row], ask, { ...byHand, version: 'c2' })).toMatchObject({ state: 'ok', receipts: 1 });
  });
});

describe('a read whose answer got lost', () => {
  const items: ReceiptItem[] = [
    { name: 'Melk', totalCents: 129 },
    { name: 'Brood', totalCents: 199 },
  ];
  const idOf = (ask: { mock: { calls: Parameters<AskLines>[] } }, call: number) => ask.mock.calls[call][4];

  it('is asked again under its own id, also by the automatic pass and after a restart; an answer closes it', async () => {
    const row = await receipt(AH, 'r1', items);
    const ask = vi.fn<AskLines>(async () => null);
    await categoriseReceipts(store, repo, [row], ask, byHand);
    // the device's database is all a restart keeps
    await categoriseReceipts(new DexieBackend(store.db), repo, [row], ask, auto);
    expect(idOf(ask, 0)).toMatch(/^[\da-f-]{36}$/);
    expect(idOf(ask, 1)).toBe(idOf(ask, 0));

    ask.mockImplementation(async (_space, _id, lines) => reply(lines.map((line) => result(line, { result: 'failed' })), { spent: true }));
    await categoriseReceipts(store, repo, [row], ask, byHand);
    expect(idOf(ask, 2)).toBe(idOf(ask, 0));
    // the lines failed and are asked once more: a read of its own
    await categoriseReceipts(store, repo, [await stored('r1')], ask, byHand);
    expect(idOf(ask, 3)).not.toBe(idOf(ask, 0));
  });

  it('another question is another read: other lines, or a line the shop rewrote; a lookup without the reader is none', async () => {
    const row = await receipt(AH, 'r1', items);
    const ask = vi.fn<AskLines>(async () => null);
    await categoriseReceipts(store, repo, [row], ask, byHand);
    const rewritten = await receipt(AH, 'r1', [items[0], { name: 'Brood', totalCents: 249 }]);
    await categoriseReceipts(store, repo, [rewritten], ask, byHand);
    await categoriseReceipts(store, repo, [{ ...rewritten, lineCats: { '0': said(items[0], { s: 'none', v: 'c1' }) } }], ask, byHand);
    expect(new Set([0, 1, 2].map((call) => idOf(ask, call))).size).toBe(3);
    await categoriseReceipts(store, repo, [rewritten], ask, { ...byHand, ai: () => false });
    expect(idOf(ask, 3)).toBeNull();
  });

  it('an id older than the server keeps the outcome is not sent any more', async () => {
    const row = await receipt(AH, 'r1', items);
    const ask = vi.fn<AskLines>(async () => null);
    await categoriseReceipts(store, repo, [row], ask, byHand);
    vi.setSystemTime(Date.parse(NOW) + READ_KEPT_MS);
    await categoriseReceipts(store, repo, [row], ask, byHand);
    expect(idOf(ask, 1)).not.toBe(idOf(ask, 0));
  });
});

describe('a reader that says stop', () => {
  it('writes nothing, says when it is back, and every automatic pass waits for that moment — across restarts', async () => {
    const row = await receipt(AH, 'r1', [{ name: 'Melk', totalCents: 129 }]);
    const until = '2026-12-11T00:00:00Z';
    const ask = vi.fn<AskLines>(async () => reply([], { state: 'limited', until }));

    expect(await categoriseReceipts(store, repo, [row], ask, auto)).toEqual({ state: 'limited', receipts: 0, more: true, until });
    expect((await stored('r1')).lineCats).toBeUndefined();
    expect((await store.metaGet('receiptCats.pausedUntil'))?.value).toBe(until);

    expect(await categoriseReceipts(store, repo, [row], ask, auto)).toEqual({ state: 'limited', receipts: 0, more: true, until });
    expect(ask).toHaveBeenCalledTimes(1);
    // the person's own tap still asks
    await categoriseReceipts(store, repo, [row], ask, byHand);
    expect(ask).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.parse(until) + 1);
    ask.mockImplementation(answering(() => ({ key: 'groceryDairy' })));
    expect(await categoriseReceipts(store, repo, [row], ask, auto)).toMatchObject({ state: 'ok', receipts: 1 });
  });

  it('a month used up says so the same way — and an answer known for a product still comes with it, and is kept', async () => {
    const items: ReceiptItem[] = [
      { name: 'Melk', totalCents: 129 },
      { name: 'USB-C KABEL', totalCents: 999 },
    ];
    const row = await receipt(AH, 'r1', items);
    const until = '2027-01-01T00:00:00Z';
    const ask = vi.fn<AskLines>(async () => reply([result(1, { key: 'electronics', cached: true })], { state: 'capped', until }));

    expect(await categoriseReceipts(store, repo, [row], ask, byHand)).toEqual({ state: 'capped', receipts: 1, more: true, until });
    // the line nobody answered stays unasked: no failure, no try counted
    expect((await stored('r1')).lineCats).toEqual({ '1': said(items[1], { s: 'cat', k: 'electronics', v: 'c1', c: 1 }) });
    expect((await store.metaGet('receiptCats.pausedUntil'))?.value).toBe(until);
  });

  it('no answer at all (offline, the receipt not on the server yet) keeps nothing and is "not available"', async () => {
    const row = await receipt(AH, 'r1', [{ name: 'Melk', totalCents: 129 }]);
    expect(await categoriseReceipts(store, repo, [row], vi.fn<AskLines>(async () => null), byHand)).toEqual({ state: 'unavailable', receipts: 0, more: false });
    expect((await stored('r1')).lineCats).toBeUndefined();
  });
});

describe('a pass', () => {
  it('asks five receipts at most, those the reader may read first, then the oldest; it says when there is more', async () => {
    const rows: ReceiptRow[] = [];
    for (let n = 0; n < PASS_RECEIPTS + 2; n++) rows.push(await receipt(AH, `r${n}`, [{ name: `Product ${n}`, totalCents: 100 }], { date: `2026-11-1${n}` }));
    const ask = answering(() => ({ key: 'groceries' }));
    const readable = new Set(['r6']);

    const outcome = await categoriseReceipts(store, repo, rows, ask, { ...auto, ai: (row) => readable.has(row.id) });

    expect(outcome).toEqual({ state: 'ok', receipts: PASS_RECEIPTS, more: true });
    expect(ask.mock.calls.map(([, id, , ai]) => [id, ai])).toEqual([
      ['r6', true],
      ['r0', false],
      ['r1', false],
      ['r2', false],
      ['r3', false],
    ]);
  });

  it('a long receipt is asked in parts of what one call takes', async () => {
    const items = Array.from({ length: CALL_LINES + 5 }, (_, n) => ({ name: `Product ${n}`, totalCents: 100 }));
    const row = await receipt(AH, 'r-long', items);
    const ask = answering(() => ({ key: 'groceries' }));

    expect(await categoriseReceipts(store, repo, [row], ask, byHand)).toEqual({ state: 'ok', receipts: 1, more: true });
    expect(ask.mock.calls[0][2]).toHaveLength(CALL_LINES);
    expect(Object.keys((await stored('r-long')).lineCats ?? {})).toHaveLength(CALL_LINES);
  });

  it('a lookup without the reader keeps what is known of a product; a line it does not name stays as it was, never failed', async () => {
    const items: ReceiptItem[] = [
      { name: 'Melk', totalCents: 129 },
      { name: 'Cadeaukaart', totalCents: 1000 },
      { name: 'Kaas', totalCents: 450 },
    ];
    const row = await receipt(AH, 'r1', items);
    const ask = vi.fn<AskLines>(async () => reply([result(0, { key: 'groceryDairy', cached: true }), result(1, { result: 'none', cached: true })]));

    expect(await categoriseReceipts(store, repo, [row], ask, { ...auto, ai: () => false })).toEqual({ state: 'ok', receipts: 1, more: false });
    expect(ask).toHaveBeenCalledWith(AH, 'r1', [0, 1, 2], false, null);
    expect((await stored('r1')).lineCats).toEqual({
      '0': said(items[0], { s: 'cat', k: 'groceryDairy', v: 'c1', c: 1 }),
      '1': said(items[1], { s: 'none', v: 'c1', c: 1 }),
    });
  });

  it('a receipt only what is known of its products could answer is looked up once a day by the automatic passes', async () => {
    const row = await receipt(AH, 'r1', [{ name: 'Melk', totalCents: 129 }]);
    const ask = vi.fn<AskLines>(async () => reply([]));
    const lookup: PassOptions = { ...auto, ai: () => false };

    expect(await categoriseReceipts(store, repo, [row], ask, lookup)).toEqual({ state: 'ok', receipts: 0, more: false });
    expect(ask).toHaveBeenCalledWith(AH, 'r1', [0], false, null);
    expect(await categoriseReceipts(store, repo, [row], ask, lookup)).toMatchObject({ state: 'none' });
    expect(ask).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.parse(NOW) + KNOWN_WAIT_MS);
    await categoriseReceipts(store, repo, [row], ask, lookup);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('a photo is asked only where the reader may read it; an automatic pass only mends its failed lines', async () => {
    const items: ReceiptItem[] = [
      { name: 'Melk', totalCents: 129 },
      { name: 'Brood', totalCents: 199 },
    ];
    const failed = said(items[0], { s: 'failed', v: 'c1', n: 1, at: '2026-12-09T00:00:00Z' });
    const photo = await receipt(DEMO_SCANS_FEED_ID, 'scan-1', items, { source: 'photo', lineCats: { '0': failed } });
    const ask = answering(() => ({ key: 'groceryDairy' }));

    expect(await categoriseReceipts(store, repo, [photo], ask, { ...auto, ai: () => false })).toMatchObject({ state: 'none' });
    await categoriseReceipts(store, repo, [photo], ask, auto);
    expect(ask).toHaveBeenLastCalledWith(DEMO_SCANS_FEED_ID, 'scan-1', [0], true, expect.any(String));
    await categoriseReceipts(store, repo, [await stored('scan-1')], ask, byHand);
    expect(ask).toHaveBeenLastCalledWith(DEMO_SCANS_FEED_ID, 'scan-1', [1], true, expect.any(String));
  });

  it('a receipt in a feed this identity only reads, and one that is gone, are left alone', async () => {
    const theirs = await receipt(THEIRS, 'r-theirs', [{ name: 'Brood', totalCents: 199 }]);
    const gone = await receipt(AH, 'r-gone', [{ name: 'Melk', totalCents: 129 }]);
    await seed.remove('receipt', AH, 'r-gone');
    const ask = answering(() => ({ key: 'groceries' }));

    expect(await categoriseReceipts(store, repo, [theirs, { ...gone, deleted: 1 }], ask, byHand)).toEqual({ state: 'none', receipts: 0, more: false });
    expect(ask).not.toHaveBeenCalled();
  });

  it('looks at the person’s own receipts — scans and fetched — and every photo it may write', async () => {
    await receipt(AH, 'r-ah', [{ name: 'Melk', totalCents: 129 }]);
    await receipt(DEMO_SCANS_FEED_ID, 'scan-1', [], { source: 'photo' });
    await receipt(SPACE, 'photo-on-payment', [], { source: 'photo' });
    await receipt(THEIRS, 'r-theirs', [], { source: 'photo' });

    expect((await myOwnReceipts(store)).map((row) => row.id).sort()).toEqual(['r-ah', 'scan-1']);
    expect((await passReceipts(store, repo)).map((row) => row.id).sort()).toEqual(['photo-on-payment', 'r-ah', 'scan-1']);
  });
});

it('a receipt is new by the day its shop handed it over, not by the day of the purchase', async () => {
  const stamped = (id: string, wallMs: number, date: string) =>
    repo.applyRemoteOps([
      { opId: `op-${id}`, spaceId: AH, entity: 'receipt', entityId: id, hlc: `${wallMs.toString(36).padStart(9, '0')}-0000-server`, fields: { source: 'ah', date, totalCents: 100 } },
    ]);
  // bought long ago and handed over today; bought today's date on paper but handed over last month
  await stamped('late', Date.parse('2026-11-24T09:00:00Z'), '2026-10-02');
  await stamped('early', Date.parse('2026-10-20T09:00:00Z'), '2026-11-24');

  expect(handedOverOnOrAfter(await stored('late'), '2026-11-24')).toBe(true);
  expect(handedOverOnOrAfter(await stored('early'), '2026-11-24')).toBe(false);
  expect(handedOverOnOrAfter(await stored('early'), '2026-10-01')).toBe(true);

  // the day is the person's own: half an hour past their midnight is that day, half an hour before it is not
  await stamped('past-midnight', new Date(2026, 10, 24, 0, 30).getTime(), '2026-11-20');
  await stamped('before-midnight', new Date(2026, 10, 23, 23, 30).getTime(), '2026-11-20');
  expect(handedOverOnOrAfter(await stored('past-midnight'), '2026-11-24')).toBe(true);
  expect(handedOverOnOrAfter(await stored('before-midnight'), '2026-11-24')).toBe(false);
});
