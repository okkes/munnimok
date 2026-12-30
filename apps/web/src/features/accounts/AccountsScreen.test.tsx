// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMT_FIXTURE } from '@/test/camt-fixture';
import { OFFLINE_TEST_SPACE, USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { etaSecondsLeft, newEtaState } from './StatementImportFlow';
import { statedBalance } from './accountTypes';
import { shownBalance } from '@/test/balances';
import { settingsArrived } from '@/lib/settingsBus';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';
import { MunniDB, identityDbName } from '@/db/schema';
import type { AccountRow } from '@/db/types';

// a minimal real-shape PayPal export: columns are looked up by header name, so the short header parses
const PAYPAL_CSV = [
  '"Date","Time","TimeZone","Name","Type","Status","Currency","Gross","Fee","Net","From Email Address","To Email Address","Transaction ID","Balance","Balance Impact"',
  '"06/01/2026","12:00:00","CET","Acme Music","General Payment","Completed","EUR","-23,00","0,00","-23,00","me@example.com","billing@acme.example","TXA1","-23,00","Debit"',
].join('\n');

const camtEntry = (ref: string, name: string) => `
      <Ntry>
        <Amt Ccy="EUR">1.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><Dt>2026-06-28</Dt></BookgDt>
        <AcctSvcrRef>${ref}</AcctSvcrRef>
        <NtryDtls><TxDtls>
          <RltdPties><Cdtr><Nm>${name}</Nm></Cdtr></RltdPties>
          <RmtInf><Ustrd>${name}</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>`;
const camtStmt = (iban: string, entries: string) => `
    <Stmt>
      <Id>STMT-${iban}</Id>
      <Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">100.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>${entries}
    </Stmt>`;
const camtDoc = (stmts: string) => `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <GrpHdr><MsgId>MSG-MULTI</MsgId><CreDtTm>2026-07-01T00:30:00</CreDtTm></GrpHdr>${stmts}
  </BkToCstmrStmt>
</Document>`;
const TWO_ACCOUNT_CAMT = camtDoc(
  camtStmt('NL11TEST0000000011', camtEntry('SEL-1', 'Statement Shop A') + camtEntry('SEL-2', 'Statement Shop A2')) +
    camtStmt('NL22TEST0000000022', camtEntry('SEL-3', 'Bakkerij Bos')),
);

/** space cards mount COLLAPSED: opens the demo card and waits for its first row */
async function openDemoCluster() {
  fireEvent.click(await screen.findByTestId('accounts-space-head-demo_space', {}, { timeout: 10_000 }));
  return screen.findByTestId('account-row-demo_main', {}, { timeout: 10_000 });
}

describe('AccountsScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('lists the seeded demo accounts behind the collapsed space card (#314 r2)', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    expect(screen.queryByTestId('account-row-demo_main')).toBeNull();
    await openDemoCluster();
    expect(screen.getByTestId('account-row-demo_save')).toBeTruthy();
  });

  it('feed accounts show their attachments and open the attach sheet', async () => {
    // a feed-shaped account (its spaceId has no space row) attached to the demo space via a link mirror
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'ING Betaal',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
      lastSyncedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      dataThroughDate: '2026-06-07',
    });
    await repo.upsert('transaction', 'feed-1', 'feedtx-1', {
      accountId: 'feedacct-1',
      date: '2026-06-10',
      amountCents: -1200,
      currency: 'EUR',
      merchant: 'SHELL',
    });
    await repo.upsert('accountLink', 'demo_space', 'link-1', {
      feedSpaceId: 'feed-1',
      accountId: 'feedacct-1',
      attachedByName: 'Okkes',
    });
    db.close();
    first.unmount();

    renderApp('/accounts');
    const row = await screen.findByTestId('account-row-feedacct-1');
    expect(screen.getByTestId('account-via-feedacct-1').textContent).toContain('NL69INGB0123456789');
    expect(screen.getByTestId('account-via-feedacct-1').textContent).not.toContain('Demo');
    fireEvent.click(await screen.findByTestId('accounts-space-head-demo_space'));
    expect(await screen.findByTestId('account-echo-demo_space-feedacct-1')).toBeTruthy();
    expect(screen.getByTestId('account-synced-feedacct-1').textContent).toContain('minutes ago');

    fireEvent.click(row);
    expect(await screen.findByTestId('attach-spaces')).toBeTruthy();
    expect(screen.getByTestId('attach-space-demo_space')).toBeTruthy();
    expect(screen.getByTestId('attach-detach-demo_space')).toBeTruthy();
    expect(screen.queryByTestId('acctedit-name')).toBeNull();
    expect(screen.queryByTestId('account-attach-here')).toBeNull();
    expect(screen.getByTestId('attach-datathrough').textContent).toContain('2026-06-07');
    await waitFor(() => expect(screen.getByTestId('attach-newest-tx').textContent).toContain('2026-06-10'));
  });

  it('an account filled from a statement file says when it was imported, not synced', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-file', 'fileacct-1', {
      name: 'Statement account',
      type: 'checking',
      source: 'camt053',
      currency: 'EUR',
      balanceCents: 5000,
      lastSyncedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      dataThroughDate: new Date().toISOString().slice(0, 10),
    });
    await repo.upsert('accountLink', 'demo_space', 'link-file', { feedSpaceId: 'feed-file', accountId: 'fileacct-1' });
    db.close();
    first.unmount();

    renderApp('/accounts');
    await screen.findByTestId('account-row-fileacct-1');
    expect(screen.getByTestId('account-synced-fileacct-1').textContent).toBe('Imported 5 minutes ago');
  });

  it('a loan its registry states as owed shows below zero on its row', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-registry', 'registry-loan', { name: 'Study loan', type: 'loan', source: 'connector', currency: 'EUR', balanceCents: -1_243_477 });
    await repo.upsert('accountLink', 'demo_space', 'link-registry', { feedSpaceId: 'feed-registry', accountId: 'registry-loan', type: 'loan' });
    db.close();
    first.unmount();

    renderApp('/accounts');
    expect((await screen.findByTestId('account-row-registry-loan')).textContent).toContain('-€12,434.77');
  });

  it('#804: an account whose bank states no currency says so, and its page takes one for good', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'demo_save', { currency: 'XXX' });
    const payment = { accountId: 'demo_save', date: '2026-07-05', amountCents: -1_250, merchant: 'Corner shop', needsReview: 0 as const };
    await repo.upsert('transaction', 'demo_space', 'tx-stated', { ...payment, currency: 'EUR' });
    await repo.upsert('transaction', 'demo_space', 'tx-none', { ...payment, currency: 'XXX' });
    first.unmount();

    renderApp('/accounts');
    await openDemoCluster();
    expect((await screen.findByTestId('account-nocurrency-demo_save')).textContent).toBe('Currency not chosen yet');
    expect(screen.queryByTestId('account-nocurrency-demo_main')).toBeNull();

    fireEvent.click(screen.getByTestId('account-row-demo_save'));
    const chooser = await screen.findByTestId('acctedit-currency');
    // nothing is assumed for the person: no currency is picked ahead, the payments' own is only pointed at
    expect(within(chooser).queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect((await screen.findByTestId('acctedit-currency-hint')).textContent).toContain('EUR');
    // the balance stands without a code until one is chosen, and then says the chosen one
    expect(screen.queryByTestId('currency-of-acctedit-balance')).toBeNull();
    fireEvent.click(screen.getByTestId('acctedit-currency-USD'));
    expect(screen.getByTestId('currency-of-acctedit-balance').textContent).toBe('USD');
    fireEvent.click(screen.getByTestId('acctedit-currency-EUR'));
    expect(screen.getByTestId('currency-of-acctedit-balance').textContent).toBe('EUR');
    expect(screen.getByTestId('acctedit-currency-EUR').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('acctedit-currency-USD').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('acctedit-save'));
    // named for good, so it is asked once more: nothing is written before the answer
    expect((await screen.findByTestId('acctedit-currency-confirm-body')).textContent).toContain('can’t be changed afterwards');
    expect((await db.accounts.get('demo_save'))?.currency).toBe('XXX');
    fireEvent.click(screen.getByTestId('acctedit-currency-confirm-confirm'));

    await waitFor(async () => {
      expect((await db.accounts.get('demo_save'))?.currency).toBe('EUR');
      // the payment its bank stated none for says the account's now; its figure is untouched
      expect(await db.transactions.get('tx-none')).toMatchObject({ currency: 'EUR', amountCents: -1_250 });
    }, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('account-nocurrency-demo_save')).toBeNull());

    // chosen once: the page of an account that names its currency asks nothing
    fireEvent.click(screen.getByTestId('account-row-demo_save'));
    await screen.findByTestId('acctedit-name');
    expect(screen.queryByTestId('acctedit-currency')).toBeNull();
    db.close();
  }, 20_000);

  it('a connector-fed account names its party and says when the party answered empty (#367 M4)', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-2', 'feedacct-conn', {
      name: 'Betaalrekening',
      type: 'checking',
      source: 'connector',
      provider: 'ing',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
      lastSyncedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      // a fetched row's data-through is its sync: an old-export warning would be wrong here
      dataThroughDate: '2026-01-01',
      lastFetchReceived: 0,
    });
    await repo.upsert('accountLink', 'demo_space', 'link-conn', { feedSpaceId: 'feed-2', accountId: 'feedacct-conn', attachedByName: 'Okkes' });
    db.close();
    first.unmount();

    renderApp('/accounts');
    const row = await screen.findByTestId('account-row-feedacct-conn');
    expect(screen.getByTestId('account-syncempty-feedacct-conn')).toBeTruthy();
    expect(screen.queryByTestId('account-datathrough-feedacct-conn')).toBeNull();
    fireEvent.click(row);
    expect((await screen.findByTestId('attach-source')).textContent).toContain('ING');
  });

  it('an icon pick shows up while the attach sheet stays open', async () => {
    // regression: the sheet rendered the entry snapshot, so a freshly picked icon looked like it did nothing
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).includes('brands/index.json')
        ? new Response(JSON.stringify([{ slug: 'netflix', title: 'Netflix' }]), { status: 200 })
        : new Response('', { status: 404 }),
    );
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'ING Betaal',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    await repo.upsert('accountLink', 'demo_space', 'link-1', {
      feedSpaceId: 'feed-1',
      accountId: 'feedacct-1',
    });
    db.close();
    first.unmount();

    renderApp('/accounts');
    fireEvent.click(await screen.findByTestId('account-row-feedacct-1'));
    fireEvent.click(await screen.findByTestId('attach-change-icon'));
    fireEvent.change(await screen.findByTestId('brandpicker-search'), { target: { value: 'netflix' } });
    fireEvent.click(await screen.findByTestId('brandpicker-netflix'));
    await waitFor(() => expect(screen.getByTestId('attach-change-icon').querySelector('img')).toBeTruthy());
    // the list read the account anew: the open sheet still knows the person holds it
    expect(screen.getByTestId('attach-merge')).toBeTruthy();
    fetchMock.mockRestore();
  }, 15_000);

  it('an unattached account wears a quiet badge and the number it states on its own row', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    // fresh bank connect: the account exists in its feed space but NO accountLink anywhere (#204)
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'ING Betaal',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    db.close();

    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
      },
    });

    expect(await screen.findByTestId('account-unattached-feedacct-1', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByTestId('account-number-feedacct-1').textContent).toBe('NL69INGB0123456789');
  }, 15_000);

  it('an account from a connection made on this screen is the person’s own at once: its sheet offers the merge', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', { name: 'Wallet', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 5000 });
    db.close();

    // the list of feeds was read before the connection existed: only a second ask names its feed
    let asked = 0;
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => {
          asked += 1;
          return asked === 1 ? [] : [{ feedSpaceId: 'feed-1' }];
        },
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1', {}, { timeout: 5000 }));
    expect(await screen.findByTestId('attach-merge', {}, { timeout: 5000 })).toBeTruthy();
  }, 15_000);

  it('#318: a link-less account doors into "Attach to {space}" — the intent pre-aims the space attach sheet', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    db.close();

    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1', {}, { timeout: 10_000 }));
    await screen.findByTestId('attach-none', {}, { timeout: 10_000 });
    const door = await screen.findByTestId('account-attach-here', {}, { timeout: 10_000 });
    expect(door.textContent).toContain('Personal');
    fireEvent.click(door);
    await screen.findByTestId('screen-space-accounts', {}, { timeout: 10_000 });
    const focus = await screen.findByTestId('space-attach-focus', {}, { timeout: 10_000 });
    expect(focus.textContent).toContain('ING Betaal');
    expect(screen.getByTestId('space-attach-save')).toBeTruthy();
  }, 15_000);

  it('space accounts screen attaches one of my feed accounts — the space decides the history start (#207)', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    db.close();

    let attachBody: { historyFrom?: string } | undefined;
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        // production /me/spaces includes reachable feeds; without feed-1 the engine treats it as lost access and purges the account
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'POST /spaces/s-user/accounts': (body) => {
          attachBody = body as { historyFrom?: string };
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-accounts-attach'));
    fireEvent.click(await screen.findByTestId('space-attach-pick-feedacct-1'));
    expect(screen.queryByTestId('space-attach-history')).toBeNull();
    fireEvent.click(screen.getByTestId('space-attach-save'));
    // no historyStartDate on the space: the app default applies
    const { DEFAULT_HISTORY_MONTHS, isoMonthsAgo } = await import('@/features/spaces/spaceDefaults');
    await waitFor(() => expect(attachBody?.historyFrom).toBe(isoMonthsAgo(DEFAULT_HISTORY_MONTHS)), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('space-accounts-list').textContent).toContain('ING Betaal'), { timeout: 5000 });
  }, 15_000);

  it('space accounts screen detaches through the danger sheet', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    await repo.upsert('accountLink', 's-user', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1' });
    db.close();

    let detached = false;
    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
        'DELETE /spaces/s-user/accounts/srv-1': () => {
          detached = true;
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-account-link-1'));
    fireEvent.click(await screen.findByTestId('space-account-sheet-detach'));
    fireEvent.click(await screen.findByTestId('space-account-detach-confirm'));
    await waitFor(() => expect(detached).toBe(true), { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('space-account-link-1')).toBeNull(), { timeout: 5000 });
  }, 15_000);

  it('a detach the server refuses keeps the sheet open with a message and the account in the space', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', { name: 'Test Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 5000 });
    await repo.upsert('accountLink', 's-user', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1' });
    db.close();

    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
        'DELETE /spaces/s-user/accounts/srv-1': () => new Response('', { status: 403 }),
      },
    });

    fireEvent.click(await screen.findByTestId('space-account-link-1'));
    fireEvent.click(await screen.findByTestId('space-account-sheet-detach'));
    fireEvent.click(await screen.findByTestId('space-account-detach-confirm'));
    expect((await screen.findByTestId('space-account-detach-error', {}, { timeout: 5000 })).textContent).toContain('Could not detach');
    expect(screen.getByTestId('space-account-link-1')).toBeTruthy();
  }, 15_000);

  it('#239 r2: the info sheet names the GLOBAL name and doors into the all-accounts sheet', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    await repo.upsert('accountLink', 's-user', 'link-1', {
      feedSpaceId: 'feed-1',
      accountId: 'feedacct-1',
      type: 'checking',
      displayName: 'Huishouden',
    });
    db.close();

    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
      },
    });

    fireEvent.click(await screen.findByTestId('space-account-link-1'));
    const sheet = await screen.findByTestId('space-account-info');
    expect(sheet.textContent).toContain('Global name');
    expect(sheet.textContent).toContain('ING Betaal');

    fireEvent.click(screen.getByTestId('space-account-goto-global'));
    await screen.findByTestId('screen-accounts');
    await screen.findByTestId('attach-source');
    expect((await screen.findByTestId('attach-name') as HTMLInputElement).value).toBe('ING Betaal');
  }, 15_000);

  it('#212 r2: the space info sheet types a LINKED account — this space alone, global row untouched', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    db.close();

    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
      },
    });

    fireEvent.click(await screen.findByTestId('space-account-link-1'));
    await screen.findByTestId('space-account-info');
    fireEvent.click(await screen.findByTestId('account-type-row'));
    fireEvent.click(await screen.findByTestId('account-type-pick-savings'));
    fireEvent.click(await screen.findByTestId('account-type-confirm-confirm'));

    const db2 = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      expect((await db2.accountLinks.get('link-1'))?.type).toBe('savings');
    }, { timeout: 5000 });
    expect((await db2.accounts.get('feedacct-1'))?.type).toBe('checking');
    db2.close();
  }, 15_000);

  it('#205: the space info sheet shows where the data ends and the newest transaction', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
      dataThroughDate: '2026-06-07',
    });
    // the newest movement is a RAW row in the feed space: the per-space view under-reports (#205)
    await repo.upsert('transaction', 'feed-1', 'feedtx-1', {
      accountId: 'feedacct-1',
      date: '2026-06-10',
      amountCents: -1200,
      currency: 'EUR',
      merchant: 'SHELL',
    });
    await repo.upsert('accountLink', 's-user', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1', type: 'checking' });
    db.close();

    renderAppAsUser('/spaces/s-user/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
      },
    });

    fireEvent.click(await screen.findByTestId('space-account-link-1'));
    const sheet = await screen.findByTestId('space-account-info');
    expect(sheet.textContent).toContain('Data through');
    expect(sheet.textContent).toContain('2026-06-07');
    expect(sheet.textContent).toContain('Latest transaction');
    await waitFor(() => expect(screen.getByTestId('space-account-info').textContent).toContain('2026-06-10'), { timeout: 5000 });
  }, 15_000);

  it('global sheet lists only attached spaces and detaches from there too', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    await repo.upsert('accountLink', 's-user', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1' });
    db.close();

    let detached = false;
    let refusedOnce = false;
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
        'DELETE /spaces/s-user/accounts/srv-1': () => {
          if (!refusedOnce) {
            refusedOnce = true;
            return new Response('', { status: 403 });
          }
          detached = true;
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1'));
    const row = await screen.findByTestId('attach-space-s-user');
    expect(row.querySelector('[data-mark]')).toBeNull();
    fireEvent.click(screen.getByTestId('attach-detach-s-user'));
    fireEvent.click(await screen.findByTestId('attach-detach-confirm'));
    // a refused detach says so in the confirm instead of leaving it as it was
    expect((await screen.findByTestId('attach-detach-error', {}, { timeout: 5000 })).textContent).toContain('Could not detach');
    fireEvent.click(screen.getByTestId('attach-detach-confirm'));
    await waitFor(() => expect(detached).toBe(true), { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('attach-detach-error')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('attach-none')).toBeTruthy(), { timeout: 5000 });
  }, 15_000);

  it('deleting a connected account confirms, calls the server and purges it locally', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    db.close();

    let deleted = false;
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'DELETE /me/feeds/feed-1': () => {
          deleted = true;
          return { erased: true };
        },
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1'));
    fireEvent.click(await screen.findByTestId('attach-delete'));
    fireEvent.click(await screen.findByTestId('attach-delete-confirm'));
    await waitFor(() => expect(deleted).toBe(true), { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('account-row-feedacct-1')).toBeNull(), { timeout: 5000 });
  }, 15_000);

  it('q8: one of several holders is told only their own part goes, and the device leaves the place of the account in its spaces to the server; the last holder is told it goes for everyone', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', { name: 'Joint ING', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 5000, iban: 'NL00TEST0123456789' });
    await repo.upsert('accountLink', 's-user', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1', type: 'checking' });
    db.close();

    let othersHold = true;
    let deleted = 0;
    const api = {
      'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
      'GET /me/spaces': () => ['s-user', 'feed-1'],
      'GET /me/feeds': () => [{ feedSpaceId: 'feed-1', accountRef: 'NL00TEST0123456789', othersHold }],
      'DELETE /me/feeds/feed-1': () => {
        deleted++;
        return { erased: !othersHold };
      },
    };
    renderAppAsUser('/accounts', { spaces: [{ id: 's-user', name: 'Personal' }], api });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('attach-delete'));
    await screen.findByText(/Someone else also holds this account/, {}, { timeout: 5000 });
    expect(screen.getByText('Remove your connection?')).toBeTruthy();
    fireEvent.click(await screen.findByText('Remove my connection'));
    await waitFor(() => expect(deleted).toBe(1), { timeout: 5000 });
    await waitFor(() => expect(screen.queryByText(/Someone else also holds this account/)).toBeNull(), { timeout: 5000 });

    const after = new MunniDB(USER_TEST_DB);
    await waitFor(async () => expect((await after.activities.toArray()).map((row) => row.kind)).toContain('accountDisconnect'), { timeout: 5000 });
    expect((await after.accountLinks.get('link-1'))?.deleted).toBe(0);
    expect((await after.accounts.get('feedacct-1'))?.deleted).toBe(0);
    after.close();

    othersHold = false;
    fireEvent.click(await screen.findByTestId('account-row-feedacct-1', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('attach-delete'));
    expect(await screen.findByText(/You are the only one who holds this account/, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('Delete this account?')).toBeTruthy();
  }, 25_000);

  it('#185: a slow feed delete narrates its server stage in the busy note', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    db.close();

    let release: (() => void) | undefined;
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        // a hanging server: the delete resolves only when the test says so
        'DELETE /me/feeds/feed-1': () =>
          new Promise((resolve) => {
            release = () => resolve({ erased: true });
          }),
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1'));
    fireEvent.click(await screen.findByTestId('attach-delete'));
    fireEvent.click(await screen.findByTestId('attach-delete-confirm'));
    fireEvent.keyDown(window, { key: 'Escape' });
    const note = await screen.findByTestId('sheet-busy-note');
    expect(note.textContent).toContain('Removing bank connection');
    release?.();
    await waitFor(() => expect(screen.queryByTestId('account-row-feedacct-1')).toBeNull(), { timeout: 5000 });
  }, 15_000);

  it('#288: the delete confirm stacks ABOVE the sheet — a body sibling mounted after it (portal order)', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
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
    db.close();

    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1'));
    const sheetRoot = (await screen.findByTestId('attach-name')).closest('.react-modal-sheet-root');
    fireEvent.click(screen.getByTestId('attach-delete'));
    const confirmRoot = (await screen.findByTestId('attach-delete-confirm')).closest('.react-modal-sheet-root');
    expect(sheetRoot).toBeTruthy();
    expect(confirmRoot).toBeTruthy();
    expect(confirmRoot).not.toBe(sheetRoot);
    const pos = sheetRoot!.compareDocumentPosition(confirmRoot!);
    expect(pos & Node.DOCUMENT_POSITION_CONTAINED_BY).toBe(0);
    // at the shared z-50 body order is paint order: a portal nested in children paints behind
    expect(pos & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }, 15_000);

  it('#288/#305: shared accounts live as SPACE echoes — badge + info sheet; archived wears its pill; a dead mirror renders nowhere', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    // a genuine share: live mirror row + active link naming the sharer; the owner's icon rides the synced account row (#305)
    await repo.upsert('account', 'feed-marie', 'sh-live', {
      name: 'Marie ING',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 12_000,
      iban: 'NL11INGB0000000011',
      logo: 'data:image/png;base64,iVBORw0KGgo=',
    });
    await repo.upsert('accountLink', 's-user', 'shlink-1', {
      feedSpaceId: 'feed-marie',
      accountId: 'sh-live',
      attachedByName: 'Marie',
      type: 'savings',
    });
    // not a ghost: an archived-only echo is the designed left-the-space state (sync-a6): the row stays with the Archived pill
    await repo.upsert('account', 'feed-ghost', 'sh-ghost', {
      name: 'Ghost bank',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 700,
    });
    await repo.upsert('accountLink', 's-user', 'shlink-2', {
      feedSpaceId: 'feed-ghost',
      accountId: 'sh-ghost',
      attachedByName: 'test4',
      archived: 1,
    });
    // ghost: the mirror row is TOMBSTONED while a link echo lives
    await repo.upsert('account', 'feed-dead', 'sh-dead', {
      name: 'Dead bank',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 300,
    });
    await repo.remove('account', 'feed-dead', 'sh-dead');
    await repo.upsert('accountLink', 's-user', 'shlink-3', { feedSpaceId: 'feed-dead', accountId: 'sh-dead' });
    db.close();

    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        // all three feeds stay reachable so the engine's orphan sweep never races the assert: the filter must do the dropping
        'GET /me/spaces': () => ['s-user', 'feed-marie', 'feed-ghost', 'feed-dead'],
        'GET /me/feeds': () => [],
      },
    });

    // the badge shows /me/feeds answered and the entry flipped from optimistic "mine" to shared-with-me
    fireEvent.click(await screen.findByTestId('accounts-space-head-s-user', {}, { timeout: 5000 }));
    await screen.findByTestId('echo-shared-s-user-sh-live', {}, { timeout: 5000 });
    const liveEcho = screen.getByTestId('account-echo-s-user-sh-live');
    expect(screen.queryByTestId('accounts-shared')).toBeNull();
    expect((screen.getByTestId('account-echo-logo-sh-live') as HTMLImageElement).src).toContain('data:image/png');
    expect(screen.getByTestId('account-echo-s-user-sh-ghost')).toBeTruthy();
    expect(screen.getByTestId('echo-archived-s-user-sh-ghost')).toBeTruthy();
    expect(screen.getByTestId('echo-archived-hint-s-user-sh-ghost').textContent).toContain(
      'test4 no longer shares this account',
    );
    expect(screen.queryByTestId('echo-archived-hint-s-user-sh-live')).toBeNull();
    expect(screen.queryByTestId('account-echo-s-user-sh-dead')).toBeNull();
    expect(screen.queryByTestId('account-row-sh-ghost')).toBeNull();
    expect(screen.queryByTestId('account-row-sh-dead')).toBeNull();

    fireEvent.click(liveEcho);
    const sheet = await screen.findByTestId('shared-account-info');
    expect(sheet.textContent).toContain('NL11INGB0000000011');
    expect(sheet.textContent).toContain('Marie');
    expect(sheet.textContent).toMatch(/€\s?120/);
    expect(sheet.textContent).toContain('Saving Account'); // the SPACE's type (#152)
    expect(screen.queryByTestId('space-account-sheet-detach')).toBeNull();
    expect(screen.queryByTestId('attach-delete')).toBeNull();
    expect(screen.queryByTestId('acctedit-name')).toBeNull();
  }, 15_000);

  it('#314 r2: each space is its OWN collapsed card — the head face toggles it open, independently', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    // the boot chain must settle before this handle's writes (db.close trap)
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'ING Betaal',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    await repo.upsert('accountLink', 'demo_space', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1' });
    await repo.upsert('space', 's-beach', 's-beach', {
      name: 'Beach',
      kind: 'shared',
      createdByName: 'Bob',
      icon: 'umbrella-beach',
      currency: 'EUR',
      periodType: 'month',
      periodDay: 1,
    });
    await repo.upsert('account', 's-beach', 'acc-beach', {
      name: 'Beach wallet',
      type: 'cash',
      source: 'manual',
      currency: 'EUR',
      balanceCents: 1200, openingCents: 1200,
    });
    db.close();
    first.unmount();

    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space', {}, { timeout: 10_000 });
    expect(screen.getAllByText('Connected & imported')).toHaveLength(1);
    expect(screen.getAllByText('In your spaces')).toHaveLength(1);
    expect(screen.queryByText(/manual, space-scoped/)).toBeNull();
    const segmentCard = screen.getByTestId('accounts-spaces-segment');
    const demoCard = within(segmentCard).getByTestId('accounts-space-demo_space');
    const beachCard = within(segmentCard).getByTestId('accounts-space-s-beach');
    expect(demoCard.className).toContain('rounded-card');
    expect(beachCard.className).toContain('rounded-card');
    const demoHead = screen.getByTestId('accounts-space-head-demo_space');
    expect(demoHead.textContent).toContain('Demo');
    expect(demoHead.querySelector('.mdi')).toBeTruthy();
    const beachHead = screen.getByTestId('accounts-space-head-s-beach');
    expect(beachHead.querySelector('.mdi-umbrella-beach')).toBeTruthy();
    expect(screen.getByTestId('accounts-space-creator-s-beach').textContent).toContain('Bob');
    expect(screen.queryByTestId('accounts-space-creator-demo_space')).toBeNull();
    expect(screen.queryByTestId('account-row-acc-beach')).toBeNull();
    expect(screen.queryByTestId('account-echo-demo_space-feedacct-1')).toBeNull();
    fireEvent.click(beachHead);
    expect(await screen.findByTestId('account-row-acc-beach')).toBeTruthy();
    expect(screen.queryByTestId('account-echo-demo_space-feedacct-1')).toBeNull();
    fireEvent.click(demoHead);
    expect(await screen.findByTestId('account-echo-demo_space-feedacct-1')).toBeTruthy();
    fireEvent.click(beachHead);
    await waitFor(() => expect(screen.queryByTestId('account-row-acc-beach')).toBeNull());
  }, 20_000);

  it('adds a manual cash account via the space door (manual is space-scoped now)', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    fireEvent.click(screen.getByTestId('accounts-add'));
    // the global screen offers manual only as a door into the space; creation happens on the space screen
    fireEvent.click(await screen.findByTestId('chooser-manual-door'));
    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-cash'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Wallet' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '25,50' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    await waitFor(() => expect(screen.getByText('Wallet')).toBeTruthy());
  }, 15_000);

  it('nothing is a balance: a loan of which nothing is owed is added, one without a balance is not, and a balance is corrected to nothing', async () => {
    renderApp('/spaces/demo_space/accounts');
    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Kitchen loan' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    expect(await screen.findByText('Enter an amount first')).toBeTruthy();
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const loan = () => db.accounts.filter((a) => a.name === 'Kitchen loan').first();
    await waitFor(async () => expect((await loan())?.openingCents).toBe(0));

    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-cash'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Jar' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '12.50' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    fireEvent.click(await screen.findByText('Jar'));
    fireEvent.change(await screen.findByTestId('acctedit-balance'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    const jar = await db.accounts.filter((a) => a.name === 'Jar').first();
    expect(jar?.openingCents).toBe(1250);
    await waitFor(async () => expect(await shownBalance(db, jar!.id)).toBe(0));
    db.close();
  }, 25_000);

  it.each(['checking', 'savings', 'cash', 'brokerage', 'credit', 'mortgage', 'loan', 'funding'])(
    'a %s account corrected on the day it was added holds each balance typed, the last one standing, zero among them',
    async (kind) => {
      renderApp('/spaces/demo_space/accounts');
      fireEvent.click(await screen.findByTestId('space-accounts-add'));
      fireEvent.click(await screen.findByTestId('chooser-manual'));
      fireEvent.click(await screen.findByTestId(`chooser-accttype-${kind}`));
      fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Kept today' } });
      const field = screen.queryByTestId('chooser-acctform-balance');
      if (field) fireEvent.change(field, { target: { value: '500' } });
      fireEvent.click(screen.getByTestId('chooser-acctform-save'));

      const db = new MunniDB('munni_demo');
      const owes = ['credit', 'mortgage', 'loan'].includes(kind);
      for (const euros of [120, 0, 80]) {
        fireEvent.click(await screen.findByText('Kept today'));
        fireEvent.change(await screen.findByTestId('acctedit-balance'), { target: { value: String(euros) } });
        fireEvent.click(screen.getByTestId('acctedit-save'));
        const account = await db.accounts.filter((a) => a.name === 'Kept today').first();
        await waitFor(async () => expect(Math.abs((await shownBalance(db, account!.id))!)).toBe(euros * 100));
        expect((await shownBalance(db, account!.id))! < 0).toBe(owes && euros > 0);
        await waitFor(() => expect(screen.queryByTestId('acctedit-balance')).toBeNull());
      }
      db.close();
    },
    25_000,
  );

  it('a new account names the currency of its balance, and another currency picked keeps the typed balance as typed', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual-door'));
    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-cash'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Travel wallet' } });
    const balance = screen.getByTestId('chooser-acctform-balance') as HTMLInputElement;
    expect(balance.getAttribute('aria-label')).toBe('Initial balance (EUR)');
    fireEvent.change(balance, { target: { value: '0,125' } });
    expect(screen.getByTestId('decimals-chooser-acctform-balance').textContent).toBe('EUR has at most 2 decimals.');
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    // the field says why, and nothing asks for an amount that stands in it
    await waitFor(() => expect(screen.getByTestId('chooser-acctform-balance').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByTestId('decimals-chooser-acctform-balance')).toBeTruthy();
    expect(screen.queryByTestId('chooser-acctform-save-blocker')).toBeNull();
    fireEvent.change(balance, { target: { value: '25,50' } });
    fireEvent.click(screen.getByTestId('chooser-currency-USD'));
    expect(balance.value).toBe('25,50');
    expect(balance.getAttribute('aria-label')).toBe('Initial balance (USD)');
    expect(screen.getByTestId('switched-chooser-acctform-balance').textContent).toBe('The amount is now in USD.');
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect(await db.accounts.filter((a) => a.name === 'Travel wallet').first()).toMatchObject({ currency: 'USD', openingCents: 2550 });
    });
    db.close();
  }, 15_000);

  it('a minus typed in the balance of a new account counts: an overdrawn account is not stored as money in the bank', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual-door'));
    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-checking'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Overdrawn 205' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '-250' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    await waitFor(() => expect(screen.getByText('Overdrawn 205')).toBeTruthy());

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await db.accounts.filter((a) => a.name === 'Overdrawn 205').first())?.balanceCents).toBe(-25_000);
    });
    db.close();
  }, 15_000);

  it('a new account the device cannot store keeps the form open, says so and records no history line', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual-door'));
    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-cash'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Jar 7' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '40' } });
    const { Repo } = await import('@/db/repo');
    const upsert = Repo.prototype.upsert;
    const refused = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: InstanceType<typeof Repo>, ...args: Parameters<InstanceType<typeof Repo>['upsert']>) {
      if (args[0] === 'account' && (args[3] as { name?: string }).name === 'Jar 7') return Promise.reject(new Error('storage full'));
      return upsert.apply(this, args);
    } as InstanceType<typeof Repo>['upsert']);
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));

    expect(await screen.findByTestId('chooser-acctform-save-failed')).toBeTruthy();
    refused.mockRestore();
    expect(screen.getByTestId('chooser-acctform-name')).toBeTruthy();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    expect(await db.activities.filter((a) => a.kind === 'accountAdd' && a.detail === 'Jar 7').count()).toBe(0);
    db.close();
  }, 15_000);

  it('the side of zero a form states: the switch, or a minus typed in the field', () => {
    expect(statedBalance(25_000, false)).toBe(25_000);
    expect(statedBalance(25_000, true)).toBe(-25_000);
    expect(statedBalance(-25_000, false)).toBe(-25_000);
    expect(statedBalance(-25_000, true)).toBe(-25_000);
    expect(statedBalance(0, true)).toBe(0);
    expect(statedBalance(0, false)).toBe(0);
    expect(statedBalance(-1, false)).toBe(-1);
    expect(statedBalance(9_999_999_999_99, true)).toBe(-9_999_999_999_99);
  });

  it('a credit card account stores its balance as a liability, listed under its space', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual-door'));
    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-credit'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Visa' } });
    // #683: a card has a minimum by nature — its rhythms have no "Flexible"
    expect(screen.getByTestId('chooser-acctform-every-month')).toBeTruthy();
    expect(screen.queryByTestId('chooser-acctform-every-flexible')).toBeNull();
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    await screen.findByText('Visa');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const rows = await db.accounts.filter((a) => a.name === 'Visa').toArray();
      expect(rows[0]?.balanceCents).toBe(-10_000);
    });
    db.close();
  }, 15_000);

  it('the sign toggle stores an overpaid card POSITIVE; space rows edit in place', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual-door'));
    fireEvent.click(await screen.findByTestId('space-accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-credit'));
    fireEvent.change(screen.getByTestId('chooser-acctform-name'), { target: { value: 'Amex' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-pos'));
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    let id = '';
    await waitFor(async () => {
      const rows = await db.accounts.filter((a) => a.name === 'Amex').toArray();
      expect(rows[0]?.balanceCents).toBe(10_000);
      id = rows[0]?.id ?? '';
    }, { timeout: 5000 });

    // #206: a manual row opens the edit sheet directly (feed rows keep the info sheet)
    fireEvent.click(await screen.findByTestId(`space-account-${id}`));
    expect(screen.queryByTestId('space-account-info')).toBeNull();
    fireEvent.change(await screen.findByTestId('acctedit-name'), { target: { value: 'Amex Gold' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    await waitFor(async () => {
      const rows = await db.accounts.filter((a) => a.name === 'Amex Gold').toArray();
      expect(rows).toHaveLength(1);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('renames and deletes an account from the edit sheet', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    fireEvent.click(screen.getByTestId('account-row-demo_save'));
    const nameInput = await screen.findByTestId('acctedit-name');
    fireEvent.change(nameInput, { target: { value: 'Rainy day' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    await waitFor(() => expect(screen.getByTestId('account-row-demo_save').textContent).toContain('Rainy day'));

    fireEvent.click(screen.getByTestId('account-row-demo_save'));
    fireEvent.click(await screen.findByTestId('acctedit-delete'));
    fireEvent.click(await screen.findByTestId('acctedit-remove-confirm'));
    await waitFor(() => expect(screen.queryByTestId('account-row-demo_save')).toBeNull());
  });

  it('#176: an Enable Banking-fetched account says so — never "GoCardless"', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('eb-label'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'eb-acc', {
      name: 'ASN via EB',
      type: 'checking',
      source: 'connector',
      provider: 'enablebanking',
      currency: 'EUR',
      balanceCents: 0,
      iban: 'NL51ASNB8812345678',
      bankId: 'ASN Bank|NL',
    });
    db.close();

    fireEvent.click(await screen.findByTestId('account-row-eb-acc'));
    await waitFor(() => expect(screen.getByTestId('acctedit-source').textContent).toContain('Enable Banking'));
    expect(screen.getByTestId('acctedit-source').textContent).not.toContain('GoCardless');
  }, 15_000);

  it('#780: a bank loan shows the terms its bank filled in and says that a typed one stays', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('bank-loan'), { trackOutbox: false });
    const terms = { interestPctYear: 7.4, originalCents: 500_000, paymentCents: 12_345, paymentDay: 24 };
    const loan = { name: 'ING loan', type: 'loan' as const, source: 'connector' as const, currency: 'EUR', balanceCents: -450_000 };
    await repo.upsert('account', 'demo_space', 'bank-loan', { ...loan, ...terms, paymentEvery: 'month', bankTerms: terms });
    db.close();

    fireEvent.click(await screen.findByTestId('account-row-bank-loan'));
    expect((await screen.findByTestId('acctedit-bank-terms')).textContent).toContain('What you change yourself stays');
    const shown = (id: string) => (screen.getByTestId(id) as HTMLInputElement).value;
    expect([shown('acctedit-apr'), shown('acctedit-original'), shown('acctedit-payment'), shown('acctedit-payday')]).toEqual(['7.4', '5000.00', '123.45', '24']);
  }, 15_000);

  it('in Dutch, the balance and the terms of an account opened for a change have a decimal comma', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('nl-loan'), { trackOutbox: false });
    const terms = { interestPctYear: 7.4, originalCents: 500_000, paymentCents: 12_345, paymentDay: 24 };
    await repo.upsert('account', 'demo_space', 'nl-loan', { name: 'Made-up loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -812_500, openingCents: -812_500, balanceAsOf: '2026-03-09', ...terms, paymentEvery: 'month' });
    db.close();
    localStorage.setItem('munni_lang', 'nl');
    act(() => settingsArrived());

    fireEvent.click(await screen.findByTestId('account-row-nl-loan'));
    const shown = (id: string) => (screen.getByTestId(id) as HTMLInputElement).value;
    await waitFor(() => expect(shown('acctedit-balance')).toBe('8125,00'));
    expect([shown('acctedit-original'), shown('acctedit-payment')]).toEqual(['5000,00', '123,45']);
    expect(shown('acctedit-apr')).toBe('7,4');
    expect((screen.getByTestId('acctedit-apr') as HTMLInputElement).placeholder).toBe('0,0');
    expect(screen.getByTestId('acctedit-balance-asof').textContent).toBe('Saldo per 9 mrt 2026');
    // figures under each other in one sheet are written in one typeface and size
    const type = (id: string) => [...screen.getByTestId(id).classList].filter((name) => /^(font-|text-\[)/.test(name));
    for (const id of ['acctedit-balance', 'acctedit-original', 'acctedit-apr', 'acctedit-payment']) expect(type(id), id).toEqual(['font-mono', 'text-[14px]']);
  }, 15_000);

  it('a typed amount that reads as no number stops the save: nothing stored is cleared by a slip of the finger', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('slip-loan'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'slip-loan', {
      name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -450_000, openingCents: -450_000,
      interestPctYear: 7.4, originalCents: 500_000, paymentCents: 12_345, paymentEvery: 'month', paymentDay: 24,
    });

    fireEvent.click(await screen.findByTestId('account-row-slip-loan'));
    fireEvent.change(await screen.findByTestId('acctedit-payment'), { target: { value: '1,2,3' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));

    expect((await screen.findByTestId('unreadable-acctedit-payment')).textContent).toBe("This can't be read as an amount.");
    expect(screen.queryByTestId('acctedit-save-blocker')).toBeNull();
    expect(screen.getByTestId('acctedit-payment').getAttribute('aria-invalid')).toBe('true');
    expect(await db.accounts.get('slip-loan')).toMatchObject({ paymentCents: 12_345, paymentEvery: 'month', paymentDay: 24 });

    // the same for the rate and for the balance; a field left empty is still the way to clear one
    fireEvent.change(screen.getByTestId('acctedit-payment'), { target: { value: '150' } });
    fireEvent.change(screen.getByTestId('acctedit-apr'), { target: { value: '7,4,1' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    expect(screen.getByTestId('acctedit-apr').getAttribute('aria-invalid')).toBe('true');
    expect((await db.accounts.get('slip-loan'))?.interestPctYear).toBe(7.4);

    fireEvent.change(screen.getByTestId('acctedit-apr'), { target: { value: '' } });
    fireEvent.change(screen.getByTestId('acctedit-balance'), { target: { value: '4500 or so' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    expect(screen.getByTestId('acctedit-balance').getAttribute('aria-invalid')).toBe('true');
    expect((await shownBalance(db, 'slip-loan'))).toBe(-450_000);

    fireEvent.change(screen.getByTestId('acctedit-balance'), { target: { value: '4400' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    await waitFor(async () => {
      const saved = await db.accounts.get('slip-loan');
      expect(saved).toMatchObject({ paymentCents: 15_000 });
      expect(await shownBalance(db, 'slip-loan')).toBe(-440_000);
      expect(saved?.interestPctYear ?? null).toBeNull();
    });
    db.close();

    // a rate that was cleared comes back as an empty field, not as the word for nothing (once the list holds the save)
    await waitFor(() => expect(screen.getByTestId('account-row-slip-loan').textContent).toMatch(/4[.,]400/), { timeout: 5000 });
    fireEvent.click(await screen.findByTestId('account-row-slip-loan'));
    expect(((await screen.findByTestId('acctedit-apr')) as HTMLInputElement).value).toBe('');
  }, 20_000);

  it('#780: a fetched loan says its terms in its own sheet on All accounts; an account without any shows no such group', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('feed-loan'), { trackOutbox: false });
    const terms = { interestPctYear: 7.4, originalCents: 500_000, paymentCents: 12_345, paymentDay: 24 };
    await repo.upsert('account', 'feed-9', 'feed-loan', {
      name: 'Loan 12345', type: 'loan', partyType: 'loan', source: 'connector', provider: 'ing-nl', currency: 'EUR', balanceCents: -450_000, ...terms, paymentEvery: 'month', bankTerms: terms,
    });
    await repo.upsert('accountLink', 'demo_space', 'link-loan', { feedSpaceId: 'feed-9', accountId: 'feed-loan', type: 'loan' });
    await repo.upsert('account', 'feed-9', 'feed-plain', { name: 'Everyday', type: 'checking', source: 'connector', provider: 'ing-nl', currency: 'EUR', balanceCents: 100 });
    await repo.upsert('accountLink', 'demo_space', 'link-plain', { feedSpaceId: 'feed-9', accountId: 'feed-plain', type: 'checking' });
    db.close();
    first.unmount();

    const second = renderApp('/accounts');
    fireEvent.click(await screen.findByTestId('account-row-feed-loan'));
    const said = (key: string) => screen.getByTestId(`attach-loan-${key}`).textContent;
    await screen.findByTestId('attach-loan');
    expect([said('original'), said('interest'), said('payment'), said('day')]).toEqual([
      'Original amount€5,000.00',
      'Interest7.4% / year',
      'Payment amount€123.45 / month',
      'Due day24',
    ]);
    second.unmount();

    renderApp('/accounts');
    fireEvent.click(await screen.findByTestId('account-row-feed-plain'));
    await screen.findByTestId('attach-newest-tx');
    expect(screen.queryByTestId('attach-loan')).toBeNull();
  }, 20_000);

  it('a loan kept in yen, euro or dinar is edited in that currency own decimals', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('loancur'), { trackOutbox: false });
    const cases = [
      { currency: 'JPY', shown: '1234', typed: '2,500' },
      { currency: 'EUR', shown: '12.34', typed: '25,00' },
      { currency: 'KWD', shown: '1.234', typed: '2,5' },
    ];
    for (const { currency } of cases) {
      await repo.upsert('account', 'demo_space', `loan-${currency}`, {
        name: `Loan ${currency}`, type: 'loan', source: 'manual', currency, balanceCents: 0,
        originalCents: 1234, paymentCents: 1234, paymentEvery: 'month',
      });
    }
    for (const { currency, shown, typed } of cases) {
      cleanup();
      renderApp('/accounts');
      await openDemoCluster();
      fireEvent.click(await screen.findByTestId(`account-row-loan-${currency}`, {}, { timeout: 10_000 }));
      await screen.findByTestId('acctedit-name');
      expect((screen.getByTestId('acctedit-original') as HTMLInputElement).value, currency).toBe(shown);
      expect((screen.getByTestId('acctedit-payment') as HTMLInputElement).value, currency).toBe(shown);
      expect(screen.getByTestId('acctedit-original').getAttribute('aria-label')).toBe(`Original amount (${currency})`);
      expect(screen.getByTestId('currency-of-acctedit-payment').textContent).toBe(currency);
      fireEvent.change(screen.getByTestId('acctedit-payment'), { target: { value: typed } });
      fireEvent.click(screen.getByTestId('acctedit-save'));
      await waitFor(async () => expect((await db.accounts.get(`loan-${currency}`))?.paymentCents, currency).toBe(2500), { timeout: 5000 });
    }

    // a fraction the currency cannot hold is shown as invalid and saves nothing: the stored amount is never cleared or rounded
    cleanup();
    renderApp('/accounts');
    await openDemoCluster();
    fireEvent.click(await screen.findByTestId('account-row-loan-JPY', {}, { timeout: 10_000 }));
    await screen.findByTestId('acctedit-name');
    fireEvent.change(screen.getByTestId('acctedit-original'), { target: { value: '12,5' } });
    expect(screen.getByTestId('decimals-acctedit-original').textContent).toBe('JPY has no decimals.');
    fireEvent.change(screen.getByTestId('acctedit-name'), { target: { value: 'Loan in yen' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    await waitFor(() => expect(screen.getByTestId('acctedit-original').getAttribute('aria-invalid')).toBe('true'));
    expect(await db.accounts.get('loan-JPY')).toMatchObject({ name: 'Loan JPY', originalCents: 1234 });
    db.close();
  }, 40_000);

  it('#445: an account whose connection is gone says so and offers the way back to the party', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('uncovered'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'gone-acc', {
      name: 'ING via EB',
      type: 'checking',
      source: 'connector',
      provider: 'enablebanking',
      connectionId: 'conn-gone',
      lastSyncedAt: '2026-09-30T08:00:00Z',
      currency: 'EUR',
      balanceCents: 0,
      iban: 'NL20INGB0001234567',
    });
    db.close();

    fireEvent.click(await screen.findByTestId('account-row-gone-acc'));
    const note = await screen.findByTestId('acctedit-uncovered');
    expect(note.textContent).toContain('Not fetched any more');
    expect(note.textContent).toContain('Enable Banking');
    fireEvent.click(screen.getByTestId('acctedit-reconnect'));
    const row = await screen.findByTestId('conn-uncovered-gone-acc', {}, { timeout: 5000 });
    await waitFor(() => expect(row.dataset.flash).toBe('1'), { timeout: 3000 });
    expect(screen.getByTestId('screen-accounts')).toBeTruthy();
  }, 15_000);

  it('#546: the cash wallet stands among the space\'s accounts — deletable, a balance edit leaves an adjustment row', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    fireEvent.click(await screen.findByTestId('account-row-defaultacct_cash_demo_space'));
    await screen.findByTestId('acctedit-name');
    expect(screen.getByTestId('acctedit-delete')).toBeTruthy();

    fireEvent.change(screen.getByTestId('acctedit-balance'), { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await shownBalance(db, 'defaultacct_cash_demo_space'))).toBe(2500);
      const adjustment = await db.transactions
        .filter((t) => t.accountId === 'defaultacct_cash_demo_space' && t.catId === 'balanceAdjustment')
        .first();
      expect(adjustment).toMatchObject({ amountCents: 2500, adjustment: 1, needsReview: 0 });
      const line = await db.activities.filter((a) => a.kind === 'balanceAdjust').first();
      expect(line).toMatchObject({ fromCents: 0, amountCents: 2500 });
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('a balance edit the device cannot store keeps the sheet open, says so and leaves no adjustment row', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    fireEvent.click(await screen.findByTestId('account-row-defaultacct_cash_demo_space'));
    await screen.findByTestId('acctedit-name');

    const mend = refuseWrites('transaction');
    fireEvent.change(screen.getByTestId('acctedit-balance'), { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));

    expect(await screen.findByTestId('acctedit-save-failed')).toBeTruthy();
    expect((screen.getByTestId('acctedit-balance') as HTMLInputElement).value).toBe('25');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const adjustments = () => db.transactions.filter((t) => t.accountId === 'defaultacct_cash_demo_space' && t.catId === 'balanceAdjustment').count();
    expect(await adjustments()).toBe(0);
    await mend();
    fireEvent.click(screen.getByTestId('acctedit-save'));
    await waitFor(() => expect(screen.queryByTestId('acctedit-save-failed')).toBeNull());
    await waitFor(async () => expect(await adjustments()).toBe(1));
    db.close();
  }, 15_000);

  it('an account the device cannot remove stays, and so does the question about it, which says so', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    fireEvent.click(await screen.findByTestId('account-row-defaultacct_cash_demo_space'));
    fireEvent.click(await screen.findByTestId('acctedit-delete'));
    const mend = refuseWrites('account');
    fireEvent.click(await screen.findByTestId('acctedit-remove-confirm'));
    expect((await screen.findByTestId('acctedit-remove-error')).textContent).toBe('Not saved: nothing was changed. Try again.');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    expect(await db.activities.filter((a) => a.kind === 'accountRemove').count()).toBe(0);
    await mend();
    fireEvent.click(screen.getByTestId('acctedit-remove-confirm'));
    await waitFor(async () => expect((await db.accounts.get('defaultacct_cash_demo_space'))?.deleted).toBe(1));
    db.close();
  }, 15_000);

  it('#179: a pending add-account intent opens the chooser on arrival', async () => {
    const { setSpaceAddAccountIntent } = await import('@/features/spaces/spaceAccountsHandoff');
    setSpaceAddAccountIntent();
    renderApp('/spaces/demo_space/accounts');
    await screen.findByTestId('screen-space-accounts');
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    expect(await screen.findByTestId('chooser-accttype-cash')).toBeTruthy();
  }, 15_000);

  it('imports a CAMT.053 file: preview, run, result, new account appears', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    const file = new File([CAMT_FIXTURE], 'statement.xml', { type: 'text/xml' });
    Object.defineProperty(input, 'files', { value: [file] });
    fireEvent.change(input);

    const preview = await screen.findByTestId('import-preview');
    expect(preview.textContent).toContain('NL69INGB0123456789');
    expect(preview.textContent).toContain('2 transactions');

    fireEvent.click(screen.getByTestId('import-run'));
    const result = await screen.findByTestId('import-result');
    expect(result.textContent).toContain('Imported 2 transactions, skipped 0 duplicates');
    fireEvent.click(screen.getByTestId('import-close'));
    await waitFor(() => expect(screen.getByText('NL69INGB0123456789')).toBeTruthy());
  });

  it('a statement for an account a party already feeds asks first — unticked with the reason, the live feed never replaced (user rule 2026-10-05)', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('fed'), { trackOutbox: false });
    await repo.upsert('account', 'feed-fed', 'feedacct-fed', {
      name: 'Betaal (live)', type: 'checking', source: 'connector', provider: 'enablebanking', currency: 'EUR',
      balanceCents: 5000, iban: 'NL69INGB0123456789', lastSyncedAt: new Date().toISOString(), dataThroughDate: '2026-06-07',
    });
    db.close();
    first.unmount();

    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([CAMT_FIXTURE], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    await screen.findByTestId('import-preview');
    expect(screen.getByTestId('import-fed-0').textContent).toContain('Already fed by');
    expect((screen.getByTestId('import-select-0') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('import-run'));
    expect(await screen.findByTestId('import-select-blocker')).toBeTruthy();
    fireEvent.click(screen.getByTestId('import-select-0'));
    fireEvent.click(screen.getByTestId('import-run'));
    expect((await screen.findByTestId('import-result')).textContent).toContain('Imported 2 transactions');
    const verify = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await verify.accounts.get('feedacct-fed');
      expect(row?.source).toBe('connector');
      expect(row?.provider).toBe('enablebanking');
    });
    verify.close();
  }, 20_000);

  it('a statement for an account kept by hand: its closing balance is what the account shows, and the history says from what to what', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { parseCamt053 } = await import('@/lib/camt053/parse');
    const [stmt] = parseCamt053(CAMT_FIXTURE);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('hand'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'acct-hand', {
      name: 'Kept by hand', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 1_000, openingDate: '2026-01-01', iban: stmt.iban,
    });
    db.close();
    first.unmount();

    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([CAMT_FIXTURE], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    await screen.findByTestId('import-preview');
    fireEvent.click(screen.getByTestId('import-run'));
    expect((await screen.findByTestId('import-result')).textContent).toContain('Imported 2 transactions');
    const verify = new MunniDB('munni_demo');
    expect(await shownBalance(verify, 'acct-hand')).toBe(stmt.closingBalanceCents);
    await waitFor(async () => {
      const line = (await verify.activities.toArray()).find((row) => row.kind === 'balanceAdjust');
      expect(line).toMatchObject({ detail: 'Kept by hand', amountCents: stmt.closingBalanceCents });
    });
    verify.close();
  }, 20_000);

  it('rejects a non-CAMT file with the error banner', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File(['<html>nope</html>'], 'x.xml')] });
    fireEvent.change(input);
    expect(await screen.findByTestId('import-error')).toBeTruthy();
  });

  it('#299: a two-account CAMT previews checkboxes; unchecking one imports only the other', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([TWO_ACCOUNT_CAMT], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);

    await screen.findByTestId('import-preview');
    expect((screen.getByTestId('import-select-0') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId('import-select-1') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('import-run').textContent).toContain('Import 2 of 2 accounts');

    fireEvent.click(screen.getByTestId('import-select-1'));
    expect((screen.getByTestId('import-select-1') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('import-run').textContent).toContain('Import 1 of 2 accounts');

    fireEvent.click(screen.getByTestId('import-run'));
    const result = await screen.findByTestId('import-result');
    expect(result.textContent).toContain('Imported 2 transactions, skipped 0 duplicates');

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const accounts = await db.accounts.toArray();
      expect(accounts.some((a) => a.iban === 'NL11TEST0000000011')).toBe(true);
      expect(accounts.some((a) => a.iban === 'NL22TEST0000000022')).toBe(false);
      const txs = await db.transactions.toArray();
      expect(txs.filter((t) => t.merchant === 'Statement Shop A')).toHaveLength(1);
      expect(txs.filter((t) => t.merchant === 'Bakkerij Bos')).toHaveLength(0);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#299: zero checked accounts blocks with the note until a pick returns', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([TWO_ACCOUNT_CAMT], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    await screen.findByTestId('import-preview');

    fireEvent.click(screen.getByTestId('import-select-0'));
    fireEvent.click(screen.getByTestId('import-select-1'));
    expect(screen.getByTestId('import-run').textContent).toContain('Import 0 of 2 accounts');
    fireEvent.click(screen.getByTestId('import-run'));
    expect(await screen.findByTestId('import-select-blocker')).toBeTruthy();
    expect(screen.queryByTestId('import-result')).toBeNull();

    fireEvent.click(screen.getByTestId('import-select-0'));
    await waitFor(() => expect(screen.queryByTestId('import-select-blocker')).toBeNull());
    fireEvent.click(screen.getByTestId('import-run'));
    await screen.findByTestId('import-result');
  }, 15_000);

  it('#300: a big import narrates a live "about X left" estimate', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    const big = camtDoc(
      camtStmt(
        'NL33TEST0000000033',
        Array.from({ length: 320 }, (_, i) => camtEntry(`BIG-${i}`, `Bulk ${i}`)).join(''),
      ),
    );
    Object.defineProperty(input, 'files', { value: [new File([big], 'big.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    await screen.findByTestId('import-preview');

    // a stubbed clock advances 40ms per reading so the honesty gates (>=2s elapsed, >=1s window) pass without real sleeps
    const t0 = Date.now();
    let tick = 0;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => t0 + (tick += 40));
    try {
      fireEvent.click(screen.getByTestId('import-run'));
      const eta = await screen.findByTestId('import-eta', {}, { timeout: 10_000 });
      expect(eta.textContent).toMatch(/about .+ left/);
      // generous timeout: 320 rows under full-suite coverage load run slow (~4 s alone)
      await screen.findByTestId('import-result', {}, { timeout: 75_000 });
    } finally {
      nowSpy.mockRestore();
    }
    expect(screen.queryByTestId('import-eta')).toBeNull();
  }, 100_000);

  it('#226 r2: the ING row carries its download route and a real logo image', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    expect(screen.queryByTestId('accounts-import')).toBeNull();
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-import'));
    const row = await screen.findByTestId('import-bank-ing');
    expect(row.textContent).toContain('semicolon separated');
    const logo = row.querySelector('img');
    expect(logo?.getAttribute('src') ?? '').toMatch(/ing\.svg|^data:image/);
    expect(screen.getByTestId('import-bank-asn').textContent).toContain('CAMT.053 (XML)');
    expect(screen.getByTestId('import-bank-paypal').textContent).toContain('paypal.com');
  });

  it('#226 r2: picking ING then uploading a PayPal CSV asks before importing', async () => {
    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-import'));
    fireEvent.click(await screen.findByTestId('import-bank-ing'));
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    const uploadPaypal = () => {
      Object.defineProperty(input, 'files', {
        value: [new File([PAYPAL_CSV], 'Download.CSV', { type: 'text/csv' })],
        configurable: true, // re-defined on the re-upload below
      });
      fireEvent.change(input);
    };
    uploadPaypal();

    const sheet = await screen.findByTestId('import-mismatch-sheet');
    expect(sheet.textContent).toContain('ING');
    expect(sheet.textContent).toContain('PayPal CSV');
    expect(screen.queryByTestId('import-preview')).toBeNull();

    fireEvent.click(screen.getByTestId('import-mismatch-cancel'));
    await waitFor(() => expect(screen.queryByTestId('import-mismatch-sheet')).toBeNull());
    expect(screen.queryByTestId('import-preview')).toBeNull();

    fireEvent.click(screen.getByTestId('import-bank-ing'));
    uploadPaypal();
    fireEvent.click(await screen.findByTestId('import-mismatch-continue'));
    const preview = await screen.findByTestId('import-preview');
    expect(preview.textContent).toContain('PAYPALMEEXAMPLECOM');
  });

  it('#295: leftover accounts of a DELETED space render nowhere — no false feed rows', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    // debris shape: the space died, its default pot stayed live; with no live space row
    // it read as a feed account with a false "not attached" badge
    await repo.upsert('space', 'dead-space', 'dead-space', {
      name: 'Old space',
      kind: 'personal',
      currency: 'EUR',
      periodType: 'month',
      periodDay: 1,
    });
    await repo.upsert('account', 'dead-space', 'debris-1', {
      name: 'Checking account',
      type: 'checking',
      source: 'manual',
      currency: 'EUR',
      balanceCents: 0, openingCents: 0,
      defaultFor: 'transfer',
    });
    await repo.remove('space', 'dead-space', 'dead-space');
    db.close();
    first.unmount();

    renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    expect(screen.queryByTestId('account-row-debris-1')).toBeNull();
    expect(screen.queryByTestId('account-unattached-debris-1')).toBeNull();
    expect(screen.queryByTestId('accounts-space-dead-space')).toBeNull();
  }, 15_000);

  it('#227 r3: the echo-jump flash waits for the scroll to settle, then pulses and fades', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'ING Betaal',
      type: 'checking',
      source: 'connector',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    await repo.upsert('accountLink', 'demo_space', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1' });
    db.close();
    first.unmount();

    renderApp('/accounts');
    fireEvent.click(await screen.findByTestId('accounts-space-head-demo_space'));
    fireEvent.click(await screen.findByTestId('account-echo-demo_space-feedacct-1'));
    const target = document.getElementById('acct-row-feedacct-1')!;
    // the pulse holds until the scroll settles; starting with the scroll it was half gone on arrival
    expect(target.getAttribute('data-flash')).toBeNull();
    fireEvent.click(screen.getByTestId('account-echo-demo_space-feedacct-1'));
    // happy-dom has no layout or smooth scroll: the rect never moves, so the stability fallback reads "settled"
    await waitFor(() => expect(target.getAttribute('data-flash')).toBe('1'), { timeout: 3000 });
    await waitFor(() => expect(target.getAttribute('data-flash')).toBeNull(), { timeout: 4000 });
  }, 15_000);

  it('#269: a PLAIN manual balance edit warns with the delta and mints the adjustment row', async () => {
    renderApp('/accounts');
    await openDemoCluster();
    // demo_save is an ordinary manual account (no defaultFor)
    fireEvent.click(screen.getByTestId('account-row-demo_save'));
    await screen.findByTestId('acctedit-balance');
    expect(screen.queryByTestId('acctedit-adjust-note')).toBeNull();
    fireEvent.change(screen.getByTestId('acctedit-balance'), { target: { value: '8200' } });
    expect((await screen.findByTestId('acctedit-adjust-note')).textContent).toContain('+€50.00');
    fireEvent.click(screen.getByTestId('acctedit-save'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await shownBalance(db, 'demo_save'))).toBe(820_000);
      const adjustment = await db.transactions
        .filter((t) => t.accountId === 'demo_save' && t.catId === 'balanceAdjustment')
        .first();
      expect(adjustment).toMatchObject({ amountCents: 5000, adjustment: 1, needsReview: 0 });
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#278: the unattached import result names the space the attach button targets', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { feedSpaceId } = await import('@/domain/feedIds');
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        // the fixture's feed must stay reachable or the engine purges it
        'GET /me/spaces': () => ['s-user', feedSpaceId('NL69INGB0123456789')],
        'GET /me/feeds': () => [],
        'POST /feeds': () => ({ feedSpaceId: feedSpaceId('NL69INGB0123456789'), owned: true }),
      },
    });
    await screen.findByTestId('screen-accounts');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([CAMT_FIXTURE], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    fireEvent.click(await screen.findByTestId('import-run'));

    await screen.findByTestId('import-result', {}, { timeout: 10_000 });
    expect(await screen.findByTestId('import-unattached-note')).toBeTruthy();
    expect(screen.getByTestId('import-attach-target').textContent).toContain('"Personal"');
  }, 20_000);

  it('#238: a file for the bank-connected account the space shows says it was kept beside it — no attach door', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { accountLinkId, canonicalAccountId, feedSpaceId } = await import('@/domain/feedIds');
    const iban = 'NL69INGB0123456789';
    const feed = feedSpaceId(iban);
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', feed, canonicalAccountId(iban), {
      name: 'ING Betaal', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 5000, iban,
    });
    await repo.upsert('accountLink', 's-user', accountLinkId('s-user', feed), { feedSpaceId: feed, accountId: canonicalAccountId(iban), historyFrom: '2026-01-01' });
    db.close();

    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', feed],
        'GET /me/feeds': () => [{ feedSpaceId: feed }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: feed, accountId: canonicalAccountId(iban), historyFrom: '2026-01-01', type: 'checking' }],
        'POST /feeds': () => ({ feedSpaceId: feed, owned: true }),
      },
    });
    await screen.findByTestId('screen-accounts');
    // the preview decides its ticks from the accounts the screen knows when the file is picked
    await screen.findAllByText('ING Betaal');
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([CAMT_FIXTURE], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    // a statement for a bank-fed account starts unticked: the person opts in
    const tick = (await screen.findByTestId('import-select-0')) as HTMLInputElement;
    expect(tick.checked).toBe(false);
    fireEvent.click(tick);
    await waitFor(() => expect(tick.checked).toBe(true));
    fireEvent.click(screen.getByTestId('import-run'));

    await screen.findByTestId('import-result', {}, { timeout: 10_000 });
    expect((await screen.findByTestId('import-beside-note')).textContent).toContain('ING Betaal');
    expect(screen.queryByTestId('import-unattached-note')).toBeNull();
  }, 20_000);

  it('#279: deleting a global account sweeps member-space overlays and legacy own rows', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { txMetaId } = await import('@/domain/feedIds');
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
    // the feed's raw row + this space's OVERLAY for it: purgeSpace is feed-keyed,
    // so the overlay used to survive as invisible junk
    await repo.upsert('transaction', 'feed-1', 'rawtx-1', {
      accountId: 'feedacct-1',
      date: '2026-06-10',
      amountCents: -1200,
      currency: 'EUR',
      merchant: 'SHELL',
    });
    const metaId = txMetaId('s-user', 'rawtx-1');
    await repo.upsert('txMeta', 's-user', metaId, { txId: 'rawtx-1', needsReview: 0, catId: 'groceries' });
    // a legacy merged-import leftover: the space's OWN row on the deleted account kept rendering with a dangling account
    await repo.upsert('transaction', 's-user', 'legacy-1', {
      accountId: 'feedacct-1',
      date: '2026-05-01',
      amountCents: -700,
      currency: 'EUR',
      merchant: 'OLD PATH',
    });
    await repo.upsert('accountLink', 's-user', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1' });
    db.close();

    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', 'feed-1'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'GET /spaces/s-user/accounts': () => [{ id: 'srv-1', feedSpaceId: 'feed-1', accountId: 'feedacct-1' }],
        'DELETE /me/feeds/feed-1': () => ({ erased: true }),
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1'));
    fireEvent.click(await screen.findByTestId('attach-delete'));
    fireEvent.click(await screen.findByTestId('attach-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId('account-row-feedacct-1')).toBeNull(), { timeout: 5000 });

    const check = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      expect((await check.txMeta.get(metaId))?.deleted).toBe(1);
      expect((await check.transactions.get('legacy-1'))?.deleted).toBe(1);
    }, { timeout: 5000 });
    check.close();
  }, 20_000);
});

