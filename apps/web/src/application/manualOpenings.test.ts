// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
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

    expect(await moveManualOpenings(store, repo)).toBe(1);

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
    expect(await moveManualOpenings(store, repo)).toBe(1);
    expect(await moveManualOpenings(store, repo)).toBe(0);
    await repo.upsert('account', SPACE, LOAN, { openingCents: -900_000 });
    // the server's copy of the same move arriving late
    const late = { entity: 'account' as const, entityId: LOAN, fields: { openingCents: -1_049_000 }, hlc: `${STAMP}~254dc303` };
    expect(await repo.upsertStamped(SPACE, [late])).toBe(0);
    expect((await store.get('account', LOAN))?.openingCents).toBe(-900_000);
  });
});
