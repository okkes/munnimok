// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { HlcClock } from '@/sync/hlc';
import { readMark, stillOwnFill, writeMark } from '@/domain/autoFill';
import { mintId, receiptLinkId, txMetaId } from '@/domain/feedIds';
import { merchantKey } from '@/domain/merchantKey';
import { lineMark } from '@/domain/receiptLineCats';
import type { LineCat, ReceiptItem } from '@/db/types';
import { RATES_META_KEY } from '@/lib/rates';
import { autoFillSpace, autoFillSpaces } from './autoFill';
import { writeReceiptLink } from './receiptLinkRows';
import { rememberCorrections } from './linePreferenceRows';
import { prepareReviewSuggestions, spacesWithNewReceipts } from './reviewSuggestions';
import { shownBalanceIn } from '@/test/balances';

const SPACE = 's1';
const stores: DexieBackend[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.destroy();
});

async function fixture(readOnly = false) {
  const store = new DexieBackend(new MunniDB(`munni_fill_${Math.random().toString(36).slice(2)}`));
  stores.push(store);
  const seed = new Repo(store, new HlcClock('seed'), { trackOutbox: false });
  await seed.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await seed.upsert('account', SPACE, 'main', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 500_000, openingCents: 500_000, source: 'manual', iban: 'NL11TEST0000000001' });
  await seed.upsert('account', SPACE, 'pot', { name: 'Pot', type: 'savings', currency: 'EUR', balanceCents: 100_000, openingCents: 100_000, source: 'manual', iban: 'NL22TEST0000000002' });
  // the space's memory: this shop was filed under groceries before
  await seed.upsert('transaction', SPACE, 'past', { accountId: 'main', date: '2026-10-02', amountCents: -1250, currency: 'EUR', merchant: 'Corner Market', catId: 'groceries', needsReview: 0 });
  const repo = new Repo(store, new HlcClock('dev'), { trackOutbox: false, readOnly: readOnly ? () => true : undefined });
  const land = (id: string, fields: Record<string, unknown>) =>
    seed.upsert('transaction', SPACE, id, { accountId: 'main', date: '2026-11-20', amountCents: -2300, currency: 'EUR', merchant: 'Corner Market', needsReview: 1, ...fields } as never);
  /** what the app does when rows land: prepare the suggestions, then write them */
  const pass = async () => {
    await prepareReviewSuggestions(store, [SPACE]);
    return autoFillSpace(store, repo.upkeep(), SPACE);
  };
  const row = async (id: string) => (await visibleTransactions(store, SPACE)).find((tx) => tx.id === id)!;
  return { store, seed, repo, land, pass, row };
}

