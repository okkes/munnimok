// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localToday } from '@/application/recurring';
import { DexieBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { TransactionRow, TxSplitCat } from '@/db/types';
import { visibleAccounts, visibleTransactions } from '@/db/joined';
import { accountLinkId, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { hasOpenSheet } from '@/ui/Sheet';
import { offeredIn, seedEveryKind } from '@/test/ledgers';
import { USER_TEST_DB, renderApp, renderAppAsUser } from '@/test/harness';
import { saveEvent } from '@/application/eventStore';
import { setShownBalance, shownBalance } from '@/test/balances';
import { settingsArrived } from '@/lib/settingsBus';

/** the ask is answered with `pot`, or walked away from with null (#348) */
const pickMovement = async (catId: string, pot: string | null) => {
  fireEvent.click(screen.getByTestId('txform-category'));
  fireEvent.click(await screen.findByTestId('part-cat-0'));
  fireEvent.click(await screen.findByTestId(`catpicker-${catId}`));
  if (pot) fireEvent.click(await screen.findByTestId(`counter-pick-${pot}`));
  else {
    await screen.findByTestId('counter-accounts');
    fireEvent.keyDown(window, { key: 'Escape' });
  }
  fireEvent.click(await screen.findByTestId('part-cat-save'));
  await waitFor(() => expect((screen.getByTestId('txform-counter') as HTMLButtonElement).disabled).toBe(false));
};

/** once the category editor's ask has been open its rows stay mounted: the form's own sheet renders first */
const formCounterSheet = (testId: string): HTMLElement => screen.getAllByTestId(testId)[0];

const openForm = async () => {
  renderApp('/transactions');
  await screen.findByTestId('tx-list');
  fireEvent.click(screen.getByTestId('tx-add'));
  await screen.findByTestId('txform-save');
  // two demo manual accounts: nothing pre-selects
  fireEvent.click(await screen.findByTestId('txform-account'));
  fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
};

describe('TxFormSheet (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('save stays tappable — an invalid tap names the blocker until the form is whole (#195)', async () => {
    await openForm();
    const save = screen.getByTestId('txform-save') as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(await screen.findByTestId('txform-save-blocker')).toBeTruthy();
    expect(screen.getByTestId('txform-merchant').getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Bakker' } });
    expect(screen.getByTestId('txform-save-blocker').textContent).toBe('Enter an amount first');
    expect(screen.getByTestId('txform-merchant').getAttribute('aria-invalid')).toBe('false');

    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '0' } });
    expect(screen.getByTestId('txform-save-blocker').textContent).toBe('Enter an amount above zero'); // zero is not a transaction

    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '4,50' } });
    await waitFor(() => expect(screen.queryByTestId('txform-save-blocker')).toBeNull());
    // 15s cap: a coverage-load flake at the 5s default; a second flake means reworking, not re-timing
  }, 15_000);

  it('digits typed in the amount are whole units, and the decimal mark starts the cents', async () => {
    await openForm();
    const amount = screen.getByTestId('txform-amount') as HTMLInputElement;
    const shown: string[] = [];
    for (const key of '550.755') {
      fireEvent.change(amount, { target: { value: amount.value + key } });
      shown.push(amount.value);
    }
    expect(shown).toEqual(['5', '55', '550', '550.', '550.7', '550.75', '550.75']);
  });

  it('#348: adding is a screen of its own — the saved expense opens as its own page', async () => {
    await openForm();
    expect(screen.getByTestId('screen-tx-create')).toBeTruthy();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '12,34' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Bakker Bart' } });

    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-groceries'));
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    // #711: Groceries › Other reads as its main
    await waitFor(() => expect(screen.getByTestId('txform-category').textContent).toContain('Groceries'));

    fireEvent.click(screen.getByTestId('txform-save'));
    // generous timeout: coverage instrumentation slows the liveQuery round-trip
    await waitFor(
      () => {
        const detail = screen.getByTestId('screen-tx-detail');
        expect(detail.textContent).toContain('Bakker Bart');
        expect(screen.getByTestId('tx-detail-amount').textContent).toContain('12.34');
        expect(screen.getByTestId('tx-detail-category-row').textContent).toBe('GroceriesExpense€12.34');
      },
      { timeout: 5000 },
    );
    expect(screen.queryByTestId('screen-tx-create')).toBeNull();
    // coverage instrumentation pushes this flow past vitest's 5s default
  }, 15_000);

  it('a new entry just after midnight is dated the person’s own day — east of Greenwich the UTC day is still yesterday', async () => {
    const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
    const zone = env.TZ;
    env.TZ = 'Europe/Amsterdam';
    // 00:30 on 10 November in Amsterdam
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-09T23:30:00Z') });
    try {
      await openForm();
      expect((screen.getByTestId('txform-date') as HTMLInputElement).value).toBe('2026-11-10');
    } finally {
      vi.useRealTimers();
      if (zone === undefined) delete env.TZ;
      else env.TZ = zone;
    }
  }, 15_000);

  it('Add tapped twice writes the transaction once', async () => {
    await openForm();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '12,34' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Double Tap Bakery' } });
    const add = screen.getByTestId('txform-save');
    // the screen stays up until the saved row's page is there: a second tap lands on the same button
    fireEvent.click(add);
    fireEvent.click(add);

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const written = await waitFor(async () => {
      const rows = (await db.transactions.toArray()).filter((row) => row.merchant === 'Double Tap Bakery');
      expect(rows.length).toBeGreaterThan(0);
      return rows;
    }, { timeout: 5000 });
    expect(written).toHaveLength(1);
    await screen.findByTestId('screen-tx-detail', {}, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('money set aside on a hand-kept pot in another currency asks for the amount on the pot when no rate is known, and the leg takes what was typed', async () => {
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
    ]);
    await openForm();
    const seed = new MunniDB('munni_demo');
    await new Repo(new DexieBackend(seed), new HlcClock('fxpot'), { trackOutbox: false }).upsert('account', 'demo_space', 'usd-pot', {
      name: 'Dollar pot', type: 'savings', source: 'manual', currency: 'USD', balanceCents: 0, openingCents: 0,
    });
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'To the dollar pot' } });
    await pickMovement('savingDeposit', 'usd-pot');
    expect(await screen.findByTestId('txform-counter-cents-norate')).toBeTruthy();
    fireEvent.change(screen.getByTestId('txform-counter-cents'), { target: { value: '54,10' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const legs = await seed.transactions.filter((r) => r.accountId === 'usd-pot' && r.deleted === 0).toArray();
      expect(legs).toHaveLength(1);
      expect(legs[0]).toMatchObject({ amountCents: 5_410, currency: 'USD' });
      expect(legs[0].fx ?? null).toBeNull();
    }, { timeout: 5000 });
    seed.close();
  }, 20_000);

  it('#348 (user): the counterparty waits for the category — an ordinary filing leaves it shut, a movement opens it', async () => {
    await openForm();
    const counter = () => screen.getByTestId('txform-counter') as HTMLButtonElement;
    expect(counter().disabled).toBe(true);
    fireEvent.click(counter());
    expect(screen.queryByTestId('counter-accounts')).toBeNull();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '25,00' } });
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    await waitFor(() => expect(counter().textContent).toContain('Demo Savings'));
    expect(counter().disabled).toBe(false);
    expect(screen.getByTestId('txform-category').textContent).toContain('Set aside');
  }, 15_000);

  it('#348 (user): the event and the note are set while adding; a reimbursement is picked on the way and written with the row', async () => {
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
    ]);
    await openForm();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('ev348'), { trackOutbox: false });
    await saveEvent(seedRepo, 'demo_space', 'ev348', { name: 'Wedding' });
    await seedRepo.upsert('transaction', 'demo_space', 'pay348', {
      accountId: 'demo_main', date: new Date().toISOString().slice(0, 10), amountCents: 4_000, currency: 'EUR', merchant: 'Bas pays back', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '80,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Flowers for Anna' } });
    fireEvent.click(screen.getByTestId('txform-event'));
    fireEvent.click(await screen.findByTestId('txform-event-ev348'));
    await waitFor(() => expect(screen.getByTestId('txform-event').textContent).toContain('Wedding'));
    fireEvent.change(screen.getByTestId('txform-notes'), { target: { value: 'Half is Bas’s share' } });
    const db = new MunniDB('munni_demo');
    const saved = async () => (await db.transactions.toArray()).find((r) => r.merchant === 'Flowers for Anna');

    fireEvent.click(screen.getByTestId('txform-link-reimb'));
    await screen.findByTestId('screen-reimb-link', {}, { timeout: 5000 });
    expect((await screen.findByTestId('reimb-link-anchor', {}, { timeout: 5000 })).textContent).toContain('Flowers for Anna');
    fireEvent.click(screen.getByTestId('reimb-link-back'));
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
    expect((screen.getByTestId('txform-merchant') as HTMLInputElement).value).toBe('Flowers for Anna');
    expect((screen.getByTestId('txform-notes') as HTMLTextAreaElement).value).toBe('Half is Bas’s share');
    expect(screen.getByTestId('txform-reimb-sub').textContent).toContain('linked when you add');
    expect(await saved()).toBeUndefined();

    fireEvent.click(screen.getByTestId('txform-link-reimb'));
    await screen.findByTestId('reimb-link-list', {}, { timeout: 5000 });
    fireEvent.click((await screen.findAllByTestId(/^reimb-(pick|suggest)-pay348-check$/, {}, { timeout: 5000 }))[0]);
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('txform-reimb-sub').textContent).toContain('1 picked');
    expect(screen.getByTestId('txform-reimb-staged-pay348').textContent).toContain('€40.00');
    expect(await saved()).toBeUndefined();
    expect((await db.transactions.get('pay348'))?.cats ?? null).toBeNull();

    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '30,00' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    expect((await screen.findByTestId('txform-reimb-note')).textContent).toContain('€40.00');
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '80,00' } });

    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = await saved();
      expect(row).toMatchObject({ eventId: 'ev348', notes: 'Half is Bas’s share', amountCents: -8000 });
      expect(row?.reimbursements).toEqual([{ txId: 'pay348', amountCents: 4_000 }]);
      expect(row?.cats?.find((c) => c.catId === 'reimbursed')?.amountCents).toBe(4_000);
      expect((await db.transactions.get('pay348'))?.catId).toBe('reimbursed');
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('a corrected amount is shared out over the entry’s parts, and a transfer’s other side follows it', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }, { legacyMintId }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
      import('@/domain/feedIds'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('ed'), { trackOutbox: false });
    const base = { accountId: 'demo_main', date: localToday(), currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', 'demo_space', 'apart667', {
      ...base, amountCents: -10_000, merchant: 'Taken apart', catId: 'groceries',
      splits: [{ id: 'p1', catId: 'groceries', amountCents: 6_000 }, { id: 'p2', catId: 'restaurants', amountCents: 4_000 }],
    });
    const leg = legacyMintId('moved667');
    await repo.upsert('transaction', 'demo_space', 'moved667', {
      ...base, amountCents: -10_000, merchant: 'Set aside', catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: leg,
    });
    await repo.upsert('transaction', 'demo_space', leg, {
      ...base, accountId: 'demo_save', amountCents: 10_000, merchant: 'Set aside', catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: 'moved667',
    });
    const potBefore = (await shownBalance(db, 'demo_save'))!;

    const correct = async (id: string, amount: string) => {
      cleanup();
      renderApp(`/transactions/${id}`);
      fireEvent.click(await screen.findByTestId('tx-detail-edit'));
      await screen.findByTestId('txform-save');
      fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: amount } });
      fireEvent.click(screen.getByTestId('txform-save'));
    };

    await correct('apart667', '80,00');
    await waitFor(async () => {
      const row = await db.transactions.get('apart667');
      expect(row?.amountCents).toBe(-8_000);
      expect(row?.splits?.map((part) => [part.id, part.amountCents])).toEqual([['p1', 4_800], ['p2', 3_200]]);
    }, { timeout: 8000 });

    await correct('moved667', '150,00');
    await waitFor(async () => {
      expect((await db.transactions.get('moved667'))?.amountCents).toBe(-15_000);
      expect((await db.transactions.get(leg))?.amountCents).toBe(15_000);
      expect((await shownBalance(db, 'demo_save'))).toBe(potBefore + 5_000);
    }, { timeout: 8000 });
    db.close();
  }, 40_000);

  it('an entry is shown and corrected in its account currency own decimals: yen, euro and dinar', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('cur'), { trackOutbox: false });
    const cases = [
      { currency: 'JPY', shown: '1234', typed: '2,500' },
      { currency: 'EUR', shown: '12.34', typed: '25,00' },
      { currency: 'KWD', shown: '1.234', typed: '2,5' },
    ];
    for (const { currency } of cases) {
      await repo.upsert('account', 'demo_space', `acc-${currency}`, { name: `Pot ${currency}`, type: 'checking', source: 'manual', balanceCents: 0, currency });
      await repo.upsert('transaction', 'demo_space', `tx-${currency}`, {
        accountId: `acc-${currency}`, date: localToday(), currency, needsReview: 0, amountCents: -1234, merchant: 'Corner shop', catId: 'groceries',
      });
    }
    for (const { currency, shown, typed } of cases) {
      cleanup();
      renderApp(`/transactions/tx-${currency}`);
      fireEvent.click(await screen.findByTestId('tx-detail-edit'));
      await screen.findByTestId('txform-save');
      expect((screen.getByTestId('txform-amount') as HTMLInputElement).value, currency).toBe(shown);
      fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: typed } });
      fireEvent.click(screen.getByTestId('txform-save'));
      await waitFor(async () => expect((await db.transactions.get(`tx-${currency}`))?.amountCents, currency).toBe(-2500), { timeout: 8000 });
    }
    db.close();
  }, 40_000);

  it('in Dutch, the amount of a payment opened for a change has a decimal comma', async () => {
    renderApp('/transactions/dm6');
    localStorage.setItem('munni_lang', 'nl');
    act(() => settingsArrived());
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    expect((screen.getByTestId('txform-amount') as HTMLInputElement).value).toBe('52,40');
  });

  /** typed key by key over whatever stands in the field, the first key replacing it whole */
  const typeAmountKeys = ([first, ...keys]: string) => {
    const amount = screen.getByTestId('txform-amount') as HTMLInputElement;
    fireEvent.change(amount, { target: { value: first } });
    for (const key of keys) fireEvent.change(amount, { target: { value: amount.value + key } });
  };

  it('the amount takes the decimals of the account’s currency and no more: yen, euro and dinar', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('reg'), { trackOutbox: false });
    const cases = [
      { currency: 'JPY', shown: '1234', next: '12345', typed: '15678', left: '15678' },
      { currency: 'EUR', shown: '12.34', next: '12.34', typed: '1.56', left: '1.56' },
      { currency: 'KWD', shown: '1.234', next: '1.234', typed: '1.567', left: '1.567' },
    ];
    for (const { currency } of cases) {
      await repo.upsert('account', 'demo_space', `acc-${currency}`, { name: `Pot ${currency}`, type: 'checking', source: 'manual', balanceCents: 0, currency });
      await repo.upsert('transaction', 'demo_space', `tx-${currency}`, {
        accountId: `acc-${currency}`, date: localToday(), currency, needsReview: 0, amountCents: -1234, merchant: 'Corner shop', catId: 'groceries',
      });
    }
    db.close();
    for (const { currency, shown, next, typed, left } of cases) {
      cleanup();
      renderApp(`/transactions/tx-${currency}`);
      fireEvent.click(await screen.findByTestId('tx-detail-edit'));
      await screen.findByTestId('txform-save');
      const amount = screen.getByTestId('txform-amount') as HTMLInputElement;
      expect(amount.value, currency).toBe(shown);
      expect(amount.getAttribute('aria-label')).toBe(`Amount (${currency})`);
      expect(screen.getByTestId('currency-of-txform-amount').textContent).toBe(currency);
      fireEvent.change(amount, { target: { value: `${shown}5` } });
      expect(amount.value, currency).toBe(next);
      typeAmountKeys('1.5678');
      expect(amount.value, currency).toBe(typed);
      fireEvent.blur(amount);
      expect(amount.value, currency).toBe(left);
    }
  }, 40_000);

  /** a hand-kept account in yen beside the demo's euro accounts */
  const seedYenAccount = async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('yen'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'acc-yen', { name: 'Yen pot', type: 'checking', source: 'manual', balanceCents: 0, currency: 'JPY' });
    return { db, repo };
  };
  const pickAccount = async (id: string) => {
    fireEvent.click(screen.getByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId(`txform-account-${id}`));
  };
  it('another account in another currency keeps the typed amount as typed and reads it in that currency, both ways', async () => {
    const { db } = await seedYenAccount();
    cleanup();
    renderApp('/transactions');
    fireEvent.click(await screen.findByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    await pickAccount('demo_main');
    typeAmountKeys('5.5');
    fireEvent.blur(screen.getByTestId('txform-amount'));
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Noodle bar' } });
    await pickAccount('acc-yen');
    const amount = screen.getByTestId('txform-amount') as HTMLInputElement;
    await waitFor(() => expect(amount.getAttribute('aria-label')).toBe('Amount (JPY)'));
    expect(amount.value).toBe('5.50');
    expect(amount.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('switched-txform-amount').textContent).toBe('The amount is now in JPY.');
    typeAmountKeys('1200');
    expect(amount.value).toBe('1200');
    expect(screen.queryByTestId('switched-txform-amount')).toBeNull();
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Noodle bar');
      expect(row).toMatchObject({ amountCents: -1200, currency: 'JPY', accountId: 'acc-yen' });
    }, { timeout: 8000 });

    cleanup();
    renderApp('/transactions');
    fireEvent.click(await screen.findByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    await pickAccount('acc-yen');
    fireEvent.focus(screen.getByTestId('txform-amount'));
    typeAmountKeys('550');
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Tea house' } });
    await pickAccount('demo_main');
    await waitFor(() => expect(screen.getByTestId('txform-amount').getAttribute('aria-label')).toBe('Amount (EUR)'));
    expect((screen.getByTestId('txform-amount') as HTMLInputElement).value).toBe('550');
    expect(screen.getByTestId('switched-txform-amount').textContent).toBe('The amount is now in EUR.');
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Tea house');
      expect(row).toMatchObject({ amountCents: -55_000, currency: 'EUR', accountId: 'demo_main' });
    }, { timeout: 8000 });
    db.close();
  }, 40_000);

  it('a spread picked in one currency is shared out again over the amount the new currency reads', async () => {
    const { db, repo } = await seedYenAccount();
    const { localToday } = await import('@/application/recurring');
    await repo.upsert('transaction', 'demo_space', 'tx-spread', {
      accountId: 'demo_main', date: localToday(), currency: 'EUR', needsReview: 0, amountCents: -600, merchant: 'Market stall', catId: 'groceries',
      cats: [{ catId: 'groceries', amountCents: 400 }, { catId: 'transport', amountCents: 200 }],
    });
    cleanup();
    renderApp('/transactions/tx-spread');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    await pickAccount('acc-yen');
    await waitFor(() => expect(screen.getByTestId('txform-amount').getAttribute('aria-label')).toBe('Amount (JPY)'));
    fireEvent.focus(screen.getByTestId('txform-amount'));
    typeAmountKeys('900');
    // opened before the save, the spread already shows what the save will keep: no stale figure read in the new currency
    fireEvent.click(screen.getByTestId('txform-category'));
    await waitFor(() => expect((screen.getByTestId('part-cat-amount-0') as HTMLInputElement).value).toBe('600'));
    expect((screen.getByTestId('part-cat-amount-1') as HTMLInputElement).value).toBe('300');
    expect(screen.queryByTestId('part-cat-remainder')).toBeNull();
    fireEvent.click(screen.getByTestId('part-cat-save'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      expect(await db.transactions.get('tx-spread')).toMatchObject({
        amountCents: -900,
        currency: 'JPY',
        cats: [{ catId: 'groceries', amountCents: 600 }, { catId: 'transport', amountCents: 300 }],
      });
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('an entry with reimbursements linked in its currency is not moved to an account in another one', async () => {
    const { db, repo } = await seedYenAccount();
    const { localToday } = await import('@/application/recurring');
    const base = { accountId: 'demo_main', date: localToday(), currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', 'demo_space', 'back-yen', { ...base, amountCents: 1_000, merchant: 'Paid me back', catId: 'receivedReimbursement' });
    await repo.upsert('transaction', 'demo_space', 'lent-yen', {
      ...base, amountCents: -4_000, merchant: 'Lent out', catId: 'groceries', reimbursements: [{ txId: 'back-yen', amountCents: 1_000 }],
      cats: [{ catId: 'groceries', amountCents: 3_000 }, { catId: 'reimbursed', amountCents: 1_000 }],
    });
    cleanup();
    renderApp('/transactions/lent-yen');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    await pickAccount('acc-yen');
    fireEvent.focus(screen.getByTestId('txform-amount'));
    typeAmountKeys('9000');
    fireEvent.click(screen.getByTestId('txform-save'));
    expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('are in EUR');
    expect(await db.transactions.get('lent-yen')).toMatchObject({ amountCents: -4_000, currency: 'EUR', accountId: 'demo_main' });
    db.close();
  }, 30_000);

  it('an entry that was paid back is not corrected below what came back, nor turned into money in', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('pb'), { trackOutbox: false });
    const base = { accountId: 'demo_main', date: localToday(), currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', 'demo_space', 'back404', { ...base, amountCents: 10_000, merchant: 'Paid me back', catId: 'receivedReimbursement' });
    await repo.upsert('transaction', 'demo_space', 'lent404', {
      ...base, amountCents: -10_000, merchant: 'Lent out', catId: 'groceries', reimbursements: [{ txId: 'back404', amountCents: 10_000 }],
      cats: [{ catId: 'reimbursed', amountCents: 10_000 }],
    });
    cleanup();

    renderApp('/transactions/lent404');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '60,00' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('100.00 — more than the amount');

    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '100,00' } });
    fireEvent.click(screen.getByTestId('txform-income'));
    fireEvent.click(screen.getByTestId('txform-save'));
    expect((await screen.findByTestId('txform-turn-held-says')).textContent).toContain('Remove them first');
    expect(await db.transactions.get('lent404')).toMatchObject({ amountCents: -10_000, reimbursements: [{ txId: 'back404', amountCents: 10_000 }] });

    // raised, it saves: the links still fit, and what was paid back stays what it was
    fireEvent.click(screen.getByTestId('txform-expense'));
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '120,00' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => expect((await db.transactions.get('lent404'))?.amountCents).toBe(-12_000), { timeout: 8000 });
    expect((await db.transactions.get('lent404'))?.cats).toEqual([{ catId: 'groceries', amountCents: 2000 }, { catId: 'reimbursed', amountCents: 10_000 }]);
    db.close();
  }, 30_000);

  it('an entry moved away from an archived hand-kept account gives that account its money back', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('jar'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'old-jar', {
      name: 'Old jar', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 20_000, archived: 1,
    });
    await repo.upsert('transaction', 'demo_space', 'jar-spend', {
      accountId: 'old-jar', date: localToday(), currency: 'EUR', needsReview: 0, amountCents: -2_000, merchant: 'Bakery', catId: 'groceries',
    });
    const mainBefore = (await shownBalance(db, 'demo_main'))!;
    cleanup();

    renderApp('/transactions/jar-spend');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    fireEvent.click(screen.getByTestId('txform-save'));

    await waitFor(async () => expect((await shownBalance(db, 'demo_main'))).toBe(mainBefore - 2_000), { timeout: 8000 });
    expect((await shownBalance(db, 'old-jar'))).toBe(20_000 + 2_000);
    db.close();
  }, 30_000);

  it('an entry paid back from elsewhere while its form was open is still saved, with what was paid back', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('pb'), { trackOutbox: false });
    const base = { accountId: 'demo_main', date: localToday(), currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', 'demo_space', 'back405', { ...base, amountCents: 10_000, merchant: 'Paid me back', catId: 'receivedReimbursement' });
    await repo.upsert('transaction', 'demo_space', 'lent405', { ...base, amountCents: -10_000, merchant: 'Lent out', catId: 'groceries' });
    cleanup();

    renderApp('/transactions/lent405');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    // the link lands as another device's would: the form's own copy of the entry is older than the stored one
    await repo.upsert('transaction', 'demo_space', 'lent405', {
      reimbursements: [{ txId: 'back405', amountCents: 10_000 }],
      cats: [{ catId: 'reimbursed', amountCents: 10_000 }],
    });
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '120,00' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => expect((await db.transactions.get('lent405'))?.amountCents).toBe(-12_000), { timeout: 8000 });
    expect((await db.transactions.get('lent405'))?.cats).toEqual([{ catId: 'groceries', amountCents: 2000 }, { catId: 'reimbursed', amountCents: 10_000 }]);
    db.close();
  }, 30_000);

  it('#228: a lone ◆ pick in the editor becomes the FORM\'s counterparty; save mints the row-key leg', async () => {
    await openForm();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Mixed Save' } });

    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    // a loaded CI runner with coverage can exceed RTL's 1 s default
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save'), { timeout: 5000 });
    expect((screen.getByTestId('part-cat-add') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('part-cat-one-special')).toBeTruthy();
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Demo Savings'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('txform-save'));

    const { MunniDB } = await import('@/db/schema');
    const { mintId } = await import('@/domain/feedIds');
    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const row = (await db.transactions.toArray()).find((t) => t.merchant === 'Mixed Save');
        expect(row).toBeTruthy();
        expect(row!.catId).toBe('savingDeposit');
        expect(row!.linkedAccountId).toBe('demo_save');
        expect(row!.cats ?? undefined).toBeUndefined();
        // the pot leg rides the ROW's own key, sized to the whole €50
        const mid = mintId(row!.id, 'demo_save');
        expect(row!.transferPeerId).toBe(mid);
        expect(await db.transactions.get(mid)).toMatchObject({ accountId: 'demo_save', amountCents: 5000 });
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('no manual account: the form explains itself and doors to accounts', async () => {
    const { renderAppAsUser, USER_TEST_DB } = await import('@/test/harness');
    indexedDB.deleteDatabase(USER_TEST_DB);
    // a user space with ZERO writable accounts (no seed)
    renderAppAsUser('/transactions', { spaces: [{ id: 's-user', name: 'Personal' }] });
    await screen.findByTestId('tx-list');
    fireEvent.click(screen.getByTestId('tx-add'));
    expect(await screen.findByTestId('txform-no-accounts')).toBeTruthy();
    fireEvent.click(screen.getByTestId('txform-add-account'));
    expect(await screen.findByTestId('screen-space-accounts')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[data-testid^="chooser-manual"]')).toBeTruthy(), { timeout: 5000 });
  }, 15_000);

  it('an entry that could not be written moves no balance and is not logged', async () => {
    await openForm();
    const [{ MunniDB }, { Repo }] = await Promise.all([import('@/db/schema'), import('@/db/repo')]);
    const db = new MunniDB('munni_demo');
    const before = (await shownBalance(db, 'demo_main'))!;
    const logged = await db.activities.count();
    const write = Repo.prototype.upsert;
    let refused = 0;
    const spy = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: InstanceType<typeof Repo>, ...args: Parameters<typeof write>) {
      if (args[0] !== 'transaction') return write.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof write);

    try {
      fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50,00' } });
      fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Never written' } });
      fireEvent.click(screen.getByTestId('txform-save'));
      await waitFor(() => expect(refused).toBe(1));
      // the writes that used to run beside the row have had their turn by now
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      spy.mockRestore();
    }

    expect((await shownBalance(db, 'demo_main'))!).toBe(before);
    expect(await db.activities.count()).toBe(logged);
    expect((await db.transactions.toArray()).some((row) => row.merchant === 'Never written')).toBe(false);
    db.close();
  }, 15_000);

  it('a save that failed leaves the form open as typed, and Add saves it on the next tap', async () => {
    await openForm();
    const [{ MunniDB }, { Repo }] = await Promise.all([import('@/db/schema'), import('@/db/repo')]);
    const db = new MunniDB('munni_demo');
    const write = Repo.prototype.upsert;
    let refused = 0;
    const spy = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: InstanceType<typeof Repo>, ...args: Parameters<typeof write>) {
      if (args[0] !== 'transaction') return write.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof write);
    try {
      fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '18,40' } });
      fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Second try' } });
      fireEvent.click(screen.getByTestId('txform-save'));
      await waitFor(() => expect(refused).toBe(1));
      await db.transaction('rw', db.transactions, db.activities, async () => undefined);
    } finally {
      spy.mockRestore();
    }

    expect((await screen.findByTestId('txform-save-failed')).textContent).toContain('Not saved');
    expect(screen.getByTestId('screen-tx-create')).toBeTruthy();
    expect(screen.queryByTestId('screen-tx-detail')).toBeNull();
    expect((screen.getByTestId('txform-merchant') as HTMLInputElement).value).toBe('Second try');
    expect((screen.getByTestId('txform-amount') as HTMLInputElement).value).toBe('18,40');

    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      expect((await db.transactions.toArray()).filter((row) => row.merchant === 'Second try')).toHaveLength(1);
      expect(screen.getByTestId('screen-tx-detail').textContent).toContain('Second try');
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('a transfer whose other side cannot be written keeps neither side: no entry, no balance moved, nothing logged', async () => {
    await openForm();
    const [{ MunniDB }, { Repo }] = await Promise.all([import('@/db/schema'), import('@/db/repo')]);
    const db = new MunniDB('munni_demo');
    const mainBefore = (await shownBalance(db, 'demo_main'))!;
    const potBefore = (await shownBalance(db, 'demo_save'))!;
    const logged = await db.activities.count();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '100,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Half a transfer' } });
    await pickMovement('savingDeposit', 'demo_save');

    const write = Repo.prototype.upsert;
    let refused = 0;
    const spy = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: InstanceType<typeof Repo>, ...args: Parameters<typeof write>) {
      const onPot = args[0] === 'transaction' && (args[3] as { accountId?: string }).accountId === 'demo_save';
      if (!onPot) return write.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof write);
    try {
      fireEvent.click(screen.getByTestId('txform-save'));
      await waitFor(() => expect(refused).toBe(1));
      // a write of its own takes its turn after the save's
      await db.transaction('rw', db.transactions, db.activities, async () => undefined);
    } finally {
      spy.mockRestore();
    }

    expect((await db.transactions.toArray()).some((row) => row.merchant === 'Half a transfer')).toBe(false);
    expect((await shownBalance(db, 'demo_main'))!).toBe(mainBefore);
    expect((await shownBalance(db, 'demo_save'))!).toBe(potBefore);
    expect(await db.activities.count()).toBe(logged);
    db.close();
  }, 15_000);

  /** a new expense on the create screen with one paid-back link picked on the way, Add not yet pressed */
  const stageRepaidExpense = async (merchant: string) => {
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
    ]);
    await openForm();
    const db = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(db), new HlcClock('rb796'), { trackOutbox: false });
    await seedRepo.upsert('transaction', 'demo_space', 'back796', {
      accountId: 'demo_main', date: new Date().toISOString().slice(0, 10), amountCents: 2_500, currency: 'EUR', merchant: 'Pays half back', catId: 'uncategorized', needsReview: 0,
    });
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: merchant } });
    fireEvent.click(screen.getByTestId('txform-link-reimb'));
    fireEvent.click((await screen.findAllByTestId(/^reimb-(pick|suggest)-back796-check$/, {}, { timeout: 5000 }))[0]);
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('txform-reimb-staged-back796').textContent).toContain('€25.00');
    return db;
  };

  it('the paid-back link picked while adding is written with the entry and its history line', async () => {
    const db = await stageRepaidExpense('Concert tickets');
    const logged = await db.activities.count();
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Concert tickets');
      expect(row?.reimbursements).toEqual([{ txId: 'back796', amountCents: 2_500 }]);
      expect((await db.transactions.get('back796'))?.catId).toBe('reimbursed');
      expect((await db.activities.toArray()).slice(logged).map((a) => a.kind).sort()).toEqual(['reimburse', 'txAdd']);
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('a reimbursement picked in one currency is let go when the entry moves to an account in another', async () => {
    const db = await stageRepaidExpense('Shared taxi');
    const { DexieBackend } = await import('@/db/backend');
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    await new Repo(new DexieBackend(db), new HlcClock('yen2'), { trackOutbox: false }).upsert('account', 'demo_space', 'acc-yen', {
      name: 'Yen pot', type: 'checking', source: 'manual', balanceCents: 0, currency: 'JPY',
    });
    fireEvent.click(screen.getByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-acc-yen'));
    await waitFor(() => expect(screen.queryByTestId('txform-reimb-staged-back796')).toBeNull());
    db.close();
  }, 30_000);

  it.each([
    ['the entry’s paid-back link', (args: unknown[]) => args[0] === 'transaction' && Object.hasOwn(args[3] as object, 'reimbursements')],
    ['the paying-back row’s settle', (args: unknown[]) => args[0] === 'transaction' && args[2] === 'back796'],
  ])('a save that fails at %s keeps nothing: no entry, no link, nothing settled, nothing logged', async (_step, refuses) => {
    const db = await stageRepaidExpense('Never half paid');
    const { Repo } = await import('@/db/repo');
    const logged = await db.activities.count();
    const mainBefore = (await shownBalance(db, 'demo_main'))!;
    const write = Repo.prototype.upsert;
    let refused = 0;
    const spy = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: InstanceType<typeof Repo>, ...args: Parameters<typeof write>) {
      if (!refuses(args)) return write.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof write);
    try {
      fireEvent.click(screen.getByTestId('txform-save'));
      await waitFor(() => expect(refused).toBe(1), { timeout: 5000 });
      // a write of its own takes its turn after the save's
      await db.transaction('rw', db.transactions, db.activities, async () => undefined);
    } finally {
      spy.mockRestore();
    }

    expect((await db.transactions.toArray()).some((row) => row.merchant === 'Never half paid')).toBe(false);
    expect(await db.transactions.get('back796')).toMatchObject({ catId: 'uncategorized' });
    expect((await db.transactions.get('back796'))?.cats ?? null).toBeNull();
    expect((await shownBalance(db, 'demo_main'))!).toBe(mainBefore);
    expect(await db.activities.count()).toBe(logged);
    db.close();
  }, 30_000);

  it('a manual expense adjusts the account balance live (user bug: it froze)', async () => {
    await openForm();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const before = (await shownBalance(db, 'demo_main'))!;

    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Markt' } });
    fireEvent.click(screen.getByTestId('txform-save'));

    await waitFor(async () => {
      expect((await shownBalance(db, 'demo_main'))!).toBe(before - 5000);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#269: the adjustment names its impact; target mode writes the difference; category locks', async () => {
    await openForm();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const before = (await shownBalance(db, 'demo_main'))!;

    fireEvent.click(screen.getByTestId('txform-adjustment'));
    await screen.findByTestId('txform-adjust-panel');
    expect(screen.getByTestId('txform-adjust-cat').textContent).toContain('Balance Adjustment');
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Fix saldo' } });
    expect(screen.getByTestId('txform-adjust-impact').textContent).toContain('→');

    fireEvent.click(screen.getByTestId('txform-adjust-mode-target'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Fix saldo');
      expect(row?.amountCents).toBe(5000 - before);
      expect(row?.catId).toBe('balanceAdjustment');
      expect((await shownBalance(db, 'demo_main'))!).toBe(5000);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#619: a correction can name 0 as the new balance — and still refuses 0 as a transaction value', async () => {
    await openForm();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const before = (await shownBalance(db, 'demo_main'))!;
    expect(before).not.toBe(0);

    fireEvent.click(screen.getByTestId('txform-adjustment'));
    await screen.findByTestId('txform-adjust-panel');
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '0,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Leeg' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    expect((await screen.findByTestId('txform-save-blocker')).textContent).toBe('Enter an amount above zero');

    fireEvent.click(screen.getByTestId('txform-adjust-mode-target'));
    await waitFor(() => expect(screen.queryByTestId('txform-save-blocker')).toBeNull());
    expect(screen.getByTestId('txform-adjust-impact').textContent).toContain('→');
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Leeg');
      expect(row?.amountCents).toBe(-before);
      expect((await shownBalance(db, 'demo_main'))!).toBe(0);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('a new balance below zero is reached: the switch starts on the side the account is on', async () => {
    await openForm();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await setShownBalance(db, 'demo_main', -20_000);

    fireEvent.click(screen.getByTestId('txform-adjustment'));
    await screen.findByTestId('txform-adjust-panel');
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '150,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Kaart' } });
    await waitFor(() => expect(screen.getByTestId('txform-adjust-impact').textContent).toContain('200.00'));

    fireEvent.click(screen.getByTestId('txform-adjust-mode-target'));
    await waitFor(() => expect(screen.getByTestId('txform-adjust-impact').textContent).toContain('+€50.00'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Kaart');
      expect(row?.amountCents).toBe(5000);
      expect((await shownBalance(db, 'demo_main'))!).toBe(-15_000);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('a correction edited to a new balance lands on it: the balance it starts from is the one without the correction', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('fx'), { trackOutbox: false });
    await repo.upsert('transaction', 'demo_space', 'fix408', {
      accountId: 'demo_main', date: localToday(), currency: 'EUR', needsReview: 0 as const,
      amountCents: 2000, merchant: 'Old fix', catId: 'balanceAdjustment', adjustment: 1 as const,
    });
    await setShownBalance(db, 'demo_main', 10_000);
    cleanup();

    renderApp('/transactions/fix408');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-adjust-panel');
    fireEvent.click(screen.getByTestId('txform-adjust-mode-target'));
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '150,00' } });
    await waitFor(() => expect(screen.getByTestId('txform-adjust-impact').textContent).toContain('+€70.00'));
    expect(screen.getByTestId('txform-adjust-impact').textContent).toContain('€80.00');
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      expect((await db.transactions.get('fix408'))?.amountCents).toBe(7000);
      expect((await shownBalance(db, 'demo_main'))!).toBe(15_000);
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('a movement keeps its story when the counterparty is re-picked; the Adjustment mark writes through', async () => {
    await openForm();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '25,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Naar spaarpot' } });

    await pickMovement('savingDeposit', 'demo_save');
    // the editor's closed ask keeps its rows mounted: the form's own sheet renders first
    fireEvent.click(screen.getByTestId('txform-counter'));
    await waitFor(() => expect(screen.getAllByTestId('counter-accounts')).toHaveLength(2));
    fireEvent.click(formCounterSheet('counter-pick-demo_save'));
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Demo Savings'));
    expect(screen.getByTestId('txform-category').textContent).toContain('Set aside');
    expect((screen.getByTestId('txform-save') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('txform-adjustment'));
    fireEvent.click(screen.getByTestId('txform-save'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Naar spaarpot');
      expect(row?.adjustment).toBe(1);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('the Create door builds a missing counterparty through the full chooser', async () => {
    await openForm();
    await pickMovement('savingDeposit', null);
    fireEvent.click(screen.getByTestId('txform-counter'));
    await waitFor(() => expect(screen.getAllByTestId('counter-accounts')).toHaveLength(2));

    fireEvent.click(formCounterSheet('counter-full-setup'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-savings'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Vakantiepot' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));

    // the fresh manual account IS the counterparty; the leg stays a
    // plain Transfer (R2 — the pot's ledger will carry the saving story)
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Vakantiepot'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const made = (await db.accounts.toArray()).find((a) => a.name === 'Vakantiepot');
      expect(made).toMatchObject({ type: 'savings', source: 'manual', balanceCents: 0 });
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  /** the demo checking account as a bank-filled one: its rows are the bank's from then on */
  const openFormOnBankAccount = async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }, { localToday }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/recurring'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('gc'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 'demo_main', { source: 'connector', balanceAsOf: localToday() });
    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    // the flag was written through a second db handle: the note shows once the live query has it
    await screen.findByTestId('txform-bank-note', {}, { timeout: 5000 });
    return { db, today: localToday() };
  };

  it('#547: a bank account takes a hand entry — the form says what that means, it counts in the balance here, and tomorrow is refused', async () => {
    const { db, today } = await openFormOnBankAccount();
    fireEvent.click(screen.getByTestId('txform-bank-help-toggle'));
    expect(screen.getByTestId('txform-bank-help').textContent).toContain('reconciling');
    expect(screen.queryByTestId('txform-adjustment')).toBeNull();
    const tick = screen.getByTestId('txform-in-balance') as HTMLInputElement;
    expect(tick.checked).toBe(true);
    expect(tick.disabled).toBe(false);

    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '7,77' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Market stall' } });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    fireEvent.change(screen.getByTestId('txform-date'), { target: { value: tomorrow > today ? tomorrow : '2999-01-01' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('today or an earlier date');

    fireEvent.change(screen.getByTestId('txform-date'), { target: { value: '2020-01-01' } });
    await waitFor(() => expect((screen.getByTestId('txform-in-balance') as HTMLInputElement).disabled).toBe(true));
    expect(screen.getByTestId('txform-in-balance-note').textContent).toContain(today);

    fireEvent.change(screen.getByTestId('txform-date'), { target: { value: today } });
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Market stall');
      expect(row).toMatchObject({ accountId: 'demo_main', amountCents: -777, inBalance: 1 });
      expect(row?.enteredAt).toBeTruthy();
    });
    db.close();
  }, 20_000);

  it('#547: the bank already has a transaction like the one being typed — the form asks before it counts twice', async () => {
    const { db } = await openFormOnBankAccount();
    // the demo's coffee of today (dm102, €4.20) is the bank's row now
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '4,20' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Coffee' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    const ask = await screen.findByTestId('txform-link-ask', {}, { timeout: 5000 });
    expect(ask.textContent).toContain('Koffie');
    fireEvent.click(screen.getByTestId('txform-link-yes'));
    await waitFor(async () => {
      const entry = (await db.transactions.toArray()).find((r) => r.merchant === 'Coffee');
      expect(entry).toMatchObject({ bankTxId: 'dm102', deleted: 0 });
    });
    db.close();
  }, 20_000);

  it('#547: an entry on a bank account with a hand-kept counterparty, linked to the bank’s row at save, moves that account once', async () => {
    const { db } = await openFormOnBankAccount();
    const { mintId } = await import('@/domain/feedIds');
    const potBefore = (await shownBalance(db, 'demo_save'))!;
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '4,20' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Coffee to the pot' } });
    await pickMovement('savingDeposit', 'demo_save');
    fireEvent.click(screen.getByTestId('txform-save'));
    fireEvent.click(await screen.findByTestId('txform-link-yes', {}, { timeout: 5000 }));

    const entry = await waitFor(async () => {
      // the leg it had for a moment carries its name too
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Coffee to the pot' && r.accountId !== 'demo_save');
      expect(row).toMatchObject({ bankTxId: 'dm102', deleted: 0 });
      return row!;
    }, { timeout: 5000 });
    await screen.findByTestId('screen-tx-detail', {}, { timeout: 5000 });
    const legs = async () =>
      (await db.transactions.toArray())
        .filter((r) => r.deleted === 0 && r.accountId === 'demo_save' && [mintId(entry.id, 'demo_save'), mintId('dm102', 'demo_save')].includes(r.id))
        .map((r) => [r.id, r.amountCents]);
    expect(await legs()).toEqual([[mintId('dm102', 'demo_save'), 420]]);
    expect((await shownBalance(db, 'demo_save'))!).toBe(potBefore + 420);

    // taken apart again, the entry's own leg is back in the bank row's place
    const [{ DexieBackend }, { Repo }, { HlcClock }, { unlinkEntry }] = await Promise.all([
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
      import('@/application/entryLink'),
    ]);
    const repo = new Repo(new DexieBackend(db), new HlcClock('apart'), { trackOutbox: false });
    await unlinkEntry(repo, 'demo_space', (await db.transactions.get(entry.id))!, { raw: (await db.transactions.get('dm102'))! });
    expect(await legs()).toEqual([[mintId(entry.id, 'demo_save'), 420]]);
    expect((await shownBalance(db, 'demo_save'))!).toBe(potBefore + 420);
    db.close();
  }, 20_000);

  it('#547: the paid-back link picked while adding moves onto the bank’s row when the entry is linked to it at save', async () => {
    const { db, today } = await openFormOnBankAccount();
    const [{ DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([import('@/db/backend'), import('@/db/repo'), import('@/sync/hlc')]);
    const seedRepo = new Repo(new DexieBackend(db), new HlcClock('rb547'), { trackOutbox: false });
    await seedRepo.upsert('transaction', 'demo_space', 'back547', {
      accountId: 'demo_save', date: today, amountCents: 210, currency: 'EUR', merchant: 'Pays a coffee back', catId: 'uncategorized', needsReview: 0,
    });
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '4,20' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Coffee for two' } });
    fireEvent.click(screen.getByTestId('txform-link-reimb'));
    fireEvent.click((await screen.findAllByTestId(/^reimb-(pick|suggest)-back547-check$/, {}, { timeout: 5000 }))[0]);
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('txform-save'));
    fireEvent.click(await screen.findByTestId('txform-link-yes', {}, { timeout: 5000 }));

    await waitFor(async () => {
      const entry = (await db.transactions.toArray()).find((r) => r.merchant === 'Coffee for two');
      expect(entry).toMatchObject({ bankTxId: 'dm102', deleted: 0 });
      expect((await db.transactions.get('dm102'))?.reimbursements).toEqual([{ txId: 'back547', amountCents: 210 }]);
      expect((await db.transactions.get('back547'))?.catId).toBe('reimbursed');
    }, { timeout: 8000 });
    await screen.findByTestId('screen-tx-detail', {}, { timeout: 5000 });
    db.close();
  }, 30_000);

  it('#547: kept separate, the two stay two — and are not linked behind the person’s back later', async () => {
    const { db } = await openFormOnBankAccount();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '4,20' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Second coffee' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    fireEvent.click(await screen.findByTestId('txform-link-no', {}, { timeout: 5000 }));
    await waitFor(async () => {
      const entry = (await db.transactions.toArray()).find((r) => r.merchant === 'Second coffee');
      expect(entry).toMatchObject({ 'notBank/dm102': 1 });
      expect(entry?.bankTxId ?? null).toBeNull();
    });
    db.close();
  }, 20_000);

  it('#547: a save that fails at the link to the bank’s row keeps nothing: no entry, no counter leg, the bank’s row as it was', async () => {
    const { db } = await openFormOnBankAccount();
    const { Repo } = await import('@/db/repo');
    const potBefore = (await shownBalance(db, 'demo_save'))!;
    const bankBefore = await db.transactions.get('dm102');
    const logged = await db.activities.count();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '4,20' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Never linked' } });
    await pickMovement('savingDeposit', 'demo_save');
    fireEvent.click(screen.getByTestId('txform-save'));
    const write = Repo.prototype.upsert;
    let refused = 0;
    const spy = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: InstanceType<typeof Repo>, ...args: Parameters<typeof write>) {
      if (!(args[0] === 'transaction' && Object.hasOwn(args[3], 'bankTxId'))) return write.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof write);
    try {
      fireEvent.click(await screen.findByTestId('txform-link-yes', {}, { timeout: 5000 }));
      await waitFor(() => expect(refused).toBe(1), { timeout: 5000 });
      await db.transaction('rw', db.transactions, db.activities, async () => undefined);
    } finally {
      spy.mockRestore();
    }

    expect((await db.transactions.toArray()).some((row) => row.merchant === 'Never linked')).toBe(false);
    expect(await db.transactions.get('dm102')).toEqual(bankBefore);
    expect((await shownBalance(db, 'demo_save'))!).toBe(potBefore);
    expect(await db.activities.count()).toBe(logged);
    expect(screen.getByTestId('screen-tx-create')).toBeTruthy();
    db.close();
  }, 20_000);

  it('a manual-counter transfer writes the mirror; the list collapses the pair', async () => {
    await openForm();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '100,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Naar spaarpot' } });
    await pickMovement('savingDeposit', 'demo_save');
    // a MANUAL counter's leg is always minted: the mirror checkbox is retired
    expect(screen.queryByTestId('txform-mirror')).toBeNull();
    fireEvent.click(screen.getByTestId('txform-save'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    let outId = '';
    await waitFor(async () => {
      const rows = await db.transactions.filter((r) => r.merchant === 'Naar spaarpot' && r.deleted === 0).toArray();
      expect(rows).toHaveLength(2);
      const out = rows.find((r) => r.amountCents < 0)!;
      const inc = rows.find((r) => r.amountCents > 0)!;
      expect(out.transferPeerId).toBe(inc.id);
      expect(inc.transferPeerId).toBe(out.id);
      // the mirror wears the pot's R1 stamp + the Q8 movement sub
      expect(inc).toMatchObject({ accountId: 'demo_save', catId: 'savingDeposit', linkedAccountId: 'demo_main', needsReview: 0 });
      outId = out.id;
    }, { timeout: 5000 });

    await screen.findByTestId('screen-tx-detail');
    cleanup();
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    await waitFor(() => {
      const rows = [...screen.getByTestId('tx-list').querySelectorAll('[data-testid^="tx-row-"]')].filter((r) =>
        r.textContent?.includes('Naar spaarpot'),
      );
      expect(rows).toHaveLength(1);
      expect(screen.getByTestId(`tx-row-pair-${outId}`).textContent).toContain('→');
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#309: a movement category refuses to SAVE bare — red counter field; the ask’s Default answers it', async () => {
    // savingDeposit's ask is not mandatory: a bare movement used to land default-linked by the boot fold (#309)
    await openForm();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50,00' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Spaarpot' } });
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('txform-category').textContent).toContain('Set aside'));
    fireEvent.click(await screen.findByTestId('txform-save'));
    expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('Counterparty required');
    expect(screen.getByTestId('txform-counter').className).toContain('ring-negative');

    // the editor's closed ask keeps its rows mounted: the form's own sheet is the last
    fireEvent.click(screen.getByTestId('txform-counter'));
    await waitFor(() => expect(screen.getAllByTestId('counter-pick-demo_save')).toHaveLength(2));
    fireEvent.click(formCounterSheet('counter-pick-demo_save'));
    await waitFor(() => expect(screen.queryByTestId('txform-save-blocker')).toBeNull());
    fireEvent.click(screen.getByTestId('txform-save'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Spaarpot');
      expect(row).toMatchObject({ catId: 'savingDeposit', needsReview: 0 });
      expect(row?.linkedAccountId).toBeTruthy();
    }, { timeout: 5000 });
    db.close();
  }, 20_000);

  it('with several manual accounts nothing pre-selects — save requires a pick', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '4,50' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Bakker' } });
    const save = screen.getByTestId('txform-save') as HTMLButtonElement;
    expect((await screen.findByTestId('txform-account')).textContent).toContain('Pick an account');
    fireEvent.click(save);
    expect(await screen.findByTestId('txform-save-blocker')).toBeTruthy();
    // S6811: a button carries data-invalid (aria-invalid is inputs-only)
    expect(screen.getByTestId('txform-account').getAttribute('data-invalid')).toBe('true');
    fireEvent.click(screen.getByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    await waitFor(() => expect(screen.queryByTestId('txform-save-blocker')).toBeNull());
  });

  it('a date before the space start is refused; one tap moves the start (arc 5)', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('hs'), { trackOutbox: false });
    await repo.upsert('space', 'demo_space', 'demo_space', { historyStartDate: '2026-06-01' });
    // #259: an attached feed's gate must follow the move too
    const { accountLinkId } = await import('@/domain/feedIds');
    const linkId = accountLinkId('demo_space', 'feed_hs');
    await repo.upsert('accountLink', 'demo_space', linkId, {
      feedSpaceId: 'feed_hs', accountId: 'a-feed-hs', historyFrom: '2026-06-01', archived: 0,
    });

    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '9,99' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Oud bonnetje' } });
    fireEvent.change(screen.getByTestId('txform-date'), { target: { value: '2026-05-15' } });

    await screen.findByTestId('txform-before-start');
    fireEvent.click(screen.getByTestId('txform-save'));
    expect(await screen.findByTestId('txform-save-blocker')).toBeTruthy();
    fireEvent.click(screen.getByTestId('txform-move-start'));

    await waitFor(async () => {
      expect((await db.spaces.get('demo_space'))?.historyStartDate).toBe('2026-05-15');
    }, { timeout: 5000 });
    // the bare space write used to leave account links behind (other-device leak)
    await waitFor(async () => {
      expect((await db.accountLinks.get(linkId))?.historyFrom).toBe('2026-05-15');
    }, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('txform-before-start')).toBeNull());
    expect(screen.queryByTestId('txform-save-blocker')).toBeNull();
    db.close();
  }, 15_000);

  it('the income toggle stores a positive amount', async () => {
    await openForm();
    fireEvent.click(screen.getByTestId('txform-income'));
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '50' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Refund BV' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(() => expect(screen.getByTestId('tx-detail-amount').textContent).toContain('+€50.00'), { timeout: 5000 });
  }, 15_000);

  /** a hand-kept loan, then the loan's add-payment door: the form staged onto it */
  const openLoanPaymentDoor = async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
    ]);
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('lp'), { trackOutbox: false });
    await repo.upsert('account', 'demo_space', 't_family_loan', {
      name: 'Family loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -200_000,
    });
    cleanup();
    renderApp('/transactions/new?counter=t_family_loan&title=Family%20loan');
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Family loan'), { timeout: 5000 });
    return db;
  };

  it('#684: the add-payment door picks the loan’s category from the sign, and it follows the sign', async () => {
    const db = await openLoanPaymentDoor();
    const category = () => screen.getByTestId('txform-category').textContent;
    await waitFor(() => expect(category()).toContain('Repaid'));
    // nothing typed yet: leaving asks nothing
    fireEvent.click(screen.getByTestId('txform-back'));
    expect(screen.queryByTestId('screen-discard-stay')).toBeNull();

    fireEvent.click(screen.getByTestId('txform-income'));
    await waitFor(() => expect(category()).toContain('Borrowed'));
    fireEvent.click(screen.getByTestId('txform-expense'));
    await waitFor(() => expect(category()).toContain('Repaid'));
    fireEvent.click(screen.getByTestId('txform-income'));
    await waitFor(() => expect(category()).toContain('Borrowed'));

    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '500,00' } });
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Family loan' && r.accountId === 'demo_main');
      expect(row).toMatchObject({ amountCents: 50_000, catId: 'debtBorrowed', linkedAccountId: 't_family_loan' });
    }, { timeout: 5000 });
    db.close();
  }, 20_000);

  it('#684: a category picked by hand turns to its other half with the sign, and back', async () => {
    const db = await openLoanPaymentDoor();
    const category = () => screen.getByTestId('txform-category').textContent;
    await waitFor(() => expect(category()).toContain('Repaid'));
    // confirmed by hand: from here on it is the person's choice, not the sign's
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-loanRepayment'));
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Family loan'));

    fireEvent.click(screen.getByTestId('txform-income'));
    await waitFor(() => expect(category()).toContain('Borrowed'));
    fireEvent.click(screen.getByTestId('txform-expense'));
    await waitFor(() => expect(category()).toContain('Repaid'));
    db.close();
  }, 20_000);
});

