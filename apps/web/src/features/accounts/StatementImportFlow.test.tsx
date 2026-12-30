// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { canonicalAccountId, feedSpaceId, forkAccountId, importAccountId, personalFeedSpaceId } from '@/domain/feedIds';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { HlcClock } from '@/sync/hlc';
import { CAMT_FIXTURE } from '@/test/camt-fixture';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';

const FEED = feedSpaceId('NL69INGB0123456789');
/** `a-shared` sorts before `s-user`: the pass over every space meets the read-only one first */
const ROLES = { 'a-shared': 'reader', 's-user': 'owner', [FEED]: 'owner' } as const;
const SPACE = { currency: 'EUR', periodType: 'month' as const, periodDay: 1 };
const ACCOUNT = { source: 'manual' as const, currency: 'EUR', balanceCents: 0 };

const plainRepo = (db: MunniDB) => new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });

async function openPair(repo: Repo, spaceId: string, prefix: string) {
  const leg = { date: '2026-07-25', currency: 'EUR', needsReview: 0 as const };
  await repo.upsert('transaction', spaceId, `${prefix}-out`, { ...leg, accountId: `${prefix}-chk`, amountCents: -50_000, merchant: 'To the pot', linkedAccountId: `${prefix}-pot` });
  await repo.upsert('transaction', spaceId, `${prefix}-in`, { ...leg, accountId: `${prefix}-pot`, amountCents: 50_000, merchant: 'From checking' });
}

describe('after a statement import', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('the pairing pass leaves a space the person only reads alone and still pairs their own', async () => {
    const seed = new MunniDB(USER_TEST_DB);
    await seed.meta.put({ key: 'activeSpaceId', value: 's-user' });
    await seed.meta.put({ key: 'spaceRoles', value: ROLES });
    const seeded = plainRepo(seed);
    await seeded.upsert('space', 'a-shared', 'a-shared', { ...SPACE, name: 'Theirs', kind: 'shared' });
    await seeded.upsert('space', 's-user', 's-user', { ...SPACE, name: 'Personal', kind: 'personal' });
    for (const [spaceId, prefix] of [['a-shared', 'their'], ['s-user', 'mine']] as const) {
      await seeded.upsert('account', spaceId, `${prefix}-chk`, { ...ACCOUNT, name: 'Checking', type: 'checking' });
      await seeded.upsert('account', spaceId, `${prefix}-pot`, { ...ACCOUNT, name: 'Pot', type: 'savings' });
    }
    seed.close();

    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      roles: ROLES,
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => Object.keys(ROLES),
        'GET /me/feeds': () => [],
        'POST /feeds': () => ({ feedSpaceId: FEED, owned: true }),
      },
    });
    await screen.findByTestId('screen-accounts');
    // the legs land after the start's own pairing ran: only the import's pass can pair them
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB(USER_TEST_DB);
    await openPair(plainRepo(db), 'a-shared', 'their');
    await openPair(plainRepo(db), 's-user', 'mine');

    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([CAMT_FIXTURE], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    fireEvent.click(await screen.findByTestId('import-run'));
    await screen.findByTestId('import-result', {}, { timeout: 10_000 });

    await waitFor(async () => expect((await db.transactions.get('mine-in'))?.transferPeerId).toBe('mine-out'), { timeout: 8000 });
    expect((await db.transactions.get('mine-out'))?.transferPeerId).toBe('mine-in');
    expect((await db.transactions.get('their-out'))?.transferPeerId).toBeUndefined();
    expect((await db.outbox.toArray()).filter((op) => op.spaceId === 'a-shared')).toEqual([]);
    db.close();
  }, 30_000);

  it.each([
    [503, 'Couldn\'t confirm the change. Check your connection and try again.'],
    [403, 'Import failed — check your connection and try again'],
  ])('a run the server answers with %i says what became of it, and the file stays for another try', async (status, words) => {
    const seed = new MunniDB(USER_TEST_DB);
    await seed.meta.put({ key: 'activeSpaceId', value: 's-user' });
    await plainRepo(seed).upsert('space', 's-user', 's-user', { ...SPACE, name: 'Personal', kind: 'personal' });
    seed.close();
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user'],
        'GET /me/feeds': () => [],
        'POST /feeds': () => new Response(null, { status }),
      },
    });
    const input = (await screen.findByTestId('accounts-import-input')) as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([CAMT_FIXTURE], 'statement.xml', { type: 'text/xml' })] });
    fireEvent.change(input);
    fireEvent.click(await screen.findByTestId('import-run'));
    expect((await screen.findByTestId('import-run-error', {}, { timeout: 10_000 })).textContent).toBe(words);
    expect(screen.getByTestId('import-run')).toBeTruthy();
  }, 30_000);
});

