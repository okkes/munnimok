// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_TEST_SPACE, USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { DEMO_SPACE_ID, isoDaysAgo } from '@/db/seed';
import { accountLinkId, legacyMintId, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { HlcClock } from '@/sync/hlc';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { normalizeReimbursements } from '@/application/catalogMaintenance';
import { shownBalance } from '@/test/balances';
import { fromAnotherDevice } from '@/test/lateData';
import { hasOpenSheet } from '@/ui/Sheet';
import { numberedHistory } from '@/app/entryNumbers';
import { browserTab } from '@/test/browserTab';
import { personHistory } from '@/test/personHistory';
import { holdWrites, refuseWrites } from '@/test/refusedWrites';
import { offeredIn, seedEveryKind } from '@/test/ledgers';
import { settingsArrived } from '@/lib/settingsBus';

/** #348: the add screen asks the category first; Set aside names its pot (the demo savings) */
async function pickSetAsideOnForm() {
  fireEvent.click(screen.getByTestId('txform-category'));
  fireEvent.click(await screen.findByTestId('part-cat-0'));
  fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
  fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
  fireEvent.click(await screen.findByTestId('part-cat-save'));
  await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Demo Savings'));
}

describe('TxDetailScreen (demo identity)', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('a payment deleted on another device while its page stands open says so and keeps the way back, instead of a blank page', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('tx-detail-amount');
    expect(screen.queryByTestId('tx-detail-gone')).toBeNull();
    await fromAnotherDevice('munni_demo', (repo) => repo.remove('transaction', DEMO_SPACE_ID, 'dm6'));
    expect((await screen.findByTestId('tx-detail-gone', {}, { timeout: 5000 })).textContent).toBe('This transaction is no longer here.');
    expect(screen.getByTestId('tx-detail-back')).toBeTruthy();
    expect(screen.queryByTestId('tx-detail-amount')).toBeNull();
  }, 15_000);

  it('quick-adds a recurring from the detail: form prefilled from the tx, created row auto-links', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const headline = (await screen.findByTestId('tx-detail-amount')).textContent ?? '';

    fireEvent.click(screen.getByTestId('tx-detail-recurring-row'));
    fireEvent.click(await screen.findByTestId('tx-recurring-create'));

    const nameInput = (await screen.findByTestId('recform-name')) as HTMLInputElement;
    expect(nameInput.value.length).toBeGreaterThan(0);
    const amountInput = screen.getByTestId('recform-amount') as HTMLInputElement;
    expect(headline.replace(/[^0-9]/g, '')).toContain(amountInput.value.replace(/[^0-9]/g, ''));

    fireEvent.click(screen.getByTestId('recform-save'));
    await waitFor(
      () => expect(screen.getByTestId('tx-detail-recurring-row').textContent).toContain(nameInput.value),
      { timeout: 5000 },
    );

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.recurringId).toBeTruthy();
    });
    db.close();
  }, 15_000);

  it('a paired transfer shows the counterpart row; unpair releases BOTH legs', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '75,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Pot in' } });
    // #348: category first: Set aside asks its pot on the spot (#237: the row does not exist yet, nothing to point at)
    await pickSetAsideOnForm();
    // the mirror checkbox retired: the pot's leg is always minted for a manual counter
    fireEvent.click(screen.getByTestId('txform-save'));

    const db = new MunniDB('munni_demo');
    let outId = '';
    let mirrorId = '';
    await waitFor(async () => {
      const rows = await db.transactions.filter((r) => r.merchant === 'Pot in' && r.deleted === 0).toArray();
      expect(rows).toHaveLength(2);
      outId = rows.find((r) => r.amountCents < 0)!.id;
      mirrorId = rows.find((r) => r.amountCents > 0)!.id;
    }, { timeout: 5000 });

    // #237: unpairing a generated leg asks what happens to it; Keep releases both legs and the row survives
    cleanup();
    renderApp(`/transactions/${outId}`);
    await screen.findByTestId('screen-tx-detail');
    fireEvent.click(await screen.findByTestId('tx-detail-unpair'));
    fireEvent.click(await screen.findByTestId('tx-unpair-keep'));
    await waitFor(async () => {
      expect((await db.transactions.get(outId))?.transferPeerId).toBeFalsy();
      const mirror = await db.transactions.get(mirrorId);
      expect(mirror?.deleted).toBe(0);
      expect(mirror?.transferPeerId).toBeFalsy();
      expect(mirror?.linkedAccountId).toBeFalsy();
    }, { timeout: 5000 });
    await screen.findByTestId('tx-detail-create-counter');
    await screen.findByTestId('tx-detail-pick-counter');
    db.close();
  }, 20_000);

  it('opens a transaction from the list and shows its detail', async () => {
    renderApp('/transactions');
    const list = await screen.findByTestId('tx-list');
    await waitFor(() => expect(list.querySelector('[data-testid^="tx-row-"]')).toBeTruthy());
    fireEvent.click(list.querySelector('[data-testid^="tx-row-"]')!);

    expect(await screen.findByTestId('screen-tx-detail')).toBeTruthy();
    expect((await screen.findByTestId('tx-detail-amount')).textContent).toMatch(/€/);
    expect(screen.getByTestId('tx-detail-category-row')).toBeTruthy();
    expect(screen.queryByTestId('tx-detail-kind-row')).toBeNull();
  });

  it('a manual transaction deletes through the confirm sheet — no cooldown (user request)', async () => {
    renderApp('/transactions/dm6'); // demo rows carry no importRef -> deletable
    await screen.findByTestId('screen-tx-detail');
    fireEvent.click(await screen.findByTestId('tx-detail-delete'));
    const confirm = (await screen.findByTestId('tx-delete-confirm')) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    const list = await screen.findByTestId('tx-list');
    await waitFor(() => expect(list.querySelector('[data-testid="tx-row-dm6"]')).toBeNull(), { timeout: 5000 });
  }, 15_000);

  it('#617: deleting an expense frees the money that paid it back — at once, not at the next start', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(db), new HlcClock('reimb617'), { trackOutbox: false });
    const expense = (await db.transactions.get('dm6'))!;
    // dm6 (-52.40) with 1.00 paid back by a payment of 800.00, settled on both sides
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'pay617', {
      accountId: 'demo_main', date: isoDaysAgo(1), amountCents: 80_000, currency: 'EUR', merchant: 'A friend', catId: 'uncategorized', needsReview: 0,
      cats: [{ catId: 'uncategorized', amountCents: 79_900 }, { catId: 'reimbursed', amountCents: 100 }],
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dm6', {
      reimbursements: [{ txId: 'pay617', amountCents: 100 }],
      cats: [{ catId: expense.catId ?? 'uncategorized', amountCents: 5_140 }, { catId: 'reimbursed', amountCents: 100 }],
    });
    cleanup();
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    expect((await db.transactions.get('pay617'))?.cats).toMatchObject([{ catId: 'uncategorized' }, { catId: 'reimbursed', amountCents: 100 }]);

    fireEvent.click(await screen.findByTestId('tx-detail-delete'));
    fireEvent.click(await screen.findByTestId('tx-delete-confirm'));
    await waitFor(async () => {
      expect((await db.transactions.get('dm6'))?.deleted).toBe(1);
      const payback = await db.transactions.get('pay617');
      expect(payback?.cats ?? null).toBeNull();
      expect(payback?.catId).toBe('uncategorized');
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('a second tap on Delete gives the balance back once and tells the history once', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const row = (await db.transactions.get('dm6'))!;
    const before = (await shownBalance(db, row.accountId))!;
    const told = async () => (await db.activities.toArray()).filter((entry) => entry.kind === 'txDelete').length;
    const toldBefore = await told();

    fireEvent.click(await screen.findByTestId('tx-detail-delete'));
    const confirm = await screen.findByTestId('tx-delete-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(async () => expect((await db.transactions.get('dm6'))?.deleted).toBe(1), { timeout: 8000 });
    await waitFor(async () => expect(await told()).toBeGreaterThan(toldBefore), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await shownBalance(db, row.accountId))!).toBe(before - row.amountCents);
    expect(await told()).toBe(toldBefore + 1);
    db.close();
  }, 20_000);

  it('deleting a hand entry on a statement-imported account leaves the statement balance as it was, as adding it did', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('stmt'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'stmt-acct', {
      name: 'Statement account', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 100_000,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'hand-entry', {
      accountId: 'stmt-acct', date: '2026-07-14', amountCents: -5_000, currency: 'EUR',
      merchant: 'Corner shop', catId: 'groceries', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/hand-entry');
    await screen.findByTestId('screen-tx-detail');

    fireEvent.click(await screen.findByTestId('tx-detail-delete'));
    fireEvent.click(await screen.findByTestId('tx-delete-confirm'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.transactions.get('hand-entry'))?.deleted).toBe(1), { timeout: 8000 });
    expect((await shownBalance(db, 'stmt-acct'))).toBe(100_000);
    db.close();
  }, 20_000);

  it('deleting a loan leg whose payment the loan\'s known balance already held leaves the loan as linking it did', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('loanleg'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'held-loan', {
      name: 'Held loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -1_000_000, openingCents: -1_000_000, balanceAsOf: '2026-06-01',
    });
    const leg = legacyMintId('early-pay');
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'early-pay', {
      accountId: 'demo_main', date: '2026-05-15', amountCents: -50_000, currency: 'EUR',
      merchant: 'Loan payment', catId: 'debtPayment', needsReview: 0, linkedAccountId: 'held-loan', transferPeerId: leg,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, leg, {
      accountId: 'held-loan', date: '2026-05-15', amountCents: 50_000, currency: 'EUR',
      merchant: 'Loan payment', catId: 'debtPayment', needsReview: 0, linkedAccountId: 'demo_main', transferPeerId: 'early-pay',
    });
    seed.close();
    cleanup();
    renderApp(`/transactions/${leg}`);
    await screen.findByTestId('screen-tx-detail');

    fireEvent.click(await screen.findByTestId('tx-detail-delete'));
    fireEvent.click(await screen.findByTestId('tx-delete-confirm'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.transactions.get(leg))?.deleted).toBe(1), { timeout: 8000 });
    expect((await shownBalance(db, 'held-loan'))).toBe(-1_000_000);
    db.close();
  }, 20_000);

  it('#228: deleting a manual row retires its row-key mint with its money', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    // the pot's pre-edit baseline: the delete must restore exactly this (capturing after the mint raced its two-step write)
    const db = new MunniDB('munni_demo');
    // #565: munni fills the waiting rows when they land, and a filled transfer mints its own leg into the pot — the
    // baseline is read once that has happened
    await waitFor(async () => expect(await db.table('meta').get('reviewSuggest:demo_space')).toBeTruthy(), { timeout: 8000 });
    await (globalThis as { __munniSuggestSettled?: () => Promise<void> }).__munniSuggestSettled?.();
    const potBase = (await waitFor(async () => {
      const pot = await db.accounts.get('demo_save');
      expect(pot).toBeTruthy();
      return pot!;
    })).balanceCents;

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const mid = mintId('dm6', 'demo_save');
    await waitFor(async () => {
      expect((await db.transactions.get(mid))?.deleted).toBe(0);
      expect((await shownBalance(db, 'demo_save'))).toBe(potBase + 5240);
    }, { timeout: 8000 });

    fireEvent.click(await screen.findByTestId('tx-detail-delete'));
    fireEvent.click(await screen.findByTestId('tx-delete-confirm'));
    await waitFor(async () => {
      expect((await db.transactions.get('dm6'))?.deleted).toBe(1);
      expect((await db.transactions.get(mid))?.deleted).toBe(1);
      expect((await shownBalance(db, 'demo_save'))).toBe(potBase);
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('#509: the loan\'s generated leg offers the count-in too — it counts its source in', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('legcount'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'loan509', {
      name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -500_000, openingCents: -500_000, balanceAsOf: '2026-06-01',
    });
    // a payment from before the loan's balance date: its leg moved nothing
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'pay509', {
      accountId: 'demo_main', date: '2026-05-15', amountCents: -10_000, currency: 'EUR', merchant: 'Car loan', catId: 'loanRepayment', needsReview: 0,
    });
    const { writeTxTransform } = await import('@/db/joined');
    await writeTxTransform(seedRepo, { id: 'pay509', spaceId: DEMO_SPACE_ID, feedSpaceId: undefined, needsReview: 0 }, { linkedAccountId: 'loan509' });
    seed.close();
    cleanup();
    renderApp(`/transactions/${mintId('pay509', 'loan509')}`);
    await screen.findByTestId('screen-tx-detail');
    fireEvent.click(await screen.findByTestId('tx-detail-loan-count', {}, { timeout: 8000 }));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await shownBalance(db, 'loan509'))).toBe(-490_000);
      expect((await db.transactions.get('pay509'))?.loanCounted).toBe(1);
    }, { timeout: 8000 });
    await waitFor(() => expect(screen.queryByTestId('tx-detail-loan-count')).toBeNull());
    db.close();
  }, 20_000);

  it('#228: the counterparty PROPERTY row — a pick refiles the category by the account\'s kind, remove RESETS it', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const db = new MunniDB('munni_demo');
    const potBase = (await waitFor(async () => {
      const pot = await db.accounts.get('demo_save');
      expect(pot).toBeTruthy();
      return pot!;
    })).balanceCents;

    const row = await screen.findByTestId('tx-detail-counter-row');
    expect(row.textContent).toContain('No counter account');
    // #696: an ordinary payment has no other account, so it is no movement to draw
    expect(screen.queryByTestId('tx-detail-movement')).toBeNull();
    fireEvent.click(row);
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      // the bijection's re-pick rule: the savings pick means Set aside
      expect(tx?.catId).toBe('savingDeposit');
      expect(tx?.linkedAccountId).toBe('demo_save');
      expect(tx?.transferPeerId).toBe(mintId('dm6', 'demo_save'));
      expect((await shownBalance(db, 'demo_save'))).toBe(potBase + 5240);
    }, { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId('tx-detail-counter-row').textContent).toContain('Demo Savings'));
    // #696: with an account on the other side it is drawn as a movement — money left this account (From, the green
    // side, "This transaction") for the savings account (To); each side names its kind of account
    await screen.findByTestId('tx-detail-movement');
    expect(screen.getByTestId('tx-detail-movement-head').textContent).toContain('Money movement');
    const own = screen.getByTestId('tx-detail-account-row');
    expect(own.getAttribute('data-side')).toBe('from');
    expect(own.textContent).toMatch(/^From.*Demo Checking.*Bank Account.*This transaction$/);
    const other = screen.getByTestId('tx-detail-counter-row');
    expect(other.getAttribute('data-side')).toBe('to');
    expect(other.textContent).toMatch(/^To.*Demo Savings.*Saving Account$/);
    // the tiles read left to right in the direction the money went
    const order = [...screen.getByTestId('tx-detail-movement').querySelectorAll('[data-side]')].map((tile) => tile.getAttribute('data-side'));
    expect(order).toEqual(['from', 'to']);

    // the other side of the same movement: the savings account's own leg received it
    cleanup();
    renderApp(`/transactions/${mintId('dm6', 'demo_save')}`);
    await screen.findByTestId('tx-detail-movement', {}, { timeout: 8000 });
    const arrived = screen.getByTestId('tx-detail-account-row');
    expect(arrived.getAttribute('data-side')).toBe('to');
    expect(arrived.textContent).toMatch(/^To.*Demo Savings.*This transaction$/);
    expect(screen.getByTestId('tx-detail-counter-row').textContent).toMatch(/^From.*Demo Checking/);
    expect([...screen.getByTestId('tx-detail-movement').querySelectorAll('[data-side]')].map((tile) => tile.getAttribute('data-side'))).toEqual(['from', 'to']);
    cleanup();
    renderApp('/transactions/dm6');
    await screen.findByTestId('tx-detail-movement', {}, { timeout: 8000 });

    // "Change" in the section's head opens the same counterparty sheet as the tile
    fireEvent.click(screen.getByTestId('tx-detail-counter-change'));
    fireEvent.click(await screen.findByTestId('counter-detach'));
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.catId).toBe('uncategorized');
      expect(tx?.linkedAccountId ?? undefined).toBeUndefined();
      expect((await db.transactions.get(mintId('dm6', 'demo_save')))?.deleted).toBe(1);
      expect((await shownBalance(db, 'demo_save'))).toBe(potBase);
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('#228: a PART\'s counterparty row links the part itself — the part-key leg mints', async () => {
    renderApp('/transactions');
    await screen.findByTestId('screen-transactions');
    // seed after the boot chain: its every-boot fold would otherwise default-link the bare saving part mid-spec
    await waitFor(() => expect((globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain).toBeTruthy());
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-cnt'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-cnt', {
      accountId: 'demo_main', date: '2020-03-01', amountCents: -6000, currency: 'EUR',
      merchant: 'Two stories', catId: 'telecom', needsReview: 0,
      splits: [
        { id: 'cp1', catId: 'telecom', amountCents: 4000 },
        { id: 'cp2', catId: 'savingDeposit', amountCents: 2000, txType: 'saving' },
      ],
    });
    await screen.findByTestId('tx-parts-tx-cnt', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-part-row-tx-cnt-1'));
    const row = await screen.findByTestId('tx-part-counter-row');
    expect(row.textContent).toContain('No counter account');
    fireEvent.click(row);
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(async () => {
      const stored = (await db.transactions.get('tx-cnt'))?.splits?.find((p) => p.id === 'cp2');
      expect(stored?.linkedAccountId).toBe('demo_save');
      const mid = mintId(partMirrorSourceId('tx-cnt', 'cp2'), 'demo_save');
      expect(stored?.transferPeerId).toBe(mid);
      expect(await db.transactions.get(mid)).toMatchObject({ accountId: 'demo_save', amountCents: 2000 });
    }, { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId('tx-part-counter-row').textContent).toContain('Demo Savings'));

    fireEvent.click(screen.getByTestId('tx-part-counter-row'));
    fireEvent.click(await screen.findByTestId('counter-detach'));
    await waitFor(async () => {
      const stored = (await db.transactions.get('tx-cnt'))?.splits?.find((p) => p.id === 'cp2');
      expect(stored?.catId).toBe('uncategorized');
      expect(stored?.linkedAccountId ?? undefined).toBeUndefined();
      expect((await db.transactions.get(mintId(partMirrorSourceId('tx-cnt', 'cp2'), 'demo_save')))?.deleted).toBe(1);
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('#255 r3: a part points at the EXISTING pot row — pick, pair, and the countertx row wears its face', async () => {
    // CI-load rework: the old walk stacked four sheets and starved under full-suite coverage;
    // the part's countertx pencil opens the match sheet directly
    renderApp('/transactions');
    await screen.findByTestId('screen-transactions', {}, { timeout: 10_000 });
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-partpick'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-pp', {
      accountId: 'demo_main', date: '2020-03-05', amountCents: -6000, currency: 'EUR',
      merchant: 'Split with pot', catId: 'telecom', needsReview: 0,
      splits: [
        { id: 'pp1', catId: 'telecom', amountCents: 4000 },
        // the counter account is already decided; only the PEER is open
        { id: 'pp2', catId: 'savingDeposit', txType: 'saving', amountCents: 2000, linkedAccountId: 'demo_save' },
      ],
    });
    // the pot row that already IS the other leg of the €20 part
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pot-in', {
      accountId: 'demo_save', date: '2020-03-05', amountCents: 2000, currency: 'EUR',
      merchant: 'Pot arrival', catId: 'uncategorized', needsReview: 0,
    });
    await screen.findByTestId('tx-parts-tx-pp', {}, { timeout: 10_000 });
    fireEvent.click(screen.getByTestId('tx-part-row-tx-pp-1'));
    fireEvent.click(await screen.findByTestId('tx-part-countertx-edit', {}, { timeout: 10_000 }));
    fireEvent.click((await screen.findByTestId('counter-dup-pot-in', {}, { timeout: 10_000 })).querySelector('button')!);
    await waitFor(async () => {
      const stored = (await db.transactions.get('tx-pp'))?.splits?.find((sp) => sp.id === 'pp2');
      expect(stored?.linkedAccountId).toBe('demo_save');
      expect(stored?.transferPeerId).toBe('pot-in');
      expect((await db.transactions.get('pot-in'))?.transferPeerId).toBe('tx-pp');
      expect(await db.transactions.get(mintId(partMirrorSourceId('tx-pp', 'pp2'), 'demo_save'))).toBeUndefined();
    }, { timeout: 10_000 });
    await waitFor(() => expect(screen.getByTestId('tx-part-countertx-row').textContent).toContain('Pot arrival'));
    db.close();
  }, 30_000);

  it('a part and the existing row picked for it are paired together or not at all', async () => {
    renderApp('/transactions');
    await screen.findByTestId('screen-transactions', {}, { timeout: 10_000 });
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-partpick-half'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-ph', {
      accountId: 'demo_main', date: '2020-03-05', amountCents: -6000, currency: 'EUR',
      merchant: 'Split with pot', catId: 'telecom', needsReview: 0,
      splits: [
        { id: 'ph1', catId: 'telecom', amountCents: 4000 },
        { id: 'ph2', catId: 'savingDeposit', txType: 'saving', amountCents: 2000, linkedAccountId: 'demo_save' },
      ],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pot-half', {
      accountId: 'demo_save', date: '2020-03-05', amountCents: 2000, currency: 'EUR',
      merchant: 'Pot arrival', catId: 'uncategorized', needsReview: 0,
    });
    await screen.findByTestId('tx-parts-tx-ph', {}, { timeout: 10_000 });
    fireEvent.click(screen.getByTestId('tx-part-row-tx-ph-1'));
    fireEvent.click(await screen.findByTestId('tx-part-countertx-edit', {}, { timeout: 10_000 }));
    const pick = (await screen.findByTestId('counter-dup-pot-half', {}, { timeout: 10_000 })).querySelector('button')!;

    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'pot-half') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click(pick);
      await waitFor(() => expect(refused).toBe(1), { timeout: 8000 });
      // a write of its own takes its turn after the pairing's
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    const stored = (await db.transactions.get('tx-ph'))?.splits?.find((sp) => sp.id === 'ph2');
    expect(stored?.transferPeerId ?? null).toBeNull();
    expect((await db.transactions.get('pot-half'))?.transferPeerId ?? null).toBeNull();
    // said on the part's page; picking again pairs both and the line goes
    expect((await screen.findByTestId('tx-part-pair-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    fireEvent.click(await screen.findByTestId('tx-part-countertx-edit', {}, { timeout: 10_000 }));
    fireEvent.click((await screen.findByTestId('counter-dup-pot-half', {}, { timeout: 10_000 })).querySelector('button')!);
    await waitFor(async () => expect((await db.transactions.get('pot-half'))?.transferPeerId).toBe('tx-ph'), { timeout: 10_000 });
    await waitFor(() => expect(screen.queryByTestId('tx-part-pair-failed')).toBeNull());
    db.close();
  }, 30_000);

  it('#255 r4: BOTH sides of a part pair travel on tap — no sheet, no dead jump, and the peer wears the PART\'s face', async () => {
    renderApp('/transactions');
    await screen.findByTestId('screen-transactions');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-r4'), { trackOutbox: false });
    // the settled state the r3 pick flow writes: the part holds the pair, the pot row's reciprocal points at the container row
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-pp', {
      accountId: 'demo_main', date: '2020-03-05', amountCents: -6000, currency: 'EUR',
      merchant: 'Split with pot', catId: 'telecom', needsReview: 0,
      splits: [
        { id: 'pp1', catId: 'telecom', amountCents: 4000 },
        { id: 'pp2', catId: 'savingDeposit', amountCents: 2000, txType: 'saving', linkedAccountId: 'demo_save', transferPeerId: 'pot-in' },
      ],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pot-in', {
      accountId: 'demo_save', date: '2020-03-05', amountCents: 2000, currency: 'EUR',
      merchant: 'Pot arrival', catId: 'savingDeposit', needsReview: 0,
      linkedAccountId: 'demo_main', transferPeerId: 'tx-pp',
    });
    await screen.findByTestId('tx-parts-tx-pp', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-part-row-tx-pp-1'));
    await waitFor(() => expect(screen.getByTestId('tx-part-countertx-row').textContent).toContain('Pot arrival'), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('tx-part-countertx-row'));
    expect(screen.queryByTestId('counter-fork')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('tx-detail-account-row').textContent).toContain('Demo Savings'), { timeout: 8000 });

    // side B: the same rich row with the part's face (its own €20, never the container's €60)
    const peerRow = await screen.findByTestId('tx-detail-peer');
    expect(peerRow.textContent).toContain('Split with pot');
    expect(peerRow.textContent).toContain('20.00');
    expect(peerRow.textContent).not.toContain('60.00');
    fireEvent.click(peerRow);
    await waitFor(() => expect(screen.getByTestId('tx-part-countertx-row').textContent).toContain('Pot arrival'), { timeout: 8000 });

    fireEvent.click(screen.getByTestId('tx-part-countertx-edit'));
    await screen.findByTestId('counter-fork', {}, { timeout: 5000 });
    // #744: the picker names the row it is for, with its day
    expect(screen.getByTestId('counter-anchor').textContent).toContain('5 Mar 2020');

    // #255 r4 heal-leak regression: visiting the container's detail must not lift the part's pair to a row-level pointer
    // (it minted a duplicate pair row)
    await waitFor(async () => {
      expect((await db.transactions.get('tx-pp'))?.transferPeerId).toBeFalsy();
      expect((await db.transactions.get('pot-in'))?.transferPeerId).toBe('tx-pp');
    }, { timeout: 5000 });
    db.close();
  }, 30_000);

  it('#255 r4: a MINTED part-leg resolves its synthetic back-pointer — rich face + a real landing (the blank-screen glitch)', async () => {
    const legId = legacyMintId(partMirrorSourceId('tx-mm', 'mm2'));
    renderApp(`/transactions/${legId}`);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-r4m'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-mm', {
      accountId: 'demo_main', date: '2020-04-01', amountCents: -6000, currency: 'EUR',
      merchant: 'Mint split', catId: 'telecom', needsReview: 0,
      splits: [
        { id: 'mm1', catId: 'telecom', amountCents: 4000 },
        { id: 'mm2', catId: 'savingDeposit', amountCents: 2000, txType: 'saving', linkedAccountId: 'demo_save', transferPeerId: legId },
      ],
    });
    // the part-mirror leg's back-pointer is the source key ("rowId:partId"), not a row id;
    // it once rendered a bare link to an empty detail
    await repo.upsert('transaction', DEMO_SPACE_ID, legId, {
      accountId: 'demo_save', date: '2020-04-01', amountCents: 2000, currency: 'EUR',
      merchant: 'Minted leg', catId: 'savingDeposit', needsReview: 0,
      linkedAccountId: 'demo_main', transferPeerId: partMirrorSourceId('tx-mm', 'mm2'),
    });
    await screen.findByTestId('tx-detail-amount', {}, { timeout: 8000 });
    const peerRow = await waitFor(() => {
      const row = screen.getByTestId('tx-detail-peer');
      expect(row.textContent).toContain('Mint split');
      return row;
    }, { timeout: 8000 });
    expect(peerRow.textContent).toContain('20.00');
    fireEvent.click(peerRow);
    await waitFor(() => expect(screen.getByTestId('tx-part-countertx-row').textContent).toContain('Minted leg'), { timeout: 8000 });
    db.close();
  }, 30_000);

  it('a bogus tx id does not crash the screen', async () => {
    renderApp('/transactions/does-not-exist');
    // resolves to either the detail shell or a redirect back — must render something
    await waitFor(() => expect(document.body.textContent).not.toBe(''));
  });

  it('money that came in and still names a recurring cost shows it, to be taken out and nothing else', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('rec-in'), { trackOutbox: false });
    for (const [id, name] of [['rec-in', 'Gym'], ['rec-out', 'Phone']]) {
      await repo.upsert('recurring', DEMO_SPACE_ID, id, { name, kind: 'subscription', amountCents: 2_500, every: 'month', dueDay: 1, active: 1 });
    }
    await repo.upsert('transaction', DEMO_SPACE_ID, 'came-in', {
      accountId: 'demo_main', date: '2026-01-05', amountCents: 2_500, currency: 'EUR', merchant: 'Gym', catId: 'sport', recurringId: 'rec-in', needsReview: 0,
    });
    cleanup();
    renderApp('/transactions/came-in');
    fireEvent.click(await screen.findByTestId('tx-detail-recurring-row', {}, { timeout: 5000 }));
    await screen.findByTestId('tx-recurring-rec-in');
    expect(screen.queryByTestId('tx-recurring-rec-out')).toBeNull();
    expect(screen.queryByTestId('tx-recurring-create')).toBeNull();
    fireEvent.click(screen.getByTestId('tx-recurring-none'));
    await waitFor(async () => expect((await db.transactions.get('came-in'))?.recurringId).toBeFalsy(), { timeout: 5000 });
    db.close();
  }, 20_000);

  it('an expense attaches to a recurring cost and detaches again', async () => {
    renderApp('/transactions/dm6'); // dm6 is a demo expense
    await screen.findByTestId('screen-tx-detail');

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-att'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-gym', {
      name: 'Gym',
      kind: 'subscription',
      amountCents: 2499,
      every: 'month',
      dueDay: 10,
      active: 1,
    });

    fireEvent.click(await screen.findByTestId('tx-detail-recurring-row'));
    fireEvent.click(await screen.findByTestId('tx-recurring-rec-gym'));
    await waitFor(async () => expect((await db.transactions.get('dm6'))?.recurringId).toBe('rec-gym'), {
      timeout: 5000,
    });
    await waitFor(() => expect(screen.getByTestId('tx-detail-recurring-row').textContent).toContain('Gym'));

    fireEvent.click(screen.getByTestId('tx-detail-recurring-row'));
    fireEvent.click(await screen.findByTestId('tx-recurring-none'));
    await waitFor(async () => expect((await db.transactions.get('dm6'))?.recurringId).toBeFalsy(), { timeout: 5000 });
    db.close();
  }, 15_000);

  it.each([
    ['JPY', -1234],
    ['KWD', -1234],
    ['EUR', -1234],
  ])('a recurring cost offered on a payment in %s is shown in its own currency, one that names none in the space\'s', async (currency, amountCents) => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('rec-cur'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'acct-cur', {
      name: 'Travel card', type: 'checking', source: 'manual', currency, balanceCents: 0, openingCents: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'tx-cur', {
      accountId: 'acct-cur', date: '2026-07-14', amountCents, currency, merchant: 'Hostel', catId: 'groceries', needsReview: 0,
    });
    await seedRepo.upsert('recurring', DEMO_SPACE_ID, 'rec-cur', {
      name: 'Gym', kind: 'subscription', amountCents: 2499, every: 'month', dueDay: 10, active: 1,
    });
    await seedRepo.upsert('recurring', DEMO_SPACE_ID, 'rec-usd', {
      name: 'Cloud', kind: 'subscription', amountCents: 1500, currency: 'USD', every: 'month', dueDay: 11, active: 1,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/tx-cur');
    await screen.findByTestId('screen-tx-detail');

    fireEvent.click(await screen.findByTestId('tx-detail-recurring-row'));
    const offered = await screen.findByTestId('tx-recurring-rec-cur');
    expect(offered.textContent).toContain('€24.99');
    expect(screen.getByTestId('tx-recurring-rec-usd').textContent).toContain('$15.00');
  }, 15_000);
});