describe('reconcile suggestion (master plan: linked is the truth)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('offers a reconcile pass on a mixed-source account, reviews, and deletes judged imports', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('rec-ui'), { trackOutbox: false });
    const raw = { accountId: 'demo_main', currency: 'EUR', txType: 'expense' as const, needsReview: 0 as const };
    await repo.upsert('transaction', 'demo_space', 'RL1', { ...raw, date: '2026-06-01', amountCents: -5000, merchant: 'EDGE', importRef: 'REF-EDGE' });
    await repo.upsert('transaction', 'demo_space', 'RL2', { ...raw, date: '2026-06-10', amountCents: -1200, merchant: 'SHELL', importRef: 'REF-B' });
    await repo.upsert('transaction', 'demo_space', 'RL3', { ...raw, date: '2026-06-20', amountCents: -300, merchant: 'END', importRef: 'REF-END' });
    await repo.upsert('transaction', 'demo_space', 'RI1', { ...raw, date: '2026-06-10', amountCents: -1200, merchant: 'Shell station', importRef: 'ing:u:1' });
    await repo.upsert('transaction', 'demo_space', 'RI2', { ...raw, date: '2026-06-12', amountCents: -999, merchant: 'GHOST', importRef: 'ing:u:2' });
    await repo.upsert('transaction', 'demo_space', 'RI3', { ...raw, date: '2023-01-05', amountCents: -700, merchant: 'OLD', importRef: 'ing:u:3' });
    db.close();
    first.unmount();

    renderApp('/accounts');
    fireEvent.click(await screen.findByTestId('account-reconcile-demo_main', {}, { timeout: 5000 }));

    fireEvent.click(await screen.findByTestId('reconcile-ask-go', {}, { timeout: 5000 }));
    await screen.findByTestId('reconcile-review', {}, { timeout: 5000 });
    expect(screen.queryByTestId('reconcile-match-RI1')).toBeNull();
    fireEvent.click(screen.getByTestId('reconcile-matches-toggle'));
    expect(await screen.findByTestId('reconcile-match-RI1')).toBeTruthy();
    expect((screen.getByTestId('reconcile-migrate-RI1') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('reconcile-mismatch-RI2').textContent).toContain('GHOST');
    expect(screen.getByTestId('reconcile-kept').textContent).toContain('1');

    fireEvent.click(screen.getByTestId('reconcile-confirm'));
    await screen.findByTestId('reconcile-done', {}, { timeout: 5000 });

    const check = new MunniDB('munni_demo');
    expect((await check.transactions.get('RI1'))?.deleted).toBe(1);
    expect((await check.transactions.get('RI2'))?.deleted).toBe(1);
    expect((await check.transactions.get('RI3'))?.deleted).toBe(0);
    check.close();
  }, 20_000);

  it('#238: an account kept apart on purpose is offered for no merge and says so; a bank’s older file history asks no reconcile', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    const raw = { currency: 'EUR', needsReview: 1 as const, amountCents: -700, merchant: 'X' };
    for (const [feed, n, iban] of [['feed-1', 1, 'NL00TEST0000000001'], ['feed-2', 2, 'NL00TEST0000000002']] as const) {
      const account = { type: 'checking' as const, currency: 'EUR', balanceCents: 0, iban };
      await repo.upsert('account', feed, `bank-${n}`, { ...account, name: `Bank ${n}`, source: 'connector' });
      await repo.upsert('account', feed, `file-${n}`, { ...account, name: `Export ${n}`, source: 'camt053', ...(n === 1 ? { keptApart: 1 as const } : {}) });
      await repo.upsert('transaction', feed, `B${n}`, { ...raw, accountId: `bank-${n}`, date: '2026-06-01', importRef: `REF-${n}` });
      await repo.upsert('transaction', feed, `F${n}`, { ...raw, accountId: `file-${n}`, date: '2025-06-01', importRef: `ing:x:${n}` });
    }
    // the older history a file added to the bank's own account lies before its first row
    await repo.upsert('account', 'feed-3', 'bank-3', { type: 'checking', currency: 'EUR', balanceCents: 0, iban: 'NL00TEST0000000003', name: 'Bank 3', source: 'connector' });
    await repo.upsert('transaction', 'feed-3', 'B3', { ...raw, accountId: 'bank-3', date: '2026-06-01', importRef: 'REF-3' });
    await repo.upsert('transaction', 'feed-3', 'O3', { ...raw, accountId: 'bank-3', date: '2026-05-01', importRef: 'ing:y:1', importBatchId: 'batch-3' });
    db.close();

    const feeds = ['feed-1', 'feed-2', 'feed-3'];
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', ...feeds],
        'GET /me/feeds': () => feeds.map((feedSpaceId) => ({ feedSpaceId })),
      },
    });
    await screen.findByTestId('account-merge-offer-file-2', {}, { timeout: 5000 });
    expect(screen.queryByTestId('account-merge-offer-file-1')).toBeNull();
    expect(screen.queryByTestId('account-reconcile-bank-3')).toBeNull();

    fireEvent.click(screen.getByTestId('account-row-file-1'));
    expect((await screen.findByTestId('attach-kept-apart')).textContent).toContain('Kept apart on purpose');
    // merging it by hand stays possible: the sheet's own door
    expect(await screen.findByTestId('attach-merge')).toBeTruthy();
  }, 20_000);
});