describe('#565: a transaction is filled with what munni works out the moment it lands', () => {
  it('a shop the space filed before gets that category at once — and the row still waits for the review', async () => {
    const { land, pass, row } = await fixture();
    await land('t1', {});
    expect(await pass()).toBe(1);
    const filled = await row('t1');
    expect(filled).toMatchObject({ catId: 'groceries', needsReview: 1 });
    expect(readMark(filled.autoFill)?.parts).toEqual(['c']);
    expect(stillOwnFill(filled)).toBe(true);
    // the same answer again writes nothing
    expect(await pass()).toBe(0);
  });

  it('a transfer to an own account is linked, its counter transaction is made — and a correction takes both back', async () => {
    const { repo, store, land, pass, row } = await fixture();
    await land('t2', { merchant: 'To my pot', counterIban: 'NL22TEST0000000002', amountCents: -5000 });
    await pass();
    const filled = await row('t2');
    expect(filled.linkedAccountId).toBe('pot');
    expect(filled.needsReview).toBe(1);
    expect(readMark(filled.autoFill)?.parts).toContain('l');
    const leg = await store.get('transaction', mintId('t2', 'pot'));
    expect(leg).toMatchObject({ accountId: 'pot', amountCents: 5000, deleted: 0 });
    expect((await shownBalanceIn(store, 'pot'))).toBe(105_000);

    // the person decides it is no transfer: the leg goes and the pot is back where it was
    await writeTxTransform(repo, await row('t2'), { catId: 'groceries', linkedAccountId: null as never, needsReview: 0 });
    expect((await store.get('transaction', mintId('t2', 'pot')))?.deleted).toBe(1);
    expect((await shownBalanceIn(store, 'pot'))).toBe(100_000);
    expect((await row('t2')).linkedAccountId ?? null).toBeNull();
  });

  it('a recurring cost that fits takes the row, with its category; a row with money coming in takes none', async () => {
    const { seed, land, pass, row } = await fixture();
    await seed.upsert('recurring', SPACE, 'gym', { name: 'Gym', kind: 'subscription', amountCents: 2999, catId: 'sports', every: 'month', dueDay: 20, active: 1, merchantKey: merchantKey('Fit Club') });
    await land('t3', { merchant: 'Fit Club', amountCents: -2999 });
    await land('t4', { merchant: 'Fit Club', amountCents: 2999 });
    await pass();
    expect(await row('t3')).toMatchObject({ recurringId: 'gym', catId: 'sports', needsReview: 1 });
    expect((await row('t4')).recurringId ?? null).toBeNull();
  });

  it('what a person chose on a waiting row stays; munni only adds what the row lacks', async () => {
    const { seed, repo, land, pass, row } = await fixture();
    await seed.upsert('recurring', SPACE, 'gym', { name: 'Gym', kind: 'subscription', amountCents: 2999, catId: 'sports', every: 'month', dueDay: 20, active: 1, merchantKey: merchantKey('Fit Club') });
    await land('t5', { catId: 'restaurants' });
    await pass();
    expect((await row('t5')).catId).toBe('restaurants');
    expect((await row('t5')).autoFill ?? null).toBeNull();

    // filled by munni, then changed by hand: from then on it is the person's, whatever munni learns
    await land('t6', {});
    await pass();
    expect((await row('t6')).catId).toBe('groceries');
    await writeTxTransform(repo, await row('t6'), { catId: 'household' });
    await seed.upsert('transaction', SPACE, 'past2', { accountId: 'main', date: '2026-11-21', amountCents: -900, currency: 'EUR', merchant: 'Corner Market', catId: 'restaurants', needsReview: 0 });
    await seed.upsert('transaction', SPACE, 'past3', { accountId: 'main', date: '2026-11-22', amountCents: -950, currency: 'EUR', merchant: 'Corner Market', catId: 'restaurants', needsReview: 0 });
    await pass();
    expect((await row('t6')).catId).toBe('household');
  });

  it('when munni learns, the rows it filled follow — a recurring cost made later takes the waiting row it fits', async () => {
    const { seed, land, pass, row } = await fixture();
    await land('t7', { merchant: 'Corner Market', amountCents: -2999 });
    await pass();
    expect(await row('t7')).toMatchObject({ catId: 'groceries' });
    expect((await row('t7')).recurringId ?? null).toBeNull();

    await seed.upsert('recurring', SPACE, 'box', { name: 'Veg box', kind: 'subscription', amountCents: 2999, catId: 'household', every: 'month', dueDay: 20, active: 1, merchantKey: merchantKey('Corner Market') });
    expect(await pass()).toBe(1);
    const refilled = await row('t7');
    expect(refilled).toMatchObject({ catId: 'household', recurringId: 'box', needsReview: 1 });
    expect(readMark(refilled.autoFill)?.parts).toEqual(['c', 'r']);
    expect(await pass()).toBe(0);
  });

  it('another device’s fill stands when this device meets it; this device replaces it only once its own answer changes', async () => {
    const { seed, land, pass, row } = await fixture();
    // the phone filed it under restaurants (its memory spans other spaces) and marked it
    await land('t8', { catId: 'restaurants', autoFill: writeMark(['c'], { catId: 'restaurants' }) });
    expect(await pass()).toBe(0);
    expect((await row('t8')).catId).toBe('restaurants');
    expect(await pass()).toBe(0);

    // this device learns something of its own: now its answer is the newer one
    await seed.upsert('recurring', SPACE, 'box', { name: 'Veg box', kind: 'subscription', amountCents: 2300, catId: 'household', every: 'month', dueDay: 20, active: 1, merchantKey: merchantKey('Corner Market') });
    expect(await pass()).toBe(1);
    expect(await row('t8')).toMatchObject({ catId: 'household', recurringId: 'box' });
  });

  it('#767: what already waited is filled like what arrives, however old — with its receipt and its recurring cost', async () => {
    const { seed, store, land, pass, row } = await fixture();
    await seed.upsert('recurring', SPACE, 'gym', { name: 'Gym', kind: 'subscription', amountCents: 2999, catId: 'sports', every: 'month', dueDay: 20, active: 1, merchantKey: merchantKey('Fit Club') });
    await seed.upsert('receipt', SPACE, 'rcp-old', { source: 'photo', date: '2025-02-03', totalCents: 4711, merchant: 'Corner Market' } as never);
    await land('old1', { date: '2025-02-03', amountCents: -4711 });
    await land('old2', { date: '2025-03-20', merchant: 'Fit Club', amountCents: -2999 });
    await pass();
    expect(await row('old1')).toMatchObject({ catId: 'groceries', needsReview: 1 });
    expect((await store.get('receiptLink', receiptLinkId(SPACE, 'rcp-old')))?.txId).toBe('old1');
    expect(await row('old2')).toMatchObject({ catId: 'sports', recurringId: 'gym', needsReview: 1 });
    expect(await pass()).toBe(0);
  });

  it('#767: a title the person gave the merchant before is written too, filed or not; one they took off stays off', async () => {
    const { seed, land, pass, row } = await fixture();
    await seed.upsert('transaction', SPACE, 'named', { accountId: 'main', date: '2026-10-05', amountCents: -1500, currency: 'EUR', merchant: 'CRNR MRKT 0042', titleOverride: 'Corner shop', catId: 'groceries', needsReview: 0 });
    await land('t1', { merchant: 'CRNR MRKT 0077' });
    // in parts: the person's own division, so nothing but its title is munni's to write
    await land('t2', { merchant: 'CRNR MRKT 0078', splits: [{ id: 'a', amountCents: 1300, catId: 'groceries' }, { id: 'b', amountCents: 1000, catId: 'household' }] });
    await land('t3', { merchant: 'CRNR MRKT 0079', titleOverride: '' });
    await land('t4', { merchant: 'CRNR MRKT 0080', titleOverride: 'Market with Sam' });
    await pass();
    expect(await row('t1')).toMatchObject({ titleOverride: 'Corner shop', catId: 'groceries', needsReview: 1 });
    expect(await row('t2')).toMatchObject({ titleOverride: 'Corner shop', needsReview: 1 });
    expect((await row('t2')).autoFill ?? null).toBeNull();
    expect((await row('t3')).titleOverride).toBe('');
    expect((await row('t4')).titleOverride).toBe('Market with Sam');
    expect(await pass()).toBe(0);
  });

  it('#767: a long fill leaves a row the person confirmed or changed since it was read, on an own and on a bank account', async () => {
    const { seed, store, repo, land, pass, row } = await fixture();
    await seed.upsert('space', 'bank', 'bank', { name: 'Bank' } as never);
    await seed.upsert('account', 'bank', 'iban', { name: 'Bank', type: 'checking', currency: 'EUR', balanceCents: 0, source: 'psd2' } as never);
    await seed.upsert('accountLink', SPACE, 'link', { accountId: 'iban', feedSpaceId: 'bank' } as never);
    const fromBank = (id: string) => seed.upsert('transaction', 'bank', id, { accountId: 'iban', date: '2026-11-20', amountCents: -2300, currency: 'EUR', merchant: 'Corner Market', needsReview: 1 } as never);
    for (const id of ['own-left', 'own-done']) await land(id, {});
    for (const id of ['bank-left', 'bank-done', 'bank-named']) await fromBank(id);
    await prepareReviewSuggestions(store, [SPACE]);
    const asRead = await visibleTransactions(store, SPACE);
    for (const id of ['own-done', 'bank-done']) await writeTxTransform(repo, await row(id), { catId: 'restaurants', needsReview: 0 });
    await writeTxTransform(repo, await row('bank-named'), { titleOverride: 'Lunch' });

    await autoFillSpace(store, repo.upkeep(), SPACE, async () => asRead);
    for (const id of ['own-left', 'bank-left']) expect(await row(id)).toMatchObject({ catId: 'groceries', needsReview: 1 });
    for (const id of ['own-done', 'bank-done']) expect(await row(id)).toMatchObject({ catId: 'restaurants', needsReview: 0 });
    expect((await row('bank-named')).catId ?? null).toBeNull();
    // the next pass reads it as it is now, and knows what the two confirmed rows taught
    await pass();
    expect(await row('bank-named')).toMatchObject({ catId: 'restaurants', titleOverride: 'Lunch', needsReview: 1 });
  });

  describe('#802: the pass checks a row and fills it in one set, so the person always comes first', () => {
    /** the person acts the moment the pass reads the row: inside a set their write waits for the set, outside one it
     *  lands at once, between the pass's check and its fill */
    function actWhileChecked(store: DexieBackend, txId: string, act: () => Promise<void>) {
      const get = store.get.bind(store);
      let acted: Promise<void> | undefined;
      vi.spyOn(store, 'get').mockImplementation((async (entity: string, id: string) => {
        const found = await get(entity as never, id);
        if (acted || id !== txId) return found;
        if (Dexie.currentTransaction) {
          acted = new Promise<void>((resolve, reject) => {
            setTimeout(() => void act().then(resolve, reject), 0);
          });
        } else {
          acted = act();
          await acted;
        }
        return found;
      }) as never);
      return async () => {
        vi.mocked(store.get).mockRestore();
        await vi.waitFor(() => expect(acted).toBeDefined());
        await acted;
      };
    }

    it('a Confirm that comes while the pass checks the row stands; the fill does not land on it', async () => {
      const { store, repo, land, row } = await fixture();
      await land('t1', {});
      await prepareReviewSuggestions(store, [SPACE]);
      const asRead = await visibleTransactions(store, SPACE);
      const confirm = () => writeTxTransform(repo, asRead.find((tx) => tx.id === 't1')!, { catId: 'restaurants', needsReview: 0 });
      const settled = actWhileChecked(store, 't1', confirm);
      await autoFillSpace(store, repo.upkeep(), SPACE, async () => asRead);
      await settled();
      expect(await row('t1')).toMatchObject({ catId: 'restaurants', needsReview: 0 });
    });

    it('a receipt the matcher asks about is not taken by a row a bulk confirm settles while the pass checks it', async () => {
      const { seed, store, repo, land, row } = await fixture();
      await land('p1', { amountCents: -1600, merchant: 'Shoe Corner' });
      await seed.upsert('receipt', SPACE, 'r1', { source: 'photo', date: '2026-11-19', totalCents: 1600, merchant: 'Shoe Corner' } as never);
      const linkId = receiptLinkId(SPACE, 'r1');
      await seed.upsert('receiptLink', SPACE, linkId, { receiptId: 'r1', feedSpaceId: SPACE, proposedTxId: 'p1', auto: 0 });
      await prepareReviewSuggestions(store, [SPACE]);
      const asRead = await visibleTransactions(store, SPACE);
      const bulk = () => writeTxTransform(repo, asRead.find((tx) => tx.id === 'p1')!, { catId: 'clothing', needsReview: 0 });
      const settled = actWhileChecked(store, 'p1', bulk);
      await autoFillSpace(store, repo.upkeep(), SPACE, async () => asRead);
      await settled();
      expect((await row('p1')).needsReview).toBe(0);
      // the pass either took it before the confirm (then the walk asks about it) or left it asking: never taken after
      const link = await store.get('receiptLink', linkId);
      if (link?.txId) expect(link.auto).toBe(1);
      else expect(link?.proposedTxId).toBe('p1');
    });

    it('two passes over the same read fill a row once: the second finds it changed and leaves it', async () => {
      const { store, repo, land, row } = await fixture();
      await land('t2', { merchant: 'To my pot', counterIban: 'NL22TEST0000000002', amountCents: -5000 });
      await land('t3', {});
      await prepareReviewSuggestions(store, [SPACE]);
      const asRead = await visibleTransactions(store, SPACE);
      const upkeep = repo.upkeep();
      const [first, second] = await Promise.all([
        autoFillSpace(store, upkeep, SPACE, async () => asRead),
        autoFillSpace(store, upkeep, SPACE, async () => asRead),
      ]);
      expect(first + second).toBe(2);
      expect((await row('t2')).linkedAccountId).toBe('pot');
      expect((await row('t3')).catId).toBe('groceries');
      const legs = (await store.bySpace('transaction', SPACE)).filter((tx) => tx.deleted === 0 && tx.accountId === 'pot');
      expect(legs).toHaveLength(1);
      expect(await shownBalanceIn(store, 'pot')).toBe(105_000);
    });
  });

  describe('#802: the page and the service worker run the same pass', () => {
    it('a pass whose time runs out stops between rows: what it wrote stands, the next pass fills the rest', async () => {
      const { store, repo, land, row } = await fixture();
      for (const id of ['b1', 'b2', 'b3']) await land(id, {});
      await prepareReviewSuggestions(store, [SPACE]);
      let checks = 0;
      // time for the first row only: the loop's own look, then the first row's
      expect(await autoFillSpace(store, repo.upkeep(), SPACE, undefined, 'all', () => ++checks <= 2)).toBe(1);
      const filled = await Promise.all(['b1', 'b2', 'b3'].map(async (id) => (await row(id)).catId ?? null));
      expect(filled.filter((catId) => catId === 'groceries')).toHaveLength(1);
      expect(await autoFillSpace(store, repo.upkeep(), SPACE)).toBe(2);
      for (const id of ['b1', 'b2', 'b3']) expect((await row(id)).catId).toBe('groceries');
    });

    it('two passes over one space take turns where the platform has Web Locks', async () => {
      const { store, repo, land, row } = await fixture();
      await land('l1', {});
      await prepareReviewSuggestions(store, [SPACE]);
      const names: string[] = [];
      let holders = 0;
      let most = 0;
      let queue: Promise<unknown> = Promise.resolve();
      const locks = {
        request: (name: string, callback: () => Promise<unknown>) => {
          names.push(name);
          const turn = queue.then(async () => {
            holders += 1;
            most = Math.max(most, holders);
            try {
              return await callback();
            } finally {
              holders -= 1;
            }
          });
          queue = turn.catch(() => undefined);
          return turn;
        },
      };
      vi.stubGlobal('navigator', { ...globalThis.navigator, locks });
      try {
        const upkeep = repo.upkeep();
        const [first, second] = await Promise.all([autoFillSpaces(store, upkeep, [SPACE]), autoFillSpaces(store, upkeep, [SPACE])]);
        expect(first + second).toBe(1);
      } finally {
        vi.unstubAllGlobals();
      }
      expect(names).toEqual([`munni-fill:${SPACE}`, `munni-fill:${SPACE}`]);
      expect(most).toBe(1);
      expect((await row('l1')).catId).toBe('groceries');
    });
  });

  it('#767: a first fill of many rows goes in portions, so the screens keep up with it', async () => {
    const { store, repo, land, row } = await fixture();
    const ids = Array.from({ length: 85 }, (_, i) => `many-${i}`);
    for (const id of ids) await land(id, {});
    await prepareReviewSuggestions(store, [SPACE]);
    const upkeep = repo.upkeep();
    const bursts = vi.spyOn(upkeep, 'batch');
    expect(await autoFillSpace(store, upkeep, SPACE)).toBe(85);
    expect(bursts).toHaveBeenCalledTimes(3);
    expect((await row('many-84')).catId).toBe('groceries');
  });

  it('a row that arrives takes the receipt that fits it to the cent', async () => {
    const { seed, store, land, pass } = await fixture();
    // a receipt of the space's own, of the shop the payment names
    await seed.upsert('receipt', SPACE, 'rcp-1', { source: 'photo', date: '2026-11-20', totalCents: 4711, merchant: 'Corner Market' } as never);
    await land('paid', { amountCents: -4711 });
    await pass();
    const links = (await store.bySpace('receiptLink', SPACE)).filter((l) => l.deleted === 0);
    // the payment holds its receipt before any review
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ receiptId: 'rcp-1', txId: 'paid' });
    expect(await pass()).toBe(0);
  });

  it('S6-01: a cancelled order is put on no payment; one still under way is', async () => {
    const { seed, store, land, pass } = await fixture();
    const order = { source: 'photo', date: '2026-11-20', totalCents: 4711, merchant: 'Corner Market' };
    await seed.upsert('receipt', SPACE, 'off', { ...order, orderState: 'cancelled' } as never);
    await land('paid', { amountCents: -4711 });
    await pass();
    expect(await store.bySpace('receiptLink', SPACE)).toEqual([]);

    await seed.upsert('receipt', SPACE, 'under-way', { ...order, orderState: 'pending' } as never);
    await pass();
    expect((await store.bySpace('receiptLink', SPACE)).map((l) => [l.receiptId, l.txId])).toEqual([['under-way', 'paid']]);
  });

  it('S6-01: an order cancelled between the suggestion and the fill is left alone, whether it was asked about or only fitted', async () => {
    const { seed, store, repo, land } = await fixture();
    await seed.upsert('receipt', SPACE, 'asked', { source: 'photo', date: '2026-11-20', totalCents: 4711, merchant: 'Corner Market' } as never);
    await seed.upsert('receiptLink', SPACE, receiptLinkId(SPACE, 'asked'), { receiptId: 'asked', feedSpaceId: SPACE, proposedTxId: 'p1', auto: 0 });
    await seed.upsert('receipt', SPACE, 'fits', { source: 'photo', date: '2026-11-20', totalCents: 5822, merchant: 'Corner Market' } as never);
    await land('p1', { amountCents: -4711 });
    await land('p2', { amountCents: -5822 });
    await prepareReviewSuggestions(store, [SPACE]);
    for (const id of ['asked', 'fits']) await seed.upsert('receipt', SPACE, id, { orderState: 'cancelled' });
    expect(await spacesWithNewReceipts(store)).toEqual([SPACE]);

    await autoFillSpace(store, repo.upkeep(), SPACE);
    expect((await store.bySpace('receiptLink', SPACE)).filter((l) => l.txId)).toEqual([]);
  });

  it('#712: a receipt in pounds is taken through its day’s rate by the one payment it fits — two such payments leave it to the review', async () => {
    const { seed, store, land, pass } = await fixture();
    // a pound is 1.25 euro that day: £24.00 is €30.00, and the card's €30.60 holds it
    await store.metaPut(RATES_META_KEY, { days: { '2026-11-19': { date: '2026-11-19', rates: { EUR: 1, GBP: 0.8 } } } });
    await seed.upsert('receipt', SPACE, 'rcp-gbp', { source: 'photo', date: '2026-11-19', totalCents: 2400, currency: 'GBP', merchant: 'Corner Market' } as never);
    await land('bare', { amountCents: -2400 });
    await land('card', { amountCents: -3060 });
    await pass();
    const links = (await store.bySpace('receiptLink', SPACE)).filter((l) => l.deleted === 0);
    expect(links.map((l) => [l.receiptId, l.txId])).toEqual([['rcp-gbp', 'card']]);

    await seed.upsert('receipt', SPACE, 'rcp-gbp2', { source: 'photo', date: '2026-11-19', totalCents: 2000, currency: 'GBP', merchant: 'Corner Market' } as never);
    await land('card2', { amountCents: -2520 });
    await land('card3', { amountCents: -2550 });
    await pass();
    expect((await store.bySpace('receiptLink', SPACE)).filter((l) => l.deleted === 0 && l.receiptId === 'rcp-gbp2')).toEqual([]);
  });

  describe('#767: filed by the lines of its receipt', () => {
    const SOCKS: ReceiptItem[] = [{ name: 'Socks', totalCents: 800 }, { name: 'Laces', totalCents: 800 }];
    /** what the reader says a line is, by the line's place */
    const said = (items: readonly ReceiptItem[], keys: Record<number, string>): Record<string, LineCat> =>
      Object.fromEntries(Object.entries(keys).map(([line, k]) => [line, { of: lineMark(items[Number(line)]), s: 'cat', k, v: 'c1' }]));
    const receipt = { source: 'photo', date: '2026-11-20', totalCents: 1600, merchant: 'Shoe Corner', items: SOCKS };
    const shoes = { merchant: 'Shoe Corner', amountCents: -1600 };

    it('a receipt munni puts on the row files it by its lines, and the picks stay with the receipt; the row still waits', async () => {
      const { seed, store, land, pass, row } = await fixture();
      await seed.upsert('receipt', SPACE, 'r1', { ...receipt, lineCats: said(SOCKS, { 0: 'clothing', 1: 'clothing' }) } as never);
      await land('p1', shoes);
      await pass();
      const filled = await row('p1');
      expect(filled).toMatchObject({ catId: 'clothing', needsReview: 1 });
      expect(readMark(filled.autoFill)?.parts).toEqual(['c']);
      const link = await store.get('receiptLink', receiptLinkId(SPACE, 'r1'));
      expect(link?.txId).toBe('p1');
      expect(link?.picks?.p1).toEqual([{ line: 0, catId: 'clothing', amountCents: 800 }, { line: 1, catId: 'clothing', amountCents: 800 }]);
      expect(await pass()).toBe(0);
    });

    it('#806: a row holding two receipts that only together state its amount is filed by the lines of both, and each receipt keeps its own picks', async () => {
      const { seed, store, land, pass, row } = await fixture();
      const HAT: ReceiptItem[] = [{ name: 'Hat', totalCents: 900 }];
      await seed.upsert('receipt', SPACE, 'r1', { ...receipt, lineCats: said(SOCKS, { 0: 'clothing', 1: 'clothing' }) } as never);
      await seed.upsert('receipt', SPACE, 'r2', { ...receipt, date: '2026-11-21', totalCents: 900, items: HAT, lineCats: said(HAT, { 0: 'restaurants' }) } as never);
      await land('p1', { ...shoes, amountCents: -2500 });
      // the person put both on the payment
      await writeReceiptLink(seed, SPACE, { id: 'r1', spaceId: SPACE }, 'p1', false);
      await writeReceiptLink(seed, SPACE, { id: 'r2', spaceId: SPACE }, 'p1', false);
      await pass();
      const cats = [...((await row('p1')).cats ?? [])].sort((a, b) => a.catId.localeCompare(b.catId));
      expect(cats).toMatchObject([{ catId: 'clothing', amountCents: 1600 }, { catId: 'restaurants', amountCents: 900 }]);
      expect((await store.get('receiptLink', receiptLinkId(SPACE, 'r1')))?.picks?.p1).toEqual([{ line: 0, catId: 'clothing', amountCents: 800 }, { line: 1, catId: 'clothing', amountCents: 800 }]);
      expect((await store.get('receiptLink', receiptLinkId(SPACE, 'r2')))?.picks?.p1).toEqual([{ line: 0, catId: 'restaurants', amountCents: 900 }]);
      expect(await pass()).toBe(0);
    });

    it('answers that land after the receipt was attached ask for a pass by themselves; a better reading is followed, a person’s choice is not', async () => {
      const { seed, repo, store, land, pass, row } = await fixture();
      await seed.upsert('receipt', SPACE, 'r1', receipt as never);
      await land('p1', shoes);
      // the first pass puts the receipt on the row, the next one knows it has it
      await pass();
      expect(await spacesWithNewReceipts(store)).toEqual([SPACE]);
      await pass();
      expect((await row('p1')).catId ?? null).toBeNull();
      expect(await spacesWithNewReceipts(store)).toEqual([]);

      await seed.upsert('receipt', SPACE, 'r1', { lineCats: said(SOCKS, { 0: 'clothing', 1: 'restaurants' }) });
      expect(await spacesWithNewReceipts(store)).toEqual([SPACE]);
      await pass();
      expect((await row('p1')).cats).toMatchObject([{ catId: 'clothing', amountCents: 800 }, { catId: 'restaurants', amountCents: 800 }]);
      expect(await spacesWithNewReceipts(store)).toEqual([]);

      await seed.upsert('receipt', SPACE, 'r1', { lineCats: said(SOCKS, { 0: 'clothing', 1: 'clothing' }) });
      await pass();
      expect(await row('p1')).toMatchObject({ catId: 'clothing', needsReview: 1 });
      expect((await row('p1')).cats ?? null).toBeNull();

      await writeTxTransform(repo, await row('p1'), { catId: 'sports' });
      await seed.upsert('receipt', SPACE, 'r1', { lineCats: said(SOCKS, { 0: 'restaurants', 1: 'restaurants' }) });
      await pass();
      expect((await row('p1')).catId).toBe('sports');
    });

    it('what the space’s people corrected such lines to asks for a pass by itself and files the waiting row, before the reader’s answer; a row the person filed stays', async () => {
      const { seed, repo, store, land, pass, row } = await fixture();
      const answered = { ...receipt, lineCats: said(SOCKS, { 0: 'clothing', 1: 'clothing' }) };
      for (const [id, txId] of [['r1', 'p1'], ['r2', 'p2']]) {
        await seed.upsert('receipt', SPACE, id, answered as never);
        await land(txId, shoes);
        await writeReceiptLink(seed, SPACE, { id, spaceId: SPACE }, txId, false);
      }
      await pass();
      expect([(await row('p1')).catId, (await row('p2')).catId]).toEqual(['clothing', 'clothing']);
      await writeTxTransform(repo, await row('p2'), { catId: 'gifts', needsReview: 0 });
      await pass();
      expect(await spacesWithNewReceipts(store)).toEqual([]);

      await rememberCorrections(seed, SPACE, [{ shop: 'Shoe Corner', item: SOCKS[0].name, catId: 'restaurants' }]);
      expect(await spacesWithNewReceipts(store)).toEqual([SPACE]);
      await pass();

      const filed = [...new Set([...((await row('p1')).cats ?? []).map((entry) => entry.catId), (await row('p1')).catId])];
      expect(filed).toContain('restaurants');
      expect(await row('p2')).toMatchObject({ catId: 'gifts', needsReview: 0 });
      expect((await store.get('receipt', 'r1'))?.lineCats).toEqual(answered.lineCats);
      expect(await spacesWithNewReceipts(store)).toEqual([]);
    });

    it('a receipt the matcher asks about is taken by the row it is for, and files it', async () => {
      const { seed, store, land, pass, row } = await fixture();
      await land('p1', shoes);
      await seed.upsert('receipt', SPACE, 'r1', { ...receipt, lineCats: said(SOCKS, { 0: 'clothing', 1: 'clothing' }) } as never);
      const linkId = receiptLinkId(SPACE, 'r1');
      // a scan read after it was taken, or a shop's sync: the question lands when the row was looked at already
      await seed.upsert('receipt', SPACE, 'r1', { date: '2026-11-19', totalCents: 0 });
      await pass();
      expect(await spacesWithNewReceipts(store)).toEqual([]);
      await seed.upsert('receipt', SPACE, 'r1', { totalCents: 1600 });
      await seed.upsert('receiptLink', SPACE, linkId, { receiptId: 'r1', feedSpaceId: SPACE, proposedTxId: 'p1', auto: 0 });
      expect(await spacesWithNewReceipts(store)).toEqual([SPACE]);
      await pass();
      expect(await store.get('receiptLink', linkId)).toMatchObject({ txId: 'p1', proposedTxId: null });
      expect(await row('p1')).toMatchObject({ catId: 'clothing', needsReview: 1 });
    });

    it('a recurring cost keeps its own category, whatever the lines say', async () => {
      const { seed, land, pass, row } = await fixture();
      await seed.upsert('recurring', SPACE, 'box', { name: 'Sock box', kind: 'subscription', amountCents: 1600, catId: 'sports', every: 'month', dueDay: 20, active: 1, merchantKey: merchantKey('Shoe Corner') });
      await seed.upsert('receipt', SPACE, 'r1', { ...receipt, lineCats: said(SOCKS, { 0: 'clothing', 1: 'clothing' }) } as never);
      await land('p1', shoes);
      await pass();
      expect(await row('p1')).toMatchObject({ catId: 'sports', recurringId: 'box' });
    });

    it('one receipt files one payment: the nearer of two that fit it, and neither of two as near', async () => {
      const { seed, store, land, pass, row } = await fixture();
      await seed.upsert('receipt', SPACE, 'r1', { ...receipt, lineCats: said(SOCKS, { 0: 'clothing', 1: 'clothing' }) } as never);
      await land('near', shoes);
      await land('far', { ...shoes, date: '2026-11-17' });
      await pass();
      expect((await store.get('receiptLink', receiptLinkId(SPACE, 'r1')))?.txId).toBe('near');
      expect((await row('near')).catId).toBe('clothing');
      expect((await row('far')).catId ?? null).toBeNull();

      await seed.upsert('receipt', SPACE, 'r2', { ...receipt, totalCents: 900, items: [{ name: 'Hat', totalCents: 900 }] } as never);
      await land('twin1', { ...shoes, amountCents: -900 });
      await land('twin2', { ...shoes, amountCents: -900 });
      await pass();
      expect(await store.get('receiptLink', receiptLinkId(SPACE, 'r2'))).toBeUndefined();
    });

    it('#712: a receipt in pounds the row holds files it through its day’s rate, the lines in the payment’s money', async () => {
      const { seed, store, land, pass, row } = await fixture();
      await store.metaPut(RATES_META_KEY, { days: { '2026-11-19': { date: '2026-11-19', rates: { EUR: 1, GBP: 0.8 } } } });
      await land('card', { ...shoes, amountCents: -2000 });
      await seed.upsert('receipt', SPACE, 'r1', { ...receipt, date: '2026-11-19', currency: 'GBP', lineCats: said(SOCKS, { 0: 'clothing', 1: 'restaurants' }) } as never);
      await seed.upsert('receiptLink', SPACE, receiptLinkId(SPACE, 'r1'), { receiptId: 'r1', feedSpaceId: SPACE, txId: 'card', auto: 0 });
      await pass();
      expect((await row('card')).cats).toMatchObject([{ catId: 'clothing', amountCents: 1000 }, { catId: 'restaurants', amountCents: 1000 }]);
    });
  });

  it('a reserved charge is filled too, out of the review as it is; a space this identity only reads is left to its writers', async () => {
    const { land, pass, row } = await fixture();
    await land('t9', { pending: 1, needsReview: 0 });
    await pass();
    expect(await row('t9')).toMatchObject({ catId: 'groceries', needsReview: 0 });

    const reader = await fixture(true);
    await reader.land('t10', {});
    await prepareReviewSuggestions(reader.store, [SPACE]);
    expect(await autoFillSpaces(reader.store, reader.repo.upkeep())).toBe(0);
    expect((await reader.row('t10')).catId ?? null).toBeNull();
  });
});

