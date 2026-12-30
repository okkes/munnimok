import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { v5 as uuidv5 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import {
  accountLinkId,
  canonicalAccountId,
  feedSpaceId,
  forkAccountId,
  forkTransactionId,
  IMPORT_NS,
  importAccountId,
  personalFeedSpaceId,
  txMetaId,
} from '@/domain/feedIds';
import { visibleTransactions } from '@/db/joined';
import type { CamtStatement } from '@/lib/camt053/parse';
import { importCamtStatements, rollbackImportBatch, statementCoverageEnd } from './importCamt';
import { shownBalanceIn } from '@/test/balances';
import { importRoutesFor } from './importRoutes';

let counter = 0;

const statement = (overrides: Partial<CamtStatement> = {}): CamtStatement => ({
  iban: 'NL69INGB0123456789',
  currency: 'EUR',
  closingBalanceCents: 123456,
  entries: [
    {
      amountCents: -4210,
      currency: 'EUR',
      date: '2026-07-05',
      counterpartyName: 'Albert Heijn 1350',
      description: 'AH 1350 AMSTERDAM',
      ref: 'REF-001',
    },
    {
      amountCents: 220000,
      currency: 'EUR',
      date: '2026-06-25',
      counterpartyName: 'Werkgever BV',
      description: 'SALARIS JUNI',
      ref: 'REF-002',
    },
    {
      amountCents: -999,
      currency: 'EUR',
      date: '2026-06-24',
      counterpartyName: 'Onbekend XQZ',
      description: 'QWERTY',
      ref: 'REF-003',
    },
  ],
  ...overrides,
});

describe('importCamtStatements', () => {
  let db: MunniDB;
  let repo: Repo;
  let wall = 1_000_000;

  beforeEach(() => {
    db = new MunniDB(`camt_test_${++counter}`);
    repo = new Repo(new DexieBackend(db), new HlcClock('dev', undefined, () => ++wall), { trackOutbox: false });
  });
  afterEach(async () => db.delete());

  it('creates an account from an unknown IBAN and imports categorized txs', async () => {
    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    expect(result).toMatchObject({ imported: 3, skipped: 0 });
    expect(result.accounts[0]).toMatchObject({ isNew: true, txCount: 3 });

    const account = await db.accounts.get(result.accounts[0].accountId);
    expect(account).toMatchObject({ source: 'camt053', balanceCents: 123456, currency: 'EUR' });

    const txs = await db.transactions.toArray();
    expect(txs).toHaveLength(3);
    // keyword predictions are guesses: applied, but flagged for review
    const grocery = txs.find((t) => t.importRef === 'REF-001')!;
    expect(grocery).toMatchObject({ catId: 'groceries', needsReview: 1 });
    const salary = txs.find((t) => t.importRef === 'REF-002')!;
    expect(salary).toMatchObject({ catId: 'salary', needsReview: 1 });
    const unknown = txs.find((t) => t.importRef === 'REF-003')!;
    expect(unknown).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
  });

  it('stamps how far the imported data reaches — and never moves it backwards', async () => {
    expect(statementCoverageEnd(statement())).toBe('2026-07-05');
    expect(statementCoverageEnd({ entries: [], balanceAsOf: '2026-07-01' })).toBe('2026-07-01');
    expect(statementCoverageEnd({ entries: [] })).toBeNull();

    const store = new DexieBackend(db);
    const first = await importCamtStatements(repo, store, 's1', [statement()]);
    const id = first.accounts[0].accountId;
    expect((await db.accounts.get(id))?.dataThroughDate).toBe('2026-07-05');

    await importCamtStatements(repo, store, 's1', [
      statement({ entries: [statement().entries[2]], closingBalanceCents: null }),
    ]);
    const account = await db.accounts.get(id);
    expect(account?.dataThroughDate).toBe('2026-07-05');
    expect(account?.lastSyncedAt).toBeTruthy();
  });

  it('stamps rows with a batch id; re-imports keep their FIRST batch (rollback unit)', async () => {
    const store = new DexieBackend(db);
    await importCamtStatements(repo, store, 's1', [statement()]);
    const first = await db.transactions.toArray();
    expect(first).toHaveLength(3);
    const firstBatch = first[0].importBatchId!;
    expect(firstBatch).toBeTruthy();
    expect(first.every((t) => t.importBatchId === firstBatch)).toBe(true);

    // dedupe: the original batch still owns the rows, so rolling back the second upload removes nothing
    await importCamtStatements(repo, store, 's1', [statement()]);
    const after = await db.transactions.toArray();
    expect(after).toHaveLength(3);
    expect(after.every((t) => t.importBatchId === firstBatch)).toBe(true);
  });

  it('twice-confirmed merchant history overrides keywords — and still waits in the review (user 2026-10-09)', async () => {
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (const [id, date] of [['h1', '2026-05-01'], ['h2', '2026-06-01']] as const) {
      await repo.upsert('transaction', 's1', id, {
        accountId: 'acct-x',
        date,
        amountCents: -1500,
        currency: 'EUR',
        merchant: 'Albert Heijn 1470',
        catId: 'sport',
        needsReview: 0,
      });
    }
    await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    // history (sport) beats the groceries keyword; the row still waits in the review
    const tx = (await db.transactions.toArray()).find((t) => t.importRef === 'REF-001')!;
    expect(tx).toMatchObject({ catId: 'sport', needsReview: 1 });
  });

  it('#546: a pot-family prediction imports with its story and no default behind it — the review asks for the account', async () => {
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (const [id, date] of [['h1', '2026-05-01'], ['h2', '2026-06-01']] as const) {
      await repo.upsert('transaction', 's1', id, {
        accountId: 'acct-x',
        date,
        amountCents: -1500,
        currency: 'EUR',
        merchant: 'Albert Heijn 1350',
        catId: 'savingDeposit',
        needsReview: 0,
      });
    }
    await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    const tx = (await db.transactions.toArray()).find((t) => t.importRef === 'REF-001')!;
    expect(tx.catId).toBe('savingDeposit');
    expect(tx.linkedAccountId).toBeUndefined();
    expect(tx.transferPeerId).toBeUndefined();
    expect(await db.accounts.get('defaultacct_saving_s1')).toBeUndefined();
  });

  it('the ATM pair imports linked to the space\'s cash wallet — the wallet leg minted', async () => {
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (const [id, date] of [['h1', '2026-05-01'], ['h2', '2026-06-01']] as const) {
      await repo.upsert('transaction', 's1', id, {
        accountId: 'acct-x', date, amountCents: -1500, currency: 'EUR', merchant: 'Albert Heijn 1350', catId: 'cashWithdraw', needsReview: 0,
      });
    }
    await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    const tx = (await db.transactions.toArray()).find((t) => t.importRef === 'REF-001')!;
    expect(tx.catId).toBe('cashWithdraw');
    expect(tx.linkedAccountId).toBe('defaultacct_cash_s1');
    const mirror = await db.transactions.get(tx.transferPeerId!);
    expect(mirror).toMatchObject({ accountId: 'defaultacct_cash_s1', amountCents: 4210 });
  });

  const teachTransfer = async () => {
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    for (const [id, date] of [['h1', '2026-05-01'], ['h2', '2026-06-01']] as const) {
      await repo.upsert('transaction', 's1', id, {
        accountId: 'acct-x', date, amountCents: -799, currency: 'EUR',
        merchant: 'PayPal Europe S.a.r.l. et Cie S.C.A', catId: 'transferOut', needsReview: 0,
      });
    }
  };

  const paypalStatement = () =>
    statement({
      entries: [{
        amountCents: -799, currency: 'EUR', date: '2026-07-14',
        counterpartyName: 'PayPal Europe S.a.r.l. et Cie S.C.A',
        description: 'Incasso 1051635911097/PAYPAL', ref: 'PP-1',
      }],
    });

  it('#228 r3: a transfer prediction imports linked to the account the text NAMES — never the default', async () => {
    await teachTransfer();
    await repo.upsert('account', 's1', 'pp', { name: 'PayPal v.oorbeeld@example.nl', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0 });
    await importCamtStatements(repo, new DexieBackend(db), 's1', [paypalStatement()]);
    const tx = (await db.transactions.toArray()).find((t) => t.importRef === 'PP-1')!;
    expect(tx).toMatchObject({ catId: 'transferOut', linkedAccountId: 'pp', needsReview: 1 });
    // bank-fed counter: nothing minted, the real PayPal-side row pairs later
    expect(tx.transferPeerId).toBeUndefined();
  });

  it('#228 r3: the same prediction with NO nameable account stands down to uncategorized + review', async () => {
    await teachTransfer();
    await importCamtStatements(repo, new DexieBackend(db), 's1', [paypalStatement()]);
    const tx = (await db.transactions.toArray()).find((t) => t.importRef === 'PP-1')!;
    expect(tx).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
    expect(tx.linkedAccountId).toBeUndefined();
    // the transfer default is a manual pick only — never minted for predictions
    expect(await db.accounts.get('defaultacct_transfer_s1')).toBeUndefined();
  });

  it('matches an existing account by IBAN (spacing/case-insensitive) and updates its balance', async () => {
    await repo.upsert('account', 's1', 'acct-existing', {
      name: 'Mijn ING',
      type: 'checking',
      source: 'manual',
      currency: 'EUR',
      balanceCents: 1,
      iban: 'nl69 ingb 0123 4567 89',
    });
    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    expect(result.accounts[0]).toMatchObject({ accountId: 'acct-existing', isNew: false });
    expect((await db.accounts.get('acct-existing'))!.balanceCents).toBe(123456);
    expect((await db.accounts.count())).toBe(1);
  });

  it('re-import skips every already-imported transaction', async () => {
    await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    const again = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    expect(again).toMatchObject({ imported: 0, skipped: 3 });
    expect(await db.transactions.count()).toBe(3);
  });

  it('null closing balance leaves an existing balance untouched', async () => {
    await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()]);
    const accountId = (await db.accounts.toArray())[0].id;
    await importCamtStatements(repo, new DexieBackend(db), 's1', [
      statement({ closingBalanceCents: null, entries: [] }),
    ]);
    expect((await db.accounts.get(accountId))!.balanceCents).toBe(123456);
  });

  it('a dated statement balance overwrites only when it is not older', async () => {
    await importCamtStatements(repo, new DexieBackend(db), 's1', [
      statement({ closingBalanceCents: 5000, balanceAsOf: '2026-07-05', entries: [] }),
    ]);
    const accountId = (await db.accounts.toArray())[0].id;
    expect((await db.accounts.get(accountId))!).toMatchObject({ balanceCents: 5000, balanceAsOf: '2026-07-05' });

    // an OLDER statement (re-importing last month's file) must not regress the balance
    await importCamtStatements(repo, new DexieBackend(db), 's1', [
      statement({ closingBalanceCents: 1111, balanceAsOf: '2026-06-01', entries: [] }),
    ]);
    expect((await db.accounts.get(accountId))!).toMatchObject({ balanceCents: 5000, balanceAsOf: '2026-07-05' });

    await importCamtStatements(repo, new DexieBackend(db), 's1', [
      statement({ closingBalanceCents: 7777, balanceAsOf: '2026-07-06', entries: [] }),
    ]);
    expect((await db.accounts.get(accountId))!).toMatchObject({ balanceCents: 7777, balanceAsOf: '2026-07-06' });
  });

  it('a dated statement balance beats an undated manual one (unknown age loses to bank truth)', async () => {
    await repo.upsert('account', 's1', 'acct-manual', {
      name: 'Mijn ING',
      type: 'checking',
      source: 'manual',
      currency: 'EUR',
      balanceCents: 42,
      iban: 'NL69INGB0123456789',
    });
    await importCamtStatements(repo, new DexieBackend(db), 's1', [
      statement({ closingBalanceCents: 9000, balanceAsOf: '2026-07-01', entries: [] }),
    ]);
    expect((await db.accounts.get('acct-manual'))!).toMatchObject({ balanceCents: 9000, balanceAsOf: '2026-07-01' });
  });

  it('with a feed gateway: raw goes to the feed, overlay stays staged — NO attach happens (#204, idempotent)', async () => {
    const registered: string[] = [];
    const attached: string[] = [];
    const gateway = {
      register: async (accountRef: string) => {
        registered.push(feedSpaceId(accountRef));
        return feedSpaceId(accountRef);
      },
      attach: async (spaceId: string, feedId: string, accountId: string) => {
        attached.push(`${spaceId}:${feedId}:${accountId}`);
      },
    };

    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect(result.imported).toBe(3);
    expect(result.accounts[0].attached).toBe(false);
    const feedId = registered[0];
    expect(feedId).toBe(feedSpaceId('NL69INGB0123456789'));

    const raw = await db.transactions.where('spaceId').equals(feedId).toArray();
    expect(raw).toHaveLength(3);
    expect(raw.every((tx) => tx.catId === undefined && tx.needsReview === undefined)).toBe(true);
    expect(await db.transactions.where('spaceId').equals('s1').count()).toBe(0);

    // the space holds the predicted overlay but no attachment mirror and no server attach (#204)
    const metas = await db.txMeta.where('spaceId').equals('s1').toArray();
    expect(metas).toHaveLength(3);
    expect(metas.some((m) => m.catId !== undefined)).toBe(true);
    expect(await db.accountLinks.where('spaceId').equals('s1').count()).toBe(0);
    expect(attached).toHaveLength(0);

    const account = (await db.accounts.toArray())[0];
    expect(account.spaceId).toBe(feedId);
    expect(account.balanceCents).toBe(123456);

    expect(await visibleTransactions(new DexieBackend(db), 's1')).toHaveLength(0);

    const again = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect(again).toMatchObject({ imported: 0, skipped: 3 });
    expect(await db.transactions.count()).toBe(3);
    expect(await db.txMeta.count()).toBe(3);
    expect(attached).toHaveLength(0);
  });

  it('an EXISTING attachment refreshes through re-imports with its own history gate (#204: only then)', async () => {
    const attachedFrom: (string | undefined)[] = [];
    const gateway = {
      register: async (accountRef: string) => feedSpaceId(accountRef),
      attach: async (_s: string, _f: string, _a: string, historyFrom?: string) => {
        attachedFrom.push(historyFrom);
      },
    };
    await repo.upsert('space', 's1', 's1', {
      name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1, historyStartDate: '2026-07-01',
    });

    const first = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect(attachedFrom).toHaveLength(0);
    const feedId = feedSpaceId('NL69INGB0123456789');

    await repo.upsert('accountLink', 's1', accountLinkId('s1', feedId), {
      feedSpaceId: feedId, accountId: first.accounts[0].accountId, historyFrom: '2026-07-01',
    });
    await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect(attachedFrom[0]).toBe('2026-07-01');
    const visible = await visibleTransactions(new DexieBackend(db), 's1');
    expect(visible.map((tx) => tx.date)).toEqual(['2026-07-05']);

    await repo.upsert('accountLink', 's1', accountLinkId('s1', feedId), { historyFrom: '2026-06-01' });
    await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect((await db.accountLinks.where('spaceId').equals('s1').toArray())[0].historyFrom).toBe('2026-06-01');
    expect(attachedFrom[1]).toBe('2026-06-01');
  });

  it('a manual balance dated after the statement is kept', async () => {
    await repo.upsert('account', 's1', 'acct-manual', {
      name: 'Mijn ING',
      type: 'checking',
      source: 'manual',
      currency: 'EUR',
      balanceCents: 42,
      balanceAsOf: '2026-07-08',
      iban: 'NL69INGB0123456789',
    });
    await importCamtStatements(repo, new DexieBackend(db), 's1', [
      statement({ closingBalanceCents: 9000, balanceAsOf: '2026-07-01', entries: [] }),
    ]);
    expect((await db.accounts.get('acct-manual'))!).toMatchObject({ balanceCents: 42, balanceAsOf: '2026-07-08' });
  });

  describe('into an account kept by hand', () => {
    // opening 1,000.00 on 1 June; the statement's three rows add 2,147.91, so its rows alone reach 3,147.91
    const handKept = () =>
      repo.upsert('account', 's1', 'acct-hand', {
        name: 'Kept by hand',
        type: 'checking',
        source: 'manual',
        currency: 'EUR',
        balanceCents: 0,
        openingCents: 100_000,
        openingDate: '2026-06-01',
        iban: statement().iban,
      });
    const stated = (closingBalanceCents: number) => statement({ closingBalanceCents, balanceAsOf: '2026-07-05' });
    const corrections = async () => (await db.transactions.toArray()).filter((row) => row.adjustment === 1 && row.deleted === 0);

    it('the statement’s closing balance is reached by a correction row of the same import, never by a stored total', async () => {
      await handKept();
      const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      expect(result).toMatchObject({ imported: 3, skipped: 0 });
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(300_000);
      const batchId = (await db.transactions.toArray()).find((row) => row.importRef === 'REF-001')!.importBatchId;
      expect(await corrections()).toMatchObject([
        { accountId: 'acct-hand', date: '2026-07-05', amountCents: -14_791, catId: 'balanceAdjustment', needsReview: 0, importBatchId: batchId },
      ]);
      expect((await db.accounts.get('acct-hand'))!).toMatchObject({ balanceCents: 0, balanceAsOf: '2026-07-05' });
    });

    it('rows after the statement’s day count on top of what it states', async () => {
      await handKept();
      await repo.upsert('transaction', 's1', 'later', { accountId: 'acct-hand', date: '2026-07-10', amountCents: -1_000, currency: 'EUR', merchant: 'Later' });
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(299_000);
    });

    it('a row in another currency is no part of what the statement is held against, as it is no part of the balance', async () => {
      await handKept();
      await repo.upsert('transaction', 's1', 'abroad', { accountId: 'acct-hand', date: '2026-06-20', amountCents: -5_000, currency: 'USD', merchant: 'Abroad' });
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(300_000);
      expect((await corrections()).map((row) => row.amountCents)).toEqual([-14_791]);
    });

    it('a statement that agrees with the rows writes no correction, and the same file again writes none either', async () => {
      await handKept();
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(314_791)]);
      expect(await corrections()).toEqual([]);
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      expect(await corrections()).toHaveLength(1);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(300_000);
    });

    it('a loan added on the statement’s day holds what the statement states, on that very day, and the same file again changes nothing', async () => {
      await handKept();
      await repo.upsert('account', 's1', 'acct-hand', { type: 'loan', openingCents: -500_000, balanceAsOf: '2026-07-05', openingDate: '2026-07-06' });
      for (let run = 0; run < 2; run++) {
        await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(-300_000)]);
        expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(-300_000);
        expect((await corrections()).map((row) => [row.date, row.amountCents])).toEqual([['2026-07-05', 200_000]]);
      }
    });

    it('a balance the person typed after the statement’s day keeps the last word', async () => {
      await handKept();
      await repo.upsert('transaction', 's1', 'typed', {
        accountId: 'acct-hand', date: '2026-07-08', amountCents: 5_000, currency: 'EUR', merchant: 'Typed', adjustment: 1, catId: 'balanceAdjustment',
      });
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      expect(await corrections()).toHaveLength(1);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(319_791);
    });

    it('taking the import back takes its correction along', async () => {
      await handKept();
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      const batchId = (await db.transactions.toArray()).find((row) => row.importRef === 'REF-001')!.importBatchId!;
      expect(await rollbackImportBatch(repo, 's1', batchId)).toBe(3);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(100_000);
    });

    it('of two imports, taking back the newer shows the older one’s balance; taking back the older keeps the newer one’s', async () => {
      await handKept();
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      await importCamtStatements(repo, new DexieBackend(db), 's1', [julyStatement(320_000)]);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(320_000);
      const older = await batchOf('REF-001');
      const newer = await batchOf('REF-J01');

      expect(await rollbackImportBatch(repo, 's1', older)).toBe(3);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(320_000);
      expect(await rollbackImportBatch(repo, 's1', newer)).toBe(1);
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(100_000);
    });

    it('a row before the opening day that goes with the older import never counted, so the newer balance stays exact', async () => {
      await handKept();
      const early = { amountCents: -7_000, currency: 'EUR', date: '2026-05-20', counterpartyName: 'Early', description: 'EARLY', ref: 'REF-EARLY' };
      await importCamtStatements(repo, new DexieBackend(db), 's1', [statement({ closingBalanceCents: 300_000, balanceAsOf: '2026-07-05', entries: [...statement().entries, early] })]);
      await importCamtStatements(repo, new DexieBackend(db), 's1', [julyStatement(320_000)]);
      await rollbackImportBatch(repo, 's1', await batchOf('REF-001'));
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(320_000);
    });

    it('taking back the newer of two imports leaves the older one’s balance', async () => {
      await handKept();
      await importCamtStatements(repo, new DexieBackend(db), 's1', [stated(300_000)]);
      await importCamtStatements(repo, new DexieBackend(db), 's1', [julyStatement(320_000)]);
      await rollbackImportBatch(repo, 's1', await batchOf('REF-J01'));
      expect(await shownBalanceIn(new DexieBackend(db), 'acct-hand')).toBe(300_000);
    });
  });

  // a later statement of the same account: one new row in July, its closing balance on the last day
  const julyStatement = (closingBalanceCents: number) =>
    statement({
      closingBalanceCents,
      balanceAsOf: '2026-07-31',
      entries: [{ amountCents: -2_500, currency: 'EUR', date: '2026-07-20', counterpartyName: 'Shop', description: 'SHOP', ref: 'REF-J01' }],
    });
  const juneStatement = (closingBalanceCents: number) => statement({ closingBalanceCents, balanceAsOf: '2026-07-05' });
  const batchOf = async (ref: string) => (await db.transactions.toArray()).find((row) => row.importRef === ref)!.importBatchId!;
  const feeds = () => ({ register: async (accountRef: string) => feedSpaceId(accountRef), attach: async () => undefined });

  describe('taking an import back: the balance agrees with what is left', () => {
    it('an account the import made keeps standing, empty and at zero, for the person to delete or fill', async () => {
      const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [juneStatement(123_456)], feeds());
      const id = result.accounts[0].accountId;
      expect(await db.accounts.get(id)).toMatchObject({ balanceCents: 123_456, balanceAsOf: '2026-07-05' });
      await rollbackImportBatch(repo, 's1', await batchOf('REF-001'));
      const account = await db.accounts.get(id);
      expect(account).toMatchObject({ deleted: 0, balanceCents: 0 });
      expect(account?.balanceAsOf ?? null).toBeNull();
    });

    it('of two imports, the newer taken back shows the older one’s closing balance and day; the older taken back keeps the newer one’s', async () => {
      const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [juneStatement(100_000)], feeds());
      await importCamtStatements(repo, new DexieBackend(db), 's1', [julyStatement(97_500)], feeds());
      const id = result.accounts[0].accountId;
      expect(await db.accounts.get(id)).toMatchObject({ balanceCents: 97_500, balanceAsOf: '2026-07-31' });

      await rollbackImportBatch(repo, 's1', await batchOf('REF-001'));
      expect(await db.accounts.get(id)).toMatchObject({ balanceCents: 97_500, balanceAsOf: '2026-07-31' });
      await rollbackImportBatch(repo, 's1', await batchOf('REF-J01'));
      expect(await db.accounts.get(id)).toMatchObject({ balanceCents: 0 });
    });

    it('the newer of two imports taken back: the older one’s balance and day come back', async () => {
      const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [juneStatement(100_000)], feeds());
      await importCamtStatements(repo, new DexieBackend(db), 's1', [julyStatement(97_500)], feeds());
      await rollbackImportBatch(repo, 's1', await batchOf('REF-J01'));
      expect(await db.accounts.get(result.accounts[0].accountId)).toMatchObject({ balanceCents: 100_000, balanceAsOf: '2026-07-05' });
    });

    it('an account a statement fed before the import gets back the balance it had', async () => {
      await repo.upsert('account', 's1', 'acct-file', {
        name: 'From files', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 50_000, balanceAsOf: '2026-05-31', iban: statement().iban,
      });
      await importCamtStatements(repo, new DexieBackend(db), 's1', [juneStatement(100_000)]);
      expect(await db.accounts.get('acct-file')).toMatchObject({ balanceCents: 100_000, balanceAsOf: '2026-07-05' });
      await rollbackImportBatch(repo, 's1', await batchOf('REF-001'));
      expect(await db.accounts.get('acct-file')).toMatchObject({ balanceCents: 50_000, balanceAsOf: '2026-05-31' });
    });

    it('a balance written after the import (a newer file, the bank, a person) is left as it is', async () => {
      await repo.upsert('account', 's1', 'acct-file', {
        name: 'From files', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 50_000, balanceAsOf: '2026-05-31', iban: statement().iban,
      });
      await importCamtStatements(repo, new DexieBackend(db), 's1', [juneStatement(100_000)]);
      await repo.upsert('account', 's1', 'acct-file', { balanceCents: 77_700, balanceAsOf: '2026-08-01' });
      await rollbackImportBatch(repo, 's1', await batchOf('REF-001'));
      expect(await db.accounts.get('acct-file')).toMatchObject({ balanceCents: 77_700, balanceAsOf: '2026-08-01' });
    });
  });

  // #311: the import and a bank link stay two separate accounts, the import is never consumed
  it('#311 r4: a bank-owned canonical account forks the import to its OWN row', async () => {
    const gateway = { register: async (accountRef: string) => feedSpaceId(accountRef), attach: async () => undefined };
    const iban = 'NL69INGB0123456789';
    const feedId = feedSpaceId(iban);
    await repo.upsert('account', feedId, canonicalAccountId(iban), {
      name: 'Mijn ING', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 500, iban,
    });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });

    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect(result.accounts[0].accountId).toBe(importAccountId(iban));
    const importedAccount = await db.accounts.get(importAccountId(iban));
    expect(importedAccount).toMatchObject({ spaceId: feedId, deleted: 0 });
    expect((await db.accounts.get(canonicalAccountId(iban)))!).toMatchObject({ source: 'connector', balanceCents: 500 });
    const rows = (await db.transactions.toArray()).filter((tx) => tx.deleted === 0);
    expect(rows.every((tx) => tx.accountId === importAccountId(iban))).toBe(true);
  });

  it('#238: a file for a bank-connected account the space shows stays beside it — the space keeps the bank account', async () => {
    const attached: string[] = [];
    const gateway = {
      register: async (accountRef: string) => feedSpaceId(accountRef),
      attach: async (_s: string, _f: string, accountId: string) => {
        attached.push(accountId);
      },
    };
    const iban = 'NL69INGB0123456789';
    const feedId = feedSpaceId(iban);
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('account', feedId, canonicalAccountId(iban), {
      name: 'Mijn ING', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 500, iban,
    });
    await repo.upsert('accountLink', 's1', accountLinkId('s1', feedId), {
      feedSpaceId: feedId, accountId: canonicalAccountId(iban), historyFrom: '2026-01-01',
    });

    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect(result.accounts[0]).toMatchObject({ accountId: importAccountId(iban), attached: false, besideName: 'Mijn ING' });
    expect((await db.accountLinks.get(accountLinkId('s1', feedId)))?.accountId).toBe(canonicalAccountId(iban));
    expect(attached).toEqual([]);
  });

  it('#311 r4: with no bank row the canonical id stays the import’s (nothing changes for pure imports)', async () => {
    const gateway = { register: async (accountRef: string) => feedSpaceId(accountRef), attach: async () => undefined };
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);
    expect(result.accounts[0].accountId).toBe(canonicalAccountId('NL69INGB0123456789'));
  });

  // the server names the feed; where someone else holds the IBAN it is the importer's own copy, and every row in
  // it carries the copy's id, so a device that also reads the shared feed (an attached household account) keeps both
  it('imports into the feed the server names, and in the person’s own copy under ids that carry it', async () => {
    const iban = 'NL69INGB0123456789';
    const copy = personalFeedSpaceId(iban, 'sub-a');
    const asked: string[] = [];
    const gateway = {
      register: async (accountRef: string) => {
        asked.push(accountRef);
        return copy;
      },
      attach: async () => undefined,
    };
    // the shared feed's own row, as an attachment brings it to this device
    await repo.upsert('account', feedSpaceId(iban), canonicalAccountId(iban), {
      name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 500, iban,
    });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });

    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);

    expect(asked).toEqual([iban]);
    expect(result).toMatchObject({ imported: 3, accounts: [{ accountId: forkAccountId(iban, copy) }] });
    expect(await db.accounts.get(forkAccountId(iban, copy))).toMatchObject({ spaceId: copy, source: 'camt053' });
    expect((await db.accounts.get(canonicalAccountId(iban)))!).toMatchObject({ spaceId: feedSpaceId(iban), balanceCents: 500 });
    const rows = await db.transactions.where('spaceId').equals(copy).toArray();
    expect(rows.map((tx) => tx.id).sort()).toEqual(['REF-001', 'REF-002', 'REF-003'].map((ref) => forkTransactionId(iban, copy, ref)).sort());
    expect(rows.every((tx) => tx.accountId === forkAccountId(iban, copy))).toBe(true);
  });

  it('a copy that already holds the canonical row keeps importing into it', async () => {
    const iban = 'NL69INGB0123456789';
    const copy = personalFeedSpaceId(iban, 'sub-a');
    const gateway = { register: async () => copy, attach: async () => undefined };
    await repo.upsert('account', copy, canonicalAccountId(iban), {
      name: 'Mine', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 1, iban,
    });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });

    const result = await importCamtStatements(repo, new DexieBackend(db), 's1', [statement()], gateway);

    expect(result.accounts[0].accountId).toBe(canonicalAccountId(iban));
    expect((await db.transactions.where('spaceId').equals(copy).toArray()).every((tx) => tx.accountId === canonicalAccountId(iban))).toBe(true);
  });
});

