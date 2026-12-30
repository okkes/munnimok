// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { ReceiptRow } from '@/db/types';
import { answeredLineCat } from '@/domain/receiptLineCats';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import { moveCategoriesInSpace } from './categoryMoves';
import { linePreferencesOf, rememberCorrections } from './linePreferenceRows';
import { categoriseReceipts } from './receiptCategorise';
import type { AskLines } from './receiptCategorise';

const SHARED = 's-shared';
const OTHER = 's-other';
const FEED = 'feed-scans';
const SHOP = { merchant: 'Corner Shop' };
const TEA = { name: 'Test Tea' };
const correction = { shop: 'Corner Shop', item: 'Test Tea', catId: 'coffee' };

const preferred = async ({ store }: Device, spaceId: string) => (await linePreferencesOf(store, spaceId)).of(SHOP, TEA);

describe('what a person corrects is remembered for the space', () => {
  it('reaches the other devices and members of that space, and no other space', async () => {
    const [ana, ben] = [newDevice('ana'), newDevice('ben')];
    const log = new OpLog();
    await rememberCorrections(ana.repo, SHARED, [correction]);
    await log.sync(ana, ben);

    expect(log.ops.map((op) => [op.entity, op.spaceId])).toEqual([['linePreference', SHARED]]);
    for (const device of [ana, ben]) {
      expect(await preferred(device, SHARED)).toBe('coffee');
      expect(await preferred(device, OTHER)).toBeUndefined();
    }
  });

  it('corrected on two devices while apart it is one preference, and the later word stands on both', async () => {
    const [ana, ben] = [newDevice('ana'), newDevice('ben')];
    const log = new OpLog();
    ana.at(2_000_000);
    await rememberCorrections(ana.repo, SHARED, [correction]);
    ben.at(3_000_000);
    await rememberCorrections(ben.repo, SHARED, [{ shop: 'CORNER SHOP 12', item: 'TEST TEA', catId: 'groceryDrinks' }]);
    await log.sync(ana, ben);
    for (const device of [ana, ben]) {
      expect(await device.store.bySpace('linePreference', SHARED)).toHaveLength(1);
      expect(await preferred(device, SHARED)).toBe('groceryDrinks');
    }
  });

  it('the reader’s own answers stay as returned, and no later pass of the reader touches the preference', async () => {
    const ana = newDevice('ana');
    const items = [{ name: 'Test Tea', totalCents: 450 }, { name: 'Test Soap', totalCents: 200 }];
    const lineCats: ReceiptRow['lineCats'] = {
      '0': answeredLineCat(items[0], { result: 'cat', key: 'groceryDrinks' }, undefined, 'c1', ''),
      '1': answeredLineCat(items[1], { result: 'none' }, undefined, 'c1', ''),
    };
    await ana.repo.upsert('receipt', FEED, 'r1', { source: 'mock', date: '2026-12-01', merchant: 'Corner Shop', totalCents: 650, items, lineCats });
    const stamps = (await ana.store.get('receipt', 'r1'))?.fieldVersions;

    await rememberCorrections(ana.repo, SHARED, [correction, { ...correction, item: 'Test Soap', catId: 'tips' }]);

    const kept = await ana.store.get('receipt', 'r1');
    expect([kept?.lineCats, kept?.fieldVersions]).toEqual([lineCats, stamps]);

    // a newer list asks the open line again, as the bulk run and the automatic pass do
    const ask: AskLines = async (_space, _receipt, lines) => ({
      state: 'ok', catalog: 'c2', more: false, until: null, spent: true,
      lines: lines.map((line) => ({ line, result: 'cat', key: 'groceryHousehold', offLines: null, offReceipt: false, cached: false })),
    });
    const before = await ana.store.bySpace('linePreference', SHARED);
    for (const auto of [false, true]) await categoriseReceipts(ana.store, ana.repo, [kept!], ask, { version: 'c2', auto, ai: () => true });
    expect((await ana.store.get('receipt', 'r1'))?.lineCats).toMatchObject({ '0': { k: 'groceryDrinks' }, '1': { k: 'groceryHousehold' } });
    expect(await ana.store.bySpace('linePreference', SHARED)).toEqual(before);
  });

  it('a category that became another one takes its preferences along', async () => {
    const ana = newDevice('ana');
    await rememberCorrections(ana.repo, SHARED, [{ ...correction, catId: 'softDrinks' }]);
    await moveCategoriesInSpace(ana.store, ana.repo, SHARED, new Map([['softDrinks', 'coffee']]));
    expect(await preferred(ana, SHARED)).toBe('coffee');
  });
});