describe('import batches (master plan IB)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('the attach sheet lists statement uploads and rolls one back — only ITS rows fall', async () => {
    const first = renderApp('/accounts');
    await screen.findByTestId('accounts-space-head-demo_space');
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('ib-ui'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'ING Betaal',
      type: 'checking',
      source: 'camt053',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL69INGB0123456789',
    });
    await repo.upsert('accountLink', 'demo_space', 'link-1', { feedSpaceId: 'feed-1', accountId: 'feedacct-1', attachedByName: 'Okkes' });
    const raw = { accountId: 'feedacct-1', currency: 'EUR', txType: 'expense' as const, needsReview: 0 as const };
    // one two-row batch and one row a LATER upload merely re-encountered: it keeps its first batch and must survive
    await repo.upsert('transaction', 'demo_space', 'B1a', { ...raw, date: '2026-06-03', amountCents: -100, merchant: 'A', importRef: 'ing:b:1', importBatchId: 'batch-1', importedBy: 'Okkes' });
    await repo.upsert('transaction', 'demo_space', 'B1b', { ...raw, date: '2026-06-07', amountCents: -200, merchant: 'B', importRef: 'ing:b:2', importBatchId: 'batch-1', importedBy: 'Okkes' });
    await repo.upsert('transaction', 'demo_space', 'B2a', { ...raw, date: '2026-06-09', amountCents: -300, merchant: 'C', importRef: 'ing:b:3', importBatchId: 'batch-2' });
    db.close();
    first.unmount();

    renderApp('/accounts');
    fireEvent.click(await screen.findByTestId('account-row-feedacct-1', {}, { timeout: 5000 }));
    const list = await screen.findByTestId('attach-imports', {}, { timeout: 5000 });
    expect(list.textContent).toContain('2026-06-03');
    expect(list.textContent).toContain('2026-06-07');
    expect(list.textContent).toContain('Okkes');

    fireEvent.click(screen.getByTestId('attach-rollback-batch-1'));
    fireEvent.click(await screen.findByTestId('attach-rollback-confirm', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.queryByTestId('attach-rollback-batch-1')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('attach-rollback-batch-2')).toBeTruthy();
    const check = new MunniDB('munni_demo');
    expect((await check.transactions.get('B1a'))?.deleted).toBe(1);
    expect((await check.transactions.get('B1b'))?.deleted).toBe(1);
    expect((await check.transactions.get('B2a'))?.deleted).toBe(0);
    check.close();
  }, 20_000);
});

