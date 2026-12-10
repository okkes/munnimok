import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { accountLinkId } from '@/domain/feedIds';
import { attachOnceSpaceArrived, detachFeedFromSpace, reattachMergedAccounts, reconcileSpaceLinks } from './accountAttach';
import { AttachRefused, attachAccount, detachAccount, fetchSpaceLinks } from '@/features/accounts/feedGateway';

vi.mock('@/features/accounts/feedGateway', async () => ({
  AttachRefused: (await vi.importActual<typeof import('@/features/accounts/feedGateway')>('@/features/accounts/feedGateway')).AttachRefused,
  fetchSpaceLinks: vi.fn(async () => []),
  attachAccount: vi.fn(),
  detachAccount: vi.fn(),
}));

const SPACE = 'sp1';

describe('reconcileSpaceLinks', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
    vi.mocked(fetchSpaceLinks).mockReset();
    vi.mocked(fetchSpaceLinks).mockResolvedValue([]);
  });

  async function makeStore() {
    const store = new DexieBackend(new MunniDB(`munni_rsl_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('rsl'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', historyStartDate: '2026-01-01' });
    return { store, repo };
  }

  it('mirrors server links no device ever wrote (the anonymous bank-connect completion)', async () => {
    const { store, repo } = await makeStore();
    vi.mocked(fetchSpaceLinks).mockResolvedValue([
      { id: 'srv1', feedSpaceId: 'feedA', accountId: 'accA', historyFrom: '2026-02-01', type: 'savings' },
      { id: 'srv2', feedSpaceId: 'feedB', accountId: 'accB', historyFrom: '2026-01-01', type: 'checking' },
    ]);

    expect(await reconcileSpaceLinks(store, repo, SPACE)).toBe(2);
    const mirrors = (await store.bySpace('accountLink', SPACE)).filter((l) => l.deleted === 0);
    expect(mirrors).toHaveLength(2);
    const a = mirrors.find((l) => l.feedSpaceId === 'feedA');
    expect(a?.accountId).toBe('accA');
    expect(a?.historyFrom).toBe('2026-02-01');
    expect(a?.type).toBe('savings');
  });

  it('existing mirrors are left alone — the pass is idempotent', async () => {
    const { store, repo } = await makeStore();
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feedA'), {
      feedSpaceId: 'feedA',
      accountId: 'accA',
      historyFrom: '2025-06-01',
      archived: 0,
    });
    vi.mocked(fetchSpaceLinks).mockResolvedValue([{ id: 'srv1', feedSpaceId: 'feedA', accountId: 'accA', historyFrom: '2026-01-01', type: 'checking' }]);

    expect(await reconcileSpaceLinks(store, repo, SPACE)).toBe(0);
    const mirrors = (await store.bySpace('accountLink', SPACE)).filter((l) => l.deleted === 0);
    expect(mirrors).toHaveLength(1);
    expect(mirrors[0].historyFrom).toBe('2025-06-01');
  });

  it('#238: two server links for one bank account settle on the bank-fed one, whatever the order — no flip on the next start', async () => {
    const { store, repo } = await makeStore();
    await repo.upsert('account', 'feedA', 'bank', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    await repo.upsert('account', 'feedA', 'file', { name: 'File', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    const bankLink = { id: 'srv-bank', feedSpaceId: 'feedA', accountId: 'bank', historyFrom: '2026-01-01', type: 'checking' as const };
    const fileLink = { id: 'srv-file', feedSpaceId: 'feedA', accountId: 'file', historyFrom: '2026-01-01', type: 'checking' as const };
    const shown = async () => (await store.get('accountLink', accountLinkId(SPACE, 'feedA')))?.accountId;

    vi.mocked(fetchSpaceLinks).mockResolvedValue([bankLink, fileLink]);
    await reconcileSpaceLinks(store, repo, SPACE);
    expect(await shown()).toBe('bank');
    vi.mocked(fetchSpaceLinks).mockResolvedValue([fileLink, bankLink]);
    expect(await reconcileSpaceLinks(store, repo, SPACE)).toBe(0);
    expect(await shown()).toBe('bank');

    // a device that shows the file account moves to the bank's once, and stays there
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feedA'), { accountId: 'file' });
    expect(await reconcileSpaceLinks(store, repo, SPACE)).toBe(1);
    expect(await shown()).toBe('bank');
    expect(await reconcileSpaceLinks(store, repo, SPACE)).toBe(0);
  });

  it('a link to an account this device knows is deleted is never mirrored over the account the space shows', async () => {
    const { store, repo } = await makeStore();
    await repo.upsert('account', 'feedA', 'bank', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    await repo.upsert('account', 'feedA', 'gone', { name: 'File', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: 'NL01' });
    await repo.remove('account', 'feedA', 'gone');
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feedA'), { feedSpaceId: 'feedA', accountId: 'bank', historyFrom: '2026-01-01', archived: 0 });
    vi.mocked(fetchSpaceLinks).mockResolvedValue([{ id: 'srv-gone', feedSpaceId: 'feedA', accountId: 'gone', historyFrom: '2026-01-01', type: 'checking' }]);

    expect(await reconcileSpaceLinks(store, repo, SPACE)).toBe(0);
    expect((await store.get('accountLink', accountLinkId(SPACE, 'feedA')))?.accountId).toBe('bank');
  });

  it('#238: a device whose merge never reached the server gets the bank account back, and the server follows', async () => {
    const { store, repo } = await makeStore();
    vi.mocked(attachAccount).mockClear();
    vi.mocked(detachAccount).mockClear();
    await repo.upsert('account', 'feedA', 'bank', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, iban: 'NL01 ' });
    await repo.upsert('account', 'feedA', 'merged', { name: 'File', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0, iban: 'nl01' });
    await repo.remove('account', 'feedA', 'merged');
    // the start before this fix mirrored the server's link to the merged-away account back over the bank's
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feedA'), { feedSpaceId: 'feedA', accountId: 'merged', historyFrom: '2025-03-01', type: 'checking', archived: 0 });

    expect(await reattachMergedAccounts(store, repo)).toBe(1);
    expect((await store.get('accountLink', accountLinkId(SPACE, 'feedA')))?.accountId).toBe('bank');
    expect(await reattachMergedAccounts(store, repo)).toBe(0);

    vi.mocked(fetchSpaceLinks).mockResolvedValue([{ id: 'srv-merged', feedSpaceId: 'feedA', accountId: 'merged', historyFrom: '2025-03-01', type: 'checking' }]);
    await reconcileSpaceLinks(store, repo, SPACE);
    expect(attachAccount).toHaveBeenCalledWith(SPACE, 'feedA', 'bank', '2025-03-01', 'checking');
    expect(detachAccount).toHaveBeenCalledWith(SPACE, 'srv-merged');
    expect((await store.get('accountLink', accountLinkId(SPACE, 'feedA')))?.accountId).toBe('bank');
  });

  it('an empty server answer changes nothing', async () => {
    const { store, repo } = await makeStore();
    expect(await reconcileSpaceLinks(store, repo, SPACE)).toBe(0);
    expect((await store.bySpace('accountLink', SPACE)).filter((l) => l.deleted === 0)).toHaveLength(0);
  });

  it('#547 (user 2026-11-11): detaching an account takes the entries typed on it in this space — and nothing else', async () => {
    const { store, repo } = await makeStore();
    await repo.upsert('account', 'feedA', 'accA', { name: 'Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('account', SPACE, 'wallet', { name: 'Wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feedA'), { feedSpaceId: 'feedA', accountId: 'accA', archived: 0 });
    const row = { date: '2026-11-10', amountCents: -500, currency: 'EUR', merchant: 'x', needsReview: 0 as const };
    await repo.upsert('transaction', SPACE, 'entry', { ...row, accountId: 'accA', enteredAt: '2026-11-10T09:00:00.000Z', inBalance: 1 });
    await repo.upsert('transaction', SPACE, 'cash', { ...row, accountId: 'wallet' });
    await repo.upsert('transaction', 'feedA', 'bank', { ...row, accountId: 'accA' });

    await detachFeedFromSpace(store, repo, SPACE, 'feedA', 'accA');
    expect((await store.get('transaction', 'entry'))?.deleted).toBe(1);
    expect((await store.get('transaction', 'cash'))?.deleted).toBe(0);
    // the bank's own row is the feed's: every other space that attaches the account still has it
    expect((await store.get('transaction', 'bank'))?.deleted).toBe(0);
    expect((await store.bySpace('accountLink', SPACE)).filter((l) => l.deleted === 0)).toHaveLength(0);
  });

  it('a detach the server refuses leaves the space as it was', async () => {
    const { store, repo } = await makeStore();
    await repo.upsert('accountLink', SPACE, accountLinkId(SPACE, 'feedA'), { feedSpaceId: 'feedA', accountId: 'accA', archived: 0 });
    vi.mocked(fetchSpaceLinks).mockResolvedValue([{ id: 'srv1', feedSpaceId: 'feedA', accountId: 'accA', historyFrom: '2026-01-01', type: 'checking' }]);
    vi.mocked(detachAccount).mockResolvedValueOnce(false);

    await expect(detachFeedFromSpace(store, repo, SPACE, 'feedA', 'accA')).rejects.toThrow();
    expect((await store.bySpace('accountLink', SPACE)).filter((l) => l.deleted === 0)).toHaveLength(1);
  });
});

describe('attachOnceSpaceArrived', () => {
  const engineThat = (reaches: boolean) => ({ catchUp: vi.fn(async () => reaches) });

  it('an attach the server takes is asked once, with no waiting', async () => {
    const engine = engineThat(true);
    const attach = vi.fn(async () => undefined);
    const onWait = vi.fn();
    await attachOnceSpaceArrived(engine, attach, onWait);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(onWait).not.toHaveBeenCalled();
    expect(engine.catchUp).not.toHaveBeenCalled();
  });

  it('a space the server has not heard of yet: says it waits, lets the round carry the space over, then asks once more', async () => {
    const engine = engineThat(true);
    const order: string[] = [];
    const attach = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(async () => {
        order.push('refused');
        throw new AttachRefused(403);
      })
      .mockImplementationOnce(async () => {
        order.push('taken');
      });
    engine.catchUp.mockImplementation(async () => {
      order.push('round');
      return true;
    });
    await attachOnceSpaceArrived(engine, attach, () => order.push('waiting'));
    expect(order).toEqual(['refused', 'waiting', 'round', 'taken']);
  });

  it('a round that did not reach its end leaves the refusal standing: nothing is asked twice', async () => {
    const attach = vi.fn<() => Promise<void>>().mockRejectedValue(new AttachRefused(403));
    await expect(attachOnceSpaceArrived(engineThat(false), attach, () => undefined)).rejects.toBeInstanceOf(AttachRefused);
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it('a second refusal after the round is the answer', async () => {
    const attach = vi.fn<() => Promise<void>>().mockRejectedValue(new AttachRefused(403));
    await expect(attachOnceSpaceArrived(engineThat(true), attach, () => undefined)).rejects.toBeInstanceOf(AttachRefused);
    expect(attach).toHaveBeenCalledTimes(2);
  });

  it('any other failure, or a device that does not sync, is not waited for', async () => {
    const engine = engineThat(true);
    const down = vi.fn<() => Promise<void>>().mockRejectedValue(new AttachRefused(500));
    await expect(attachOnceSpaceArrived(engine, down, () => undefined)).rejects.toMatchObject({ status: 500 });
    const offline = vi.fn<() => Promise<void>>().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(attachOnceSpaceArrived(engine, offline, () => undefined)).rejects.toBeInstanceOf(TypeError);
    expect(engine.catchUp).not.toHaveBeenCalled();

    const refused = vi.fn<() => Promise<void>>().mockRejectedValue(new AttachRefused(403));
    await expect(attachOnceSpaceArrived(null, refused, () => undefined)).rejects.toBeInstanceOf(AttachRefused);
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
