// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { cursorKey } from '@/sync/drain';
import { HlcClock } from '@/sync/hlc';
import { graphsOf, putGraphs } from '@/test/graphs';
import { pickedFields, tickedFields } from '@/test/ticks';
import { BAND_ACCOUNTS_SET } from '@/domain/balanceBand';
import { GOAL_POOL_SET } from '@/domain/goals';
import { PLAN_POOL_SET } from '@/domain/planning';
import { SPEND_ACCOUNTS_SET } from '@/domain/safeToSpend';
import { tickedIn } from '@/domain/tickSet';
import { historyTransactions, visibleAccounts, visibleTransactions, writeTxTransform } from '@/db/joined';
import { accountLinkId, mintId, txMetaId } from '@/domain/feedIds';
import type { ServerSpaceLink } from '@/features/accounts/feedGateway';
import type { AccountRow, AccountType } from '@/db/types';
import { reconcileSpaceLinks } from './accountAttach';
import { settleCounterEntry } from './counterEntry';
import { linkEntries } from './entryLink';
import { NO_RATES } from './mirrorMint';
import { txAsStored } from './txRecord';
import { repairDanglingCounterparties } from './accountRelease';
import {
  GIVE_UP_DAYS,
  GIVE_UP_TRIES,
  RETRY_FIRST_GAP_MS,
  applyAccountMerge,
  deleteOldData,
  finishMergesOnServer,
  finishMergesThenMirror,
  leaveMergeAsOthersHaveIt,
  overlapOfAccounts,
  planMerge,
  replacedPairs,
  retryMergesNow,
  spacesAwaitingMerge,
  stayingSide,
  takePairApart,
  unfinishedMerges,
  watchMergeRetries,
} from './accountMerge';
import type { MergeSide } from './accountMerge';
import { shownBalanceIn } from '@/test/balances';

// the server's attachments, as the merge leaves them for the next start to read
const server = vi.hoisted(() => ({ links: [] as (ServerSpaceLink & { spaceId: string })[], down: false, refuse: 0, attaches: 0 }));
vi.mock('@/features/accounts/feedGateway', () => {
  class AttachRefused extends Error {
    constructor(readonly status: number) {
      super(`attach failed (${status})`);
    }
  }
  return {
    AttachRefused,
    fetchSpaceLinks: vi.fn(async (spaceId: string) => server.links.filter((l) => l.spaceId === spaceId)),
    attachAccount: vi.fn(async (spaceId: string, feedSpaceId: string, accountId: string, historyFrom?: string, type?: AccountType) => {
      server.attaches += 1;
      if (server.down) throw new TypeError('Failed to fetch');
      if (server.refuse) throw new AttachRefused(server.refuse);
      // the server answers a repeated attach as it answered the first: the link is there, nothing changes
      if (server.links.some((l) => l.spaceId === spaceId && l.feedSpaceId === feedSpaceId && l.accountId === accountId)) return;
      server.links.push({ id: `srv-${spaceId}-${accountId}`, spaceId, feedSpaceId, accountId, historyFrom: historyFrom ?? '', type: type ?? 'checking' });
    }),
    detachAccount: vi.fn(async (spaceId: string, id: string) => {
      const at = server.links.findIndex((l) => l.spaceId === spaceId && l.id === id);
      if (at >= 0) server.links.splice(at, 1);
      return true;
    }),
  };
});

const DAY = 86_400_000;
const FEED = 'feed-1';
const SPACE = 'space-1';
const READ = 'space-read';
const stores: DexieBackend[] = [];

afterEach(async () => {
  for (const s of stores.splice(0)) await s.destroy();
  server.links.splice(0);
  server.down = false;
  server.refuse = 0;
  server.attaches = 0;
});

