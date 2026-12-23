// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { accountLinkId } from '@/domain/feedIds';
import { visibleTransactions } from '@/db/joined';
import { changeAccountType, changeLinkedAccountType, outsideAccounts } from './accounts';

const SPACE = 's1';

describe('#212: the destructive type change', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  it('re-types the account and sends its rows back to review under the new stamp', async () => {
    const store = new DexieBackend(new MunniDB(`munni_typ_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('typ'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('account', SPACE, 'a1', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 5_000, source: 'manual' });
    await repo.upsert('account', SPACE, 'other', { name: 'Other', type: 'checking', currency: 'EUR', balanceCents: 0, source: 'manual' });
    const base = { currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', SPACE, 't1', { ...base, accountId: 'a1', date: '2026-02-01', amountCents: -1_500, merchant: 'AH', catId: 'groceries'});
    await repo.upsert('transaction', SPACE, 't2', { ...base, accountId: 'a1', date: '2026-02-02', amountCents: 2_000, merchant: 'Refund', catId: 'incomeOther'});
    await repo.upsert('transaction', SPACE, 'keep', { ...base, accountId: 'other', date: '2026-02-03', amountCents: -900, merchant: 'X', catId: 'coffee'});

    const account = (await store.get('account', 'a1'))!;
    const touched = await changeAccountType(store, repo, account, 'savings');
    expect(touched).toBe(2);

    expect((await store.get('account', 'a1'))?.type).toBe('savings');
    expect(await store.get('transaction', 't1')).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
    expect(await store.get('transaction', 't2')).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
    expect(await store.get('transaction', 'keep')).toMatchObject({ catId: 'coffee', needsReview: 0 });
    // balances are physical facts — the type never rewrites them
    expect((await store.get('account', 'a1'))?.balanceCents).toBe(5_000);
  });

  it('an unstamped target re-derives plain types by sign', async () => {
    const store = new DexieBackend(new MunniDB(`munni_typ_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('typ2'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    await repo.upsert('account', SPACE, 'pot', { name: 'Pot', type: 'savings', currency: 'EUR', balanceCents: 0, source: 'manual' });
    await repo.upsert('transaction', SPACE, 's1r', { accountId: 'pot', date: '2026-03-01', amountCents: -4_000, currency: 'EUR', merchant: 'Out', catId: 'savingWithdraw', needsReview: 0 });

    const account = (await store.get('account', 'pot'))!;
    await changeAccountType(store, repo, account, 'checking');
    expect(await store.get('transaction', 's1r')).toMatchObject({ catId: 'uncategorized', needsReview: 1 });
  });

  it('#212 r2: a LINKED account re-types for THIS space alone — the other space keeps its reading', async () => {
    const store = new DexieBackend(new MunniDB(`munni_typ_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('typ3'), { trackOutbox: false });
    // two member spaces, one bank feed (feeds carry NO space row)
    const spaceBase = { name: 'P', kind: 'personal' as const, currency: 'EUR', periodType: 'month' as const };
    await repo.upsert('space', 's1', 's1', spaceBase);
    await repo.upsert('space', 's2', 's2', { ...spaceBase, name: 'Q' });
    await repo.upsert('account', 'feed1', 'bankacct', { name: 'Bank', type: 'checking', currency: 'EUR', balanceCents: 0, source: 'connector' });
    await repo.upsert('transaction', 'feed1', 'raw1', { accountId: 'bankacct', date: '2026-02-01', amountCents: -1_500, currency: 'EUR', merchant: 'AH', needsReview: 0 });
    const linkA = accountLinkId('s1', 'feed1');
    const linkB = accountLinkId('s2', 'feed1');
    await repo.upsert('accountLink', 's1', linkA, { feedSpaceId: 'feed1', accountId: 'bankacct', type: 'checking', archived: 0 });
    await repo.upsert('accountLink', 's2', linkB, { feedSpaceId: 'feed1', accountId: 'bankacct', type: 'checking', archived: 0 });

    const link = (await store.get('accountLink', linkA))!;
    const touched = await changeLinkedAccountType(store, repo, 's1', link, 'savings');
    expect(touched).toBe(1);

    expect((await store.get('accountLink', linkA))?.type).toBe('savings');
    expect((await store.get('accountLink', linkB))?.type).toBe('checking');
    expect((await store.get('account', 'bankacct'))?.type).toBe('checking');
    // s2 keeps its checking reading: raw rows carry no opinion, each space's meta overlay does
    const inA = (await visibleTransactions(store, 's1')).find((r) => r.id === 'raw1');
    expect(inA).toMatchObject({ catId: 'uncategorized', txType: 'saving', needsReview: 1 });
    const inB = (await visibleTransactions(store, 's2')).find((r) => r.id === 'raw1');
    expect(inB?.txType).toBe('expense');
  });
});

describe('#815: the accounts a person holds outside a space', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  it('lists what the space does not show, with the space a hand-kept one lives in, and leaves out pots, wallets, archived and merged ones', async () => {
    const store = new DexieBackend(new MunniDB(`munni_out_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('out1'), { trackOutbox: false });
    const spaceBase = { name: 'Home', kind: 'personal' as const, currency: 'EUR', periodType: 'month' as const };
    await repo.upsert('space', 's1', 's1', spaceBase);
    await repo.upsert('space', 's2', 's2', { ...spaceBase, name: 'Shared' });
    await repo.upsert('space', 'gone', 'gone', { ...spaceBase, name: 'Gone' });
    await repo.remove('space', 'gone', 'gone');
    const manual = { source: 'manual' as const, currency: 'EUR', balanceCents: 0 };
    const bank = { source: 'connector' as const, currency: 'EUR', balanceCents: 0 };
    // in the space: its own account and one attached to it
    await repo.upsert('account', 's1', 'own', { ...manual, name: 'Own', type: 'checking' });
    await repo.upsert('account', 'feedA', 'attached', { ...bank, name: 'Attached', type: 'checking' });
    await repo.upsert('accountLink', 's1', accountLinkId('s1', 'feedA'), { feedSpaceId: 'feedA', accountId: 'attached', type: 'checking', archived: 0 });
    // outside it: a bank account attached nowhere, one attached to the other space only, a hand-kept one of the other space
    await repo.upsert('account', 'feedB', 'loose', { ...bank, name: 'Loose', type: 'savings' });
    await repo.upsert('account', 'feedC', 'theirs', { ...bank, name: 'Theirs', type: 'checking' });
    await repo.upsert('accountLink', 's2', accountLinkId('s2', 'feedC'), { feedSpaceId: 'feedC', accountId: 'theirs', type: 'checking', archived: 0 });
    await repo.upsert('account', 's2', 'jar', { ...manual, name: 'Jar', type: 'savings' });
    // never offered: a funding pot, a wallet munni made, an archived account, an account of a space that is gone
    await repo.upsert('account', 's2', 'pot', { ...manual, name: 'Pot', type: 'funding' });
    await repo.upsert('account', 's2', 'wallet', { ...manual, name: 'Wallet', type: 'cash', defaultFor: 'cash' });
    await repo.upsert('account', 's2', 'old', { ...manual, name: 'Old', type: 'checking', archived: 1 });
    await repo.upsert('account', 'gone', 'ghost', { ...manual, name: 'Ghost', type: 'checking' });

    const listed = await outsideAccounts(store, 's1');
    expect(listed.map((entry) => [entry.account.id, entry.spaceName ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ['jar', 'Shared'],
      ['loose', null],
      ['theirs', null],
    ]);
    expect(listed.every((entry) => entry.account.outside === true)).toBe(true);
    // from the other space the picture turns around
    expect((await outsideAccounts(store, 's2')).map((entry) => entry.account.id).sort((a, b) => a.localeCompare(b))).toEqual(['attached', 'loose', 'own']);
  });
});
