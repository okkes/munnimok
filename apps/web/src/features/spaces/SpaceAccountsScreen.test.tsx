// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';
import { refuseWrites } from '@/test/refusedWrites';

const ME = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
const member = (userId: string, name: string, role: string) => ({ userId, displayName: name, role, picture: null });

const seedRows = async () => {
  const { MunniDB } = await import('@/db/schema');
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const db = new MunniDB(USER_TEST_DB);
  const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
  await repo.upsert('account', 'feed-1', 'feedacct-1', {
    name: 'ING Betaal',
    type: 'checking',
    source: 'connector',
    currency: 'EUR',
    balanceCents: 5000,
    iban: 'NL69INGB0123456789',
  });
  await repo.upsert('accountLink', 's-user', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1', type: 'checking' });
  await repo.upsert('account', 's-user', 'manual-1', {
    name: 'Cash jar',
    type: 'cash',
    source: 'manual',
    currency: 'EUR',
    balanceCents: 1000,
  });
  db.close();
};

const seedCandidate = async () => {
  const { MunniDB } = await import('@/db/schema');
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const db = new MunniDB(USER_TEST_DB);
  const repo = new Repo(new DexieBackend(db), new HlcClock('t2'), { trackOutbox: false });
  await repo.upsert('account', 'feed-2', 'feedacct-2', {
    name: 'Bunq Main',
    type: 'checking',
    source: 'connector',
    currency: 'EUR',
    balanceCents: 100,
    iban: 'NL13BUNQ2025000001',
  });
  db.close();
};

/** the member list must agree with the kind: healSharedKind flips a space to shared once a fetch reports 2+ members */
const apiWithCandidate = (kind: 'personal' | 'shared') => ({
  'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
  'GET /me': () => ({ userId: ME, displayName: 'Me' }),
  'GET /me/spaces': () => ['s-user', 'feed-1', 'feed-2'],
  'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }, { feedSpaceId: 'feed-2' }],
  'GET /spaces/s-user/members': () =>
    kind === 'shared' ? [member(ME, 'Me', 'owner'), member(BOB, 'Bob', 'contributor')] : [member(ME, 'Me', 'owner')],
  'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
});

describe('SpaceAccountsScreen (#284 reader gating · #308/#310 attach flow)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('a reader sees the view-only note; every mutating affordance stands down', async () => {
    await seedRows();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'shared' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'reader')],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
      },
    });

    await screen.findByTestId('space-accounts-reader-note', {}, { timeout: 5000 });
    expect(screen.queryByTestId('space-accounts-add')).toBeNull();
    expect(screen.queryByTestId('space-accounts-attach')).toBeNull();

    fireEvent.click(await screen.findByTestId('space-account-link-1'));
    const sheet = await screen.findByTestId('space-account-info');
    expect(sheet.textContent).toContain('ING Betaal');
    expect(screen.queryByTestId('space-account-sheet-detach')).toBeNull();
    expect(screen.queryByTestId('account-type-row')).toBeNull();
    expect((screen.getByTestId('space-account-rename') as HTMLInputElement).readOnly).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('space-account-info')).toBeNull());

    fireEvent.click(await screen.findByTestId('space-account-manual-1'));
    expect(await screen.findByTestId('space-account-info')).toBeTruthy();
    expect(screen.queryByTestId('acctedit-name')).toBeNull();
  }, 15_000);

  it('a contributor keeps the mutating affordances (no reader note)', async () => {
    await seedRows();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'shared' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'contributor')],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
      },
    });

    await screen.findByTestId('space-account-link-1');
    expect(await screen.findByTestId('space-accounts-add')).toBeTruthy();
    expect(screen.getByTestId('space-accounts-attach')).toBeTruthy();
    expect(screen.queryByTestId('space-accounts-reader-note')).toBeNull();
    expect(screen.queryByTestId('space-account-shared-link-1')).toBeNull();
  }, 15_000);

  it('a space’s own name for an account that the device cannot store stays typed in the open sheet, which says so', async () => {
    await seedRows();
    renderAppAsUser('/spaces/s-user/accounts', { spaces: [{ id: 's-user', name: 'Personal', kind: 'shared' }] });
    fireEvent.click(await screen.findByTestId('space-account-link-1', {}, { timeout: 5000 }));
    const field = () => screen.getByTestId('space-account-rename') as HTMLInputElement;
    await screen.findByTestId('space-account-rename');
    fireEvent.change(field(), { target: { value: 'Household money' } });
    const mend = refuseWrites('accountLink');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(await screen.findByTestId('space-account-rename-failed')).toBeTruthy();
    expect(field().value).toBe('Household money');
    await mend();
    fireEvent.blur(field());
    await waitFor(() => expect(screen.queryByTestId('space-account-rename-failed')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('space-account-link-1').textContent).toContain('Household money'));
  }, 15_000);

  it('a contributor takes out only an account they hold; an owner takes out any', async () => {
    const seedRole = async (role: string) => {
      const { MunniDB } = await import('@/db/schema');
      const db = new MunniDB(USER_TEST_DB);
      await db.meta.put({ key: 'spaceRoles', value: { 's-user': role } });
      db.close();
    };
    const api = (role: string, feeds: string[]) => ({
      'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
      'GET /me': () => ({ userId: ME, displayName: 'Me' }),
      'GET /me/spaces': () => ['s-user', 'feed-1'],
      'GET /me/feeds': () => feeds.map((feedSpaceId) => ({ feedSpaceId })),
      'GET /spaces/s-user/members': () => [member(BOB, 'Bob', role === 'owner' ? 'contributor' : 'owner'), member(ME, 'Me', role)],
      'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
    });
    const openInfo = async (role: string, feeds: string[]) => {
      cleanup();
      await seedRole(role);
      renderAppAsUser('/spaces/s-user/accounts', { spaces: [{ id: 's-user', name: 'Home', kind: 'shared' }], api: api(role, feeds) });
      fireEvent.click(await screen.findByTestId('space-account-link-1', {}, { timeout: 5000 }));
      await screen.findByTestId('space-account-goto-global');
    };
    await seedRows();

    // Bob's account: the feed set says it is not mine, and nothing offers to take it out
    await openInfo('contributor', []);
    await screen.findByTestId('space-account-shared-link-1', {}, { timeout: 5000 });
    expect(screen.queryByTestId('space-account-sheet-detach')).toBeNull();

    await openInfo('contributor', ['feed-1']);
    expect(await screen.findByTestId('space-account-sheet-detach', {}, { timeout: 5000 })).toBeTruthy();

    await openInfo('owner', []);
    await screen.findByTestId('space-account-shared-link-1', {}, { timeout: 5000 });
    expect(screen.getByTestId('space-account-sheet-detach')).toBeTruthy();
  }, 25_000);

  it('#310: an attach intent naming a candidate opens the FINAL step — pick list skipped; #308: the shared-space warning rides along and says readers get nothing older than the space’s start', async () => {
    await seedRows();
    await seedCandidate();
    const { setSpaceAttachIntent } = await import('@/features/accounts/openHandoff');
    setSpaceAttachIntent('feedacct-2');
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Familie', kind: 'shared', historyStartDate: '2026-09-01' }],
      api: apiWithCandidate('shared'),
    });

    const focus = await screen.findByTestId('space-attach-focus', {}, { timeout: 10_000 });
    expect(focus.textContent).toContain('Bunq Main');
    expect(screen.queryByTestId('space-attach-candidates')).toBeNull();
    expect(await screen.findByTestId('space-attach-types', {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByTestId('space-attach-save')).toBeTruthy();

    const warn = await screen.findByTestId('space-attach-share-warn', {}, { timeout: 10_000 });
    expect(warn.textContent).toContain('Familie');
    expect(screen.getByTestId('space-attach-readers-from').textContent).toBe(
      'Readers get its transactions from 2026-09-01 on and cannot see older ones; owners and contributors can.',
    );
  }, 20_000);

  it('#310: an already-attached target falls back to the plain pick list — where a manual pick still warns (#308)', async () => {
    await seedRows();
    await seedCandidate();
    const { setSpaceAttachIntent } = await import('@/features/accounts/openHandoff');
    setSpaceAttachIntent('feedacct-1'); // link-1 already attaches it here
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Familie', kind: 'shared' }],
      api: apiWithCandidate('shared'),
    });

    await screen.findByTestId('space-attach-candidates', {}, { timeout: 10_000 });
    expect(screen.queryByTestId('space-attach-focus')).toBeNull();

    fireEvent.click(screen.getByTestId('space-attach-pick-feedacct-2'));
    expect(await screen.findByTestId('space-attach-share-warn', {}, { timeout: 10_000 })).toBeTruthy();
  }, 20_000);

  it('an account whose source this build no longer lists still renders, named after that party (prod ss 2026-10-04)', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t3'), { trackOutbox: false });
    // the retired integration's rows (#414 O4) carry its name as their source, and no provider
    await repo.upsert('account', 'feed-1', 'feedacct-old', {
      name: 'Oude rekening',
      type: 'checking',
      source: 'gocardless' as never,
      currency: 'EUR',
      balanceCents: 1200,
      iban: 'NL02ABNA0123456789',
    });
    await repo.upsert('accountLink', 's-user', 'link-old', { feedSpaceId: 'feed-1', accountId: 'feedacct-old', type: 'checking' });
    db.close();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner')],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-old', feedSpaceId: 'feed-1', accountId: 'feedacct-old' }],
      },
    });
    const row = await screen.findByTestId('space-account-link-old', {}, { timeout: 5000 });
    expect(row.textContent).toContain('Oude rekening');
    expect(row.textContent).toContain('GoCardless');
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  }, 15_000);

  it('#445: an account a friend shared into the space never reads "not fetched any more" here — their connection lives on their phone (user ss 2026-10-08)', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { USER_TEST_SUB } = await import('@/test/harness');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t3'), { trackOutbox: false });
    // Elo's ING account, fetched by Elo's connection — an id this device has no row for
    await repo.upsert('account', 'feed-elo', 'feedacct-elo', {
      name: 'ING Elo',
      type: 'checking',
      source: 'connector',
      provider: 'gocardless',
      connectionId: 'conn-elo',
      lastSyncedAt: '2026-09-30T08:00:00Z',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    await repo.upsert('accountLink', 's-user', 'link-elo', { feedSpaceId: 'feed-elo', accountId: 'feedacct-elo', type: 'checking', attachedBy: 'elo-sub', attachedByName: 'Elo' });
    await repo.upsert('account', 'feed-mine', 'feedacct-mine', {
      name: 'ING mine',
      type: 'checking',
      source: 'connector',
      provider: 'gocardless',
      connectionId: 'conn-gone',
      lastSyncedAt: '2026-09-30T08:00:00Z',
      currency: 'EUR',
      balanceCents: 100,
      iban: 'NL13BUNQ2025000001',
    });
    await repo.upsert('accountLink', 's-user', 'link-mine', { feedSpaceId: 'feed-mine', accountId: 'feedacct-mine', type: 'checking', attachedBy: USER_TEST_SUB, attachedByName: 'Me' });
    db.close();

    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'shared' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/spaces': () => ['s-user', 'feed-elo', 'feed-mine'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-mine' }],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner'), member(BOB, 'Elo', 'contributor')],
        'GET /spaces/s-user/accounts': () => [
          { id: 'srv-elo', feedSpaceId: 'feed-elo', accountId: 'feedacct-elo' },
          { id: 'srv-mine', feedSpaceId: 'feed-mine', accountId: 'feedacct-mine' },
        ],
      },
    });

    fireEvent.click(await screen.findByTestId('space-account-link-elo', {}, { timeout: 5000 }));
    const sheet = await screen.findByTestId('space-account-info');
    expect(sheet.textContent).toContain('Elo');
    expect(screen.queryByTestId('space-account-uncovered')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('space-account-info')).toBeNull());

    fireEvent.click(await screen.findByTestId('space-account-link-mine'));
    await screen.findByTestId('space-account-info');
    expect((await screen.findByTestId('space-account-uncovered')).textContent).toContain('Not fetched any more');
  }, 20_000);

  it('#445 r2: a friend\'s account whose link carries no name stays quiet — the feed set decides, not a default; my own nameless link still speaks (user ss 2026-10-09)', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t4'), { trackOutbox: false });
    // a friend's ING account, attached before links carried attachedBy — fetched by a connection this device has no row for
    await repo.upsert('account', 'feed-elo', 'feedacct-elo', {
      name: 'ING Elo',
      type: 'checking',
      source: 'connector',
      provider: 'gocardless',
      connectionId: 'conn-elo',
      lastSyncedAt: '2026-10-08T08:00:00Z',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    await repo.upsert('accountLink', 's-user', 'link-elo', { feedSpaceId: 'feed-elo', accountId: 'feedacct-elo', type: 'checking' });
    // my own account on an equally nameless link: the feed is mine, so the gone connection is mine to tell
    await repo.upsert('account', 'feed-mine', 'feedacct-mine', {
      name: 'ING mine',
      type: 'checking',
      source: 'connector',
      provider: 'gocardless',
      connectionId: 'conn-gone',
      lastSyncedAt: '2026-09-30T08:00:00Z',
      currency: 'EUR',
      balanceCents: 100,
      iban: 'NL13BUNQ2025000001',
    });
    await repo.upsert('accountLink', 's-user', 'link-mine', { feedSpaceId: 'feed-mine', accountId: 'feedacct-mine', type: 'checking' });
    db.close();

    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'shared' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/spaces': () => ['s-user', 'feed-elo', 'feed-mine'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-mine' }],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner'), member(BOB, 'Elo', 'contributor')],
        'GET /spaces/s-user/accounts': () => [
          { id: 'srv-elo', feedSpaceId: 'feed-elo', accountId: 'feedacct-elo' },
          { id: 'srv-mine', feedSpaceId: 'feed-mine', accountId: 'feedacct-mine' },
        ],
      },
    });

    // the shared badge and the quiet sheet rest on the same answer: feed-elo is not among my feeds
    await screen.findByTestId('space-account-shared-link-elo', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('space-account-link-elo'));
    const sheet = await screen.findByTestId('space-account-info');
    expect(sheet.textContent).toContain('ING Elo');
    expect(screen.queryByTestId('space-account-uncovered')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('space-account-info')).toBeNull());

    fireEvent.click(await screen.findByTestId('space-account-link-mine'));
    await screen.findByTestId('space-account-info');
    expect((await screen.findByTestId('space-account-uncovered')).textContent).toContain('Not fetched any more');
  }, 20_000);

  it('#305: an attachment on someone ELSE\'s feed wears the shared badge; space-owned rows do not', async () => {
    await seedRows();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'shared' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        // feed-1 is NOT mine — I reach it through Bob's attachment
        'GET /me/feeds': () => [],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'contributor')],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
      },
    });

    expect(await screen.findByTestId('space-account-shared-link-1', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByTestId('space-account-shared-manual-1')).toBeNull();
  }, 15_000);

  it('#550: the accounts stand in one segment per type — the space\'s own reading of an attached account decides', async () => {
    await seedRows();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t3'), { trackOutbox: false });
    await repo.upsert('account', 's-user', 'manual-loan', { name: 'DUO Studieschuld', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -100_000 });
    // the global row says checking — this space attached it as a loan
    await repo.upsert('account', 'feed-3', 'feedacct-3', { name: 'R13792519', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: -43_792 });
    await repo.upsert('accountLink', 's-user', 'link-3', { feedSpaceId: 'feed-3', accountId: 'feedacct-3', type: 'loan' });
    db.close();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: apiWithCandidate('personal'),
    });

    const list = await screen.findByTestId('space-accounts-list', {}, { timeout: 5000 });
    await waitFor(() => expect(list.querySelectorAll('section')).toHaveLength(3));
    const groups = [...list.querySelectorAll('section')].map((s) => s.getAttribute('data-testid'));
    expect(groups).toEqual(['space-accounts-group-checking', 'space-accounts-group-cash', 'space-accounts-group-loan']);
    const loans = screen.getByTestId('space-accounts-group-loan');
    expect(loans.textContent).toContain('Loans');
    expect(loans.querySelector('[data-testid="space-account-link-3"]')).toBeTruthy();
    expect(loans.querySelector('[data-testid="space-account-manual-loan"]')).toBeTruthy();
    expect(screen.getByTestId('space-accounts-group-cash').querySelector('[data-testid="space-account-manual-1"]')).toBeTruthy();
  }, 15_000);

  it('#660: every account shows its balance — an attached one, the space’s own, and a dash where the bank states none', async () => {
    await seedRows();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t660'), { trackOutbox: false });
    await repo.upsert('account', 'feed-3', 'feedacct-3', { name: 'Card', type: 'credit', source: 'connector', currency: 'EUR' });
    await repo.upsert('accountLink', 's-user', 'link-3', { feedSpaceId: 'feed-3', accountId: 'feedacct-3', type: 'credit' });
    db.close();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: apiWithCandidate('personal'),
    });

    expect((await screen.findByTestId('space-account-balance-link-1', {}, { timeout: 5000 })).textContent).toBe('€50.00');
    expect(screen.getByTestId('space-account-balance-manual-1').textContent).toBe('€10.00');
    expect(screen.getByTestId('space-account-balance-link-3').textContent).toBe('—');
  }, 15_000);

  it('#804: an attached account that names no currency says so here as well', async () => {
    await seedRows();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t804'), { trackOutbox: false });
    await repo.upsert('account', 'feed-4', 'feedacct-4', { name: 'Wallet', type: 'cash', source: 'connector', currency: 'XXX', balanceCents: 1250 });
    await repo.upsert('accountLink', 's-user', 'link-4', { feedSpaceId: 'feed-4', accountId: 'feedacct-4', type: 'cash' });
    db.close();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: apiWithCandidate('personal'),
    });

    expect((await screen.findByTestId('space-account-nocurrency-link-4', {}, { timeout: 5000 })).textContent).toBe('Currency not chosen yet');
    expect(screen.queryByTestId('space-account-nocurrency-link-1')).toBeNull();
  }, 15_000);

  it('#536: the attach step starts on the type the bank reported — the space still picks', async () => {
    await seedRows();
    await seedCandidate();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t4'), { trackOutbox: false });
    // ING listed this agreement as a LOAN
    await repo.upsert('account', 'feed-2', 'feedloan', { name: 'R13792519', type: 'loan', source: 'connector', currency: 'EUR', balanceCents: -43_792 });
    db.close();
    const { setSpaceAttachIntent } = await import('@/features/accounts/openHandoff');
    setSpaceAttachIntent('feedloan');
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: apiWithCandidate('personal'),
    });

    await screen.findByTestId('space-attach-types', {}, { timeout: 10_000 });
    expect(screen.getByTestId('space-attach-type-loan').className).toContain('border-accent');
    expect(screen.getByTestId('space-attach-type-checking').className).not.toContain('border-accent');
    fireEvent.click(screen.getByTestId('space-attach-type-mortgage'));
    expect(screen.getByTestId('space-attach-type-mortgage').className).toContain('border-accent');
    expect(screen.getByTestId('space-attach-type-loan').className).not.toContain('border-accent');
    expect(screen.queryByTestId('space-attach-type-stated')).toBeNull();
  }, 20_000);

  it('#536: where the party itself says what the account is, the attach step shows every type and offers that one alone', async () => {
    await seedRows();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t5'), { trackOutbox: false });
    // a student debt: the registry's own word is "loan", whatever type the row was seeded with
    await repo.upsert('account', 'feed-2', 'studydebt', { name: 'Study debt', type: 'checking', partyType: 'loan', source: 'connector', provider: 'duo', currency: 'EUR', balanceCents: -1_243_477 });
    db.close();
    const { setSpaceAttachIntent } = await import('@/features/accounts/openHandoff');
    setSpaceAttachIntent('studydebt');
    const attached: unknown[] = [];
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: {
        ...apiWithCandidate('personal'),
        'POST /spaces/s-user/accounts': (body: unknown) => {
          attached.push(body);
          return { id: 'srv-2', feedSpaceId: 'feed-2', accountId: 'studydebt' };
        },
      },
    });

    await screen.findByTestId('space-attach-types', {}, { timeout: 10_000 });
    expect(screen.getByTestId('space-attach-type-stated').textContent).toBe('DUO reports this account as “Loan” — a space holds it as that and nothing else.');
    expect(screen.getByTestId('space-attach-type-loan').className).toContain('border-accent');
    expect((screen.getByTestId('space-attach-type-loan') as HTMLButtonElement).disabled).toBe(false);
    for (const other of ['checking', 'savings', 'cash', 'brokerage', 'credit', 'mortgage', 'funding']) {
      expect((screen.getByTestId(`space-attach-type-${other}`) as HTMLButtonElement).disabled).toBe(true);
    }
    // a switched-off type cannot be picked
    fireEvent.click(screen.getByTestId('space-attach-type-mortgage'));
    expect(screen.getByTestId('space-attach-type-loan').className).toContain('border-accent');

    fireEvent.click(screen.getByTestId('space-attach-save'));
    await waitFor(() => expect(attached).toHaveLength(1));
    expect(attached[0]).toMatchObject({ accountId: 'studydebt', type: 'loan' });
  }, 20_000);

  it('a space the server has not heard of yet: the sheet says it waits, attaches once the space has arrived, and closes', async () => {
    await seedRows();
    await seedCandidate();
    const { setSpaceAttachIntent } = await import('@/features/accounts/openHandoff');
    setSpaceAttachIntent('feedacct-2');
    let asked = 0;
    let letThrough: (answer: unknown) => void = () => undefined;
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: {
        ...apiWithCandidate('personal'),
        'POST /spaces/s-user/accounts': () => {
          asked++;
          if (asked === 1) return new Response('{}', { status: 403 });
          return new Promise((resolve) => {
            letThrough = resolve;
          });
        },
      },
    });

    await screen.findByTestId('space-attach-types', {}, { timeout: 10_000 });
    fireEvent.click(screen.getByTestId('space-attach-save'));
    const waiting = await screen.findByTestId('space-attach-waiting', {}, { timeout: 10_000 });
    expect(waiting.textContent).toBe('This space is still on its way to munni’s server. Attaching as soon as it has arrived…');
    expect((screen.getByTestId('space-attach-save') as HTMLButtonElement).disabled).toBe(true);

    await waitFor(() => expect(asked).toBe(2), { timeout: 10_000 });
    letThrough({ id: 'srv-2', feedSpaceId: 'feed-2', accountId: 'feedacct-2' });
    const { accountLinkId } = await import('@/domain/feedIds');
    expect(await screen.findByTestId(`space-account-${accountLinkId('s-user', 'feed-2')}`, {}, { timeout: 10_000 })).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('space-attach-waiting')).toBeNull());
    expect(screen.queryByTestId('space-attach-focus')).toBeNull();
    expect(screen.queryByTestId('space-attach-failed')).toBeNull();
  }, 30_000);

  it('an attach that fails says so in the sheet, which stays open for another try', async () => {
    await seedRows();
    await seedCandidate();
    const { setSpaceAttachIntent } = await import('@/features/accounts/openHandoff');
    setSpaceAttachIntent('feedacct-2');
    let asked = 0;
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: {
        ...apiWithCandidate('personal'),
        'POST /spaces/s-user/accounts': () => {
          asked++;
          return new Response('{}', { status: 500 });
        },
      },
    });

    await screen.findByTestId('space-attach-types', {}, { timeout: 10_000 });
    fireEvent.click(screen.getByTestId('space-attach-save'));
    const failed = await screen.findByTestId('space-attach-failed', {}, { timeout: 10_000 });
    expect(failed.textContent).toBe('The account could not be attached. Check your connection and try again.');
    expect(asked).toBe(1);
    expect(screen.queryByTestId('space-attach-waiting')).toBeNull();
    await waitFor(() => expect((screen.getByTestId('space-attach-save') as HTMLButtonElement).disabled).toBe(false));
  }, 30_000);
});

