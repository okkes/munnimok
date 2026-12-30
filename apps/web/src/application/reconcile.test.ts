// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { txMetaId } from '@/domain/feedIds';
import { linkedTxIds } from '@/domain/receiptLink';
import { writeMark } from '@/domain/autoFill';
import { applyReconcile, buildReconcilePlan, planAccounts } from './reconcile';

const FEED = 'feed-1';
const SPACE = 'space-1';

describe('applyReconcile (linked is the truth)', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function seeded() {
    const store = new DexieBackend(new MunniDB(`munni_rec_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rec'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('space', FEED, FEED, { name: 'feed', kind: 'personal', currency: 'EUR', periodType: 'month' });

    const raw = { accountId: 'acct-1', currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', FEED, 'L1', { ...raw, date: '2026-06-01', amountCents: -5000, merchant: 'EDGE', importRef: 'REF-EDGE' });
    await repo.upsert('transaction', FEED, 'L2', { ...raw, date: '2026-06-10', amountCents: -1200, merchant: 'SHELL', importRef: 'REF-B' });
    await repo.upsert('transaction', FEED, 'L3', { ...raw, date: '2026-06-20', amountCents: 90000, merchant: 'EMPLOYER', importRef: 'REF-C'});
    await repo.upsert('transaction', FEED, 'I1', { ...raw, date: '2026-06-10', amountCents: -1200, merchant: 'Shell station', importRef: 'ing:x:1' });
    await repo.upsert('transaction', FEED, 'I2', { ...raw, date: '2026-06-12', amountCents: -999, merchant: 'GHOST', importRef: 'ing:x:2' });
    await repo.upsert('transaction', FEED, 'I3', { ...raw, date: '2023-01-05', amountCents: -700, merchant: 'OLD', importRef: 'ing:x:3' });

    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'I1'), { txId: 'I1', catId: 'transport', needsReview: 0, notes: 'tank beurt' });
    await repo.upsert('receiptLink', SPACE, 'rcpt-1', { receiptId: 'photo-1', feedSpaceId: SPACE, txId: 'I1' });
    await repo.upsert('receiptLink', SPACE, 'rcpt-2', { receiptId: 'photo-2', feedSpaceId: SPACE, txId: 'L1', 'on/I1': 1 });
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'L3'), { txId: 'L3', catId: 'salary', needsReview: 0, reimbursements: [{ txId: 'I2', amountCents: 500 }, { txId: 'I1', amountCents: 100 }] });
    return { store, repo };
  }

  it('migrates edits to the truth row, deletes judged imports, keeps history, re-points links', async () => {
    const { store, repo } = await seeded();
    const plan = (await buildReconcilePlan(store, 'acct-1'))!;
    expect(plan.matches.map((m) => [m.imported.id, m.linked.id])).toEqual([['I1', 'L2']]);
    // the bank lacks I2, but a refund names it: somebody's work, so it stays
    expect(plan.mismatched).toEqual([]);
    expect(plan.guarded.map((r) => r.id)).toEqual(['I2']);
    expect(plan.kept.map((r) => r.id).sort((a, b) => a.localeCompare(b))).toEqual(['I3']);

    const result = await applyReconcile(store, repo, SPACE, plan, new Set());
    expect(result).toEqual({ migrated: 1, removed: 1, guarded: 1 });

    const meta = await store.get('txMeta', txMetaId(SPACE, 'L2'));
    expect(meta).toMatchObject({ txId: 'L2', catId: 'transport', notes: 'tank beurt' });
    expect((await store.get('receiptLink', 'rcpt-1'))?.txId).toBe('L2');
    expect(linkedTxIds((await store.get('receiptLink', 'rcpt-2'))!)).toEqual(['L1', 'L2']);
    expect((await store.get('transaction', 'I1'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'I2'))?.deleted).toBe(0);
    expect((await store.get('transaction', 'I3'))?.deleted).toBe(0);
    const salary = await store.get('txMeta', txMetaId(SPACE, 'L3'));
    expect(salary?.reimbursements).toEqual([{ txId: 'I2', amountCents: 500 }, { txId: 'L2', amountCents: 100 }]);
  });

  it('a write that fails half-way leaves the rows, their work and the queue as they were', async () => {
    const { store } = await seeded();
    const repo = new Repo(store, new HlcClock('rec-queued'), { trackOutbox: true });
    const plan = (await buildReconcilePlan(store, 'acct-1'))!;
    const failing = vi.spyOn(Repo.prototype, 'remove').mockRejectedValue(new Error('storage full'));
    await expect(applyReconcile(store, repo, SPACE, plan, new Set())).rejects.toThrow('storage full');
    failing.mockRestore();
    expect(await store.get('txMeta', txMetaId(SPACE, 'L2'))).toBeUndefined();
    expect((await store.get('receiptLink', 'rcpt-1'))?.txId).toBe('I1');
    expect((await store.get('transaction', 'I1'))?.deleted).toBe(0);
    expect((await store.get('txMeta', txMetaId(SPACE, 'L3')))?.reimbursements).toEqual([{ txId: 'I2', amountCents: 500 }, { txId: 'I1', amountCents: 100 }]);
    expect(await store.outboxAll()).toEqual([]);
  });

  it('an ignored match still falls as a duplicate, but keeps its edits to itself', async () => {
    const { store, repo } = await seeded();
    const plan = (await buildReconcilePlan(store, 'acct-1'))!;
    const result = await applyReconcile(store, repo, SPACE, plan, new Set(['I1']));
    expect(result).toEqual({ migrated: 0, removed: 1, guarded: 1 });
    expect(await store.get('txMeta', txMetaId(SPACE, 'L2'))).toBeUndefined();
    expect((await store.get('transaction', 'I1'))?.deleted).toBe(1);
  });

  async function unmatchedWork() {
    const store = new DexieBackend(new MunniDB(`munni_rec_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rec-work'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('account', FEED, 'BA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', FEED, 'IA', { name: 'Import', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', SPACE, 'wallet', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('accountLink', SPACE, 'link-w', { feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01' });
    const bank = { accountId: 'BA', currency: 'EUR', needsReview: 0 as const, merchant: 'EDGE' };
    await repo.upsert('transaction', FEED, 'B0', { ...bank, date: '2026-06-01', amountCents: -100, importRef: 'REF-0' });
    await repo.upsert('transaction', FEED, 'B9', { ...bank, date: '2026-06-30', amountCents: -200, importRef: 'REF-9' });
    // none of these is at the bank; all but the last two carry somebody's work
    const work: [string, Record<string, unknown>][] = [
      ['W-cat', { catId: 'groceries', needsReview: 0 }],
      ['W-note', { notes: 'for the trip' }],
      ['W-split', { splits: [{ id: 'p1', catId: 'groceries', amountCents: 1001 }] }],
      ['W-event', { eventId: 'ev' }],
      ['W-recurring', { recurringId: 'rec' }],
      ['W-counter', { linkedAccountId: 'wallet' }],
      ['W-refunds', { reimbursements: [{ txId: 'B0', amountCents: 50 }] }],
      ['W-receipt', {}],
      ['N-fill', { catId: 'groceries', autoFill: writeMark(['c'], { catId: 'groceries' }) }],
      ['N-none', {}],
    ];
    for (const [k, [id, meta]] of work.entries()) {
      await repo.upsert('transaction', FEED, id, { accountId: 'IA', currency: 'EUR', needsReview: 1, merchant: id, date: '2026-06-10', amountCents: -(1001 + k), importRef: `ing:w:${k}` });
      if (Object.keys(meta).length > 0) await repo.upsert('txMeta', SPACE, txMetaId(SPACE, id), { txId: id, needsReview: 1, ...meta } as never);
    }
    await repo.upsert('receiptLink', SPACE, 'rcpt-w', { receiptId: 'photo-w', feedSpaceId: SPACE, txId: 'W-receipt' });
    return { store, repo, worked: work.slice(0, 8).map(([id]) => id) };
  }

  it('a row the bank does not have is never deleted while it carries somebody’s work; munni’s own fill is not work', async () => {
    const { store, repo, worked } = await unmatchedWork();
    // the bank's rows sit on another account here: plan the pair, then reconcile it without the merge
    const pairPlan = await planAccounts(store, ['IA', 'BA']);
    expect(pairPlan.guarded.map((r) => r.id).sort((a, b) => a.localeCompare(b))).toEqual([...worked].sort((a, b) => a.localeCompare(b)));
    expect(pairPlan.mismatched.map((r) => r.id).sort((a, b) => a.localeCompare(b))).toEqual(['N-fill', 'N-none']);

    // a note written after the plan was read counts too
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'N-none'), { txId: 'N-none', needsReview: 1, notes: 'just now' });
    const result = await applyReconcile(store, repo, SPACE, pairPlan, new Set());
    expect(result).toEqual({ migrated: 0, removed: 1, guarded: 9 });
    for (const id of [...worked, 'N-none']) expect((await store.get('transaction', id))?.deleted).toBe(0);
    expect((await store.get('transaction', 'N-fill'))?.deleted).toBe(1);
  });

  it('#311 r2 (user): an UNREVIEWED import never comes out reviewed — the bank row’s prediction overlay loses its review claim, keeps its category', async () => {
    const store = new DexieBackend(new MunniDB(`munni_rec_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rec2'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('space', FEED, FEED, { name: 'feed', kind: 'personal', currency: 'EUR', periodType: 'month' });
    const raw = { accountId: 'acct-2', currency: 'EUR', needsReview: 1 as const };
    // flanking bank rows: the coverage's edges are EXCLUSIVE — the
    // matched day must sit strictly inside
    await repo.upsert('transaction', FEED, 'LB0', { ...raw, date: '2026-06-01', amountCents: -100, merchant: 'X', importRef: 'REF-X' });
    await repo.upsert('transaction', FEED, 'LB9', { ...raw, date: '2026-06-20', amountCents: -200, merchant: 'Y', importRef: 'REF-Y' });
    await repo.upsert('transaction', FEED, 'LB', { ...raw, date: '2026-06-10', amountCents: -1500, merchant: 'AH', importRef: 'REF-AH' });
    await repo.upsert('transaction', FEED, 'IB', { ...raw, date: '2026-06-10', amountCents: -1500, merchant: 'Albert Heijn', importRef: 'ing:y:1' });
    // the bank row arrived with a keyword PREDICTION (review claimed done) while its imported twin was never reviewed
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'LB'), { txId: 'LB', catId: 'groceries', needsReview: 0 });

    const plan = (await buildReconcilePlan(store, 'acct-2'))!;
    expect(plan.matches.map((m) => [m.imported.id, m.linked.id])).toEqual([['IB', 'LB']]);
    await applyReconcile(store, repo, SPACE, plan, new Set());

    const linkedMeta = await store.get('txMeta', txMetaId(SPACE, 'LB'));
    expect(linkedMeta?.needsReview).toBe(1); // the import’s verdict travels
    expect(linkedMeta?.catId).toBe('groceries'); // the prediction survives
  });

});