describe('a file for an account a bank connection feeds (#238)', () => {
  const IBAN = 'NL00TEST0123456789';
  const FEED = feedSpaceId(IBAN);
  const BANK = canonicalAccountId(IBAN);
  const NOW = Date.parse('2026-07-06T12:00:00Z');
  let db: MunniDB;
  let repo: Repo;
  let store: DexieBackend;
  let wall = 2_000_000;

  const file = () => statement({ iban: IBAN });
  const gateway = (feedId = FEED) => ({ register: async () => feedId, attach: async () => undefined });

  beforeEach(async () => {
    db = new MunniDB(`camt_route_${++counter}`);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('dev', undefined, () => ++wall), { trackOutbox: false });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('account', FEED, BANK, {
      name: 'Betaal', type: 'checking', source: 'connector', provider: 'enablebanking', connectionId: 'conn-1',
      currency: 'EUR', balanceCents: 500, balanceAsOf: '2026-07-06', iban: IBAN, lastSyncedAt: '2026-07-06T03:00:00Z',
    });
    // the bank's own rows begin on 25 June; a row a file brought earlier is the file's
    for (const [id, date, batch] of [['b1', '2026-06-25', undefined], ['b2', '2026-07-01', undefined], ['f0', '2026-06-01', 'old']] as const) {
      await repo.upsert('transaction', FEED, id, {
        accountId: BANK, date, amountCents: -100, currency: 'EUR', merchant: 'X', importRef: `BANK-${id}`, ...(batch ? { importBatchId: batch } : {}),
      });
    }
  });
  afterEach(async () => db.delete());

  it('only the rows before the bank’s first one join its account, as the file’s; the bank keeps its balance and remembers', async () => {
    const result = await importCamtStatements(repo, store, 's1', [file()], gateway(), undefined, [
      { choice: 'older', bankAccountId: BANK, cutOver: '2026-06-25' },
    ]);

    expect(result).toMatchObject({ imported: 1, skipped: 0 });
    expect(result.accounts[0]).toMatchObject({ accountId: BANK, accountName: 'Betaal', isNew: false, attached: false, txCount: 1, olderHistory: { cutOver: '2026-06-25', left: 2 } });
    const fileRows = (await db.transactions.where('spaceId').equals(FEED).toArray()).filter((tx) => tx.importRef?.startsWith('REF-'));
    expect(fileRows.map((tx) => [tx.importRef, tx.accountId, !!tx.importBatchId])).toEqual([['REF-003', BANK, true]]);
    expect(await db.accounts.get(BANK)).toMatchObject({ source: 'connector', balanceCents: 500, balanceAsOf: '2026-07-06', fileChoice: 'older' });
    expect(await db.accounts.get(importAccountId(IBAN))).toBeUndefined();
  });

  it('a file taken back from beside the bank’s feed leaves the bank’s balance and day alone', async () => {
    await importCamtStatements(repo, store, 's1', [statement({ iban: IBAN, closingBalanceCents: 99_999, balanceAsOf: '2026-07-05' })], gateway(), undefined, [
      { choice: 'older', bankAccountId: BANK, cutOver: '2026-06-25' },
    ]);
    const batch = (await db.transactions.toArray()).find((tx) => tx.importRef === 'REF-003')!.importBatchId!;
    expect(await rollbackImportBatch(repo, 's1', batch)).toBe(1);
    expect(await db.accounts.get(BANK)).toMatchObject({ balanceCents: 500, balanceAsOf: '2026-07-06' });
  });

  it('a server that names another feed than the bank’s has the last word: the file lands in that feed as before', async () => {
    const copy = personalFeedSpaceId(IBAN, 'sub-b');
    const result = await importCamtStatements(repo, store, 's1', [file()], gateway(copy), undefined, [
      { choice: 'older', bankAccountId: BANK, cutOver: '2026-06-25' },
    ]);

    expect(result.accounts[0]).toMatchObject({ accountId: forkAccountId(IBAN, copy), txCount: 3 });
    expect(result.accounts[0].olderHistory).toBeUndefined();
    expect((await db.accounts.get(BANK))?.fileChoice).toBeUndefined();
  });

  it('kept apart: the whole file goes to the separate account, which says so and is offered for no merge', async () => {
    const result = await importCamtStatements(repo, store, 's1', [file()], gateway(), undefined, [{ choice: 'apart', bankAccountId: BANK }]);

    expect(result.accounts[0]).toMatchObject({ accountId: importAccountId(IBAN), keptApart: true, txCount: 3 });
    expect(result.accounts[0].mergeable).toBeUndefined();
    expect(await db.accounts.get(importAccountId(IBAN))).toMatchObject({ source: 'camt053', keptApart: 1, spaceId: FEED });
    expect((await db.accounts.get(BANK))?.fileChoice).toBe('apart');
  });

  it('kept apart by someone who does not hold the account: their own copy carries the mark, the bank’s feed gets nothing', async () => {
    const copy = personalFeedSpaceId(IBAN, 'sub-b');
    await importCamtStatements(repo, store, 's1', [file()], gateway(copy), undefined, [{ choice: 'apart' }]);

    expect(await db.accounts.get(forkAccountId(IBAN, copy))).toMatchObject({ keptApart: 1, spaceId: copy });
    expect((await db.accounts.get(BANK))?.fileChoice).toBeUndefined();
  });

  it('an earlier separate account takes the mark when the person keeps the next file apart', async () => {
    await repo.upsert('account', FEED, importAccountId(IBAN), { name: 'Export', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: IBAN });
    await importCamtStatements(repo, store, 's1', [file()], gateway(), undefined, [{ choice: 'apart', bankAccountId: BANK }]);
    expect((await db.accounts.get(importAccountId(IBAN)))?.keptApart).toBe(1);
  });

  describe('importRoutesFor', () => {
    const HOLDS = new Set([FEED]);

    it('the person’s own live bank: the bank’s own first row cuts, the rows are counted on each side', async () => {
      const [route] = await importRoutesFor(store, [file()], HOLDS, NOW);
      expect(route).toMatchObject({
        kind: 'ask', cutOver: '2026-06-25', older: 1, newer: 2,
        bank: { accountId: BANK, feedSpaceId: FEED, name: 'Betaal', provider: 'enablebanking', holder: true },
      });
    });

    it('the remembered choice and the separate account it lands in travel with the question', async () => {
      await repo.upsert('account', FEED, BANK, { fileChoice: 'apart' });
      await repo.upsert('account', FEED, importAccountId(IBAN), { name: 'Export', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: IBAN, keptApart: 1 });
      const [route] = await importRoutesFor(store, [file()], HOLDS, NOW);
      expect(route).toMatchObject({ kind: 'ask', preselect: 'apart', apart: { accountId: importAccountId(IBAN), name: 'Export', keptApart: true } });
    });

    it('an account the person does not hold: only apart; without the server’s list, or with no live bank: nothing to ask', async () => {
      expect((await importRoutesFor(store, [file()], new Set(), NOW))[0]).toMatchObject({ kind: 'apart', bank: { holder: false } });
      expect((await importRoutesFor(store, [file()], undefined, NOW))[0]).toEqual({ kind: 'plain' });
      expect((await importRoutesFor(store, [file()], HOLDS, NOW + 30 * 86_400_000))[0]).toEqual({ kind: 'plain' });
      await repo.upsert('storeConn', 'stores', 'conn-1', { store: 'enablebanking', displayName: 'EB', connectedAt: '2026-01-01', status: 'ok' });
      expect((await importRoutesFor(store, [file()], HOLDS, NOW + 30 * 86_400_000))[0]).toMatchObject({ kind: 'ask' });
    });

    it('a bank row in the person’s own copy of the account takes the file as before', async () => {
      const copy = personalFeedSpaceId(IBAN, 'sub-b');
      await repo.remove('account', FEED, BANK);
      await repo.upsert('account', copy, forkAccountId(IBAN, copy), {
        name: 'Mine', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: IBAN, lastSyncedAt: '2026-07-06T03:00:00Z',
      });
      expect((await importRoutesFor(store, [file()], new Set([copy]), NOW))[0]).toEqual({ kind: 'plain' });
    });
  });
});

