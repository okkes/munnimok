// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { txMetaId } from '@/domain/feedIds';
import type { AccountRow } from '@/db/types';
import { USER_TEST_DB, renderApp, renderAppAsUser, renderWithData } from '@/test/harness';
import { sourceKindOf } from './MergeFlow';
import { useUnfinishedMerges } from './MergeUnfinished';

const FEED = 'feed-merge';
const WAIT = { timeout: 10_000 };

/** a statement account and the bank's account of one number, attached to the demo space, and a third account in another feed */
async function seed(dbName: string, spaceId: string) {
  const db = new MunniDB(dbName);
  const repo = new Repo(new DexieBackend(db), new HlcClock('merge-ui'), { trackOutbox: false });
  const account = { type: 'checking' as const, currency: 'EUR', balanceCents: 0, iban: 'NL00TEST0123456789' };
  await repo.upsert('account', FEED, 'bank-1', { ...account, name: 'Bank account', source: 'connector', provider: 'stand-in-bank', lastSyncedAt: new Date().toISOString() });
  await repo.upsert('account', FEED, 'file-1', { ...account, name: 'Statement file', source: 'camt053' });
  await repo.upsert('account', 'feed-other', 'other-1', { ...account, iban: 'NL00TEST0000000002', name: 'Other account', source: 'camt053' });
  const raw = { currency: 'EUR', needsReview: 1 as const };
  await repo.upsert('transaction', FEED, 'B0', { ...raw, accountId: 'bank-1', date: '2026-06-01', amountCents: -100, merchant: 'EDGE', importRef: 'REF-0' });
  await repo.upsert('transaction', FEED, 'B1', { ...raw, accountId: 'bank-1', date: '2026-06-10', amountCents: -1200, merchant: 'SHELL', importRef: 'REF-1' });
  await repo.upsert('transaction', FEED, 'B9', { ...raw, accountId: 'bank-1', date: '2026-06-20', amountCents: -200, merchant: 'END', importRef: 'REF-9' });
  await repo.upsert('transaction', FEED, 'F1', { ...raw, accountId: 'file-1', date: '2026-06-11', amountCents: -1200, merchant: 'Shell station', importRef: 'CAMT-1' });
  await repo.upsert('transaction', FEED, 'F2', { ...raw, accountId: 'file-1', date: '2026-06-12', amountCents: -999, merchant: 'GHOST', importRef: 'CAMT-2' });
  await repo.upsert('transaction', FEED, 'F3', { ...raw, accountId: 'file-1', date: '2026-06-19', amountCents: -50, merchant: 'LAST', importRef: 'CAMT-3' });
  await repo.upsert('transaction', FEED, 'F0', { ...raw, accountId: 'file-1', date: '2025-01-05', amountCents: -700, merchant: 'OLD', importRef: 'CAMT-0' });
  await repo.upsert('accountLink', spaceId, 'link-1', { feedSpaceId: FEED, accountId: 'file-1', historyFrom: '2020-01-01' });
  await repo.upsert('txMeta', spaceId, txMetaId(spaceId, 'F1'), { txId: 'F1', needsReview: 0, catId: 'transport', notes: 'tank' });
  db.close();
}

async function demoWithPair() {
  const first = renderApp('/accounts');
  await screen.findByTestId('accounts-space-head-demo_space', {}, WAIT);
  await seed('munni_demo', 'demo_space');
  first.unmount();
  return renderApp('/accounts');
}

const read = async <T,>(fn: (db: MunniDB) => Promise<T>, name = 'munni_demo'): Promise<T> => {
  const db = new MunniDB(name);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
};

