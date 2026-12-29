// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { TransactionRow } from '@/db/types';
import { accountLinkId, mintId, txMetaId } from '@/domain/feedIds';
import { HlcClock } from '@/sync/hlc';
import { NO_RATES } from './mirrorMint';
import { editMovementAmount } from './movementAmount';
import { reimbursementHold, turnHeldBy } from './reimbursementHold';
import { txAsStored, writeTxEdit } from './txRecord';

const SPACE = 'home';
const TRIP = 'trip';

describe('a payment with reimbursements linked to it is not turned around', () => {
  let db: MunniDB;
  let store: DexieBackend;
  let repo: Repo;
  beforeEach(async () => {
    db = new MunniDB(`hold_${Math.random().toString(36).slice(2)}`);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('h'), { trackOutbox: false });
    for (const id of [SPACE, TRIP]) await repo.upsert('space', id, id, { name: id, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const byHand = { source: 'manual' as const, balanceCents: 0, openingCents: 0 };
    await repo.upsert('account', SPACE, 'cash', { name: 'Cash', type: 'cash', currency: 'EUR', ...byHand });
    await repo.upsert('account', SPACE, 'pot', { name: 'Pot', type: 'savings', currency: 'EUR', ...byHand });
    await repo.upsert('account', SPACE, 'dollars', { name: 'Dollars', type: 'checking', currency: 'USD', ...byHand });
    await repo.upsert('accountLink', TRIP, accountLinkId(TRIP, SPACE), { feedSpaceId: SPACE, accountId: 'cash', type: 'cash' });
  });
  afterEach(() => store.destroy());

  const put = (id: string, amountCents: number, more: Partial<TransactionRow> = {}) =>
    repo.upsert('transaction', SPACE, id, { accountId: 'cash', date: '2026-08-01', amountCents, currency: 'EUR', merchant: id, catId: amountCents < 0 ? 'groceries' : 'reimburse', needsReview: 0, ...more });
  const everything = async () => [await store.allRows('transaction'), await store.allRows('txMeta')];

  /** turned by the editor's write and by the movement's, in the set each runs in: neither lands */
  const heldFromTurning = async (id: string, spaceId = SPACE) => {
    const before = await everything();
    const seen = (await txAsStored(store, spaceId, id))!;
    const record = (await store.get('transaction', id))!;
    await expect(repo.atomic((set) => writeTxEdit(set, seen, record, { amountCents: -record.amountCents }))).rejects.toThrow('reimbursements');
    await expect(editMovementAmount(repo, spaceId, id, -record.amountCents, NO_RATES)).rejects.toThrow('reimbursements');
    expect(await everything()).toEqual(before);
  };

  const CASES: [string, () => Promise<unknown>, string[], string[]][] = [
    ['paid back in full', async () => {
      await put('back', 10_000);
      await put('lent', -10_000, { reimbursements: [{ txId: 'back', amountCents: 10_000 }] });
    }, ['lent'], ['back']],
    ['partly paid back', async () => {
      await put('back', 2_500);
      await put('lent', -10_000, { reimbursements: [{ txId: 'back', amountCents: 2_500 }] });
    }, ['lent'], ['back']],
    ['paid back by several', async () => {
      await put('back', 2_500);
      await put('back2', 3_000);
      await put('lent', -10_000, { reimbursements: [{ txId: 'back', amountCents: 2_500 }, { txId: 'back2', amountCents: 3_000 }] });
    }, ['lent'], ['back', 'back2']],
    ['one part of a split paid back, by one part of another', async () => {
      await put('back', 9_000, { splits: [{ id: 'c1', catId: 'reimburse', amountCents: 4_000 }, { id: 'c2', catId: 'gift', amountCents: 5_000 }] });
      await put('lent', -10_000, { splits: [{ id: 'p1', catId: 'groceries', amountCents: 4_000 }, { id: 'p2', catId: 'transport', amountCents: 6_000 }], reimbursements: [{ txId: 'back', amountCents: 4_000, partId: 'p1', creditPartId: 'c1' }] });
    }, ['lent'], ['back']],
    ['paid back in another currency', async () => {
      await put('back', 11_000, { accountId: 'dollars', currency: 'USD' });
      await put('lent', -10_000, { reimbursements: [{ txId: 'back', amountCents: 10_000, creditCents: 11_000, creditCurrency: 'USD' }] });
    }, ['lent'], ['back']],
  ];

  it.each(CASES)('%s: neither the expense nor the money that paid it back', async (_name, seed, expenses, credits) => {
    await seed();
    for (const id of expenses) expect(await turnHeldBy(store, (await txAsStored(store, SPACE, id))!)).toMatchObject({ txId: id, hold: { givenCents: 0 } });
    for (const id of credits) expect(await turnHeldBy(store, (await txAsStored(store, SPACE, id))!)).toMatchObject({ txId: id, hold: { paidBackCents: 0 } });
    for (const id of [...expenses, ...credits]) await heldFromTurning(id);
  });

  it('each side is held to its own amount, in its own currency', async () => {
    await CASES[4][1]();
    expect(await reimbursementHold(store, (await store.get('transaction', 'lent'))!)).toEqual({ paidBackCents: 10_000, givenCents: 0, links: 1 });
    expect(await reimbursementHold(store, (await store.get('transaction', 'back'))!)).toEqual({ paidBackCents: 0, givenCents: 11_000, links: 1 });
  });

  it('links another space made hold it as well, whichever space it is looked at from', async () => {
    await put('back', 5_000);
    await put('lent', -5_000);
    await repo.upsert('txMeta', TRIP, txMetaId(TRIP, 'lent'), { txId: 'lent', catId: 'groceries', needsReview: 0, reimbursements: [{ txId: 'back', amountCents: 5_000 }] });
    for (const id of ['lent', 'back']) for (const spaceId of [SPACE, TRIP]) await heldFromTurning(id, spaceId);
  });

  it('links on the entry that would turn along hold the payment', async () => {
    const entry = mintId('moved', 'pot');
    await put('moved', -5_000, { linkedAccountId: 'pot', transferPeerId: entry, catId: 'savingDeposit' });
    await put(entry, 5_000, { accountId: 'pot', linkedAccountId: 'cash', transferPeerId: 'moved', mintedFor: SPACE, catId: 'savingDeposit' });
    await put('lent', -5_000, { reimbursements: [{ txId: entry, amountCents: 5_000 }] });
    expect(await turnHeldBy(store, (await txAsStored(store, SPACE, 'moved'))!)).toMatchObject({ txId: entry });
    await heldFromTurning('moved');
  });

  it('once the links are gone both turn, and an amount that keeps its direction was never held', async () => {
    await put('back', 5_000);
    await put('lent', -5_000, { reimbursements: [{ txId: 'back', amountCents: 5_000 }] });
    await editMovementAmount(repo, SPACE, 'lent', -6_000, NO_RATES);
    await repo.upsert('transaction', SPACE, 'lent', { reimbursements: [] });
    for (const [id, cents] of [['lent', 6_000], ['back', -5_000]] as const) {
      await editMovementAmount(repo, SPACE, id, cents, NO_RATES);
      expect((await store.get('transaction', id))?.amountCents).toBe(cents);
    }
  });
});