// docs/connectors/camt053.md, "One payment, two routes": the shared fixture as both file readers read it
describe('one CAMT.053 payment through a file and a bank connection', () => {
  interface Read {
    amountCents: number;
    currency: string;
    date: string;
    counterpartyName: string | null;
    counterpartyIban: string | null;
    description: string;
    ref: { file: string; derived: boolean; bank: string[] };
  }
  const fixture = JSON.parse(
    readFileSync(path.resolve(__dirname, '../../../../../docs/connectors/camt053-fixtures/entries.expected.json'), 'utf8'),
  ) as { iban: string; currency: string; closingBalanceCents: number; entries: Read[] };
  const IBAN = fixture.iban;
  const FEED = feedSpaceId(IBAN);
  const BANK = canonicalAccountId(IBAN);
  const [utility, salary, grocery, bakery, kiosk, florist] = fixture.entries;
  const rowId = (ref: string) => uuidv5(`tx:${IBAN}:${ref}`, IMPORT_NS);
  const file = (): CamtStatement => ({
    iban: IBAN,
    currency: fixture.currency,
    closingBalanceCents: fixture.closingBalanceCents,
    balanceAsOf: '2026-01-08',
    entries: fixture.entries.map((e) => ({
      amountCents: e.amountCents,
      currency: e.currency,
      date: e.date,
      ...(e.counterpartyName ? { counterpartyName: e.counterpartyName } : {}),
      ...(e.counterpartyIban ? { counterpartyIban: e.counterpartyIban } : {}),
      description: e.description,
      ref: e.ref.file,
      refDerived: e.ref.derived,
      bankRefs: e.ref.bank,
    })),
  });
  const older = [{ choice: 'older' as const, bankAccountId: BANK, cutOver: '2026-02-01' }];
  const gateway = { register: async () => FEED, attach: async () => undefined };
  let db: MunniDB;
  let repo: Repo;
  let store: DexieBackend;
  let wall = 3_000_000;

  /** a row held under another id: the bank connection's own reference, or what an earlier import used */
  const held = (spaceId: string, accountId: string, e: Read, importRef: string, extra: Record<string, unknown> = {}) =>
    repo.upsert('transaction', spaceId, rowId(importRef), {
      accountId,
      date: e.date,
      amountCents: e.amountCents,
      currency: e.currency,
      merchant: e.counterpartyName ?? e.description.slice(0, 40),
      description: e.description,
      importRef,
      ...extra,
    });
  const rowsOf = async (accountId: string) => (await db.transactions.toArray()).filter((tx) => tx.accountId === accountId && tx.deleted === 0);

  beforeEach(async () => {
    db = new MunniDB(`camt_routes_${++counter}`);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('dev', undefined, () => ++wall), { trackOutbox: false });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
  });
  afterEach(async () => db.delete());

  describe('a file after the bank connection', () => {
    beforeEach(async () => {
      await repo.upsert('account', FEED, BANK, {
        name: 'Betaal', type: 'checking', source: 'connector', provider: 'asn-nl', connectionId: 'conn-1',
        currency: 'EUR', balanceCents: 500, balanceAsOf: '2026-01-09', iban: IBAN, lastSyncedAt: '2026-01-09T03:00:00Z',
      });
    });

    it('adds only the payment the bank has not fetched; what the bank holds keeps its id, its category and gains what it lacked', async () => {
      await held(FEED, BANK, utility, 'TEST-ACCT-0001');
      await held(FEED, BANK, salary, 'TEST-NTRY-0002');
      await held(FEED, BANK, grocery, 'TEST-NTRY-0003');
      await held(FEED, BANK, bakery, 'syn-0000000000000001');
      await held(FEED, BANK, kiosk, 'syn-0000000000000002');
      await held(FEED, BANK, kiosk, 'syn-0000000000000003');
      const salaryId = rowId('TEST-NTRY-0002');
      await repo.upsert('txMeta', 's1', txMetaId('s1', salaryId), { txId: salaryId, catId: 'salary', needsReview: 0 });

      const result = await importCamtStatements(repo, store, 's1', [file()], gateway, undefined, older);

      expect(result).toMatchObject({ imported: 1, skipped: 6 });
      const rows = await rowsOf(BANK);
      expect(rows).toHaveLength(7);
      expect(rows.filter((tx) => tx.importRef === florist.ref.file)).toHaveLength(1);
      expect(rows.find((tx) => tx.importRef === 'TEST-E2E-0002')).toBeUndefined();
      expect(await db.transactions.get(salaryId)).toMatchObject({ importRef: 'TEST-NTRY-0002', counterIban: 'NL00TEST0000000003' });
      expect(await db.txMeta.get(txMetaId('s1', salaryId))).toMatchObject({ catId: 'salary', needsReview: 0 });
    });

    it('two payments that only look alike stay two: the numbering, a differing reference and a file row\'s own text keep them apart', async () => {
      await held(FEED, BANK, kiosk, 'syn-0000000000000002');
      await held(FEED, BANK, utility, 'OTHER-BANK-REF');
      await held(FEED, BANK, { ...bakery, description: 'Test cake' }, '2026-01-07:500:Test Bakery:Test cake');

      const result = await importCamtStatements(repo, store, 's1', [file()], gateway, undefined, older);

      expect(result).toMatchObject({ imported: 6, skipped: 1 });
      const rows = await rowsOf(BANK);
      expect(rows.filter((tx) => tx.merchant === 'Test Bakery')).toHaveLength(2);
      expect(rows.filter((tx) => tx.merchant === 'Test Kiosk').map((tx) => tx.importRef).sort()).toEqual([
        '2026-01-08:150:Test Kiosk:Test coffee#2',
        'syn-0000000000000002',
      ]);
      expect(rows.filter((tx) => tx.merchant === 'Test Utility Company').map((tx) => tx.importRef).sort()).toEqual(['OTHER-BANK-REF', 'TEST-ACCT-0001']);
    });
  });

  it('a file imported before collapsed rows: importing it again adds exactly those, and the rows it kept keep their ids', async () => {
    await repo.upsert('account', 's1', BANK, { name: 'Bank', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: IBAN });
    const earlier: [Read, string][] = [
      [utility, 'TEST-ACCT-0001'],
      [salary, 'TEST-E2E-0002'],
      [grocery, 'TEST-NTRY-0003'],
      [bakery, 'NOTPROVIDED'],
      [kiosk, kiosk.ref.file],
    ];
    for (const [e, ref] of earlier) await held('s1', BANK, e, ref, { catId: 'uncategorized', needsReview: 1 });
    await repo.upsert('transaction', 's1', rowId('NOTPROVIDED'), { catId: 'groceries', needsReview: 0 });

    const result = await importCamtStatements(repo, store, 's1', [file()]);

    expect(result).toMatchObject({ imported: 2, skipped: 5 });
    const rows = await rowsOf(BANK);
    expect(rows).toHaveLength(7);
    expect(rows.filter((tx) => !earlier.some(([, ref]) => ref === tx.importRef)).map((tx) => tx.importRef).sort()).toEqual([
      '2026-01-07:725:Test Florist:Test flowers',
      '2026-01-08:150:Test Kiosk:Test coffee#2',
    ]);
    expect(await db.transactions.get(rowId('NOTPROVIDED'))).toMatchObject({ merchant: 'Test Bakery', catId: 'groceries', needsReview: 0 });
    expect(await importCamtStatements(repo, store, 's1', [file()])).toMatchObject({ imported: 0, skipped: 7 });
  });
});