function device(name: string, readOnly?: string) {
  const store = new DexieBackend(new MunniDB(`munni_merge_${name}_${Math.random().toString(36).slice(2)}`));
  stores.push(store);
  const repo = new Repo(store, new HlcClock(name), { trackOutbox: true, readOnly: (id) => id === readOnly });
  const seeder = new Repo(store, new HlcClock(`${name}-seed`), { trackOutbox: false });
  return { store, repo, seeder };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort((a, b) => a.localeCompare(b));

/** a statement-fed account beside the bank's in one feed; the space shows the file's, on the server too */
async function sameFeed({ known = true }: { known?: boolean } = {}) {
  const { store, repo, seeder } = device('same');
  // the server has answered for the space before: what it refuses there is its last word
  if (known) await store.metaPut(cursorKey(SPACE), 1);
  await seeder.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', ...tickedFields(BAND_ACCOUNTS_SET, ['IA', 'SAV']), ...pickedFields(GOAL_POOL_SET, ['IA', 'SAV']), ...pickedFields(PLAN_POOL_SET, ['IA', 'WAL']), ...pickedFields(SPEND_ACCOUNTS_SET, ['BA', 'IA']) } as never);
  await putGraphs(seeder, SPACE, { spending: [{ id: 'g', name: 'G', catIds: [], accountIds: ['IA', 'BA'] }], cashflow: [{ id: 'f', name: 'F', accountIds: ['IA', 'SAV'] }], allExpenses: ['IA'] });
  await seeder.upsert('account', FEED, 'BA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: 'NL00TEST0123456789' });
  await seeder.upsert('account', FEED, 'IA', { name: 'Import', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: 'NL00TEST0123456789' });
  await seeder.upsert('account', SPACE, 'SAV', { name: 'Savings', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 100_000, openingCents: 100_000 });
  await seeder.upsert('account', SPACE, 'WAL', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
  const bank = { accountId: 'BA', currency: 'EUR', needsReview: 1 as const };
  const imp = { ...bank, accountId: 'IA' };
  await seeder.upsert('transaction', FEED, 'ML0', { ...bank, date: '2026-06-01', amountCents: -100, merchant: 'X', importRef: 'REF-M0' });
  await seeder.upsert('transaction', FEED, 'ML1', { ...bank, date: '2026-06-10', amountCents: -1200, merchant: 'SHELL', importRef: 'REF-M1' });
  await seeder.upsert('transaction', FEED, 'ML5', { ...bank, date: '2026-06-15', amountCents: -5000, merchant: 'Spaarrekening', importRef: 'REF-M5' });
  await seeder.upsert('transaction', FEED, 'ML7', { ...bank, date: '2026-06-13', amountCents: 90_000, merchant: 'EMPLOYER', importRef: 'REF-M7' });
  await seeder.upsert('transaction', FEED, 'ML9', { ...bank, date: '2026-06-20', amountCents: -200, merchant: 'Y', importRef: 'REF-M9' });
  await seeder.upsert('transaction', FEED, 'MI1', { ...imp, date: '2026-06-11', amountCents: -1200, merchant: 'Shell station', importRef: 'ing:m:1' });
  await seeder.upsert('transaction', FEED, 'MI2', { ...imp, date: '2026-06-12', amountCents: -999, merchant: 'GHOST', importRef: 'ing:m:2' });
  await seeder.upsert('transaction', FEED, 'MI3', { ...imp, date: '2023-01-05', amountCents: -700, merchant: 'Naar sparen', importRef: 'ing:m:3' });
  await seeder.upsert('transaction', FEED, 'MI5', { ...imp, date: '2026-06-15', amountCents: -5000, merchant: 'Spaarrekening', importRef: 'ing:m:5' });
  await seeder.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01', type: 'checking' });
  server.links.push({ id: 'srv-ia', spaceId: SPACE, feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01', type: 'checking' });

  const feedRow = (id: string) => ({ id, spaceId: SPACE, feedSpaceId: FEED, needsReview: 0 as const });
  await writeTxTransform(seeder, feedRow('MI1'), { catId: 'transport', notes: 'tank', needsReview: 0 });
  // transfers to the savings account: each mints its counter leg there, naming the imported account
  await writeTxTransform(seeder, feedRow('MI5'), { catId: 'savingDeposit', linkedAccountId: 'SAV', needsReview: 0 });
  await writeTxTransform(seeder, feedRow('MI3'), { catId: 'savingDeposit', linkedAccountId: 'SAV', needsReview: 0 });
  // a receipt on the file's row, and the salary paying part of it back
  await seeder.upsert('receiptLink', SPACE, 'rcpt', { receiptId: 'photo', feedSpaceId: SPACE, txId: 'MI1' });
  await writeTxTransform(seeder, feedRow('ML7'), { catId: 'salary', reimbursements: [{ txId: 'MI1', amountCents: 300 }], needsReview: 0 });
  // the wallet's cash went into the imported account, whole and as one part of a split
  const cash = { accountId: 'WAL', currency: 'EUR', needsReview: 0 as const, catId: 'transferOut' };
  await seeder.upsert('transaction', SPACE, 'R1', { ...cash, date: '2026-06-11', amountCents: -2000, merchant: 'Storting', linkedAccountId: 'IA' });
  await seeder.upsert('transaction', SPACE, 'R2', {
    ...cash, date: '2026-06-12', amountCents: -500, merchant: 'Markt',
    splits: [{ id: 'p1', catId: 'transferOut', amountCents: 300, linkedAccountId: 'IA' }, { id: 'p2', catId: 'groceries', amountCents: 200 }],
  });
  await seeder.upsert('recurring', SPACE, 'REC', { name: 'Sparen', catId: 'transferOut', amountCents: 5000, every: 'month', dueDay: 15, active: 1, linkedAccountId: 'IA' });
  await seeder.upsert('holding', SPACE, 'H1', { name: 'Fund', assetClass: 'etf', currency: 'EUR', accountId: 'IA' });
  return { store, repo };
}

describe('"Merge into…": the old account folds into the one that stays', () => {
  it('plans from the staying account’s first day: pairs by the one rule, the rest named on its side, nothing in both lists', async () => {
    const { store } = await sameFeed();
    const plan = (await planMerge(store, 'IA', 'BA'))!;
    expect(plan.proposed).toBe('2026-06-01');
    expect(plan.overlap).toEqual({ from: '2026-06-01', to: '2026-06-15' });
    expect(plan.pairs.map((p) => [p.left.id, p.right.id])).toEqual([['MI1', 'ML1'], ['MI5', 'ML5']]);
    expect(plan.pairs[0].differences.map((d) => d.field)).toEqual(['date', 'counterparty']);
    expect(ids(plan.onlyOld)).toEqual(['MI2']);
    expect(ids(plan.onlyStay)).toEqual(['ML7']);
    // a row is either paired or listed on its own side, never both
    const paired = new Set(plan.pairs.flatMap((p) => [p.left.id, p.right.id]));
    expect([...plan.onlyOld, ...plan.onlyStay].some((row) => paired.has(row.id))).toBe(false);
    expect(await overlapOfAccounts(store, 'IA', 'BA')).toMatchObject({ pairs: 2, onlyHere: 1, onlyThere: 1 });
  });

  it('moves the space on the server first, then folds: the history reads as the bank account’s, the doubles hide behind it', async () => {
    const { store, repo } = await sameFeed();
    const outcome = await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    expect(outcome).toEqual({ replaced: 2, kept: 1, unconfirmed: 0, spaces: 1, serverWaiting: 0, serverFailed: 0 });
    expect(server.links.map((l) => l.accountId)).toEqual(['BA']);
    // the next start reads the bank account from the server and keeps it
    await reconcileSpaceLinks(store, repo, SPACE);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('BA');

    expect(await store.get('account', 'IA')).toMatchObject({ mergedInto: 'BA', mergedFrom: '2026-06-01', deleted: 0 });
    const shown = (await visibleTransactions(store, SPACE)).filter((tx) => tx.feedSpaceId === FEED);
    expect(ids(shown)).toEqual(['MI2', 'MI3', 'ML0', 'ML1', 'ML5', 'ML7', 'ML9']);
    expect(shown.every((tx) => tx.accountId === 'BA')).toBe(true);
    expect((await visibleAccounts(store, SPACE)).map((a) => a.id).sort((a, b) => a.localeCompare(b))).toEqual(['BA', 'SAV', 'WAL']);
    expect(await store.get('transaction', 'MI1')).toMatchObject({ replacedBy: 'ML1', deleted: 0 });

    // the work moved with the row: category, note, receipt, the refund naming it
    expect(await store.get('txMeta', txMetaId(SPACE, 'ML1'))).toMatchObject({ catId: 'transport', notes: 'tank', carriedFrom: 'MI1' });
    expect((await store.get('receiptLink', 'rcpt'))?.txId).toBe('ML1');
    expect((await store.get('txMeta', txMetaId(SPACE, 'ML7')))?.reimbursements).toEqual([{ txId: 'ML1', amountCents: 300 }]);
    const lines = (await store.bySpace('activity', SPACE)).filter((a) => a.deleted === 0).map((a) => [a.kind, a.detail, a.detail2 ?? null]);
    expect(lines).toEqual(expect.arrayContaining([['accountMerge', 'Import', 'Bank'], ['rowsReplaced', '2', null]]));
  });

  it('a transfer pair, every counterparty and every pick of the old account in the space’s settings name the staying one', async () => {
    const { store, repo } = await sameFeed();
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    // the matched row's pair: the bank row carries the link and mints its own leg, the import's leg goes
    expect(await store.get('txMeta', txMetaId(SPACE, 'ML5'))).toMatchObject({ linkedAccountId: 'SAV', transferPeerId: mintId('ML5', 'SAV') });
    expect(await store.get('transaction', mintId('ML5', 'SAV'))).toMatchObject({ accountId: 'SAV', linkedAccountId: 'BA', deleted: 0 });
    expect((await store.get('transaction', mintId('MI5', 'SAV')))?.deleted).toBe(1);
    expect((await shownBalanceIn(store, 'SAV'))).toBe(105_700);
    // the history row keeps its pair, whose leg now names the staying account
    expect(await store.get('transaction', mintId('MI3', 'SAV'))).toMatchObject({ linkedAccountId: 'BA', transferPeerId: 'MI3', deleted: 0 });
    expect((await store.get('transaction', 'R1'))?.linkedAccountId).toBe('BA');
    expect((await store.get('transaction', 'R2'))?.splits?.find((p) => p.id === 'p1')?.linkedAccountId).toBe('BA');
    expect((await store.get('recurring', 'REC'))?.linkedAccountId).toBe('BA');
    expect((await store.get('holding', 'H1'))?.accountId).toBe('BA');
    const space = await store.get('space', SPACE);
    expect(tickedIn(space!, BAND_ACCOUNTS_SET)).toEqual(['BA', 'SAV']);
    expect(tickedIn(space!, GOAL_POOL_SET)).toEqual(['BA', 'SAV']);
    expect(tickedIn(space!, PLAN_POOL_SET)).toEqual(['BA', 'WAL']);
    expect(tickedIn(space!, SPEND_ACCOUNTS_SET)).toEqual(['BA']);
    const graphs = await graphsOf(store, SPACE);
    expect(graphs.spending[0].accountIds).toEqual(['BA']);
    expect(graphs.cashflow[0].accountIds).toEqual(['BA', 'SAV']);
    expect(graphs.allExpenses).toEqual(['BA']);

    // and nothing goes back to the review at the next start
    await repairDanglingCounterparties(store, repo);
    expect(await store.get('transaction', 'R1')).toMatchObject({ linkedAccountId: 'BA', needsReview: 0 });
    expect(await store.get('txMeta', txMetaId(SPACE, 'MI3'))).toMatchObject({ linkedAccountId: 'SAV', needsReview: 0 });
  });

  it('an entry made by hand on the old account stays its payment’s other side, and meets the bank’s row on the staying one', async () => {
    const { store, repo } = await sameFeed();
    const payment = (await txAsStored(store, SPACE, 'R1'))!;
    await settleCounterEntry(repo, payment, { from: 'IA', make: 'asked', rates: NO_RATES });
    const entry = mintId('R1', 'IA');
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    expect(await store.get('transaction', 'R1')).toMatchObject({ linkedAccountId: 'BA', transferPeerId: entry });
    expect(await store.get('transaction', entry)).toMatchObject({ deleted: 0, accountId: 'BA', amountCents: 2000, transferPeerId: 'R1' });

    await repo.upsert('transaction', FEED, 'ML8', { accountId: 'BA', currency: 'EUR', needsReview: 1, date: '2026-06-11', amountCents: 2000, merchant: 'Storting', importRef: 'REF-M8' });
    expect(await linkEntries(store, repo)).toBe(1);
    expect((await store.get('transaction', 'R1'))?.transferPeerId).toBe('ML8');
    expect(await store.get('txMeta', txMetaId(SPACE, 'ML8'))).toMatchObject({ linkedAccountId: 'WAL', transferPeerId: 'R1' });
  });

  it('munni’s entry on a hand-kept account merged into the bank’s: the matched one pairs its payment with the bank’s row, the other keeps its payment', async () => {
    const { store, repo } = await sameFeed();
    const pot = { accountId: 'WAL', currency: 'EUR', needsReview: 0 as const, catId: 'savingDeposit' };
    for (const [id, date, amountCents] of [['P1', '2026-06-15', -7000], ['P2', '2026-06-16', -8000]] as const) {
      await repo.upsert('transaction', SPACE, id, { ...pot, date, amountCents, merchant: 'Sparen' });
      await writeTxTransform(repo, { id, spaceId: SPACE, needsReview: 0 }, { linkedAccountId: 'SAV' });
    }
    await repo.upsert('transaction', FEED, 'ML8', { accountId: 'BA', currency: 'EUR', needsReview: 1, date: '2026-06-15', amountCents: 7000, merchant: 'Sparen', importRef: 'REF-M8' });
    await applyAccountMerge(store, repo, { oldAccountId: 'SAV', stayAccountId: 'BA', from: '2026-06-15' }, { syncing: false });

    expect(await store.get('transaction', 'P1')).toMatchObject({ linkedAccountId: 'BA', transferPeerId: 'ML8' });
    expect(await store.get('txMeta', txMetaId(SPACE, 'ML8'))).toMatchObject({ linkedAccountId: 'WAL', transferPeerId: 'P1' });
    expect(await store.get('transaction', 'P2')).toMatchObject({ linkedAccountId: 'BA', transferPeerId: mintId('P2', 'SAV') });
    expect(await store.get('transaction', mintId('P2', 'SAV'))).toMatchObject({ deleted: 0, amountCents: 8000, transferPeerId: 'P2' });
  });

  it('one pair taken apart gives everything back — the row, its work, its receipt and the refund naming it; the others stay', async () => {
    const { store, repo } = await sameFeed();
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: false });
    expect((await replacedPairs(store, { id: 'IA', spaceId: FEED })).map((p) => [p.old.id, p.stay?.id])).toEqual([['MI1', 'ML1'], ['MI5', 'ML5']]);

    expect(await takePairApart(store, repo, 'MI1')).toBe(true);
    expect(ids((await visibleTransactions(store, SPACE)).filter((tx) => tx.feedSpaceId === FEED))).toContain('MI1');
    expect(await store.get('txMeta', txMetaId(SPACE, 'MI1'))).toMatchObject({ catId: 'transport', notes: 'tank', deleted: 0 });
    expect((await store.get('receiptLink', 'rcpt'))?.txId).toBe('MI1');
    expect((await store.get('txMeta', txMetaId(SPACE, 'ML7')))?.reimbursements).toEqual([{ txId: 'MI1', amountCents: 300 }]);
    expect((await store.get('txMeta', txMetaId(SPACE, 'ML1')))?.notes ?? null).toBeNull();
    expect((await replacedPairs(store, { id: 'IA', spaceId: FEED })).map((p) => p.old.id)).toEqual(['MI5']);
  });

  it('"delete the old data" removes the hidden copies for good and says so in the space', async () => {
    const { store, repo } = await sameFeed();
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: false });
    const removed = await deleteOldData(store, repo, (await store.get('account', 'IA')) as AccountRow);
    expect(removed).toEqual({ removed: 2, kept: 0 });
    expect((await store.get('transaction', 'MI1'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'MI3'))?.deleted).toBe(0);
    await vi.waitFor(async () => expect((await store.bySpace('activity', SPACE)).some((a) => a.kind === 'oldDataDeleted' && a.detail2 === '2')).toBe(true));
  });

  it('a later cut-over leaves the earlier days untouched and says what would show twice; replacing the overlap too marks what the bank lacks', async () => {
    const { store, repo } = await sameFeed();
    const later = (await planMerge(store, 'IA', 'BA', { from: '2026-06-14' }))!;
    expect(later.pairs.map((p) => p.left.id)).toEqual(['MI5']);
    expect(later.twiceBefore).toBe(1);
    const whole = (await planMerge(store, 'IA', 'BA', { from: '2026-06-14', replaceOverlap: true }))!;
    expect(whole.pairs.map((p) => p.left.id)).toEqual(['MI1', 'MI5']);
    expect(whole.twiceBefore).toBe(0);

    const outcome = await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA', from: '2026-06-14', replaceOverlap: true }, { syncing: false });
    expect(outcome).toMatchObject({ replaced: 2, kept: 1, unconfirmed: 1 });
    expect(await store.get('transaction', 'MI2')).toMatchObject({ unconfirmed: 1, deleted: 0 });
    expect((await store.get('transaction', 'MI3'))?.unconfirmed).toBeUndefined();
    expect((await store.get('account', 'IA'))?.mergedFrom).toBe('2026-06-14');
  });

  it('a write that fails half-way leaves nothing of the merge stored and nothing queued, here or on the server', async () => {
    const { store, repo } = await sameFeed();
    const queued = (await store.outboxAll()).length;
    const upsert = Repo.prototype.upsert;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<Repo['upsert']>) {
      if (args[0] === 'holding') return Promise.reject(new Error('storage full'));
      return upsert.apply(this, args);
    });
    await expect(applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true })).rejects.toThrow('storage full');
    failing.mockRestore();
    expect((await store.get('account', 'IA'))?.mergedInto).toBeUndefined();
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('IA');
    expect((await store.get('transaction', 'MI1'))?.replacedBy).toBeUndefined();
    expect(tickedIn((await store.get('space', SPACE))!, BAND_ACCOUNTS_SET)).toEqual(['IA', 'SAV']);
    expect(await store.outboxAll()).toHaveLength(queued);
    expect(server.links.map((l) => l.accountId)).toEqual(['IA']);
    expect(await finishMergesOnServer(store, repo)).toBe(0);
  });

  it('a server out of reach: the merge lands here, and the server’s part is finished at the next start', async () => {
    const { store, repo } = await sameFeed();
    server.down = true;
    const outcome = await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    expect(outcome).toMatchObject({ replaced: 2, spaces: 1, serverWaiting: 1, serverFailed: 0 });
    expect((await store.get('account', 'IA'))?.mergedInto).toBe('BA');
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('BA');
    expect(server.links.map((l) => l.accountId)).toEqual(['IA']);
    expect(await spacesAwaitingMerge(store)).toEqual([SPACE]);
    const [step] = await unfinishedMerges(store);
    expect(step).toMatchObject({ spaceId: SPACE, oldId: 'IA', stayId: 'BA', state: 'waiting', tries: 1 });
    // still out of reach: the step stays recorded
    const later = step.lastTryAt! + RETRY_FIRST_GAP_MS;
    expect(await finishMergesOnServer(store, repo, { now: later })).toBe(1);

    server.down = false;
    expect(await finishMergesOnServer(store, repo, { now: later + 2 * RETRY_FIRST_GAP_MS })).toBe(0);
    expect(server.links.map((l) => l.accountId)).toEqual(['BA']);
    expect(await spacesAwaitingMerge(store)).toEqual([]);
    expect(await unfinishedMerges(store)).toEqual([]);
    await reconcileSpaceLinks(store, repo, SPACE);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('BA');
  });

  it('a step out of reach is asked again only after a gap that grows with every try, never at once', async () => {
    const { store, repo } = await sameFeed();
    server.down = true;
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    const first = (await unfinishedMerges(store))[0].lastTryAt!;
    const asked = server.attaches;
    // a start or a returning connection right after the try leaves the step alone
    expect(await finishMergesOnServer(store, repo, { now: first + 1000 })).toBe(1);
    expect(server.attaches).toBe(asked);
    await finishMergesOnServer(store, repo, { now: first + RETRY_FIRST_GAP_MS });
    expect(server.attaches).toBe(asked + 1);
    expect((await unfinishedMerges(store))[0]).toMatchObject({ tries: 2, lastTryAt: first + RETRY_FIRST_GAP_MS });
    // the second gap is twice the first
    await finishMergesOnServer(store, repo, { now: first + 2 * RETRY_FIRST_GAP_MS });
    expect(server.attaches).toBe(asked + 1);
    await finishMergesOnServer(store, repo, { now: first + 3 * RETRY_FIRST_GAP_MS });
    expect(server.attaches).toBe(asked + 2);
  });

  it('a connection that returns asks a waiting step again once its gap has passed', async () => {
    const { store, repo } = await sameFeed();
    server.down = true;
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    const tried = (await unfinishedMerges(store))[0].lastTryAt!;
    const stop = watchMergeRetries(store, repo);
    try {
      server.down = false;
      vi.spyOn(Date, 'now').mockReturnValue(tried + RETRY_FIRST_GAP_MS);
      globalThis.dispatchEvent(new Event('online'));
      await vi.waitFor(async () => expect(await unfinishedMerges(store)).toEqual([]));
      expect(server.links.map((l) => l.accountId)).toEqual(['BA']);
    } finally {
      stop();
      vi.restoreAllMocks();
    }
  });

  it('an answer that tries cannot change ends the step at once, says so in the space, and the start leaves the merge standing', async () => {
    const { store, repo } = await sameFeed();
    server.refuse = 403;
    const outcome = await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    expect(outcome).toMatchObject({ serverWaiting: 0, serverFailed: 1 });
    expect((await unfinishedMerges(store))[0]).toMatchObject({ spaceId: SPACE, oldId: 'IA', stayId: 'BA', state: 'failed', why: 'refused' });
    await vi.waitFor(async () => {
      const lines = (await store.bySpace('activity', SPACE)).filter((a) => a.kind === 'accountMergeUnfinished');
      expect(lines.map((a) => [a.detail, a.detail2])).toEqual([['Import', 'Bank']]);
    });
    // never asked again by itself, however much later
    const asked = server.attaches;
    expect(await finishMergesOnServer(store, repo, { now: Date.now() + 30 * DAY })).toBe(1);
    expect(server.attaches).toBe(asked);
    // the next start does not mirror the server's old link back over the merge
    await finishMergesThenMirror(store, repo, [SPACE]);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('BA');
    expect((await store.get('account', 'IA'))?.mergedInto).toBe('BA');
  });

  it('a busy server, an outdated app, a server error or a lost connection wait; a refusal or a conflict ends the step', async () => {
    const { store, repo } = await sameFeed();
    server.down = true;
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    server.down = false;
    for (const status of [426, 429, 500, 503, 408]) {
      server.refuse = status;
      await retryMergesNow(store, repo, 'IA');
      expect((await unfinishedMerges(store))[0]).toMatchObject({ state: 'waiting' });
    }
    for (const status of [404, 409]) {
      server.refuse = status;
      await retryMergesNow(store, repo, 'IA');
      expect((await unfinishedMerges(store))[0]).toMatchObject({ state: 'failed', why: 'refused' });
    }
  });

  it('a refusal in a space the server has not answered for yet waits: the space itself may still be on its way there', async () => {
    const { store, repo } = await sameFeed({ known: false });
    server.refuse = 403;
    const outcome = await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    expect(outcome).toMatchObject({ serverWaiting: 1, serverFailed: 0 });
    expect((await unfinishedMerges(store))[0]).toMatchObject({ state: 'waiting', tries: 1 });
    expect((await store.bySpace('activity', SPACE)).filter((a) => a.kind === 'accountMergeUnfinished')).toEqual([]);
    // the space has landed there: the same answer is now about the request
    await store.metaPut(cursorKey(SPACE), 1);
    await retryMergesNow(store, repo, 'IA');
    expect((await unfinishedMerges(store))[0]).toMatchObject({ state: 'failed', why: 'refused' });
  });

  it('a step failing on the connection for many tries and many days ends as failed; trying again now finishes it', async () => {
    const { store, repo } = await sameFeed();
    server.down = true;
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    let now = (await unfinishedMerges(store))[0].lastTryAt!;
    // many tries inside a short time: still waiting
    for (let i = 1; i < GIVE_UP_TRIES; i++) {
      now += 13 * 3_600_000;
      await finishMergesOnServer(store, repo, { now });
    }
    expect((await unfinishedMerges(store))[0]).toMatchObject({ state: 'waiting', tries: GIVE_UP_TRIES });
    now += GIVE_UP_DAYS * DAY;
    await finishMergesOnServer(store, repo, { now });
    expect((await unfinishedMerges(store))[0]).toMatchObject({ state: 'failed', why: 'tooLong' });

    server.down = false;
    expect(await retryMergesNow(store, repo, 'IA')).toBe(0);
    expect(server.links.map((l) => l.accountId)).toEqual(['BA']);
    expect(await unfinishedMerges(store)).toEqual([]);
  });

  it('a step the server already took counts as done when it is sent again', async () => {
    const { store, repo } = await sameFeed();
    server.down = true;
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    // the server took the move, the answer was lost on the way back
    server.down = false;
    server.links.splice(0, server.links.length, { id: 'srv-ba', spaceId: SPACE, feedSpaceId: FEED, accountId: 'BA', historyFrom: '2020-01-01', type: 'checking' });
    expect(await retryMergesNow(store, repo, 'IA')).toBe(0);
    expect(server.links.map((l) => l.id)).toEqual(['srv-ba']);
    expect(await unfinishedMerges(store)).toEqual([]);
  });

  it('leaving it as the other devices have it: the space shows the old account again and nothing waits any more', async () => {
    const { store, repo } = await sameFeed();
    server.refuse = 403;
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    server.refuse = 0;
    await leaveMergeAsOthersHaveIt(store, repo, 'IA');
    expect(await unfinishedMerges(store)).toEqual([]);
    expect(await spacesAwaitingMerge(store)).toEqual([]);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('IA');
    // the payments the merge matched are the bank account's now, which this space no longer shows: its own records of them stay
    expect(ids(await visibleTransactions(store, SPACE)).filter((id) => id.startsWith('MI'))).toEqual(['MI1', 'MI2', 'MI3', 'MI5']);
    await vi.waitFor(async () => {
      const lines = (await store.bySpace('activity', SPACE)).filter((a) => a.kind === 'accountMergeLeft');
      expect(lines.map((a) => [a.detail, a.detail2])).toEqual([['Import', 'Bank']]);
    });
    // a later start leaves it so, and the server keeps the old account there
    await finishMergesThenMirror(store, repo, [SPACE]);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('IA');
    expect(server.links.map((l) => l.accountId)).toEqual(['IA']);
  });

  it('another device of the person, without the merge’s record, keeps the merge at its start and has the server finish it', async () => {
    // the merge's rows and links arrived by sync: the record of what the server still has to do stayed on the first device
    const { store, repo } = await sameFeed();
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: false });
    expect(await unfinishedMerges(store)).toEqual([]);
    expect(server.links.map((l) => l.accountId)).toEqual(['IA']);

    await finishMergesThenMirror(store, repo, [SPACE]);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('BA');
    expect(server.links.map((l) => l.accountId)).toEqual(['BA']);
  });

  it('a space that shows the old account is mirrored as before, merged account or not', async () => {
    const { store, repo, seeder } = device('shows-old');
    await seeder.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await seeder.upsert('space', READ, READ, { name: 'R', kind: 'shared', currency: 'EUR', periodType: 'month' });
    await seeder.upsert('account', FEED, 'BA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await seeder.upsert('account', FEED, 'IA', { name: 'Import', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, mergedInto: 'BA' });
    await seeder.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01' });
    server.links.push(
      { id: 'srv-ia', spaceId: SPACE, feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01', type: 'checking' },
      { id: 'srv-ia-2', spaceId: READ, feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01', type: 'checking' },
    );
    await reconcileSpaceLinks(store, repo, SPACE);
    await reconcileSpaceLinks(store, repo, READ);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('IA');
    // a space without a link of that feed gets the server's
    expect((await store.get('accountLink', accountLinkId(READ, FEED)))?.accountId).toBe('IA');
    expect(server.attaches).toBe(0);
    expect(server.links.map((l) => l.id)).toEqual(['srv-ia', 'srv-ia-2']);
  });

  it('a chain of merges stands at a start: the account the space shows takes the place of the first one on the server', async () => {
    const { store, repo, seeder } = device('chain');
    await seeder.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month' });
    const account = { type: 'checking' as const, currency: 'EUR', balanceCents: 0 };
    await seeder.upsert('account', FEED, 'A', { ...account, name: 'First file', source: 'camt053', mergedInto: 'B' });
    await seeder.upsert('account', FEED, 'B', { ...account, name: 'Second file', source: 'camt053', mergedInto: 'C' });
    await seeder.upsert('account', FEED, 'C', { ...account, name: 'Bank', source: 'connector' });
    await seeder.upsert('accountLink', SPACE, accountLinkId(SPACE, FEED), { feedSpaceId: FEED, accountId: 'C', historyFrom: '2020-01-01' });
    server.links.push({ id: 'srv-a', spaceId: SPACE, feedSpaceId: FEED, accountId: 'A', historyFrom: '2020-01-01', type: 'checking' });
    await reconcileSpaceLinks(store, repo, SPACE);
    expect((await store.get('accountLink', accountLinkId(SPACE, FEED)))?.accountId).toBe('C');
    expect(server.links.map((l) => l.accountId)).toEqual(['C']);
  });

  it('a step another device already finished on the server ends as done here', async () => {
    const first = await sameFeed();
    server.down = true;
    await applyAccountMerge(first.store, first.repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: true });
    const tried = (await unfinishedMerges(first.store))[0].lastTryAt!;
    server.down = false;

    const second = await sameFeed();
    server.links.splice(1);
    await applyAccountMerge(second.store, second.repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: false });
    await finishMergesThenMirror(second.store, second.repo, [SPACE]);
    expect(server.links.map((l) => l.accountId)).toEqual(['BA']);

    // the first device's try: the attach is there already, the old link gone: the server is as asked
    expect(await finishMergesOnServer(first.store, first.repo, { now: tried + RETRY_FIRST_GAP_MS })).toBe(0);
    expect(await unfinishedMerges(first.store)).toEqual([]);
    expect(server.links.map((l) => l.accountId)).toEqual(['BA']);
  });

  it('a profile that does not sync records no step and shows none waiting', async () => {
    const { store, repo } = await sameFeed();
    server.down = true;
    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: false });
    expect(await unfinishedMerges(store)).toEqual([]);
    expect(server.attaches).toBe(0);
  });

  it('a space the person only reads is left to its writers', async () => {
    const { store, repo, seeder } = device('read', READ);
    await seeder.upsert('space', READ, READ, { name: 'R', kind: 'shared', currency: 'EUR', periodType: 'month', ...tickedFields(BAND_ACCOUNTS_SET, ['IA']) } as never);
    await seeder.upsert('account', FEED, 'BA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await seeder.upsert('account', FEED, 'IA', { name: 'Import', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0 });
    await seeder.upsert('accountLink', READ, accountLinkId(READ, FEED), { feedSpaceId: FEED, accountId: 'IA', historyFrom: '2020-01-01' });
    await seeder.upsert('transaction', FEED, 'B1', { accountId: 'BA', date: '2026-06-01', amountCents: -100, currency: 'EUR', merchant: 'X', needsReview: 1 });
    await seeder.upsert('transaction', FEED, 'I1', { accountId: 'IA', date: '2026-06-02', amountCents: -100, currency: 'EUR', merchant: 'X', needsReview: 1 });
    await seeder.upsert('txMeta', READ, txMetaId(READ, 'I1'), { txId: 'I1', needsReview: 0, notes: 'theirs' });

    await applyAccountMerge(store, repo, { oldAccountId: 'IA', stayAccountId: 'BA' }, { syncing: false });
    expect((await store.get('accountLink', accountLinkId(READ, FEED)))?.accountId).toBe('IA');
    expect(tickedIn((await store.get('space', READ))!, BAND_ACCOUNTS_SET)).toEqual(['IA']);
    expect(await store.get('txMeta', txMetaId(READ, 'I1'))).toMatchObject({ notes: 'theirs', deleted: 0 });
    expect((await store.outboxAll()).some((op) => op.spaceId === READ)).toBe(false);
    // its payment was matched with the bank's, which that space does not show: it keeps its own record of it
    expect(ids(await visibleTransactions(store, READ))).toEqual(['I1']);
    expect(ids(await historyTransactions(store, READ))).toEqual(['I1']);
  });
});

