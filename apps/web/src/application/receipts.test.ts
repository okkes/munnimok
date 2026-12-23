// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { receiptLinkId } from '@/domain/feedIds';
import type { ReceiptRow } from '@/db/types';
import { HlcClock } from '@/sync/hlc';
import { writeReceiptLink } from './receiptLinks';
import { receiptLinkOpsIn } from './receipts';
import type { ReceiptNote } from './receipts';

const SPACE = 'space-a';
const FEED = 'feed-a';
const stores: DexieBackend[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.destroy();
});

async function fixture() {
  const store = new DexieBackend(new MunniDB(`munni_receipts_${Math.random().toString(36).slice(2)}`));
  stores.push(store);
  const repo = new Repo(store, new HlcClock('dev'), { trackOutbox: false });
  for (const id of ['r1', 'r2']) await repo.upsert('receipt', FEED, id, { source: 'shop-a', date: '2026-11-20', totalCents: 1200, merchant: 'Shop A' } as never);
  await writeReceiptLink(repo, SPACE, { id: 'r1', spaceId: FEED }, 't1', false);
  const second = (await store.get('receipt', 'r2')) as ReceiptRow;
  return { store, repo, second };
}

describe('#802: the receipt operations on a set', () => {
  it('a swap made in a set stands or falls with the rest of that set', async () => {
    const { store, repo, second } = await fixture();
    const notes: ReceiptNote[] = [];
    await expect(
      repo.atomic(async (set) => {
        await receiptLinkOpsIn(set, SPACE, notes).swapReceipt(receiptLinkId(SPACE, 'r1'), second, 't1');
        throw new Error('a later step of the set failed');
      }),
    ).rejects.toThrow();
    expect((await store.get('receiptLink', receiptLinkId(SPACE, 'r1')))?.txId).toBe('t1');
    expect(await store.get('receiptLink', receiptLinkId(SPACE, 'r2'))).toBeUndefined();

    notes.length = 0;
    await repo.atomic((set) => receiptLinkOpsIn(set, SPACE, notes).swapReceipt(receiptLinkId(SPACE, 'r1'), second, 't1'));
    expect((await store.get('receiptLink', receiptLinkId(SPACE, 'r2')))?.txId).toBe('t1');
    const left = await store.get('receiptLink', receiptLinkId(SPACE, 'r1'));
    expect(left?.txId ?? null).toBeNull();
    expect(left?.rejectedTxIds).toEqual(['t1']);
    // the history lines are the caller's to write once the set has landed
    expect(notes).toEqual([
      { kind: 'receiptRemove', txIds: ['t1'] },
      { kind: 'receiptAdd', txIds: ['t1'] },
    ]);
  });

  it('picks kept in a set read the link through the set', async () => {
    const { store, repo } = await fixture();
    const linkId = receiptLinkId(SPACE, 'r1');
    await repo.atomic(async (set) => {
      await set.upsert('receiptLink', SPACE, linkId, { picks: { other: [{ line: 1, catId: 'groceries', amountCents: 200 }] } });
      await receiptLinkOpsIn(set, SPACE, []).setPicks(linkId, 't1', [{ line: 0, catId: 'coffee', amountCents: 1000 }]);
    });
    expect((await store.get('receiptLink', linkId))?.picks).toEqual({
      other: [{ line: 1, catId: 'groceries', amountCents: 200 }],
      t1: [{ line: 0, catId: 'coffee', amountCents: 1000 }],
    });
  });
});