describe('taking an import back', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function imported() {
    const store = new DexieBackend(new MunniDB(`munni_rollback_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rollback'), { trackOutbox: true });
    const raw = { accountId: 'acct-1', currency: 'EUR', txType: 'expense' as const, needsReview: 0 as const };
    await repo.upsert('transaction', 'sp', 'B1a', { ...raw, date: '2026-06-03', amountCents: -100, merchant: 'A', importRef: 'x:1', importBatchId: 'batch-1' });
    await repo.upsert('transaction', 'sp', 'B1b', { ...raw, date: '2026-06-07', amountCents: -200, merchant: 'B', importRef: 'x:2', importBatchId: 'batch-1' });
    await repo.upsert('transaction', 'sp', 'B2a', { ...raw, date: '2026-06-09', amountCents: -300, merchant: 'C', importRef: 'x:3', importBatchId: 'batch-2' });
    return { store, repo };
  }

  it('removes the rows its batch created and no other', async () => {
    const { store, repo } = await imported();
    expect(await rollbackImportBatch(repo, 'sp', 'batch-1')).toBe(2);
    expect((await store.get('transaction', 'B1a'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'B1b'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'B2a'))?.deleted).toBe(0);
  });

  it('on a hand-kept account the balance goes back with the rows: there is no stored total left to put back', async () => {
    const { store, repo } = await imported();
    await repo.upsert('account', 'sp', 'acct-1', {
      name: 'Kept by hand', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 1_000, openingDate: '2026-06-01',
    });
    expect(await shownBalanceIn(store, 'acct-1')).toBe(400);
    await rollbackImportBatch(repo, 'sp', 'batch-1');
    expect(await shownBalanceIn(store, 'acct-1')).toBe(700);
  });

  it('a removal failing half-way leaves the whole batch and the queue as they were', async () => {
    const { store, repo } = await imported();
    const queued = (await store.outboxAll()).length;
    const remove = Repo.prototype.remove;
    let calls = 0;
    const failing = vi.spyOn(Repo.prototype, 'remove').mockImplementation(function (this: Repo, ...args: Parameters<Repo['remove']>) {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('storage full')) : remove.apply(this, args);
    });
    await expect(rollbackImportBatch(repo, 'sp', 'batch-1')).rejects.toThrow('storage full');
    failing.mockRestore();
    expect((await store.get('transaction', 'B1a'))?.deleted).toBe(0);
    expect((await store.get('transaction', 'B1b'))?.deleted).toBe(0);
    expect(await store.outboxAll()).toHaveLength(queued);
  });
});