describe('two accounts of two feeds: a wallet connected again, a private copy beside the joint account', () => {
  const OLD_FEED = 'feed-old';
  const NEW_FEED = 'feed-new';

  async function twoFeeds() {
    const { store, repo, seeder } = device('cross');
    await seeder.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    const wallet = { type: 'checking' as const, source: 'connector' as const, currency: 'EUR', balanceCents: 0, provider: 'enablebanking' };
    await seeder.upsert('account', OLD_FEED, 'OLD', { ...wallet, name: 'Wallet (first login)' });
    await seeder.upsert('account', NEW_FEED, 'NEW', { ...wallet, name: 'Wallet' });
    const row = (feed: string, id: string, accountId: string, date: string, amountCents: number) =>
      seeder.upsert('transaction', feed, id, { accountId, date, amountCents, currency: 'EUR', merchant: 'Music shop', needsReview: 1 });
    await row(OLD_FEED, 'O-old', 'OLD', '2026-03-01', -900);
    await row(OLD_FEED, 'O1', 'OLD', '2026-05-02', -2300);
    await row(NEW_FEED, 'N1', 'NEW', '2026-05-02', -2300);
    await row(NEW_FEED, 'N2', 'NEW', '2026-06-02', -2300);
    await seeder.upsert('accountLink', SPACE, accountLinkId(SPACE, OLD_FEED), { feedSpaceId: OLD_FEED, accountId: 'OLD', historyFrom: '2026-01-01' });
    server.links.push({ id: 'srv-old', spaceId: SPACE, feedSpaceId: OLD_FEED, accountId: 'OLD', historyFrom: '2026-01-01', type: 'checking' });
    await seeder.upsert('txMeta', SPACE, txMetaId(SPACE, 'O1'), { txId: 'O1', needsReview: 0, catId: 'subscriptions' });
    return { store, repo };
  }

  it('another device of the person, without the merge’s record, has the server attach the staying account of the other feed', async () => {
    const { store, repo } = await twoFeeds();
    await applyAccountMerge(store, repo, { oldAccountId: 'OLD', stayAccountId: 'NEW' }, { syncing: false });
    expect(server.links.map((l) => l.accountId)).toEqual(['OLD']);

    await finishMergesThenMirror(store, repo, [SPACE]);
    expect(server.links.map((l) => `${l.feedSpaceId}:${l.accountId}`).sort((a, b) => a.localeCompare(b))).toEqual([`${NEW_FEED}:NEW`, `${OLD_FEED}:OLD`]);
    expect(server.links.find((l) => l.accountId === 'NEW')?.historyFrom).toBe('2026-01-01');
    expect((await visibleAccounts(store, SPACE)).map((a) => a.id)).toEqual(['NEW']);
    // asked once: the next start finds it there
    const asked = server.attaches;
    await finishMergesThenMirror(store, repo, [SPACE]);
    expect(server.attaches).toBe(asked);
  });

  it('the space gets the staying account beside the old one’s link, which now only lets it read the history', async () => {
    const { store, repo } = await twoFeeds();
    await applyAccountMerge(store, repo, { oldAccountId: 'OLD', stayAccountId: 'NEW' }, { syncing: true });
    expect(server.links.map((l) => `${l.feedSpaceId}:${l.accountId}`).sort((a, b) => a.localeCompare(b))).toEqual([`${NEW_FEED}:NEW`, `${OLD_FEED}:OLD`]);
    expect(await store.get('accountLink', accountLinkId(SPACE, NEW_FEED))).toMatchObject({ accountId: 'NEW', historyFrom: '2026-01-01', deleted: 0 });
    expect((await visibleAccounts(store, SPACE)).map((a) => a.id)).toEqual(['NEW']);
    const shown = await visibleTransactions(store, SPACE);
    expect(shown.map((tx) => `${tx.id}@${tx.accountId}`).sort((a, b) => a.localeCompare(b))).toEqual(['N1@NEW', 'N2@NEW', 'O-old@NEW']);
    expect(await store.get('txMeta', txMetaId(SPACE, 'N1'))).toMatchObject({ catId: 'subscriptions', needsReview: 0 });
  });

  it('q1 keeps the live bank connection; between equals the account the spaces use', () => {
    const side = (id: string, kind: MergeSide['kind'], spaces: number): MergeSide => ({ account: { id } as AccountRow, kind, spaces });
    expect(stayingSide(side('file', 'file', 3), side('bank', 'openBanking', 0)).account.id).toBe('bank');
    expect(stayingSide(side('agent', 'connector', 0), side('ended', 'ended', 2)).account.id).toBe('agent');
    expect(stayingSide(side('a', 'openBanking', 0), side('b', 'openBanking', 1)).account.id).toBe('b');
  });
});
