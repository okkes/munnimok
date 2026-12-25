// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { legacyMintId, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { shownBalanceCents } from '@/domain/manualBalance';
import { moveManualOpenings } from './manualOpenings';

const SPACE = 'space-fixture';
// the same fixture as domain/manualBalance.test.ts and the server's ManualOpeningFoldTests
const STAMP = '0001781000000000-0000-fixture';
const LOAN = 'acct-fixture-loan';

describe('moveManualOpenings', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function seeded() {
    const store = new DexieBackend(new MunniDB(`munni_openings_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('mo'), { trackOutbox: true });
    const rowStamp = '0001780000000000-0000-seed';
    const tx = (id: string, fields: Record<string, unknown>) => ({
      entity: 'transaction' as const,
      entityId: id,
      hlc: rowStamp,
      fields: { accountId: LOAN, currency: 'EUR', merchant: 'Payment', needsReview: 0, ...fields },
    });
    await repo.upsertStamped(SPACE, [
      {
        entity: 'account',
        entityId: LOAN,
        hlc: STAMP,
        fields: { name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -1_000_000, balanceAsOf: '2026-06-01' },
      },
      tx('r1', { date: '2026-05-15', amountCents: 50_000 }),
      tx('r2', { date: '2026-06-01', amountCents: 20_000 }),
      tx('r3', { date: '2026-06-02', amountCents: 30_000 }),
      tx('r5', { date: '2026-07-02', amountCents: 10_000, replacedBy: 'r6' }),
      tx('r6', { date: '2026-07-02', amountCents: 12_000 }),
      tx('r7', { date: '2026-05-01', amountCents: 7_000, loanCounted: 1 }),
      tx('r8', { accountId: 'other', date: '2026-07-01', amountCents: 99_999 }),
    ]);
    await repo.upsertStamped(SPACE, [{ ...tx('r4', { date: '2026-07-01', amountCents: -5_000 }), deleted: true }]);
    await repo.upsertStamped(SPACE, [
      { entity: 'account', entityId: 'acct-bank', hlc: STAMP, fields: { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 1 } },
    ]);
    await store.outboxDelete((await store.outboxAll()).map((op) => op.opId));
    return { store, repo };
  }

  it('writes the pinned opening under the pinned id and stamp, and the shown balance stays what it was', async () => {
    const { store, repo } = await seeded();
    const before = shownBalanceCents((await store.get('account', LOAN))!, await store.allRows('transaction'));

    expect(await moveManualOpenings(store, repo, { unseen: 'write' })).toBe(1);

    const loan = (await store.get('account', LOAN))!;
    expect(loan).toMatchObject({ openingCents: -1_049_000, openingDate: '2026-06-02', balanceCents: -1_000_000 });
    expect(loan.fieldVersions.openingCents).toBe(`${STAMP}~254dc303`);
    expect((await store.outboxAll()).map((op) => op.opId)).toEqual(['2245cc50-7c99-544d-baac-a52213d47fd9']);
    expect(before).toBe(-1_000_000);
    expect(shownBalanceCents(loan, await store.allRows('transaction'))).toBe(-1_000_000);
    expect((await store.get('account', 'acct-bank'))?.openingCents).toBeUndefined();
  });

  it('a second pass changes nothing, and a later opening someone wrote wins over the move', async () => {
    const { store, repo } = await seeded();
    expect(await moveManualOpenings(store, repo, { unseen: 'write' })).toBe(1);
    expect(await moveManualOpenings(store, repo, { unseen: 'write' })).toBe(0);
    await repo.upsert('account', SPACE, LOAN, { openingCents: -900_000 });
    // the server's copy of the same move arriving late
    const late = { entity: 'account' as const, entityId: LOAN, fields: { openingCents: -1_049_000 }, hlc: `${STAMP}~254dc303` };
    expect(await repo.upsertStamped(SPACE, [late])).toBe(0);
    expect((await store.get('account', LOAN))?.openingCents).toBe(-900_000);
  });

  // one bank payment read in two spaces, each naming a wallet of its own: both entries had the payment's id alone, and
  // a device keeps one row per id, so this copy holds the entry of one wallet only
  async function twoWallets(pointers: (wallet: string, entry: string) => Record<string, unknown>, sourceRef = 'tx-bank') {
    const { store, repo } = await seeded();
    const entry = legacyMintId(sourceRef);
    const wallet = (space: string, id: string) => ({
      entity: 'account' as const,
      entityId: id,
      hlc: STAMP,
      fields: { name: 'Cash', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 2_500 },
      space,
    });
    for (const made of [wallet(SPACE, 'wallet-here'), wallet('space-there', 'wallet-there')]) await repo.upsertStamped(made.space, [made]);
    await repo.upsertStamped('space-there', [
      {
        entity: 'transaction',
        entityId: entry,
        hlc: STAMP,
        fields: { accountId: 'wallet-there', date: '2026-07-05', amountCents: 2_500, currency: 'EUR', merchant: 'Shop', needsReview: 0, transferPeerId: sourceRef },
      },
      { entity: 'txMeta', entityId: txMetaId('space-there', 'tx-bank'), hlc: STAMP, fields: { txId: 'tx-bank', ...pointers('wallet-there', entry) } },
    ]);
    await repo.upsertStamped(SPACE, [
      { entity: 'txMeta', entityId: txMetaId(SPACE, 'tx-bank'), hlc: STAMP, fields: { txId: 'tx-bank', ...pointers('wallet-here', entry) } },
    ]);
    return { store, repo, entry };
  }
  const whole = (wallet: string, entry: string) => ({ linkedAccountId: wallet, transferPeerId: entry });

  it('where the server writes the openings too, a wallet whose entry this copy does not hold waits for the server', async () => {
    const { store, repo } = await twoWallets(whole);

    expect(await moveManualOpenings(store, repo, { unseen: 'wait' })).toBe(2);

    expect((await store.get('account', 'wallet-here'))?.openingCents).toBeUndefined();
    // the wallet whose entry is here counts it: 2,500 held, 2,500 of it the entry
    expect((await store.get('account', 'wallet-there'))?.openingCents).toBe(0);
    expect((await store.get('account', LOAN))?.openingCents).toBe(-1_049_000);
    // until the server's opening arrives the wallet shows what it showed
    expect(shownBalanceCents((await store.get('account', 'wallet-here'))!, await store.allRows('transaction'))).toBe(2_500);
  });

  it('a part that names such an entry holds its wallet back as well', async () => {
    const ref = partMirrorSourceId('tx-bank', 'part-1');
    const parts = (wallet: string, entry: string) => ({ splits: [{ id: 'part-1', amountCents: -2_500, linkedAccountId: wallet, transferPeerId: entry }] });
    const { store, repo } = await twoWallets(parts, ref);

    expect(await moveManualOpenings(store, repo, { unseen: 'wait' })).toBe(2);

    expect((await store.get('account', 'wallet-here'))?.openingCents).toBeUndefined();
  });

  it('a copy that is all there is, or one the server confirmed, writes that opening from what it holds', async () => {
    const { store, repo } = await twoWallets(whole);
    await moveManualOpenings(store, repo, { unseen: 'wait' });

    expect(await moveManualOpenings(store, repo, { unseen: 'write' })).toBe(1);

    expect((await store.get('account', 'wallet-here'))?.openingCents).toBe(2_500);
  });

  it('an entry under an id of its own, or one somebody picked, holds no wallet back', async () => {
    const { store, repo } = await twoWallets((wallet) => ({ linkedAccountId: wallet, transferPeerId: wallet === 'wallet-here' ? mintId('tx-bank', wallet) : 'row-picked' }));

    expect(await moveManualOpenings(store, repo, { unseen: 'wait' })).toBe(3);
  });
});
