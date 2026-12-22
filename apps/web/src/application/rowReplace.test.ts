// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { writeMark } from '@/domain/autoFill';
import { accountLinkId, mirrorTxId, txMetaId } from '@/domain/feedIds';
import { cursorKey } from '@/sync/drain';
import { readInbox } from './notifications';
import { deleteReplacedRows, replaceFrom, settleReplacedRows, settleReplacedRowsAfterSync, takeApart } from './rowReplace';
import { shownBalanceIn } from '@/test/balances';

const SPACE = 'space_replace';
const READER = 'space_reader';
const FILE_FEED = 'feed_file';
const BANK_FEED = 'feed_bank';
const FILE = 'acct_file';
const BANK = 'acct_bank';
const CUT = { fromAccountId: FILE, toAccountId: BANK, from: '2026-06-01' };
let counter = 0;
const open: MunniDB[] = [];

function device(name: string, deviceId = name) {
  const db = new MunniDB(name);
  open.push(db);
  const store = new DexieBackend(db);
  const clock = new HlcClock(deviceId);
  const repo = new Repo(store, clock, { trackOutbox: true, readOnly: (id) => id === READER });
  // the state as the reading space's writers left it
  const seeder = new Repo(store, clock, { trackOutbox: true });
  return { db, store, repo, seeder };
}

type Device = ReturnType<typeof device>;