describe('counterparty account number on the detail screen', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  const seedTx = async (counterIban: string, id: string) => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-cp'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, id, {
      accountId: 'demo_main',
      date: '2026-07-01',
      amountCents: -2500,
      currency: 'EUR',
      merchant: 'Counterparty Test',
      catId: 'groceries',
      needsReview: 0,
      counterIban,
    });
    db.close();
  };

  it('#220: an unknown counterparty IBAN is a read-only DETAILS fact — no transaction-level editor anywhere', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await seedTx('NL99ELDR0000000042', 'tx-cp1');
    cleanup();
    renderApp('/transactions/tx-cp1');
    const row = (await screen.findByTestId('tx-detail-original-counter')) as HTMLButtonElement;
    expect(row.textContent).toContain('NL99ELDR0000000042');
    expect(row.disabled).toBe(true);
    expect(screen.queryByTestId('tx-detail-counterparty-row')).toBeNull();
    expect(screen.queryByTestId('tx-detail-counterparty-edit')).toBeNull();
    expect(screen.queryByTestId('tx-detail-kind-row')).toBeNull();
  }, 15_000);

  it('#220: a counterparty matching an own account stays in DETAILS — tappable for the account info, never an editor', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    // demo_save's IBAN, spaced differently — the join normalizes
    await seedTx('NL00DEMO0000000200', 'tx-cp2');
    cleanup();
    renderApp('/transactions/tx-cp2');
    // the IBAN paints first; the account match resolves async
    const row = (await screen.findByTestId('tx-detail-original-counter')) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByTestId('tx-detail-original-counter').textContent).toContain('Demo Savings'));
    expect(row.disabled).toBe(false);

    fireEvent.click(row);
    const sheet = await screen.findByTestId('counterparty-sheet');
    expect(sheet.textContent).toContain('NL00 DEMO 0000 0002 00'); // the account's own IBAN
  }, 15_000);
});