describe('a file for an account a bank connection already feeds (#238)', () => {
  const IBAN = 'NL00TEST0123456789';
  const BANK_FEED = feedSpaceId(IBAN);
  const BANK = canonicalAccountId(IBAN);
  const COPY = personalFeedSpaceId(IBAN, 'test-sub');

  const entry = (ref: string, date: string, amount: string, name: string) => `
      <Ntry>
        <Amt Ccy="EUR">${amount}</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><Dt>${date}</Dt></BookgDt>
        <AcctSvcrRef>${ref}</AcctSvcrRef>
        <NtryDtls><TxDtls>
          <RltdPties><Cdtr><Nm>${name}</Nm></Cdtr></RltdPties>
          <RmtInf><Ustrd>${name}</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>`;
  const camt = (entries: string) => `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <GrpHdr><MsgId>MSG-ROUTE</MsgId><CreDtTm>2026-07-01T00:30:00</CreDtTm></GrpHdr>
    <Stmt>
      <Id>STMT-ROUTE</Id>
      <Acct><Id><IBAN>${IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">100.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>${entries}
    </Stmt>
  </BkToCstmrStmt>
</Document>`;
  const OLDER = entry('OLD-1', '2026-06-01', '12.50', 'Bakker Bas') + entry('OLD-2', '2026-06-10', '7.25', 'Kiosk Kees');
  const MIXED = camt(OLDER + entry('NEW-1', '2026-06-28', '30.00', 'Winkel West'));

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  // the bank's own rows begin on 25 June; the person's connection fetched it today
  async function seedBank() {
    const seed = new MunniDB(USER_TEST_DB);
    await seed.meta.put({ key: 'activeSpaceId', value: 's-user' });
    const repo = plainRepo(seed);
    await repo.upsert('space', 's-user', 's-user', { ...SPACE, name: 'Personal', kind: 'personal' });
    await repo.upsert('account', BANK_FEED, BANK, {
      name: 'Betaal', type: 'checking', source: 'connector', provider: 'enablebanking', currency: 'EUR', balanceCents: 500, iban: IBAN,
      lastSyncedAt: new Date().toISOString(),
    });
    for (const [id, date] of [['bank-1', '2026-06-25'], ['bank-2', '2026-07-01']]) {
      await repo.upsert('transaction', BANK_FEED, id, { accountId: BANK, date, amountCents: -100, currency: 'EUR', merchant: 'Bank row', importRef: `BANK-${id}` });
    }
    seed.close();
  }

  async function open(holds: boolean) {
    renderAppAsUser('/accounts', {
      spaces: [{ id: 's-user', name: 'Personal' }],
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /me/spaces': () => ['s-user', BANK_FEED, COPY],
        'GET /me/feeds': () => (holds ? [{ feedSpaceId: BANK_FEED, accountRef: IBAN }] : []),
        'POST /feeds': () => ({ feedSpaceId: holds ? BANK_FEED : COPY, owned: true }),
      },
    });
    await screen.findByTestId('screen-accounts');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
  }

  function pick(xml: string) {
    const input = screen.getByTestId('accounts-import-input') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([xml], 'statement.xml', { type: 'text/xml' })], configurable: true });
    fireEvent.change(input);
  }

  it('asks before writing; the older history joins the bank’s account, and the next file has that choice preselected', async () => {
    await seedBank();
    await open(true);
    pick(MIXED);

    const ask = await screen.findByTestId('import-ask-0', {}, { timeout: 10_000 });
    expect(ask.textContent).toContain('Betaal is already connected through Enable Banking');
    expect(screen.getByTestId('import-choose-older-0').textContent).toContain('2 transactions from before');
    expect(screen.getByTestId('import-choose-older-0').textContent).toContain('The 1 from');
    expect(screen.queryByTestId('import-fed-0')).toBeNull();
    fireEvent.click(screen.getByTestId('import-run'));
    expect(await screen.findByTestId('import-choice-blocker')).toBeTruthy();

    fireEvent.click(screen.getByTestId('import-choose-older-0'));
    fireEvent.click(screen.getByTestId('import-run'));
    const note = await screen.findByTestId('import-older-note', {}, { timeout: 10_000 });
    expect(note.textContent).toContain('2 transactions from before');
    expect(note.textContent).toContain('Betaal');

    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      const fileRows = (await db.transactions.where('spaceId').equals(BANK_FEED).toArray()).filter((tx) => tx.importBatchId);
      expect(fileRows.map((tx) => [tx.date, tx.accountId])).toEqual([['2026-06-01', BANK], ['2026-06-10', BANK]]);
      expect((await db.accounts.get(BANK))?.fileChoice).toBe('older');
      expect((await db.activities.where('spaceId').equals('s-user').toArray()).map((row) => row.kind)).toContain('importOlder');
    });
    db.close();

    fireEvent.click(screen.getByTestId('import-close'));
    pick(MIXED);
    expect((await screen.findByTestId('import-ask-remembered-0', {}, { timeout: 10_000 })).textContent).toContain('only the older history');
    expect(screen.getByTestId('import-choose-older-0').getAttribute('aria-pressed')).toBe('true');
  }, 30_000);

  it('kept apart: the file becomes an account of its own that says so, and the bank’s account remembers', async () => {
    await seedBank();
    await open(true);
    pick(MIXED);

    fireEvent.click(await screen.findByTestId('import-choose-apart-0', {}, { timeout: 10_000 }));
    fireEvent.click(screen.getByTestId('import-run'));
    await screen.findByTestId('import-result', {}, { timeout: 10_000 });

    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      expect(await db.accounts.get(importAccountId(IBAN))).toMatchObject({ source: 'camt053', keptApart: 1 });
      expect(await db.transactions.where('accountId').equals(importAccountId(IBAN)).toArray()).toHaveLength(3);
      expect((await db.accounts.get(BANK))?.fileChoice).toBe('apart');
      expect((await db.activities.where('spaceId').equals('s-user').toArray()).map((row) => row.kind)).toContain('importApart');
    });
    db.close();
  }, 30_000);

  it('someone else’s connection: no question, one line says why, and the file is kept apart in their own copy', async () => {
    await seedBank();
    await open(false);
    pick(MIXED);

    expect((await screen.findByTestId('import-route-apart-0', {}, { timeout: 10_000 })).textContent).toContain('connected by another member');
    expect(screen.queryByTestId('import-ask-0')).toBeNull();
    expect(screen.queryByTestId('import-select-0')).toBeNull();
    fireEvent.click(screen.getByTestId('import-run'));
    await screen.findByTestId('import-result', {}, { timeout: 10_000 });

    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => expect(await db.accounts.get(forkAccountId(IBAN, COPY))).toMatchObject({ keptApart: 1 }));
    expect((await db.accounts.get(BANK))?.fileChoice).toBeUndefined();
    db.close();
  }, 30_000);

  it('a file wholly older than the bank’s rows is its older history without a question', async () => {
    await seedBank();
    await open(true);
    pick(camt(OLDER));

    expect((await screen.findByTestId('import-route-older-0', {}, { timeout: 10_000 })).textContent).toContain('all 2 are added to it');
    expect(screen.queryByTestId('import-ask-0')).toBeNull();
    fireEvent.click(screen.getByTestId('import-run'));
    const note = await screen.findByTestId('import-older-note', {}, { timeout: 10_000 });
    expect(note.textContent).toContain('2 transactions from before');
    expect(note.textContent).not.toContain('left out');
  }, 30_000);
});
