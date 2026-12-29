// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { AccountSource, AccountType } from '@/db/types';
import { accountLinkId, txMetaId } from '@/domain/feedIds';
import { counterTypesFor, pickedCounterCat } from '@/domain/txType';
import { HlcClock } from '@/sync/hlc';
import { outsideAccounts } from './accounts';
import { migrateBareSpecialRows } from './categoryModel';
import { settleCounterEntry } from './counterEntry';
import { linkAllCounterparties } from './counterLink';
import { NO_RATES } from './mirrorMint';
import { memoViews } from './prediction';
import { prepareSpaceMap } from './reviewPass';
import { linkTransferPairs } from './transferMatch';
import { txAsStored } from './txRecord';

// one transfer between a current account the space "work" shows and a savings account the space "home" shows: each space
// holds its own side, names the other account, and files its side by itself
const WORK = 'work';
const HOME = 'home';
const DAY = '2026-03-02';
const MAIN = { id: 'main', iban: 'NL01TEST0000000001' };
const JAR = { id: 'jar', iban: 'NL02TEST0000000002' };

describe('a counterparty in another space', () => {
  let db: MunniDB;
  let store: DexieBackend;
  let repo: Repo;
  beforeEach(async () => {
    db = new MunniDB(`counterspaces_${Math.random().toString(36).slice(2)}`);
    store = new DexieBackend(db);
    repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    for (const id of [WORK, HOME]) await repo.upsert('space', id, id, { name: id, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  });
  afterEach(() => store.destroy());

  /** an account of one space: hand-kept in it, or a bank's in a feed of its own that the space attached. The bank calls
   *  every account a checking one unless it states otherwise, so the space's own word is the type */
  const account = async (spaceId: string, at: { id: string; iban: string }, type: AccountType, source: AccountSource) => {
    const face = { name: `Account ${at.id}`, source, currency: 'EUR', balanceCents: 0, openingCents: 0, iban: at.iban };
    if (source === 'manual') return repo.upsert('account', spaceId, at.id, { ...face, type });
    await repo.upsert('account', `feed-${at.id}`, at.id, { ...face, type: 'checking' });
    return repo.upsert('accountLink', spaceId, accountLinkId(spaceId, `feed-${at.id}`), { feedSpaceId: `feed-${at.id}`, accountId: at.id, type, archived: 0 });
  };
  /** both sides of the transfer as the two banks deliver them, or as they are typed on hand-kept accounts */
  const transfer = async (source: AccountSource, filed: { work?: string; home?: string } = {}) => {
    await account(WORK, MAIN, 'checking', source);
    await account(HOME, JAR, 'savings', source);
    const row = { date: DAY, currency: 'EUR', merchant: 'Own transfer' };
    const side = async (spaceId: string, id: string, at: { id: string }, amountCents: number, counterIban: string, catId: string | undefined) => {
      const word = catId ? { catId, needsReview: 0 as const } : { needsReview: 1 as const };
      const bank = source !== 'manual';
      await repo.upsert('transaction', bank ? `feed-${at.id}` : spaceId, id, { ...row, accountId: at.id, amountCents, counterIban, ...(bank ? {} : word) });
      if (bank) await repo.upsert('txMeta', spaceId, txMetaId(spaceId, id), { txId: id, ...word });
    };
    await side(WORK, 'left', MAIN, -5_000, JAR.iban, filed.work);
    await side(HOME, 'arrived', JAR, 5_000, MAIN.iban, filed.home);
  };
  const read = async (spaceId: string) =>
    (await visibleTransactions(store, spaceId)).map((tx) => ({ id: tx.id, catId: tx.catId, on: tx.linkedAccountId ?? null, pair: tx.transferPeerId ?? null }));
  const everything = async () => ({ rows: (await store.allRows('transaction')).filter((r) => r.deleted === 0), words: await store.allRows('txMeta') });

  const KINDS: AccountSource[] = ['connector', 'manual'];

  it.each(KINDS)('%s: each side names the other account by its number, and neither space gets a row', async (source) => {
    await transfer(source);
    for (const spaceId of [WORK, HOME]) expect(await linkAllCounterparties(store, repo, spaceId)).toBe(1);
    expect(await linkTransferPairs(store, repo)).toBe(0);
    expect(await read(WORK)).toEqual([{ id: 'left', catId: 'savingDeposit', on: JAR.id, pair: null }]);
    expect(await read(HOME)).toEqual([{ id: 'arrived', catId: 'savingDeposit', on: MAIN.id, pair: null }]);
    expect((await everything()).rows).toHaveLength(2);
  });

  it.each(KINDS)('%s: a side filed as Funding stays so, and the other side stays Set aside', async (source) => {
    await transfer(source, { work: 'fundingOut', home: 'savingDeposit' });
    for (const spaceId of [WORK, HOME]) await linkAllCounterparties(store, repo, spaceId);
    expect(await read(WORK)).toEqual([{ id: 'left', catId: 'fundingOut', on: JAR.id, pair: null }]);
    expect(await read(HOME)).toEqual([{ id: 'arrived', catId: 'savingDeposit', on: MAIN.id, pair: null }]);
  });

  it.each(KINDS)('%s: what munni prepares for the review names the other space’s account, also beside Funding', async (source) => {
    await transfer(source);
    const draftOf = async (spaceId: string, id: string) => (await prepareSpaceMap(store, spaceId, memoViews(store), async () => () => null))[id].draft;
    expect(await draftOf(WORK, 'left')).toMatchObject({ linkedAccountId: JAR.id, catId: 'savingDeposit' });
    expect(await draftOf(HOME, 'arrived')).toMatchObject({ linkedAccountId: MAIN.id, catId: 'savingDeposit' });
    const left = (await visibleTransactions(store, WORK))[0];
    await writeTxTransform(repo, left, { catId: 'fundingOut' });
    expect(await draftOf(WORK, 'left')).toMatchObject({ linkedAccountId: JAR.id, catId: 'fundingOut' });
  });

  it('a movement filed without its account is not taken for a stray one: the number names the other space’s account', async () => {
    await transfer('connector', { work: 'transferOut' });
    await account(HOME, { id: 'second', iban: 'NL03TEST0000000003' }, 'checking', 'connector');
    const left = (await store.get('transaction', 'left'))!;
    await repo.upsert('transaction', left.spaceId, 'left', { counterIban: 'NL03TEST0000000003' });
    await migrateBareSpecialRows(store, repo);
    expect(await read(WORK)).toEqual([{ id: 'left', catId: 'transferOut', on: 'second', pair: null }]);
  });

  it('a name alone never names an account of another space', async () => {
    await transfer('connector');
    await repo.upsert('account', 'feed-jar', 'jar', { name: 'Vakantiepot' });
    const left = (await store.get('transaction', 'left'))!;
    await repo.upsert('transaction', left.spaceId, 'left', { counterIban: 'NL09TEST0000000009', merchant: 'Naar vakantiepot' });
    await repo.upsert('txMeta', WORK, txMetaId(WORK, 'left'), { catId: 'savingDeposit', needsReview: 0 });
    await migrateBareSpecialRows(store, repo);
    expect((await read(WORK))[0].on).toBeNull();
  });

  it('a payment somebody filed as ordinary spending stays so: only the account of the space itself makes it a movement', async () => {
    await transfer('connector', { work: 'groceries', home: 'salary' });
    for (const spaceId of [WORK, HOME]) expect(await linkAllCounterparties(store, repo, spaceId)).toBe(0);
    expect(await read(WORK)).toEqual([{ id: 'left', catId: 'groceries', on: null, pair: null }]);
    expect(await read(HOME)).toEqual([{ id: 'arrived', catId: 'salary', on: null, pair: null }]);
  });

  it('an account of the space itself is named before the other space’s copy of the same number', async () => {
    await transfer('connector');
    await account(WORK, { id: 'own-jar', iban: JAR.iban }, 'savings', 'manual');
    await linkAllCounterparties(store, repo, WORK);
    expect((await read(WORK)).find((tx) => tx.id === 'left')?.on).toBe('own-jar');
  });

  it('an account is offered as the kind its own space holds it as, and one this device cannot reach is not offered', async () => {
    await transfer('connector');
    await account(HOME, { id: 'closed', iban: 'NL04TEST0000000004' }, 'savings', 'manual');
    await repo.upsert('space', 'left-behind', 'left-behind', { name: 'Left', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'left-behind', 'theirs', { name: 'Theirs', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.remove('space', 'left-behind', 'left-behind');
    await repo.upsert('account', HOME, 'closed', { archived: 1 });
    const offered = (await outsideAccounts(store, WORK)).map(({ account: a }) => [a.id, a.type]);
    expect(offered).toEqual([[JAR.id, 'savings']]);
    expect(counterTypesFor('fundingOut', 'checking', 'debit')).toContain('savings');
    expect((await outsideAccounts(store, HOME)).map(({ account: a }) => [a.id, a.type])).toEqual([[MAIN.id, 'checking']]);
  });

  /** what the payment's page, the review card and the editor write for a picked account */
  const pick = async (spaceId: string, id: string, accountId: string) => {
    const tx = (await visibleTransactions(store, spaceId)).find((row) => row.id === id)!;
    const type = (await outsideAccounts(store, spaceId)).find(({ account: a }) => a.id === accountId)!.account.type;
    const ledger = spaceId === WORK ? 'checking' : 'savings';
    await writeTxTransform(repo, tx, { linkedAccountId: accountId, catId: pickedCounterCat(tx.catId, ledger, type, tx.amountCents), needsReview: 0 });
    const from = (await txAsStored(store, spaceId, id))!;
    await settleCounterEntry(repo, from, { from: undefined, make: 'asked', rates: NO_RATES });
  };

  it.each(KINDS)('%s: a picked account of the other space is only named: that space’s rows and words stay to the letter', async (source) => {
    await transfer(source, { work: 'fundingOut', home: 'savingInterest' });
    const before = await everything();
    await pick(WORK, 'left', JAR.id);
    expect(await read(WORK)).toEqual([{ id: 'left', catId: 'fundingOut', on: JAR.id, pair: null }]);
    const afterWork = await everything();
    const homes = (all: Awaited<ReturnType<typeof everything>>) => [all.rows.filter((r) => r.id !== 'left'), all.words.filter((w) => w.spaceId === HOME)];
    expect(homes(afterWork)).toEqual(homes(before));

    // the mirror: home files its side by itself, and the first space's word stays
    await pick(HOME, 'arrived', MAIN.id);
    expect(await read(HOME)).toEqual([{ id: 'arrived', catId: 'savingDeposit', on: MAIN.id, pair: null }]);
    const works = (all: Awaited<ReturnType<typeof everything>>) => [all.rows.filter((r) => r.id !== 'arrived'), all.words.filter((w) => w.spaceId === WORK)];
    expect(works(await everything())).toEqual(works(afterWork));
  });
});