/** an Enable Banking connection of mine and the account it fetched, attached to the space; its last sync nine days ago */
const seedOpenBanking = async () => {
  const { MunniDB } = await import('@/db/schema');
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const { storeFeedId } = await import('@/domain/feedIds');
  const { USER_TEST_SUB } = await import('@/test/harness');
  const { catalogueOf, manifestOf } = await import('@/test/connectorFixtures');
  const db = new MunniDB(USER_TEST_DB);
  const backend = new DexieBackend(db);
  const repo = new Repo(backend, new HlcClock('ob'), { trackOutbox: false });
  await repo.upsert('storeConn', storeFeedId(USER_TEST_SUB), 'c-eb', { store: 'enablebanking', kind: 'bank', displayName: 'PayPal Okkes', connectedAt: '2026-07-01', status: 'ok' });
  await repo.upsert('account', 'feed-eb', 'eb-acc', {
    name: 'Okkes Doker',
    type: 'checking',
    source: 'connector',
    provider: 'enablebanking',
    connectionId: 'c-eb',
    currency: 'EUR',
    balanceCents: 0,
    lastSyncedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
  });
  await repo.upsert('accountLink', 's-user', 'link-eb', { feedSpaceId: 'feed-eb', accountId: 'eb-acc', type: 'checking', displayName: 'PayPal EB' });
  // the catalogue as the hub last cached it: Enable Banking syncs by itself, its consent in the relay's keeping
  const enableBanking = manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', unattendedFetch: true, secretCustody: 'server' });
  await backend.metaPut('connectorCatalogue', { etag: null, catalogue: catalogueOf(enableBanking), at: new Date().toISOString() });
  db.close();
  return enableBanking;
};

