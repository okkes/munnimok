// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { accountLinkId, mirrorTxId, txMetaId } from '@/domain/feedIds';
import type { ServerSpaceLink } from '@/features/accounts/feedGateway';
import type { AccountType } from '@/db/types';
import { writeMark } from '@/domain/autoFill';
import { reconcileSpaceLinks } from './accountAttach';
import { repairDanglingCounterparties } from './accountRelease';
import { applyMerge, applyReconcile, buildMergePlan, buildReconcilePlan } from './reconcile';

// the server's attachments, as the merge leaves them for the next start to read
const server = vi.hoisted(() => ({ links: [] as (ServerSpaceLink & { spaceId: string })[] }));
vi.mock('@/features/accounts/feedGateway', () => ({
  fetchSpaceLinks: vi.fn(async (spaceId: string) => server.links.filter((l) => l.spaceId === spaceId)),
  attachAccount: vi.fn(async (spaceId: string, feedSpaceId: string, accountId: string, historyFrom?: string, type?: AccountType) => {
    if (server.links.some((l) => l.spaceId === spaceId && l.feedSpaceId === feedSpaceId && l.accountId === accountId)) return;
    server.links.push({ id: `srv-${spaceId}-${accountId}`, spaceId, feedSpaceId, accountId, historyFrom: historyFrom ?? '', type: type ?? 'checking' });
  }),
  detachAccount: vi.fn(async (spaceId: string, id: string) => {
    const at = server.links.findIndex((l) => l.spaceId === spaceId && l.id === id);
    if (at >= 0) server.links.splice(at, 1);
  }),
}));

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
    await repo.upsert('receiptLink', SPACE, 'rcpt-2', { receiptId: 'photo-2', feedSpaceId: SPACE, txId: 'L1', alsoTxIds: ['I1'] });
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
    expect(await store.get('receiptLink', 'rcpt-2')).toMatchObject({ txId: 'L1', alsoTxIds: ['L2'] });
    expect((await store.get('transaction', 'I1'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'I2'))?.deleted).toBe(0);
    expect((await store.get('transaction', 'I3'))?.deleted).toBe(0);
    const salary = await store.get('txMeta', txMetaId(SPACE, 'L3'));
    expect(salary?.reimbursements).toEqual([{ txId: 'I2', amountCents: 500 }, { txId: 'L2', amountCents: 100 }]);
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
    const pairPlan = (await buildMergePlan(store, 'IA', 'BA'))!;
    expect(pairPlan.guarded.map((r) => r.id).sort((a, b) => a.localeCompare(b))).toEqual([...worked].sort((a, b) => a.localeCompare(b)));
    expect(pairPlan.mismatched.map((r) => r.id).sort((a, b) => a.localeCompare(b))).toEqual(['N-fill', 'N-none']);

    // a note written after the plan was read counts too
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'N-none'), { txId: 'N-none', needsReview: 1, notes: 'just now' });
    const result = await applyReconcile(store, repo, SPACE, pairPlan, new Set());
    expect(result).toEqual({ migrated: 0, removed: 1, guarded: 9 });
    for (const id of [...worked, 'N-none']) expect((await store.get('transaction', id))?.deleted).toBe(0);
    expect((await store.get('transaction', 'N-fill'))?.deleted).toBe(1);
  });

  it('a merge keeps the worked rows on the imported account, keeps that account while it holds them, and says so', async () => {
    const { store, repo, worked } = await unmatchedWork();
    const plan = (await buildMergePlan(store, 'IA', 'BA'))!;
    const result = await applyMerge(store, repo, SPACE, { importedAccountId: 'IA', bankAccountId: 'BA' }, plan, new Set());
    expect(result).toMatchObject({ removed: 2, guarded: 8 });
    for (const id of worked) expect(await store.get('transaction', id)).toMatchObject({ accountId: 'IA', deleted: 0 });
    expect((await store.get('account', 'IA'))?.deleted).toBe(0);
    expect((await store.get('accountLink', 'link-w'))?.accountId).toBe('BA');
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

  it('#311 r4: applyMerge reconciles the PAIR, moves the surviving history, repoints links and retires the imported account', async () => {
    const store = new DexieBackend(new MunniDB(`munni_rec_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rec3'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('space', FEED, FEED, { name: 'feed', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('account', FEED, 'BA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    await repo.upsert('account', FEED, 'IA', { name: 'Import', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    const bank = { accountId: 'BA', currency: 'EUR', needsReview: 0 as const };
    const imp = { ...bank, accountId: 'IA' };
    await repo.upsert('transaction', FEED, 'ML0', { ...bank, date: '2026-06-01', amountCents: -100, merchant: 'X', importRef: 'REF-M0' });
    await repo.upsert('transaction', FEED, 'ML1', { ...bank, date: '2026-06-10', amountCents: -1200, merchant: 'SHELL', importRef: 'REF-M1' });
    await repo.upsert('transaction', FEED, 'ML9', { ...bank, date: '2026-06-20', amountCents: -200, merchant: 'Y', importRef: 'REF-M9' });
    await repo.upsert('transaction', FEED, 'MI1', { ...imp, date: '2026-06-10', amountCents: -1200, merchant: 'Shell station', importRef: 'ing:m:1' });
    await repo.upsert('transaction', FEED, 'MI2', { ...imp, date: '2026-06-12', amountCents: -999, merchant: 'GHOST', importRef: 'ing:m:2' });
    await repo.upsert('transaction', FEED, 'MI3', { ...imp, date: '2023-01-05', amountCents: -700, merchant: 'OLD', importRef: 'ing:m:3' });
    await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'MI1'), { txId: 'MI1', catId: 'transport', needsReview: 0 });
    await repo.upsert('accountLink', SPACE, 'link-m', { feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01' });

    const plan = (await buildMergePlan(store, 'IA', 'BA'))!;
    expect(plan.matches.map((m) => [m.imported.id, m.linked.id])).toEqual([['MI1', 'ML1']]);
    expect(plan.kept.map((r) => r.id)).toEqual(['MI3']);

    const result = await applyMerge(store, repo, SPACE, { importedAccountId: 'IA', bankAccountId: 'BA' }, plan, new Set());
    expect(result).toMatchObject({ migrated: 1, removed: 2, moved: 1 });
    expect((await store.get('txMeta', txMetaId(SPACE, 'ML1')))?.catId).toBe('transport');
    expect((await store.get('transaction', 'MI1'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'MI2'))?.deleted).toBe(1);
    expect(await store.get('transaction', 'MI3')).toMatchObject({ accountId: 'BA', deleted: 0 });
    expect((await store.get('accountLink', 'link-m'))?.accountId).toBe('BA');
    expect((await store.get('account', 'IA'))?.deleted).toBe(1);
    expect((await store.get('account', 'BA'))?.deleted).toBe(0);
  });

  it('an ING card books days after the purchase: its rows pair across up to two weeks, a current account’s do not', async () => {
    const store = new DexieBackend(new MunniDB(`munni_rec_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rec-card'), { trackOutbox: false });
    const card = { type: 'credit' as const, currency: 'EUR', balanceCents: 0 };
    await repo.upsert('account', FEED, 'CB', { ...card, name: 'Card', source: 'connector', provider: 'ing-nl' });
    await repo.upsert('account', FEED, 'CI', { ...card, name: 'Card file', source: 'camt053' });
    await repo.upsert('account', FEED, 'PB', { ...card, type: 'checking', name: 'Bank', source: 'connector' });
    await repo.upsert('account', FEED, 'PI', { ...card, type: 'checking', name: 'Import', source: 'camt053' });
    const row = (id: string, accountId: string, date: string, importRef: string) =>
      repo.upsert('transaction', FEED, id, { accountId, date, amountCents: -4200, currency: 'EUR', merchant: 'Bookshop', needsReview: 1, importRef });
    for (const [prefix, bank, file, ref] of [['C', 'CB', 'CI', 'ing:card:'], ['P', 'PB', 'PI', 'ing:x:']]) {
      await repo.upsert('transaction', FEED, `${prefix}0`, { accountId: bank, date: '2026-06-01', amountCents: -100, currency: 'EUR', merchant: 'X', needsReview: 1, importRef: `${prefix}-0` });
      await repo.upsert('transaction', FEED, `${prefix}9`, { accountId: bank, date: '2026-06-30', amountCents: -200, currency: 'EUR', merchant: 'Y', needsReview: 1, importRef: `${prefix}-9` });
      await row(`${prefix}L`, bank, '2026-06-20', `${prefix}-L`);
      await row(`${prefix}I`, file, '2026-06-10', `${ref}1`);
    }

    expect((await buildMergePlan(store, 'CI', 'CB'))!.matches.map((m) => [m.imported.id, m.linked.id])).toEqual([['CI', 'CL']]);
    const current = (await buildMergePlan(store, 'PI', 'PB'))!;
    expect(current.matches).toEqual([]);
    expect(current.mismatched.map((r) => r.id)).toEqual(['PI']);
  });

  it('#505:a space the person only reads is left as it is — the merge finishes for the spaces they may write', async () => {
    const READ = 'space-read';
    const store = new DexieBackend(new MunniDB(`munni_rec_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const seed = new Repo(store, new HlcClock('rec4'), { trackOutbox: false });
    for (const id of [SPACE, READ, FEED]) await seed.upsert('space', id, id, { name: id, kind: 'personal', currency: 'EUR', periodType: 'month' });
    await seed.upsert('account', FEED, 'BA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    await seed.upsert('account', FEED, 'IA', { name: 'Import', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    const bank = { accountId: 'BA', currency: 'EUR', needsReview: 0 as const };
    const imp = { ...bank, accountId: 'IA' };
    await seed.upsert('transaction', FEED, 'ML0', { ...bank, date: '2026-06-01', amountCents: -100, merchant: 'X', importRef: 'REF-M0' });
    await seed.upsert('transaction', FEED, 'ML1', { ...bank, date: '2026-06-10', amountCents: -1200, merchant: 'SHELL', importRef: 'REF-M1' });
    await seed.upsert('transaction', FEED, 'ML9', { ...bank, date: '2026-06-20', amountCents: -200, merchant: 'Y', importRef: 'REF-M9' });
    await seed.upsert('transaction', FEED, 'MI1', { ...imp, date: '2026-06-10', amountCents: -1200, merchant: 'Shell station', importRef: 'ing:m:1' });
    await seed.upsert('transaction', FEED, 'MI2', { ...imp, date: '2026-06-12', amountCents: -999, merchant: 'GHOST', importRef: 'ing:m:2' });
    await seed.upsert('transaction', FEED, 'MI3', { ...imp, date: '2023-01-05', amountCents: -700, merchant: 'OLD', importRef: 'ing:m:3' });
    // both spaces attached the imported account and filed its row; the read-only one holds a receipt and a refund link on it too
    for (const space of [SPACE, READ]) {
      await seed.upsert('txMeta', space, txMetaId(space, 'MI1'), { txId: 'MI1', catId: 'transport', needsReview: 0 });
      await seed.upsert('accountLink', space, `link-${space}`, { feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01' });
    }
    await seed.upsert('receiptLink', READ, 'rcpt-read', { receiptId: 'photo-read', feedSpaceId: READ, txId: 'MI1' });
    await seed.upsert('txMeta', READ, txMetaId(READ, 'ML9'), { txId: 'ML9', catId: 'salary', needsReview: 0, reimbursements: [{ txId: 'MI2', amountCents: 500 }] });

    // the app's repo: writes into a space this identity only reads are refused
    const repo = new Repo(store, new HlcClock('rec4-device'), { trackOutbox: true, readOnly: (id) => id === READ });
    const plan = (await buildMergePlan(store, 'IA', 'BA'))!;
    const result = await applyMerge(store, repo, SPACE, { importedAccountId: 'IA', bankAccountId: 'BA' }, plan, new Set());

    // the refund the read-only space holds on MI2 is its writers' work: the row and so its account stay
    expect(result).toMatchObject({ migrated: 1, removed: 1, moved: 1, guarded: 1 });
    expect((await store.get('txMeta', txMetaId(SPACE, 'ML1')))?.catId).toBe('transport');
    expect((await store.get('accountLink', `link-${SPACE}`))?.accountId).toBe('BA');
    expect((await store.get('transaction', 'MI2'))?.deleted).toBe(0);
    expect((await store.get('account', 'IA'))?.deleted).toBe(0);
    // nothing was written where the person only reads: its rows are its writers' to move
    expect(await store.get('txMeta', txMetaId(READ, 'ML1'))).toBeUndefined();
    expect((await store.get('accountLink', `link-${READ}`))?.accountId).toBe('IA');
    expect((await store.get('receiptLink', 'rcpt-read'))?.txId).toBe('MI1');
    expect((await store.outboxAll()).some((op) => op.spaceId === READ)).toBe(false);
  });
});

describe('#238: a merge sticks', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
    server.links.splice(0);
  });

  const PAIR = { importedAccountId: 'IA', bankAccountId: 'BA' };

  // a real feed has no space row; the space attaches the imported account, on the server too
  async function merged() {
    const store = new DexieBackend(new MunniDB(`munni_rec238_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('m238'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('account', FEED, 'BA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    await repo.upsert('account', FEED, 'IA', { name: 'Import', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    await repo.upsert('account', SPACE, 'SAV', { name: 'Savings', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 100_000 });
    await repo.upsert('account', SPACE, 'WAL', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
    const bank = { accountId: 'BA', currency: 'EUR', needsReview: 1 as const };
    const imp = { ...bank, accountId: 'IA' };
    await repo.upsert('transaction', FEED, 'ML0', { ...bank, date: '2026-06-01', amountCents: -100, merchant: 'X', importRef: 'REF-M0' });
    await repo.upsert('transaction', FEED, 'ML1', { ...bank, date: '2026-06-10', amountCents: -1200, merchant: 'SHELL', importRef: 'REF-M1' });
    await repo.upsert('transaction', FEED, 'ML5', { ...bank, date: '2026-06-15', amountCents: -5000, merchant: 'Spaarrekening', importRef: 'REF-M5' });
    await repo.upsert('transaction', FEED, 'ML9', { ...bank, date: '2026-06-20', amountCents: -200, merchant: 'Y', importRef: 'REF-M9' });
    await repo.upsert('transaction', FEED, 'MI1', { ...imp, date: '2026-06-10', amountCents: -1200, merchant: 'Shell station', importRef: 'ing:m:1' });
    await repo.upsert('transaction', FEED, 'MI3', { ...imp, date: '2023-01-05', amountCents: -700, merchant: 'Naar sparen', importRef: 'ing:m:3' });
    await repo.upsert('transaction', FEED, 'MI5', { ...imp, date: '2026-06-15', amountCents: -5000, merchant: 'Spaarrekening', importRef: 'ing:m:5' });
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01', type: 'checking' });
    server.links.push({ id: 'srv-ia', spaceId: SPACE, feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01', type: 'checking' });

    const feedRow = (id: string) => ({ id, spaceId: SPACE, feedSpaceId: FEED, needsReview: 0 as const });
    await writeTxTransform(repo, feedRow('MI1'), { catId: 'transport', needsReview: 0 });
    // transfers to the savings account: each mints its counter leg there, naming the imported account
    await writeTxTransform(repo, feedRow('MI5'), { catId: 'savingDeposit', linkedAccountId: 'SAV', needsReview: 0 });
    await writeTxTransform(repo, feedRow('MI3'), { catId: 'savingDeposit', linkedAccountId: 'SAV', needsReview: 0 });
    // the wallet's cash went into the imported account, whole and as one part of a split
    const cash = { accountId: 'WAL', currency: 'EUR', needsReview: 0 as const, catId: 'transferOut' };
    await repo.upsert('transaction', SPACE, 'R1', { ...cash, date: '2026-06-11', amountCents: -2000, merchant: 'Storting', linkedAccountId: 'IA' });
    await repo.upsert('transaction', SPACE, 'R2', {
      ...cash, date: '2026-06-12', amountCents: -500, merchant: 'Markt',
      splits: [{ id: 'p1', catId: 'transferOut', amountCents: 300, linkedAccountId: 'IA' }, { id: 'p2', catId: 'groceries', amountCents: 200 }],
    });
    await repo.upsert('recurring', SPACE, 'REC', { name: 'Sparen', catId: 'transferOut', amountCents: 5000, every: 'month', dueDay: 15, active: 1, linkedAccountId: 'IA' });

    const plan = (await buildMergePlan(store, 'IA', 'BA'))!;
    await applyMerge(store, repo, SPACE, PAIR, plan, new Set(), { syncing: true });
    return { store, repo };
  }

  it('the next start reads the bank account from the server and the space keeps it, rows included', async () => {
    const { store, repo } = await merged();
    expect(server.links.map((l) => l.accountId)).toEqual(['BA']);

    await reconcileSpaceLinks(store, repo, SPACE);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('BA');
    const ids = (await visibleTransactions(store, SPACE)).filter((tx) => tx.feedSpaceId === FEED).map((tx) => tx.id);
    expect(ids).toEqual(expect.arrayContaining(['ML1', 'ML5', 'MI3']));
  });

  it('a transfer pair and every reference to the imported account move to the bank account', async () => {
    const { store } = await merged();
    // the matched row's pair: the bank row carries the link and mints its own leg, the import's leg goes
    expect(await store.get('txMeta', txMetaId(SPACE, 'ML5'))).toMatchObject({ linkedAccountId: 'SAV', transferPeerId: mirrorTxId('ML5'), needsReview: 0 });
    expect(await store.get('transaction', mirrorTxId('ML5'))).toMatchObject({ accountId: 'SAV', linkedAccountId: 'BA', transferPeerId: 'ML5', deleted: 0 });
    expect((await store.get('transaction', mirrorTxId('MI5')))?.deleted).toBe(1);
    // its two legs' share of the savings balance: the swap moves nothing
    expect((await store.get('account', 'SAV'))?.balanceCents).toBe(105_700);
    // the moved row keeps its pair, whose leg now names the bank account
    expect(await store.get('transaction', 'MI3')).toMatchObject({ accountId: 'BA', deleted: 0 });
    expect(await store.get('transaction', mirrorTxId('MI3'))).toMatchObject({ linkedAccountId: 'BA', transferPeerId: 'MI3', deleted: 0 });
    expect((await store.get('transaction', 'R1'))?.linkedAccountId).toBe('BA');
    expect((await store.get('transaction', 'R2'))?.splits?.find((p) => p.id === 'p1')?.linkedAccountId).toBe('BA');
    expect((await store.get('recurring', 'REC'))?.linkedAccountId).toBe('BA');
  });

  it('nothing the merge moved goes back to the review at the next start', async () => {
    const { store, repo } = await merged();
    await repairDanglingCounterparties(store, repo);
    expect(await store.get('transaction', 'R1')).toMatchObject({ linkedAccountId: 'BA', needsReview: 0 });
    expect(await store.get('transaction', 'R2')).toMatchObject({ needsReview: 0 });
    expect(await store.get('txMeta', txMetaId(SPACE, 'MI3'))).toMatchObject({ linkedAccountId: 'SAV', needsReview: 0 });
    expect(await store.get('transaction', mirrorTxId('MI3'))).toMatchObject({ linkedAccountId: 'BA', needsReview: 0 });
  });
});
