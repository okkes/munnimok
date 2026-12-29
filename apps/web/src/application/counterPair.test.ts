// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { letCounterGo, pairWithExistingRow } from './counterPair';

describe('a row picked as the other side of a payment', () => {
  it('stays a repayment on the card when the payment came from a current account; one nobody filed is filed by the account', async () => {
    const db = new MunniDB(`counterpair_${Math.random().toString(36).slice(2)}`);
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 's1', 's1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's1', 'main', { name: 'Main', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', 's1', 'card', { name: 'Card', type: 'credit', source: 'connector', currency: 'EUR', balanceCents: 0 });
    const arrived = { accountId: 'card', currency: 'EUR', needsReview: 1 as const, merchant: 'Thank you', date: '2026-03-03', amountCents: 6_000 };
    await repo.upsert('transaction', 's1', 'filed', { ...arrived, catId: 'loanRepayment' });
    await repo.upsert('transaction', 's1', 'bare', arrived);
    for (const id of ['filed', 'bare']) await pairWithExistingRow(store, repo, 's1', { id: `out-${id}`, accountId: 'main', amountCents: -6_000 }, id);
    expect(await db.transactions.get('filed')).toMatchObject({ catId: 'loanRepayment', linkedAccountId: 'main', transferPeerId: 'out-filed', needsReview: 0 });
    expect(await db.transactions.get('bare')).toMatchObject({ catId: 'transferIn', linkedAccountId: 'main' });
    db.close();
  });
});

describe('#814: a decision without an other side lets a similar row’s own go', () => {
  const setup = async () => {
    const db = new MunniDB(`counterpair_${Math.random().toString(36).slice(2)}`);
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 's1', 's1', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's1', 'acct-main', { name: 'Main', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', 's1', 'acct-other', { name: 'Other Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    const base = { currency: 'EUR', needsReview: 0 as const, merchant: 'Sam Example' };
    await repo.upsert('transaction', 's1', 'in-plain', { ...base, accountId: 'acct-main', date: '2026-03-01', amountCents: 4_000, catId: 'groceries' });
    await repo.upsert('transaction', 's1', 'in-linked', { ...base, accountId: 'acct-main', date: '2026-03-02', amountCents: 5_000, catId: 'transferIn', linkedAccountId: 'acct-other' });
    await repo.upsert('transaction', 's1', 'in-paired', {
      ...base, accountId: 'acct-main', date: '2026-03-03', amountCents: 6_000, catId: 'transferIn', linkedAccountId: 'acct-other', transferPeerId: 'out-paired',
    });
    await repo.upsert('transaction', 's1', 'out-paired', {
      ...base, accountId: 'acct-other', date: '2026-03-03', amountCents: -6_000, catId: 'transferOut', linkedAccountId: 'acct-main', transferPeerId: 'in-paired',
    });
    const rows = await visibleTransactions(store, 's1');
    const byId = (id: string) => rows.find((item) => item.id === id)!;
    return { db, store, repo, rows, byId };
  };

  it('a row with no other side has nothing to let go', async () => {
    const { db, repo, rows, byId } = await setup();
    expect(await letCounterGo(repo, 's1', byId('in-plain'), rows)).toEqual({});
    db.close();
  });

  it('a row that only names an account lets the account go', async () => {
    const { db, repo, rows, byId } = await setup();
    const fields = await letCounterGo(repo, 's1', byId('in-linked'), rows);
    await writeTxTransform(repo, byId('in-linked'), { catId: 'reimburse', ...fields });
    const stored = await db.transactions.get('in-linked');
    expect(stored?.catId).toBe('reimburse');
    expect(stored?.linkedAccountId ?? undefined).toBeUndefined();
    db.close();
  });

  it('a row paired with another lets the pair go on both sides: neither names a row that no longer names it back', async () => {
    const { db, repo, rows, byId } = await setup();
    await repo.atomic(async (set) => {
      const fields = await letCounterGo(set, 's1', byId('in-paired'), rows);
      await writeTxTransform(set, byId('in-paired'), { catId: 'reimburse', ...fields });
    });
    const row = await db.transactions.get('in-paired');
    expect(row?.linkedAccountId ?? undefined).toBeUndefined();
    expect(row?.transferPeerId ?? undefined).toBeUndefined();
    const peer = await db.transactions.get('out-paired');
    expect(peer?.deleted).toBe(0);
    expect(peer?.transferPeerId ?? undefined).toBeUndefined();
    db.close();
  });
});