describe('#300 etaSecondsLeft (unit)', () => {
  it('honesty gates: silent early, estimates on a steady rate, silent on a stall', () => {
    const state = newEtaState(0);
    expect(etaSecondsLeft(state, 100, 1000, 1000)).toBeNull();
    // 3s in at 100 rows/s: the honest 7s wears the young-run pad (x~1.38 at 3s) and reads 10
    expect(etaSecondsLeft(state, 300, 1000, 3000)).toBe(10);
    // a long stall: the window slides past the progress and the rate reads zero, so the line goes silent
    expect(etaSecondsLeft(state, 300, 1000, 12_000)).toBeNull();
    // resuming: the run is past 12s, so the pad is gone and the number is the honest one
    expect(etaSecondsLeft(state, 400, 1000, 13_000)).toBe(60);
  });

  it('#300 r2: the young-run pad decays to honest as the run matures', () => {
    const state = newEtaState(0);
    etaSecondsLeft(state, 100, 2000, 1000);
    expect(etaSecondsLeft(state, 1200, 2000, 12_000)).toBe(8);
  });
});
describe('AccountsScreen — the Connect door (#527)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('the chooser’s Connect offers only the ways to a bank — open banking, then munni’s connector with its banks — and goes on into the one picked', async () => {
    const { catalogueOf, manifestOf } = await import('@/test/connectorFixtures');
    const consent = { ...manifestOf().auth, flow: 'oauth_redirect' as const, steps: [] };
    renderAppAsUser('/accounts', {
      api: {
        'GET /connectors/providers': () =>
          catalogueOf(
            manifestOf({ id: 'gocardless', name: 'GoCardless', kind: 'bank', auth: consent }),
            manifestOf({ id: 'enablebanking', name: 'Enable Banking', kind: 'bank', auth: consent }),
            manifestOf({ id: 'ing-nl', name: 'ING', kind: 'bank' }),
            manifestOf(),
          ),
      },
    });
    await screen.findByTestId('screen-accounts');
    fireEvent.click(screen.getByTestId('accounts-add'));
    fireEvent.click(await screen.findByTestId('chooser-connect'));
    const picker = await screen.findByTestId('bank-picker', {}, { timeout: 5000 });
    const openBanking = await screen.findByTestId('bank-picker-open-banking', {}, { timeout: 5000 });
    expect(openBanking.querySelector('[data-testid="conn-party-gocardless"]')).toBeTruthy();
    expect(openBanking.querySelector('[data-testid="conn-party-enablebanking"]')).toBeTruthy();
    expect(picker.querySelector('[data-testid="conn-party-mock-store-simple"]')).toBeNull();
    expect(screen.queryByTestId('screen-connections')).toBeNull();
    expect(screen.getByTestId('bank-picker-munni').textContent).toContain('ING');
    fireEvent.click(screen.getByTestId('bank-picker-munni'));
    fireEvent.click(await screen.findByTestId('conn-party-ing-nl'));
    expect(await screen.findByTestId('connect-form', {}, { timeout: 5000 })).toBeTruthy();
  }, 20_000);
});