/** Bob's account, attached by Bob to a space the test user only reads; `iban` false: a card the bank names no IBAN for */
const seedBobsAccount = async (iban = true) => {
  const { MunniDB } = await import('@/db/schema');
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const db = new MunniDB(USER_TEST_DB);
  const repo = new Repo(new DexieBackend(db), new HlcClock('q8'), { trackOutbox: false });
  await repo.upsert('account', 'feed-bob', 'acc-bob', {
    name: 'Joint ING',
    type: 'checking',
    source: 'connector',
    provider: 'enablebanking',
    connectionId: 'conn-bob',
    lastSyncedAt: '2026-11-01T08:00:00Z',
    currency: 'EUR',
    balanceCents: 5000,
    ...(iban ? { iban: 'NL00TEST0123456789' } : {}),
  });
  await repo.upsert('accountLink', 's-user', 'link-bob', { feedSpaceId: 'feed-bob', accountId: 'acc-bob', type: 'checking', attachedBy: 'bob-sub', attachedByName: 'Bob' });
  db.close();
};

/** what the server says each round: Bob's account is fetched by nobody since a day, or by someone */
const sharedApi = (attention: { accountId: string; since: string }[], feeds: { feedSpaceId: string }[] = []) => ({
  'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
  'GET /me': () => ({ userId: ME, displayName: 'Me' }),
  'GET /me/spaces': () => ['s-user', 'feed-bob'],
  'GET /me/feeds': () => feeds,
  'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'reader')],
  'GET /spaces/s-user/accounts': () => [{ id: 'srv-bob', feedSpaceId: 'feed-bob', accountId: 'acc-bob' }],
  'GET /sync/heads': () => [
    { spaceId: 's-user', latestSeq: Number.MAX_SAFE_INTEGER, role: 'reader' },
    { spaceId: 'feed-bob', latestSeq: Number.MAX_SAFE_INTEGER, role: 'reader', attention },
  ],
});