describe('Merge into…', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('from the account’s sheet: pick the twin, see who stays and the overlap, merge; back walks the steps', async () => {
    const app = await demoWithPair();
    fireEvent.click(await screen.findByTestId('account-row-file-1', {}, WAIT));
    fireEvent.click(await screen.findByTestId('attach-merge', {}, WAIT));

    const pick = await screen.findByTestId('merge-pick', {}, WAIT);
    // the bank's account first: a live connection outranks a file
    const choices = within(pick).getAllByTestId(/^merge-pick-(bank|other)-1$/);
    expect(choices.map((el) => el.dataset.testid)).toEqual(['merge-pick-bank-1', 'merge-pick-other-1']);
    await waitFor(() => expect(screen.getByTestId('merge-pick-overlap-bank-1').textContent).toContain('1 in both'), WAIT);
    expect(screen.getByTestId('merge-pick-overlap-other-1').textContent).toContain('No days in common');
    fireEvent.click(screen.getByTestId('merge-pick-bank-1'));

    await screen.findByTestId('merge-plan', {}, WAIT);
    expect(screen.getByTestId('merge-stays').textContent).toContain('Bank account');
    expect(screen.getByTestId('merge-goes').textContent).toContain('Statement file');
    await waitFor(() => expect(screen.getByTestId('merge-overlap').textContent).toContain('1 payments in both, 1 only in Statement file'), WAIT);
    expect((screen.getByTestId('merge-cutover') as HTMLInputElement).value).toBe('2026-06-01');
    expect(screen.getByTestId('merge-effect').textContent).toContain('1 hidden behind');

    // back is the pick again, forward the same plan
    app.router.history.back();
    await screen.findByTestId('merge-pick-bank-1', {}, WAIT);
    fireEvent.click(screen.getByTestId('merge-pick-bank-1'));
    fireEvent.click(await screen.findByTestId('merge-go', {}, WAIT));

    expect((await screen.findByTestId('merge-done', {}, WAIT)).textContent).toContain('Merged into Bank account');
    await waitFor(async () => expect(await read((db) => db.transactions.get('F1'))).toMatchObject({ replacedBy: 'B1' }), WAIT);
    expect(await read((db) => db.accounts.get('file-1'))).toMatchObject({ mergedInto: 'bank-1', mergedFrom: '2026-06-01' });
    expect((await read((db) => db.accountLinks.get('link-1')))?.accountId).toBe('bank-1');
    expect((await read((db) => db.txMeta.get(txMetaId('demo_space', 'B1'))))?.notes).toBe('tank');

    fireEvent.click(screen.getByTestId('merge-close'));
    await waitFor(() => expect(app.router.state.location.search).toEqual({}), WAIT);
    expect((await screen.findByTestId('account-merged-file-1', {}, WAIT)).textContent).toContain('Merged into Bank account');
  }, 40_000);

  it('the merge opens again from the account: one pair apart, and the old data deleted on its own ask', async () => {
    await demoWithPair();
    fireEvent.click(await screen.findByTestId('account-merge-offer-file-1', {}, WAIT));
    fireEvent.click(await screen.findByTestId('merge-go', {}, WAIT));
    fireEvent.click(await screen.findByTestId('merge-close', {}, WAIT));

    fireEvent.click(await screen.findByTestId('account-row-bank-1', {}, WAIT));
    fireEvent.click(await screen.findByTestId('attach-holds-file-1', {}, WAIT));
    const view = await screen.findByTestId('merge-view', {}, WAIT);
    expect(await within(view).findByTestId('merge-view-pair-F1', {}, WAIT)).toBeTruthy();
    fireEvent.click(screen.getByTestId('merge-apart-F1'));
    await screen.findByTestId('merge-view-none', {}, WAIT);
    await waitFor(async () => expect((await read((db) => db.transactions.get('F1')))?.replacedBy ?? null).toBeNull(), WAIT);
    expect((await read((db) => db.txMeta.get(txMetaId('demo_space', 'F1'))))?.notes).toBe('tank');
    // with nothing hidden there is nothing to delete
    expect((screen.getByTestId('merge-delete-old') as HTMLButtonElement).disabled).toBe(true);
  }, 40_000);

  it('replacing the overlapping history too shows every difference first, then marks what the bank lacks', async () => {
    const app = await demoWithPair();
    fireEvent.click(await screen.findByTestId('account-merge-offer-file-1', {}, WAIT));
    fireEvent.change(await screen.findByTestId('merge-cutover', {}, WAIT), { target: { value: '2026-06-15' } });
    expect((await screen.findByTestId('merge-twice', {}, WAIT)).textContent).toContain('1 payments are in both');
    fireEvent.click(screen.getByTestId('merge-replace-too'));

    const diff = await screen.findByTestId('merge-diff', {}, WAIT);
    const pair = await within(diff).findByTestId('merge-diff-pair-F1', {}, WAIT);
    expect(pair.textContent).toContain('Shell station');
    expect(pair.textContent).toContain('SHELL');
    expect(pair.textContent).toContain('Differs in: date · counterparty');
    expect(within(diff).getByTestId('merge-diff-old-F2').textContent).toContain('GHOST');
    expect(diff.textContent).toContain('not confirmed by the bank');

    // back keeps the day the person chose
    app.router.history.back();
    await waitFor(() => expect((screen.getByTestId('merge-cutover') as HTMLInputElement).value).toBe('2026-06-15'), WAIT);
    fireEvent.click(screen.getByTestId('merge-replace-too'));
    fireEvent.click(await screen.findByTestId('merge-diff-go', {}, WAIT));
    await screen.findByTestId('merge-done', {}, WAIT);
    expect(await read((db) => db.transactions.get('F2'))).toMatchObject({ unconfirmed: 1, deleted: 0 });
    expect(await read((db) => db.transactions.get('F1'))).toMatchObject({ replacedBy: 'B1' });
  }, 40_000);

  const userServer = (attach: () => Response) => ({
    spaces: [{ id: 's-user', name: 'Personal' }],
    api: {
      'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
      'GET /me/spaces': () => ['s-user', FEED],
      'GET /me/feeds': () => [{ feedSpaceId: FEED }, { feedSpaceId: 'feed-other' }],
      'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: FEED, accountId: 'file-1', historyFrom: '2020-01-01', type: 'checking' }],
      'POST /spaces/s-user/accounts': attach,
    },
  });

  it('a merge the server cannot take yet lands on this device, says the server’s part still waits, and the account says so quietly', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    await seed(USER_TEST_DB, 's-user');
    renderAppAsUser('/accounts', userServer(() => new Response('{}', { status: 503 })));
    fireEvent.click(await screen.findByTestId('account-merge-offer-file-1', {}, WAIT));
    fireEvent.click(await screen.findByTestId('merge-go', {}, WAIT));
    expect((await screen.findByTestId('merge-server-waiting', {}, WAIT)).textContent).toContain('has not yet moved 1 of your spaces over to Bank account');
    expect((await read((db) => db.accounts.get('file-1'), USER_TEST_DB))?.mergedInto).toBe('bank-1');
    expect((await read((db) => db.accountLinks.get('link-1'), USER_TEST_DB))?.accountId).toBe('bank-1');
    fireEvent.click(screen.getByTestId('merge-close'));
    expect((await screen.findByTestId('account-merge-pending-file-1', {}, WAIT)).textContent).toContain('still finishing it for your other devices');
    expect(screen.queryByTestId('merge-unfinished-file-1')).toBeNull();
  }, 40_000);

  it('a merge the server refuses: a notice that stays names what is merged and what not; trying again now finishes it', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    await seed(USER_TEST_DB, 's-user');
    const answer = { status: 403 };
    renderAppAsUser('/accounts', userServer(() => new Response('{}', { status: answer.status })));
    fireEvent.click(await screen.findByTestId('account-merge-offer-file-1', {}, WAIT));
    fireEvent.click(await screen.findByTestId('merge-go', {}, WAIT));
    expect((await screen.findByTestId('merge-server-failed', {}, WAIT)).textContent).toContain('could not finish it for 1 of your spaces');
    fireEvent.click(screen.getByTestId('merge-close'));

    fireEvent.click(await screen.findByTestId('merge-unfinished-file-1', {}, WAIT));
    await screen.findByTestId('merge-unfinished-sheet', {}, WAIT);
    expect(screen.getByTestId('merge-unfinished-done').textContent).toContain('Statement file is merged into Bank account');
    expect(screen.getByTestId('merge-unfinished-not').textContent).toContain('In Personal, your other devices');
    expect(screen.getByTestId('merge-unfinished-why').textContent).toContain('not allowed');
    // still refused: the notice stays and says so
    fireEvent.click(screen.getByTestId('merge-unfinished-retry'));
    await screen.findByTestId('merge-unfinished-still', {}, WAIT);
    answer.status = 200;
    fireEvent.click(screen.getByTestId('merge-unfinished-retry'));
    await waitFor(() => expect(screen.queryByTestId('merge-unfinished-file-1')).toBeNull(), WAIT);
    // the sheet reads its own details and closes through the router: both land a moment after the notice goes
    await waitFor(() => expect(screen.queryByTestId('merge-unfinished-sheet')).toBeNull(), WAIT);
  }, 40_000);

  it('a profile without an account has no server part: a step left on the device reads as none', async () => {
    const db = new MunniDB('munni_demo');
    await db.meta.put({ key: 'mergeServerSteps', value: [{ link: { id: 'link-1', spaceId: 'demo_space', feedSpaceId: FEED, accountId: 'file-1' }, sameFeed: true, shows: false, stayId: 'bank-1', state: 'failed', why: 'refused' }] } as never);
    db.close();
    function Unfinished() {
      const merges = useUnfinishedMerges();
      return <p data-testid="unfinished-count">{merges === undefined ? 'reading' : String(merges.length)}</p>;
    }
    renderWithData(<Unfinished />);
    await waitFor(() => expect(screen.getByTestId('unfinished-count').textContent).toBe('0'), WAIT);
  }, 40_000);

  it('by hand, without an IBAN: the pick and the plan name each account by its number; a score near zero warns, Merge stays', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space', {}, WAIT);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('merge-low'), { trackOutbox: false });
    const pot = { type: 'savings' as const, currency: 'EUR', balanceCents: 0, source: 'connector' as const, provider: 'stand-in-bank' };
    await repo.upsert('account', 'feed-pot-a', 'pot-a', { ...pot, name: 'Pot one', maskedNumber: '**** 1111' });
    await repo.upsert('account', 'feed-pot-b', 'pot-b', { ...pot, name: 'Pot two', maskedNumber: '**** 2222' });
    for (const [i, day] of ['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25', '2026-06-01'].entries()) {
      const raw = { date: day, merchant: 'SHOP', currency: 'EUR', needsReview: 1 as const };
      await repo.upsert('transaction', 'feed-pot-a', `pa-${i}`, { ...raw, accountId: 'pot-a', amountCents: -100 - i });
      await repo.upsert('transaction', 'feed-pot-b', `pb-${i}`, { ...raw, accountId: 'pot-b', amountCents: -900 - i });
    }
    db.close();
    first.unmount();
    renderApp('/accounts');

    fireEvent.click(await screen.findByTestId('account-row-pot-b', {}, WAIT));
    fireEvent.click(await screen.findByTestId('attach-merge', {}, WAIT));
    const choice = await screen.findByTestId('merge-pick-pot-a', {}, WAIT);
    expect(choice.textContent).toContain('**** 1111');
    await waitFor(() => expect(screen.getByTestId('merge-pick-overlap-pot-a').textContent).toContain('0 in both · 3 only here · 3 only there'), WAIT);
    fireEvent.click(choice);

    await screen.findByTestId('merge-plan', {}, WAIT);
    expect(screen.getByTestId('merge-stays').textContent).toContain('**** 1111');
    expect(screen.getByTestId('merge-goes').textContent).toContain('**** 2222');
    expect((await screen.findByTestId('merge-low-score', {}, WAIT)).textContent).toContain('Only 0 of the 3 payments');
    expect((screen.getByTestId('merge-go') as HTMLButtonElement).disabled).toBe(false);
  }, 40_000);

  it('q1 reads a source: a connection counts while one of this person’s connections fetched it lately', () => {
    const now = Date.parse('2026-06-20T12:00:00Z');
    const account = (over: Partial<AccountRow>) => ({ source: 'connector', provider: 'p', connectionId: 'c1', lastSyncedAt: '2026-06-20T00:00:00Z', ...over }) as AccountRow;
    const openBanking = (provider: string) => provider === 'ob';
    expect(sourceKindOf(account({ provider: 'ob' }), new Set(['c1']), openBanking, now)).toBe('openBanking');
    expect(sourceKindOf(account({}), new Set(['c1']), openBanking, now)).toBe('connector');
    expect(sourceKindOf(account({}), new Set(['c2']), openBanking, now)).toBe('ended');
    expect(sourceKindOf(account({ lastSyncedAt: '2026-05-01T00:00:00Z' }), undefined, openBanking, now)).toBe('ended');
    expect(sourceKindOf(account({ source: 'camt053' }), undefined, openBanking, now)).toBe('file');
    expect(sourceKindOf(account({ source: 'manual' }), undefined, openBanking, now)).toBe('manual');
  });
});
