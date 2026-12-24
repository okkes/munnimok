// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { visibleTransactions } from '@/db/joined';
import { accountLinkId } from '@/domain/feedIds';
import { applyHistoryMove, historyMoveImpact } from './historyStart';

const SPACE = 's1';
const FEED = 'feed1';

describe('history start moves (arc 5)', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  const seeded = async () => {
    const store = new DexieBackend(new MunniDB(`munni_hs_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('hs'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, {
      name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1, historyStartDate: '2026-05-01',
    });
    const base = { accountId: 'a-own', currency: 'EUR', merchant: 'X', txType: 'expense' as const, needsReview: 0 as const };
    await repo.upsert('transaction', SPACE, 'own-in', { ...base, date: '2026-06-01', amountCents: -100 });
    await repo.upsert('transaction', SPACE, 'own-old', { ...base, date: '2026-04-10', amountCents: -200 });
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), {
      feedSpaceId: FEED, accountId: 'a-feed', historyFrom: '2026-05-01', archived: 0,
    });
    const feedBase = { accountId: 'a-feed', currency: 'EUR', merchant: 'BANK', txType: 'expense' as const, needsReview: 0 as const };
    await repo.upsert('transaction', FEED, 'feed-in', { ...feedBase, date: '2026-05-20', amountCents: -300 });
    await repo.upsert('transaction', FEED, 'feed-older', { ...feedBase, date: '2026-04-20', amountCents: -400 });
    return { store, repo };
  };

  it('the display gate hides own rows before the start — stored in full', async () => {
    const { store } = await seeded();
    const visible = (await visibleTransactions(store, SPACE)).map((t) => t.id).sort((a, b) => a.localeCompare(b));
    // own-old (before the gate) and feed-older (behind the link gate) stay stored but unseen
    expect(visible).toEqual(['feed-in', 'own-in']);
  });

  it('counts the consequences in both directions before anything happens', async () => {
    const { store } = await seeded();
    expect(await historyMoveImpact(store, SPACE, '2026-07-01')).toEqual({
      direction: 'newer', feedHiddenCount: 1, manualDeleteCount: 2, surfacedCount: 0,
    });
    expect(await historyMoveImpact(store, SPACE, '2026-04-01')).toEqual({
      direction: 'older', feedHiddenCount: 0, manualDeleteCount: 0, surfacedCount: 2,
    });
    expect((await historyMoveImpact(store, SPACE, '2026-05-01')).direction).toBe('none');
  });

  it('counts a record another source replaced only where the space still shows it', async () => {
    const { store, repo } = await seeded();
    const row = { currency: 'EUR', merchant: 'Shop', txType: 'expense' as const, needsReview: 0 as const };
    // read here: the bank's record took the place of feed-in, so the list shows one row for that payment
    await repo.upsert('transaction', FEED, 'feed-in-bank', { ...row, accountId: 'a-feed', date: '2026-05-21', amountCents: -300 });
    await repo.upsert('transaction', FEED, 'feed-in', { replacedBy: 'feed-in-bank' });
    // not read here: this space keeps its own record of the older payment
    await repo.upsert('transaction', FEED, 'elsewhere', { ...row, accountId: 'a-not-here', date: '2026-04-20', amountCents: -400 });
    await repo.upsert('transaction', FEED, 'feed-older', { replacedBy: 'elsewhere' });

    expect((await historyMoveImpact(store, SPACE, '2026-07-01')).feedHiddenCount).toBe(1);
    expect((await historyMoveImpact(store, SPACE, '2026-04-01')).surfacedCount).toBe(2);
  });

  it('moving newer writes the date, moves every link gate, and tombstones own rows', async () => {
    const { store, repo } = await seeded();
    await applyHistoryMove(store, repo, SPACE, '2026-07-01');
    expect((await store.get('space', SPACE))?.historyStartDate).toBe('2026-07-01');
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.historyFrom).toBe('2026-07-01');
    expect((await store.get('transaction', 'own-in'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'own-old'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'feed-in'))?.deleted).toBe(0);
    expect(await visibleTransactions(store, SPACE)).toHaveLength(0);
  });

  it('moving older deletes nothing — the stored rows simply surface', async () => {
    const { store, repo } = await seeded();
    await applyHistoryMove(store, repo, SPACE, '2026-04-01');
    const visible = (await visibleTransactions(store, SPACE)).map((t) => t.id).sort((a, b) => a.localeCompare(b));
    expect(visible).toEqual(['feed-in', 'feed-older', 'own-in', 'own-old']);
  });

  it('#259: a gateless link falls back to the SPACE start at read time — no heal needed', async () => {
    const { store, repo } = await seeded();
    // device B: the link arrived by sync without a gate and no heal ran yet; the space date must still govern
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feed2'), {
      feedSpaceId: 'feed2', accountId: 'a-feed2', archived: 0,
    });
    const feedBase = { accountId: 'a-feed2', currency: 'EUR', merchant: 'BANK2', txType: 'expense' as const, needsReview: 0 as const };
    await repo.upsert('transaction', 'feed2', 'f2-in', { ...feedBase, date: '2026-05-20', amountCents: -300 });
    await repo.upsert('transaction', 'feed2', 'f2-older', { ...feedBase, date: '2026-04-20', amountCents: -400 });
    const visible = (await visibleTransactions(store, SPACE)).map((t) => t.id).sort((a, b) => a.localeCompare(b));
    expect(visible).toEqual(['f2-in', 'feed-in', 'own-in']);
  });
});