describe('TxTypeSheet via detail (demo tx dm6, groceries expense)', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('#133 r4: Set aside answered with the savings pot KEEPS its category; the pot leg mints', async () => {
    renderApp('/transactions/dm6');
    // the ◆ pick asks its counterparty on the spot; the user's category stays the story, the link makes it a movement
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => {
      expect(screen.getByTestId('tx-detail-category-row').textContent).toContain('Set aside');
    });
    expect(screen.getByTestId('tx-detail-category-row').textContent).toMatch(/52\.40/);
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.linkedAccountId).toBe('demo_save');
      expect(tx?.catId).toBe('savingDeposit');
      const mirror = await db.transactions.get(mintId('dm6', 'demo_save'));
      expect(mirror).toMatchObject({ accountId: 'demo_save', amountCents: 5240, catId: 'savingDeposit', transferPeerId: 'dm6' });
    });
    db.close();
  }, 15_000);

  it('#228: a spread offers NO special categories, and a lone ◆ pick claims the whole transaction', async () => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-groceries'));
    expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('');
    fireEvent.change(screen.getByTestId('part-cat-amount-0'), { target: { value: '40,00' } });
    // with two rows the picker hides the ◆ families: one special per (split) transaction, and it spans the whole
    fireEvent.click(screen.getByTestId('part-cat-add'));
    fireEvent.click(screen.getByTestId('part-cat-1'));
    await screen.findByTestId('catpicker-sweets');
    expect(screen.queryByTestId('catpicker-savingDeposit')).toBeNull();
    expect(screen.queryByTestId('catpicker-transferOut')).toBeNull();
    fireEvent.click(screen.getByTestId('catpicker-sweets'));
    expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('');
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.cats?.map((c) => c.catId)).toEqual(['groceries', 'sweets']);
      expect(tx?.linkedAccountId).toBeFalsy();
    }, { timeout: 8000 });

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    const editors = screen.getAllByTestId('part-cats-editor');
    const editor = editors.at(-1)!;
    fireEvent.click((await within(editor).findAllByTestId('part-cat-remove-1')).at(-1)!);
    fireEvent.click(within(editor).getByTestId('part-cat-0'));
    fireEvent.click((await screen.findAllByTestId('catpicker-savingDeposit')).at(-1)!);
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save'));
    expect((within(editor).getByTestId('part-cat-add') as HTMLButtonElement).disabled).toBe(true);
    expect(within(editor).getByTestId('part-cat-one-special')).toBeTruthy();
    fireEvent.click(within(editor).getByTestId('part-cat-save'));

    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.catId).toBe('savingDeposit');
      expect(tx?.linkedAccountId).toBe('demo_save');
      expect(tx?.cats ?? undefined).toBeUndefined();
      const mirror = await db.transactions.get(mintId('dm6', 'demo_save'));
      expect(mirror).toMatchObject({ accountId: 'demo_save', amountCents: 5240 });
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('the marked special category carries the flat-loan story (typed-splits v2)', async () => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    await screen.findByTestId('speccat-loanRepayment');
    fireEvent.click(screen.getByTestId('catpicker-loanRepayment'));

    // the ◆ pick opens the counterparty ask on the pick; walking away keeps the bare story (the review asks for it later)
    await screen.findByTestId('counter-accounts');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    await waitFor(() => {
      expect(screen.getByTestId('tx-detail-category-row').textContent).toContain('Repaid');
    });
    expect(screen.getByTestId('tx-detail-counter-row').textContent).toContain('No counter account');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.catId).toBe('loanRepayment');
      expect(tx?.linkedAccountId).toBeFalsy();
    });
    db.close();
  }, 15_000);

  it('the flat-loan question: a debt-family pick offers WHICH loan; picking one mints its leg (Q1)', async () => {
    // the lean demo carries no loans (rich seed skips under vitest) —
    // give the space one so the question has an answer
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('loanpick'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'lp_loan', {
      name: 'Phone plan loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -30_000, openingCents: -30_000,
    });
    seed.close();

    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-loanRepayment'));

    // the loan question is the counterparty question; no default pot answers it (#546)
    const loanId = 'lp_loan';
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId(`counter-pick-${loanId}`));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe(loanId));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.linkedAccountId).toBe(loanId);
      expect(tx?.catId).toBe('loanRepayment');
      expect((await db.transactions.get(mintId('dm6', loanId)))?.accountId).toBe(loanId);
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('#133 B: a manual counterparty forks — picking the existing row pairs both sides, mints nothing', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    // seed AFTER boot — the demo rows exist only once the app seeded
    const seed = new MunniDB('munni_demo');
    // and after the boot chain settled (#221): a mid-flight bare ◆ write would fold onto the default pot, clobbering the pick
    await waitFor(() => expect((globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain).toBeTruthy());
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('fork-seed'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'ms1', {
      name: 'Cash pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 10_000, openingCents: 10_000,
    });
    const dm6seed = await seed.transactions.get('dm6');
    // the other leg already lives on the pot: same size, same day, +sign
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dup1', {
      accountId: 'ms1', date: dm6seed!.date, amountCents: -dm6seed!.amountCents, currency: 'EUR',
      merchant: 'Moved in', catId: 'uncategorized', needsReview: 0,
    });
    // the row already on the pot is part of what it holds
    const potBalance = 10_000 - dm6seed!.amountCents;
    seed.close();

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-ms1'));

    // the wrapper is inert: the TxRow button inside takes the tap
    await screen.findByTestId('counter-fork');
    fireEvent.click((await screen.findByTestId('counter-dup-dup1')).querySelector('button')!);
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('ms1'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const src = await db.transactions.get('dm6');
      const picked = await db.transactions.get('dup1');
      expect(src?.linkedAccountId).toBe('ms1');
      expect(src?.transferPeerId).toBe('dup1');
      expect(picked?.linkedAccountId).toBe(src?.accountId);
      expect(picked?.transferPeerId).toBe('dm6');
      expect(picked?.catId).toBe('savingDeposit'); // the pot's stamp, by its sign
    }, { timeout: 8000 });
    expect(await db.transactions.get(mintId('dm6', 'ms1'))).toBeUndefined();
    expect((await shownBalance(db, 'ms1'))).toBe(potBalance);
    db.close();
  }, 20_000);

  it('picking the existing row pairs both sides or neither: the picked row failing to be written leaves the row as it was', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const seed = new MunniDB('munni_demo');
    await waitFor(() => expect((globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain).toBeTruthy());
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('fork-half'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'ms1', {
      name: 'Cash pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 10_000, openingCents: 10_000,
    });
    const dm6seed = await seed.transactions.get('dm6');
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dup1', {
      accountId: 'ms1', date: dm6seed!.date, amountCents: -dm6seed!.amountCents, currency: 'EUR',
      merchant: 'Moved in', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-ms1'));
    await screen.findByTestId('counter-fork');
    fireEvent.click((await screen.findByTestId('counter-dup-dup1')).querySelector('button')!);
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('ms1'));

    const db = new MunniDB('munni_demo');
    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'dup1') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click(screen.getByTestId('part-cat-save'));
      await waitFor(() => expect(refused).toBe(1), { timeout: 8000 });
      // a write of its own takes its turn after the pairing's
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    const src = await db.transactions.get('dm6');
    expect(src?.linkedAccountId ?? null).toBe(dm6seed!.linkedAccountId ?? null);
    expect(src?.transferPeerId ?? null).toBeNull();
    expect((await db.transactions.get('dup1'))?.transferPeerId ?? null).toBeNull();
    db.close();
  }, 20_000);

  it('#268: bulk after a specific pick runs the per-sibling counter queue', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('queue-seed'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'qs1', {
      name: 'Queue pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 10_000, openingCents: 10_000,
    });
    // two same-merchant expenses + one pot twin EACH
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dt1', {
      accountId: 'demo_main', date: '2026-02-01', amountCents: -500, currency: 'EUR',
      merchant: 'Queue Shop', catId: 'uncategorized', needsReview: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dt2', {
      accountId: 'demo_main', date: '2026-02-02', amountCents: -500, currency: 'EUR',
      merchant: 'Queue Shop', catId: 'uncategorized', needsReview: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'qc1', {
      accountId: 'qs1', date: '2026-02-01', amountCents: 500, currency: 'EUR',
      merchant: 'Pot in one', catId: 'uncategorized', needsReview: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'qc2', {
      accountId: 'qs1', date: '2026-02-02', amountCents: 500, currency: 'EUR',
      merchant: 'Pot in two', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/dt1');
    await screen.findByTestId('screen-tx-detail');

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-qs1'));
    await screen.findByTestId('counter-fork');
    fireEvent.click((await screen.findByTestId('counter-dup-qc1')).querySelector('button')!);
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('qs1'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    // #268: apply opens the per-transaction counter queue instead of copying the pick
    fireEvent.click(await screen.findByTestId('tx-detail-bulk-apply'));
    const context = await screen.findByTestId('counter-queue-context');
    expect(context.textContent).toContain('Queue Shop');
    expect(context.textContent).toContain('1/1');
    fireEvent.click((await screen.findByTestId('counter-dup-qc2')).querySelector('button')!);

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await db.transactions.get('dt1'))?.transferPeerId).toBe('qc1');
      const sibling = await db.transactions.get('dt2');
      expect(sibling?.catId).toBe('savingDeposit');
      expect(sibling?.linkedAccountId).toBe('qs1');
      expect(sibling?.transferPeerId).toBe('qc2');
      expect((await db.transactions.get('qc2'))?.transferPeerId).toBe('dt2');
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('the per-sibling counter queue pairs each sibling with its pick or not at all', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('queue-half'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'qs1', {
      name: 'Queue pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 10_000, openingCents: 10_000,
    });
    const shop = { accountId: 'demo_main', amountCents: -500, currency: 'EUR', merchant: 'Queue Shop', catId: 'uncategorized', needsReview: 0 as const };
    const pot = { accountId: 'qs1', amountCents: 500, currency: 'EUR', catId: 'uncategorized', needsReview: 0 as const };
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dt1', { ...shop, date: '2026-02-01' });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dt2', { ...shop, date: '2026-02-02' });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'qc1', { ...pot, date: '2026-02-01', merchant: 'Pot in one' });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'qc2', { ...pot, date: '2026-02-02', merchant: 'Pot in two' });
    seed.close();
    cleanup();
    renderApp('/transactions/dt1');
    await screen.findByTestId('screen-tx-detail');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-qs1'));
    await screen.findByTestId('counter-fork');
    fireEvent.click((await screen.findByTestId('counter-dup-qc1')).querySelector('button')!);
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('qs1'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    fireEvent.click(await screen.findByTestId('tx-detail-bulk-apply'));
    await screen.findByTestId('counter-queue-context');

    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.transactions.get('dt1'))?.transferPeerId).toBe('qc1'), { timeout: 8000 });
    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'qc2') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click((await screen.findByTestId('counter-dup-qc2')).querySelector('button')!);
      await waitFor(() => expect(refused).toBe(1), { timeout: 8000 });
      // a write of its own takes its turn after the pairing's
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    const sibling = await db.transactions.get('dt2');
    expect(sibling?.transferPeerId ?? null).toBeNull();
    expect(sibling?.linkedAccountId ?? null).toBeNull();
    expect((await db.transactions.get('qc2'))?.transferPeerId ?? null).toBeNull();
    // said on the queue itself, which stays on that payment: a second pick pairs the two
    expect((await screen.findByTestId('counter-queue-failed')).textContent).toContain('Not saved');
    expect(screen.getByTestId('counter-queue-context').textContent).toContain('1/1');
    fireEvent.click((await screen.findByTestId('counter-dup-qc2')).querySelector('button')!);
    await waitFor(async () => expect((await db.transactions.get('dt2'))?.transferPeerId).toBe('qc2'), { timeout: 8000 });
    expect((await db.transactions.get('qc2'))?.transferPeerId).toBe('dt2');
    db.close();
  }, 25_000);

  it('#133 B: the fork can also CREATE the counterpart — the mint, as always', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('fork-mint'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'ms2', {
      name: 'Second pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0,
    });
    const dm6seed = await seed.transactions.get('dm6');
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'dup2', {
      accountId: 'ms2', date: dm6seed!.date, amountCents: -dm6seed!.amountCents, currency: 'EUR',
      merchant: 'Maybe the leg', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    // generous waits: this file's writes and the boot chain contend under full-suite load
    await screen.findByTestId('counter-accounts', {}, { timeout: 8000 });
    fireEvent.click(await screen.findByTestId('counter-pick-ms2', {}, { timeout: 8000 }));
    await screen.findByTestId('counter-fork', {}, { timeout: 8000 });
    fireEvent.click(screen.getByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('ms2'), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const src = await db.transactions.get('dm6');
      expect(src?.linkedAccountId).toBe('ms2');
      expect((await db.transactions.get(mintId('dm6', 'ms2')))?.accountId).toBe('ms2');
    }, { timeout: 8000 });
    expect((await db.transactions.get('dup2'))?.linkedAccountId).toBeUndefined();
    db.close();
  }, 20_000);

  it('#255: the match sheet searches by title AND amount; a dead-end search says so', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const seed = new MunniDB('munni_demo');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('match-search'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'ms9', {
      name: 'Search pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0,
    });
    const dm6seed = await seed.transactions.get('dm6');
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'sr1', {
      accountId: 'ms9', date: dm6seed!.date, amountCents: -dm6seed!.amountCents, currency: 'EUR',
      merchant: 'Blue Coffee', catId: 'uncategorized', needsReview: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'sr2', {
      accountId: 'ms9', date: dm6seed!.date, amountCents: 777, currency: 'EUR',
      merchant: 'Yellow Bakery', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts', {}, { timeout: 8000 });
    fireEvent.click(await screen.findByTestId('counter-pick-ms9', {}, { timeout: 8000 }));
    await screen.findByTestId('counter-fork', {}, { timeout: 8000 });

    await screen.findByTestId('counter-match-search');
    fireEvent.change(screen.getByTestId('counter-match-search'), { target: { value: 'yellow' } });
    await waitFor(() => expect(document.querySelector('[data-testid$="-sr1"]')).toBeNull());
    expect(document.querySelector('[data-testid$="-sr2"]')).toBeTruthy();
    // narrow by AMOUNT (7,77 — comma notation like the row wears it)
    fireEvent.change(screen.getByTestId('counter-match-search'), { target: { value: '7,77' } });
    await waitFor(() => expect(document.querySelector('[data-testid$="-sr1"]')).toBeNull());
    expect(document.querySelector('[data-testid$="-sr2"]')).toBeTruthy();
    fireEvent.change(screen.getByTestId('counter-match-search'), { target: { value: 'zzz-nothing' } });
    await screen.findByTestId('counter-fork-empty');
  }, 20_000);

  it('the match sheet finds an amount written in its own currency’s decimals', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const seed = new MunniDB('munni_demo');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('match-currency'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'ms9', {
      name: 'Search pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0,
    });
    const date = (await seed.transactions.get('dm6'))!.date;
    for (const [id, currency] of [['sr-yen', 'JPY'], ['sr-euro', 'EUR'], ['sr-dinar', 'KWD']]) {
      await seedRepo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'ms9', date, amountCents: 1234, currency, merchant: 'Corner shop', catId: 'uncategorized', needsReview: 0,
      });
    }
    seed.close();

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    fireEvent.click(await screen.findByTestId('counter-pick-ms9', {}, { timeout: 8000 }));
    await screen.findByTestId('counter-match-search', {}, { timeout: 8000 });
    const found = () => ['sr-yen', 'sr-euro', 'sr-dinar'].filter((id) => document.querySelector(`[data-testid$="-${id}"]`));
    await waitFor(() => expect(found()).toEqual(['sr-yen', 'sr-euro', 'sr-dinar']));
    fireEvent.change(screen.getByTestId('counter-match-search'), { target: { value: '1234' } });
    await waitFor(() => expect(found()).toEqual(['sr-yen']));
    fireEvent.change(screen.getByTestId('counter-match-search'), { target: { value: '12,34' } });
    await waitFor(() => expect(found()).toEqual(['sr-euro']));
    fireEvent.change(screen.getByTestId('counter-match-search'), { target: { value: '1.234' } });
    await waitFor(() => expect(found()).toEqual(['sr-dinar']));
  }, 20_000);

  it('#546: no default answers a debt pick any more — the ATM pick pins the space\'s cash wallet', async () => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-loanRepayment'));
    await screen.findByTestId('counter-accounts');
    expect(screen.queryByTestId('counter-default')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-cashWithdraw'));
    fireEvent.click(await screen.findByTestId('counter-default'));
    const wallet = `defaultacct_cash_${DEMO_SPACE_ID}`;
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe(wallet));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.catId).toBe('cashWithdraw');
      expect(tx?.linkedAccountId).toBe(wallet);
      expect((await db.transactions.get(mintId('dm6', wallet)))?.accountId).toBe(wallet);
    }, { timeout: 8000 });
    expect(await db.accounts.get(`defaultacct_debtPayment_${DEMO_SPACE_ID}`)).toBeUndefined();
    db.close();
  }, 20_000);

  it('#152 r2: the ◆ Funding pick asks WHICH shared account — candidates filtered, pick keeps the story', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const seed = new MunniDB('munni_demo');
    await waitFor(() => expect((globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain).toBeTruthy());
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('fund-seed'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'fund1', {
      name: 'Family pot', type: 'funding', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0,
    });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'pot-loan', { name: 'Loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    seed.close();

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-fundingOut'));

    await screen.findByTestId('counter-pick-fund1', {}, { timeout: 8000 });
    expect(screen.queryByTestId('counter-default')).toBeNull();
    // the account the other space uses may be the pot itself; a loan never is
    expect(screen.getByTestId('counter-pick-demo_save')).toBeTruthy();
    expect(screen.queryByTestId('counter-pick-pot-loan')).toBeNull();
    fireEvent.click(screen.getByTestId('counter-pick-fund1'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('fund1'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('dm6');
      expect(tx?.linkedAccountId).toBe('fund1');
      expect(tx?.catId).toBe('fundingOut');
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('#152 r2: the original bank counterparty stays visible once the row points elsewhere', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const seed = new MunniDB('munni_demo');
    await waitFor(() => expect((globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain).toBeTruthy());
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    await seed.transactions.update('dm6', { counterIban: 'NL02ABNA0123456789' });
    seed.close();
    await waitFor(() => expect(screen.getByTestId('tx-detail-original-counter').textContent).toContain('NL02ABNA0123456789'));

    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => {
      expect(screen.getByTestId('tx-detail-original-counter').textContent).toContain('NL02ABNA0123456789');
    }, { timeout: 8000 });
  }, 20_000);
});

describe('ReimburseSection via detail (demo tx dm6, -€52.40)', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('#502: the picker jumps to the day of the expense — past the first page — and marks the row it lands on', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('jump502'), { trackOutbox: false });
    await seedRepo.batch(async () => {
      // a page and more of newer credits stand between the list's top and the expense's day
      for (let i = 0; i < 130; i += 1) {
        await seedRepo.upsert('transaction', DEMO_SPACE_ID, `newer502-${i}`, {
          accountId: 'demo_main', date: isoDaysAgo(1 + (i % 60)), amountCents: 1000 + i, currency: 'EUR',
          merchant: `Refund ${i}`, catId: 'reimburse', needsReview: 0,
        });
      }
      // the expense dm6 is 179 days old: this credit is one day off it
      await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'near502', {
        accountId: 'demo_main', date: isoDaysAgo(178), amountCents: 2500, currency: 'EUR',
        merchant: 'Payback near the day', catId: 'reimburse', needsReview: 0,
      });
    });
    seed.close();
    cleanup();
    // a page and more of rows through the coverage-instrumented picker: every step gets a real budget
    const slow = { timeout: 20_000 };
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('reimb-add', {}, slow));
    const picker = await screen.findByTestId('reimb-link-list', {}, slow);
    await waitFor(() => expect(picker.querySelectorAll('[data-jump-id]')).toHaveLength(120), slow);
    expect(picker.querySelector('[data-jump-id="near502"]')).toBeNull();
    fireEvent.click(screen.getByTestId('reimb-link-jump'));
    await waitFor(() => expect(picker.querySelector('[data-jump-id="near502"]')?.className).toContain('bg-accent-soft'), slow);
  }, 90_000);

  it('links a credit with a clamped partial amount, then unlinks it', async () => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('reimb-add'));

    const picker = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(picker.querySelector('[data-testid^="reimb-pick-"] [data-testid^="tx-row-"]')).toBeTruthy());
    fireEvent.click(picker.querySelector('[data-testid^="reimb-pick-"] [data-testid^="tx-row-"]')!);
    const amountInput = (await screen.findByTestId(/^reimb-amount-/)) as HTMLInputElement;
    expect(amountInput.value).toBe('52.40');
    expect(amountInput.getAttribute('aria-label')).toBe('Amount to link (EUR)');

    fireEvent.change(amountInput, { target: { value: '20,00' } });
    fireEvent.click(screen.getByTestId('reimb-impact-toggle'));
    const impact = screen.getByTestId('reimb-impact');
    expect(impact.textContent).toContain('€52.40 → €32.40');
    expect(impact.textContent).toContain('€0.00 → €20.00');
    fireEvent.click(screen.getByTestId('reimb-save'));

    await waitFor(() =>
      expect(screen.getByTestId('reimb-list').querySelector('[data-testid^="reimb-row-"]')?.textContent).toContain('€20.00'),
    );
    expect(screen.queryByTestId('reimb-summary')).toBeNull();
    expect(screen.queryByTestId('reimb-net')).toBeNull();
    expect(screen.getByTestId('tx-detail-amount').textContent).toContain('-€32.40');
    expect(screen.getByTestId('tx-detail-original-amount').textContent).toContain('-€52.40');

    // the gross partition lives in the whole row's own `cats` (an explicit `reimbursed` entry on both sides);
    // `splits` stays for real containers (#211)
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const expense = await db.transactions.get('dm6');
      const creditId = expense?.reimbursements?.[0]?.txId;
      const credit = creditId ? await db.transactions.get(creditId) : undefined;
      expect(expense?.cats?.reduce((s, x) => s + x.amountCents, 0)).toBe(5240);
      expect(expense?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(2000);
      expect(expense?.splits ?? undefined).toBeUndefined();
      expect(credit?.cats?.reduce((s, x) => s + x.amountCents, 0)).toBe(credit?.amountCents ?? 0);
      expect(credit?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(2000);
    });

    await waitFor(() =>
      expect(screen.getByTestId('reimb-list').querySelector('[data-testid^="reimb-unlink-"]')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('reimb-list').querySelector('[data-testid^="reimb-unlink-"]')!);
    await waitFor(() => {
      expect(screen.getByTestId('reimb-list').querySelector('[data-testid^="reimb-row-"]')).toBeNull();
      expect(screen.getByTestId('tx-detail-amount').textContent).toContain('-€52.40');
    });
    // the freed value lands on Uncategorized, not the original category
    await waitFor(async () => {
      const expense = await db.transactions.get('dm6');
      expect(expense?.cats?.find((s) => s.catId === 'uncategorized')?.amountCents).toBe(2000);
      expect(expense?.cats?.reduce((s, x) => s + x.amountCents, 0)).toBe(5240);
    });
    db.close();
  });

  it('links several credits in one gesture (user 2026-10-06): each pick carries its own amount within what the expense has left, the bar shows the composition, the second link from a pair defaults to what is still open', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('multi-seed'), { trackOutbox: false });
    // a dinner of 90 expected back, and two friends paying 40 and 30
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'mx1', {
      accountId: 'demo_main', date: '2026-05-10', amountCents: -9000, currency: 'EUR', merchant: 'Dinner for three', catId: 'expenseReimburse', needsReview: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'mc1', {
      accountId: 'demo_main', date: '2026-05-11', amountCents: 4000, currency: 'EUR', merchant: 'Tikkie Anna', catId: 'uncategorized', needsReview: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'mc2', {
      accountId: 'demo_main', date: '2026-05-12', amountCents: 3000, currency: 'EUR', merchant: 'Tikkie Bob', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();
    cleanup();

    renderApp('/transactions/mx1');
    fireEvent.click(await screen.findByTestId('reimb-add'));
    const picker = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(picker.querySelector('[data-testid="reimb-pick-mc1"] [data-testid^="tx-row-"]')).toBeTruthy());
    expect((screen.getByTestId('reimb-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(picker.querySelector('[data-testid="reimb-pick-mc1"] [data-testid^="tx-row-"]')!);
    expect((screen.getByTestId('reimb-amount-mc1') as HTMLInputElement).value).toBe('40.00');
    fireEvent.click(picker.querySelector('[data-testid="reimb-pick-mc2"] [data-testid^="tx-row-"]')!);
    expect((screen.getByTestId('reimb-amount-mc2') as HTMLInputElement).value).toBe('30.00');
    expect(screen.getByTestId('reimb-footer-line').textContent).toContain('€70.00');
    expect(screen.getByTestId('reimb-footer-line').textContent).toContain('€20.00');
    expect(screen.getByTestId('reimb-save').textContent).toContain('2');
    fireEvent.click(await screen.findByTestId('reimb-impact-toggle'));
    const impact = await screen.findByTestId('reimb-impact');
    expect(impact.textContent).toContain('€90.00 → €20.00');
    expect(impact.textContent).toContain('€0.00 → €40.00');
    expect(impact.textContent).toContain('€0.00 → €30.00');
    fireEvent.change(screen.getByTestId('reimb-amount-mc2'), { target: { value: '35,00' } });
    fireEvent.click(screen.getByTestId('reimb-save'));
    expect((await screen.findByTestId('reimb-amount-error')).textContent).toContain('€30.00');
    fireEvent.change(screen.getByTestId('reimb-amount-mc2'), { target: { value: '30,00' } });
    fireEvent.click(screen.getByTestId('reimb-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const expense = await db.transactions.get('mx1');
      expect(expense?.reimbursements).toEqual([{ txId: 'mc1', amountCents: 4000 }, { txId: 'mc2', amountCents: 3000 }]);
      expect(expense?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(7000);
      expect(expense?.cats?.find((s) => s.catId === 'expenseReimburse')?.amountCents).toBe(2000);
      const anna = await db.transactions.get('mc1');
      expect(anna?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(4000);
    }, { timeout: 8000 });
    // the second link from the same pair: what the settle left (20), not 20 minus the links again
    fireEvent.click(await screen.findByTestId('reimb-add'));
    const again = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(again.querySelector('[data-testid="reimb-pick-mc1"]')).toBeNull());
    db.close();
  }, 25_000);

  it('the second link from the same pair defaults to what the settle left, not minus the links again (user ss 2026-10-06)', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('second-seed'), { trackOutbox: false });
    // a 50 expected back, 20 of it settled already against a 100 credit
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'sx2', {
      accountId: 'demo_main', date: '2026-05-10', amountCents: -5000, currency: 'EUR', merchant: 'Kebab night', catId: 'expenseReimburse', needsReview: 0,
      reimbursements: [{ txId: 'sc2', amountCents: 2000 }],
      cats: [{ catId: 'expenseReimburse', amountCents: 3000 }, { catId: 'reimbursed', amountCents: 2000 }],
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'sc2', {
      accountId: 'demo_main', date: '2026-05-11', amountCents: 10_000, currency: 'EUR', merchant: 'Tikkie kebab', catId: 'reimburse', needsReview: 0,
      cats: [{ catId: 'reimburse', amountCents: 8000 }, { catId: 'reimbursed', amountCents: 2000 }],
    });
    seed.close();
    cleanup();

    renderApp('/transactions/sx2');
    fireEvent.click(await screen.findByTestId('reimb-add'));
    const picker = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(picker.querySelector('[data-testid="reimb-pick-sc2"] [data-testid^="tx-row-"]')).toBeTruthy());
    fireEvent.click(picker.querySelector('[data-testid="reimb-pick-sc2"] [data-testid^="tx-row-"]')!);
    expect((screen.getByTestId('reimb-amount-sc2') as HTMLInputElement).value).toBe('30.00');
    expect(screen.getByTestId('reimb-footer-line').textContent).toContain('€20.00');
    fireEvent.click(screen.getByTestId('reimb-save'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const expense = await db.transactions.get('sx2');
      expect(expense?.reimbursements).toEqual([{ txId: 'sc2', amountCents: 5000 }]);
      expect(expense?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(5000);
      const credit = await db.transactions.get('sc2');
      expect(credit?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(5000);
      expect(credit?.cats?.find((s) => s.catId === 'reimburse')?.amountCents).toBe(5000);
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('#233 r3: a SPREAD expense previews every touched slice — engine-true, untouched ones stay quiet', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('impact-seed'), { trackOutbox: false });
    // hotel 60 + groceries 40 spread; a 30 reimb must eat the largest slice (hotel) and leave groceries untouched (#235 order)
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'imp1', {
      accountId: 'demo_main', date: '2026-05-02', amountCents: -10_000, currency: 'EUR',
      merchant: 'Spread Hotel', catId: 'hotels', needsReview: 0,
      cats: [{ catId: 'hotels', amountCents: 6000 }, { catId: 'groceries', amountCents: 4000 }],
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'imp2', {
      accountId: 'demo_main', date: '2026-05-03', amountCents: 3000, currency: 'EUR',
      merchant: 'Refund thirty', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/imp1');
    fireEvent.click(await screen.findByTestId('reimb-add'));
    const picker = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(picker.querySelector('[data-testid="reimb-pick-imp2"] [data-testid^="tx-row-"]')).toBeTruthy());
    fireEvent.click(picker.querySelector('[data-testid="reimb-pick-imp2"] [data-testid^="tx-row-"]')!);
    const amountInput = (await screen.findByTestId(/^reimb-amount-/)) as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: '30,00' } });
    fireEvent.click(await screen.findByTestId('reimb-impact-toggle'));
    const impact = await screen.findByTestId('reimb-impact');
    expect(impact.textContent).toContain('€60.00 → €30.00');
    expect(impact.textContent).toContain('€0.00 → €30.00');
    expect(impact.textContent).not.toContain('€40.00');
    expect(impact.textContent).toContain('€30.00 → €0.00');
  }, 20_000);

  it('links an expense from the income side: the credit nets out and self-files as Reimbursement', async () => {
    // strip the salary's category so the self-filing rule may act
    const first = renderApp('/transactions/dm1');
    await screen.findByTestId('tx-detail-amount');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await db.transactions.update('dm1', { catId: 'uncategorized', needsReview: 1 });
    db.close();
    first.unmount();

    renderApp('/transactions/dm1');
    fireEvent.click(await screen.findByTestId('reimb-add-out'));
    const picker = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(picker.querySelector('[data-testid^="reimb-pick-"] [data-testid^="tx-row-"]')).toBeTruthy());
    fireEvent.click(picker.querySelector('[data-testid^="reimb-pick-"] [data-testid^="tx-row-"]')!);
    await screen.findByTestId(/^reimb-amount-/);
    fireEvent.click(screen.getByTestId('reimb-save'));

    await waitFor(() => expect(screen.getByTestId('tx-detail-original-amount').textContent).toContain('+€2,200.00'), { timeout: 5000 });
    expect(screen.getByTestId('tx-detail-amount').textContent).not.toContain('+€2,200.00');
    await waitFor(() => expect(screen.getByTestId('tx-detail-category-row').textContent).toContain('Reimbursed'));
    // a partial settlement leaves an open remainder the user files: no lock, settled slice pinned, one editable entry
    expect(screen.queryByTestId('tx-detail-cats-locked')).toBeNull();
    expect(screen.getByTestId('tx-detail-cat-uncategorized')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tx-detail-cats-edit'));
    await screen.findByTestId('part-cats-editor');
    expect(screen.getByTestId('part-cat-settled-0').textContent).toContain('Reimbursed');
    expect(screen.getByTestId('part-cat-0').textContent).toContain('Uncategorized');
    expect(screen.queryByTestId('part-cat-1')).toBeNull();
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-salary'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('tx-detail-categories').textContent).toContain('Salary'), { timeout: 8000 });
    expect(screen.getByTestId('tx-detail-categories').textContent).toContain('Reimbursed');
    expect(screen.queryByTestId('tx-detail-cats-locked')).toBeNull();

    await waitFor(() =>
      expect(screen.getByTestId('reimb-reverse').querySelector('[data-testid^="reimb-unlink-out-"]')).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId('reimb-reverse').querySelector('[data-testid^="reimb-unlink-out-"]')!);
    await waitFor(() => expect(screen.getByTestId('tx-detail-amount').textContent).toContain('+€2,200.00'));
  }, 15_000);

  it('money that came in and pays back less than it brought is filed once: the start-up pass finds nothing left to change', async () => {
    const first = renderApp('/transactions/dm1');
    await screen.findByTestId('tx-detail-amount');
    const db = new MunniDB('munni_demo');
    await db.transactions.update('dm1', { catId: 'uncategorized', needsReview: 1 });
    first.unmount();

    renderApp('/transactions/dm1');
    fireEvent.click(await screen.findByTestId('reimb-add-out'));
    const picker = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(picker.querySelector('[data-testid^="reimb-pick-"] [data-testid^="tx-row-"]')).toBeTruthy());
    fireEvent.click(picker.querySelector('[data-testid^="reimb-pick-"] [data-testid^="tx-row-"]')!);
    await screen.findByTestId(/^reimb-amount-/);
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(() => expect(screen.getByTestId('tx-detail-original-amount').textContent).toContain('+€2,200.00'), { timeout: 5000 });

    const saved = await db.transactions.get('dm1');
    expect(saved?.cats?.map((entry) => entry.catId).sort((a, b) => a.localeCompare(b))).toEqual(['reimbursed', 'uncategorized']);
    // the save and the pass that runs at every start share one answer: a second one flips the row's category after a reload
    const repo = new Repo(new DexieBackend(db), new HlcClock('settle-once'), { trackOutbox: false });
    expect(await normalizeReimbursements(new DexieBackend(db), repo)).toBe(0);
    expect((await db.transactions.get('dm1'))?.catId).toBe(saved?.catId);
    db.close();
  }, 15_000);

  it('#197: a split expense links per PART from the credit side — the root is never offered', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reimb-part'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'rsplit', {
      accountId: 'demo_main', date: '2026-07-01', amountCents: -6000, currency: 'EUR',
      merchant: 'Split Lunch', catId: 'restaurants', needsReview: 0,
      // #211: the explicit cats null marks these as parts for the boot fold
      cats: null as never,
      splits: [
        { id: 'rs1', catId: 'restaurants', amountCents: 4500 },
        { id: 'rs2', catId: 'groceries', amountCents: 1500 },
      ],
    });

    renderApp('/transactions/dm1');
    fireEvent.click(await screen.findByTestId('reimb-add-out'));
    const picker = await screen.findByTestId('reimb-link-list');
    // suggested may repeat the parts: take the list's copy
    await waitFor(() => expect(screen.queryAllByTestId('reimb-pick-rsplit-part-1').length).toBeGreaterThan(0), {
      timeout: 5000,
    });
    expect(picker.querySelector('[data-testid="reimb-pick-rsplit"]')).toBeNull();
    const partMark = screen.getAllByTestId('reimb-pick-rsplit-part-1').at(-1)!.querySelector('button')!;
    // a mark alone says nothing to a screen reader, and two parts of one payment would read the same without their category
    const otherMark = screen.getAllByTestId('reimb-pick-rsplit-part-0').at(-1)!.querySelector('button')!;
    expect(partMark.getAttribute('aria-label')).toMatch(/^Split Lunch · \S/);
    expect(otherMark.getAttribute('aria-label')).not.toBe(partMark.getAttribute('aria-label'));
    fireEvent.click(partMark);
    const amountInput = (await screen.findByTestId(/^reimb-amount-/)) as HTMLInputElement;
    expect(amountInput.value).toBe('15.00');
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(async () => {
      const row = await db.transactions.get('rsplit');
      expect(row?.reimbursements).toEqual([{ txId: 'dm1', amountCents: 1500, partId: 'rs2' }]);
      // #228: the settle lives on the part: its own cats carry the bookkeeping, no `reimbursed` pseudo-part joins the container
      const parts = row?.splits ?? [];
      expect(parts.map((p) => p.catId)).toEqual(['restaurants', 'groceries']);
      expect(parts.map((p) => p.amountCents)).toEqual([4500, 1500]);
      expect(parts[0].cats ?? undefined).toBeFalsy();
      expect(parts[1].cats).toMatchObject([{ catId: 'reimbursed', amountCents: 1500 }]);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('a split credit\'s parts in the picker wear their own payment\'s currency: yen, dinar and euro side by side', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reimb-cur'), { trackOutbox: false });
    for (const currency of ['JPY', 'KWD', 'EUR']) {
      await repo.upsert('transaction', DEMO_SPACE_ID, `csplit-${currency}`, {
        accountId: 'demo_main', date: '2026-07-02', amountCents: 8000, currency,
        merchant: `Refund ${currency}`, catId: 'reimburse', needsReview: 0,
        cats: null as never,
        splits: [
          { id: `${currency}-1`, catId: 'reimburse', amountCents: 3000 },
          { id: `${currency}-2`, catId: 'incomeOther', amountCents: 5000 },
        ],
      });
    }
    db.close();

    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('reimb-add'));
    await screen.findByTestId('reimb-link-list');
    const partText = async (currency: string) => {
      await waitFor(() => expect(screen.queryAllByTestId(`reimb-pick-csplit-${currency}-part-0`).length).toBeGreaterThan(0), { timeout: 5000 });
      return screen.getAllByTestId(`reimb-pick-csplit-${currency}-part-0`).at(-1)!.textContent;
    };
    expect(await partText('JPY')).toContain('¥3,000');
    expect(await partText('KWD')).toMatch(/KWD\s3\.000/);
    expect(await partText('EUR')).toContain('€30.00');
  }, 15_000);

  // a refund in dollars on the savings account, and the day's euro fixings the device keeps
  const seedDollarRefund = async (perEur: string | null) => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reimb-usd'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'usd-refund', {
      accountId: 'demo_save', date: isoDaysAgo(170), amountCents: 9000, currency: 'USD',
      merchant: 'Dollar refund', catId: 'reimburse', needsReview: 0,
    });
    if (perEur) await db.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [isoDaysAgo(170)]: { USD: perEur } }, asked: {} } });
    db.close();
  };
  const pickDollarRefund = async () => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('reimb-add'));
    await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(screen.queryAllByTestId('reimb-pick-usd-refund-check').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId('reimb-pick-usd-refund-check').at(-1)!);
  };
  const storedLink = async () => {
    const db = new MunniDB('munni_demo');
    const expense = await db.transactions.get('dm6');
    const credit = await db.transactions.get('usd-refund');
    db.close();
    return { link: expense?.reimbursements?.find((r) => r.txId === 'usd-refund'), expense, credit };
  };

  it('a euro expense links a dollar refund of another account: each side in its own currency, the dollar side an estimate at the refund’s day until typed over', async () => {
    await seedDollarRefund('1.1');
    await pickDollarRefund();
    expect(((await screen.findByTestId('reimb-amount-usd-refund')) as HTMLInputElement).value).toBe('52.40');
    const balances = async () => {
      const db = new MunniDB('munni_demo');
      const both = [await shownBalance(db, 'demo_main'), await shownBalance(db, 'demo_save')];
      db.close();
      return both;
    };
    const before = await balances();
    const counter = (await screen.findByTestId('reimb-counter-usd-refund')) as HTMLInputElement;
    expect(counter.getAttribute('aria-label')).toBe('In its own currency (USD)');
    expect(counter.value).toBe('57.64');
    expect(screen.getByTestId('reimb-counter-usd-refund-estimate').textContent).toContain('1.1');
    // a new amount on the euro side moves the estimate with it
    fireEvent.change(screen.getByTestId('reimb-amount-usd-refund'), { target: { value: '20,00' } });
    await waitFor(() => expect((screen.getByTestId('reimb-counter-usd-refund') as HTMLInputElement).value).toBe('22.00'));
    fireEvent.click(screen.getByTestId('reimb-save'));

    await waitFor(async () => expect((await storedLink()).link).toBeTruthy());
    const { link, expense, credit } = await storedLink();
    expect(link).toEqual({
      txId: 'usd-refund', amountCents: 2000, creditCents: 2200, creditCurrency: 'USD',
      fx: { derived: 'creditCents', rate: '1.1', on: isoDaysAgo(170), source: 'ECB' },
    });
    expect(expense?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(2000);
    expect(credit?.cats?.find((s) => s.catId === 'reimbursed')?.amountCents).toBe(2200);
    // linking across two accounts and two currencies moves neither account's balance
    expect(await balances()).toEqual(before);

    // a later fixing moves nothing that is stored
    const db = new MunniDB('munni_demo');
    await db.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [isoDaysAgo(170)]: { USD: '1.5' } }, asked: {} } });
    db.close();
    cleanup();
    renderApp('/transactions/dm6');
    await screen.findByTestId('reimb-list');
    expect((await storedLink()).link).toMatchObject({ amountCents: 2000, creditCents: 2200 });
  });

  it('typing the dollar side makes it the person’s figure: no estimate is kept', async () => {
    await seedDollarRefund('1.1');
    await pickDollarRefund();
    fireEvent.change(await screen.findByTestId('reimb-counter-usd-refund'), { target: { value: '58,00' } });
    expect(screen.queryByTestId('reimb-counter-usd-refund-estimate')).toBeNull();
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(async () => expect((await storedLink()).link).toEqual({ txId: 'usd-refund', amountCents: 5240, creditCents: 5800, creditCurrency: 'USD' }));
  });

  it('with no rate for the refund’s day the dollar side is empty and must be typed; more than the refund holds is refused', async () => {
    await seedDollarRefund(null);
    await pickDollarRefund();
    const counter = (await screen.findByTestId('reimb-counter-usd-refund')) as HTMLInputElement;
    expect(counter.value).toBe('');
    // an empty field shows a figure, not its name: the name is longer than the field and ran under the currency
    expect(counter.placeholder).toBe('0.00');
    expect((screen.getByTestId('reimb-amount-usd-refund') as HTMLInputElement).placeholder).toBe('0.00');
    expect(screen.getByTestId('reimb-counter-usd-refund-norate').textContent).toContain('USD');
    fireEvent.click(screen.getByTestId('reimb-save'));
    expect(screen.getByTestId('reimb-amount-error').textContent).toBeTruthy();
    fireEvent.change(counter, { target: { value: '95,00' } });
    fireEvent.click(screen.getByTestId('reimb-save'));
    expect(screen.getByTestId('reimb-amount-error').textContent).toContain('$90.00');
    fireEvent.change(counter, { target: { value: '50,00' } });
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(async () => expect((await storedLink()).link).toEqual({ txId: 'usd-refund', amountCents: 5240, creditCents: 5000, creditCurrency: 'USD' }));
  });

  it('a link whose second side cannot be written keeps both payments as they were, says so, and keeps the picks', async () => {
    await seedDollarRefund('1.1');
    await pickDollarRefund();
    await screen.findByTestId('reimb-counter-usd-refund');
    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'usd-refund') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click(screen.getByTestId('reimb-save'));
      await waitFor(() => expect(refused).toBe(1), { timeout: 8000 });
      expect((await screen.findByTestId('reimb-write-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    } finally {
      failing.mockRestore();
    }
    expect((await storedLink()).link).toBeUndefined();
    expect((screen.getByTestId('reimb-counter-usd-refund') as HTMLInputElement).value).toBe('57.64');
  });

  // a link written on the expense the way an earlier build or another device left it
  const linkOnDm6 = async (link: Record<string, unknown>) => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reimb-link'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'dm6', { reimbursements: [link] } as never);
    db.close();
    cleanup();
  };

  it('a link made earlier between the euro expense and a dollar refund has amounts to confirm on both payments and counts as nothing', async () => {
    await seedDollarRefund(null);
    await linkOnDm6({ txId: 'usd-refund', amountCents: 2000 });
    renderApp('/transactions/dm6');
    expect((await screen.findByTestId('reimb-confirm-usd-refund')).textContent).toContain('Amounts to confirm');
    expect(screen.getByTestId('tx-detail-amount').textContent).toContain('-€52.40');
    cleanup();
    renderApp('/transactions/usd-refund');
    expect((await screen.findByTestId('reimb-confirm-out-dm6')).textContent).toContain('Amounts to confirm');
    expect((await storedLink()).link).toEqual({ txId: 'usd-refund', amountCents: 2000 });
  });

  it('an estimated dollar side shows on both payments in its own currency until confirmed, and unlinking frees both', async () => {
    await seedDollarRefund('1.1');
    const fx = { derived: 'creditCents', rate: '1.1', on: isoDaysAgo(170), source: 'ECB' };
    await linkOnDm6({ txId: 'usd-refund', amountCents: 2000, creditCents: 2200, creditCurrency: 'USD', fx });
    renderApp('/transactions/usd-refund');
    await waitFor(() => expect(screen.getByTestId('reimb-reverse-dm6').textContent).toContain('$22.00'));
    expect(screen.getByTestId('reimb-estimate-out-dm6')).toBeTruthy();
    cleanup();
    renderApp('/transactions/dm6');
    await waitFor(() => expect(screen.getByTestId('reimb-row-usd-refund').textContent).toContain('$22.00'));
    expect(screen.getByTestId('reimb-row-usd-refund').textContent).toContain('€20.00');
    fireEvent.click(screen.getByTestId('reimb-confirm-amounts-usd-refund'));
    await waitFor(async () => expect((await storedLink()).link).toEqual({ txId: 'usd-refund', amountCents: 2000, creditCents: 2200, creditCurrency: 'USD' }));
    await waitFor(() => expect(screen.queryByTestId('reimb-estimate-usd-refund')).toBeNull());

    fireEvent.click(screen.getByTestId('reimb-unlink-usd-refund'));
    await waitFor(async () => {
      const { link, expense, credit } = await storedLink();
      expect(link).toBeUndefined();
      expect(expense?.cats?.find((s) => s.catId === 'reimbursed')).toBeUndefined();
      expect(credit?.cats?.find((s) => s.catId === 'reimbursed')).toBeUndefined();
    });
  }, 20_000);

  it('#197 r2 (user: "include the other side too"): a split CREDIT funds per PART — the link carries creditPartId', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reimb-cpart'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'csplit', {
      accountId: 'demo_main', date: '2026-07-02', amountCents: 8000, currency: 'EUR',
      merchant: 'Mixed refund', catId: 'reimburse', needsReview: 0,
      // #211: the explicit cats null marks these as parts for the boot fold
      cats: null as never,
      splits: [
        { id: 'cs1', catId: 'reimburse', amountCents: 3000 },
        { id: 'cs2', catId: 'incomeOther', amountCents: 5000 },
      ],
    });

    renderApp('/transactions/dm6'); // −€52.40 groceries expense
    fireEvent.click(await screen.findByTestId('reimb-add'));
    const picker = await screen.findByTestId('reimb-link-list');
    await waitFor(() => expect(screen.queryAllByTestId('reimb-pick-csplit-part-0').length).toBeGreaterThan(0), {
      timeout: 5000,
    });
    expect(picker.querySelector('[data-testid="reimb-pick-csplit"]')).toBeNull();
    fireEvent.click(screen.getAllByTestId('reimb-pick-csplit-part-0').at(-1)!.querySelector('button')!);
    const amountInput = (await screen.findByTestId(/^reimb-amount-/)) as HTMLInputElement;
    expect(amountInput.value).toBe('30.00');
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(async () => {
      const row = await db.transactions.get('dm6');
      expect(row?.reimbursements).toEqual([{ txId: 'csplit', amountCents: 3000, creditPartId: 'cs1' }]);
      const credit = await db.transactions.get('csplit');
      const parts = credit?.splits ?? [];
      expect(parts.map((p) => p.catId)).toEqual(['reimburse', 'incomeOther']);
      expect(parts.map((p) => p.amountCents)).toEqual([3000, 5000]);
      expect(parts[0].cats).toMatchObject([{ catId: 'reimbursed', amountCents: 3000 }]);
      expect(parts[1].cats ?? undefined).toBeFalsy();
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#228 feedback (user ss): the settled entry pins READ-ONLY in the editor, and a special still claims the whole', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-settled-sx'), { trackOutbox: false });
    // a settled Set-aside expense: −52.40 with €20.00 reimbursed, its pot named
    // (a bare special passed only by racing the #221 boot heal)
    await repo.upsert('transaction', DEMO_SPACE_ID, 'sx1', {
      accountId: 'demo_main', date: '2026-07-03', amountCents: -5240, currency: 'EUR',
      merchant: 'Vueling', catId: 'savingDeposit', needsReview: 0, linkedAccountId: 'demo_save',
      reimbursements: [{ txId: 'dm1', amountCents: 2000 }],
      cats: [{ catId: 'savingDeposit', amountCents: 3240 }, { catId: 'reimbursed', amountCents: 2000 }],
    });

    renderApp('/transactions/sx1');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    await screen.findByTestId('part-cats-editor');
    expect(screen.getByTestId('part-cat-settled-0').textContent).toContain('Reimbursed');
    expect(screen.getByTestId('part-cat-settled-0').querySelector('input')).toBeNull();
    expect(screen.getByTestId('part-cat-0').textContent).toContain('Set aside');
    expect(screen.queryByTestId('part-cat-1')).toBeNull();
    expect((screen.getByTestId('part-cat-amount-0') as HTMLInputElement).value).toBe('32.40');
    // the lone special still claims the whole: no rows can join it around the settled bookkeeping
    expect((screen.getByTestId('part-cat-add') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('part-cat-one-special')).toBeTruthy();

    // a regular pick frees the add door (regular + reimbursement is the one legal mix);
    // the pot narrows the picker to its family until cleared (#322)
    expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-clear-counter'));
    fireEvent.click(await screen.findByTestId('catpicker-groceries'));
    await waitFor(() => expect((screen.getByTestId('part-cat-add') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-add'));
    fireEvent.click(await screen.findByTestId('part-cat-1'));
    await screen.findByTestId('catpicker-sweets');
    expect(screen.queryByTestId('catpicker-savingDeposit')).toBeNull();
    fireEvent.click(screen.getByTestId('catpicker-sweets'));
    fireEvent.change(screen.getByTestId('part-cat-amount-0'), { target: { value: '20,00' } });
    fireEvent.change(screen.getByTestId('part-cat-amount-1'), { target: { value: '12,40' } });
    fireEvent.click(screen.getByTestId('part-cat-save'));

    await waitFor(async () => {
      const row = await db.transactions.get('sx1');
      expect(row?.cats?.map((c) => [c.catId, c.amountCents])).toEqual([
        ['groceries', 2000],
        ['sweets', 1240],
        ['reimbursed', 2000],
      ]);
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('#228 (user ss): a settled PART wears its NET — headline, Original row, and the sibling list', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-part-net'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'psplit', {
      accountId: 'demo_main', date: '2026-07-04', amountCents: 240_000, currency: 'EUR',
      merchant: 'Demo Corp BV', catId: 'salary', needsReview: 0,
      cats: null as never,
      splits: [
        { id: 'pp1', catId: 'salary', amountCents: 120_000, cats: [{ catId: 'salary', amountCents: 119_580 }, { catId: 'reimbursed', amountCents: 420 }] },
        { id: 'pp2', catId: 'incomeOther', amountCents: 120_000 },
      ],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pkoffie', {
      accountId: 'demo_main', date: '2026-07-05', amountCents: -420, currency: 'EUR',
      merchant: 'Koffie', catId: 'reimbursed', needsReview: 0,
      reimbursements: [{ txId: 'psplit', amountCents: 420, creditPartId: 'pp1' }],
      cats: [{ catId: 'reimbursed', amountCents: 420 }],
    });

    renderApp('/transactions/psplit');
    await waitFor(() => expect(screen.getByTestId('tx-detail-category-row').textContent).toContain('1,195.80'));
    fireEvent.click(screen.getByTestId('tx-detail-category-row'));
    await waitFor(() => expect(screen.getByTestId('tx-part-amount').textContent).toContain('1,195.80'));
    expect(screen.queryByTestId('tx-part-original')).toBeNull();
    expect(screen.queryByTestId('tx-part-net')).toBeNull();
    const siblings = screen.getByTestId('tx-part-siblings');
    expect(siblings.textContent).toContain('1,195.80');
    expect(siblings.textContent).toContain('1,200.00');
    expect(screen.getByTestId('tx-part-cat-settled-0').textContent).toContain('Reimbursed');
    db.close();
  }, 20_000);
});

describe('#809: the link screen suggests what the person marked as expected back', () => {
  beforeEach(async () => {
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('the shop paying back exactly the expected amount stands under Suggested; money from before the payment does not', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-809'), { trackOutbox: false });
    const row = { accountId: 'demo_main', currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'shop-paid', {
      ...row, date: isoDaysAgo(40), amountCents: -20_000, merchant: 'Example Webshop', catId: 'groceries',
      cats: [
        { catId: 'groceries', amountCents: 12_500 },
        { catId: 'expenseReimburse', amountCents: 7_500 },
      ],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'shop-back', { ...row, date: isoDaysAgo(28), amountCents: 7_500, merchant: 'Example Webshop', catId: 'uncategorized' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'early-in', { ...row, date: isoDaysAgo(50), amountCents: 300, merchant: 'Somebody Early', catId: 'reimburse' });
    db.close();

    renderApp('/transactions/shop-paid');
    fireEvent.click(await screen.findByTestId('reimb-add', {}, { timeout: 5000 }));
    const suggested = await screen.findByTestId('reimb-link-suggested', {}, { timeout: 5000 });
    expect(suggested.textContent).toContain('Example Webshop');
    expect(suggested.textContent).not.toContain('Somebody Early');
    // still there to pick by hand
    expect(screen.getByTestId('reimb-link-list').textContent).toContain('Somebody Early');
  }, 20_000);
});

describe('#814: a received reimbursement, in bulk and one by one', () => {
  beforeEach(async () => {
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  const storedRow = async (id: string) => {
    const db = new MunniDB('munni_demo');
    const row = await db.transactions.get(id);
    db.close();
    return row;
  };

  it('filing money that came in as a received reimbursement reaches the matching rows, and none of them keeps an account as its other side', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-814a'), { trackOutbox: false });
    await repo.upsert('account', DEMO_SPACE_ID, 'own-bank', { name: 'Other Bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    // both came in from the person's own other account and were read as a move between accounts
    const row = { accountId: 'demo_main', currency: 'EUR', needsReview: 0 as const, merchant: 'Sam Example', catId: 'transferIn', linkedAccountId: 'own-bank' };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'rb-a', { ...row, date: isoDaysAgo(30), amountCents: 75_000 });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'rb-b', { ...row, date: isoDaysAgo(20), amountCents: 40_000 });
    db.close();

    renderApp('/transactions/rb-a');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-clear-counter'));
    fireEvent.click((await screen.findAllByTestId('catpicker-reimburse')).at(-1)!);
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);

    const offer = await screen.findByTestId('tx-detail-bulk-offer', {}, { timeout: 5000 });
    expect(offer.textContent).toContain('1');
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));

    await waitFor(async () => expect((await storedRow('rb-b'))?.catId).toBe('reimburse'));
    expect((await storedRow('rb-b'))?.linkedAccountId ?? undefined).toBeUndefined();
    expect((await storedRow('rb-a'))?.linkedAccountId ?? undefined).toBeUndefined();

    // the matching row reads as money that came in, with no movement between accounts left on it
    cleanup();
    renderApp('/transactions/rb-b');
    await waitFor(() => expect(screen.getByTestId('tx-detail-category-row').textContent).toContain('Received reimbursement'), { timeout: 5000 });
    expect(screen.getByTestId('tx-detail-account-row')).toBeTruthy();
    expect(screen.queryByTestId('tx-detail-awaiting')).toBeNull();
  }, 25_000);

  it('after money that came in is linked to a payment, the matching rows come up one by one to be linked or skipped', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-814b'), { trackOutbox: false });
    const row = { accountId: 'demo_main', currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'paid-dinner', { ...row, date: isoDaysAgo(40), amountCents: -5_000, merchant: 'Dinner Place', catId: 'restaurants' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'paid-taxi', { ...row, date: isoDaysAgo(26), amountCents: -3_000, merchant: 'Taxi Example', catId: 'restaurants' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'back-1', { ...row, date: isoDaysAgo(38), amountCents: 5_000, merchant: 'Sam Example', catId: 'uncategorized' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'back-2', { ...row, date: isoDaysAgo(24), amountCents: 3_000, merchant: 'Sam Example', catId: 'uncategorized' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'back-3', { ...row, date: isoDaysAgo(10), amountCents: 2_000, merchant: 'Sam Example', catId: 'uncategorized' });
    db.close();

    renderApp('/transactions/back-1');
    fireEvent.click(await screen.findByTestId('reimb-add-out', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('reimb-pick-paid-dinner-check', {}, { timeout: 5000 }));
    fireEvent.click(screen.getByTestId('reimb-save'));

    // back on the payment's page: the link stands and the two matching rows are offered
    const offer = await screen.findByTestId('tx-detail-bulk-offer', {}, { timeout: 5000 });
    expect(offer.dataset.kind).toBe('link');
    expect(offer.textContent).toContain('2');
    expect((await storedRow('paid-dinner'))?.reimbursements?.[0]).toMatchObject({ txId: 'back-1', amountCents: 5_000 });
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));

    // the older one first, in the same picker, with its place in the walk
    const first = await screen.findByTestId('reimb-walk', {}, { timeout: 5000 });
    expect(first.textContent).toContain('1 of 2');
    expect(screen.getByTestId('reimb-link-anchor').textContent).toContain('€30.00');
    const taxi = await screen.findByTestId('reimb-pick-paid-taxi-check');
    // several rows can be linked at once, so each wears a square
    expect(taxi.querySelector<HTMLElement>('[data-mark]')?.dataset).toMatchObject({ mark: 'several', tick: 'off' });
    // a mark alone says nothing to a screen reader: the button is named after its payment
    expect(taxi.getAttribute('aria-label')).toBe('Taxi Example');
    fireEvent.click(taxi);
    await waitFor(() => expect(screen.getByTestId('reimb-pick-paid-taxi-check').querySelector<HTMLElement>('[data-mark]')?.dataset.tick).toBe('checked'));
    fireEvent.click(screen.getByTestId('reimb-save'));

    await waitFor(() => expect(screen.getByTestId('reimb-walk').textContent).toContain('2 of 2'), { timeout: 5000 });
    expect(screen.getByTestId('reimb-link-anchor').textContent).toContain('€20.00');
    // nothing picked from the row before is carried along
    expect((screen.getByTestId('reimb-save') as HTMLButtonElement).disabled).toBe(true);
    expect((await storedRow('paid-taxi'))?.reimbursements?.[0]).toMatchObject({ txId: 'back-2', amountCents: 3_000 });
    fireEvent.click(screen.getByTestId('reimb-walk-skip'));

    // the walk ends where it began, and does not offer itself again
    await waitFor(() => expect(screen.getByTestId('appbar-title').textContent).toContain('Sam Example'), { timeout: 5000 });
    expect(screen.queryByTestId('screen-reimb-link')).toBeNull();
    expect(screen.queryByTestId('tx-detail-bulk-offer')).toBeNull();
    expect((await storedRow('back-3'))?.catId).toBe('uncategorized');
    expect((await storedRow('back-2'))?.catId).toBe('reimbursed');
  }, 30_000);

  it('linking a payment to money that came in offers no walk: every other purchase at the shop would come up', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-814c'), { trackOutbox: false });
    const row = { accountId: 'demo_main', currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'shop-1', { ...row, date: isoDaysAgo(40), amountCents: -5_000, merchant: 'Example Webshop', catId: 'hobby' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'shop-2', { ...row, date: isoDaysAgo(30), amountCents: -6_000, merchant: 'Example Webshop', catId: 'hobby' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'shop-back', { ...row, date: isoDaysAgo(35), amountCents: 5_000, merchant: 'Example Webshop', catId: 'uncategorized' });
    db.close();

    renderApp('/transactions/shop-1');
    fireEvent.click(await screen.findByTestId('reimb-add', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('reimb-pick-shop-back-check', {}, { timeout: 5000 }));
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(async () => expect((await storedRow('shop-1'))?.reimbursements?.[0]).toMatchObject({ txId: 'shop-back' }), { timeout: 5000 });
    await screen.findByTestId('reimb-list', {}, { timeout: 5000 });
    expect(screen.queryByTestId('tx-detail-bulk-offer')).toBeNull();
  }, 25_000);
});

describe('#815: an account outside the space as the other side of a movement (demo tx dm6, -€52.40)', () => {
  beforeEach(async () => {
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  // a bank account of the person that this space does not show, and a hand-kept jar in another of their spaces
  const seedOutside = async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-outside'), { trackOutbox: false });
    await repo.upsert('account', 'feed-outside', 'out-bank', { name: 'Joint Checking', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('space', 'other-space', 'other-space', { name: 'Family', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'other-space', 'out-jar', { name: 'Holiday Jar', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    db.close();
  };
  const askCounterFor = async (catId: string) => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId(`catpicker-${catId}`));
    await screen.findByTestId('counter-accounts');
  };
  const stored = async () => {
    const db = new MunniDB('munni_demo');
    const tx = await db.transactions.get('dm6');
    const legs = (await db.transactions.toArray()).filter((row) => row.deleted === 0 && (row.transferPeerId === 'dm6' || [mintId('dm6', 'out-bank'), mintId('dm6', 'out-jar')].includes(row.id)));
    db.close();
    return { tx, legs };
  };

it('the sheet lists the person’s accounts outside the space under their own heading; one of those is linked by name only', async () => {
    await seedOutside();
    await askCounterFor('transferOut');
    const outside = await screen.findByTestId('counter-outside');
    expect(within(outside).getByTestId('counter-pick-out-bank').textContent).toContain('Joint Checking');
    // a plain transfer goes to a payment account: a savings jar is not one, inside the space or outside it
    expect(within(outside).queryByTestId('counter-pick-out-jar')).toBeNull();
    expect(screen.getByTestId('counter-outside-title').textContent).toBe('Not in this space');
    expect(within(screen.getByTestId('counter-accounts')).queryByTestId('counter-pick-out-bank')).toBeNull();

    fireEvent.click(within(outside).getByTestId('counter-pick-out-bank'));
    // nothing to make or to point at on an account this space does not show
    expect(screen.queryByTestId('counter-fork')).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('out-bank'));
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);

    await waitFor(async () => expect((await stored()).tx?.linkedAccountId).toBe('out-bank'));
    const { tx, legs } = await stored();
    expect(tx?.catId).toBe('transferOut');
    expect(tx?.transferPeerId ?? undefined).toBeUndefined();
    expect(legs).toEqual([]);

    // the movement names the account and says where it stands; no other row is awaited, offered or asked for
    await waitFor(() => expect(screen.getByTestId('tx-detail-linked-account').textContent).toContain('Joint Checking'));
    expect(screen.getByTestId('tx-detail-linked-outside').textContent).toBe('Not in this space');
    expect(screen.queryByTestId('tx-detail-awaiting')).toBeNull();
    expect(screen.queryByTestId('tx-detail-pick-counter')).toBeNull();
    expect(screen.queryByTestId('tx-detail-create-counter')).toBeNull();
  }, 20_000);

  it('a hand-kept account of another space gets no row of this payment, and the payment can go back to an expense and name it again', async () => {
    await seedOutside();
    // "Set aside" asks for a savings account: the jar is one, the bank account is not
    await askCounterFor('savingDeposit');
    const outside = await screen.findByTestId('counter-outside');
    expect(within(outside).queryByTestId('counter-pick-out-bank')).toBeNull();
    // the space's own jar stays in the space's list, the other one under the heading
    expect(within(screen.getByTestId('counter-accounts')).getByTestId('counter-pick-demo_save')).toBeTruthy();
    expect(within(outside).queryByTestId('counter-pick-demo_save')).toBeNull();
    expect(within(screen.getByTestId('counter-accounts')).queryByTestId('counter-pick-out-jar')).toBeNull();
    // a hand-kept account says which of the person's spaces keeps it
    expect(within(outside).getByTestId('counter-pick-out-jar').textContent).toContain('in Family');
    fireEvent.click(within(outside).getByTestId('counter-pick-out-jar'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('out-jar'));
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(async () => expect((await stored()).tx?.linkedAccountId).toBe('out-jar'));
    expect((await stored()).legs).toEqual([]);
    await waitFor(() => expect(screen.getByTestId('tx-detail-linked-outside')).toBeTruthy());
    expect(screen.queryByTestId('tx-detail-create-counter')).toBeNull();

    // an ordinary expense again, and then set aside once more: the jar is still there to pick
    fireEvent.click(screen.getByTestId('tx-detail-cats-edit'));
    fireEvent.click((await screen.findAllByTestId('part-cat-0')).at(-1)!);
    // as with an account of the space: the link narrows the list to what the account can mean, and is let go first
    fireEvent.click(await screen.findByTestId('catpicker-clear-counter'));
    fireEvent.click((await screen.findAllByTestId('catpicker-groceries')).at(-1)!);
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(async () => expect((await stored()).tx?.linkedAccountId ?? undefined).toBeUndefined());
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click((await screen.findAllByTestId('part-cat-0')).at(-1)!);
    fireEvent.click((await screen.findAllByTestId('catpicker-savingDeposit')).at(-1)!);
    expect(within(await screen.findByTestId('counter-outside')).getByTestId('counter-pick-out-jar')).toBeTruthy();
  }, 25_000);

  it('money filed as Funding names the savings account of the other space, stays Funding, and leaves that space as it was', async () => {
    await seedOutside();
    const db = new MunniDB('munni_demo');
    await fromAnotherDevice('munni_demo', async (repo) => {
      // a savings account of the bank, shown in the other space alone: the bank itself calls it a checking account
      await repo.upsert('account', 'feed-jar', 'out-save', { name: 'Shared Savings', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
      await repo.upsert('accountLink', 'other-space', accountLinkId('other-space', 'feed-jar'), { feedSpaceId: 'feed-jar', accountId: 'out-save', type: 'savings', archived: 0 });
      await repo.upsert('transaction', 'feed-jar', 'their-side', { accountId: 'out-save', date: isoDaysAgo(1), amountCents: 5_240, currency: 'EUR', merchant: 'Arrived' });
      await repo.upsert('txMeta', 'other-space', txMetaId('other-space', 'their-side'), { txId: 'their-side', catId: 'savingDeposit', needsReview: 0 });
    });
    const theirs = async () => [await db.txMeta.where('spaceId').equals('other-space').toArray(), await db.transactions.filter((row) => row.accountId === 'out-save').toArray()];
    const before = await theirs();
    await askCounterFor('fundingOut');
    const outside = await screen.findByTestId('counter-outside');
    expect(screen.getByTestId('counter-outside-title').textContent).toBe('Not in this space');
    expect(within(outside).getByTestId('counter-pick-out-save').textContent).toContain('Savings');
    fireEvent.click(within(outside).getByTestId('counter-pick-out-save'));
    expect(screen.queryByTestId('counter-fork')).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('out-save'));
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(async () => expect((await db.transactions.get('dm6'))?.linkedAccountId).toBe('out-save'));
    expect((await db.transactions.get('dm6'))?.catId).toBe('fundingOut');
    expect((await db.transactions.get('dm6'))?.transferPeerId ?? undefined).toBeUndefined();
    expect(await theirs()).toEqual(before);
    db.close();
  }, 25_000);

  it('a part that names an account outside the space says so, and gets no row and no counter transaction', async () => {
    await seedOutside();
    renderApp('/transactions');
    await screen.findByTestId('screen-transactions');
    await waitFor(() => expect((globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain).toBeTruthy());
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-part-out'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-out', {
      accountId: 'demo_main', date: '2020-03-01', amountCents: -6000, currency: 'EUR',
      merchant: 'Two stories', catId: 'telecom', needsReview: 0,
      splits: [
        { id: 'op1', catId: 'telecom', amountCents: 4000 },
        { id: 'op2', catId: 'savingDeposit', amountCents: 2000, txType: 'saving' },
      ],
    });
    await screen.findByTestId('tx-parts-tx-out', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-part-row-tx-out-1'));
    fireEvent.click(await screen.findByTestId('tx-part-counter-row'));
    fireEvent.click(within(await screen.findByTestId('counter-outside')).getByTestId('counter-pick-out-jar'));
    expect(screen.queryByTestId('counter-fork')).toBeNull();
    await waitFor(async () => expect((await db.transactions.get('tx-out'))?.splits?.find((part) => part.id === 'op2')?.linkedAccountId).toBe('out-jar'), { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId('tx-part-counter-row').textContent).toContain('Holiday Jar'));
    expect(screen.getByTestId('tx-part-counter-outside').textContent).toBe('Not in this space');
    expect(screen.queryByTestId('tx-part-countertx-row')).toBeNull();
    expect((await db.transactions.get('tx-out'))?.splits?.find((part) => part.id === 'op2')?.transferPeerId ?? undefined).toBeUndefined();
    expect(await db.transactions.get(mintId(partMirrorSourceId('tx-out', 'op2'), 'out-jar'))).toBeUndefined();
    db.close();
  }, 25_000);

  it('an account this device cannot read is named as one outside the space, and nothing is awaited on it', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-unread'), { trackOutbox: false });
    renderApp('/transactions/dm6');
    await screen.findByTestId('tx-detail-cats-edit');
    await repo.upsert('transaction', DEMO_SPACE_ID, 'dm6', { catId: 'transferOut', linkedAccountId: 'somebody-elses-account' });
    db.close();
    cleanup();
    renderApp('/transactions/dm6');
    await waitFor(() => expect(screen.getByTestId('tx-detail-linked-account').textContent).toBe('An account outside this space'), { timeout: 5000 });
    expect(screen.queryByTestId('tx-detail-awaiting')).toBeNull();
    expect(screen.queryByTestId('tx-detail-create-counter')).toBeNull();
  }, 15_000);

  it('a payment onto a hand-kept loan kept in another currency asks for the amount on the loan when no rate is known; the typed amount moves it', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-fx-leg'), { trackOutbox: false });
    renderApp('/transactions/dm6');
    await screen.findByTestId('tx-detail-cats-edit');
    await repo.upsert('account', DEMO_SPACE_ID, 'usd-loan', {
      name: 'Dollar loan', type: 'loan', source: 'manual', currency: 'USD', balanceCents: -100_000, openingCents: -100_000,
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'fx-pay', {
      accountId: 'demo_main', date: isoDaysAgo(2), amountCents: -5_000, currency: 'EUR', merchant: 'Loan instalment', catId: 'loanRepayment', linkedAccountId: 'usd-loan', needsReview: 0,
    });
    cleanup();
    renderApp('/transactions/fx-pay');
    expect((await screen.findByTestId('tx-detail-leg-needed', {}, { timeout: 5000 })).textContent).toContain('Dollar loan');
    // asked for once: the field does not ask again, and a zero gets a note of its own instead
    expect(screen.queryByTestId('tx-detail-leg-cents-norate')).toBeNull();
    fireEvent.change(screen.getByTestId('tx-detail-leg-cents'), { target: { value: '0' } });
    expect((await screen.findByTestId('tx-detail-leg-cents-blocker')).textContent).toBe('Enter an amount above zero');
    expect(screen.queryByTestId('tx-detail-leg-needed')).toBeNull();
    fireEvent.change(screen.getByTestId('tx-detail-leg-cents'), { target: { value: '54,10' } });
    await waitFor(() => expect(screen.queryByTestId('tx-detail-leg-needed')).toBeNull());
    fireEvent.click(screen.getByTestId('tx-detail-create-counter'));
    await waitFor(async () => {
      expect(await db.transactions.get(mintId('fx-pay', 'usd-loan'))).toMatchObject({ accountId: 'usd-loan', amountCents: 5_410, currency: 'USD' });
      expect(await shownBalance(db, 'usd-loan')).toBe(-94_590);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('the other side on a bank account is made by hand from the awaiting row, once, and the payment names it', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-bank-leg'), { trackOutbox: false });
    renderApp('/transactions/dm6');
    await screen.findByTestId('tx-detail-cats-edit');
    await repo.upsert('account', DEMO_SPACE_ID, 'own-bank', { name: 'Own bank', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0, balanceAsOf: isoDaysAgo(2) });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'bank-pay', {
      accountId: 'demo_main', date: isoDaysAgo(2), amountCents: -5_123, currency: 'EUR', merchant: 'To my bank', catId: 'transferOut', linkedAccountId: 'own-bank', needsReview: 0,
    });
    cleanup();
    renderApp('/transactions/bank-pay');
    await screen.findByTestId('tx-detail-awaiting', {}, { timeout: 5000 });
    const create = screen.getByTestId('tx-detail-create-counter');
    fireEvent.click(create);
    fireEvent.click(create);
    await screen.findByTestId('tx-detail-peer', {}, { timeout: 5000 });
    const entry = mintId('bank-pay', 'own-bank');
    expect((await db.transactions.toArray()).filter((row) => row.accountId === 'own-bank').map((row) => row.id)).toEqual([entry]);
    expect(await db.transactions.get(entry)).toMatchObject({ amountCents: 5_123, inBalance: 1, enteredAt: expect.any(String), transferPeerId: 'bank-pay' });
    expect(await db.transactions.get('bank-pay')).toMatchObject({ transferPeerId: entry });
    db.close();
  }, 20_000);

  it('an entry deleted while its payment goes on naming it is offered again', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-gone-leg'), { trackOutbox: false });
    renderApp('/transactions/dm6');
    await screen.findByTestId('tx-detail-cats-edit');
    const entry = mintId('gone-pay', 'demo_save');
    await repo.upsert('transaction', DEMO_SPACE_ID, entry, { accountId: 'demo_save', date: isoDaysAgo(2), amountCents: 5_123, currency: 'EUR', merchant: 'Aside', needsReview: 0, transferPeerId: 'gone-pay' });
    await repo.remove('transaction', DEMO_SPACE_ID, entry);
    await repo.upsert('transaction', DEMO_SPACE_ID, 'gone-pay', {
      accountId: 'demo_main', date: isoDaysAgo(2), amountCents: -5_123, currency: 'EUR', merchant: 'Aside', catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: entry, needsReview: 0,
    });
    cleanup();
    renderApp('/transactions/gone-pay');
    fireEvent.click(await screen.findByTestId('tx-detail-create-counter', {}, { timeout: 5000 }));
    await waitFor(async () => expect(await db.transactions.get(entry)).toMatchObject({ deleted: 0, amountCents: 5_123, transferPeerId: 'gone-pay' }), { timeout: 5000 });
    db.close();
  }, 20_000);

  it('an amount a rate worked out says so: on the row\'s own page with the rate, and where the payment shows it as its other side', async () => {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-fx-mark'), { trackOutbox: false });
    renderApp('/transactions/dm6');
    await screen.findByTestId('tx-detail-cats-edit');
    const day = isoDaysAgo(2);
    const legId = legacyMintId('fx-est');
    await repo.upsert('account', DEMO_SPACE_ID, 'usd-loan', {
      name: 'Dollar loan', type: 'loan', source: 'manual', currency: 'USD', balanceCents: -100_000, openingCents: -100_000,
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'fx-est', {
      accountId: 'demo_main', date: day, amountCents: -20_000, currency: 'EUR', merchant: 'Loan payment', catId: 'loanRepayment', linkedAccountId: 'usd-loan', transferPeerId: legId, needsReview: 0,
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, legId, {
      accountId: 'usd-loan', date: day, amountCents: 21_700, currency: 'USD', merchant: 'Loan payment', catId: 'loanRepayment', linkedAccountId: 'demo_main', transferPeerId: 'fx-est', needsReview: 0,
      fx: { derived: 'amountCents', rate: '1.085', on: day, source: 'ECB' },
    });
    cleanup();
    renderApp(`/transactions/${legId}`);
    await waitFor(() => expect(screen.getByTestId('tx-detail-amount').textContent).toBe('≈ +$217.00'), { timeout: 5000 });
    const note = screen.getByTestId('tx-detail-estimate').textContent ?? '';
    expect(note).toContain('Estimate at 1.085 (ECB, ');
    expect(note).not.toContain(day);
    expect(screen.queryByTestId('tx-detail-recorded-amount')).toBeNull();

    cleanup();
    renderApp('/transactions/fx-est');
    await waitFor(() => expect(screen.getByTestId('tx-detail-peer').textContent).toContain('Dollar loan'), { timeout: 5000 });
    const peerRow = screen.getByTestId('tx-detail-peer');
    expect(peerRow.textContent).toContain('≈ +$217.00');
    expect(peerRow.textContent).not.toContain(day);
    // the payment itself is what the bank said: no mark, no rate line
    expect(screen.getByTestId('tx-detail-amount').textContent).toBe('-€200.00');
    expect(screen.queryByTestId('tx-detail-estimate')).toBeNull();
    db.close();
  }, 20_000);
});

describe('SplitEditorSheet via detail (demo tx dm6, -€52.40)', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('#211: split categories spread ONE transaction — no container, features stay, collapse restores', async () => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-add'));

    // Done stays tappable but refuses while the remainder stands (#195)
    fireEvent.change(screen.getByTestId('part-cat-amount-0'), { target: { value: '30,00' } });
    const remainder = await screen.findByTestId('part-cat-remainder');
    expect(remainder.textContent).toContain('€22.40');
    fireEvent.click(screen.getByTestId('part-cat-save'));
    expect(screen.getByTestId('part-cats-editor')).toBeTruthy();
    expect(screen.getByTestId('part-cat-save').getAttribute('aria-invalid')).toBe('true');

    fireEvent.click(screen.getByTestId('part-cat-1'));
    fireEvent.click(await screen.findByTestId('catpicker-restaurants'));
    fireEvent.click(screen.getByTestId('part-cat-remainder'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const catBlock = await screen.findByTestId('tx-detail-categories');
    await waitFor(() => expect(catBlock.textContent).toContain('€30.00'));
    expect(catBlock.textContent).toContain('€22.40');
    await screen.findByTestId('tx-detail-cat-restaurants');
    expect(screen.getByTestId('tx-detail-cats-edit')).toBeTruthy();
    expect(screen.getByTestId('tx-detail-recurring-row')).toBeTruthy();
    expect(screen.queryByTestId('tx-detail-manage-splits')).toBeNull();

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await db.transactions.get('dm6');
      expect(row?.cats).toEqual([
        { catId: 'groceries', amountCents: 3000 },
        { catId: 'restaurants', amountCents: 2240 },
      ]);
      expect(row?.splits ?? undefined).toBeUndefined();
      expect(row?.catId).toBe('groceries');
    }, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('tx-detail-cats-edit'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(await screen.findByTestId('part-cat-remove-1'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.queryByTestId('tx-detail-cat-restaurants')).toBeNull());
    await waitFor(async () => {
      expect((await db.transactions.get('dm6'))?.cats ?? undefined).toBeUndefined();
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#141: an exact-euros split reaches ONLY same-amount siblings (r2 user rule)', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-splitbulk'), { trackOutbox: false });
    const dm6 = await db.transactions.get('dm6');
    await repo.upsert('transaction', DEMO_SPACE_ID, 'sib-exact', {
      accountId: 'demo_main', date: '2020-04-01', amountCents: -5240, currency: 'EUR',
      merchant: dm6?.merchant ?? '', catId: 'groceries', needsReview: 0,
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'sib-half', {
      accountId: 'demo_main', date: '2020-04-02', amountCents: -2620, currency: 'EUR',
      merchant: dm6?.merchant ?? '', catId: 'groceries', needsReview: 0,
    });

    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-add'));
    fireEvent.change(screen.getByTestId('part-cat-amount-0'), { target: { value: '30,00' } });
    fireEvent.click(screen.getByTestId('part-cat-1'));
    fireEvent.click(await screen.findByTestId('catpicker-restaurants'));
    fireEvent.click(screen.getByTestId('part-cat-remainder'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    // exact-euros spread: the bar arms with the same-amount sibling only; the half-size sibling stays untouched (#141)
    await screen.findByTestId('tx-detail-bulk-offer', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));
    await waitFor(async () => {
      const sib = await db.transactions.get('sib-exact');
      expect(sib?.cats?.map((s) => s.amountCents)).toEqual([3000, 2240]);
      expect(sib?.cats?.[1]?.catId).toBe('restaurants');
      expect(sib?.splits ?? undefined).toBeUndefined();
      expect(sib?.needsReview).toBe(0);
    }, { timeout: 5000 });
    const half = await db.transactions.get('sib-half');
    expect(half?.cats ?? undefined).toBeUndefined();
    db.close();
  }, 15_000);

  it('a percent split saved again keeps a part’s own spread of categories', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-pctspread'), { trackOutbox: false });
    const spread = [{ catId: 'groceries', amountCents: 4000 }, { catId: 'restaurants', amountCents: 2000 }];
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pct413', {
      accountId: 'demo_main', date: '2020-04-03', amountCents: -10_000, currency: 'EUR', merchant: 'Market hall', catId: 'groceries', needsReview: 0,
      splits: [
        { id: 'p1', catId: 'groceries', amountCents: 6000, pct: 60, cats: spread },
        { id: 'p2', catId: 'clothing', amountCents: 4000, pct: 40 },
      ],
    });
    cleanup();

    renderApp('/transactions/pct413');
    fireEvent.click(await screen.findByTestId('tx-detail-manage-splits'));
    await waitFor(() => expect((screen.getByTestId('split-amount-0') as HTMLInputElement).value).toBe('60'));
    fireEvent.change(screen.getByTestId('split-label-1'), { target: { value: 'Shirt' } });
    fireEvent.click(screen.getByTestId('split-save'));
    fireEvent.click(await screen.findByTestId('split-apply'));
    await waitFor(async () => expect((await db.transactions.get('pct413'))?.splits?.[1]?.label).toBe('Shirt'), { timeout: 5000 });
    expect((await db.transactions.get('pct413'))?.splits?.[0]).toMatchObject({ id: 'p1', amountCents: 6000, pct: 60, cats: spread });

    // to amounts and back to percent: the spread rides along both ways
    fireEvent.click(await screen.findByTestId('tx-detail-manage-splits'));
    await waitFor(() => expect((screen.getByTestId('split-amount-0') as HTMLInputElement).value).toBe('60'));
    fireEvent.click(screen.getByTestId('split-mode-amount'));
    expect((screen.getByTestId('split-amount-0') as HTMLInputElement).value).toBe('40.00');
    // 40,00 with the 20,00 beside it and the other part's 40,00: nothing is left over
    expect(screen.queryByTestId('split-remainder')).toBeNull();
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    expect((screen.getByTestId('split-amount-0') as HTMLInputElement).value).toBe('60');
    fireEvent.change(screen.getByTestId('split-label-1'), { target: { value: 'Shirts' } });
    fireEvent.click(screen.getByTestId('split-save'));
    fireEvent.click(await screen.findByTestId('split-apply'));
    await waitFor(async () => expect((await db.transactions.get('pct413'))?.splits?.[1]?.label).toBe('Shirts'), { timeout: 5000 });
    expect((await db.transactions.get('pct413'))?.splits?.[0]).toMatchObject({ amountCents: 6000, pct: 60, cats: spread });
    db.close();
  }, 30_000);

  it('amounts switched to percent and back are the same amounts, to the cent', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-thirds'), { trackOutbox: false });
    const row = { accountId: 'demo_main', date: '2020-04-05', currency: 'EUR', merchant: 'Made-up dinner for three', catId: 'groceries', needsReview: 0 as const };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'thirds', {
      ...row,
      amountCents: -10_000,
      splits: [{ id: 'p1', catId: 'groceries', amountCents: 3333 }, { id: 'p2', catId: 'restaurants', amountCents: 3333 }, { id: 'p3', catId: 'clothing', amountCents: 3334 }],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'odd-thirds', {
      ...row,
      amountCents: -9999,
      splits: [{ id: 'p1', catId: 'groceries', amountCents: 3333 }, { id: 'p2', catId: 'restaurants', amountCents: 3333 }, { id: 'p3', catId: 'clothing', amountCents: 3333 }],
    });
    cleanup();
    const shown = () => [0, 1, 2].map((i) => (screen.getByTestId(`split-amount-${i}`) as HTMLInputElement).value);

    renderApp('/transactions/thirds');
    fireEvent.click(await screen.findByTestId('tx-detail-manage-splits'));
    await waitFor(() => expect(shown()).toEqual(['33.33', '33.33', '33.34']));
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    expect(shown()).toEqual(['33.33', '33.33', '33.34']);
    expect(screen.queryByTestId('split-remainder')).toBeNull();
    // a change in percent and back again: the amounts follow the percentages, still to the cent
    fireEvent.change(screen.getByTestId('split-amount-0'), { target: { value: '33,34' } });
    fireEvent.change(screen.getByTestId('split-amount-2'), { target: { value: '33,33' } });
    fireEvent.click(screen.getByTestId('split-mode-amount'));
    expect(shown()).toEqual(['33.34', '33.33', '33.33']);
    cleanup();

    // thirds of an amount that is no round number: no percentages give these cents back, the amounts themselves do
    renderApp('/transactions/odd-thirds');
    fireEvent.click(await screen.findByTestId('tx-detail-manage-splits'));
    await waitFor(() => expect(shown()).toEqual(['33.33', '33.33', '33.33']));
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    expect(screen.queryByTestId('split-remainder')).toBeNull();
    fireEvent.click(screen.getByTestId('split-mode-amount'));
    expect(shown()).toEqual(['33.33', '33.33', '33.33']);
    expect(screen.queryByTestId('split-remainder')).toBeNull();
    db.close();
  }, 30_000);

  it('a spread of categories switched to percent and back is the same spread, to the cent', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-catthirds'), { trackOutbox: false });
    const cats = (a: number, b: number, c: number) => [{ catId: 'groceries', amountCents: a }, { catId: 'restaurants', amountCents: b }, { catId: 'clothing', amountCents: c }];
    const row = { accountId: 'demo_main', date: '2020-04-06', currency: 'EUR', merchant: 'Made-up market day', catId: 'groceries', needsReview: 0 as const };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'cat-thirds', { ...row, amountCents: -10_000, cats: cats(3333, 3333, 3334) });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'cat-odd-thirds', { ...row, amountCents: -9999, cats: cats(3333, 3333, 3333) });
    db.close();
    cleanup();
    const shown = () => [0, 1, 2].map((i) => (screen.getByTestId(`part-cat-amount-${i}`) as HTMLInputElement).value);

    renderApp('/transactions/cat-thirds');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    await screen.findByTestId('part-cats-editor');
    await waitFor(() => expect(shown()).toEqual(['33.33', '33.33', '33.34']));
    fireEvent.click(screen.getByTestId('part-cat-mode-pct'));
    expect(shown()).toEqual(['33.33', '33.33', '33.34']);
    expect(screen.queryByTestId('part-cat-remainder')).toBeNull();
    cleanup();

    renderApp('/transactions/cat-odd-thirds');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    await screen.findByTestId('part-cats-editor');
    await waitFor(() => expect(shown()).toEqual(['33.33', '33.33', '33.33']));
    fireEvent.click(screen.getByTestId('part-cat-mode-pct'));
    expect(screen.queryByTestId('part-cat-remainder')).toBeNull();
    fireEvent.click(screen.getByTestId('part-cat-mode-amount'));
    expect(shown()).toEqual(['33.33', '33.33', '33.33']);
    expect(screen.queryByTestId('part-cat-remainder')).toBeNull();
  }, 30_000);

  it('percentage mode balances to 100 and stores materialized euro amounts', async () => {
    renderApp('/transactions/dm6');
    await screen.findByTestId('screen-tx-detail');
    // a percentage split scales, so the bulk offer reaches siblings of a different amount too (#141)
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-pctbulk'), { trackOutbox: false });
    const dm6row = await db.transactions.get('dm6');
    await repo.upsert('transaction', DEMO_SPACE_ID, 'sib-other', {
      accountId: 'demo_main', date: '2020-04-03', amountCents: -1234, currency: 'EUR',
      merchant: dm6row?.merchant ?? '', catId: 'groceries', needsReview: 0,
    });
    db.close();
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-add'));
    expect((screen.getByTestId('part-cat-add') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('part-cat-1'));
    fireEvent.click(await screen.findByTestId('catpicker-restaurants'));
    fireEvent.change(screen.getByTestId('part-cat-amount-1'), { target: { value: '0,01' } });

    fireEvent.click(screen.getByTestId('part-cat-add'));
    fireEvent.click(await screen.findByTestId('part-cat-remove-2'));

    fireEvent.click(screen.getByTestId('part-cat-mode-pct'));
    expect((screen.getByTestId('part-cat-amount-0') as HTMLInputElement).value).toBe('100');

    fireEvent.change(screen.getByTestId('part-cat-amount-0'), { target: { value: '60' } });
    const remainder = await screen.findByTestId('part-cat-remainder');
    expect(remainder.textContent).toContain('40%');
    fireEvent.click(screen.getByTestId('part-cat-save'));
    expect(screen.getByTestId('part-cat-save').getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(screen.getByTestId('part-cat-remainder'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const catBlock = await screen.findByTestId('tx-detail-categories');
    await waitFor(() => expect(catBlock.textContent).toContain('€31.44'));
    expect(catBlock.textContent).toContain('€20.96');
    await screen.findByTestId('tx-detail-bulk-offer', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-detail-bulk-dismiss'));

    fireEvent.click(screen.getByTestId('tx-detail-cats-edit'));
    await screen.findByTestId('part-cats-editor');
    await waitFor(() => expect((screen.getByTestId('part-cat-amount-0') as HTMLInputElement).value).toBe('60'));
    expect((screen.getByTestId('part-cat-amount-1') as HTMLInputElement).value).toBe('40');
  });

  it('in Dutch, the parts of a split and of its categories are filled with a decimal comma', async () => {
    renderApp('/transactions/dm6');
    localStorage.setItem('munni_lang', 'nl');
    act(() => settingsArrived());
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-add'));
    await waitFor(() => expect((screen.getByTestId('part-cat-amount-1') as HTMLInputElement).value).toBe('0,00'));
    expect((screen.getByTestId('part-cat-amount-0') as HTMLInputElement).value).toBe('52,40');
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(await screen.findByTestId('tx-detail-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue'));
    const first = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    expect(first.value).toBe('52,40');
    fireEvent.click(screen.getByTestId('split-add-row'));
    expect(((await screen.findByTestId('split-amount-1')) as HTMLInputElement).value).toBe('0,00');
  });

  it('in Dutch, the percentages of a split are filled with a decimal comma, and either mark typed is read', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-thirds-nl'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'thirds-nl', {
      accountId: 'demo_main', date: '2020-04-05', currency: 'EUR', merchant: 'Made-up dinner for three', catId: 'groceries', needsReview: 0 as const, amountCents: -10_000,
      splits: [{ id: 'p1', catId: 'groceries', amountCents: 3333 }, { id: 'p2', catId: 'restaurants', amountCents: 3333 }, { id: 'p3', catId: 'clothing', amountCents: 3334 }],
    });
    db.close();
    cleanup();
    const shown = () => [0, 1, 2].map((i) => (screen.getByTestId(`split-amount-${i}`) as HTMLInputElement).value);

    renderApp('/transactions/thirds-nl');
    localStorage.setItem('munni_lang', 'nl');
    act(() => settingsArrived());
    fireEvent.click(await screen.findByTestId('tx-detail-manage-splits'));
    await waitFor(() => expect(shown()).toEqual(['33,33', '33,33', '33,34']));
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    expect(shown()).toEqual(['33,33', '33,33', '33,34']);
    fireEvent.change(screen.getByTestId('split-amount-0'), { target: { value: '33.34' } });
    fireEvent.change(screen.getByTestId('split-amount-2'), { target: { value: '33,33' } });
    fireEvent.click(screen.getByTestId('split-mode-amount'));
    expect(shown()).toEqual(['33,34', '33,33', '33,33']);
  }, 20_000);

  it('a new split part starts and fills in the currency of the payment, which the sheet names once: yen, euro and dinar', async () => {
    const cases = [
      { currency: 'JPY', whole: '1234', zero: '0', left: '5' },
      { currency: 'EUR', whole: '12.34', zero: '0.00', left: '5.00' },
      { currency: 'KWD', whole: '1.234', zero: '0.000', left: '5.000' },
    ];
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('split-currency'), { trackOutbox: false });
    for (const { currency } of cases) {
      await seedRepo.upsert('account', DEMO_SPACE_ID, `sp-acc-${currency}`, { name: `Pot ${currency}`, type: 'checking', source: 'manual', balanceCents: 0, currency });
      await seedRepo.upsert('transaction', DEMO_SPACE_ID, `sp-${currency}`, {
        accountId: `sp-acc-${currency}`, date: isoDaysAgo(1), currency, needsReview: 0, amountCents: -1234, merchant: 'Corner shop', catId: 'groceries',
      });
    }
    seed.close();
    for (const { currency, whole, zero, left } of cases) {
      cleanup();
      renderApp(`/transactions/sp-${currency}`);
      fireEvent.click(await screen.findByTestId('tx-detail-split-row'));
      fireEvent.click(await screen.findByTestId('split-reset-continue'));
      const first = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
      expect(first.value, currency).toBe(whole);
      // the choice of amounts names the currency; a part's field keeps its whole width and still says it to a screen reader
      expect(screen.getByTestId('split-mode-amount').textContent).toBe(`Amounts (${currency})`);
      expect(screen.queryByTestId('currency-of-split-amount-0')).toBeNull();
      expect(first.getAttribute('aria-label')).toContain(`(${currency})`);
      fireEvent.click(screen.getByTestId('split-add-row'));
      const second = (await screen.findByTestId('split-amount-1')) as HTMLInputElement;
      expect(second.value, currency).toBe(zero);
      fireEvent.focus(second);
      await waitFor(() => expect(second.value).toBe(''));
      fireEvent.change(second, { target: { value: '5' } });
      expect(second.value, currency).toBe('5');
      fireEvent.blur(second);
      expect(second.value, currency).toBe(left);

      cleanup();
      renderApp(`/transactions/sp-${currency}`);
      fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
      await screen.findByTestId('part-cats-editor');
      fireEvent.click(screen.getByTestId('part-cat-add'));
      fireEvent.click(screen.getByTestId('part-cat-1'));
      fireEvent.click(await screen.findByTestId('catpicker-restaurants'));
      const part = (await screen.findByTestId('part-cat-amount-1')) as HTMLInputElement;
      expect(screen.getByTestId('part-cat-mode-amount').textContent).toBe(`Amounts (${currency})`);
      expect(screen.queryByTestId('currency-of-part-cat-amount-1')).toBeNull();
      expect(part.getAttribute('aria-label')).toContain(`(${currency})`);
      fireEvent.focus(part);
      await waitFor(() => expect(part.value).toBe(''));
      fireEvent.change(part, { target: { value: '5' } });
      expect(part.value, currency).toBe('5');
      fireEvent.blur(part);
      expect(part.value, currency).toBe(left);
    }
  }, 40_000);

  it('the detail split flow is drafted until complete, then lands in ONE write (#126 r4/r7)', async () => {
    renderApp('/transactions/dm6');
    // splitting resets the row's own note (r7)
    const containerNotes = await screen.findByTestId('tx-detail-notes');
    fireEvent.change(containerNotes, { target: { value: 'pre-split note' } });
    fireEvent.blur(containerNotes);
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.transactions.get('dm6'))?.notes).toBe('pre-split note'), { timeout: 5000 });

    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    await screen.findByTestId('part-cats-editor');
    expect(screen.queryByTestId('split-label-0')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(await screen.findByTestId('tx-detail-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue'));
    await screen.findByTestId('split-label-0');
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '30,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(screen.getByTestId('split-add-row'));
    await waitFor(() => expect((screen.getByTestId('split-amount-1') as HTMLInputElement).value).toBe('22.40'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));

    await screen.findByTestId('split-complete');
    expect((await db.transactions.get('dm6'))?.splits).toBeUndefined();

    // Apply stays tappable: a refused tap marks the uncategorized part and writes nothing (r7)
    expect((screen.getByTestId('split-apply') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('split-apply'));
    await screen.findByTestId('deck-attention');
    await screen.findByTestId('deck-attn-1');
    expect((await db.transactions.get('dm6'))?.splits).toBeUndefined();

    fireEvent.click(screen.getByTestId('deck-part-1'));
    fireEvent.change(await screen.findByTestId('deck-label-1'), { target: { value: 'Device plan' } });
    fireEvent.click(await screen.findByTestId('deck-cat-1'));
    // the row-level cats editor stays mounted under IS_TEST: the deck's copy is the last one
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId('part-cat-0').at(-1)!);
    fireEvent.click((await screen.findAllByTestId('catpicker-savingDeposit')).at(-1)!);
    await waitFor(() => expect((screen.getAllByTestId('part-cat-save').at(-1) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(() => expect(screen.queryByTestId('deck-attn-1')).toBeNull());
    fireEvent.click(screen.getByTestId('split-apply'));
    await waitFor(async () => {
      const row = await db.transactions.get('dm6');
      expect(row?.splits).toHaveLength(2);
      expect(row?.splits?.[1]?.txType).toBe('saving');
      expect(row?.splits?.[1]?.label).toBe('Device plan');
      expect(row?.notes ?? '').toBe('');
    }, { timeout: 5000 });

    await screen.findByTestId('tx-detail-manage-splits');
    await waitFor(() => expect(screen.queryByTestId('tx-detail-recurring-row')).toBeNull());
    expect(screen.getByText('Split transactions')).toBeTruthy();
    expect(screen.queryByTestId('reimb-list')).toBeNull();
    expect(screen.queryByTestId('receipt-file')).toBeNull();
    expect(screen.getByTestId('tx-detail-customize')).toBeTruthy();
    expect(screen.queryByTestId('tx-detail-cats-edit')).toBeNull();
    fireEvent.click(screen.getByTestId('tx-detail-category-row'));
    await screen.findByTestId('tx-part-amount');
    db.close();
  }, 15_000);

  it('a split row unfolds into its sub-transactions; each part is its own page (#126 r4)', async () => {
    renderApp('/transactions');
    await screen.findByTestId('screen-transactions');

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-parts'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-parts', {
      accountId: 'demo_main',
      date: '2020-02-01',
      amountCents: -6500,
      currency: 'EUR',
      merchant: 'Vodafone',
      catId: 'telecom',
      needsReview: 0,
      splits: [
        { id: 'pp1', catId: 'telecom', amountCents: 4000 },
        // linked, not bare: the #221 every-boot fold would otherwise default-link this movement part mid-spec
        { id: 'pp2', catId: 'savingDeposit', amountCents: 2500, txType: 'saving', label: 'Device plan', linkedAccountId: 'demo_save' },
      ],
      reimbursements: [{ txId: 'rcredit', amountCents: 500, partId: 'pp2' }],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'rcredit', {
      accountId: 'demo_main',
      date: '2020-02-02',
      amountCents: 500,
      currency: 'EUR',
      merchant: 'Sam pays back',
      catId: 'reimbursed',
      needsReview: 0,
    });
    // #228: the every-boot normalizer settles the part link into the part's cats; the rows were seeded after the boot chain
    // started, so run it after draining the chain, or its writes race the note write below
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    await normalizeReimbursements(new DexieBackend(db), repo);

    await screen.findByTestId('tx-parts-tx-parts', {}, { timeout: 5000 });
    expect(screen.queryByTestId('tx-row-tx-parts')).toBeNull();
    expect(screen.getByTestId('tx-parts-tx-parts').querySelector('.mdi-subdirectory-arrow-right')).toBeTruthy();
    const head = screen.getByTestId('tx-parts-head-tx-parts');
    expect(head.textContent).toContain('Vodafone');
    expect(head.textContent).toContain('2 split parts');
    await waitFor(() => expect(screen.getByTestId('tx-parts-head-tx-parts').textContent).toMatch(/60\.00/));
    expect(screen.getByTestId('tx-part-row-tx-parts-1').textContent).toContain('Device plan');

    fireEvent.click(screen.getByTestId('tx-parts-toggle-tx-parts'));
    expect(screen.queryByTestId('tx-part-row-tx-parts-1')).toBeNull();
    fireEvent.click(screen.getByTestId('tx-parts-toggle-tx-parts'));
    await screen.findByTestId('tx-part-row-tx-parts-1');

    fireEvent.click(screen.getByTestId('tx-part-row-tx-parts-1'));
    await screen.findByTestId('tx-part-amount');
    expect(screen.getByTestId('tx-part-amount').textContent).toContain('20.00');
    expect(screen.queryByTestId('tx-part-kind-row')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('tx-part-counter-row').textContent).toContain('Demo Savings'));

    await waitFor(() => expect(screen.getByTestId('tx-part-reimbs').textContent).toContain('Sam pays back'), { timeout: 5000 });
    expect(screen.queryByTestId('tx-part-net')).toBeNull();
    expect(screen.getByTestId('tx-detail-facts')).toBeTruthy();
    // the payment's one receipt is reachable from every part
    await screen.findByTestId('receipt-empty');
    expect(screen.getByTestId('tx-part-receipt-note').textContent).toContain('every part shows the same one');

    const notes = screen.getByTestId('tx-part-notes') as HTMLTextAreaElement;
    fireEvent.change(notes, { target: { value: 'Device 12 of 24' } });
    fireEvent.blur(notes);
    await waitFor(async () => {
      const row = await db.transactions.get('tx-parts');
      expect(row?.splits?.[1]?.notes).toBe('Device 12 of 24');
    }, { timeout: 5000 });
    expect(screen.getByTestId('tx-part-siblings').textContent).toContain('Telecom');
    fireEvent.click(screen.getByTestId('tx-part-sibling-0'));
    await waitFor(() => expect(screen.getByTestId('tx-part-amount').textContent).toContain('40.00'));
    // a part nothing pays back keeps the link action and draws no empty card under it
    expect(screen.getByTestId('tx-part-reimb-link')).toBeTruthy();
    expect(screen.queryByTestId('tx-part-reimbs')).toBeNull();

    // no kind restriction: pulling 'saving' onto this part lands even though the Device plan is saving too (r7)
    fireEvent.click(screen.getByTestId('tx-part-category-row'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await screen.findByTestId('counter-accounts');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.getByTestId('tx-part-category').textContent).toContain('Set aside'));

    fireEvent.click(screen.getByTestId('tx-part-category'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('tx-part-category').textContent).toContain('Coffee'));

    fireEvent.click(screen.getByTestId('tx-part-category-row'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-add'));
    fireEvent.click(await screen.findByTestId('part-cat-1'));
    fireEvent.click(await screen.findByTestId('catpicker-telecom'));
    const spreadAmount0 = screen.getByTestId('part-cat-amount-0') as HTMLInputElement;
    fireEvent.focus(spreadAmount0);
    fireEvent.change(spreadAmount0, { target: { value: '15,00' } });
    fireEvent.blur(spreadAmount0);
    fireEvent.click(await screen.findByTestId('part-cat-remainder'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(async () => {
      const row = await db.transactions.get('tx-parts');
      expect(row?.splits?.[0]?.cats).toEqual([
        { catId: 'coffee', amountCents: 1500 },
        { catId: 'telecom', amountCents: 2500 },
      ]);
      expect(row?.splits?.[0]?.catId).toBe('telecom');
    }, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('tx-part-cat-1').textContent).toContain('Telecom'));
    expect(screen.getByTestId('tx-part-category-row').textContent).toMatch(/15\.00/);
    expect(screen.getByTestId('tx-part-cat-1').textContent).toMatch(/25\.00/);

    fireEvent.click(screen.getByTestId('tx-part-rec'));
    await screen.findByTestId('tx-part-rec-list');
    expect(screen.getByTestId('tx-part-rec-create')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tx-part-rec-none'));
    expect(screen.getByTestId('tx-part-rec').textContent).toContain('None');

    fireEvent.click(screen.getByTestId('tx-part-event'));
    await screen.findByTestId('tx-part-event-list');
    expect(screen.getByTestId('tx-part-event-create')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tx-part-event-none'));

    fireEvent.click(screen.getByTestId('tx-part-whole'));
    await screen.findByTestId('tx-detail-categories');
    expect(screen.queryByTestId('tx-part-amount')).toBeNull();
    expect(screen.queryByTestId('tx-detail-kind-row')).toBeNull();
    db.close();
  }, 15_000);

  it('r9: the part label renames from its own page — save trims, reset settles to the default', async () => {
    renderApp('/transactions');
    await screen.findByTestId('screen-transactions');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-rename'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-parts', {
      accountId: 'demo_main',
      date: '2020-02-01',
      amountCents: -6500,
      currency: 'EUR',
      merchant: 'Vodafone',
      catId: 'telecom',
      needsReview: 0,
      splits: [
        { id: 'pp1', catId: 'telecom', amountCents: 4000 },
        // linked, not bare: the #221 every-boot fold would otherwise default-link this movement part mid-spec
        { id: 'pp2', catId: 'savingDeposit', amountCents: 2500, txType: 'saving', label: 'Device plan', linkedAccountId: 'demo_save' },
      ],
    });
    await screen.findByTestId('tx-parts-tx-parts', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-part-row-tx-parts-1'));
    await screen.findByTestId('tx-part-amount');

    fireEvent.click(screen.getByTestId('tx-part-rename'));
    const input = (await screen.findByTestId('tx-rename-input')) as HTMLInputElement;
    expect(input.value).toBe('Device plan');
    fireEvent.change(input, { target: { value: '  Phone chunk  ' } });
    fireEvent.click(screen.getByTestId('tx-rename-save'));
    await waitFor(async () => {
      const row = await db.transactions.get('tx-parts');
      expect(row?.splits?.[1]?.label).toBe('Phone chunk');
    }, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('tx-part-rename'));
    fireEvent.click(await screen.findByTestId('tx-rename-reset'));
    await waitFor(async () => {
      const row = await db.transactions.get('tx-parts');
      expect(row?.splits?.[1]?.label).toBeUndefined();
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

});

describe('bulk apply from the detail (user request)', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('recategorizing offers to reach every same-merchant transaction, reviewed included', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-bulk'), { trackOutbox: false });
    for (const [id, needsReview] of [['blk-a', 0], ['blk-b', 1]] as const) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main', date: '2026-06-01', amountCents: -900, currency: 'EUR',
        merchant: 'BULKSHOP BV', catId: 'groceries', needsReview,
      });
    }
    cleanup();

    renderApp('/transactions/blk-a');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-hobby'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    const offer = await screen.findByTestId('tx-detail-bulk-offer');
    expect(offer.textContent).toContain('1');
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));

    await waitFor(async () => {
      expect(await db.transactions.get('blk-b')).toMatchObject({ catId: 'hobby', needsReview: 0 });
    });
    // offer consumed — but the dismissal render trails the DB write, so wait for it
    await waitFor(() => expect(screen.queryByTestId('tx-detail-bulk-offer')).toBeNull());
    db.close();
  }, 15_000);

  it('a decision on money that came in is never offered to payments of the same shop', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-bulk-sign'), { trackOutbox: false });
    for (const [id, amountCents, catId] of [['sgn-refund', 2000, 'salary'], ['sgn-refund-2', 1500, 'salary'], ['sgn-buy', -4500, 'groceries']] as const) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main', date: '2026-06-01', amountCents, currency: 'EUR',
        merchant: 'SIGNSHOP BV', catId, needsReview: 0,
      });
    }
    cleanup();

    renderApp('/transactions/sgn-refund');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-giftReceived'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    fireEvent.click(await screen.findByTestId('tx-detail-bulk-expand'));
    await screen.findByTestId('tx-detail-bulk-list');
    expect(screen.getByTestId('tx-detail-bulk-sgn-refund-2')).toBeTruthy();
    expect(screen.queryByTestId('tx-detail-bulk-sgn-buy')).toBeNull();
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply-sheet'));

    await waitFor(async () => expect(await db.transactions.get('sgn-refund-2')).toMatchObject({ catId: 'giftReceived' }));
    expect(await db.transactions.get('sgn-buy')).toMatchObject({ catId: 'groceries' });
    db.close();
  }, 15_000);

  it('the bar opens a selection sheet and apply skips unchecked rows', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-bulk-sel'), { trackOutbox: false });
    for (const id of ['sel-a', 'sel-b', 'sel-c']) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main', date: '2026-06-01', amountCents: -700, currency: 'EUR',
        merchant: 'SELECTSHOP BV', catId: 'groceries', needsReview: 0,
      });
    }
    cleanup();

    renderApp('/transactions/sel-a');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-hobby'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    fireEvent.click(await screen.findByTestId('tx-detail-bulk-expand'));
    await screen.findByTestId('tx-detail-bulk-list');
    fireEvent.click(screen.getByTestId('tx-detail-bulk-select-all'));
    expect((screen.getByTestId('tx-detail-bulk-apply-sheet') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('tx-detail-bulk-select-all'));
    fireEvent.click(screen.getByTestId('tx-detail-bulk-sel-b'));
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply-sheet'));

    await waitFor(async () => {
      expect((await db.transactions.get('sel-c'))?.catId).toBe('hobby');
    });
    expect((await db.transactions.get('sel-b'))?.catId).toBe('groceries');
    db.close();
  }, 15_000);
});

describe('#506: the title in the bar', () => {
  beforeEach(async () => {
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  const long = 'OPENAI *CHATGPT SUBSCRIPTION HTTPSOPENAI.COMBILLINGREFERENCE1234567890';

  it('a long title is read in full — it wraps beside the back arrow and the pencil — and the demo keeps its web search', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    await new Repo(new DexieBackend(db), new HlcClock('seed-long'), { trackOutbox: false }).upsert('transaction', DEMO_SPACE_ID, 'long-1', {
      accountId: 'demo_main', date: '2026-06-01', amountCents: -2300, currency: 'EUR', merchant: long, catId: 'groceries', needsReview: 0,
    });
    db.close();
    cleanup();
    renderApp('/transactions/long-1');
    const title = await screen.findByTestId('tx-detail-title');
    expect(title.textContent).toContain(long);
    expect(title.className).toContain('wrap-anywhere');
    const bar = screen.getByTestId('appbar-title');
    expect(bar.className).toContain('wrap-anywhere');
    expect(bar.className).not.toMatch(/truncate|text-ellipsis|whitespace-nowrap/);
    expect(within(title).getByTestId('tx-detail-search-web')).toBeTruthy();
  }, 20_000);

  it('an offline profile is offered no web search — nothing of its data leaves the app', async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'off-acct', { name: 'Main', type: 'checking', source: 'manual', currency: 'EUR' });
      await repo.upsert('transaction', OFFLINE_TEST_SPACE, 'off-1', {
        accountId: 'off-acct', date: '2026-06-01', amountCents: -2300, currency: 'EUR', merchant: long, catId: 'groceries', needsReview: 0,
      });
    });
    renderApp('/transactions/off-1', { identity });
    expect((await screen.findByTestId('tx-detail-title', {}, { timeout: 8000 })).textContent).toContain(long);
    expect(screen.queryByTestId('tx-detail-search-web')).toBeNull();
  }, 20_000);

  it('an account keeps the web search', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const db = new MunniDB(USER_TEST_DB);
    await new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false }).upsert('transaction', 's-user', 'user-1', {
      accountId: 'a1', date: '2026-06-01', amountCents: -2300, currency: 'EUR', merchant: long, catId: 'groceries', needsReview: 0,
    });
    db.close();
    renderAppAsUser('/transactions/user-1');
    expect((await screen.findByTestId('tx-detail-title', {}, { timeout: 8000 })).textContent).toContain(long);
    expect(screen.getByTestId('tx-detail-search-web')).toBeTruthy();
  }, 20_000);
});

describe('title rename (user request)', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('renames the title, keeps the original visible, and bulk-applies to similar rows', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-title'), { trackOutbox: false });
    for (const id of ['ttl-a', 'ttl-b']) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main', date: '2026-06-01', amountCents: -900, currency: 'EUR',
        merchant: 'ODIDO NETHERLANDS B.V.', catId: 'telecom', needsReview: 0,
        importRef: `bank-${id}`, // imported rows get the rename pencil
      });
    }
    cleanup();

    renderApp('/transactions/ttl-a');
    fireEvent.click(await screen.findByTestId('tx-detail-rename'));
    fireEvent.change(await screen.findByTestId('tx-rename-input'), { target: { value: 'Odido' } });
    fireEvent.click(screen.getByTestId('tx-rename-save'));

    await waitFor(() => expect(screen.getByTestId('tx-detail-original-title').textContent).toContain('ODIDO NETHERLANDS'));

    await screen.findByTestId('tx-detail-title-bulk');
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));
    await waitFor(async () => {
      expect((await db.transactions.get('ttl-b'))?.titleOverride).toBe('Odido');
    });
    expect((await db.transactions.get('ttl-a'))?.titleOverride).toBe('Odido');
    db.close();
  }, 15_000);

  it('#674: the offer leaves out a row that reads the new title already, sees past an order code, and does not follow to another transaction', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-674'), { trackOutbox: false });
    const row = { accountId: 'demo_main', date: '2026-06-01', amountCents: -900, currency: 'EUR', catId: 'shopping', needsReview: 0 as const };
    // the same shop, an order code apart; one of them carries the new name by itself, one by an earlier rename
    await repo.upsert('transaction', DEMO_SPACE_ID, 'amz-a', { ...row, merchant: 'WWW.AMAZON.* HF12S4JW5', importRef: 'bank-amz-a' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'amz-b', { ...row, merchant: 'WWW.AMAZON.* H40FC73G5', importRef: 'bank-amz-b' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'amz-c', { ...row, merchant: 'WWW.AMAZON.* 5O5AC6Y85', importRef: 'bank-amz-c', titleOverride: 'Amazon' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'amz-d', { ...row, merchant: 'Amazon', importRef: 'bank-amz-d' });
    // the card statement's other spelling of the same shop
    await repo.upsert('transaction', DEMO_SPACE_ID, 'amz-e', { ...row, merchant: 'Amzn Mktp NL*AB1CD2EF3 LUXEMBOURG LUX', importRef: 'bank-amz-e' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'other', { ...row, merchant: 'Hema', importRef: 'bank-other' });
    cleanup();

    renderApp('/transactions/amz-a');
    fireEvent.click(await screen.findByTestId('tx-detail-rename'));
    fireEvent.change(await screen.findByTestId('tx-rename-input'), { target: { value: 'Amazon' } });
    fireEvent.click(screen.getByTestId('tx-rename-save'));
    // three rows are left to rename: amz-b, the other spelling and the demo's own "Amazon.nl"; amz-c and amz-d read "Amazon" already
    const offer = await screen.findByTestId('tx-detail-title-bulk');
    expect(offer.textContent).toMatch(/\b3\b/);
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));
    await waitFor(async () => expect((await db.transactions.get('amz-b'))?.titleOverride).toBe('Amazon'));
    await waitFor(async () => expect((await db.transactions.get('amz-e'))?.titleOverride).toBe('Amazon'));
    expect((await db.transactions.get('amz-d'))?.titleOverride).toBeUndefined();
    db.close();
  }, 20_000);
});