describe('a hand-entered payment edited here while another device writes it', () => {
  const ID = 'shared-pay';
  const FIELDS = { accountId: 'demo_main', date: localToday(), currency: 'EUR', needsReview: 0 as const, amountCents: -10_000, merchant: 'Garden centre', catId: 'groceries' };
  let db: MunniDB;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  const elsewhere = (fields: Partial<TransactionRow>, id = ID) =>
    fromAnotherDevice('munni_demo', (repo) => repo.upsert('transaction', 'demo_space', id, fields));

  /** the demo with this payment in it, its page open and the editor over it */
  const openEditor = async (fields: Partial<TransactionRow> = {}, more: (repo: Repo) => Promise<void> = async () => undefined) => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    db = new MunniDB('munni_demo');
    await fromAnotherDevice('munni_demo', async (repo) => {
      await more(repo);
      await repo.upsert('transaction', 'demo_space', ID, { ...FIELDS, ...fields });
    });
    cleanup();
    renderApp(`/transactions/${ID}`);
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    await waitFor(() => expect(screen.getByTestId('txform-account').textContent).not.toContain('Pick an account'));
  };

  const stored = async (id = ID) => (await db.transactions.get(id))!;
  const shown = (testId: string) => (screen.getByTestId(testId) as HTMLInputElement).value;
  const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
  const closed = () => waitFor(() => expect(hasOpenSheet()).toBe(false), { timeout: 5000 });
  const pickCategory = async (catId: string) => {
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId(`catpicker-${catId}`));
    fireEvent.click(await screen.findByTestId('part-cat-save'));
  };
  /** saves, and tells which of the payment's fields the save wrote, by their stamps */
  const savedFields = async (): Promise<string[]> => {
    const before = (await stored()).fieldVersions;
    const logged = await db.activities.count();
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => expect(await db.activities.count()).toBe(logged + 1), { timeout: 8000 });
    const after = (await stored()).fieldVersions;
    return Object.keys(after).filter((field) => after[field] !== before[field]).sort();
  };

  it.each([
    ['name', { merchant: 'Garden centre East' }, () => shown('txform-merchant'), 'Garden centre East'],
    ['date', { date: '2026-01-05' }, () => shown('txform-date'), '2026-01-05'],
    ['category', { catId: 'transport' }, () => screen.getByTestId('txform-category').textContent, 'Transport'],
  ])('a %s changed elsewhere shows in the open form and stands beside the amount typed here', async (_field, theirs, face, expected) => {
    await openEditor();
    await elsewhere(theirs);
    await waitFor(() => expect(face()).toContain(expected));
    type('txform-amount', '120,00');
    expect(await savedFields()).toEqual(['amountCents', 'currency']);
    expect(await stored()).toMatchObject({ ...FIELDS, ...theirs, amountCents: -12_000 });
  }, 30_000);

  it('the field typed in here keeps what was typed when another device changes it too', async () => {
    await openEditor();
    type('txform-merchant', 'My own name');
    await elsewhere({ merchant: 'Their name', date: '2026-01-05' });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    expect(shown('txform-merchant')).toBe('My own name');
    expect(await savedFields()).toEqual(['merchant']);
    expect(await stored()).toMatchObject({ ...FIELDS, merchant: 'My own name', date: '2026-01-05' });
  }, 30_000);

  it('a change that arrives late fills the untouched fields and leaves the typed one alone', async () => {
    await openEditor();
    const release = holdReads('transaction');
    // straight into the table: a write through the app's store reads first, and reads are held
    await db.transactions.update(ID, { date: '2026-01-05', amountCents: -7_500 });
    type('txform-merchant', 'Typed while waiting');
    expect(shown('txform-amount')).toBe('100.00');
    await release();
    await waitFor(() => expect(shown('txform-amount')).toBe('75.00'));
    expect(shown('txform-date')).toBe('2026-01-05');
    expect(shown('txform-merchant')).toBe('Typed while waiting');
    expect(await savedFields()).toEqual(['merchant']);
    expect(await stored()).toMatchObject({ ...FIELDS, merchant: 'Typed while waiting', date: '2026-01-05', amountCents: -7_500 });
  }, 30_000);

  it('a save pressed before the other device’s change is on screen is judged on the payment as it is stored', async () => {
    await openEditor();
    type('txform-amount', '60,00');
    // the screen's own reads wait, the save's do not: the form has not heard of the money that came back
    const { bySpace } = DexieBackend.prototype;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi.spyOn(DexieBackend.prototype, 'bySpace').mockImplementation(async function (this: DexieBackend, of, spaceId) {
      if (of === 'transaction') await held;
      return bySpace.call(this, of, spaceId) as never;
    });
    await db.transactions.update(ID, {
      reimbursements: [{ txId: 'dm102', amountCents: 10_000 }],
      cats: [{ catId: 'reimbursed', amountCents: 10_000 }],
    });
    fireEvent.click(screen.getByTestId('txform-save'));
    // a write of its own takes its turn after the save's
    await db.transaction('rw', db.transactions, db.activities, async () => undefined);
    spy.mockRestore();
    await act(async () => release());
    expect((await screen.findByTestId('txform-save-blocker', {}, { timeout: 5000 })).textContent).toContain('100.00 — more than the amount');
    expect(await stored()).toMatchObject({ amountCents: -10_000, reimbursements: [{ txId: 'dm102', amountCents: 10_000 }] });
  }, 30_000);

  it('accounts read late leave what was typed on a new payment alone, and the save takes all of it', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    db = new MunniDB('munni_demo');
    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    const release = holdReads('account');
    const main = (await db.accounts.get('demo_main'))!;
    await db.accounts.put({ ...main, id: 'late-purse', name: 'Late purse' });
    type('txform-amount', '4,50');
    type('txform-merchant', 'Typed before the purse');
    await release();
    fireEvent.click(screen.getByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-late-purse', {}, { timeout: 5000 }));
    expect([shown('txform-amount'), shown('txform-merchant')]).toEqual(['4,50', 'Typed before the purse']);
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => {
      const row = (await db.transactions.toArray()).find((r) => r.merchant === 'Typed before the purse');
      expect(row).toMatchObject({ amountCents: -450, accountId: 'late-purse', date: localToday(), catId: 'uncategorized' });
    }, { timeout: 8000 });
  }, 30_000);

  it('a note and an event taken off a new payment again are not saved with it', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    db = new MunniDB('munni_demo');
    await fromAnotherDevice('munni_demo', async (repo) => {
      await saveEvent(repo, 'demo_space', 'ev-off', { name: 'Garden party' });
    });
    fireEvent.click(screen.getByTestId('tx-add'));
    await screen.findByTestId('txform-save');
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    type('txform-amount', '4,50');
    type('txform-merchant', 'Plain after all');
    type('txform-notes', 'for the party');
    fireEvent.click(screen.getByTestId('txform-event'));
    fireEvent.click(await screen.findByTestId('txform-event-ev-off'));
    await waitFor(() => expect(screen.getByTestId('txform-event').textContent).toContain('Garden party'));
    type('txform-notes', '');
    fireEvent.click(screen.getByTestId('txform-event'));
    fireEvent.click(await screen.findByTestId('txform-event-none'));
    fireEvent.click(screen.getByTestId('txform-save'));
    const row = await waitFor(async () => {
      const found = (await db.transactions.toArray()).find((r) => r.merchant === 'Plain after all');
      expect(found).toBeTruthy();
      return found!;
    }, { timeout: 8000 });
    expect([row.notes ?? null, row.eventId ?? null]).toEqual([null, null]);
  }, 30_000);

  const recurring = (repo: Repo, id: string, name: string) =>
    repo.upsert('recurring', 'demo_space', id, { name, kind: 'subscription', amountCents: 1_000, every: 'month', dueDay: 1, active: 1 });

  it('a recurring cost taken off stays off, also when another device puts another one on meanwhile', async () => {
    await openEditor({ recurringId: 'rec-a' }, async (repo) => {
      await recurring(repo, 'rec-a', 'Plants monthly');
      await recurring(repo, 'rec-b', 'Seeds monthly');
    });
    await waitFor(() => expect(screen.getByTestId('txform-recurring').textContent).toContain('Plants monthly'));
    fireEvent.click(screen.getByTestId('txform-recurring'));
    fireEvent.click(await screen.findByTestId('txform-recurring-none'));
    await elsewhere({ recurringId: 'rec-b', date: '2026-01-05' });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    expect(screen.getByTestId('txform-recurring').textContent).not.toContain('monthly');
    expect(await savedFields()).toEqual(['recurringId']);
    expect(await stored()).toMatchObject({ recurringId: null, date: '2026-01-05' });
  }, 30_000);

  describe('counted by a recurring cost', () => {
    const COST = 'rec-a';
    const counted = { recurringId: COST };
    const seedCosts = async (repo: Repo) => {
      await recurring(repo, COST, 'Plants monthly');
      await repo.upsert('transaction', 'demo_space', 'other-pay', { ...FIELDS, merchant: 'Another month', date: '2026-01-05', recurringId: COST });
    };
    const says = async () => (await screen.findByTestId('txform-recurring-held-says', {}, { timeout: 5000 })).textContent;
    const lines = async (kind: string) => (await db.activities.toArray()).filter((line) => line.kind === kind).length;

    it('it is not turned into money in: the form names the cost, and left like that nothing changed', async () => {
      await openEditor(counted, seedCosts);
      const before = await stored();
      fireEvent.click(screen.getByTestId('txform-income'));
      expect(await says()).toContain('“Plants monthly”');
      fireEvent.click(screen.getByTestId('txform-save'));
      expect(hasOpenSheet()).toBe(true);
      expect(await stored()).toEqual(before);

      fireEvent.click(screen.getByTestId('txform-expense'));
      await waitFor(() => expect(screen.queryByTestId('txform-recurring-held')).toBeNull());
      expect(screen.getByTestId('txform-recurring').textContent).toContain('Plants monthly');
    }, 30_000);

    it('taken out of it from the form, it turns; the cost, its schedule and its other payment stay as they are', async () => {
      await openEditor(counted, seedCosts);
      const cost = await db.recurrings.get(COST);
      const other = await stored('other-pay');
      const links = await lines('txLink');
      fireEvent.click(screen.getByTestId('txform-income'));
      fireEvent.click(await screen.findByTestId('txform-recurring-take-out', {}, { timeout: 5000 }));
      await waitFor(() => expect(screen.queryByTestId('txform-recurring-held')).toBeNull());
      // the form is only left once it is saved: until then the payment counts for the cost
      expect((await stored()).recurringId).toBe(COST);
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      const saved = await stored();
      expect([saved.amountCents, saved.recurringId || null]).toEqual([10_000, null]);
      expect(await db.recurrings.get(COST)).toEqual(cost);
      expect(await stored('other-pay')).toEqual(other);
      expect(await lines('txLink')).toBe(links + 1);
    }, 30_000);

    it('a balance correction is held the same way', async () => {
      await openEditor(counted, seedCosts);
      fireEvent.click(screen.getByTestId('txform-adjustment'));
      expect(await says()).toContain('A balance correction cannot belong');
      fireEvent.click(await screen.findByTestId('txform-recurring-take-out'));
      await waitFor(() => expect(screen.queryByTestId('txform-recurring-held')).toBeNull());
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      expect(await stored()).toMatchObject({ adjustment: 1, amountCents: -10_000 });
      expect((await stored()).recurringId || null).toBeNull();
    }, 30_000);

    it('a cost linked on another device while the form is open and turned holds the save', async () => {
      await openEditor({}, seedCosts);
      fireEvent.click(screen.getByTestId('txform-income'));
      expect(screen.queryByTestId('txform-recurring-held')).toBeNull();
      await elsewhere(counted);
      fireEvent.click(screen.getByTestId('txform-save'));
      expect(await says()).toContain('Plants monthly');
      expect(await stored()).toMatchObject({ amountCents: -10_000, recurringId: COST });
    }, 30_000);

    it('a part of a split one is taken out, and keeps its amount and category', async () => {
      await openEditor(
        { splits: [{ id: 'p1', catId: 'groceries', amountCents: 6_000, recurringId: COST }, { id: 'p2', catId: 'transport', amountCents: 4_000 }] },
        seedCosts,
      );
      fireEvent.click(screen.getByTestId('txform-income'));
      fireEvent.click(await screen.findByTestId('txform-recurring-take-out', {}, { timeout: 5000 }));
      await waitFor(() => expect(screen.queryByTestId('txform-recurring-held')).toBeNull());
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      const saved = await stored();
      expect(saved.amountCents).toBe(10_000);
      expect(saved.splits?.map((part) => [part.id, part.catId, part.amountCents, part.recurringId ?? null])).toEqual([['p1', 'groceries', 6_000, null], ['p2', 'transport', 4_000, null]]);
    }, 30_000);

    it('with reimbursements linked as well both are named, and both hold it', async () => {
      await openEditor({ ...counted, reimbursements: [{ txId: 'dm102', amountCents: 1_000 }], cats: [{ catId: 'groceries', amountCents: 9_000 }, { catId: 'reimbursed', amountCents: 1_000 }] }, seedCosts);
      fireEvent.click(screen.getByTestId('txform-income'));
      expect(await says()).toContain('Plants monthly');
      expect(await screen.findByTestId('txform-turn-held')).toBeTruthy();
      fireEvent.click(screen.getByTestId('txform-recurring-take-out'));
      await waitFor(() => expect(screen.queryByTestId('txform-recurring-held')).toBeNull());
      fireEvent.click(screen.getByTestId('txform-save'));
      expect(hasOpenSheet()).toBe(true);
      expect(await stored()).toMatchObject({ amountCents: -10_000, recurringId: COST });
    }, 30_000);

    it('filed as an expected reimbursement it stays with the cost, whose schedule does not change', async () => {
      await openEditor(counted, seedCosts);
      const cost = await db.recurrings.get(COST);
      await pickCategory('expenseReimburse');
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      expect(await stored()).toMatchObject({ catId: 'expenseReimburse', recurringId: COST });
      expect(await db.recurrings.get(COST)).toEqual(cost);
    }, 30_000);
  });

  const LEG = mintId(ID, 'demo_save');
  const MOVED = { catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: LEG };
  const withLeg = (repo: Repo) =>
    repo.upsert('transaction', 'demo_space', LEG, {
      ...FIELDS, accountId: 'demo_save', amountCents: 10_000, catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: ID,
    });

  it('a counterparty taken off takes its entry along, also when another device renamed the payment meanwhile', async () => {
    await openEditor(MOVED, withLeg);
    const pot = (await shownBalance(db, 'demo_save'))!;
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Demo Savings'));
    fireEvent.click(screen.getByTestId('txform-counter'));
    fireEvent.click(await screen.findByTestId('counter-detach'));
    await elsewhere({ merchant: 'Renamed elsewhere', linkedAccountId: 'demo_save' });
    await waitFor(() => expect(shown('txform-merchant')).toBe('Renamed elsewhere'));
    expect(await savedFields()).toEqual(['adjustment', 'catId', 'linkedAccountId', 'needsReview', 'transferPeerId']);
    expect(await stored()).toMatchObject({ merchant: 'Renamed elsewhere', catId: 'uncategorized', linkedAccountId: null, transferPeerId: null });
    expect((await stored(LEG)).deleted).toBe(1);
    expect(await shownBalance(db, 'demo_save')).toBe(pot - 10_000);
  }, 30_000);

  const SPREAD: TxSplitCat[] = [{ catId: 'groceries', amountCents: 6_000 }, { catId: 'transport', amountCents: 4_000 }];

  it('a spread removed stays removed when another device changes that spread meanwhile', async () => {
    await openEditor({ cats: SPREAD });
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-remove-1'));
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    await elsewhere({ cats: [{ catId: 'groceries', amountCents: 1_000 }, { catId: 'transport', amountCents: 9_000 }], date: '2026-01-05' });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    expect(await savedFields()).toEqual(['adjustment', 'catId', 'cats', 'needsReview']);
    expect(await stored()).toMatchObject({ catId: 'groceries', cats: null, date: '2026-01-05', amountCents: -10_000 });
  }, 30_000);

  it('a new amount shares out the spread as another device left it', async () => {
    await openEditor({ cats: SPREAD });
    await elsewhere({ cats: [{ catId: 'groceries', amountCents: 2_500 }, { catId: 'transport', amountCents: 7_500 }], catId: 'transport' });
    await waitFor(() => expect(screen.getByTestId('txform-category').textContent).toContain('Transport'));
    type('txform-amount', '200,00');
    expect(await savedFields()).toEqual(['adjustment', 'amountCents', 'catId', 'cats', 'currency']);
    expect(await stored()).toMatchObject({
      amountCents: -20_000, catId: 'transport', cats: [{ catId: 'groceries', amountCents: 5_000 }, { catId: 'transport', amountCents: 15_000 }],
    });
  }, 30_000);

  it('a new amount shares out the parts as another device left them', async () => {
    const parts = (first: number) => [{ id: 'p1', catId: 'groceries', amountCents: first }, { id: 'p2', catId: 'transport', amountCents: 10_000 - first }];
    await openEditor({ splits: parts(6_000) });
    await elsewhere({ splits: parts(2_500), date: '2026-01-05' });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    type('txform-amount', '200,00');
    expect(await savedFields()).toEqual(['amountCents', 'currency', 'splits']);
    expect((await stored()).splits?.map((part) => [part.id, part.amountCents])).toEqual([['p1', 5_000], ['p2', 15_000]]);
  }, 30_000);

  it('“Set aside” turned into money in is “Taken out”, its entry on the savings account turns along, and both balances are right', async () => {
    const leg = mintId(ID, 'demo_save');
    await openEditor({ catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: leg }, async (repo) => {
      await repo.upsert('transaction', 'demo_space', leg, { ...FIELDS, accountId: 'demo_save', amountCents: 10_000, catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: ID });
    });
    const before = [(await shownBalance(db, 'demo_main'))!, (await shownBalance(db, 'demo_save'))!];
    fireEvent.click(screen.getByTestId('txform-income'));
    await waitFor(() => expect(screen.getByTestId('txform-category').textContent).toContain('Taken out'));
    expect(screen.queryByTestId('txform-category-lost')).toBeNull();
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    expect(await stored()).toMatchObject({ amountCents: 10_000, catId: 'savingWithdraw', linkedAccountId: 'demo_save', transferPeerId: leg });
    expect(await stored(leg)).toMatchObject({ amountCents: -10_000, catId: 'savingWithdraw', transferPeerId: ID });
    expect([await shownBalance(db, 'demo_main'), await shownBalance(db, 'demo_save')]).toEqual([before[0] + 20_000, before[1] - 20_000]);
  }, 30_000);

  it('an expense turned into money in keeps its category: it is a refund', async () => {
    await openEditor();
    const before = (await shownBalance(db, 'demo_main'))!;
    fireEvent.click(screen.getByTestId('txform-income'));
    expect(await savedFields()).toEqual(['amountCents', 'currency']);
    expect(await stored()).toMatchObject({ amountCents: 10_000, catId: 'groceries' });
    expect(await shownBalance(db, 'demo_main')).toBe(before + 20_000);
  }, 30_000);

  it('an income category cannot stay on money going out: the form says so at once and saves with the one picked', async () => {
    await openEditor({ amountCents: 10_000, catId: 'salary' });
    fireEvent.click(screen.getByTestId('txform-expense'));
    expect((await screen.findByTestId('txform-category-lost')).textContent).toContain('Salary');
    fireEvent.click(screen.getByTestId('txform-save'));
    expect(hasOpenSheet()).toBe(true);
    expect((await stored()).amountCents).toBe(10_000);
    // turned back, it is what it was
    fireEvent.click(screen.getByTestId('txform-income'));
    await waitFor(() => expect(screen.getByTestId('txform-category').textContent).toContain('Salary'));
    fireEvent.click(screen.getByTestId('txform-expense'));
    await pickCategory('groceries');
    await waitFor(() => expect(screen.queryByTestId('txform-category-lost')).toBeNull());
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    expect(await stored()).toMatchObject({ amountCents: -10_000, catId: 'groceries' });
  }, 30_000);

  it('a split turned around turns its parts and the entry of the part that went to savings', async () => {
    const part = mintId(partMirrorSourceId(ID, 'p1'), 'demo_save');
    const splits = [
      { id: 'p1', catId: 'savingDeposit', amountCents: 6_000, linkedAccountId: 'demo_save', transferPeerId: part },
      { id: 'p2', catId: 'groceries', amountCents: 4_000 },
    ];
    await openEditor({ catId: 'savingDeposit', splits }, async (repo) => {
      await repo.upsert('transaction', 'demo_space', part, { ...FIELDS, accountId: 'demo_save', amountCents: 6_000, catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: partMirrorSourceId(ID, 'p1') });
    });
    const before = (await shownBalance(db, 'demo_save'))!;
    fireEvent.click(screen.getByTestId('txform-income'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    const row = await stored();
    expect(row.amountCents).toBe(10_000);
    expect(row.splits?.map((one) => [one.catId, one.amountCents])).toEqual([['savingWithdraw', 6_000], ['groceries', 4_000]]);
    expect(row.needsReview).toBe(0);
    expect(await stored(part)).toMatchObject({ amountCents: -6_000, catId: 'savingWithdraw' });
    expect(await shownBalance(db, 'demo_save')).toBe(before - 12_000);
  }, 30_000);

  it('a part nothing fits for after the turn sends the payment to the review', async () => {
    await openEditor({ amountCents: 10_000, catId: 'salary', splits: [{ id: 'p1', catId: 'salary', amountCents: 6_000 }, { id: 'p2', catId: 'reimburse', amountCents: 4_000 }] });
    fireEvent.click(screen.getByTestId('txform-expense'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    const row = await stored();
    expect(row.splits?.map((one) => one.catId)).toEqual(['uncategorized', 'expenseReimburse']);
    expect(row).toMatchObject({ amountCents: -10_000, needsReview: 1 });
  }, 30_000);

  describe('turned around with reimbursements linked to it', () => {
    const LINK = { txId: ID, amountCents: 4_000 };
    const lent = (id: string, more: Partial<TransactionRow> = {}) => async (repo: Repo) =>
      void (await repo.upsert('transaction', 'demo_space', id, { ...FIELDS, merchant: `Lent ${id}`, reimbursements: [LINK], cats: [{ catId: 'groceries', amountCents: 6_000 }, { catId: 'reimbursed', amountCents: 4_000 }], ...more }));
    const linksOf = async (id: string) => ((await stored(id)).reimbursements ?? []).map((link) => link.txId);

    it('money that paid an expense back is not turned into money out; its links are taken off from the form, and then it turns', async () => {
      await openEditor({ amountCents: 10_000, catId: 'reimburse' }, async (repo) => {
        await lent('lent-1')(repo);
        await lent('lent-2')(repo);
      });
      type('txform-merchant', 'Typed before');
      fireEvent.click(screen.getByTestId('txform-expense'));
      expect((await screen.findByTestId('txform-turn-held-says')).textContent).toContain('(2). Remove them first');
      fireEvent.click(screen.getByTestId('txform-save'));
      expect(hasOpenSheet()).toBe(true);
      expect((await stored()).amountCents).toBe(10_000);
      expect([await linksOf('lent-1'), await linksOf('lent-2')]).toEqual([[ID], [ID]]);

      fireEvent.click(await screen.findByTestId('txform-manage-reimb'));
      for (const id of ['lent-1', 'lent-2']) {
        fireEvent.click((await screen.findAllByTestId(`reimb-unlink-out-${id}`)).at(-1)!);
        await waitFor(async () => expect(await linksOf(id)).toEqual([]), { timeout: 5000 });
      }
      await waitFor(() => expect(screen.queryByTestId('txform-turn-held')).toBeNull(), { timeout: 5000 });
      expect(shown('txform-merchant')).toBe('Typed before');
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      expect(await stored()).toMatchObject({ amountCents: -10_000, merchant: 'Typed before' });
    }, 40_000);

    it('a link made on another device while the form is open and turned holds the save, which says why', async () => {
      await openEditor({ amountCents: 10_000, catId: 'gift' });
      fireEvent.click(screen.getByTestId('txform-expense'));
      expect(screen.queryByTestId('txform-turn-held')).toBeNull();
      await fromAnotherDevice('munni_demo', lent('lent-1'));
      fireEvent.click(screen.getByTestId('txform-save'));
      expect((await screen.findByTestId('txform-turn-held-says', {}, { timeout: 5000 })).textContent).toContain('Remove them first');
      expect((await stored()).amountCents).toBe(10_000);
      expect(await linksOf('lent-1')).toEqual([ID]);
    }, 30_000);

    it('money that came in is not lowered under what it paid back', async () => {
      await openEditor({ amountCents: 10_000, catId: 'reimburse' }, lent('lent-1'));
      type('txform-amount', '30,00');
      fireEvent.click(screen.getByTestId('txform-save'));
      expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('40.00 — more than the amount');
    }, 30_000);
  });

  it('interest turned into money out is not a fee: the form asks for a category, and turned back it is interest again', async () => {
    await openEditor({ accountId: 'demo_save', amountCents: 10_000, catId: 'savingInterest', linkedAccountId: 'demo_main' });
    fireEvent.click(screen.getByTestId('txform-expense'));
    expect((await screen.findByTestId('txform-category-lost')).textContent).toContain('Interest');
    fireEvent.click(screen.getByTestId('txform-save'));
    expect(hasOpenSheet()).toBe(true);
    fireEvent.click(screen.getByTestId('txform-income'));
    await waitFor(() => expect(screen.queryByTestId('txform-category-lost')).toBeNull());
    expect(screen.getByTestId('txform-category').textContent).toContain('Interest');
    expect(await stored()).toMatchObject({ amountCents: 10_000, catId: 'savingInterest' });
  }, 30_000);

  describe('the entry munni keeps for a payment, edited itself', () => {
    const LEG = mintId('source-pay', 'demo_save');
    /** the entry's own page with its editor open; `source` is the payment it stands for */
    const openEntry = async (source: Partial<TransactionRow> = {}, more: (repo: Repo) => Promise<void> = async () => undefined) => {
      renderApp('/transactions');
      await screen.findByTestId('tx-list');
      db = new MunniDB('munni_demo');
      await fromAnotherDevice('munni_demo', async (repo) => {
        await more(repo);
        await repo.upsert('transaction', 'demo_space', 'source-pay', { ...FIELDS, catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: LEG, ...source });
        await repo.upsert('transaction', 'demo_space', LEG, { ...FIELDS, accountId: 'demo_save', amountCents: 10_000, catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: 'source-pay', mintedFor: 'demo_space' });
      });
      cleanup();
      renderApp(`/transactions/${LEG}`);
      fireEvent.click(await screen.findByTestId('tx-detail-edit'));
      await waitFor(() => expect(screen.getByTestId('txform-account').textContent).toContain('Demo Savings'));
    };

    it('a new amount reaches the payment in the same save, and both balances follow', async () => {
      await openEntry();
      const before = [(await shownBalance(db, 'demo_main'))!, (await shownBalance(db, 'demo_save'))!];
      type('txform-amount', '125,00');
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      expect([(await stored('source-pay')).amountCents, (await stored(LEG)).amountCents]).toEqual([-12_500, 12_500]);
      expect([await shownBalance(db, 'demo_main'), await shownBalance(db, 'demo_save')]).toEqual([before[0] - 2_500, before[1] + 2_500]);
    }, 30_000);

    it('a new amount is refused, and told why, where a bank stated the payment', async () => {
      await openEntry({ accountId: 'bank-acc', importRef: 'r1' }, async (repo) => {
        await repo.upsert('account', 'demo_space', 'bank-acc', { name: 'Bank account', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
      });
      type('txform-amount', '125,00');
      fireEvent.click(screen.getByTestId('txform-save'));
      expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('your bank stated: €100.00');
      expect([(await stored('source-pay')).amountCents, (await stored(LEG)).amountCents]).toEqual([-10_000, 10_000]);
      // its other facts are the person's own
      type('txform-amount', '100,00');
      type('txform-merchant', 'My own words');
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      expect(await stored(LEG)).toMatchObject({ amountCents: 10_000, merchant: 'My own words' });
    }, 30_000);

    it('the payment got another amount on another device meanwhile: the save here gives both sides the one typed', async () => {
      await openEntry();
      type('txform-amount', '125,00');
      await elsewhere({ amountCents: -9_000 }, 'source-pay');
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      expect([(await stored('source-pay')).amountCents, (await stored(LEG)).amountCents]).toEqual([-12_500, 12_500]);
    }, 30_000);

    it('another device split the payment meanwhile: the save is held and says where to change the part', async () => {
      await openEntry();
      type('txform-amount', '125,00');
      const part = 'source-pay:p1';
      await elsewhere({ linkedAccountId: null as never, transferPeerId: null as never, splits: [{ id: 'p1', catId: 'savingDeposit', amountCents: 10_000, linkedAccountId: 'demo_save', transferPeerId: LEG }] }, 'source-pay');
      await elsewhere({ transferPeerId: part }, LEG);
      fireEvent.click(screen.getByTestId('txform-save'));
      expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('one part of a split payment');
      expect((await stored(LEG)).amountCents).toBe(10_000);
    }, 30_000);
  });

  it('the entry munni keeps for a payment is not turned by itself', async () => {
    const leg = mintId('source-pay', 'demo_main');
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    db = new MunniDB('munni_demo');
    await fromAnotherDevice('munni_demo', async (repo) => {
      await repo.upsert('transaction', 'demo_space', 'source-pay', { ...FIELDS, accountId: 'demo_save', amountCents: -10_000, catId: 'savingWithdraw', linkedAccountId: 'demo_main', transferPeerId: leg });
      await repo.upsert('transaction', 'demo_space', leg, { ...FIELDS, amountCents: 10_000, catId: 'savingWithdraw', linkedAccountId: 'demo_save', transferPeerId: 'source-pay' });
    });
    cleanup();
    renderApp(`/transactions/${leg}`);
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await waitFor(() => expect(screen.getByTestId('txform-account').textContent).toContain('Demo Checking'));
    fireEvent.click(screen.getByTestId('txform-expense'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(() => expect(screen.getByTestId('txform-save-blocker').textContent).toContain('Turn that payment around'));
    expect((await stored(leg)).amountCents).toBe(10_000);
  }, 30_000);

  it('a new amount goes to the counterparty’s entry with the date another device gave the payment', async () => {
    await openEditor(MOVED, withLeg);
    const pot = (await shownBalance(db, 'demo_save'))!;
    await elsewhere({ date: '2026-01-05' });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    type('txform-amount', '150,00');
    expect(await savedFields()).toEqual(['amountCents', 'currency']);
    expect(await stored(LEG)).toMatchObject({ amountCents: 15_000, date: '2026-01-05', deleted: 0 });
    expect(await shownBalance(db, 'demo_save')).toBe(pot + 5_000);
  }, 30_000);

  it('money paid back elsewhere meanwhile holds the amount up: a lower one is refused', async () => {
    await openEditor({}, (repo) => repo.upsert('transaction', 'demo_space', 'came-back', { ...FIELDS, amountCents: 8_000, merchant: 'Came back', catId: 'receivedReimbursement' }));
    type('txform-amount', '60,00');
    await elsewhere({
      reimbursements: [{ txId: 'came-back', amountCents: 8_000 }], cats: [{ catId: 'groceries', amountCents: 2_000 }, { catId: 'reimbursed', amountCents: 8_000 }], date: '2026-01-05',
    });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    fireEvent.click(screen.getByTestId('txform-save'));
    expect((await screen.findByTestId('txform-save-blocker')).textContent).toContain('80.00 — more than the amount');
    expect(await stored()).toMatchObject({ amountCents: -10_000, reimbursements: [{ txId: 'came-back', amountCents: 8_000 }] });
    type('txform-amount', '90,00');
    await savedFields();
    expect(await stored()).toMatchObject({ amountCents: -9_000, cats: [{ catId: 'groceries', amountCents: 1_000 }, { catId: 'reimbursed', amountCents: 8_000 }] });
  }, 30_000);

  it('an amount typed while another device moves the payment to a yen account is read in yen, and a fraction is refused', async () => {
    await openEditor({}, (repo) => repo.upsert('account', 'demo_space', 'acc-yen', { name: 'Yen pot', type: 'checking', source: 'manual', balanceCents: 0, currency: 'JPY' }));
    type('txform-amount', '25,50');
    await elsewhere({ accountId: 'acc-yen', currency: 'JPY', amountCents: -9_000 });
    await waitFor(() => expect(screen.getByTestId('switched-txform-amount').textContent).toBe('The amount is now in JPY.'));
    fireEvent.click(screen.getByTestId('txform-save'));
    // the field says why; the form does not ask for an amount that stands in it
    await waitFor(() => expect(screen.getByTestId('txform-amount').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByTestId('decimals-txform-amount').textContent).toBe('JPY has no decimals.');
    expect(screen.queryByTestId('txform-save-blocker')).toBeNull();
    expect(await stored()).toMatchObject({ accountId: 'acc-yen', currency: 'JPY', amountCents: -9_000 });
    type('txform-amount', '2500');
    expect(await savedFields()).toEqual(['amountCents', 'currency', 'minorUnits']);
    expect(await stored()).toMatchObject({ accountId: 'acc-yen', currency: 'JPY', amountCents: -2_500 });
  }, 30_000);

  it('a category picked here wins whole from a balance correction made elsewhere', async () => {
    await openEditor();
    await pickCategory('restaurants');
    await elsewhere({ adjustment: 1, catId: 'balanceAdjustment', date: '2026-01-05' });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    expect(screen.queryByTestId('txform-adjust-panel')).toBeNull();
    await savedFields();
    expect(await stored()).toMatchObject({ adjustment: 0, catId: 'restaurants', date: '2026-01-05', amountCents: -10_000 });
  }, 30_000);

  // the ask is walked away from: the category alone is what the person confirms
  const confirmBare = async (catId: string) => {
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId(`catpicker-${catId}`));
    await screen.findByTestId('counter-accounts');
    fireEvent.keyDown(window, { key: 'Escape' });
  };
  const confirmSheet = () => fireEvent.click(screen.getByTestId('part-cat-save'));
  const conflictText = () => screen.getByTestId('txform-counter-conflict').textContent;

  it('a counterparty set elsewhere while the category is confirmed here stays when the two go together', async () => {
    await openEditor();
    await confirmBare('savingDeposit');
    await elsewhere({ linkedAccountId: 'demo_save', date: '2026-01-05' });
    confirmSheet();
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Demo Savings'));
    expect(screen.queryByTestId('txform-counter-conflict')).toBeNull();
    const written = await savedFields();
    expect(written).toContain('catId');
    expect(written).not.toContain('linkedAccountId');
    expect(await stored()).toMatchObject({ catId: 'savingDeposit', linkedAccountId: 'demo_save', date: '2026-01-05', transferPeerId: mintId(ID, 'demo_save') });
    expect(await stored(mintId(ID, 'demo_save'))).toMatchObject({ amountCents: 10_000, deleted: 0 });
  }, 30_000);

  it('one that does not go with the category holds the save and is named; keeping it files the payment by it', async () => {
    await openEditor();
    await pickCategory('restaurants');
    await elsewhere({ linkedAccountId: 'demo_save', catId: 'savingDeposit' });
    await waitFor(() => expect(conflictText()).toContain('Demo Savings'));
    expect(conflictText()).toContain('Dining out');
    expect(screen.getByTestId('txform-category').textContent).toContain('Dining out');
    fireEvent.click(screen.getByTestId('txform-save'));
    expect(hasOpenSheet()).toBe(true);
    expect(await stored()).toMatchObject({ catId: 'savingDeposit', linkedAccountId: 'demo_save' });

    fireEvent.click(screen.getByTestId('txform-counter-keep'));
    await waitFor(() => expect(screen.queryByTestId('txform-counter-conflict')).toBeNull());
    expect(screen.getByTestId('txform-category').textContent).toContain('Set aside');
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    expect(await stored()).toMatchObject({ catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: mintId(ID, 'demo_save') });
  }, 30_000);

  it('taken off again, the payment is saved with the category alone', async () => {
    await openEditor();
    await pickCategory('restaurants');
    await elsewhere({ linkedAccountId: 'demo_save', catId: 'savingDeposit' });
    fireEvent.click(await screen.findByTestId('txform-counter-drop'));
    await waitFor(() => expect(screen.queryByTestId('txform-counter-conflict')).toBeNull());
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    const row = await stored();
    expect([row.catId, row.linkedAccountId ?? null, row.transferPeerId ?? null]).toEqual(['restaurants', null, null]);
  }, 30_000);

  it('a save pressed before the form has heard of it is held as well, and then says which account', async () => {
    await openEditor();
    await pickCategory('restaurants');
    const release = holdReads('transaction');
    await db.transactions.update(ID, { linkedAccountId: 'demo_save', catId: 'savingDeposit' });
    fireEvent.click(screen.getByTestId('txform-save'));
    await release();
    await waitFor(() => expect(conflictText()).toContain('Demo Savings'), { timeout: 5000 });
    expect(await stored()).toMatchObject({ catId: 'savingDeposit', linkedAccountId: 'demo_save' });
  }, 30_000);

  it('a category that lets the payment’s own counterparty go does not take along another one set elsewhere', async () => {
    const leg = mintId(ID, 'demo_save');
    await openEditor({ catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: leg }, async (repo) => {
      await repo.upsert('account', 'demo_space', 'second-pot', { name: 'Second Pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
      await repo.upsert('transaction', 'demo_space', leg, { ...FIELDS, accountId: 'demo_save', amountCents: 10_000, catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: ID });
    });
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-clear-counter'));
    fireEvent.click((await screen.findAllByTestId('catpicker-restaurants')).at(-1)!);
    confirmSheet();
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('No counter account'));
    await elsewhere({ linkedAccountId: 'second-pot' });
    await waitFor(() => expect(conflictText()).toContain('Second Pot'));
    expect(screen.getByTestId('txform-counter-drop').textContent).toBe('Leave it out');
  }, 30_000);

  it('a category confirmed twice lets the same counterparty go: the one still stored is no news from elsewhere', async () => {
    const leg = mintId(ID, 'demo_save');
    await openEditor({ catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: leg }, async (repo) => {
      await repo.upsert('transaction', 'demo_space', leg, { ...FIELDS, accountId: 'demo_save', amountCents: 10_000, catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: ID });
    });
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-clear-counter'));
    fireEvent.click((await screen.findAllByTestId('catpicker-restaurants')).at(-1)!);
    confirmSheet();
    await waitFor(() => expect(screen.getByTestId('txform-category').textContent).toContain('Dining out'));
    await pickCategory('groceries');
    await waitFor(() => expect(screen.getByTestId('txform-category').textContent).toContain('Groceries'));
    expect(screen.queryByTestId('txform-counter-conflict')).toBeNull();
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    const row = await stored();
    expect([row.catId, row.linkedAccountId ?? null, row.transferPeerId ?? null]).toEqual(['groceries', null, null]);
    expect((await stored(leg)).deleted).toBe(1);
  }, 30_000);

  it('a balance correction marked here does not drop a counterparty set elsewhere without a word', async () => {
    await openEditor();
    fireEvent.click(screen.getByTestId('txform-adjustment'));
    await elsewhere({ linkedAccountId: 'demo_save', catId: 'savingDeposit' });
    await waitFor(() => expect(conflictText()).toContain('Demo Savings'));
    fireEvent.click(screen.getByTestId('txform-counter-drop'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    const row = await stored();
    expect([row.adjustment, row.catId, row.linkedAccountId ?? null]).toEqual([1, 'balanceAdjustment', null]);
  }, 30_000);

  it('a balance to land on stays a correction when another device makes the payment an ordinary one', async () => {
    await openEditor({ adjustment: 1, catId: 'balanceAdjustment' });
    const without = (await shownBalance(db, 'demo_main'))! + 10_000;
    fireEvent.click(await screen.findByTestId('txform-adjust-mode-target'));
    type('txform-amount', '150,00');
    await elsewhere({ adjustment: 0, catId: 'groceries', date: '2026-01-05' });
    await waitFor(() => expect(shown('txform-date')).toBe('2026-01-05'));
    expect(screen.getByTestId('txform-adjust-panel')).toBeTruthy();
    await savedFields();
    expect(await stored()).toMatchObject({ adjustment: 1, catId: 'balanceAdjustment', amountCents: 15_000 - without, date: '2026-01-05' });
    expect(await shownBalance(db, 'demo_main')).toBe(15_000);
  }, 30_000);

  describe('a correction on the day the loan was added', () => {
    const LOAN = 'car-loan';
    const TOMORROW = new Date(Date.parse(`${localToday()}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const addLoan = async (repo: Repo) =>
      void (await repo.upsert('account', 'demo_space', LOAN, { name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -50_000, openingCents: -50_000, openingDate: TOMORROW }));
    const CORRECTION = { accountId: LOAN, amountCents: 5_000, adjustment: 1 as const, catId: 'balanceAdjustment' };

    it('one that never counted starts from the balance the loan shows, and the balance typed is what the loan owes', async () => {
      await openEditor(CORRECTION, addLoan);
      expect(await shownBalance(db, LOAN)).toBe(-50_000);
      fireEvent.click(await screen.findByTestId('txform-adjust-mode-target'));
      fireEvent.click(screen.getByTestId('txform-expense'));
      type('txform-amount', '120,00');
      await waitFor(() => expect(screen.getByTestId('txform-adjust-impact').textContent).toContain('+€380.00'));
      fireEvent.click(screen.getByTestId('txform-save'));
      await closed();
      expect(await shownBalance(db, LOAN)).toBe(-12_000);
    }, 30_000);

    it('its name alone changed, it keeps counting as it did', async () => {
      await openEditor(CORRECTION, addLoan);
      type('txform-merchant', 'Renamed');
      expect(await savedFields()).toEqual(['merchant']);
      expect(await shownBalance(db, LOAN)).toBe(-50_000);
    }, 30_000);

    it('made an ordinary payment again, it is one of that day: inside the amount the loan was added with', async () => {
      await openEditor({ ...CORRECTION, loanCounted: 1 }, addLoan);
      expect(await shownBalance(db, LOAN)).toBe(-45_000);
      fireEvent.click(screen.getByTestId('txform-adjustment'));
      fireEvent.click(screen.getByTestId('txform-save'));
      await waitFor(async () => expect((await stored()).adjustment).toBe(0), { timeout: 8000 });
      expect(await shownBalance(db, LOAN)).toBe(-50_000);
    }, 30_000);
  });

  it('a figure typed for a counterparty in another currency goes to its entry and leaves the payment as it is', async () => {
    const leg = mintId(ID, 'usd-pot');
    await openEditor({ catId: 'savingDeposit', linkedAccountId: 'usd-pot', transferPeerId: leg }, async (repo) => {
      await repo.upsert('account', 'demo_space', 'usd-pot', { name: 'Dollar pot', type: 'savings', source: 'manual', currency: 'USD', balanceCents: 0, openingCents: 0 });
      await repo.upsert('transaction', 'demo_space', leg, {
        ...FIELDS, accountId: 'usd-pot', currency: 'USD', amountCents: 11_000, catId: 'savingDeposit', linkedAccountId: 'demo_main', transferPeerId: ID,
      });
    });
    await waitFor(() => expect(shown('txform-counter-cents')).toBe('110.00'));
    type('txform-counter-cents', '112,50');
    expect(await savedFields()).toEqual([]);
    expect(await stored(leg)).toMatchObject({ amountCents: 11_250, currency: 'USD' });
  }, 30_000);

  it('a figure typed for a counterparty whose entry was never made makes it; typed again it changes that one', async () => {
    await openEditor({ catId: 'savingDeposit', linkedAccountId: 'usd-pot' }, (repo) =>
      repo.upsert('account', 'demo_space', 'usd-pot', { name: 'Dollar pot', type: 'savings', source: 'manual', currency: 'USD', balanceCents: 0, openingCents: 0 }),
    );
    const leg = mintId(ID, 'usd-pot');
    await screen.findByTestId('txform-counter-cents');
    type('txform-counter-cents', '112,50');
    expect(await savedFields()).toEqual(['transferPeerId']);
    expect(await stored(leg)).toMatchObject({ accountId: 'usd-pot', amountCents: 11_250, currency: 'USD', transferPeerId: ID });
    await closed();

    fireEvent.click(screen.getByTestId('tx-detail-edit'));
    await waitFor(() => expect(shown('txform-counter-cents')).toBe('112.50'));
    type('txform-counter-cents', '113,00');
    expect(await savedFields()).toEqual([]);
    expect((await db.transactions.toArray()).filter((row) => row.accountId === 'usd-pot').map((row) => [row.id, row.amountCents, row.deleted])).toEqual([[leg, 11_300, 0]]);
  }, 30_000);

  it('a figure typed for a bank account on the other side makes your entry there; untouched, nothing is made', async () => {
    await openEditor({ catId: 'transferOut', linkedAccountId: 'usd-bank' }, (repo) =>
      repo.upsert('account', 'demo_space', 'usd-bank', { name: 'Dollar account', type: 'checking', source: 'connector', currency: 'USD', balanceCents: 0, balanceAsOf: localToday() }),
    );
    expect(await screen.findByTestId('txform-counter-bank')).toBeTruthy();
    expect(shown('txform-counter-cents')).toBe('');
    type('txform-merchant', 'To the dollar account');
    expect(await savedFields()).toEqual(['merchant']);
    expect(await stored(mintId(ID, 'usd-bank'))).toBeUndefined();
    await closed();

    fireEvent.click(screen.getByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-counter-bank');
    type('txform-counter-cents', '112,50');
    expect(await savedFields()).toEqual(['transferPeerId']);
    expect(await stored(mintId(ID, 'usd-bank'))).toMatchObject({ amountCents: 11_250, currency: 'USD', enteredAt: expect.any(String), inBalance: 1, transferPeerId: ID });
  }, 30_000);

  it('a save without a change writes nothing of the payment and no history line', async () => {
    await openEditor({ cats: SPREAD, notes: 'as it was' });
    const before = await stored();
    const logged = await db.activities.count();
    fireEvent.click(screen.getByTestId('txform-save'));
    await closed();
    expect(await stored()).toEqual(before);
    expect(await db.activities.count()).toBe(logged);
  }, 30_000);

  it.each([
    ['a name typed', () => type('txform-merchant', 'Garden centre West'), ['merchant', 'needsReview']],
    ['nothing changed', () => undefined, ['needsReview']],
  ])('a save confirms a payment that waited for its review, with %s', async (_what, change, written) => {
    await openEditor({ needsReview: 1 });
    change();
    expect(await savedFields()).toEqual(written);
    expect(await stored()).toMatchObject({ needsReview: 0, catId: 'groceries', amountCents: -10_000 });
  }, 30_000);

  it('another device’s change alone leaves nothing to discard; a change made here asks', async () => {
    await openEditor();
    await elsewhere({ merchant: 'Renamed elsewhere' });
    await waitFor(() => expect(shown('txform-merchant')).toBe('Renamed elsewhere'));
    fireEvent.keyDown(window, { key: 'Escape' });
    await closed();
    expect(screen.queryByTestId('sheet-discard')).toBeNull();

    fireEvent.click(screen.getByTestId('tx-detail-edit'));
    await waitFor(() => expect(hasOpenSheet()).toBe(true));
    type('txform-merchant', 'My own name');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await screen.findByTestId('sheet-discard')).toBeTruthy();
  }, 30_000);
});

describe('a payment another space holds, edited from a space that shows its account', () => {
  const HOME = 's-home';
  const TRIP = 's-trip';
  const PAY = 'home-pay';
  const DAY = localToday();
  const LEG = mintId('trip-pay', 'joint');
  let db: MunniDB;
  let app: ReturnType<typeof renderAppAsUser>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    db?.close();
  });

  const SPACES = [
    { id: HOME, name: 'Home' },
    { id: TRIP, name: 'Trip' },
  ];

  /** Home keeps the joint account, Trip shows it; the page of `txId` is opened from Trip */
  const openFromTrip = async (txId: string, { more = async () => undefined, roles = {} }: { more?: (repo: Repo) => Promise<void>; roles?: Record<string, 'owner' | 'contributor' | 'reader'> } = {}) => {
    db = new MunniDB(USER_TEST_DB);
    await db.meta.put({ key: 'activeSpaceId', value: TRIP });
    await db.meta.put({ key: 'spaceRoles', value: roles });
    await fromAnotherDevice(USER_TEST_DB, async (repo) => {
      for (const space of SPACES) await repo.upsert('space', space.id, space.id, { name: space.name, kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
      await repo.upsert('account', HOME, 'joint', { name: 'Joint', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 100_000 });
      await repo.upsert('account', HOME, 'home-pot', { name: 'Home pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
      await repo.upsert('accountLink', TRIP, accountLinkId(TRIP, HOME), { feedSpaceId: HOME, accountId: 'joint', type: 'checking' });
      await repo.upsert('account', TRIP, 'trip-cash', { name: 'Trip cash', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 50_000 });
      await repo.upsert('transaction', HOME, PAY, { accountId: 'joint', date: DAY, amountCents: -10_000, currency: 'EUR', merchant: 'Garden centre', catId: 'groceries', notes: 'from home', needsReview: 0 });
      await repo.upsert('txMeta', TRIP, txMetaId(TRIP, PAY), { txId: PAY, catId: 'transport', needsReview: 0 });
      // the trip's own payment onto the joint account, with the entry munni keeps for it there
      await repo.upsert('transaction', TRIP, 'trip-pay', { accountId: 'trip-cash', date: DAY, amountCents: -2_000, currency: 'EUR', merchant: 'Put back', catId: 'transfer', linkedAccountId: 'joint', transferPeerId: LEG, needsReview: 0 });
      await repo.upsert('transaction', HOME, LEG, { accountId: 'joint', date: DAY, amountCents: 2_000, currency: 'EUR', merchant: 'Put back', catId: 'savingDeposit', linkedAccountId: 'trip-cash', transferPeerId: 'trip-pay', mintedFor: TRIP, needsReview: 0 });
      await more(repo);
    });
    app = renderAppAsUser(`/transactions/${txId}`, { spaces: SPACES.map((space) => ({ ...space, role: roles[space.id] })), roles });
    await screen.findByTestId('tx-detail-amount', {}, { timeout: 8000 });
  };
  /** the changes of one kind this device wrote, by the space they go to: sent already or still waiting, since a round
   *  may come between a save and the look at it */
  const writtenFor = async (entity: string): Promise<string[]> => {
    const sent = app.fetchMock.mock.calls.flatMap(([input, init]) => {
      const push = /^\/sync\/[^/]+\/push$/.test(new URL(String(input instanceof Request ? input.url : input), 'http://localhost').pathname);
      return push && typeof init?.body === 'string' ? (JSON.parse(init.body) as { ops: { opId: string; entity: string; spaceId: string }[] }).ops : [];
    });
    const ops = new Map([...sent, ...(await db.outbox.toArray())].map((op) => [op.opId, op]));
    return [...ops.values()].filter((op) => op.entity === entity).map((op) => op.spaceId);
  };
  const openEditor = async () => {
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await screen.findByTestId('txform-save');
    await waitFor(() => expect(screen.getByTestId('txform-account').textContent).toContain('Joint'));
  };
  const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
  const save = async () => {
    const logged = await db.activities.count();
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => expect(await db.activities.count()).toBeGreaterThan(logged), { timeout: 8000 });
  };
  const stored = async (id: string) => (await db.transactions.get(id))!;
  const shownIn = async (spaceId: string, accountId = 'joint') =>
    (await visibleAccounts(new DexieBackend(db), spaceId)).find((account) => account.id === accountId)?.balanceCents;
  const readIn = async (spaceId: string, id: string) => (await visibleTransactions(new DexieBackend(db), spaceId)).filter((row) => row.id === id);

  it('a new amount and name change the one record in the space it belongs to, and both spaces count it alike', async () => {
    await openFromTrip(PAY);
    await openEditor();
    type('txform-amount', '125,00');
    type('txform-merchant', 'Garden centre East');
    await save();

    expect(await stored(PAY)).toMatchObject({ spaceId: HOME, amountCents: -12_500, merchant: 'Garden centre East', catId: 'groceries', notes: 'from home' });
    expect(await db.transactions.filter((row) => row.merchant === 'Garden centre East').count()).toBe(1);
    expect((await readIn(HOME, PAY)).map((row) => [row.amountCents, row.catId])).toEqual([[-12_500, 'groceries']]);
    expect((await readIn(TRIP, PAY)).map((row) => [row.amountCents, row.catId, row.feedSpaceId])).toEqual([[-12_500, 'transport', HOME]]);
    expect([await shownIn(HOME), await shownIn(TRIP)]).toEqual([89_500, 89_500]);
    expect(await writtenFor('transaction')).toEqual([HOME]);
  }, 30_000);

  it('the entry munni keeps for a payment stays in its account’s space when it is edited from the space of the payment', async () => {
    await openFromTrip(LEG);
    await openEditor();
    type('txform-merchant', 'Put back in the pot');
    await save();

    expect(await stored(LEG)).toMatchObject({ spaceId: HOME, accountId: 'joint', merchant: 'Put back in the pot', amountCents: 2_000 });
    expect(await readIn(HOME, LEG)).toHaveLength(1);
    expect([await shownIn(HOME), await shownIn(TRIP)]).toEqual([92_000, 92_000]);
  }, 30_000);

  it('a category and a note are the word of the space they are given in: the record and the other space’s word stay as they were', async () => {
    await openFromTrip(PAY);
    await openEditor();
    const before = await stored(PAY);
    fireEvent.click(screen.getByTestId('txform-category'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-restaurants'));
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    await save();

    expect(await stored(PAY)).toEqual(before);
    expect(await db.txMeta.get(txMetaId(TRIP, PAY))).toMatchObject({ catId: 'restaurants', spaceId: TRIP });
    expect((await readIn(HOME, PAY)).map((row) => row.catId)).toEqual(['groceries']);
  }, 30_000);

  it('a new amount reaches the owner’s spread and the entries both spaces keep for it, and moves no other balance', async () => {
    const homeLeg = mintId(PAY, 'home-pot');
    const tripLeg = mintId(PAY, 'trip-cash');
    await openFromTrip(PAY, {
      more: async (repo) => {
        await repo.upsert('transaction', HOME, PAY, { cats: [{ catId: 'groceries', amountCents: 7_500 }, { catId: 'transport', amountCents: 2_500 }], linkedAccountId: 'home-pot', transferPeerId: homeLeg });
        const leg = { date: DAY, amountCents: 10_000, currency: 'EUR', merchant: 'Garden centre', linkedAccountId: 'joint', transferPeerId: PAY, needsReview: 0 as const };
        await repo.upsert('transaction', HOME, homeLeg, { ...leg, accountId: 'home-pot', catId: 'savingDeposit', mintedFor: HOME });
        await repo.upsert('transaction', TRIP, tripLeg, { ...leg, accountId: 'trip-cash', catId: 'transferIn', mintedFor: TRIP });
        await repo.upsert('txMeta', TRIP, txMetaId(TRIP, PAY), { linkedAccountId: 'trip-cash', transferPeerId: tripLeg, catId: 'transferOut' });
      },
    });
    await openEditor();
    type('txform-amount', '120,00');
    await save();

    expect(await stored(PAY)).toMatchObject({ spaceId: HOME, amountCents: -12_000, cats: [{ catId: 'groceries', amountCents: 9_000 }, { catId: 'transport', amountCents: 3_000 }], linkedAccountId: 'home-pot', transferPeerId: homeLeg });
    expect(await stored(homeLeg)).toMatchObject({ spaceId: HOME, amountCents: 12_000 });
    expect(await stored(tripLeg)).toMatchObject({ spaceId: TRIP, amountCents: 12_000 });
    expect(await db.txMeta.get(txMetaId(TRIP, PAY))).toMatchObject({ linkedAccountId: 'trip-cash', transferPeerId: tripLeg });
    expect([await shownIn(HOME), await shownIn(TRIP), await shownIn(HOME, 'home-pot'), await shownIn(TRIP, 'trip-cash')]).toEqual([90_000, 90_000, 12_000, 60_000]);
  }, 30_000);

  it('a payment turned around here is filed by each space as the new direction allows, on the account as that space reads it', async () => {
    const homeLeg = mintId(PAY, 'home-pot');
    await openFromTrip(PAY, {
      more: async (repo) => {
        // home reads a savings account: money taken out of it to the other pot; the trip reads a checking account
        await repo.upsert('transaction', HOME, PAY, { catId: 'savingWithdraw', linkedAccountId: 'home-pot', transferPeerId: homeLeg });
        await repo.upsert('transaction', HOME, homeLeg, { accountId: 'home-pot', date: DAY, amountCents: 10_000, currency: 'EUR', merchant: 'Garden centre', catId: 'savingDeposit', linkedAccountId: 'joint', transferPeerId: PAY, needsReview: 0 });
      },
    });
    await openEditor();
    const pot = (await shownIn(HOME, 'home-pot'))!;
    fireEvent.click(screen.getByTestId('txform-income'));
    await save();
    expect(await stored(PAY)).toMatchObject({ amountCents: 10_000, catId: 'savingDeposit', needsReview: 0 });
    expect(await stored(homeLeg)).toMatchObject({ amountCents: -10_000, catId: 'savingWithdraw' });
    expect(await shownIn(HOME, 'home-pot')).toBe(pot - 20_000);
    expect((await readIn(TRIP, PAY)).map((row) => [row.amountCents, row.catId])).toEqual([[10_000, 'transport']]);
  }, 30_000);

  it('a category another space gave that cannot say money out waits in that space’s review', async () => {
    await openFromTrip(PAY, { more: async (repo) => void (await repo.upsert('transaction', HOME, PAY, { amountCents: 10_000, catId: 'salary' })) });
    await openEditor();
    fireEvent.click(screen.getByTestId('txform-expense'));
    await save();
    expect(await stored(PAY)).toMatchObject({ amountCents: -10_000, catId: 'uncategorized', needsReview: 1 });
  }, 30_000);

  it('a recurring cost of the owner’s space holds the direction here, and says where to take the payment out', async () => {
    await openFromTrip(PAY, {
      more: async (repo) => {
        await repo.upsert('recurring', HOME, 'rec-home', { name: 'Plants at home', kind: 'subscription', amountCents: 10_000, every: 'month', dueDay: 1, active: 1 });
        await repo.upsert('transaction', HOME, PAY, { recurringId: 'rec-home' });
      },
    });
    await openEditor();
    fireEvent.click(screen.getByTestId('txform-income'));
    const says = (await screen.findByTestId('txform-recurring-held-says', {}, { timeout: 5000 })).textContent;
    expect(says).toContain('another of your spaces');
    expect(says).toContain('Plants at home');
    expect(screen.queryByTestId('txform-recurring-take-out')).toBeNull();
    fireEvent.click(screen.getByTestId('txform-save'));
    expect(await stored(PAY)).toMatchObject({ amountCents: -10_000, recurringId: 'rec-home' });
  }, 30_000);

  it('a balance correction marked here is one in the owner’s space as well', async () => {
    await openFromTrip(PAY);
    await openEditor();
    fireEvent.click(screen.getByTestId('txform-adjustment'));
    await save();
    expect(await stored(PAY)).toMatchObject({ spaceId: HOME, adjustment: 1, catId: 'balanceAdjustment', amountCents: -10_000 });
    expect((await readIn(TRIP, PAY)).map((row) => [row.txType, row.catId])).toEqual([['adjustment', 'balanceAdjustment']]);
  }, 30_000);

  it('a balance correction marked here from before the account’s opening counts in both spaces, and no longer once it is a payment again', async () => {
    const later = new Date(Date.parse(`${DAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    await openFromTrip(PAY, { more: async (repo) => void (await repo.upsert('account', HOME, 'joint', { openingDate: later })) });
    expect([await shownIn(HOME), await shownIn(TRIP)]).toEqual([100_000, 100_000]);
    await openEditor();
    fireEvent.click(screen.getByTestId('txform-adjustment'));
    await save();
    expect([await shownIn(HOME), await shownIn(TRIP)]).toEqual([90_000, 90_000]);
    await waitFor(() => expect(hasOpenSheet()).toBe(false), { timeout: 5000 });

    await openEditor();
    fireEvent.click(screen.getByTestId('txform-adjustment'));
    await save();
    expect([await shownIn(HOME), await shownIn(TRIP)]).toEqual([100_000, 100_000]);
  }, 30_000);

  it('only the accounts of the owner’s space are offered: on another one no space would read the record', async () => {
    await openFromTrip(PAY);
    await openEditor();
    fireEvent.click(screen.getByTestId('txform-account'));
    await screen.findByTestId('txform-account-joint');
    expect(screen.queryByTestId('txform-account-trip-cash')).toBeNull();
  }, 30_000);

  it('what the owner’s space reads as paid back holds a lower amount up here', async () => {
    await openFromTrip(PAY, {
      more: (repo) => repo.upsert('transaction', HOME, PAY, { reimbursements: [{ txId: 'refund', amountCents: 6_000 }] }),
    });
    await openEditor();
    type('txform-amount', '50,00');
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(() => expect(screen.queryByTestId('txform-save-blocker')?.textContent ?? '').toContain('60.00'));
    expect(await stored(PAY)).toMatchObject({ spaceId: HOME, amountCents: -10_000 });
  }, 30_000);

  it('a person who only reads the owner’s space changes none of its facts, and still files the payment here', async () => {
    await openFromTrip(PAY, { roles: { [HOME]: 'reader', [TRIP]: 'owner' } });
    expect((await screen.findByTestId('tx-detail-record-readonly')).textContent).toBe('Shared with you — the owner manages this account');
    expect(screen.queryByTestId('tx-detail-edit')).toBeNull();
    expect(screen.queryByTestId('tx-detail-delete')).toBeNull();
    fireEvent.click(screen.getByTestId('tx-detail-rename'));
    expect(screen.getByTestId('tx-detail-cats-edit')).toBeTruthy();
  }, 30_000);

  it('deleted from here it is gone where it was kept, with the entries both spaces had for it', async () => {
    await openFromTrip(LEG);
    fireEvent.click(await screen.findByTestId('tx-detail-delete'));
    fireEvent.click(await screen.findByTestId('tx-delete-confirm'));
    await waitFor(async () => expect((await stored(LEG)).deleted).toBe(1), { timeout: 8000 });
    expect(await stored(LEG)).toMatchObject({ spaceId: HOME });
    // the payment names its counterparty still, and no entry that is not there
    await waitFor(async () => expect((await stored('trip-pay')).transferPeerId).toBeNull());
    expect(await stored('trip-pay')).toMatchObject({ deleted: 0, linkedAccountId: 'joint' });
    expect([await shownIn(HOME), await shownIn(TRIP)]).toEqual([90_000, 90_000]);
  }, 30_000);
});

describe('the create screen in a space this member only reads (#505)', () => {
  const SPACE = 's-shared';

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('has no door that saves: neither Add nor the reimbursement link that saves first', async () => {
    const [{ MunniDB }, { DexieBackend }, { Repo }, { HlcClock }] = await Promise.all([
      import('@/db/schema'),
      import('@/db/backend'),
      import('@/db/repo'),
      import('@/sync/hlc'),
    ]);
    const db = new MunniDB(USER_TEST_DB);
    await db.meta.put({ key: 'activeSpaceId', value: SPACE });
    await db.meta.put({ key: 'spaceRoles', value: { [SPACE]: 'reader' } });
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reader'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'Eukesh', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', SPACE, 'acc-joint', { name: 'Joint', type: 'checking', source: 'manual', balanceCents: 0, currency: 'EUR' });
    db.close();

    renderAppAsUser('/transactions/new', { spaces: [{ id: SPACE, name: 'Eukesh', kind: 'shared', role: 'reader' }] });
    await screen.findByTestId('txform-readonly-note', {}, { timeout: 8000 });
    expect(screen.getByTestId('txform-event')).toBeTruthy();
    expect(screen.queryByTestId('txform-save')).toBeNull();
    expect(screen.queryByTestId('txform-link-reimb')).toBeNull();
  }, 20_000);
});

describe('the editor and the account a payment is on (#857, #861)', () => {
  let db: MunniDB;
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  afterEach(() => db.close());

  it('money set aside there without a counterparty can name the account it came from, and both balances follow', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    db = new MunniDB('munni_demo');
    await fromAnotherDevice('munni_demo', async (repo) => {
      await seedEveryKind(repo, 'demo_space');
      await repo.upsert('transaction', 'demo_space', 'own', { accountId: 'demo_save', date: localToday(), amountCents: 5_000, currency: 'EUR', merchant: 'Made up move', catId: 'savingDeposit', needsReview: 0 });
    });
    const before = { main: (await shownBalance(db, 'demo_main'))!, save: (await shownBalance(db, 'demo_save'))! };
    cleanup();
    renderApp('/transactions/own');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await waitFor(() => expect(screen.getByTestId('txform-account').textContent).toContain('Demo Savings'));
    // a movement needs its other side: the save says so, and the field that is missing opens
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(() => expect(screen.getByTestId('txform-save-blocker').textContent).toContain('Counterparty required'));
    fireEvent.click(screen.getByTestId('txform-counter'));
    await screen.findByTestId('counter-pick-demo_main');
    await waitFor(() => expect(offeredIn(document)).toContain('out-checking'));
    expect(offeredIn(document)).not.toContain('k-loan');
    expect(offeredIn(document)).not.toContain('out-loan');
    fireEvent.click(screen.getByTestId('counter-pick-demo_main'));
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Demo Checking'));
    expect(screen.getByTestId('txform-category').textContent).toContain('Set aside');
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => expect((await db.transactions.get('own'))?.linkedAccountId).toBe('demo_main'), { timeout: 5000 });
    expect(await db.transactions.get('own')).toMatchObject({ catId: 'savingDeposit', transferPeerId: mintId('own', 'demo_main') });
    expect(await db.transactions.get(mintId('own', 'demo_main'))).toMatchObject({ accountId: 'demo_main', amountCents: -5_000, catId: 'savingDeposit', linkedAccountId: 'demo_save', transferPeerId: 'own' });
    expect([await shownBalance(db, 'demo_main'), await shownBalance(db, 'demo_save')]).toEqual([before.main - 5_000, before.save]);
  }, 30_000);

  const openCardRow = async (more: Partial<TransactionRow>) => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    db = new MunniDB('munni_demo');
    await fromAnotherDevice('munni_demo', async (repo) => {
      await seedEveryKind(repo, 'demo_space');
      await repo.upsert('transaction', 'demo_space', 'own', { accountId: 'k-credit', date: localToday(), amountCents: 5_000, currency: 'EUR', merchant: 'Testbetaling', catId: 'loanRepayment', needsReview: 0, ...more });
    });
    cleanup();
    renderApp('/transactions/own');
    fireEvent.click(await screen.findByTestId('tx-detail-edit'));
    await waitFor(() => expect(screen.getByTestId('txform-account').textContent).toContain('k-credit'));
  };

  it('a repayment on a credit card is offered the accounts it can come from, and stays a repayment once one is picked', async () => {
    await openCardRow({});
    const filed = screen.getByTestId('txform-category').textContent;
    fireEvent.click(screen.getByTestId('txform-counter'));
    await waitFor(() => expect(offeredIn(document)).toEqual(['defaultacct_cash_demo_space', 'demo_main', 'demo_save', 'k-brokerage', 'k-cash', 'k-savings', 'out-checking']));
    fireEvent.click(screen.getByTestId('counter-pick-demo_main'));
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Demo Checking'));
    expect(screen.getByTestId('txform-category').textContent).toBe(filed);
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => expect(await db.transactions.get('own')).toMatchObject({ linkedAccountId: 'demo_main', catId: 'loanRepayment' }), { timeout: 5000 });
  }, 30_000);

  it('a stored pair the ask would no longer offer opens and saves as it is', async () => {
    await openCardRow({ linkedAccountId: 'k-loan' });
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('k-loan'));
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Another name' } });
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(async () => expect((await db.transactions.get('own'))?.merchant).toBe('Another name'), { timeout: 5000 });
    expect(await db.transactions.get('own')).toMatchObject({ linkedAccountId: 'k-loan', catId: 'loanRepayment', amountCents: 5_000 });
  }, 30_000);
});