describe('an account two connections reach: one primary, one standby', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('the account’s sheet names the primary and the standby, and a standby is made primary after a confirmation', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('account', 'feed-1', 'feedacct-1', {
      name: 'Joint account',
      type: 'checking',
      source: 'connector',
      provider: 'enablebanking',
      connectionId: 'conn-eb',
      currency: 'EUR',
      balanceCents: 5000,
      iban: 'NL00TEST0123456789',
      sources: [
        { id: 'src-eb', kind: 'aggregator', provider: 'enablebanking', connectionId: 'conn-eb', role: 'primary' },
        { id: 'src-gc', kind: 'aggregator', provider: 'gocardless', connectionId: 'conn-gc', role: 'standby' },
      ],
    });
    await repo.upsert('storeConn', 'feed-conns', 'conn-eb', { store: 'enablebanking', kind: 'bank', displayName: 'My bank login', connectedAt: '2026-01-01', status: 'ok' } as never);
    db.close();

    const asked: unknown[] = [];
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /me/spaces': () => ['s-user', 'feed-1', 'feed-conns'],
        'GET /me/feeds': () => [{ feedSpaceId: 'feed-1' }],
        'POST /feeds/feed-1/accounts/feedacct-1/primary': (body) => {
          asked.push(body);
          return asked.length === 1
            ? new Response(JSON.stringify({ error: 'source_not_live' }), { status: 409 })
            : { since: '2026-03-02T03:00:00+00:00' };
        },
      },
    });

    fireEvent.click(await screen.findByTestId('account-row-feedacct-1'));
    const sources = await screen.findByTestId('acct-sources');
    await waitFor(() => expect(within(sources).getByTestId('acct-source-conn-eb').textContent).toContain('My bank login'));
    expect(within(sources).getByTestId('acct-source-role-conn-eb').textContent).toBe('Primary');
    expect(within(sources).getByTestId('acct-source-conn-gc').textContent).toContain('GoCardless · another holder');
    expect(within(sources).getByTestId('acct-source-role-conn-gc').textContent).toBe('Standby');
    expect(within(sources).queryByTestId('acct-source-make-conn-eb')).toBeNull();

    fireEvent.click(within(sources).getByTestId('acct-source-make-conn-gc'));
    expect((await screen.findByTestId('acct-source-confirm')).textContent).toContain('My bank login waits as standby');
    fireEvent.click(screen.getByTestId('acct-source-confirm-go'));
    expect((await screen.findByTestId('acct-source-problem')).textContent).toContain('reconnected');
    fireEvent.click(screen.getByTestId('acct-source-confirm-go'));
    await waitFor(() => expect(screen.queryByTestId('acct-source-confirm')).toBeNull(), { timeout: 5000 });
    expect(asked).toEqual([{ sourceId: 'src-gc' }, { sourceId: 'src-gc' }]);
  }, 20_000);
});