describe('detail sections customize (user request)', () => {
  beforeEach(async () => {
    // the previous spec's boot chain must settle before the db goes away, or its dying writes kill this spec's puts
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('hiding notes removes the section; the toggle brings it back', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-custom'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'cust-a', {
      accountId: 'demo_main', date: '2026-06-01', amountCents: -500, currency: 'EUR',
      merchant: 'CUSTOMSHOP', catId: 'groceries', needsReview: 0,
    });
    cleanup();

    renderApp('/transactions/cust-a');
    await screen.findByTestId('tx-detail-notes');

    const notesHidden = async () =>
      ((await db.spaces.get(DEMO_SPACE_ID))?.txDetailBlocks ?? []).some((b) => b.id === 'notes' && b.hidden === 1);

    fireEvent.click(screen.getByTestId('tx-detail-customize'));
    await screen.findByTestId('tx-customize-list');
    fireEvent.click(screen.getByTestId('tx-block-toggle-notes'));
    // the write must LAND before unmounting (in-flight puts die with the app)
    await waitFor(async () => expect(await notesHidden()).toBe(true), { timeout: 5000 });
    cleanup();
    renderApp('/transactions/cust-a');
    // the detail shell mounts before the row loads — wait for the LOADED
    // screen (the customize door), not the shell testid, before poking it
    const customize = await screen.findByTestId('tx-detail-customize', {}, { timeout: 5000 });
    // the hidden-notes pref rides the SPACE row's emission, which can trail
    // the tx row that revealed the customize door — wait for it
    await waitFor(() => expect(screen.queryByTestId('tx-detail-notes')).toBeNull());

    fireEvent.click(customize);
    await screen.findByTestId('tx-customize-list');
    fireEvent.click(screen.getByTestId('tx-block-toggle-notes'));
    await waitFor(async () => expect(await notesHidden()).toBe(false), { timeout: 5000 });
    cleanup();
    renderApp('/transactions/cust-a');
    await screen.findByTestId('tx-detail-notes');
    db.close();
  }, 15_000);

  it.each([
    ['Keep', 'tx-unpair-keep'],
    ['Remove', 'tx-unpair-remove'],
  ])('unpairing stands or falls whole (%s): the row failing to be written leaves the pair and the generated leg as they were', async (_, button) => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('unpair-half'), { trackOutbox: false });
    const leg = legacyMintId('out-half');
    const day = isoDaysAgo(1);
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'out-half', {
      accountId: 'demo_main', date: day, amountCents: -4_000, currency: 'EUR',
      merchant: 'Set aside', catId: 'savingDeposit', needsReview: 0, linkedAccountId: 'demo_save', transferPeerId: leg,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, leg, {
      accountId: 'demo_save', date: day, amountCents: 4_000, currency: 'EUR',
      merchant: 'Set aside', catId: 'savingDeposit', needsReview: 0, linkedAccountId: 'demo_main', transferPeerId: 'out-half',
    });
    seed.close();
    cleanup();
    renderApp('/transactions/out-half');
    await screen.findByTestId('screen-tx-detail');
    fireEvent.click(await screen.findByTestId('tx-detail-unpair'));
    await screen.findByTestId(button);

    const db = new MunniDB('munni_demo');
    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'out-half') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click(screen.getByTestId(button));
      await waitFor(() => expect(refused).toBe(1), { timeout: 8000 });
      // a write of its own takes its turn after the unpairing's
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    expect(await db.transactions.get('out-half')).toMatchObject({ transferPeerId: leg, linkedAccountId: 'demo_save' });
    expect(await db.transactions.get(leg)).toMatchObject({ deleted: 0, transferPeerId: 'out-half', linkedAccountId: 'demo_main' });
    // said on the page; a second try lets the pair go and the line goes with it
    expect((await screen.findByTestId('tx-detail-pair-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    fireEvent.click(screen.getByTestId('tx-detail-unpair'));
    fireEvent.click(await screen.findByTestId(button));
    await waitFor(async () => expect((await db.transactions.get('out-half'))?.transferPeerId ?? null).toBeNull(), { timeout: 8000 });
    await waitFor(() => expect(screen.queryByTestId('tx-detail-pair-failed')).toBeNull());
    db.close();
  }, 25_000);

  it('a title and a note the device could not store stay as typed and say so; the next try stores them', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    await new Repo(new DexieBackend(db), new HlcClock('title-failed'), { trackOutbox: false }).upsert('transaction', DEMO_SPACE_ID, 'title-fail', {
      accountId: 'demo_main', date: isoDaysAgo(1), amountCents: -1_250, currency: 'EUR', merchant: 'Lantern Books', catId: 'groceries', needsReview: 0, importRef: 'bank-title-fail',
    });
    cleanup();
    renderApp('/transactions/title-fail');
    const notes = (await screen.findByTestId('tx-detail-notes')) as HTMLTextAreaElement;
    const stored = async () => db.transactions.get('title-fail');

    const mendTitle = refuseWrites('transaction');
    fireEvent.click(screen.getByTestId('tx-detail-rename'));
    const title = (await screen.findByTestId('tx-rename-input')) as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'Books' } });
    fireEvent.click(screen.getByTestId('tx-rename-save'));
    expect((await screen.findByTestId('tx-rename-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(title.value).toBe('Books');
    await mendTitle();
    fireEvent.click(screen.getByTestId('tx-rename-save'));
    await waitFor(async () => expect((await stored())?.titleOverride).toBe('Books'));

    const mendNote = refuseWrites('transaction');
    fireEvent.change(notes, { target: { value: 'A gift' } });
    fireEvent.blur(notes);
    expect(await screen.findByTestId('tx-detail-notes-failed')).toBeTruthy();
    expect(notes.value).toBe('A gift');
    await mendNote();
    fireEvent.blur(notes);
    await waitFor(async () => expect((await stored())?.notes).toBe('A gift'));
    await waitFor(() => expect(screen.queryByTestId('tx-detail-notes-failed')).toBeNull());
    db.close();
  }, 30_000);

  it('a category that could not be saved leaves its sheet open, which says so, and a second try files it', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('cat-failed'), { trackOutbox: false });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'cat-fail', {
      accountId: 'demo_main', date: isoDaysAgo(1), amountCents: -1_250, currency: 'EUR',
      merchant: 'Lantern Books', catId: 'groceries', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/cat-fail');
    await screen.findByTestId('screen-tx-detail');
    const db = new MunniDB('munni_demo');
    const mend = refuseWrites('transaction');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-restaurants'));
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    expect((await screen.findByTestId('part-cat-save-failed', {}, { timeout: 8000 })).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(screen.getByTestId('part-cat-0').textContent).toContain('Dining out');
    await mend();
    expect((await db.transactions.get('cat-fail'))?.catId).toBe('groceries');
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(async () => expect((await db.transactions.get('cat-fail'))?.catId).toBe('restaurants'), { timeout: 8000 });
    await waitFor(() => expect(screen.queryByTestId('part-cat-save-failed')).toBeNull());
    db.close();
  }, 30_000);

  it('#237: Remove on the unpair question tombstones the generated leg and refunds its balance; the leg can be made again', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const db = new MunniDB('munni_demo');
    let potBefore = 0;
    await waitFor(async () => {
      const pot = await db.accounts.get('demo_save');
      expect(pot).toBeTruthy();
      potBefore = pot!.balanceCents;
    });
    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '61,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Pot removal' } });
    await pickSetAsideOnForm();
    fireEvent.click(screen.getByTestId('txform-save'));

    let outId = '';
    let mirrorId = '';
    await waitFor(async () => {
      const rows = await db.transactions.filter((r) => r.merchant === 'Pot removal' && r.deleted === 0).toArray();
      expect(rows).toHaveLength(2);
      outId = rows.find((r) => r.amountCents < 0)!.id;
      mirrorId = rows.find((r) => r.amountCents > 0)!.id;
      expect((await shownBalance(db, 'demo_save'))).toBe(potBefore + 6100);
    }, { timeout: 5000 });

    cleanup();
    renderApp(`/transactions/${outId}`);
    await screen.findByTestId('screen-tx-detail');
    fireEvent.click(await screen.findByTestId('tx-detail-unpair'));
    fireEvent.click(await screen.findByTestId('tx-unpair-remove'));
    await waitFor(async () => {
      expect((await db.transactions.get(mirrorId))?.deleted).toBe(1);
      expect((await shownBalance(db, 'demo_save'))).toBe(potBefore);
      const src = await db.transactions.get(outId);
      expect(src?.transferPeerId).toBeFalsy();
      expect(src?.linkedAccountId).toBe('demo_save');
      expect(src?.catId).toBe('savingDeposit');
    }, { timeout: 5000 });

    // the payment still names the pot, so the screen offers its entry again
    fireEvent.click(await screen.findByTestId('tx-detail-create-counter'));
    await waitFor(async () => {
      const again = await db.transactions.get(mirrorId);
      expect(again).toMatchObject({ deleted: 0, accountId: 'demo_save', amountCents: 6100 });
      expect((await db.transactions.get(outId))?.transferPeerId).toBe(mirrorId);
      expect((await shownBalance(db, 'demo_save'))).toBe(potBefore + 6100);
    }, { timeout: 5000 });
    db.close();
  }, 25_000);

  it('#775: a loan payment that came back in full says the loan still counts it, and takes it off in one tap', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(db), new HlcClock('paidback'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'ln775', {
      name: 'Later betalen', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -6_000, openingCents: -10_000,
    });
    const row = { date: '2026-07-20', currency: 'EUR', needsReview: 0 as const };
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'in775', {
      ...row, accountId: 'demo_main', amountCents: 4_000, merchant: 'Money back', catId: 'reimbursed',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'out775', {
      ...row, accountId: 'demo_main', amountCents: -4_000, merchant: 'Later betalen', catId: 'loanRepayment',
      linkedAccountId: 'ln775', transferPeerId: legacyMintId('out775'), reimbursements: [{ txId: 'in775', amountCents: 4_000 }],
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, legacyMintId('out775'), {
      ...row, accountId: 'ln775', amountCents: 4_000, merchant: 'Later betalen', catId: 'loanRepayment',
      linkedAccountId: 'demo_main', transferPeerId: 'out775',
    });
    cleanup();
    renderApp('/transactions/out775');
    fireEvent.click(await screen.findByTestId('tx-detail-paid-back-counted'));
    await screen.findByTestId('tx-detail-paid-back');
    await waitFor(async () => {
      expect((await db.transactions.get(legacyMintId('out775')))?.deleted).toBe(1);
      expect((await shownBalance(db, 'ln775'))).toBe(-10_000);
    }, { timeout: 5000 });
    db.close();
  }, 20_000);

  it('#237: unlinking the cash wallet asks, then resets the story and removes its leg', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('deflink'), { trackOutbox: false });
    // a bare ATM row: the next boot's fold links the space's wallet and
    // mints its leg — exactly the state the user unlinks
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'r237d', {
      accountId: 'demo_main', date: '2026-07-20', amountCents: -4200, currency: 'EUR',
      merchant: 'Geldmaat', catId: 'cashWithdraw', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/r237d');
    await screen.findByTestId('screen-tx-detail');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await db.transactions.get('r237d'))?.linkedAccountId).toBe('defaultacct_cash_demo_space');
    }, { timeout: 8000 });
    // the unpair gate reads the linked ACCOUNT row — wait for its face,
    // or the ask routes to the generated-leg question instead
    await waitFor(() =>
      expect(screen.getByTestId('tx-detail-linked-account').textContent).toContain('Cash wallet'), { timeout: 8000 });

    fireEvent.click(await screen.findByTestId('tx-detail-unpair'));
    // #237: unlinking resets the category and counterparty
    await screen.findByTestId('tx-unlink-default-body');
    fireEvent.click(screen.getByTestId('tx-unlink-default-confirm'));
    await waitFor(async () => {
      const src = await db.transactions.get('r237d');
      expect(src?.linkedAccountId).toBeFalsy();
      expect(src?.transferPeerId).toBeFalsy();
      expect(src?.catId).toBe('uncategorized');
      expect((await db.transactions.get(mintId('r237d', 'defaultacct_cash_demo_space')))?.deleted).toBe(1);
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('#237 (a): the awaiting pill grows a pick door — a same-sign wallet pick pairs, the purchase keeps its category', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('wallet'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'wl', {
      name: 'Wallet PayPal', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'bank1', {
      accountId: 'demo_main', date: '2026-07-14', amountCents: -799, currency: 'EUR',
      merchant: 'PayPal top-up', catId: 'transferOut', needsReview: 0, linkedAccountId: 'wl',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'wp1', {
      accountId: 'wl', date: '2026-07-14', amountCents: -799, currency: 'EUR',
      merchant: 'Vueling', catId: 'holiday', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/bank1');
    await screen.findByTestId('screen-tx-detail');
    await screen.findByTestId('tx-detail-awaiting');
    fireEvent.click(await screen.findByTestId('tx-detail-pick-counter'));

    await screen.findByTestId('counter-samesign-hint');
    fireEvent.click((await screen.findByTestId('counter-dup-wp1')).querySelector('button')!);

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const bank = await db.transactions.get('bank1');
      const purchase = await db.transactions.get('wp1');
      expect(bank?.transferPeerId).toBe('wp1');
      // the purchase pairs without becoming a transfer: category, type and the absent link stay, so the overviews keep counting it
      expect(purchase?.transferPeerId).toBe('bank1');
      expect(purchase?.linkedAccountId).toBeFalsy();
      expect(purchase?.catId).toBe('holiday');
    }, { timeout: 8000 });

    cleanup();
    renderApp('/transactions/wp1');
    await screen.findByTestId('screen-tx-detail');
    await screen.findByTestId('tx-detail-peer');
    db.close();
  }, 25_000);

  it('the pick door pairs both rows or neither: the picked row failing to be written leaves the row unpaired', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('wallet-half'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'wl', {
      name: 'Wallet PayPal', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'bank1', {
      accountId: 'demo_main', date: '2026-07-14', amountCents: -799, currency: 'EUR',
      merchant: 'PayPal top-up', catId: 'transferOut', needsReview: 0, linkedAccountId: 'wl',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'wp1', {
      accountId: 'wl', date: '2026-07-14', amountCents: -799, currency: 'EUR',
      merchant: 'Vueling', catId: 'holiday', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/bank1');
    await screen.findByTestId('screen-tx-detail');
    await screen.findByTestId('tx-detail-awaiting');
    fireEvent.click(await screen.findByTestId('tx-detail-pick-counter'));
    await screen.findByTestId('counter-samesign-hint');

    const db = new MunniDB('munni_demo');
    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'wp1') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click((await screen.findByTestId('counter-dup-wp1')).querySelector('button')!);
      await waitFor(() => expect(refused).toBe(1), { timeout: 8000 });
      // a write of its own takes its turn after the pairing's
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    expect((await db.transactions.get('bank1'))?.transferPeerId ?? null).toBeNull();
    expect((await db.transactions.get('wp1'))?.transferPeerId ?? null).toBeNull();
    db.close();
  }, 25_000);

  it('#237 r2: picking a FEED-JOINED row writes the reciprocal into the OVERLAY, never the raw row', async () => {
    // pairWithExistingRow resolved the picked row via store.get (the raw feed row): the reciprocal landed on ignored data
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('feedpair'), { trackOutbox: false });
    const FEED = 'feed_wl_237';
    await seedRepo.upsert('account', FEED, 'wlacct', {
      name: 'PayPal feed', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0,
    });
    await seedRepo.upsert('accountLink', DEMO_SPACE_ID, accountLinkId(DEMO_SPACE_ID, FEED), {
      feedSpaceId: FEED, accountId: 'wlacct',
    });
    // the raw purchase, as the ingest writes it (no opinion fields)
    await seedRepo.upsert('transaction', FEED, 'fp1', {
      accountId: 'wlacct', date: '2026-07-14', amountCents: -799, currency: 'EUR', merchant: 'Axosoft, LLC',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'bankf', {
      accountId: 'demo_main', date: '2026-07-14', amountCents: -799, currency: 'EUR',
      merchant: 'PayPal top-up', catId: 'transferOut', needsReview: 0, linkedAccountId: 'wlacct',
    });
    seed.close();
    cleanup();
    renderApp('/transactions/bankf');
    await screen.findByTestId('screen-tx-detail');
    await screen.findByTestId('tx-detail-awaiting');
    fireEvent.click(await screen.findByTestId('tx-detail-pick-counter'));
    await screen.findByTestId('counter-samesign-hint');
    fireEvent.click((await screen.findByTestId('counter-dup-fp1')).querySelector('button')!);

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await db.transactions.get('bankf'))?.transferPeerId).toBe('fp1');
      expect((await db.txMeta.get(txMetaId(DEMO_SPACE_ID, 'fp1')))?.transferPeerId).toBe('bankf');
      // …and the raw feed row stays raw (per-space transformation rule)
      expect((await db.transactions.get('fp1'))?.transferPeerId).toBeFalsy();
    }, { timeout: 8000 });

    cleanup();
    renderApp('/transactions/fp1');
    await screen.findByTestId('screen-tx-detail');
    const peerRow = await screen.findByTestId('tx-detail-peer');
    await waitFor(() => expect(peerRow.textContent).toContain('PayPal top-up'));
    expect(peerRow.textContent).toContain('Tue 14 Jul');
    db.close();
  }, 25_000);

  it('#545: the detail names an attached account — and the counterpart line its account — as the space renamed it', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('spacename'), { trackOutbox: false });
    const FEED = 'feed_545';
    // the global row carries the bank's own name; the space calls it PayPal
    await seedRepo.upsert('account', FEED, 'pp545', {
      name: 'Okkes Doker', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0,
    });
    await seedRepo.upsert('accountLink', DEMO_SPACE_ID, accountLinkId(DEMO_SPACE_ID, FEED), {
      feedSpaceId: FEED, accountId: 'pp545', displayName: 'PayPal',
    });
    await seedRepo.upsert('transaction', FEED, 'g545', {
      accountId: 'pp545', date: '2026-10-12', amountCents: -799, currency: 'EUR', merchant: 'Google Payment Ireland Limited',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'b545', {
      accountId: 'demo_main', date: '2026-10-14', amountCents: -799, currency: 'EUR',
      merchant: 'PayPal Europe', catId: 'transferOut', needsReview: 0, linkedAccountId: 'pp545', transferPeerId: 'g545',
    });
    seed.close();
    cleanup();
    renderApp('/transactions/g545');
    await screen.findByTestId('screen-tx-detail');
    await waitFor(() => expect(screen.getByTestId('tx-detail-account-row').textContent).toContain('PayPal'));
    expect(screen.getByTestId('tx-detail-account-row').textContent).not.toContain('Okkes Doker');
    cleanup();
    renderApp('/transactions/b545');
    await screen.findByTestId('screen-tx-detail');
    const peerRow = await screen.findByTestId('tx-detail-peer');
    await waitFor(() => expect(peerRow.textContent).toContain('PayPal'));
    expect(peerRow.textContent).not.toContain('Okkes Doker');
  }, 25_000);

  it('#237 r2: re-picking on the SAME counter account still pairs (linkChanged=false path)', async () => {
    // the row already links the account; re-picking there used to write nothing, as only link changes carried the peer
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('samepick'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'wl3', {
      name: 'Wallet 3', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rp1', {
      accountId: 'demo_main', date: '2026-07-22', amountCents: -4367, currency: 'EUR',
      merchant: 'PayPal Europe', catId: 'transferOut', needsReview: 0, linkedAccountId: 'wl3',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rp2', {
      accountId: 'wl3', date: '2026-07-21', amountCents: -4356, currency: 'EUR',
      merchant: 'Axosoft, LLC', catId: 'consumption', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/rp1');
    await screen.findByTestId('screen-tx-detail');
    await waitFor(() =>
      expect(screen.getByTestId('tx-detail-linked-account').textContent).toContain('Wallet 3'), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('tx-detail-counter-row'));
    fireEvent.click(await screen.findByTestId('counter-pick-wl3'));
    await screen.findByTestId('counter-samesign-hint');
    fireEvent.click((await screen.findByTestId('counter-dup-rp2')).querySelector('button')!);

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await db.transactions.get('rp1'))?.transferPeerId).toBe('rp2');
      expect((await db.transactions.get('rp2'))?.transferPeerId).toBe('rp1');
      expect((await db.transactions.get('rp2'))?.catId).toBe('consumption');
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('#237 r2: a ONE-WAY pair renders from the pointed side, heals its reciprocal, and stops being offered', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('oneway'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'wl4', {
      name: 'Wallet 4', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0,
    });
    // the one-way state an old bug left behind: the bank leg points at the purchase, the purchase knows nothing
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'owb', {
      accountId: 'demo_main', date: '2026-07-17', amountCents: -4356, currency: 'EUR',
      merchant: 'PayPal Europe', catId: 'transferOut', needsReview: 0,
      linkedAccountId: 'wl4', transferPeerId: 'owp',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'owp', {
      accountId: 'wl4', date: '2026-07-16', amountCents: -4356, currency: 'EUR',
      merchant: 'Axosoft, LLC', catId: 'consumption', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/transactions/owp');
    await screen.findByTestId('screen-tx-detail');
    const peerRow = await screen.findByTestId('tx-detail-peer');
    expect(peerRow.textContent).toContain('PayPal Europe');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await db.transactions.get('owp'))?.transferPeerId).toBe('owb');
    }, { timeout: 8000 });
    db.close();
  }, 25_000);
});