async function seed({ store, seeder: repo }: Device) {
  for (const [id, kind] of [[SPACE, 'personal'], [READER, 'shared']] as const) {
    await repo.upsert('space', id, id, { name: id, kind, currency: 'EUR', periodType: 'month', periodDay: 1 } as never);
  }
  await repo.upsert('account', FILE_FEED, FILE, { name: 'File · 0001', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0 });
  await repo.upsert('account', BANK_FEED, BANK, { name: 'Bank · 0001', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
  await repo.upsert('account', SPACE, 'wallet', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
  for (const space of [SPACE, READER]) {
    for (const [feed, account] of [[FILE_FEED, FILE], [BANK_FEED, BANK]]) {
      await repo.upsert('accountLink', space, accountLinkId(space, feed), { feedSpaceId: feed, accountId: account, historyFrom: '2026-01-01' });
    }
  }
  const row = (feed: string, id: string, accountId: string, date: string, amountCents: number, merchant: string) =>
    repo.upsert('transaction', feed, id, { accountId, date, amountCents, currency: 'EUR', merchant, needsReview: 1 });
  await row(FILE_FEED, 'F-old', FILE, '2026-05-20', -1000, 'Old shop');
  await row(FILE_FEED, 'F1', FILE, '2026-06-10', -2500, 'Bakery');
  await row(FILE_FEED, 'F2', FILE, '2026-06-12', -4000, 'Garage');
  await row(BANK_FEED, 'B0', BANK, '2026-05-20', -1000, 'OLD SHOP');
  await row(BANK_FEED, 'B1', BANK, '2026-06-11', -2500, 'BAKERY');
  // the person's work on the file row, and on the bank row before any carry: a note of theirs and munni's own guess
  await writeTxTransform(repo, { id: 'F1', spaceId: SPACE, feedSpaceId: FILE_FEED, needsReview: 0 }, { catId: 'groceries', notes: 'cake', linkedAccountId: 'wallet' });
  await repo.upsert('txMeta', SPACE, txMetaId(SPACE, 'B1'), { txId: 'B1', needsReview: 1, notes: 'bank note', catId: 'shopping', autoFill: writeMark(['c'], { catId: 'shopping' }) });
  await repo.upsert('receiptLink', SPACE, 'rcpt', { receiptId: 'photo', feedSpaceId: SPACE, txId: 'F1' });
  await repo.upsert('txMeta', READER, txMetaId(READER, 'F1'), { txId: 'F1', needsReview: 1, notes: 'reader note' });
  expect(await store.get('transaction', mirrorTxId('F1'))).toMatchObject({ deleted: 0 });
}

const metaOf = (store: DexieBackend, space: string, txId: string) => store.get('txMeta', txMetaId(space, txId));
const activityOf = async (store: DexieBackend, space: string) =>
  (await store.bySpace('activity', space))
    .filter((row) => row.deleted === 0)
    .sort((x, y) => x.at.localeCompare(y.at) || x.kind.localeCompare(y.kind))
    .map((row) => [row.kind, row.detail]);
const shown = async (store: DexieBackend, space: string) => (await visibleTransactions(store, space)).map((tx) => tx.id).sort((a, b) => a.localeCompare(b));

/** what two copies must agree on, without the stamps */
async function picture(store: DexieBackend) {
  const rows = [
    await metaOf(store, SPACE, 'B1'),
    await metaOf(store, SPACE, 'F1'),
    await store.get('transaction', mirrorTxId('B1')),
    await store.get('transaction', mirrorTxId('F1')),
    await store.get('account', 'wallet'),
    await store.get('receiptLink', 'rcpt'),
  ];
  return JSON.parse(JSON.stringify(rows));
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

describe('a row another source replaced: hidden once, carried per space, taken apart from what each space kept', () => {
  it('from the cut-over day on, a matched row is hidden and this space’s work moves onto the bank’s row; the person’s own note there stays', async () => {
    const a = device(`munni_replace_${++counter}`);
    await seed(a);
    const result = await replaceFrom(a.store, a.repo, CUT);

    expect(result.replaced).toEqual([['F1', 'B1']]);
    // older history stays as it is; a row the bank has no twin for stays visible and is reported
    expect(result.unmatched.map((row) => row.id)).toEqual(['F2']);
    expect(await shown(a.store, SPACE)).toEqual(['B0', 'B1', 'F-old', 'F2', mirrorTxId('B1')].sort((x, y) => x.localeCompare(y)));

    // munni's own guess on the bank's row gives way, the note the person wrote there does not
    expect(await metaOf(a.store, SPACE, 'B1')).toMatchObject({ catId: 'groceries', notes: 'bank note', linkedAccountId: 'wallet', needsReview: 0, carriedFrom: 'F1' });
    expect((await metaOf(a.store, SPACE, 'F1'))?.deleted).toBe(1);
    expect((await a.store.get('transaction', mirrorTxId('F1')))?.deleted).toBe(1);
    expect((await shownBalanceIn(a.store, 'wallet'))).toBe(2500);
    expect((await a.store.get('receiptLink', 'rcpt'))?.txId).toBe('B1');

    // a space the person only reads is left to its writers: hidden there too, its work not moved
    expect(await shown(a.store, READER)).not.toContain('F1');
    expect(await metaOf(a.store, READER, 'F1')).toMatchObject({ notes: 'reader note', deleted: 0 });
    expect(await metaOf(a.store, READER, 'B1')).toBeUndefined();

    // the history says so where the work moved; every space showing the rows gets one notification per pair of accounts
    expect(await activityOf(a.store, SPACE)).toEqual([['rowsReplaced', '1']]);
    expect(await activityOf(a.store, READER)).toEqual([]);
    const inbox = (await readInbox(a.store)).filter((entry) => entry.kind === 'rowsReplaced').map((entry) => entry.payload);
    expect(inbox).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ spaceId: SPACE, from: 'File · 0001', to: 'Bank · 0001' }),
        expect.objectContaining({ spaceId: READER, from: 'File · 0001', to: 'Bank · 0001' }),
      ]),
    );
    await settleReplacedRows(a.store, a.repo);
    expect((await readInbox(a.store)).filter((entry) => entry.kind === 'rowsReplaced')).toHaveLength(2);
  });

  it('taken apart after a restart, each space gets back what it kept: the row, its work, its leg and its receipt', async () => {
    const name = `munni_replace_${++counter}`;
    const a = device(name);
    await seed(a);
    await replaceFrom(a.store, a.repo, CUT);
    a.db.close();

    const again = device(name, 'dev-again');
    expect(await takeApart(again.store, again.repo, 'F1')).toBe(true);
    expect(await shown(again.store, SPACE)).toContain('F1');
    expect(await metaOf(again.store, SPACE, 'F1')).toMatchObject({ catId: 'groceries', notes: 'cake', linkedAccountId: 'wallet', needsReview: 0, deleted: 0 });
    const bank = await metaOf(again.store, SPACE, 'B1');
    expect(bank).toMatchObject({ catId: 'shopping', notes: 'bank note', needsReview: 1, carriedFrom: null, carryBefore: null });
    expect(bank?.linkedAccountId ?? null).toBeNull();
    expect((await again.store.get('transaction', mirrorTxId('F1')))?.deleted).toBe(0);
    expect((await again.store.get('transaction', mirrorTxId('B1')))?.deleted).toBe(1);
    expect((await shownBalanceIn(again.store, 'wallet'))).toBe(2500);
    expect((await again.store.get('receiptLink', 'rcpt'))?.txId).toBe('F1');
    // and nothing is carried again while the pair stays apart
    expect(await settleReplacedRows(again.store, again.repo)).toMatchObject({ carried: 0, released: 0 });
    expect(await activityOf(again.store, SPACE)).toEqual([['rowsReplaced', '1'], ['rowsRestored', '1']]);
  });

  it('two devices carrying at once write the same ops: once exchanged, nothing changes and both read alike', async () => {
    const a = device(`munni_replace_${++counter}`, 'dev-a');
    const b = device(`munni_replace_${++counter}`, 'dev-b');
    await seed(a);
    await a.repo.upsert('transaction', FILE_FEED, 'F1', { replacedBy: 'B1' });
    await b.repo.applyRemoteOps(await a.store.outboxAll());
    await a.store.outboxDelete((await a.store.outboxAll()).map((op) => op.opId));

    await settleReplacedRows(a.store, a.repo);
    await settleReplacedRows(b.store, b.repo);
    const fromA = await a.store.outboxAll();
    const fromB = await b.store.outboxAll();
    expect(fromA.length).toBeGreaterThan(0);
    // the history line says when and by whom, so its op differs; its id does not, and the space keeps one line
    const ids = (ops: { opId: string; entity: string }[]) =>
      ops
        .filter((op) => op.entity !== 'activity')
        .map((op) => op.opId)
        .sort((x, y) => x.localeCompare(y));
    expect(ids(fromB)).toEqual(ids(fromA));

    await a.repo.applyRemoteOps(fromB);
    await b.repo.applyRemoteOps(fromA);
    expect(await picture(b.store)).toEqual(await picture(a.store));
    expect(await activityOf(b.store, SPACE)).toEqual(await activityOf(a.store, SPACE));
    expect(await activityOf(a.store, SPACE)).toHaveLength(1);
    expect(await settleReplacedRows(a.store, a.repo)).toMatchObject({ carried: 0, released: 0 });
    expect(await settleReplacedRows(b.store, b.repo)).toMatchObject({ carried: 0, released: 0 });
  });

  it('a device that receives another’s carry does it no second time', async () => {
    const a = device(`munni_replace_${++counter}`, 'dev-a');
    const b = device(`munni_replace_${++counter}`, 'dev-b');
    await seed(a);
    await b.repo.applyRemoteOps(await a.store.outboxAll());
    await a.store.outboxDelete((await a.store.outboxAll()).map((op) => op.opId));

    await replaceFrom(a.store, a.repo, CUT);
    await b.repo.applyRemoteOps(await a.store.outboxAll());
    expect(await settleReplacedRows(b.store, b.repo)).toMatchObject({ carried: 0, released: 0 });
    expect(await b.store.outboxAll()).toEqual([]);
    expect(await picture(b.store)).toEqual(await picture(a.store));
  });

  it('after a sync cycle the spaces settle only when a feed’s pull moved', async () => {
    const a = device(`munni_replace_${++counter}`);
    await seed(a);
    await a.repo.upsert('transaction', FILE_FEED, 'F1', { replacedBy: 'B1' });
    expect(await settleReplacedRowsAfterSync(a.store, a.repo)).toBe(1);
    await a.repo.upsert('transaction', FILE_FEED, 'F1', { replacedBy: null });
    expect(await settleReplacedRowsAfterSync(a.store, a.repo)).toBe(0);
    await a.store.metaPut(cursorKey(FILE_FEED), 7);
    expect(await settleReplacedRowsAfterSync(a.store, a.repo)).toBe(1);
    expect((await metaOf(a.store, SPACE, 'F1'))?.deleted).toBe(0);
  });

  it('“delete the old data” removes replaced rows for good, but never one a space still holds work on', async () => {
    const a = device(`munni_replace_${++counter}`);
    await seed(a);
    await replaceFrom(a.store, a.repo, CUT);

    expect(await deleteReplacedRows(a.store, a.repo, FILE)).toEqual({ removed: 0, kept: 1 });
    // the reading space's writers carry their note; then the row may go
    await new Repo(a.store, new HlcClock('writer'), { trackOutbox: false }).remove('txMeta', READER, txMetaId(READER, 'F1'));
    expect(await deleteReplacedRows(a.store, a.repo, FILE)).toEqual({ removed: 1, kept: 0 });
    expect((await a.store.get('transaction', 'F1'))?.deleted).toBe(1);
    expect((await a.store.get('transaction', 'F2'))?.deleted).toBe(0);
    expect(await takeApart(a.store, a.repo, 'F1')).toBe(false);
  });
});
