// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { legacyMintId, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { HlcClock } from '@/sync/hlc';
import { settleCounterEntries } from './mintUpkeep';

const HOME = 'space-home';
const OTHER = 'space-other';
const FEED = 'feed-bank';
const PAYMENT = 'tx-bank';
const CASH = 'wallet-cash';
const JAR = 'wallet-jar';
const T1 = '0mxa00001-0000-phone';
const T2 = '0mxa00002-0000-tablet';
const T3 = '0mxa00003-0000-phone';

describe('settleCounterEntries', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function opened() {
    const store = new DexieBackend(new MunniDB(`munni_mint_upkeep_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('mu'), { trackOutbox: true });
    const put = (spaceId: string, entity: 'transaction' | 'txMeta', entityId: string, hlc: string, fields: Record<string, unknown>) =>
      repo.upsertStamped(spaceId, [{ entity, entityId, hlc, fields }]);
    await put(FEED, 'transaction', PAYMENT, T1, { accountId: 'acct-bank', date: '2026-07-05', amountCents: -2_500, currency: 'EUR', merchant: 'Shop', needsReview: 0 });
    /** munni's own entry for the payment (or part) on a wallet, as the planner writes it */
    const entry = (wallet: string, hlc: string, more: Record<string, unknown> = {}, sourceRef = PAYMENT) =>
      put(HOME, 'transaction', mintId(sourceRef, wallet), hlc, {
        accountId: wallet,
        date: '2026-07-05',
        amountCents: 2_500,
        currency: 'EUR',
        merchant: 'Shop',
        needsReview: 0,
        linkedAccountId: 'acct-bank',
        transferPeerId: sourceRef,
        mintedFor: HOME,
        ...more,
      });
    /** what a space says about the payment's other side */
    const story = (spaceId: string, hlc: string, fields: Record<string, unknown>) =>
      put(spaceId, 'txMeta', txMetaId(spaceId, PAYMENT), hlc, { txId: PAYMENT, needsReview: 0, ...fields });
    const live = async (id: string) => (await store.get('transaction', id))?.deleted === 0;
    return { store, repo, put, entry, story, live };
  }

  it('an entry the payment stopped naming is taken away: two devices each named a wallet, and one of the two stands', async () => {
    const { store, repo, entry, story, live } = await opened();
    await entry(CASH, T1);
    await entry(JAR, T2);
    await story(HOME, T2, { linkedAccountId: JAR, transferPeerId: mintId(PAYMENT, JAR) });

    expect(await settleCounterEntries(store, repo)).toBe(1);

    expect(await live(mintId(PAYMENT, CASH))).toBe(false);
    expect(await live(mintId(PAYMENT, JAR))).toBe(true);
    // every device takes it away as the same change
    const [op] = (await store.outboxAll()).filter((queued) => queued.entityId === mintId(PAYMENT, CASH) && queued.deleted);
    expect(op.hlc.startsWith(`${T1}~`)).toBe(true);
  });

  it('an entry newer than what the payment says waits: the word that names it may still be on its way', async () => {
    const { store, repo, entry, story, live } = await opened();
    await story(HOME, T2, { linkedAccountId: JAR, transferPeerId: mintId(PAYMENT, JAR) });
    await entry(JAR, T2);
    await entry(CASH, T3);

    expect(await settleCounterEntries(store, repo)).toBe(0);

    expect(await live(mintId(PAYMENT, CASH))).toBe(true);
  });

  it('an entry of a space whose word on the payment is not on this device stays', async () => {
    const { store, repo, entry, live } = await opened();
    await entry(CASH, T1);

    expect(await settleCounterEntries(store, repo)).toBe(0);

    expect(await live(mintId(PAYMENT, CASH))).toBe(true);
  });

  it('an entry another space on this device still names stays', async () => {
    const { store, repo, entry, story, live } = await opened();
    await entry(CASH, T1);
    await story(HOME, T2, { linkedAccountId: null, transferPeerId: null });
    await story(OTHER, T1, { linkedAccountId: CASH, transferPeerId: mintId(PAYMENT, CASH) });

    expect(await settleCounterEntries(store, repo)).toBe(0);

    expect(await live(mintId(PAYMENT, CASH))).toBe(true);
  });

  it('a wallet taken off the payment on a device that never saw the entry leaves none behind', async () => {
    const { store, repo, entry, story, live } = await opened();
    await entry(CASH, T1);
    await story(HOME, T2, { linkedAccountId: null, transferPeerId: null });

    expect(await settleCounterEntries(store, repo)).toBe(1);

    expect(await live(mintId(PAYMENT, CASH))).toBe(false);
  });

  it('the entry of a part goes by what its part says, and a part that is gone names nothing', async () => {
    const { store, repo, entry, story, live } = await opened();
    const kept = partMirrorSourceId(PAYMENT, 'part-1');
    const gone = partMirrorSourceId(PAYMENT, 'part-2');
    await entry(CASH, T1, { amountCents: 1_000 }, kept);
    await entry(JAR, T1, { amountCents: 1_000 }, kept);
    await entry(CASH, T1, { amountCents: 1_500 }, gone);
    await story(HOME, T2, { splits: [{ id: 'part-1', amountCents: -1_000, linkedAccountId: JAR, transferPeerId: mintId(kept, JAR) }] });

    expect(await settleCounterEntries(store, repo)).toBe(2);

    expect(await live(mintId(kept, JAR))).toBe(true);
    expect(await live(mintId(kept, CASH))).toBe(false);
    expect(await live(mintId(gone, CASH))).toBe(false);
  });

  it('a payment that carries its own word is read on its own row', async () => {
    const { store, repo, put, live } = await opened();
    await put(HOME, 'transaction', 'tx-own', T2, {
      accountId: 'acct-own',
      date: '2026-07-06',
      amountCents: -900,
      currency: 'EUR',
      merchant: 'Market',
      needsReview: 0,
      linkedAccountId: JAR,
      transferPeerId: mintId('tx-own', JAR),
    });
    const base = { date: '2026-07-06', amountCents: 900, currency: 'EUR', merchant: 'Market', needsReview: 0, linkedAccountId: 'acct-own', transferPeerId: 'tx-own', mintedFor: HOME };
    await put(HOME, 'transaction', mintId('tx-own', JAR), T2, { ...base, accountId: JAR });
    await put(HOME, 'transaction', mintId('tx-own', CASH), T1, { ...base, accountId: CASH });

    expect(await settleCounterEntries(store, repo)).toBe(1);

    expect(await live(mintId('tx-own', CASH))).toBe(false);
    expect(await live(mintId('tx-own', JAR))).toBe(true);
  });

  it('an entry from before ids named the account is never judged by what the payment says', async () => {
    const { store, repo, put, story, live } = await opened();
    await put(HOME, 'transaction', legacyMintId(PAYMENT), T1, {
      accountId: CASH,
      date: '2026-07-05',
      amountCents: 2_500,
      currency: 'EUR',
      merchant: 'Shop',
      needsReview: 0,
      transferPeerId: PAYMENT,
    });
    await story(HOME, T2, { linkedAccountId: null, transferPeerId: null });

    expect(await settleCounterEntries(store, repo)).toBe(0);

    expect(await live(legacyMintId(PAYMENT))).toBe(true);
  });

  describe('an old entry that lives on beside the entry under the id of its own', () => {
    const old = (wallet: string, fields: Record<string, unknown> = {}) => ({
      accountId: wallet,
      date: '2026-07-05',
      amountCents: 2_500,
      currency: 'EUR',
      merchant: 'Shop',
      needsReview: 0,
      linkedAccountId: 'acct-bank',
      transferPeerId: PAYMENT,
      ...fields,
    });

    it('hands over what it holds newer and ends, as the server moves an entry', async () => {
      const { store, repo, put, entry, story, live } = await opened();
      await put(HOME, 'transaction', legacyMintId(PAYMENT), T1, old(CASH));
      await entry(CASH, T2, { notes: 'kept' });
      await story(HOME, T2, { linkedAccountId: CASH, transferPeerId: mintId(PAYMENT, CASH) });
      // a change another device made to the old row before it knew the new one
      await put(HOME, 'transaction', legacyMintId(PAYMENT), T3, { amountCents: 3_100 });

      expect(await settleCounterEntries(store, repo)).toBe(1);

      expect(await live(legacyMintId(PAYMENT))).toBe(false);
      const own = (await store.get('transaction', mintId(PAYMENT, CASH)))!;
      expect(own).toMatchObject({ deleted: 0, amountCents: 3_100, notes: 'kept', merchant: 'Shop', mintedFor: HOME });
      expect(own.fieldVersions.amountCents).toBe(`${T3}~`);
      expect(own.fieldVersions.merchant).toBe(T2);
    });

    it('stays ended where that entry was ended since', async () => {
      const { store, repo, put, entry, live } = await opened();
      await put(HOME, 'transaction', legacyMintId(PAYMENT), T1, old(CASH));
      await entry(CASH, T1);
      await repo.upsertStamped(HOME, [{ entity: 'transaction', entityId: mintId(PAYMENT, CASH), hlc: T3, fields: {}, deleted: true }]);

      expect(await settleCounterEntries(store, repo)).toBe(1);

      expect(await live(legacyMintId(PAYMENT))).toBe(false);
      expect(await live(mintId(PAYMENT, CASH))).toBe(false);
    });

    it('is left alone while no such entry exists: it is the entry', async () => {
      const { store, repo, put, live } = await opened();
      await put(HOME, 'transaction', legacyMintId(PAYMENT), T1, old(CASH));

      expect(await settleCounterEntries(store, repo)).toBe(0);

      expect(await live(legacyMintId(PAYMENT))).toBe(true);
    });
  });
});
