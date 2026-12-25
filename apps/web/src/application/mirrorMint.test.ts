// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { visibleAccounts, writeTxTransform } from '@/db/joined';
import { accountLinkId, legacyMintId, mintId, partMirrorSourceId } from '@/domain/feedIds';
import { NO_RATES, legFigure, legInOtherCurrency, mintMirrorForExistingLink, planMirrorChange, setTypedLeg } from './mirrorMint';
import { shownBalance } from '@/test/balances';
import type { RateBook } from '@/domain/fx';
import { RATES_META_KEY } from '@/lib/rates';

describe('mirror mint lifecycle (typed-splits v2)', () => {
  const DB = 'munni_mirror_mint';
  let db: MunniDB;
  let store: DexieBackend;
  let repo: Repo;

  const sourceTx = (over: object = {}) => ({
    id: 'src',
    spaceId: 'priv',
    accountId: 'checking',
    amountCents: -10_000,
    date: '2026-08-01',
    currency: 'EUR',
    merchant: 'To the pot',
    rates: NO_RATES,
    ...over,
  });

  beforeEach(async () => {
    indexedDB.deleteDatabase(DB);
    db = new MunniDB(DB);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('mm'), { trackOutbox: false });
    await repo.upsert('space', 'priv', 'priv', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'priv', 'checking', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'pot', { name: 'Pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'loan', {
      name: 'Loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -50_000, openingCents: -50_000, openingDate: '2026-07-16', balanceAsOf: '2026-07-15',
    });
    await repo.upsert('transaction', 'priv', 'src', {
      accountId: 'checking', date: '2026-08-01', amountCents: -10_000, currency: 'EUR',
      merchant: 'To the pot', needsReview: 0,
    });
  });

  it('link → mint + balance; retarget → old mint retires with its money', async () => {
    const link = await planMirrorChange(store, sourceTx(), undefined, 'pot', undefined, undefined);
    expect(link.sourceFields.transferPeerId).toBe(mintId('src', 'pot'));
    await link.execute(repo);
    expect(await db.transactions.get(mintId('src', 'pot'))).toMatchObject({
      accountId: 'pot', amountCents: 10_000, catId: 'savingDeposit', transferPeerId: 'src', needsReview: 0,
    });
    expect((await shownBalance(db, 'pot'))).toBe(10_000);

    const move = await planMirrorChange(store, sourceTx(), 'pot', 'loan', mintId('src', 'pot'), undefined);
    expect(move.sourceFields.transferPeerId).toBe(mintId('src', 'loan'));
    await move.execute(repo);
    expect((await db.transactions.get(mintId('src', 'pot')))?.deleted).toBe(1);
    expect(await db.transactions.get(mintId('src', 'loan'))).toMatchObject({ accountId: 'loan', catId: 'loanRepayment' });
    expect((await shownBalance(db, 'pot'))).toBe(0);
    expect((await shownBalance(db, 'loan'))).toBe(-40_000);
  });

  it('an entry that was taken away is made again when asked: a pointer cleared to nothing is a free side', async () => {
    await (await planMirrorChange(store, sourceTx(), undefined, 'pot', undefined, undefined)).execute(repo);
    await repo.remove('transaction', 'priv', mintId('src', 'pot'));
    expect(await shownBalance(db, 'pot')).toBe(0);

    // what the unlink leaves on the payment: the account still named, the pointer written as nothing
    expect(await mintMirrorForExistingLink(store, repo, sourceTx(), 'pot', null as never)).toBe(mintId('src', 'pot'));
    expect(await db.transactions.get(mintId('src', 'pot'))).toMatchObject({ deleted: 0, accountId: 'pot', amountCents: 10_000 });
    expect(await shownBalance(db, 'pot')).toBe(10_000);
  });

  it('#815: a payment that names a hand-kept account outside its space gets no row there; a row an earlier build made there is still taken away', async () => {
    await repo.upsert('space', 'other', 'other', { name: 'O', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'other', 'far', { name: 'Far', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });

    const link = await planMirrorChange(store, sourceTx(), undefined, 'far', undefined, undefined);
    expect(link.sourceFields.transferPeerId).toBeUndefined();
    await link.execute(repo);
    expect(await db.transactions.get(mintId('src', 'far'))).toBeUndefined();
    expect(await mintMirrorForExistingLink(store, repo, sourceTx(), 'far', undefined)).toBeNull();

    await repo.upsert('transaction', 'other', legacyMintId('src'), {
      accountId: 'far', date: '2026-08-01', amountCents: 10_000, currency: 'EUR', merchant: 'To the pot', transferPeerId: 'src', needsReview: 0,
    });
    const away = await planMirrorChange(store, sourceTx(), 'far', undefined, legacyMintId('src'), undefined);
    await away.execute(repo);
    expect((await db.transactions.get(legacyMintId('src')))?.deleted).not.toBe(0);
    expect(away.sourceFields.transferPeerId).toBeNull();
  });

  it('a leg minted from a payment in a currency without two decimals says so, as its payment does', async () => {
    const mintIn = async (id: string, currency: string, amountCents: number) => {
      await repo.upsert('account', 'priv', `pot-${id}`, { name: 'Pot', type: 'savings', source: 'manual', currency, balanceCents: 0, openingCents: 0 });
      await repo.upsert('transaction', 'priv', id, { accountId: 'checking', date: '2026-08-01', amountCents, currency, merchant: 'To the pot', needsReview: 0 });
      await (await planMirrorChange(store, sourceTx({ id, amountCents, currency }), undefined, `pot-${id}`, undefined, undefined)).execute(repo);
      return (await db.transactions.get(mintId(id, `pot-${id}`))) as unknown as Record<string, unknown>;
    };
    expect(await mintIn('jpy', 'JPY', -1234)).toMatchObject({ amountCents: 1234, currency: 'JPY', minorUnits: 0 });
    expect(await mintIn('kwd', 'KWD', -1234)).toMatchObject({ amountCents: 1234, currency: 'KWD', minorUnits: 3 });
    expect(await mintIn('eur', 'EUR', -1234)).not.toHaveProperty('minorUnits');
  });

  it('#536: an attached source files the mint by the SPACE\'s reading of it — never the global row\'s type', async () => {
    // the global row says checking; this space attached it as its savings
    await repo.upsert('account', 'feedS', 'fsav', { name: 'Spaarrekening', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('accountLink', 'priv', 'link-sav', { feedSpaceId: 'feedS', accountId: 'fsav', type: 'savings' });
    await repo.upsert('account', 'priv', 'wallet', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    const plan = await planMirrorChange(store, sourceTx({ id: 'fsrc', accountId: 'fsav' }), undefined, 'wallet', undefined, undefined);
    await plan.execute(repo);
    // money taken out of savings into the wallet: "Take out", not a plain transfer in
    expect(await db.transactions.get(mintId('fsrc', 'wallet'))).toMatchObject({ accountId: 'wallet', amountCents: 10_000, catId: 'savingWithdraw' });
  });

  it('an edit of a linked payment carries onto its own leg: amount, sign, day, name and account; the balance follows', async () => {
    await (await planMirrorChange(store, sourceTx(), undefined, 'pot', undefined, undefined)).execute(repo);
    await repo.upsert('account', 'priv', 'cash', { name: 'Cash', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });

    const edited = sourceTx({ amountCents: -15_000, date: '2026-08-03', merchant: 'To the pot, corrected', accountId: 'cash' });
    const resize = await planMirrorChange(store, edited, 'pot', 'pot', mintId('src', 'pot'), undefined);
    expect(Object.hasOwn(resize.sourceFields, 'transferPeerId')).toBe(false);
    await resize.execute(repo);

    expect(await db.transactions.get(mintId('src', 'pot'))).toMatchObject({
      accountId: 'pot', amountCents: 15_000, date: '2026-08-03', merchant: 'To the pot, corrected', linkedAccountId: 'cash', catId: 'savingDeposit',
    });
    expect((await shownBalance(db, 'pot'))).toBe(15_000);

    // money out became money in: the leg turns with it, and so does the category it was born with
    await (await planMirrorChange(store, { ...edited, amountCents: 2_000 }, 'pot', 'pot', mintId('src', 'pot'), undefined)).execute(repo);
    expect(await db.transactions.get(mintId('src', 'pot'))).toMatchObject({ amountCents: -2_000, catId: 'savingWithdraw' });
    expect((await shownBalance(db, 'pot'))).toBe(-2_000);

    // nothing changed: nothing is written
    const same = await planMirrorChange(store, { ...edited, amountCents: 2_000 }, 'pot', 'pot', mintId('src', 'pot'), undefined);
    const before = await db.transactions.get(mintId('src', 'pot'));
    await same.execute(repo);
    expect(await db.transactions.get(mintId('src', 'pot'))).toEqual(before);
  });

  it('a category the leg was given by hand stays when the payment turns around', async () => {
    await (await planMirrorChange(store, sourceTx(), undefined, 'pot', undefined, undefined)).execute(repo);
    await repo.upsert('transaction', 'priv', mintId('src', 'pot'), { catId: 'savingInterest' });
    await (await planMirrorChange(store, sourceTx({ amountCents: 2_000 }), 'pot', 'pot', mintId('src', 'pot'), undefined)).execute(repo);
    expect(await db.transactions.get(mintId('src', 'pot'))).toMatchObject({ amountCents: -2_000, catId: 'savingInterest' });
  });

  it('a leg on a loan follows its payment across the day the loan’s balance was stated', async () => {
    await (await planMirrorChange(store, sourceTx(), undefined, 'loan', undefined, undefined)).execute(repo);
    expect((await shownBalance(db, 'loan'))).toBe(-40_000);

    // moved to before the stated balance: it is inside that number, so what the leg added comes off again
    const early = sourceTx({ date: '2026-07-01' });
    await (await planMirrorChange(store, early, 'loan', 'loan', mintId('src', 'loan'), undefined)).execute(repo);
    expect((await shownBalance(db, 'loan'))).toBe(-50_000);

    await (await planMirrorChange(store, { ...early, amountCents: -12_000 }, 'loan', 'loan', mintId('src', 'loan'), undefined)).execute(repo);
    expect((await shownBalance(db, 'loan'))).toBe(-50_000);

    await (await planMirrorChange(store, sourceTx({ amountCents: -12_000, date: '2026-08-02' }), 'loan', 'loan', mintId('src', 'loan'), undefined)).execute(repo);
    expect((await shownBalance(db, 'loan'))).toBe(-38_000);
    expect(await db.transactions.get(mintId('src', 'loan'))).toMatchObject({ amountCents: 12_000, date: '2026-08-02' });
  });

  it('unlink retires the mint and refunds; a picked existing peer mints nothing', async () => {
    const link = await planMirrorChange(store, sourceTx(), undefined, 'pot', undefined, undefined);
    await link.execute(repo);
    const unlink = await planMirrorChange(store, sourceTx(), 'pot', undefined, mintId('src', 'pot'), undefined);
    expect(unlink.sourceFields.transferPeerId).toBeNull();
    await unlink.execute(repo);
    expect((await db.transactions.get(mintId('src', 'pot')))?.deleted).toBe(1);
    expect((await shownBalance(db, 'pot'))).toBe(0);

    const picked = await planMirrorChange(store, sourceTx(), undefined, 'pot', undefined, 'existing-row');
    expect(Object.hasOwn(picked.sourceFields, 'transferPeerId')).toBe(false);
    await picked.execute(repo);
    expect((await shownBalance(db, 'pot'))).toBe(0);
  });

  it('a pre-anchor liability link mints WITHOUT moving the balance — unless counted in', async () => {
    const old = sourceTx({ date: '2026-07-01' }); // before balanceAsOf 2026-07-15
    const gated = await planMirrorChange(store, old, undefined, 'loan', undefined, undefined);
    await gated.execute(repo);
    expect(await db.transactions.get(mintId('src', 'loan'))).toMatchObject({ accountId: 'loan' });
    expect((await shownBalance(db, 'loan'))).toBe(-50_000); // presumed inside the typed number

    await repo.upsert('transaction', 'priv', 'src2', {
      accountId: 'checking', date: '2026-07-01', amountCents: -10_000, currency: 'EUR',
      merchant: 'Old payment', needsReview: 0,
    });
    const src2 = (await db.transactions.get('src2'))!;
    await writeTxTransform(repo, { ...src2, feedSpaceId: undefined }, { linkedAccountId: 'loan', loanCounted: 1 });
    expect((await shownBalance(db, 'loan'))).toBe(-40_000);
    expect((await db.transactions.get('src2'))?.transferPeerId).toBe(mintId('src2', 'loan'));
  });

  const own = async (id: string) => ({ ...(await db.transactions.get(id))!, feedSpaceId: undefined });
  const owed = async () => (await shownBalance(db, 'loan'));
  const back = (amountCents: number) => ({ reimbursements: [{ txId: 'credit', amountCents }] });

  it('a loan payment paid back in full keeps its leg on the loan: a reimbursement moves no balance', async () => {
    await writeTxTransform(repo, await own('src'), { linkedAccountId: 'loan' });
    expect(await owed()).toBe(-40_000);
    await writeTxTransform(repo, await own('src'), back(10_000));
    expect(await db.transactions.get(mintId('src', 'loan'))).toMatchObject({ deleted: 0, amountCents: 10_000 });
    expect(await owed()).toBe(-40_000);
    expect((await own('src')).transferPeerId).toBe(mintId('src', 'loan'));
    await writeTxTransform(repo, await own('src'), { reimbursements: [] });
    expect(await db.transactions.get(mintId('src', 'loan'))).toMatchObject({ deleted: 0, amountCents: 10_000 });
    expect(await owed()).toBe(-40_000);
  });

  it('linking a payment that was already paid back to a loan makes its leg like any other', async () => {
    await writeTxTransform(repo, await own('src'), back(10_000));
    await writeTxTransform(repo, await own('src'), { linkedAccountId: 'loan' });
    expect((await db.transactions.get(mintId('src', 'loan')))?.deleted).toBe(0);
    expect(await owed()).toBe(-40_000);
  });

  it('a reimbursement linked and unlinked changes no balance and no leg: same or other account, same or other currency', async () => {
    await repo.upsert('account', 'priv', 'other', { name: 'Other', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'dollars', { name: 'Dollars', type: 'checking', source: 'manual', currency: 'USD', balanceCents: 0, openingCents: 0 });
    const credits = [
      { id: 'c-same', accountId: 'checking', currency: 'EUR', amountCents: 10_000 },
      { id: 'c-other', accountId: 'other', currency: 'EUR', amountCents: 10_000 },
      { id: 'c-same-usd', accountId: 'checking', currency: 'USD', amountCents: 12_500 },
      { id: 'c-other-usd', accountId: 'dollars', currency: 'USD', amountCents: 12_500 },
    ];
    for (const credit of credits) {
      await repo.upsert('transaction', 'priv', credit.id, { ...credit, date: '2026-08-05', merchant: 'Paid back', catId: 'reimbursed', needsReview: 0 });
    }
    await writeTxTransform(repo, await own('src'), { linkedAccountId: 'loan' });
    const state = async () => ({
      checking: await shownBalance(db, 'checking'),
      other: await shownBalance(db, 'other'),
      dollars: await shownBalance(db, 'dollars'),
      loan: await owed(),
      leg: await db.transactions.get(mintId('src', 'loan')).then((leg) => [leg?.deleted, leg?.amountCents, leg?.currency]),
    });
    const before = await state();
    expect(before.leg).toEqual([0, 10_000, 'EUR']);
    for (const credit of credits) {
      const other = credit.currency === 'EUR' ? {} : { creditCents: credit.amountCents, creditCurrency: credit.currency, fx: { derived: 'creditCents' as const, rate: '1.25', on: '2026-08-04', source: 'ECB' as const } };
      await writeTxTransform(repo, await own('src'), { reimbursements: [{ txId: credit.id, amountCents: 10_000, ...other }] });
      expect(await state()).toEqual(before);
      await writeTxTransform(repo, await own('src'), { reimbursements: [] });
      expect(await state()).toEqual(before);
    }
  });

  it('#775: money set aside stays on its account, whoever paid it back', async () => {
    await writeTxTransform(repo, await own('src'), { linkedAccountId: 'pot' });
    await writeTxTransform(repo, await own('src'), back(10_000));
    expect((await db.transactions.get(mintId('src', 'pot')))?.deleted).toBe(0);
    expect((await shownBalance(db, 'pot'))).toBe(10_000);
  });

  it('a PART with a counterparty mints its own leg; dropping the part retires it (typed-splits v2)', async () => {
    const src = (await db.transactions.get('src'))!;
    await writeTxTransform(repo, { ...src, feedSpaceId: undefined }, {
      splits: [
        { id: 'p1', catId: 'telecom', amountCents: 5_000 },
        { id: 'p2', catId: 'transferOut', amountCents: 5_000, txType: 'transfer', linkedAccountId: 'loan' },
      ],
    });
    const mid = mintId(partMirrorSourceId('src', 'p2'), 'loan');
    expect(await db.transactions.get(mid)).toMatchObject({
      accountId: 'loan', amountCents: 5_000, catId: 'loanRepayment',
    });
    expect((await shownBalance(db, 'loan'))).toBe(-45_000);
    const stored = (await db.transactions.get('src'))!.splits!;
    expect(stored.find((p) => p.id === 'p2')?.transferPeerId).toBe(mid);

    const fresh = (await db.transactions.get('src'))!;
    await writeTxTransform(repo, { ...fresh, feedSpaceId: undefined }, {
      splits: [{ id: 'p1', catId: 'telecom', amountCents: 10_000 }],
    });
    expect((await db.transactions.get(mid))?.deleted).toBe(1);
    expect((await shownBalance(db, 'loan'))).toBe(-50_000);
  });

  it('removing the split retires its parts’ legs in the same write', async () => {
    const src = (await db.transactions.get('src'))!;
    await writeTxTransform(repo, { ...src, feedSpaceId: undefined }, {
      splits: [
        { id: 'p1', catId: 'telecom', amountCents: 4_000 },
        { id: 'p2', catId: 'savingDeposit', amountCents: 6_000, txType: 'saving', linkedAccountId: 'pot' },
      ],
    });
    const mid = mintId(partMirrorSourceId('src', 'p2'), 'pot');
    expect((await shownBalance(db, 'pot'))).toBe(6_000);

    const split = (await db.transactions.get('src'))!;
    await writeTxTransform(repo, { ...split, feedSpaceId: undefined }, { splits: null as never, catId: 'telecom', needsReview: 0 });
    expect((await db.transactions.get(mid))?.deleted).toBe(1);
    expect((await shownBalance(db, 'pot'))).toBe(0);
    expect((await db.transactions.get('src'))?.splits ?? null).toBeNull();
  });

  it('#228: a part arriving with a FOREIGN peer is a picked real row — it rides, nothing mints', async () => {
    await repo.upsert('transaction', 'priv', 'potrow', {
      accountId: 'pot', date: '2026-08-01', amountCents: 5_000, currency: 'EUR',
      merchant: 'Arrived already', needsReview: 0,
    });
    const src = (await db.transactions.get('src'))!;
    await writeTxTransform(repo, { ...src, feedSpaceId: undefined }, {
      splits: [
        { id: 'p1', catId: 'telecom', amountCents: 5_000 },
        { id: 'p2', catId: 'savingDeposit', amountCents: 5_000, txType: 'saving', linkedAccountId: 'pot', transferPeerId: 'potrow' },
      ],
    });
    expect(await db.transactions.get(mintId(partMirrorSourceId('src', 'p2'), 'pot'))).toBeUndefined();
    expect((await shownBalance(db, 'pot'))).toBe(5_000); // the picked row alone, nothing minted beside it
    const stored = (await db.transactions.get('src'))!.splits!;
    expect(stored.find((p) => p.id === 'p2')?.transferPeerId).toBe('potrow');
  });
});

describe('a hand-kept account reads the legs its links mint', () => {
  const SEED = '0001700000000000-0000-seed';
  const stores: DexieBackend[] = [];

  async function device(name: string) {
    const store = new DexieBackend(new MunniDB(`munni_legs_${name}_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock(name), { trackOutbox: true });
    const row = { accountId: 'bank', currency: 'EUR', merchant: 'To the pot', catId: 'savingDeposit', needsReview: 0 };
    await repo.upsertStamped('s', [
      { entity: 'account', entityId: 'bank', hlc: SEED, fields: { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 } },
      {
        entity: 'account',
        entityId: 'pot',
        hlc: SEED,
        fields: { name: 'Holiday pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 50_000, openingCents: 50_000, openingDate: '2026-12-22' },
      },
      { entity: 'transaction', entityId: 'p1', hlc: SEED, fields: { ...row, date: '2026-12-23', amountCents: -5_000 } },
      { entity: 'transaction', entityId: 'p2', hlc: SEED, fields: { ...row, date: '2026-12-23', amountCents: -3_000 } },
      { entity: 'transaction', entityId: 'old1', hlc: SEED, fields: { ...row, date: '2026-12-01', amountCents: -10_000 } },
    ]);
    await store.outboxDelete((await store.outboxAll()).map((op) => op.opId));
    return { store, repo };
  }

  const link = (repo: Repo, id: string) => writeTxTransform(repo, { id, spaceId: 's', feedSpaceId: undefined, needsReview: 0 }, { linkedAccountId: 'pot' });
  const potOn = async (store: DexieBackend) => (await visibleAccounts(store, 's')).find((a) => a.id === 'pot')?.balanceCents;

  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  it('two devices linking payments to one pot at the same time keep both once their changes meet', async () => {
    const [a, b] = [await device('a'), await device('b')];
    await link(a.repo, 'p1');
    await link(b.repo, 'p2');
    for (const [from, to] of [[a, b], [b, a]] as const) {
      for (const op of await from.store.outboxAll()) {
        await to.repo.upsertStamped(op.spaceId, [{ entity: op.entity, entityId: op.entityId, fields: op.fields, hlc: op.hlc, opId: op.opId, deleted: op.deleted }]);
      }
    }
    expect(await potOn(a.store)).toBe(58_000);
    expect(await potOn(b.store)).toBe(58_000);
  });

  it('a payment from before the pot’s opening date gets its leg but leaves the balance the person stated', async () => {
    const { store, repo } = await device('c');
    await link(repo, 'old1');
    expect((await store.get('transaction', mintId('old1', 'pot')))?.deleted).toBe(0);
    expect(await potOn(store)).toBe(50_000);
  });

  it('a link whose leg cannot be stored is not stored either: the payment never names a leg that is not there', async () => {
    const { store, repo } = await device('d');
    const upsert = Repo.prototype.upsert;
    const refused = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<Repo['upsert']>) {
      if (args[0] === 'transaction' && args[2] === mintId('p1', 'pot')) return Promise.reject(new Error('storage full'));
      return upsert.apply(this, args);
    } as Repo['upsert']);
    await expect(link(repo, 'p1')).rejects.toThrow('storage full');
    refused.mockRestore();
    const payment = await store.get('transaction', 'p1');
    expect(payment?.linkedAccountId ?? null).toBeNull();
    expect(payment?.transferPeerId ?? null).toBeNull();
    expect(await potOn(store)).toBe(50_000);
  });
});

describe('a leg on an account kept in another currency than its payment', () => {
  const DB = 'munni_mirror_fx';
  let db: MunniDB;
  let store: DexieBackend;
  let repo: Repo;
  // dollars to euro at 0.8, yen to euro at 0.0061, euro to dinar at 0.33, all on the last fixing before the payment
  const book: RateBook = {
    between(from, to) {
      const rates: Record<string, number> = { 'USD>EUR': 0.8, 'JPY>EUR': 0.0061, 'EUR>KWD': 0.33 };
      const rate = rates[`${from}>${to}`];
      return rate ? { rate, on: '2026-07-31', source: 'ECB' } : null;
    },
  };
  const noRates: RateBook = { between: () => null };
  const payment = (over: object = {}) => ({
    id: 'usd-pay',
    spaceId: 'priv',
    accountId: 'dollars',
    amountCents: -10_000,
    date: '2026-08-01',
    currency: 'USD',
    merchant: 'Loan instalment',
    rates: book,
    ...over,
  });
  const leg = async (id = 'usd-pay', accountId = 'loan') => db.transactions.get(mintId(id, accountId));

  beforeEach(async () => {
    indexedDB.deleteDatabase(DB);
    db = new MunniDB(DB);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('fx'), { trackOutbox: false });
    await repo.upsert('space', 'priv', 'priv', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'priv', 'dollars', { name: 'Dollars', type: 'checking', source: 'manual', currency: 'USD', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'yen', { name: 'Yen', type: 'checking', source: 'manual', currency: 'JPY', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'euro', { name: 'Euro', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'loan', { name: 'Loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -50_000, openingCents: -50_000 });
    await repo.upsert('account', 'priv', 'dinar-loan', { name: 'Dinar loan', type: 'loan', source: 'manual', currency: 'KWD', balanceCents: -500_000, openingCents: -500_000 });
    await repo.upsert('transaction', 'priv', 'usd-pay', { accountId: 'dollars', date: '2026-08-01', amountCents: -10_000, currency: 'USD', merchant: 'Loan instalment', needsReview: 0 });
  });

  afterEach(async () => {
    await store.destroy();
  });

  it('a payment from a dollar account onto a euro loan moves the loan by the estimate, and the leg says it is one', async () => {
    const plan = await planMirrorChange(store, payment(), undefined, 'loan', undefined, undefined);
    expect(plan.sourceFields.transferPeerId).toBe(mintId('usd-pay', 'loan'));
    await plan.execute(repo);
    expect(await leg()).toMatchObject({ accountId: 'loan', amountCents: 8_000, currency: 'EUR', fx: { derived: 'amountCents', rate: '0.8', on: '2026-07-31', source: 'ECB' } });
    expect(await shownBalance(db, 'loan')).toBe(-42_000);
  });

  it('an amount the person typed for the loan is kept as typed, with no mark, also when rates change', async () => {
    await (await planMirrorChange(store, payment({ counterCents: 8_250 }), undefined, 'loan', undefined, undefined)).execute(repo);
    expect(await leg()).toMatchObject({ amountCents: 8_250, currency: 'EUR' });
    expect((await leg())?.fx ?? null).toBeNull();

    const later: RateBook = { between: () => ({ rate: 0.95, on: '2026-08-10', source: 'ECB' }) };
    const resize = await planMirrorChange(store, payment({ amountCents: -12_000, rates: later }), 'loan', 'loan', mintId('usd-pay', 'loan'), undefined);
    await resize.execute(repo);
    expect(await leg()).toMatchObject({ amountCents: 8_250 });
    expect(await shownBalance(db, 'loan')).toBe(-41_750);
  });

  it('an estimated leg is worked out again when its payment changes; without a rate then, by the rate it states', async () => {
    await (await planMirrorChange(store, payment(), undefined, 'loan', undefined, undefined)).execute(repo);
    await (await planMirrorChange(store, payment({ amountCents: -20_000 }), 'loan', 'loan', mintId('usd-pay', 'loan'), undefined)).execute(repo);
    expect(await leg()).toMatchObject({ amountCents: 16_000, fx: { rate: '0.8' } });
    await (await planMirrorChange(store, payment({ amountCents: -5_000, rates: noRates }), 'loan', 'loan', mintId('usd-pay', 'loan'), undefined)).execute(repo);
    expect(await leg()).toMatchObject({ amountCents: 4_000, fx: { rate: '0.8', on: '2026-07-31' } });
  });

  it('with no rate and nothing typed no leg is made and the loan stays where it was', async () => {
    const plan = await planMirrorChange(store, payment({ rates: noRates }), undefined, 'loan', undefined, undefined);
    expect(plan.sourceFields).not.toHaveProperty('transferPeerId');
    await plan.execute(repo);
    expect(await leg()).toBeUndefined();
    expect(await shownBalance(db, 'loan')).toBe(-50_000);
    expect(await mintMirrorForExistingLink(store, repo, payment({ rates: noRates }), 'loan', undefined)).toBeNull();
    expect(await mintMirrorForExistingLink(store, repo, payment({ rates: noRates, counterCents: 7_900 }), 'loan', undefined)).toBe(mintId('usd-pay', 'loan'));
    expect(await shownBalance(db, 'loan')).toBe(-42_100);
  });

  it('an amount typed for the loan replaces the estimate on the leg, and makes the leg that was missing', async () => {
    await (await planMirrorChange(store, payment(), undefined, 'loan', undefined, undefined)).execute(repo);
    expect(await setTypedLeg(store, repo, { ...payment(), counterCents: 8_100 }, 'loan', mintId('usd-pay', 'loan'))).toBe(mintId('usd-pay', 'loan'));
    expect(await leg()).toMatchObject({ amountCents: 8_100, fx: null });
    expect(await shownBalance(db, 'loan')).toBe(-41_900);

    await repo.upsert('transaction', 'priv', 'usd-two', { accountId: 'dollars', date: '2026-08-02', amountCents: -1_000, currency: 'USD', merchant: 'Loan instalment', needsReview: 0 });
    expect(await setTypedLeg(store, repo, { ...payment({ id: 'usd-two', amountCents: -1_000, rates: noRates }), counterCents: 790 }, 'loan', undefined)).toBe(mintId('usd-two', 'loan'));
    expect(await leg('usd-two')).toMatchObject({ amountCents: 790, currency: 'EUR' });
  });

  it('the same currency on both sides mints exactly as before: the payment\'s own amount, no mark, no rate asked', async () => {
    const asked = vi.fn(() => null);
    await repo.upsert('transaction', 'priv', 'eur-pay', { accountId: 'euro', date: '2026-08-01', amountCents: -10_000, currency: 'EUR', merchant: 'Loan instalment', needsReview: 0 });
    await (await planMirrorChange(store, payment({ id: 'eur-pay', accountId: 'euro', currency: 'EUR', rates: { between: asked } }), undefined, 'loan', undefined, undefined)).execute(repo);
    const minted = (await leg('eur-pay')) as unknown as Record<string, unknown>;
    expect(minted).toMatchObject({ amountCents: 10_000, currency: 'EUR' });
    expect(minted).not.toHaveProperty('fx');
    expect(asked).not.toHaveBeenCalled();
    expect(await shownBalance(db, 'loan')).toBe(-40_000);
  });

  it('an account whose bank names no currency ("XXX") takes the payment as its own: no rate asked, no mark', () => {
    const asked = vi.fn(() => null);
    expect(legInOtherCurrency({ currency: 'XXX' }, 'EUR')).toBe(false);
    expect(legInOtherCurrency({ currency: 'EUR' }, 'xxx')).toBe(false);
    expect(legFigure({ amountCents: -10_000, currency: 'EUR', date: '2026-08-01', rates: { between: asked } }, { currency: 'XXX' })).toEqual({ amountCents: 10_000, fx: null });
    expect(asked).not.toHaveBeenCalled();
  });

  it('yen onto a euro loan and euro onto a dinar loan are converted in each currency\'s own minor units', async () => {
    await repo.upsert('transaction', 'priv', 'jpy-pay', { accountId: 'yen', date: '2026-08-01', amountCents: -12_345, currency: 'JPY', merchant: 'Loan instalment', needsReview: 0 });
    await (await planMirrorChange(store, payment({ id: 'jpy-pay', accountId: 'yen', amountCents: -12_345, currency: 'JPY' }), undefined, 'loan', undefined, undefined)).execute(repo);
    expect(await leg('jpy-pay')).toMatchObject({ amountCents: 7_530, currency: 'EUR' });

    await repo.upsert('transaction', 'priv', 'eur-pay', { accountId: 'euro', date: '2026-08-01', amountCents: -10_000, currency: 'EUR', merchant: 'Loan instalment', needsReview: 0 });
    await (await planMirrorChange(store, payment({ id: 'eur-pay', accountId: 'euro', currency: 'EUR' }), undefined, 'dinar-loan', undefined, undefined)).execute(repo);
    expect(await leg('eur-pay', 'dinar-loan')).toMatchObject({ amountCents: 33_000, currency: 'KWD', minorUnits: 3 });
    expect(await shownBalance(db, 'dinar-loan')).toBe(-467_000);
  });

  it('a link written through the payment reads the rates the device keeps', async () => {
    await store.metaPut(RATES_META_KEY, { v: 2, fixings: { '2026-07-31': { USD: '1.25' } }, asked: {} });
    await writeTxTransform(repo, { id: 'usd-pay', spaceId: 'priv', feedSpaceId: undefined, needsReview: 0 }, { linkedAccountId: 'loan' });
    expect(await leg()).toMatchObject({ amountCents: 8_000, currency: 'EUR', fx: { rate: '0.8', on: '2026-07-31', source: 'ECB' } });
    expect((await db.transactions.get('usd-pay'))?.transferPeerId).toBe(mintId('usd-pay', 'loan'));
  });
});

// #820: one bank payment is read in every space that shows its account, and each space says for itself what the other
// side was. The entry's id used to be the payment's alone, so two spaces overwrote each other's entry
describe('one payment read in two spaces', () => {
  const DB = 'munni_mirror_mint_spaces';
  let db: MunniDB;
  let store: DexieBackend;
  let repo: Repo;

  const payment = (spaceId: string) => ({
    id: 'pay',
    spaceId,
    accountId: 'bank',
    amountCents: -2_500,
    date: '2026-08-01',
    currency: 'EUR',
    merchant: 'Cash machine',
    rates: NO_RATES,
  });
  const wallet = (name: string) => ({ name, type: 'cash' as const, source: 'manual' as const, currency: 'EUR', balanceCents: 0, openingCents: 0 });
  const live = async (id: string) => (await db.transactions.get(id))?.deleted === 0;
  /** what a device does when its space names `accountId` as the payment's other side */
  const name = async (spaceId: string, accountId: string, currentPeerId?: string) => {
    const plan = await planMirrorChange(store, payment(spaceId), undefined, accountId, currentPeerId, undefined);
    await plan.execute(repo);
    return plan.sourceFields.transferPeerId;
  };

  beforeEach(async () => {
    indexedDB.deleteDatabase(DB);
    db = new MunniDB(DB);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('ms'), { trackOutbox: false });
    for (const id of ['home', 'club']) await repo.upsert('space', id, id, { name: id, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'feed', 'bank', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('transaction', 'feed', 'pay', { accountId: 'bank', date: '2026-08-01', amountCents: -2_500, currency: 'EUR', merchant: 'Cash machine', needsReview: 0 });
    await repo.upsert('account', 'home', 'wallet-home', wallet('Home cash'));
    await repo.upsert('account', 'club', 'wallet-club', wallet('Club cash'));
  });

  afterEach(async () => {
    await store.destroy();
  });

  it('each space that names a wallet of its own gets an entry of its own, and each wallet counts its one', async () => {
    const home = await name('home', 'wallet-home');
    const club = await name('club', 'wallet-club');

    expect(home).toBe(mintId('pay', 'wallet-home'));
    expect(club).toBe(mintId('pay', 'wallet-club'));
    expect(home).not.toBe(club);
    expect(await db.transactions.get(home!)).toMatchObject({ spaceId: 'home', accountId: 'wallet-home', amountCents: 2_500, transferPeerId: 'pay', mintedFor: 'home', deleted: 0 });
    expect(await db.transactions.get(club!)).toMatchObject({ spaceId: 'club', accountId: 'wallet-club', amountCents: 2_500, transferPeerId: 'pay', mintedFor: 'club', deleted: 0 });
    expect(await shownBalance(db, 'wallet-home')).toBe(2_500);
    expect(await shownBalance(db, 'wallet-club')).toBe(2_500);
  });

  it('a space that takes its wallet off the payment ends its own entry and leaves the other space its one', async () => {
    const home = await name('home', 'wallet-home');
    const club = await name('club', 'wallet-club');

    const off = await planMirrorChange(store, payment('home'), 'wallet-home', undefined, home!, undefined);
    await off.execute(repo);

    expect(off.sourceFields.transferPeerId).toBeNull();
    expect(await live(home!)).toBe(false);
    expect(await live(club!)).toBe(true);
    expect(await shownBalance(db, 'wallet-home')).toBe(0);
    expect(await shownBalance(db, 'wallet-club')).toBe(2_500);
  });

  it('a space that names another wallet moves its own entry and never the other space\'s', async () => {
    await repo.upsert('account', 'home', 'jar-home', wallet('Home jar'));
    const home = await name('home', 'wallet-home');
    const club = await name('club', 'wallet-club');

    const move = await planMirrorChange(store, payment('home'), 'wallet-home', 'jar-home', home!, undefined);
    await move.execute(repo);

    expect(move.sourceFields.transferPeerId).toBe(mintId('pay', 'jar-home'));
    expect(await live(home!)).toBe(false);
    expect(await live(club!)).toBe(true);
    expect(await shownBalance(db, 'jar-home')).toBe(2_500);
    expect(await shownBalance(db, 'wallet-club')).toBe(2_500);
  });

  it('two spaces that show one wallet and both name it make one movement of money on it, not two', async () => {
    await repo.upsert('accountLink', 'club', accountLinkId('club', 'home'), { feedSpaceId: 'home', accountId: 'wallet-home', historyFrom: '2026-01-01', archived: 0 });

    const home = await name('home', 'wallet-home');
    const club = await name('club', 'wallet-home');

    expect(club).toBe(home);
    expect((await db.transactions.toArray()).filter((row) => row.accountId === 'wallet-home' && row.deleted === 0)).toHaveLength(1);
    expect(await shownBalance(db, 'wallet-home')).toBe(2_500);
  });

  it('a second device that names the same wallet for the payment lands on the same entry', async () => {
    const first = await name('home', 'wallet-home');
    const second = await name('home', 'wallet-home');

    expect(second).toBe(first);
    expect(await shownBalance(db, 'wallet-home')).toBe(2_500);
  });

  describe('an entry from before ids named the account', () => {
    const old = legacyMintId('pay');
    beforeEach(async () => {
      await repo.upsert('transaction', 'home', old, {
        accountId: 'wallet-home', date: '2026-08-01', amountCents: 2_500, currency: 'EUR', merchant: 'Cash machine', needsReview: 0, linkedAccountId: 'bank', transferPeerId: 'pay',
      });
    });

    it('is the entry: naming its wallet again adopts it and makes no second one', async () => {
      expect(await name('home', 'wallet-home')).toBe(old);
      expect(await db.transactions.get(mintId('pay', 'wallet-home'))).toBeUndefined();
      expect(await shownBalance(db, 'wallet-home')).toBe(2_500);
    });

    it('follows its payment: a new amount resizes it, and taking the wallet off ends it', async () => {
      const resize = await planMirrorChange(store, { ...payment('home'), amountCents: -3_000 }, 'wallet-home', 'wallet-home', old, undefined);
      await resize.execute(repo);
      expect(await db.transactions.get(old)).toMatchObject({ amountCents: 3_000, deleted: 0 });

      const off = await planMirrorChange(store, payment('home'), 'wallet-home', undefined, old, undefined);
      await off.execute(repo);
      expect(off.sourceFields.transferPeerId).toBeNull();
      expect(await live(old)).toBe(false);
      expect(await shownBalance(db, 'wallet-home')).toBe(0);
    });

    it('does not stand in for another space\'s wallet: that space gets an entry of its own', async () => {
      const club = await name('club', 'wallet-club', old);

      expect(club).toBe(mintId('pay', 'wallet-club'));
      expect(await live(old)).toBe(true);
      expect(await db.transactions.get(old)).toMatchObject({ accountId: 'wallet-home', spaceId: 'home' });
      expect(await shownBalance(db, 'wallet-home')).toBe(2_500);
      expect(await shownBalance(db, 'wallet-club')).toBe(2_500);
    });
  });
});