describe('the account editor while another device changes the same account', () => {
  const LOAN = {
    name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: -500_000, interestPctYear: 4,
    originalCents: 800_000, paymentCents: 10_000, paymentEvery: 'month', paymentDay: 5, note: 'From the bank', trackAsDebt: 1,
  } as const;
  const value = (field: string): string => (screen.getByTestId(`acctedit-${field}`) as HTMLInputElement).value;
  const type = (field: string, text: string) => fireEvent.change(screen.getByTestId(`acctedit-${field}`), { target: { value: text } });
  const press = (field: string) => fireEvent.click(screen.getByTestId(`acctedit-${field}`));

  /** the button that opens the editor, per screen that has one */
  const DOORS = {
    debt: ['/debts/loan', 'debtdetail-edit'],
    space: [`/spaces/${OFFLINE_TEST_SPACE}/accounts`, 'space-account-loan'],
    all: ['/accounts', 'account-row-loan'],
  } as const;

  /** the editor open on a loan, in an offline profile of its own */
  const openEditor = async (fields: Partial<AccountRow> = {}, from: keyof typeof DOORS = 'debt') => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'loan', { ...LOAN, ...fields });
    });
    const dbName = identityDbName(`offline_${(identity as { profileId: string }).profileId}`);
    const [path, door] = DOORS[from];
    renderApp(path, { identity });
    if (from === 'all') fireEvent.click(await screen.findByTestId(`accounts-space-head-${OFFLINE_TEST_SPACE}`, {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId(door, {}, { timeout: 5000 }));
    await screen.findByTestId('acctedit-name');
    const db = new MunniDB(dbName);
    const row = async () => (await db.accounts.get('loan'))!;
    const elsewhere = (changes: Partial<AccountRow>) =>
      fromAnotherDevice(dbName, async (repo) => void (await repo.upsert('account', OFFLINE_TEST_SPACE, 'loan', changes)));
    /** saves, waits for the sheet to let go, and names the fields the save wrote */
    const save = async (confirm?: () => Promise<void>) => {
      const before = (await row()).fieldVersions;
      press('save');
      await confirm?.();
      await waitFor(() => expect(screen.queryByTestId('acctedit-source')).toBeNull());
      const after = (await row()).fieldVersions;
      return Object.keys(after).filter((field) => after[field] !== before[field]).sort();
    };
    return { db, dbName, row, elsewhere, save };
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('shows what changed elsewhere in the fields nobody touched, and saves only the one the person changed', async () => {
    const { db, row, elsewhere, save } = await openEditor();
    type('apr', '3.5');
    await elsewhere({ note: 'Paid off sooner', name: 'Van loan' });
    await waitFor(() => expect(value('note')).toBe('Paid off sooner'));
    expect(value('name')).toBe('Van loan');
    expect(value('apr')).toBe('3.5');
    expect(await save()).toEqual(['interestPctYear']);
    expect(await row()).toMatchObject({ ...LOAN, name: 'Van loan', note: 'Paid off sooner', interestPctYear: 3.5 });
    db.close();
  }, 20_000);

  it('keeps the name typed here when another device gives the same field another value', async () => {
    const { db, row, elsewhere, save } = await openEditor();
    type('name', 'My car');
    await elsewhere({ name: 'Van loan', debtStress: 4 });
    await waitFor(() => expect(screen.getByTestId('acctedit-stress-4').getAttribute('aria-pressed')).toBe('true'));
    expect(value('name')).toBe('My car');
    expect(await save()).toEqual(['name']);
    expect(await row()).toMatchObject({ name: 'My car', debtStress: 4 });
    db.close();
  }, 20_000);

  it('keeps what is typed while the account arrives late, fills in the rest, and saves the typed field only', async () => {
    const { db, row, save } = await openEditor();
    const release = holdReads('account');
    // put straight into the store: a Repo's own write reads the row first, and that read is held too
    await act(async () => void (await db.accounts.update('loan', { note: 'Paid off sooner', interestPctYear: 2, name: 'Van loan' })));
    type('name', 'My car');
    expect(value('note')).toBe('From the bank');
    await release();
    await waitFor(() => expect(value('note')).toBe('Paid off sooner'));
    expect(['name', 'apr'].map(value)).toEqual(['My car', '2']);
    expect(await save()).toEqual(['name']);
    expect(await row()).toMatchObject({ name: 'My car', note: 'Paid off sooner', interestPctYear: 2 });
    db.close();
  }, 20_000);

  it('a note, a rate and an original amount emptied on purpose stay empty when another device wrote them meanwhile', async () => {
    const { db, row, elsewhere, save } = await openEditor();
    for (const field of ['note', 'apr', 'original']) type(field, '');
    await elsewhere({ note: 'Paid off sooner', interestPctYear: 2, originalCents: 900_000, name: 'Van loan' });
    await waitFor(() => expect(value('name')).toBe('Van loan'));
    expect(['note', 'apr', 'original'].map(value)).toEqual(['', '', '']);
    expect(await save()).toEqual(['interestPctYear', 'note', 'originalCents']);
    expect(await row()).toMatchObject({ name: 'Van loan', note: null, interestPctYear: null, originalCents: null });
    db.close();
  }, 20_000);

  it('a balance typed here is what the account holds after the save, whatever rows and name arrived meanwhile', async () => {
    const { db, dbName, row, save } = await openEditor();
    type('balance', '4500');
    await fromAnotherDevice(dbName, async (repo) => {
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'loan', { name: 'Van loan' });
      await repo.upsert('transaction', OFFLINE_TEST_SPACE, 'row-1', { accountId: 'loan', date: '2026-07-05', amountCents: 20_000, currency: 'EUR', merchant: 'Payment', needsReview: 0 });
    });
    await waitFor(() => expect(screen.getByTestId('acctedit-adjust-note').textContent).toContain('+€300.00'));
    expect(value('name')).toBe('Van loan');
    // the opening is never moved: the typed balance is reached by a row
    expect(await save()).toEqual([]);
    expect(await row()).toMatchObject({ name: 'Van loan', openingCents: -500_000 });
    expect(await shownBalance(db, 'loan')).toBe(-450_000);
    expect(await db.transactions.filter((tx) => tx.adjustment === 1).toArray()).toMatchObject([{ accountId: 'loan', amountCents: 30_000, currency: 'EUR' }]);
    db.close();
  }, 20_000);

  it('a balance nobody touched follows the rows that arrive, and a save of the name corrects nothing', async () => {
    const { db, dbName, save } = await openEditor();
    type('name', 'My car');
    await fromAnotherDevice(dbName, async (repo) => {
      await repo.upsert('transaction', OFFLINE_TEST_SPACE, 'row-1', { accountId: 'loan', date: '2026-07-05', amountCents: 20_000, currency: 'EUR', merchant: 'Payment', needsReview: 0 });
    });
    await waitFor(() => expect(value('balance')).toBe('4800.00'));
    expect(await save()).toEqual(['name']);
    expect(await shownBalance(db, 'loan')).toBe(-480_000);
    expect(await db.transactions.count()).toBe(1);
    db.close();
  }, 20_000);

  it('a payment changed here goes with the rhythm set elsewhere, and the rate set elsewhere stands', async () => {
    const { db, row, elsewhere, save } = await openEditor();
    type('payment', '300');
    await elsewhere({ interestPctYear: 2, paymentEvery: 'month', paymentEveryN: 3, paymentDay: 12 });
    await waitFor(() => expect(value('payday')).toBe('12'));
    expect(value('everyn')).toBe('3');
    expect(await save()).toEqual(['paymentCents', 'paymentDay', 'paymentEvery', 'paymentEveryN']);
    expect(await row()).toMatchObject({ interestPctYear: 2, paymentCents: 30_000, paymentEvery: 'month', paymentEveryN: 3, paymentDay: 12 });
    db.close();
  }, 20_000);

  it('a payment typed here stays a plan when another device says "paid back whenever" meanwhile', async () => {
    const { db, row, elsewhere, save } = await openEditor();
    type('payment', '300');
    await elsewhere({ paymentCents: 0, paymentEvery: null as never, paymentDay: null as never, name: 'Van loan' });
    await waitFor(() => expect(value('name')).toBe('Van loan'));
    expect(value('payment')).toBe('300');
    await save();
    expect(await row()).toMatchObject({ paymentCents: 30_000, paymentEvery: 'month' });
    db.close();
  }, 20_000);

  it('a currency named here still names the account’s rows, and its amounts stay the amounts they were', async () => {
    const { db, dbName, row, elsewhere, save } = await openEditor({ currency: 'XXX', source: 'connector' });
    await fromAnotherDevice(dbName, async (repo) => {
      await repo.upsert('transaction', OFFLINE_TEST_SPACE, 'row-1', { accountId: 'loan', date: '2026-07-05', amountCents: 20_000, currency: 'XXX', merchant: 'Payment', needsReview: 0 });
    });
    press('currency-EUR');
    await elsewhere({ name: 'Van loan' });
    await waitFor(() => expect(value('name')).toBe('Van loan'));
    const written = await save(async () => void fireEvent.click(await screen.findByTestId('acctedit-currency-confirm-confirm')));
    expect(written).toEqual(['currency']);
    expect(await row()).toMatchObject({ name: 'Van loan', currency: 'EUR', originalCents: 800_000, paymentCents: 10_000 });
    await waitFor(async () => expect((await db.transactions.get('row-1'))?.currency).toBe('EUR'));
    db.close();
  }, 20_000);

  it('a credit card given a rate stays off the debts while its switch is off', async () => {
    const { db, row, save } = await openEditor({ type: 'credit', trackAsDebt: undefined, interestPctYear: undefined, originalCents: undefined, paymentCents: undefined, paymentEvery: undefined, paymentDay: undefined }, 'space');
    expect((screen.getByTestId('acctedit-track-debt') as HTMLInputElement).checked).toBe(false);
    type('apr', '14');
    expect(await save()).toEqual(['interestPctYear', 'trackAsDebt']);
    expect(await row()).toMatchObject({ interestPctYear: 14, trackAsDebt: 0 });
    db.close();
  }, 20_000);

  it.each(['space', 'all'] as const)('the sheet opened from the list of %s accounts shows a change from elsewhere too', async (from) => {
    const { db, row, elsewhere, save } = await openEditor({}, from);
    type('note', '');
    await elsewhere({ name: 'Van loan', note: 'Paid off sooner' });
    await waitFor(() => expect(value('name')).toBe('Van loan'));
    expect(value('note')).toBe('');
    expect(await save()).toEqual(['note']);
    expect(await row()).toMatchObject({ name: 'Van loan', note: null });
    db.close();
  }, 20_000);

  it('a save without a change writes nothing and leaves no line in the activity history', async () => {
    const { db, elsewhere, save } = await openEditor();
    // typed over and put back: nothing is changed
    type('name', 'My car');
    type('name', 'Car loan');
    await elsewhere({ note: 'Paid off sooner' });
    await waitFor(() => expect(value('note')).toBe('Paid off sooner'));
    expect(await save()).toEqual([]);
    expect(await db.activities.count()).toBe(0);
    expect(await db.transactions.count()).toBe(0);
    db.close();
  }, 20_000);
});