/** a made-up book: checking, a hand-kept savings pot, one -100.00 payment linked to the pot (its leg minted) */
async function linkedPaymentBook(dbName: string) {
  indexedDB.deleteDatabase(dbName);
  const db = new MunniDB(dbName);
  const repo = new Repo(new DexieBackend(db), new HlcClock('f412'), { trackOutbox: false });
  await repo.upsert('space', 'priv', 'priv', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('account', 'priv', 'chk', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
  await repo.upsert('account', 'priv', 'pot', { name: 'Pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
  await repo.upsert('transaction', 'priv', 'pay', {
    accountId: 'chk', date: '2026-08-01', amountCents: -10_000, currency: 'EUR', merchant: 'To the pot', catId: 'savingDeposit', needsReview: 0,
  });
  const { writeTxTransform } = await import('@/db/joined');
  const tx = { id: 'pay', spaceId: 'priv', feedSpaceId: undefined, needsReview: 0 as const };
  await writeTxTransform(repo, tx, { linkedAccountId: 'pot' });
  expect(await db.transactions.get(mintId('pay', 'pot'))).toMatchObject({ accountId: 'pot', amountCents: 10_000 });
  expect((await shownBalance(db, 'pot'))).toBe(10_000);
  return { db, repo, tx, writeTxTransform };
}

/** every live leg munni keeps on the pot, and the pot's stored balance */
async function potLegs(db: MunniDB) {
  const legs = (await db.transactions.toArray()).filter((row) => row.deleted === 0 && row.accountId === 'pot');
  return { amounts: legs.map((row) => row.amountCents).sort((a, b) => a - b), balance: (await shownBalance(db, 'pot')) };
}

describe('a split of a linked payment: the pot holds what the parts say', () => {
  it('splitting -100.00 into 60.00 to the pot and 40.00 groceries leaves the pot exactly +60.00', async () => {
    const { db, repo, tx, writeTxTransform } = await linkedPaymentBook('munni_f412_detail');
    const splitStage = [
      { id: 'sp1', catId: 'savingDeposit', amountCents: 6000, txType: 'saving' as const, linkedAccountId: 'pot' },
      { id: 'sp2', catId: 'groceries', amountCents: 4000 },
    ];
    // the fields the detail's Apply lands in one write
    await writeTxTransform(repo, tx, { splits: splitStage, catId: 'savingDeposit', cats: null as never, needsReview: 0 });

    expect(await potLegs(db)).toEqual({ amounts: [6000], balance: 6000 });
    const row = await db.transactions.get('pay');
    expect(row?.linkedAccountId ?? undefined).toBeUndefined();
    expect(row?.transferPeerId ?? undefined).toBeUndefined();
    expect(row?.splits?.[0]).toMatchObject({ linkedAccountId: 'pot', transferPeerId: mintId(partMirrorSourceId('pay', 'sp1'), 'pot') });

    // the way back: without parts the row is a plain payment again, linked to nothing until the person links it
    await writeTxTransform(repo, tx, { splits: null as never, catId: 'groceries' });
    expect((await db.transactions.get('pay'))?.linkedAccountId ?? undefined).toBeUndefined();
    await writeTxTransform(repo, tx, { linkedAccountId: 'pot' });
    expect(await db.transactions.get(mintId('pay', 'pot'))).toMatchObject({ deleted: 0, accountId: 'pot', amountCents: 10_000 });
    db.close();
  });
});

  it('a note from another device shows in the open field until this person types, and leaving the field never puts the old one back', async () => {
    renderApp('/transactions/dm6');
    const field = (await screen.findByTestId('tx-detail-notes')) as HTMLTextAreaElement;
    // the title changes with it, so the page says when the change is in
    const elsewhere = async (notes: string, merchant: string) => {
      await fromAnotherDevice('munni_demo', async (repo) => void (await repo.upsert('transaction', DEMO_SPACE_ID, 'dm6', { notes, merchant })));
      await waitFor(() => expect(screen.getByTestId('tx-detail-title').textContent).toContain(merchant));
      await act(async () => undefined);
    };
    act(() => field.focus());
    await elsewhere('from the train', 'First shop');
    expect(field.value).toBe('from the train');

    fireEvent.change(field, { target: { value: 'mine' } });
    await elsewhere('from the office', 'Second shop');
    expect(field.value).toBe('mine');
    act(() => field.blur());
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.transactions.get('dm6'))?.notes).toBe('mine'));

    act(() => field.focus());
    await elsewhere('from the train again', 'Third shop');
    expect(field.value).toBe('from the train again');
    act(() => field.blur());
    expect((await db.transactions.get('dm6'))?.notes).toBe('from the train again');
    db.close();
  }, 20_000);

describe('a counterparty another device sets while the category sheet is open on the payment’s page (demo tx dm6)', () => {
  beforeEach(async () => {
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  const saveButton = () => screen.getAllByTestId('part-cat-save').at(-1)!;
  /** the sheet stands on `catId`, the ask it opened walked away from; then the other device names the savings account */
  const pickThenElsewhere = async (catId: string, asks: boolean) => {
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId(`catpicker-${catId}`));
    if (asks) {
      await screen.findByTestId('counter-accounts');
      fireEvent.keyDown(window, { key: 'Escape' });
    }
    await fromAnotherDevice('munni_demo', (repo) => repo.upsert('transaction', DEMO_SPACE_ID, 'dm6', { linkedAccountId: 'demo_save', catId: 'savingDeposit' }));
    await waitFor(() => expect(screen.getByTestId('tx-detail-linked-account').textContent).toContain('Demo Savings'));
  };
  const stored = async () => {
    const db = new MunniDB('munni_demo');
    const row = await db.transactions.get('dm6');
    db.close();
    return [row?.catId, row?.linkedAccountId ?? null];
  };

  it('is kept when it goes with the category confirmed', async () => {
    await pickThenElsewhere('savingDeposit', true);
    fireEvent.click(saveButton());
    await waitFor(() => expect(hasOpenSheet()).toBe(false), { timeout: 5000 });
    expect(await stored()).toEqual(['savingDeposit', 'demo_save']);
  }, 25_000);

  it('holds the sheet and is named when it does not; the person keeps it, and the category follows it', async () => {
    await pickThenElsewhere('groceries', false);
    fireEvent.click(saveButton());
    expect((await screen.findByTestId('part-cat-counter-conflict')).textContent).toContain('Demo Savings');
    expect(hasOpenSheet()).toBe(true);
    expect(await stored()).toEqual(['savingDeposit', 'demo_save']);
    fireEvent.click(screen.getByTestId('part-cat-counter-keep'));
    await waitFor(() => expect(screen.queryByTestId('part-cat-counter-conflict')).toBeNull());
    expect(screen.getAllByTestId('part-cat-0').at(-1)!.textContent).toContain('Set aside');
    fireEvent.click(saveButton());
    await waitFor(() => expect(hasOpenSheet()).toBe(false), { timeout: 5000 });
    expect(await stored()).toEqual(['savingDeposit', 'demo_save']);
  }, 25_000);

  it('left out, the category is saved without it', async () => {
    await pickThenElsewhere('groceries', false);
    fireEvent.click(saveButton());
    fireEvent.click(await screen.findByTestId('part-cat-counter-drop'));
    fireEvent.click(saveButton());
    await waitFor(async () => expect(await stored()).toEqual(['groceries', null]), { timeout: 5000 });
  }, 25_000);
});

describe('a note typed and left by going straight back', () => {
  const IDS = { payment: 'note-pay', part: 'note-split' } as const;

  beforeEach(async () => {
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('note-left'), { trackOutbox: false });
    const payment = { accountId: 'demo_main', date: isoDaysAgo(1), amountCents: -3_000, currency: 'EUR', merchant: 'Lantern Books', catId: 'groceries', needsReview: 0 } as const;
    await repo.upsert('transaction', DEMO_SPACE_ID, IDS.payment, { ...payment, importRef: 'bank-note-pay', notes: 'the stored note' });
    await repo.upsert('transaction', DEMO_SPACE_ID, IDS.part, {
      ...payment,
      importRef: 'bank-note-split',
      splits: [
        { id: 'n1', catId: 'groceries', amountCents: 2_000, notes: 'the stored part note' },
        { id: 'n2', catId: 'telecom', amountCents: 1_000 },
      ],
    });
    db.close();
    cleanup();
  });

  const openNote = async (kind: 'payment' | 'part') => {
    const path = `/transactions/${IDS[kind]}${kind === 'part' ? '?part=n1' : ''}`;
    const { history, personBack } = personHistory(['/budgets', path]);
    renderApp(path, { history });
    const testId = kind === 'payment' ? 'tx-detail-notes' : 'tx-part-notes';
    const field = (await screen.findByTestId(testId)) as HTMLTextAreaElement;
    const stored = async () => {
      const db = new MunniDB('munni_demo');
      const row = await db.transactions.get(IDS[kind]);
      db.close();
      return kind === 'payment' ? row?.notes : row?.splits?.[0].notes;
    };
    return { field, testId, stored, before: await stored(), type: (text: string) => fireEvent.change(field, { target: { value: text } }), back: () => act(async () => personBack()) };
  };

  it.each(['payment', 'part'] as const)('the note of a %s is stored before the page goes, and the page waits for that write alone', async (kind) => {
    const note = await openNote(kind);
    const letIn = holdWrites('transaction');
    note.type('typed on the way out');
    await note.back();
    expect(screen.getByTestId(note.testId)).toBeTruthy();
    expect(await note.stored()).toBe(note.before);
    await letIn();
    await screen.findByTestId('screen-budgets');
    expect(await note.stored()).toBe('typed on the way out');
  }, 20_000);

  it.each(['payment', 'part'] as const)('the note of a %s the device cannot store holds the page; the next try stores it and goes', async (kind) => {
    const note = await openNote(kind);
    const mend = refuseWrites('transaction');
    note.type('typed on the way out');
    fireEvent.click(screen.getByTestId('tx-detail-back'));
    expect((await screen.findByTestId(`${note.testId}-failed`)).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(note.field.value).toBe('typed on the way out');
    expect(screen.queryByTestId('screen-budgets')).toBeNull();
    await mend();
    fireEvent.click(screen.getByTestId(`${note.testId}-failed-retry`));
    await screen.findByTestId('screen-budgets');
    expect(await note.stored()).toBe('typed on the way out');
  }, 20_000);

  it.each(['payment', 'part'] as const)('the note of a %s the device cannot store can be let go: the page goes and the stored one stands', async (kind) => {
    const note = await openNote(kind);
    refuseWrites('transaction');
    note.type('typed on the way out');
    await note.back();
    fireEvent.click(await screen.findByTestId(`${note.testId}-failed-discard`));
    await screen.findByTestId('screen-budgets');
    expect(await note.stored()).toBe(note.before);
  }, 20_000);

  describe('on a page opened by editing the address by hand', () => {
    const openTyped = async () => {
      const tab = browserTab([
        { path: '/home', state: { __TSR_index: 0, key: 'k0', __TSR_key: 'k0' } },
        { path: '/budgets', state: { __TSR_index: 1, key: 'k1', __TSR_key: 'k1' } },
      ]);
      const { router } = renderApp('/budgets', { history: numberedHistory(tab.win) });
      await screen.findByTestId('screen-budgets');
      act(() => tab.typeAddress(`/transactions/${IDS.payment}`));
      const field = (await screen.findByTestId('tx-detail-notes')) as HTMLTextAreaElement;
      fireEvent.change(field, { target: { value: 'typed on the way out' } });
      return { tab, router, field };
    };

    it.each([
      ['the page’s arrow', () => void fireEvent.click(screen.getByTestId('tx-detail-back'))],
      ['the browser’s back', (tab: ReturnType<typeof browserTab>) => tab.personBack()],
    ])('a note the device cannot store holds the step back by %s; let go, the page goes one step and the history is as it was', async (_by, back) => {
      const { tab, router, field } = await openTyped();
      refuseWrites('transaction');
      for (let time = 0; time < 2; time++) {
        back(tab);
        await screen.findByTestId('tx-detail-notes-failed');
        await waitFor(() => expect(tab.at()).toBe(2));
        expect(router.history.location.pathname).toBe(`/transactions/${IDS.payment}`);
        expect(field.value).toBe('typed on the way out');
      }
      fireEvent.click(screen.getByTestId('tx-detail-notes-failed-discard'));
      await screen.findByTestId('screen-budgets');
      await waitFor(() => expect(tab.at()).toBe(1));
      expect(tab.entries.map((entry) => entry.path)).toEqual(['/home', '/budgets', `/transactions/${IDS.payment}`]);
    }, 20_000);

    it('a note the device stores is written and the step back is taken', async () => {
      const { tab } = await openTyped();
      tab.personBack();
      await screen.findByTestId('screen-budgets');
      expect(tab.at()).toBe(1);
      const db = new MunniDB('munni_demo');
      expect((await db.transactions.get(IDS.payment))?.notes).toBe('typed on the way out');
      db.close();
    }, 20_000);
  });

  it('a tab of the bottom bar waits for the note too', async () => {
    const note = await openNote('payment');
    note.type('typed on the way out');
    fireEvent.click(screen.getByTestId('tab-home'));
    await screen.findByTestId('screen-home');
    expect(await note.stored()).toBe('typed on the way out');
  }, 20_000);
});

describe('the counterparty of a payment on a pot’s or a loan’s own ledger (#857)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  const DAY = '2026-02-03';
  const openOn = async (accountId: string, amountCents: number, catId: string) => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    await fromAnotherDevice('munni_demo', async (repo) => {
      await seedEveryKind(repo, DEMO_SPACE_ID);
      // a title no account's name is found in: munni would name the other side itself
      await repo.upsert('transaction', DEMO_SPACE_ID, 'own', { accountId, date: DAY, amountCents, currency: 'EUR', merchant: 'Testbetaling', catId, needsReview: 0 });
    });
    cleanup();
    renderApp('/transactions/own');
    fireEvent.click(await screen.findByTestId('tx-detail-counter-row'));
    await screen.findByTestId('counter-accounts');
  };
  const POTS = ['defaultacct_cash_demo_space', 'demo_main', 'k-brokerage', 'k-cash', 'k-credit', 'out-checking'];

  it.each([
    ['money set aside on a savings account', 'demo_save', 5_000, 'savingDeposit', [...POTS, 'k-savings']],
    ['money taken out of a savings account', 'demo_save', -5_000, 'savingWithdraw', [...POTS, 'k-savings']],
    ['interest filed on a savings account', 'demo_save', 5_000, 'savingInterest', [...POTS, 'k-savings']],
    ['a savings account’s row nobody filed', 'demo_save', 5_000, 'uncategorized', [...POTS, 'k-savings']],
    ['money invested, on the brokerage account', 'k-brokerage', 5_000, 'investContribution', ['defaultacct_cash_demo_space', 'demo_main', 'demo_save', 'k-cash', 'k-credit', 'k-savings', 'out-checking']],
    ['a repayment arriving on a credit card', 'k-credit', 5_000, 'loanRepayment', ['defaultacct_cash_demo_space', 'demo_main', 'demo_save', 'k-brokerage', 'k-cash', 'k-savings', 'out-checking']],
    ['money taken off a credit card', 'k-credit', -5_000, 'debtBorrowed', ['defaultacct_cash_demo_space', 'demo_main', 'demo_save', 'k-brokerage', 'k-cash', 'k-savings', 'out-checking']],
    ['the same repayment leaving the current account', 'demo_main', -5_000, 'loanRepayment', ['k-credit', 'k-loan', 'k-mortgage', 'out-loan']],
    ['a repayment on the loan itself', 'k-loan', 5_000, 'loanRepayment', [...POTS, 'demo_save', 'k-mortgage', 'k-savings', 'out-loan']],
  ])('%s: the accounts offered', async (_name, accountId, cents, catId, offered) => {
    await openOn(accountId, cents, catId);
    await waitFor(() => expect(offeredIn(document)).toEqual([...offered].sort((a, b) => a.localeCompare(b))));
  }, 20_000);

  it.each([
    ['set aside from a regular account', 'demo_save', 5_000, 'savingDeposit', 'demo_main', 'savingDeposit', 'savingDeposit'],
    ['taken out to a regular account', 'demo_save', -5_000, 'savingWithdraw', 'demo_main', 'savingWithdraw', 'savingWithdraw'],
    ['set aside from another savings account', 'demo_save', 5_000, 'savingDeposit', 'k-savings', 'savingDeposit', 'savingWithdraw'],
    ['taken out to be invested', 'demo_save', -5_000, 'savingWithdraw', 'k-brokerage', 'savingWithdraw', 'investContribution'],
    ['a loan repaid from a regular account', 'k-loan', 5_000, 'loanRepayment', 'demo_main', 'loanRepayment', 'loanRepayment'],
    ['a card repaid from a regular account', 'k-credit', 5_000, 'loanRepayment', 'demo_main', 'loanRepayment', 'transferOut'],
    ['a repayment to a card from a regular account', 'demo_main', -5_000, 'loanRepayment', 'k-credit', 'loanRepayment', 'transferIn'],
    ['money borrowed onto a savings account', 'k-loan', -5_000, 'debtBorrowed', 'demo_save', 'debtBorrowed', 'savingDeposit'],
  ])('%s: the pick keeps the row’s category and makes the other side with its own', async (_name, accountId, cents, catId, counterId, ownCat, legCat) => {
    await openOn(accountId, cents, catId);
    const db = new MunniDB('munni_demo');
    const before = [await shownBalance(db, accountId), await shownBalance(db, counterId)];
    fireEvent.click(await screen.findByTestId(`counter-pick-${counterId}`));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    const legId = mintId('own', counterId);
    await waitFor(async () => expect((await db.transactions.get('own'))?.transferPeerId).toBe(legId), { timeout: 5000 });
    expect(await db.transactions.get('own')).toMatchObject({ catId: ownCat, linkedAccountId: counterId });
    expect(await db.transactions.get(legId)).toMatchObject({ accountId: counterId, amountCents: -cents, catId: legCat, linkedAccountId: accountId, transferPeerId: 'own' });
    expect([await shownBalance(db, accountId), await shownBalance(db, counterId)]).toEqual([before[0], before[1]! - cents]);
    db.close();
  }, 20_000);

  it('a card’s own interest has no account on the other side, and the ask says so', async () => {
    await openOn('k-credit', -5_000, 'debtInterest');
    expect((await screen.findByTestId('counter-empty')).textContent).toContain('no account stands on the other side');
    expect(offeredIn(document)).toEqual([]);
    expect(screen.queryByTestId('counter-full-setup')).toBeNull();
  }, 20_000);

  it('an account outside the space is named on a savings account’s row and gets no row of its own', async () => {
    await openOn('demo_save', 5_000, 'savingDeposit');
    const db = new MunniDB('munni_demo');
    fireEvent.click(await screen.findByTestId('counter-pick-out-checking'));
    await waitFor(async () => expect((await db.transactions.get('own'))?.linkedAccountId).toBe('out-checking'), { timeout: 5000 });
    expect((await db.transactions.get('own'))?.catId).toBe('savingDeposit');
    expect(await db.transactions.filter((row) => row.accountId === 'out-checking').count()).toBe(0);
    db.close();
  }, 20_000);

  it('with a counterparty standing, a savings account’s row is offered its own movement in the category picker', async () => {
    await openOn('demo_save', 5_000, 'savingDeposit');
    fireEvent.click(await screen.findByTestId('counter-pick-out-checking'));
    await waitFor(() => expect(screen.getByTestId('tx-detail-linked-account').textContent).toContain('out-checking'));
    fireEvent.click(screen.getByTestId('tx-detail-cats-edit'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    await screen.findByTestId('catpicker-clear-counter');
    expect(await screen.findByTestId('catpicker-savingDeposit')).toBeTruthy();
    expect(screen.queryByTestId('catpicker-savingInterest')).toBeNull();
  }, 20_000);

  it('money set aside on a regular account still names a savings account and nothing else', async () => {
    await openOn('demo_main', -5_000, 'savingDeposit');
    await waitFor(() => expect(offeredIn(document)).toEqual(['demo_save', 'k-savings']));
  }, 20_000);
});