describe('SpaceAccountsScreen — an account nobody fetches any more is every member’s to see and reconnect (q8)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('a reader is told an attached account is no longer fetched, and Reconnect asks first what holding it brings', async () => {
    await seedBobsAccount();
    const { catalogueOf, manifestOf } = await import('@/test/connectorFixtures');
    const consent = { ...manifestOf().auth, flow: 'oauth_redirect' as const, steps: [] };
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Household', kind: 'shared', role: 'reader' }],
      api: {
        ...sharedApi([{ accountId: 'acc-bob', since: '2026-11-01T08:00:00Z' }]),
        'GET /connectors/providers': () => catalogueOf(manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', secretCustody: 'server', auth: consent })),
      },
    });

    expect((await screen.findByTestId('space-account-stale-link-bob', {}, { timeout: 8000 })).textContent).toContain('Reconnect');
    fireEvent.click(screen.getByTestId('space-account-link-bob'));
    const note = await screen.findByTestId('space-account-uncovered');
    expect(note.textContent).toContain('Not fetched any more since');
    expect(note.textContent).toContain('Anyone who can sign in at Enable Banking can reconnect it');

    fireEvent.click(screen.getByTestId('space-account-reconnect'));
    const ask = await screen.findByTestId('join-account', {}, { timeout: 5000 });
    expect(screen.getByTestId('screen-accounts')).toBeTruthy();
    expect(ask.textContent).toContain('No connection fetches Joint ING any more');
    expect(screen.getByTestId('join-account-holds').textContent).toContain('you see its whole history');
    expect(screen.getByTestId('join-account-role').textContent).toContain('where you only read, you keep only reading');
    await waitFor(() => expect((screen.getByTestId('join-account-go') as HTMLButtonElement).disabled).toBe(false), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('join-account-go'));
    expect(await screen.findByTestId('connect-form', {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('join-account')).toBeNull());
  }, 25_000);

  it('a card the bank names no IBAN for is told too, but only the one who connected it can bring it back', async () => {
    await seedBobsAccount(false);
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Household', kind: 'shared', role: 'reader' }],
      api: sharedApi([{ accountId: 'acc-bob', since: '' }]),
    });

    fireEvent.click(await screen.findByTestId('space-account-link-bob', {}, { timeout: 5000 }));
    const note = await screen.findByTestId('space-account-uncovered', {}, { timeout: 8000 });
    expect(note.textContent).toContain('The person who connected it can reconnect it');
    expect(screen.queryByTestId('space-account-reconnect')).toBeNull();
  }, 20_000);

  it('an account the server says somebody still fetches asks nobody, its holder included', async () => {
    await seedBobsAccount();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Household', kind: 'shared', role: 'reader' }],
      // the test user holds it too, yet no connection of theirs fetches it: Bob's still does
      api: sharedApi([], [{ feedSpaceId: 'feed-bob' }]),
    });

    fireEvent.click(await screen.findByTestId('space-account-link-bob', {}, { timeout: 5000 }));
    await screen.findByTestId('space-account-info');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => expect((await db.meta.get('feedAttention'))?.value).toEqual({ 'feed-bob': {} }), { timeout: 8000 });
    db.close();
    await waitFor(() => expect(screen.queryByTestId('space-account-uncovered')).toBeNull());
    expect(screen.queryByTestId('space-account-stale-link-bob')).toBeNull();
  }, 20_000);
});