describe('the sheet of an attached account while another device changes the same account', () => {
  const BANK = { name: 'Main bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 5_000, logo: '/brands/netflix.svg' } as const;
  const field = () => screen.getByTestId('attach-name') as HTMLInputElement;
  const type = (text: string) => fireEvent.change(field(), { target: { value: text } });

  /** the sheet open on an account fed by a bank, in an offline profile of its own */
  const openSheet = async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('account', 'feed-1', 'bank', BANK);
    });
    const dbName = identityDbName(`offline_${(identity as { profileId: string }).profileId}`);
    renderApp('/accounts', { identity });
    fireEvent.click(await screen.findByTestId('account-row-bank', {}, { timeout: 5000 }));
    await screen.findByTestId('attach-name');
    const db = new MunniDB(dbName);
    const row = async () => (await db.accounts.get('bank'))!;
    const elsewhere = (changes: Partial<AccountRow>) =>
      fromAnotherDevice(dbName, async (repo) => void (await repo.upsert('account', 'feed-1', 'bank', changes)));
    return { db, row, elsewhere };
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('the name follows the stored one until it is typed into; what is typed stands, and is the only thing written', async () => {
    const { db, row, elsewhere } = await openSheet();
    await elsewhere({ name: 'Their bank' });
    await waitFor(() => expect(field().value).toBe('Their bank'));
    type('My bank');
    await elsewhere({ name: 'Another bank', dataThroughDate: '2026-07-05' });
    await waitFor(() => expect(screen.getByTestId('attach-datathrough').textContent).toContain('2026-07-05'));
    expect(field().value).toBe('My bank');
    const before = (await row()).fieldVersions;
    fireEvent.blur(field());
    await waitFor(async () => expect((await row()).name).toBe('My bank'));
    const after = await row();
    expect(Object.keys(after.fieldVersions).filter((key) => after.fieldVersions[key] !== before[key])).toEqual(['name']);
    expect(after).toMatchObject({ ...BANK, name: 'My bank', dataThroughDate: '2026-07-05' });
    // saved, the sheet is still open: a later change elsewhere shows again
    await elsewhere({ name: 'Shared bank' });
    await waitFor(() => expect(field().value).toBe('Shared bank'));
    db.close();
  }, 20_000);

  it('a name the device cannot store stays in the open sheet and says so; the next try stores it', async () => {
    const { db, row } = await openSheet();
    const mend = refuseWrites('account');
    type('My bank');
    fireEvent.blur(field());
    expect((await screen.findByTestId('attach-name-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(field().value).toBe('My bank');
    expect((await row()).name).toBe('Main bank');
    expect(await db.activities.count()).toBe(0);
    await mend();
    fireEvent.blur(field());
    await waitFor(async () => expect((await row()).name).toBe('My bank'));
    await waitFor(() => expect(screen.queryByTestId('attach-name-failed')).toBeNull());
    expect(field().value).toBe('My bank');
    db.close();
  }, 20_000);

  it('left with a name the device cannot store, the sheet is back with that name; left again it asks before letting go', async () => {
    const { db, row } = await openSheet();
    const mend = refuseWrites('account');
    type('My bank');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByTestId('attach-name-failed')).toBeTruthy();
    expect(field().value).toBe('My bank');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByTestId('sheet-discard')).toBeTruthy();
    await mend();
    expect((await row()).name).toBe('Main bank');
    db.close();
  }, 20_000);

  it('a name the device cannot store holds a way out of the sheet as well; letting it go closes the sheet and goes there', async () => {
    const { db, row } = await openSheet();
    refuseWrites('account');
    type('My bank');
    fireEvent.click(await screen.findByTestId('account-attach-here'));
    fireEvent.click(await screen.findByTestId('attach-name-failed-discard'));
    expect(await screen.findByTestId('screen-space-accounts')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('attach-name')).toBeNull());
    expect((await row()).name).toBe('Main bank');
    db.close();
  }, 20_000);

  it('a name typed and left at once is stored, and the sheet goes', async () => {
    const { db, row } = await openSheet();
    type('My bank');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(async () => expect((await row()).name).toBe('My bank'));
    await waitFor(() => expect(screen.queryByTestId('attach-name')).toBeNull());
    db.close();
  }, 20_000);

  it('a name typed while the account arrives late is kept, and leaving a field nobody typed into writes nothing', async () => {
    const { db, row } = await openSheet();
    const release = holdReads('account');
    // put straight into the store: a Repo's own write reads the row first, and that read is held too
    await act(async () => void (await db.accounts.update('bank', { name: 'Their bank', dataThroughDate: '2026-07-05' })));
    const before = (await row()).fieldVersions;
    fireEvent.blur(field());
    type('My bank');
    await release();
    await waitFor(() => expect(screen.getByTestId('attach-datathrough').textContent).toContain('2026-07-05'));
    expect(field().value).toBe('My bank');
    expect((await row()).fieldVersions).toEqual(before);
    expect(await db.activities.count()).toBe(0);
    fireEvent.blur(field());
    await waitFor(async () => expect(await row()).toMatchObject({ name: 'My bank', dataThroughDate: '2026-07-05' }));
    db.close();
  }, 20_000);
});