describe('a fetched payment opens on the server\'s keyword guess only while this device has nothing better', () => {
  /** the stamp and the fields of the overlay the server writes beside a fetched row (ConnectorIngest.OverlayOp) */
  const SERVER_FLOOR = '000000000-0000-server';

  async function bankFixture() {
    const base = await fixture();
    const { store, seed, repo } = base;
    await seed.upsert('account', 'feed', 'bank', { name: 'Bank', type: 'checking', currency: 'EUR', balanceCents: 0, source: 'connector' });
    const attach = (spaceId: string) => seed.upsert('accountLink', spaceId, `link-${spaceId}`, { feedSpaceId: 'feed', accountId: 'bank' });
    await attach(SPACE);
    const guessIn = (spaceId: string, id: string, catId: string) =>
      seed.upsertStamped(spaceId, [
        { entity: 'txMeta', entityId: txMetaId(spaceId, id), fields: { txId: id, catId, txType: 'expense', needsReview: 1 }, hlc: SERVER_FLOOR, asWritten: true },
      ]);
    const fetched = async (id: string, catId: string, raw: Record<string, unknown> = {}, spaces = [SPACE]) => {
      await seed.upsert('transaction', 'feed', id, { accountId: 'bank', date: '2026-11-20', amountCents: -2300, currency: 'EUR', merchant: 'Corner Market', ...raw } as never);
      for (const spaceId of spaces) await guessIn(spaceId, id, catId);
    };
    /** what a person's other device wrote, as the pull lays it here */
    const fromAPerson = (id: string, fields: Record<string, unknown>) =>
      new Repo(store, new HlcClock('other'), { trackOutbox: false }).upsert('txMeta', SPACE, txMetaId(SPACE, id), { txId: id, ...fields } as never);
    const passIn = async (spaceId: string) => {
      await prepareReviewSuggestions(store, [spaceId]);
      return autoFillSpace(store, repo.upkeep(), spaceId);
    };
    return { ...base, attach, fetched, fromAPerson, passIn };
  }

  it('money going out: the category this shop was filed under before replaces it, marked as munni\'s own, still in the review', async () => {
    const { fetched, pass, row } = await bankFixture();
    await fetched('b1', 'homeGoods');
    expect(await pass()).toBe(1);
    const filled = await row('b1');
    expect(filled).toMatchObject({ catId: 'groceries', needsReview: 1 });
    expect(stillOwnFill(filled)).toBe(true);
    expect(await pass()).toBe(0);
  });

  it('a guess a fold moved to another category is still a guess', async () => {
    const { store, seed, fetched, pass, row } = await bankFixture();
    await fetched('b1', 'homeGoods');
    const id = txMetaId(SPACE, 'b1');
    await seed.upsertStamped(SPACE, [{ entity: 'txMeta', entityId: id, fields: { catId: 'coffee' }, hlc: `${SERVER_FLOOR}~`, asWritten: true }]);
    expect((await store.get('txMeta', id))?.catId).toBe('coffee');
    await pass();
    expect((await row('b1')).catId).toBe('groceries');
  });

  it('money coming in: the same', async () => {
    const { land, fetched, pass, row } = await bankFixture();
    const client = { merchant: 'Example Works', amountCents: 90_000 };
    await land('p1', { ...client, catId: 'freelance', needsReview: 0 });
    await fetched('b1', 'salary', client);
    await pass();
    expect(await row('b1')).toMatchObject({ catId: 'freelance', needsReview: 1 });
  });

  it('the device answers the same: nothing is written', async () => {
    const { fetched, pass, row } = await bankFixture();
    await fetched('b1', 'groceries');
    expect(await pass()).toBe(0);
    expect(await row('b1')).toMatchObject({ catId: 'groceries', needsReview: 1 });
  });

  it('the device has no answer: the guess is taken off, and the payment stays in the review', async () => {
    const { fetched, pass, row } = await bankFixture();
    await fetched('b1', 'homeGoods', { merchant: 'Zorbelix' });
    expect(await pass()).toBe(1);
    const open = await row('b1');
    expect(open.catId ?? 'uncategorized').toBe('uncategorized');
    expect(open.needsReview).toBe(1);
    expect(await pass()).toBe(0);
  });

  it('a person chose that very category on another device: it stands, whatever this device\'s history says', async () => {
    const { fetched, fromAPerson, pass, row } = await bankFixture();
    await fetched('b1', 'homeGoods');
    await fromAPerson('b1', { catId: 'homeGoods' });
    expect(await pass()).toBe(0);
    expect(await row('b1')).toMatchObject({ catId: 'homeGoods', needsReview: 1 });
  });

  it('a person\'s choice of it that lands after the pass read the payment stands too, and the next pass reads it', async () => {
    const { store, repo, fetched, fromAPerson, row } = await bankFixture();
    await fetched('b1', 'homeGoods');
    await prepareReviewSuggestions(store);
    await fromAPerson('b1', { catId: 'homeGoods' });
    expect(await autoFillSpace(store, repo.upkeep(), SPACE)).toBe(0);
    expect((await row('b1')).catId).toBe('homeGoods');
    expect(await prepareReviewSuggestions(store)).toMatchObject({ prepared: 1 });
    expect(await autoFillSpace(store, repo.upkeep(), SPACE)).toBe(0);
    expect((await row('b1')).catId).toBe('homeGoods');
  });

  it('a counterparty a person named stays with the payment, and the guess beside it gives way to the movement', async () => {
    const { fetched, fromAPerson, pass, row } = await bankFixture();
    await fetched('b1', 'homeGoods');
    await fromAPerson('b1', { linkedAccountId: 'pot' });
    await pass();
    expect(await row('b1')).toMatchObject({ linkedAccountId: 'pot', catId: 'savingDeposit', needsReview: 1 });
  });

  it('a confirmed payment is never touched, also when the Confirm lands between the pass and its fill', async () => {
    const { store, repo, fetched, fromAPerson, pass, row } = await bankFixture();
    await fetched('b1', 'homeGoods');
    await fetched('b2', 'homeGoods');
    await fromAPerson('b1', { needsReview: 0 });
    await prepareReviewSuggestions(store, [SPACE]);
    await fromAPerson('b2', { needsReview: 0 });
    expect(await autoFillSpace(store, repo.upkeep(), SPACE)).toBe(0);
    expect(await pass()).toBe(0);
    for (const id of ['b1', 'b2']) expect(await row(id)).toMatchObject({ catId: 'homeGoods', needsReview: 0 });
  });

  it('out of reach until a sync round is whole: nothing is written', async () => {
    const { store, repo, fetched, row } = await bankFixture();
    await fetched('b1', 'homeGoods');
    await prepareReviewSuggestions(store, [SPACE]);
    expect(await autoFillSpace(store, repo.upkeep(), SPACE, undefined, new Set())).toBe(0);
    expect((await row('b1')).catId).toBe('homeGoods');
  });

  it('one payment in two spaces takes each space\'s own history', async () => {
    const { store, seed, attach, fetched, passIn, row } = await bankFixture();
    await seed.upsert('space', 's2', 's2', { name: 'Shared', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await attach('s2');
    await seed.upsert('account', 's2', 'main2', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 0, source: 'manual' });
    await seed.upsert('transaction', 's2', 'past2', { accountId: 'main2', date: '2026-10-02', amountCents: -1250, currency: 'EUR', merchant: 'Corner Market', catId: 'restaurants', needsReview: 0 });
    await fetched('b1', 'homeGoods', {}, [SPACE, 's2']);
    await passIn(SPACE);
    await passIn('s2');
    expect((await row('b1')).catId).toBe('groceries');
    expect((await visibleTransactions(store, 's2')).find((tx) => tx.id === 'b1')?.catId).toBe('restaurants');
  });
});