const binding = (state: string) => [
  { sessionId: 'ses-eb', provider: 'enablebanking', connectionId: 'c-eb', state, createdAt: '2026-07-01T00:00:00Z', lastSeenAt: '2026-10-05T00:00:00Z', scheduled: true },
];

describe('SpaceAccountsScreen — connecting and reconnecting from the space (#527, #528)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('#536: an attached account whose party says what it is keeps that type — one attached under another type can only move to it', async () => {
    await seedRows();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('pt'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feed-loan', { name: 'Loan as loan', type: 'loan', partyType: 'loan', source: 'connector', provider: 'ing-nl', currency: 'EUR', balanceCents: -5000 });
    await repo.upsert('accountLink', 's-user', 'link-loan', { feedSpaceId: 'feed-1', accountId: 'feed-loan', type: 'loan' });
    await repo.upsert('account', 'feed-1', 'feed-card', { name: 'Loan as card', type: 'loan', partyType: 'loan', source: 'connector', provider: 'ing-nl', currency: 'EUR', balanceCents: -7000 });
    await repo.upsert('accountLink', 's-user', 'link-card', { feedSpaceId: 'feed-1', accountId: 'feed-card', type: 'credit' });
    db.close();
    renderAppAsUser('/spaces/s-user/accounts', { spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }], api: apiWithCandidate('personal') });

    fireEvent.click(await screen.findByTestId('space-account-link-loan', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('account-type-stated')).textContent).toContain('ING reports this account as “Loan”');
    expect((screen.getByTestId('account-type-row') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    renderAppAsUser('/spaces/s-user/accounts', { spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }], api: apiWithCandidate('personal') });

    fireEvent.click(await screen.findByTestId('space-account-link-card', {}, { timeout: 5000 }));
    const row = (await screen.findByTestId('account-type-row')) as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    expect(row.textContent).toContain('Credit Card');
    fireEvent.click(row);
    await screen.findByTestId('account-type-grid');
    expect((screen.getByTestId('account-type-pick-loan') as HTMLButtonElement).disabled).toBe(false);
    for (const other of ['checking', 'savings', 'credit', 'mortgage']) expect((screen.getByTestId(`account-type-pick-${other}`) as HTMLButtonElement).disabled).toBe(true);
  }, 20_000);

  it('#780: a loan says its terms in its sheet here too — not where this space reads the account as something that is not owed', async () => {
    await seedRows();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('lt'), { trackOutbox: false });
    const terms = { interestPctYear: 7.4, originalCents: 500_000, paymentCents: 12_345, paymentDay: 24, paymentEvery: 'month' as const };
    await repo.upsert('account', 'feed-1', 'feed-loan', { name: 'Loan 12345', type: 'loan', partyType: 'loan', source: 'connector', provider: 'ing-nl', currency: 'EUR', balanceCents: -450_000, ...terms });
    await repo.upsert('accountLink', 's-user', 'link-loan', { feedSpaceId: 'feed-1', accountId: 'feed-loan', type: 'loan' });
    await repo.upsert('account', 'feed-1', 'feed-odd', { name: 'Held as a bank account', type: 'loan', source: 'connector', currency: 'EUR', balanceCents: -100, ...terms });
    await repo.upsert('accountLink', 's-user', 'link-odd', { feedSpaceId: 'feed-1', accountId: 'feed-odd', type: 'checking' });
    db.close();
    renderAppAsUser('/spaces/s-user/accounts', { spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }], api: apiWithCandidate('personal') });

    fireEvent.click(await screen.findByTestId('space-account-link-loan', {}, { timeout: 5000 }));
    const card = await screen.findByTestId('space-account-loan');
    expect([...card.querySelectorAll('[data-testid^="space-account-loan-"]')].map((row) => row.textContent)).toEqual([
      'Original amount€5,000.00',
      'Interest7.4% / year',
      'Payment amount€123.45 / month',
      'Due day24',
    ]);
    cleanup();
    renderAppAsUser('/spaces/s-user/accounts', { spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }], api: apiWithCandidate('personal') });

    fireEvent.click(await screen.findByTestId('space-account-link-odd', {}, { timeout: 5000 }));
    await screen.findByTestId('space-account-info');
    expect(screen.queryByTestId('space-account-loan')).toBeNull();
  }, 20_000);

  it('#527: the archived accounts fold away below the list — a quiet toggle shows them', async () => {
    await seedRows();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('arch'), { trackOutbox: false });
    await repo.upsert('account', 's-user', 'old-loan', { name: 'Lening canan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: 0, archived: 1 });
    db.close();
    renderAppAsUser('/spaces/s-user/accounts', { spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }], api: apiWithCandidate('personal') });

    await screen.findByTestId('space-account-manual-1', {}, { timeout: 5000 });
    const toggle = await screen.findByTestId('space-accounts-archived-toggle');
    expect(screen.queryByTestId('space-account-old-loan')).toBeNull();
    expect(toggle.textContent).toContain('Show archived accounts (1)');
    fireEvent.click(toggle);
    expect((await screen.findByTestId('space-account-old-loan')).textContent).toContain('Archived');
    expect(screen.getByTestId('space-accounts-list').querySelector('[data-testid="space-account-old-loan"]')).toBeNull();
    fireEvent.click(screen.getByTestId('space-accounts-archived-toggle'));
    await waitFor(() => expect(screen.queryByTestId('space-account-old-loan')).toBeNull());
  }, 15_000);

  it('#527: the space’s Add door connects a bank, imports a statement or adds a manual account — Connect opens the bank picker right here', async () => {
    const { catalogueOf, manifestOf } = await import('@/test/connectorFixtures');
    const consent = { ...manifestOf().auth, flow: 'oauth_redirect' as const, steps: [] };
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: { ...apiWithCandidate('personal'), 'GET /connectors/providers': () => catalogueOf(manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', auth: consent }), manifestOf()) },
    });
    fireEvent.click(await screen.findByTestId('space-accounts-add', {}, { timeout: 5000 }));
    expect(await screen.findByTestId('chooser-import')).toBeTruthy();
    expect(screen.getByTestId('chooser-manual')).toBeTruthy();
    fireEvent.click(screen.getByTestId('chooser-connect'));
    const picker = await screen.findByTestId('bank-picker', {}, { timeout: 5000 });
    expect((await screen.findByTestId('conn-party-enablebanking', {}, { timeout: 5000 })).textContent).toContain('Enable Banking');
    expect(picker.querySelector('[data-testid="conn-party-mock-store-simple"]')).toBeNull();
    expect(screen.getByTestId('screen-space-accounts')).toBeTruthy();
    fireEvent.click(screen.getByTestId('conn-party-enablebanking'));
    expect(await screen.findByTestId('connect-form', {}, { timeout: 5000 })).toBeTruthy();
  }, 20_000);

  it('#528: a living open-banking consent asks for no reconnect, however long ago its last sync', async () => {
    await seedOpenBanking();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: { ...apiWithCandidate('personal'), 'GET /me/feeds': () => [{ feedSpaceId: 'feed-eb' }], 'GET /connectors/sessions': () => binding('active') },
    });
    await screen.findByTestId('space-account-link-eb', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('space-account-link-eb'));
    await screen.findByTestId('space-account-info');
    expect(screen.queryByTestId('space-account-stale-link-eb')).toBeNull();
    expect(screen.queryByTestId('space-account-uncovered')).toBeNull();
  }, 15_000);

  it('#528: a consent that ended says so, and its Reconnect leads to that connection on All accounts, brought into view', async () => {
    await seedOpenBanking();
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal', kind: 'personal' }],
      api: {
        ...apiWithCandidate('personal'),
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-eb' }],
        'GET /connectors/sessions': () => binding('needs_reauth'),
        'GET /connectors/providers': () => ({ providers: [], service: { kinds: [], version: 'test', manifestDigest: 'd' } }),
      },
    });
    expect((await screen.findByTestId('space-account-stale-link-eb', {}, { timeout: 5000 })).textContent).toContain('Reconnect');
    fireEvent.click(screen.getByTestId('space-account-link-eb'));
    const note = await screen.findByTestId('space-account-uncovered');
    expect(note.textContent).toContain('PayPal Okkes');
    expect(note.textContent).toContain('lost its consent');
    fireEvent.click(screen.getByTestId('space-account-reconnect'));
    const card = await screen.findByTestId('conn-card-c-eb', {}, { timeout: 5000 });
    expect(screen.getByTestId('screen-accounts')).toBeTruthy();
    await waitFor(() => expect(card.dataset.flash).toBe('1'), { timeout: 3000 });
  }, 20_000);
});
