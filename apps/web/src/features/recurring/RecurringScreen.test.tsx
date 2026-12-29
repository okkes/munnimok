// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_TEST_SPACE, USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';
import { resetApiCapabilitiesCache } from '@/lib/api';
import { DEMO_SPACE_ID } from '@/db/seed';
import { clearRecurringView } from './recurringView';
import { AXIS_W } from '@/ui/charts/MultiLine';
import { daysFromToday } from './RecurringScreen';
import { currencyPatch, formFromRec, formFromSuggestion, formFromTx, notifyLabel } from './RecurringFormSheet';
import type { RecurringRow } from '@/db/types';
import type { RecurringSuggestion } from '@/domain/detectRecurring';
import { recurringPaymentStats } from './RecurringDetailScreen';
import { NO_RATE_BOOK } from '@/domain/spaceLens';
import type { RateBook } from '@/domain/fx';
import { interpolate, type TFunc } from '@/i18n';
import { en } from '@/i18n/en';
import { nl } from '@/i18n/nl';
import { tr } from '@/i18n/tr';
import { propagateRecurringCategory, reconcileRecurringLinks } from '@/application/recurring';
import { mintId } from '@/domain/feedIds';
import { seedEveryKind } from '@/test/ledgers';
import { HlcClock } from '@/sync/hlc';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { MunniDB, identityDbName } from '@/db/schema';

vi.mock('@/application/recurring', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/application/recurring')>();
  return { ...real, propagateRecurringCategory: vi.fn(real.propagateRecurringCategory) };
});

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthsAgo = (n: number, day = 7) => {
  const now = new Date();
  return iso(new Date(now.getFullYear(), now.getMonth() - n, day));
};

async function seedNetflixPattern(db: MunniDB, needsReview: 0 | 1 = 0) {
  const repo = new Repo(new DexieBackend(db), new HlcClock('seed-rec'), { trackOutbox: false });
  for (let i = 0; i < 4; i++) {
    await repo.upsert('transaction', DEMO_SPACE_ID, `nfx_${i}`, {
      accountId: 'demo_main',
      date: monthsAgo(i, Math.min(new Date().getDate(), 28)),
      amountCents: -1399,
      currency: 'EUR',
      merchant: 'NETFLIX.COM',
      catId: 'subs',
      needsReview,
    });
  }
}

// the fill pass writes munni's guess into a payment that waits for review, a recurring cost it fits included, whenever
// it gets there: held off where a test reads what is linked before the person applied
const holdFillPass = (): void => {
  vi.doMock('@/application/autoFill', async (original) => ({
    ...(await original<typeof import('@/application/autoFill')>()),
    autoFillSpaces: () => Promise.resolve(0),
  }));
};

describe('RecurringScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    clearRecurringView(); // #168 r5: the tab memory outlives renderApp by design
  });
  afterEach(() => {
    vi.doUnmock('@/application/autoFill');
  });

  it('a sustained price change badges the row and the detail while the cost’s own amount waits for it; taken over, the list lets go and the detail keeps the news (#682)', async () => {
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-price'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_price', {
      name: 'Streamo',
      kind: 'subscription',
      amountCents: 1399,
      every: 'month',
      dueDay: 7,
      active: 1,
    });
    for (let i = 0; i < 4; i++) {
      await repo.upsert('transaction', DEMO_SPACE_ID, `str_${i}`, {
        accountId: 'demo_main',
        date: monthsAgo(3 - i, Math.min(new Date().getDate(), 28)),
        amountCents: i < 2 ? -1399 : -1599,
        currency: 'EUR',
        merchant: 'STREAMO',
        catId: 'subs',
        needsReview: 0,
        recurringId: 'rec_price',
      });
    }
    first.unmount();

    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const badge = await screen.findByTestId('recurring-pricechange-rec_price', {}, { timeout: 5000 });
    expect(badge.textContent).toContain('2.00');
    expect(screen.getByTestId('recurring-year-total').textContent).toMatch(/year/);

    fireEvent.click(screen.getByTestId('recurring-row-rec_price'));
    const card = await screen.findByTestId('recdetail-pricechange', {}, { timeout: 5000 });
    expect(card.textContent).toContain('€13.99');
    expect(card.textContent).toContain('€15.99');
    expect(card.textContent).toContain('+€24.00');

    fireEvent.click(screen.getByTestId('recdetail-price-apply'));
    await waitFor(() => expect(screen.queryByTestId('recdetail-price-apply')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('recdetail-pricechange')).toBeTruthy();
    db.close();

    cleanup();
    renderApp('/recurring');
    await screen.findByTestId('recurring-row-rec_price', {}, { timeout: 5000 });
    expect(screen.queryByTestId('recurring-pricechange-rec_price')).toBeNull();
  }, 20_000);

  it('creates a recurring cost from the sheet and shows it with period stats', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Rent' } });
    fireEvent.click(screen.getByTestId('recform-kind-fixed'));
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '740' } });
    // every account of the space is in its currency: nothing to choose, the field names it
    expect(screen.queryByTestId('recform-currency')).toBeNull();
    expect(screen.getByTestId('currency-of-recform-amount').textContent).toBe('EUR');
    fireEvent.click(screen.getByTestId('recform-save'));

    await waitFor(() => expect(screen.getByText('Rent')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('recurring-summary').textContent).toMatch(/740/);
    expect(screen.getByText(/Fixed costs/)).toBeTruthy();
  }, 15_000);

  it('#274: a special category offers the counterparty pick; save persists it', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Pot money' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '100' } });
    expect(screen.queryByTestId('recform-counter')).toBeNull();
    fireEvent.click(screen.getByTestId('recform-cat'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    fireEvent.click(await screen.findByTestId('recform-counter'));
    fireEvent.click(await screen.findByTestId('recform-counter-acct-demo_save'));
    await waitFor(() => expect(screen.getByTestId('recform-counter').textContent).toContain('Demo Savings'));
    fireEvent.click(screen.getByTestId('recform-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const rec = (await db.recurrings.toArray()).find((r) => r.name === 'Pot money');
        expect(rec?.catId).toBe('savingDeposit');
        expect(rec?.linkedAccountId).toBe('demo_save');
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('#857: a recurring cost may name an account outside the space, marked as one', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await fromAnotherDevice('munni_demo', (repo) => seedEveryKind(repo, 'demo_space'));
    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Loan elsewhere' } });
    fireEvent.click(screen.getByTestId('recform-cat'));
    fireEvent.click(await screen.findByTestId('catpicker-loanRepayment'));
    fireEvent.click(await screen.findByTestId('recform-counter'));
    expect((await screen.findByTestId('recform-counter-outside-out-loan')).textContent).toBe('Not in this space');
    expect(screen.queryByTestId('recform-counter-outside-k-loan')).toBeNull();
    expect(screen.queryByTestId('recform-counter-acct-out-checking')).toBeNull();
    fireEvent.click(screen.getByTestId('recform-counter-acct-out-loan'));
    await waitFor(() => expect(screen.getByTestId('recform-counter').textContent).toContain('out-loan'));
  }, 15_000);

  it('#274: propagation carries the counterparty to linked rows — the manual pot leg mints', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const backend = new DexieBackend(db);
    const repo = new Repo(backend, new HlcClock('rec-counter'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-ct', {
      name: 'Pot topup', kind: 'subscription', amountCents: 10_000, every: 'month',
      dueDay: 1, active: 1, catId: 'savingDeposit', linkedAccountId: 'demo_save',
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'rt1', {
      accountId: 'demo_main', date: '2026-03-01', amountCents: -10_000, currency: 'EUR',
      merchant: 'Pot topup', catId: 'uncategorized', needsReview: 1, recurringId: 'rec-ct',
    });

    await propagateRecurringCategory(backend, repo, DEMO_SPACE_ID, 'rec-ct', 'savingDeposit', 'demo_save');

    await waitFor(async () => {
      const row = await db.transactions.get('rt1');
      expect(row?.catId).toBe('savingDeposit');
      expect(row?.linkedAccountId).toBe('demo_save');
      // the person edited the RECURRING, not this row: it keeps waiting in the review
      expect(row?.needsReview).toBe(1);
      // manual counterparty: the choke minted the pot's own leg
      const mirror = await db.transactions.get(mintId('rt1', 'demo_save'));
      expect(mirror?.accountId).toBe('demo_save');
      expect(mirror?.amountCents).toBe(10_000);
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('a plain monthly subscription says how many days are left, never the day number twice (user ss 2026-10-05)', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('rec-due'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-due', {
      name: 'Crunchyroll', kind: 'subscription', amountCents: 999, every: 'month', dueDay: 12, active: 1, catId: 'entertainment',
    });
    db.close();
    const row = await screen.findByTestId('recurring-row-rec-due', {}, { timeout: 5000 });
    await waitFor(() => expect(row.textContent).toMatch(/Due (today|tomorrow|in \d+ days)|Overdue by \d+ days/));
    expect(row.textContent).not.toContain('Due day');
    expect(row.textContent).toContain('next ');
  }, 15_000);

  it('daysFromToday counts calendar days, not clock hours', () => {
    const noon = new Date(2026, 9, 5, 12, 30);
    expect(daysFromToday('2026-10-05', noon)).toBe(0);
    expect(daysFromToday('2026-10-06', noon)).toBe(1);
    expect(daysFromToday('2026-11-04', noon)).toBe(30);
    expect(daysFromToday('2026-10-01', noon)).toBe(-4);
  });

  it('the reminder reads one day in the singular and more days in the plural, in every language', () => {
    for (const [dict, one, three] of [
      [en, '1 day before', '3 days before'],
      [nl, '1 dag vooraf', '3 dagen vooraf'],
      [tr, '1 gün önce', '3 gün önce'],
    ] as const) {
      const t: TFunc = (key, vars) => interpolate((dict as Partial<Record<keyof typeof en, string>>)[key] ?? en[key], vars);
      expect(notifyLabel(1, t)).toBe(one);
      expect(notifyLabel(3, t)).toBe(three);
    }
  });

  it('the detail figures count only the part of a split payment that belongs to the cost', () => {
    const row = (id: string, date: string, amountCents: number, extra: object = {}) => ({
      id, date, amountCents, currency: 'EUR', catId: 'x', txType: 'expense' as const, eventId: undefined, linkedAccountId: undefined, transferPeerId: undefined, cats: undefined, splits: undefined, recurringId: undefined as string | undefined, ...extra,
    });
    const stats = recurringPaymentStats(
      [
        row('whole', '2026-03-01', -2000, { recurringId: 'rec_a' }),
        row('split', '2026-04-01', -12000, { splits: [{ catId: 'groceries', amountCents: 11000 }, { catId: 'subs', amountCents: 1000, recurringId: 'rec_a' }] }),
        row('lastYear', '2025-05-01', -3000, { recurringId: 'rec_a' }),
      ],
      'rec_a',
      '2026',
      { currency: 'EUR', book: NO_RATE_BOOK },
    );
    expect(stats).toEqual({ yearCents: 3000, count: 3, avgCents: 2000, estimated: false, notCounted: 0 });
  });

  it('the detail figures of a dollar cost are in dollars: a euro payment counts converted at its date, or not at all without a rate', () => {
    const row = (id: string, date: string, amountCents: number, currency: string) => ({
      id, date, amountCents, currency, catId: 'x', txType: 'expense' as const, eventId: undefined, linkedAccountId: undefined, transferPeerId: undefined, cats: undefined, splits: undefined, recurringId: 'rec_usd',
    });
    const payments = [row('a', '2026-03-09', -999, 'USD'), row('b', '2026-04-09', -800, 'EUR')];
    const dollarsPerEuro: RateBook = { between: (from, to, on) => (from === 'EUR' && to === 'USD' ? { rate: 1.25, on, source: 'ECB' } : null) };
    expect(recurringPaymentStats(payments, 'rec_usd', '2026', { currency: 'USD', book: dollarsPerEuro })).toEqual({
      yearCents: 1999, count: 2, avgCents: 1000, estimated: true, notCounted: 0,
    });
    expect(recurringPaymentStats(payments, 'rec_usd', '2026', { currency: 'USD', book: NO_RATE_BOOK })).toEqual({
      yearCents: 999, count: 2, avgCents: 999, estimated: false, notCounted: 1,
    });
  });

  it('a space with a dollar account offers the cost’s currency beside its amount, and the cost is kept in the one picked', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-usd-form'), { trackOutbox: false });
    await repo.upsert('account', DEMO_SPACE_ID, 'usd_card', { name: 'Dollar card', type: 'checking', source: 'camt053', currency: 'USD', balanceCents: 50_000 });

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Streambox' } });
    fireEvent.click(await screen.findByTestId('recform-currency-USD', {}, { timeout: 5000 }));
    expect(screen.getByTestId('recform-currency-EUR').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('currency-of-recform-amount').textContent).toBe('USD');
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '9.99' } });
    fireEvent.click(screen.getByTestId('recform-save'));
    await waitFor(async () => expect((await db.recurrings.toArray()).find((r) => r.name === 'Streambox')).toMatchObject({ amountCents: 999, currency: 'USD' }), { timeout: 5000 });
    db.close();
  }, 20_000);

  it('a dollar cost’s page shows it in dollars, and a payment it has no rate for is named as not counted', async () => {
    holdFillPass();
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-usd-detail'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_usd', { name: 'Streambox', kind: 'subscription', amountCents: 999, currency: 'USD', every: 'month', dueDay: 9, active: 1 });
    const year = String(new Date().getFullYear());
    await repo.upsert('transaction', DEMO_SPACE_ID, 'sbx_usd', { accountId: 'demo_main', date: `${year}-01-09`, amountCents: -999, currency: 'USD', merchant: 'STREAMBOX', recurringId: 'rec_usd', needsReview: 0 });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'sbx_eur', { accountId: 'demo_main', date: `${year}-01-10`, amountCents: -800, currency: 'EUR', merchant: 'STREAMBOX', recurringId: 'rec_usd', needsReview: 0 });
    cleanup();
    renderApp('/recurring/rec_usd');
    await waitFor(() => expect(screen.getByTestId('recdetail-not-counted').textContent).toBe('1 amount without an exchange rate is not counted'));
    expect(screen.getByTestId('recdetail-amount').textContent).toBe('$9.99');
    expect(screen.getByTestId('recdetail-stats').textContent).toContain('$9.99');
    expect(screen.getByTestId('recdetail-stats').textContent).not.toContain('€');
    db.close();
  }, 20_000);

  it('a dollar cost shows in dollars and counts in the totals at the newest rate, marked ≈; one with no rate stays out and is named', async () => {
    holdFillPass();
    const { localToday } = await import('@/application/recurring');
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-usd-list'), { trackOutbox: false });
    const dueDay = Math.min(new Date().getDate(), 28);
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_usd', { name: 'Streambox', kind: 'subscription', amountCents: 999, currency: 'USD', every: 'month', dueDay, active: 1 });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_chf', { name: 'Bergbahn', kind: 'subscription', amountCents: 5_000, currency: 'CHF', every: 'month', dueDay, active: 1 });
    await repo.store.metaPut('fxRates', { v: 2, fixings: { [localToday()]: { USD: '1.25' } }, asked: {} });
    cleanup();
    renderApp('/recurring');
    await waitFor(() => expect(screen.getByTestId('recurring-not-counted').textContent).toBe('1 amount without an exchange rate is not counted'));
    expect(screen.getByTestId('recurring-row-rec_usd').textContent).toContain('$9.99');
    expect(screen.getByTestId('recurring-row-rec_chf').textContent).toContain('CHF');
    expect(screen.getByTestId('recurring-summary').textContent).toContain('≈ €');
    expect(screen.getByTestId('recurring-year-total').textContent).toContain('≈ €');
    db.close();
  }, 20_000);

  it('an amount of nothing is refused with the reason, where Save used to do nothing', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Free Trial' } });

    const amount = screen.getByTestId('recform-amount');
    fireEvent.click(screen.getByTestId('recform-save'));
    expect((await screen.findByTestId('recform-save-blocker')).textContent).toBe('Enter an amount first');
    for (const typed of ['0', '0,00']) {
      fireEvent.change(amount, { target: { value: typed } });
      expect((await screen.findByTestId('recform-save-blocker')).textContent).toBe('Enter an amount above zero');
      expect(amount.getAttribute('aria-invalid')).toBe('true');
    }
    // a mark alone is said by the field, and by nothing else
    fireEvent.change(amount, { target: { value: ',' } });
    expect((await screen.findByTestId('unreadable-recform-amount')).textContent).toBe("This can't be read as an amount.");
    expect(screen.queryByTestId('recform-save-blocker')).toBeNull();
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '0,01' } });
    await waitFor(() => expect(screen.queryByTestId('recform-save-blocker')).toBeNull());
  }, 15_000);

  it('a cost the device cannot store stays in its form with what was typed, which says so; the next press stores it', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Sail Club' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '25' } });
    const mend = refuseWrites('recurring');
    fireEvent.click(screen.getByTestId('recform-save'));
    expect((await screen.findByTestId('recform-save-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('recform-name') as HTMLInputElement).value).toBe('Sail Club');
    await mend();
    fireEvent.click(screen.getByTestId('recform-save'));
    await waitFor(() => expect(screen.queryByTestId('recform-save-failed')).toBeNull());
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect(await db.recurrings.filter((row) => row.name === 'Sail Club').count()).toBe(1));
    db.close();
  }, 15_000);

  it('Add tapped twice writes the cost once', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Double Tap Gym' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '25' } });
    const add = screen.getByTestId('recform-save');
    // the sheet stays up until the write is through: a second tap lands on the same button
    fireEvent.click(add);
    fireEvent.click(add);

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const written = await waitFor(async () => {
      const rows = (await db.recurrings.toArray()).filter((row) => row.name === 'Double Tap Gym');
      expect(rows.length).toBeGreaterThan(0);
      return rows;
    }, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('recform-save')).toBeNull(), { timeout: 5000 });
    expect(written).toHaveLength(1);
    expect((await db.recurrings.toArray()).filter((row) => row.name === 'Double Tap Gym')).toHaveLength(1);
    db.close();
  }, 15_000);

  it('luxury subscriptions show the badge and the luxury line', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Spotify' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '9.99' } });
    fireEvent.click(screen.getByTestId('recform-luxury'));
    fireEvent.click(screen.getByTestId('recform-save'));

    await waitFor(() => expect(screen.getByText('Spotify')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId('recurring-luxury-line')).toBeTruthy();
  }, 15_000);

  it('fixed costs hide the luxury flag — and picking fixed clears a set one', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Rent 332' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '740' } });
    fireEvent.click(screen.getByTestId('recform-luxury'));
    await waitFor(() => expect(screen.getByTestId('recform-luxury').getAttribute('aria-pressed')).toBe('true'));

    fireEvent.click(screen.getByTestId('recform-kind-fixed'));
    await waitFor(() => expect(screen.queryByTestId('recform-luxury')).toBeNull());

    fireEvent.click(screen.getByTestId('recform-kind-subscription'));
    await waitFor(() => expect(screen.getByTestId('recform-luxury').getAttribute('aria-pressed')).toBe('false'));

    fireEvent.click(screen.getByTestId('recform-luxury'));
    fireEvent.click(screen.getByTestId('recform-kind-fixed'));
    fireEvent.click(screen.getByTestId('recform-save'));
    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const rec = (await db.recurrings.toArray()).find((r) => r.name === 'Rent 332');
        expect(rec?.kind).toBe('fixed');
        expect(rec?.luxury).toBe(0);
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('detects a monthly pattern; the inbox shows its evidence; dismissing removes it for good', async () => {
    const db = new MunniDB('munni_demo');
    // the demo seed only runs once — let the app create it first
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await seedNetflixPattern(db);

    fireEvent.click(await screen.findByTestId('recurring-suggestions-banner', {}, { timeout: 5000 }));
    await screen.findByTestId('screen-recurring-suggestions');
    const card = await screen.findByTestId('recsuggest-card-netflix com');
    expect(card.textContent).toContain('NETFLIX.COM');
    // the card can stand before the last seeded payment has reached it
    await waitFor(() => expect(screen.getByTestId('recsuggest-card-netflix com').querySelectorAll('[data-testid^="recsuggest-tx-"]')).toHaveLength(4));

    fireEvent.click(screen.getByTestId('recurring-dismiss-netflix com'));
    // the demo data may yield suggestions of its own — only Netflix must go
    await waitFor(() => expect(screen.queryByTestId('recurring-dismiss-netflix com')).toBeNull(), { timeout: 5000 });
    expect(await db.recurringDismissals.count()).toBe(1);
    db.close();
  }, 15_000);

  it('detection reads PAST the space start date — pre-start charges are the evidence', async () => {
    const db = new MunniDB('munni_demo');
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-gate'), { trackOutbox: false });
    // charges ride TODAY's day-of-month: a fixed day-1 cadence went 15+ days overdue mid-month
    // and detection dropped it as lapsed
    await repo.upsert('space', DEMO_SPACE_ID, DEMO_SPACE_ID, { historyStartDate: monthsAgo(0, 1) });
    for (let i = 1; i <= 4; i++) {
      await repo.upsert('transaction', DEMO_SPACE_ID, `gym_${i}`, {
        accountId: 'demo_main',
        date: monthsAgo(i, Math.min(new Date().getDate(), 28)),
        amountCents: -2999,
        currency: 'EUR',
        merchant: 'BASIC-FIT',
        catId: 'subs',
        needsReview: 0,
      });
    }
    fireEvent.click(await screen.findByTestId('recurring-suggestions-banner', {}, { timeout: 5000 }));
    await screen.findByTestId('screen-recurring-suggestions');
    const card = await screen.findByTestId('recsuggest-card-basic fit', {}, { timeout: 5000 });
    expect(card.querySelectorAll('[data-testid^="recsuggest-tx-"]').length).toBeGreaterThanOrEqual(3);
    db.close();
  }, 15_000);

  it('the brand picker offers vendored icons and picking stores the logo', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).includes('brands/index.json')
        ? new Response(JSON.stringify([{ slug: 'netflix', title: 'Netflix' }]), { status: 200 })
        : new Response('', { status: 404 }),
    );
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Netflix' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '13.99' } });
    fireEvent.click(screen.getByTestId('recform-logo-open'));
    const search = (await screen.findByTestId('brandpicker-search')) as HTMLInputElement;
    expect(search.value).toBe('Netflix');
    fireEvent.click(await screen.findByTestId('brandpicker-netflix'));
    expect(screen.getByTestId('recform-logo-open').textContent).toContain('Brand logo');
    fireEvent.click(screen.getByTestId('recform-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const rec = (await db.recurrings.toArray()).find((r) => r.name === 'Netflix');
        expect(rec?.logo).toBe('brands/netflix.svg');
      },
      { timeout: 5000 },
    );
    db.close();
    fetchMock.mockRestore();
  }, 15_000);

  it('#520: the face picker offers the whole icon font — a picked icon is the cost\'s own and outlives a kind change', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Barberbrothers' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '27' } });
    expect(screen.getByTestId('recform-face').textContent).toBe('Default icon');
    fireEvent.click(screen.getByTestId('recform-logo-open'));
    await screen.findByTestId('brandpicker-search');
    fireEvent.click(screen.getByTestId('brandpicker-tab-icon'));
    fireEvent.change(await screen.findByTestId('brandpicker-icon-search'), { target: { value: 'content cut' } });
    fireEvent.click(await screen.findByTestId('brandpicker-icon-content-cut'));
    expect(screen.getByTestId('recform-face').textContent).toBe('Your own icon');
    fireEvent.click(screen.getByTestId('recform-kind-fixed'));
    fireEvent.click(screen.getByTestId('recform-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const rec = (await db.recurrings.toArray()).find((r) => r.name === 'Barberbrothers');
        expect(rec).toMatchObject({ icon: 'content-cut', logo: '', kind: 'fixed' });
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('accepting a suggestion prefills the sheet, links past payments as reviewed, detail lists them', async () => {
    holdFillPass();
    const db = new MunniDB('munni_demo');
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    // still waiting in the review, already under the category the cost will have
    await seedNetflixPattern(db, 1);

    fireEvent.click(await screen.findByTestId('recurring-suggestions-banner', {}, { timeout: 5000 }));
    await screen.findByTestId('screen-recurring-suggestions');
    fireEvent.click(await screen.findByTestId('recurring-accept-netflix com'));
    const name = (await screen.findByTestId('recform-name')) as HTMLInputElement;
    expect(name.value).toBe('NETFLIX.COM');
    expect((screen.getByTestId('recform-amount') as HTMLInputElement).value).toBe('13.99');

    fireEvent.click(screen.getByTestId('recform-save'));
    await screen.findByTestId('recmatch-list', {}, { timeout: 5000 });
    await waitFor(() => {
      const checked = document.querySelectorAll('[data-testid^="recmatch-pick-"]:checked');
      expect(checked).toHaveLength(4);
    });
    expect(await db.transactions.filter((t) => !!t.recurringId).count()).toBe(0);
    // the button counts what is ticked, and one payment reads as one
    expect(screen.getByTestId('recmatch-apply').textContent).toBe('Link 4 payments');
    const others = [...screen.getByTestId('recmatch-list').querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].slice(1);
    for (const pick of others) fireEvent.click(pick);
    expect(screen.getByTestId('recmatch-apply').textContent).toBe('Link 1 payment');
    for (const pick of others) fireEvent.click(pick);
    fireEvent.click(screen.getByTestId('recmatch-apply'));
    await waitFor(
      async () => {
        const linked = await db.transactions.filter((t) => !!t.recurringId).count();
        expect(linked).toBe(4);
        // #784: picked for the cost by the person, so no longer waiting in the review
        expect(await db.transactions.filter((t) => !!t.recurringId && t.needsReview === 0).count()).toBe(4);
      },
      { timeout: 5000 },
    );
    first.unmount();

    const rec = (await db.recurrings.toArray()).find((r) => r.name === 'NETFLIX.COM')!;
    // a cost in the space's own currency is stored as every cost was before it could name one
    expect(rec.currency).toBeUndefined();
    renderApp(`/recurring/${rec.id}`);
    await screen.findByTestId('screen-recurring-detail');
    const payments = await screen.findByTestId('recdetail-payments', {}, { timeout: 5000 });
    await waitFor(() => expect(payments.querySelectorAll('[data-testid^="tx-row-"]')).toHaveLength(4));
    expect(screen.getByTestId('recdetail-stats').textContent).toContain('Per year');
    db.close();
  }, 20_000);

  it('a cost found in dollar payments in a euro space is kept in dollars and its form says so', async () => {
    holdFillPass();
    const db = new MunniDB('munni_demo');
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-usd'), { trackOutbox: false });
    await repo.upsert('account', DEMO_SPACE_ID, 'usd_card', { name: 'Dollar card', type: 'checking', source: 'camt053', currency: 'USD', balanceCents: 50_000 });
    for (let i = 0; i < 4; i++) {
      await repo.upsert('transaction', DEMO_SPACE_ID, `sbx_${i}`, {
        accountId: 'usd_card',
        date: monthsAgo(i, Math.min(new Date().getDate(), 28)),
        amountCents: -999,
        currency: 'USD',
        merchant: 'STREAMBOX',
        needsReview: 0,
      });
    }

    fireEvent.click(await screen.findByTestId('recurring-suggestions-banner', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('recurring-accept-streambox'));
    await screen.findByTestId('recform-name');
    expect((screen.getByTestId('recform-amount') as HTMLInputElement).value).toBe('9.99');
    expect(screen.getByTestId('currency-of-recform-amount').textContent).toBe('USD');
    fireEvent.click(screen.getByTestId('recform-save'));
    await screen.findByTestId('recmatch-list', {}, { timeout: 5000 });
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="recmatch-pick-"]:checked')).toHaveLength(4));
    const rec = (await db.recurrings.toArray()).find((r) => r.name === 'STREAMBOX')!;
    expect(rec).toMatchObject({ amountCents: 999, currency: 'USD' });
    db.close();
  }, 20_000);

  it('the picked payments are put under the cost together or not at all', async () => {
    holdFillPass();
    const db = new MunniDB('munni_demo');
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await seedNetflixPattern(db, 1);
    fireEvent.click(await screen.findByTestId('recurring-suggestions-banner', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('recurring-accept-netflix com'));
    fireEvent.click(await screen.findByTestId('recform-save'));
    await screen.findByTestId('recmatch-list', {}, { timeout: 5000 });
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="recmatch-pick-"]:checked')).toHaveLength(4));

    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'nfx_2') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click(screen.getByTestId('recmatch-apply'));
      await waitFor(() => expect(refused).toBe(1), { timeout: 5000 });
      // a write of its own takes its turn after the sheet's
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    expect(await db.transactions.filter((t) => !!t.recurringId).count()).toBe(0);
    expect(await db.transactions.filter((t) => t.id.startsWith('nfx_') && t.needsReview === 1).count()).toBe(4);
    // said where the person tapped; a second try puts all four under the cost and the line goes
    expect((await screen.findByTestId('recmatch-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    fireEvent.click(screen.getByTestId('recmatch-apply'));
    await waitFor(async () => expect(await db.transactions.filter((t) => !!t.recurringId).count()).toBe(4), { timeout: 5000 });
    expect(screen.queryByTestId('recmatch-failed')).toBeNull();
    db.close();
  }, 20_000);

  it('a counter pick on the match sheet that does not save says so on the queue, which stays on its payment', async () => {
    holdFillPass();
    const db = new MunniDB('munni_demo');
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const seedRepo = new Repo(new DexieBackend(db), new HlcClock('seed-pot'), { trackOutbox: false });
    // a pot at a bank: its side of a payment is a row the bank brings, so each payment picks its own
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'pot_bank', {
      name: 'Bank Pot', type: 'savings', source: 'connector', currency: 'EUR', balanceCents: 10_000, openingCents: 10_000,
    });
    await seedNetflixPattern(db, 1);
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'pot_0', {
      accountId: 'pot_bank', date: monthsAgo(0, Math.min(new Date().getDate(), 28)), amountCents: 1399, currency: 'EUR',
      merchant: 'Pot side', catId: 'uncategorized', needsReview: 0,
    });

    fireEvent.click(await screen.findByTestId('recurring-suggestions-banner', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('recurring-accept-netflix com'));
    fireEvent.click(await screen.findByTestId('recform-cat'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    fireEvent.click(await screen.findByTestId('recform-counter'));
    fireEvent.click(await screen.findByTestId('recform-counter-acct-pot_bank'));
    await waitFor(() => expect(screen.getByTestId('recform-counter').textContent).toContain('Bank Pot'));
    fireEvent.click(screen.getByTestId('recform-save'));
    await screen.findByTestId('recmatch-list', {}, { timeout: 5000 });
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="recmatch-pick-"]:checked')).toHaveLength(4));
    // the whole row picks, not the box alone
    const row = within(screen.getByTestId('recmatch-list')).getByTestId('tx-row-nfx_1');
    fireEvent.click(row);
    await waitFor(() => expect((screen.getByTestId('recmatch-pick-nfx_1') as HTMLInputElement).checked).toBe(false));
    fireEvent.click(row);
    await waitFor(() => expect((screen.getByTestId('recmatch-pick-nfx_1') as HTMLInputElement).checked).toBe(true));
    for (const id of ['nfx_1', 'nfx_2', 'nfx_3']) fireEvent.click(screen.getByTestId(`recmatch-pick-${id}`));
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="recmatch-pick-"]:checked')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('recmatch-apply'));
    expect((await screen.findByTestId('counter-queue-context', {}, { timeout: 8000 })).textContent).toContain('1/1');

    const failing = vi.spyOn(Repo.prototype, 'atomic').mockRejectedValueOnce(new Error('the store refused the write'));
    try {
      fireEvent.click((await screen.findByTestId('counter-dup-pot_0')).querySelector('button')!);
      expect((await screen.findByTestId('counter-queue-failed')).textContent).toContain('Not saved');
    } finally {
      failing.mockRestore();
    }
    expect(screen.getByTestId('counter-queue-context').textContent).toContain('1/1');
    expect((await db.transactions.get('nfx_0'))?.transferPeerId ?? null).toBeNull();

    fireEvent.click((await screen.findByTestId('counter-dup-pot_0')).querySelector('button')!);
    await waitFor(async () => expect((await db.transactions.get('nfx_0'))?.transferPeerId).toBe('pot_0'), { timeout: 8000 });
    expect((await db.transactions.get('pot_0'))?.transferPeerId).toBe('nfx_0');
    db.close();
  }, 30_000);

  it('a steady loan-shaped pattern (DUO) is offered on the debts screen and tracks in place, prefilled', async () => {
    const db = new MunniDB('munni_demo');
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-duo'), { trackOutbox: false });
    for (let i = 0; i < 4; i++) {
      await repo.upsert('transaction', DEMO_SPACE_ID, `duo_${i}`, {
        accountId: 'demo_main', date: monthsAgo(i, Math.min(new Date().getDate(), 28)),
        amountCents: -10_400, currency: 'EUR', merchant: 'Dienst Uitvoering Onderwijs',
        catId: 'extraOther', needsReview: 0,
      });
    }

    const key = 'dienst uitvoering onderwijs';
    await screen.findByTestId(`debts-suggestion-${key}`, {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId(`debts-loan-track-${key}`));
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    await waitFor(() => expect((screen.getByTestId('chooser-acctform-name') as HTMLInputElement).value).toBe('Dienst Uitvoering Onderwijs'));
    expect((screen.getByTestId('chooser-acctform-payment') as HTMLInputElement).value).toBe('104.00');
    expect((screen.getByTestId('chooser-acctform-payday') as HTMLInputElement).value).toBe(String(Math.min(new Date().getDate(), 28)));
    expect(screen.getByTestId('screen-debts')).toBeTruthy();
    db.close();
  }, 20_000);

  it('#192 r2: dismissing a loan suggestion on the debts screen retires it for good', async () => {
    const db = new MunniDB('munni_demo');
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-duo2'), { trackOutbox: false });
    for (let i = 0; i < 4; i++) {
      await repo.upsert('transaction', DEMO_SPACE_ID, `duo_${i}`, {
        accountId: 'demo_main', date: monthsAgo(i, Math.min(new Date().getDate(), 28)),
        amountCents: -10_400, currency: 'EUR', merchant: 'Dienst Uitvoering Onderwijs',
        catId: 'extraOther', needsReview: 0,
      });
    }
    const key = 'dienst uitvoering onderwijs';
    await screen.findByTestId(`debts-suggestion-${key}`, {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId(`debts-loan-dismiss-${key}`));
    await waitFor(() => expect(screen.queryByTestId(`debts-suggestion-${key}`)).toBeNull());
    expect(await db.recurringDismissals.count()).toBe(1);
    db.close();
  }, 20_000);
});

describe('RecurringScreen editing (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    clearRecurringView(); // #168 r5: the tab memory outlives renderApp by design
  });

  it('a cost whose payments could not take its new category stays open and says so; Save tries them again', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Gym' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('recform-save'));
    const row = await screen.findByText('Gym', {}, { timeout: 5000 });

    fireEvent.click(row.closest('button')!);
    fireEvent.click(await screen.findByTestId('recdetail-edit'));
    fireEvent.click(await screen.findByTestId('recform-cat'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await waitFor(() => expect(screen.getByTestId('recform-counter')).toBeTruthy());
    const refile = vi.mocked(propagateRecurringCategory);
    refile.mockClear();
    refile.mockRejectedValueOnce(new Error('store busy'));
    fireEvent.click(screen.getByTestId('recform-save'));

    const note = await screen.findByTestId('recform-refile-failed', {}, { timeout: 5000 });
    expect(note.textContent).toContain('could not be moved');
    fireEvent.click(screen.getByTestId('recform-save'));
    await waitFor(() => expect(screen.queryByTestId('recform-save')).toBeNull(), { timeout: 5000 });
    expect(refile).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('a new category reaches every payment of the cost or none of them', async () => {
    const db = new MunniDB('munni_demo');
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-refile'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-refile', {
      name: 'Reading club', kind: 'subscription', amountCents: 1_500, every: 'month', everyN: 1, dueDay: 3, active: 1, catId: 'subs',
    });
    for (const id of ['refile-a', 'refile-b']) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main', date: id === 'refile-a' ? monthsAgo(1, 3) : monthsAgo(2, 3), amountCents: -1_500, currency: 'EUR',
        merchant: 'Reading club', catId: 'subs', needsReview: 0, recurringId: 'rec-refile',
      });
    }
    cleanup();
    renderApp('/recurring/rec-refile');
    fireEvent.click(await screen.findByTestId('recdetail-edit', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('recform-cat'));
    fireEvent.click(await screen.findByTestId('catpicker-restaurants'));

    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[2] !== 'refile-b') return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click(screen.getByTestId('recform-save'));
      await waitFor(() => expect(refused).toBe(1), { timeout: 5000 });
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    expect((await db.transactions.get('refile-a'))?.catId).toBe('subs');
    expect((await db.transactions.get('refile-b'))?.catId).toBe('subs');
    await screen.findByTestId('recform-refile-failed');
    fireEvent.click(screen.getByTestId('recform-save'));
    await waitFor(async () => {
      expect((await db.transactions.get('refile-a'))?.catId).toBe('restaurants');
      expect((await db.transactions.get('refile-b'))?.catId).toBe('restaurants');
    }, { timeout: 5000 });
    db.close();
  }, 20_000);

  it('year view multiplies, editing toggles active, delete needs a second tap', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Gym' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('recform-notify-7'));
    fireEvent.click(screen.getByTestId('recform-save'));
    const row = await screen.findByText('Gym', {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('recurring-view-year'));
    await waitFor(() => expect(screen.getByTestId('recurring-summary').textContent).toMatch(/300/));
    fireEvent.click(screen.getByTestId('recurring-view-next'));
    await waitFor(() => expect(screen.getByTestId('recurring-summary').textContent).toMatch(/25/));
    fireEvent.click(screen.getByTestId('recurring-view-period'));

    fireEvent.click(row.closest('button')!);
    fireEvent.click(await screen.findByTestId('recdetail-edit'));
    fireEvent.click(await screen.findByTestId('recform-active'));
    fireEvent.click(screen.getByTestId('recform-save'));
    await screen.findByTestId('recdetail-inactive', {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('recdetail-edit'));
    fireEvent.click(await screen.findByTestId('recform-delete'));
    fireEvent.click(screen.getByTestId('recform-delete'));
    await screen.findByTestId('screen-recurring', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByText('Gym')).toBeNull(), { timeout: 5000 });
  }, 15_000);

  it('#167/#168 r2: future ranges show only the total; the year chart splits at now and dots open their month', async () => {
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-167'), { trackOutbox: false });
    const day = Math.min(new Date().getDate(), 28);
    // the chart marker means the SPACE'S START month: pinned to January so it lands on a fixed index
    await repo.upsert('space', DEMO_SPACE_ID, DEMO_SPACE_ID, { historyStartDate: `${new Date().getFullYear()}-01-01` });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_167', {
      name: 'Gym 167',
      kind: 'fixed',
      amountCents: 2_500,
      every: 'month',
      dueDay: day,
      active: 1,
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pay_167', {
      accountId: 'demo_main',
      date: monthsAgo(0, day),
      amountCents: -2_500,
      currency: 'EUR',
      merchant: 'GYM 167',
      catId: 'subs',
      needsReview: 0,
      recurringId: 'rec_167',
    });
    db.close();
    first.unmount();
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await screen.findByText('Gym 167', {}, { timeout: 5000 });

    expect(screen.getByTestId('recurring-summary').textContent).toContain('Paid');
    expect(screen.queryByTestId('recurring-chart')).toBeNull();

    fireEvent.click(screen.getByTestId('recurring-view-next'));
    await screen.findByTestId('recurring-summary-future');
    expect(screen.getByTestId('recurring-summary').textContent).not.toContain('Paid');

    fireEvent.click(screen.getByTestId('recurring-view-year'));
    const svg = await screen.findByTestId('recurring-chart');
    expect(screen.queryByTestId('recurring-chart-est')).toBeNull();
    expect(screen.queryByTestId('recurring-chart-act')).toBeNull();
    const marker = await screen.findByTestId('recurring-chart-start');
    // the first month stands at the left edge of the plot, right of the value scale's gutter (#500)
    expect(marker.getAttribute('x1')).toBe(String(AXIS_W));
    expect(screen.getByTestId('recurring-chart-scale').textContent).toMatch(/€/);
    expect(screen.queryByTestId('recurring-chart-now')).toBeNull();
    const paths = [...svg.querySelectorAll('path')];
    // in Jan/Dec one line is a single point (a lone dot, no path)
    expect(paths.length).toBeGreaterThanOrEqual(1);
    for (const path of paths) expect(path.getAttribute('d')).toContain('C');

    const nowIdx = new Date().getMonth();
    expect(svg.querySelectorAll('[data-testid^="recurring-chart-dot-0-"]')).toHaveLength(11 - nowIdx);
    expect(svg.querySelectorAll('[data-testid^="recurring-chart-dot-1-"]')).toHaveLength(nowIdx + 1);
    expect(screen.queryByTestId(`recurring-chart-dot-0-${nowIdx}`)).toBeNull();
    expect(screen.getByTestId(`recurring-chart-dot-1-${nowIdx}`)).toBeTruthy();
    if (nowIdx > 0) expect(screen.queryByTestId('recurring-chart-dot-0-0')).toBeNull();
    if (nowIdx < 11) expect(screen.queryByTestId('recurring-chart-dot-1-11')).toBeNull();

    fireEvent.click(screen.getByTestId(`recurring-chart-dot-1-${nowIdx}`));
    const value = await screen.findByTestId('recurring-chart-value');
    expect(value.textContent).toMatch(/€[1-9]/);
    fireEvent.click(screen.getByTestId(`recurring-chart-dot-1-${nowIdx}`));
    await waitFor(() => expect(screen.queryByTestId('recurring-chart-value')).toBeNull());
    fireEvent.click(screen.getByTestId(`recurring-chart-dot-1-${nowIdx}`));
    const paidDoor = await screen.findByTestId('recurring-chart-txs');
    expect(paidDoor.textContent).toContain('Show transactions');
    fireEvent.click(paidDoor);
    await screen.findByTestId('recurring-period-sheet');
    const txRow = await screen.findByTestId('recurring-period-tx-pay_167');
    expect(txRow.querySelector('[data-testid="tx-row-pay_167"]')).toBeTruthy();
    expect(txRow.textContent).toMatch(/€[1-9]/);

    fireEvent.click(screen.getByTestId('recurring-view-nextyear'));
    await screen.findByTestId('recurring-summary-future');
    const svg2 = await screen.findByTestId('recurring-chart');
    await waitFor(() => expect(screen.queryByTestId('recurring-chart-start')).toBeNull());
    expect(svg2.querySelectorAll('[data-testid^="recurring-chart-dot-0-"]')).toHaveLength(12);
    expect(svg2.querySelectorAll('[data-testid^="recurring-chart-dot-1-"]')).toHaveLength(0);

    fireEvent.click(screen.getByTestId('recurring-chart-dot-0-5'));
    const estDoor = await screen.findByTestId('recurring-chart-txs');
    expect(estDoor.textContent).toContain('Show recurring costs');
    fireEvent.click(estDoor);
    const expRow = await screen.findByTestId('recurring-period-exp-rec_167');
    expect(expRow.textContent).toMatch(/€[1-9]/);
  }, 20_000);

  it('#168 r2: a period with nothing expected or linked says so in the sheet', async () => {
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-168b'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_168y', {
      name: 'Insurance 168',
      kind: 'fixed',
      amountCents: 9_900,
      every: 'year',
      dueDay: 15,
      dueMonth: 1,
      active: 1,
    });
    db.close();
    first.unmount();
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await waitFor(() => expect(screen.getByTestId('recurring-year-total').textContent).toMatch(/99/), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('recurring-view-nextyear'));
    const svg = await screen.findByTestId('recurring-chart');
    expect(svg.querySelectorAll('[data-testid^="recurring-chart-dot-0-"]')).toHaveLength(12);
    expect(screen.queryByTestId('recurring-chart-start')).toBeNull();

    fireEvent.click(screen.getByTestId('recurring-chart-dot-0-0'));
    const value = await screen.findByTestId('recurring-chart-value');
    expect(value.textContent).toMatch(/€[1-9]/);
    fireEvent.click(screen.getByTestId('recurring-chart-txs'));
    const expRow = await screen.findByTestId('recurring-period-exp-rec_168y');
    expect(expRow.tagName).toBe('BUTTON');
    expect(expRow.querySelector('.mdi')).toBeTruthy();

    fireEvent.click(screen.getByTestId('recurring-chart-dot-0-5'));
    fireEvent.click(await screen.findByTestId('recurring-chart-txs'));
    await screen.findByTestId('recurring-period-empty');
    expect(screen.queryByTestId('recurring-period-exp-rec_168y')).toBeNull();

    fireEvent.click(screen.getByTestId('recurring-chart-dot-0-0'));
    fireEvent.click(await screen.findByTestId('recurring-chart-txs'));
    fireEvent.click(await screen.findByTestId('recurring-period-exp-rec_168y'));
    await screen.findByTestId('screen-recurring-detail', {}, { timeout: 5000 });
  }, 15_000);

  it('#168 r5: a period row travels STRAIGHT to the transaction (chevron on); the tab survives the detour', async () => {
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-168r5'), { trackOutbox: false });
    const day = Math.min(new Date().getDate(), 28);
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_r5', {
      name: 'Gym r5',
      kind: 'fixed',
      amountCents: 2_500,
      every: 'month',
      dueDay: day,
      active: 1,
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pay_r5', {
      accountId: 'demo_main',
      date: monthsAgo(0, day),
      amountCents: -2_500,
      currency: 'EUR',
      merchant: 'GYM R5',
      catId: 'subs',
      needsReview: 0,
      recurringId: 'rec_r5',
    });
    db.close();
    first.unmount();
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    await screen.findByText('Gym r5', {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('recurring-view-year'));
    const nowIdx = new Date().getMonth();
    fireEvent.click(await screen.findByTestId(`recurring-chart-dot-1-${nowIdx}`));
    fireEvent.click(await screen.findByTestId('recurring-chart-txs'));
    const wrapper = await screen.findByTestId('recurring-period-tx-pay_r5');
    expect(wrapper.querySelector('.mdi-chevron-right')).toBeTruthy();
    fireEvent.click(wrapper.querySelector<HTMLElement>('[data-testid="tx-row-pay_r5"]')!);
    await screen.findByTestId('screen-tx-detail', {}, { timeout: 5000 });
    expect(screen.queryByTestId('tx-peek')).toBeNull();
    expect(screen.queryByTestId('recurring-period-sheet')).toBeNull();
    expect(screen.queryByTestId('screen-recurring')).toBeNull();

    cleanup();
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    expect(screen.getByTestId('recurring-view-year').className).toContain('font-semibold');
    expect(await screen.findByTestId('recurring-chart')).toBeTruthy();
  }, 20_000);

  it('#168 r5: at lg the transaction opens BESIDE the recurring list; close hands the pane back', async () => {
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-168lg'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pay_lg', {
      accountId: 'demo_main',
      date: monthsAgo(0, 7),
      amountCents: -2_500,
      currency: 'EUR',
      merchant: 'GYM LG',
      catId: 'subs',
      needsReview: 0,
    });
    db.close();
    first.unmount();

    const original = window.matchMedia;
    window.matchMedia = (() => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      renderApp('/recurring/tx/pay_lg');
      // the !tx branch renders an empty shell first — wait for the
      // LOADED detail (its app bar) before poking the panes
      await screen.findByTestId('tx-detail-back', {}, { timeout: 5000 });
      expect(screen.getByTestId('screen-tx-detail')).toBeTruthy();
      expect(screen.getByTestId('split-pane')).toBeTruthy();
      expect(screen.getByTestId('screen-recurring')).toBeTruthy();
      fireEvent.click(screen.getByTestId('tx-detail-back'));
      await waitFor(() => expect(screen.queryByTestId('screen-tx-detail')).toBeNull());
      expect(screen.getByTestId('screen-recurring')).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  }, 20_000);

  it('#188/#189: a recurring lives only in ranges it OCCURS in; pre-start occurrences neither list nor count', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seedDb = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(seedDb), new HlcClock('seed-188'), { trackOutbox: false });
    const Y = new Date().getFullYear();
    await repo.upsert('space', DEMO_SPACE_ID, DEMO_SPACE_ID, { historyStartDate: `${Y}-06-01` });
    const base = { kind: 'fixed' as const, active: 1 as const, every: 'year' as const, dueDay: 15 };
    await repo.upsert('recurring', DEMO_SPACE_ID, 'future-ins', { ...base, name: 'Goudse insurance', amountCents: 20_000, dueMonth: 1, since: `${Y + 1}-01-01` });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'spring-tax', { ...base, name: 'Spring tax', amountCents: 12_000, dueMonth: 3, since: `${Y - 3}-03-10` });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'gym-188', { ...base, every: 'month', name: 'Gym 188', amountCents: 2_500, dueDay: Math.min(new Date().getDate(), 28) });
    seedDb.close();
    cleanup();
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    await screen.findByText('Gym 188', {}, { timeout: 5000 });
    expect(screen.queryByText('Goudse insurance')).toBeNull();
    expect(screen.queryByText('Spring tax')).toBeNull();

    fireEvent.click(screen.getByTestId('recurring-view-year'));
    await waitFor(() => expect(screen.getByTestId('recurring-summary').textContent).not.toMatch(/120/));
    expect(screen.queryByText('Spring tax')).toBeNull();
    expect(screen.queryByText('Goudse insurance')).toBeNull();

    fireEvent.click(screen.getByTestId('recurring-view-nextyear'));
    await screen.findByText('Goudse insurance', {}, { timeout: 5000 });
    await screen.findByText('Spring tax');

    fireEvent.click(screen.getByTestId('recurring-view-all'));
    await screen.findByText('Goudse insurance');
    await screen.findByText('Spring tax');
    await screen.findByText('Gym 188');
    expect(screen.getByTestId('recurring-year-total')).toBeTruthy();
    expect(screen.queryByTestId('recurring-luxury-line')).toBeNull();
  }, 20_000);

  it('the luxury line says a year by each cost’s own rhythm, not twelve of this period', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Flowers' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('recform-luxury'));
    fireEvent.click(screen.getByTestId('recform-every-custom'));
    // the unit reads with the count typed before it
    const units = () => [...(screen.getByTestId('recform-every-unit') as HTMLSelectElement).options].map((option) => option.textContent);
    expect((await screen.findByTestId('recform-everyn') as HTMLInputElement).value).toBe('1');
    expect(units()).toEqual(['week', 'month', 'year']);
    fireEvent.change(screen.getByTestId('recform-everyn'), { target: { value: '2' } });
    expect(units()).toEqual(['weeks', 'months', 'years']);
    fireEvent.blur(screen.getByTestId('recform-everyn'));
    fireEvent.change(screen.getByTestId('recform-every-unit'), { target: { value: 'week' } });
    fireEvent.change(screen.getByTestId('recform-firstdue'), { target: { value: iso(new Date()) } });
    await waitFor(() => expect(screen.queryByTestId('recform-save-blocker')).toBeNull());
    fireEvent.click(screen.getByTestId('recform-save'));

    await screen.findByText('Flowers', {}, { timeout: 5000 });
    // every two weeks is about 26 times a year, whatever the month in view holds
    await waitFor(() => expect(screen.getByTestId('recurring-luxury-line').textContent).toContain('260.70 a year'));
  }, 15_000);

  it('custom cadence: every 2 weeks needs an anchor date and shows its rhythm', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');

    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Cleaner' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '45' } });
    fireEvent.click(screen.getByTestId('recform-every-custom'));
    fireEvent.change(await screen.findByTestId('recform-everyn'), { target: { value: '2' } });
    fireEvent.blur(screen.getByTestId('recform-everyn'));
    fireEvent.change(screen.getByTestId('recform-every-unit'), { target: { value: 'week' } });

    fireEvent.click(screen.getByTestId('recform-save'));
    expect(await screen.findByTestId('recform-save-blocker')).toBeTruthy();
    fireEvent.change(screen.getByTestId('recform-firstdue'), { target: { value: iso(new Date()) } });
    await waitFor(() => expect(screen.queryByTestId('recform-save-blocker')).toBeNull());
    fireEvent.click(screen.getByTestId('recform-save'));

    const row = await screen.findByText('Cleaner', {}, { timeout: 5000 });
    await waitFor(() => expect(row.closest('button')!.textContent).toContain('Every 2 weeks'));

    fireEvent.click(row.closest('button')!);
    fireEvent.click(await screen.findByTestId('recdetail-edit'));
    expect(((await screen.findByTestId('recform-everyn')) as HTMLInputElement).value).toBe('2');
    expect((screen.getByTestId('recform-every-unit') as HTMLSelectElement).value).toBe('week');
    expect((screen.getByTestId('recform-firstdue') as HTMLInputElement).value).toBe(iso(new Date()));
  }, 15_000);

  it('fires a local reminder once when a due date enters the notify window', async () => {
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Rent' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '740' } });
    // stay inside the 7-day notify window on EVERY day: clamping to 28 pushed the due date a month out on the 29th-31st
    const today = new Date().getDate();
    fireEvent.change(screen.getByTestId('recform-dueday'), {
      target: { value: String(today <= 28 ? today : 1) },
    });
    fireEvent.blur(screen.getByTestId('recform-dueday')); // draft commits on blur
    fireEvent.click(screen.getByTestId('recform-notify-7'));
    fireEvent.click(screen.getByTestId('recform-save'));
    await screen.findByText('Rent', {}, { timeout: 5000 });
    first.unmount();

    const showNotification = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'granted' } });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ showNotification }) },
    });
    const second = renderApp('/home');
    await waitFor(() => expect(showNotification).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(showNotification.mock.calls[0][1].body).toContain('Rent');
    second.unmount();

    renderApp('/home');
    await screen.findByTestId('screen-home');
    await new Promise((r) => setTimeout(r, 150));
    expect(showNotification).toHaveBeenCalledTimes(1);
  }, 20_000);

  it('#549/#551: a space with its notifications off keeps the reminder in the list, named, but not on the OS', async () => {
    const first = renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(screen.getByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Rent' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '740' } });
    const today = new Date().getDate();
    fireEvent.change(screen.getByTestId('recform-dueday'), { target: { value: String(today <= 28 ? today : 1) } });
    fireEvent.blur(screen.getByTestId('recform-dueday'));
    fireEvent.click(screen.getByTestId('recform-notify-7'));
    fireEvent.click(screen.getByTestId('recform-save'));
    await screen.findByText('Rent', {}, { timeout: 5000 });
    first.unmount();

    const { MunniDB } = await import('@/db/schema');
    const { DexieBackend } = await import('@/db/backend');
    const { readInbox } = await import('@/application/notifications');
    const store = new DexieBackend(new MunniDB('munni_demo'));
    try {
      const rent = (await store.allRows('recurring')).find((r) => r.name === 'Rent')!;
      await store.metaPut('notifyOffSpaces', [rent.spaceId]);

      const showNotification = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'granted' } });
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ showNotification }) } });
      renderApp('/home');
      await waitFor(async () => expect((await readInbox(store)).some((e) => e.kind === 'recurringDue')).toBe(true), { timeout: 5000 });
      const entry = (await readInbox(store)).find((e) => e.kind === 'recurringDue')!;
      expect(entry.payload?.spaceId).toBe(rent.spaceId);
      expect(showNotification).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  }, 20_000);
});

describe('brand picker online search (user identity)', () => {
  const netflixRemote = {
    name: 'Netflix',
    domain: 'netflix.com',
    logoUrl: 'https://img.logo.dev/netflix.com?token=pk',
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    resetApiCapabilitiesCache(); // each test scripts its own /health
    clearRecurringView(); // #168 r5: the tab memory outlives renderApp by design
  });

  async function openPickerAndSearch(api: Record<string, () => unknown>) {
    renderAppAsUser('/recurring', {
      api: {
        'GET /brands/index.json': () => [{ slug: 'netflix', title: 'Netflix' }],
        ...api,
      },
    });
    await screen.findByTestId('screen-recurring');
    fireEvent.click(screen.getByTestId('recurring-add'));
    await screen.findByTestId('recform-name');
    fireEvent.click(screen.getByTestId('recform-logo-open'));
    fireEvent.change(await screen.findByTestId('brandpicker-search'), { target: { value: 'netflix' } });
  }

  it('keeps the vendored segment first when logo.dev hits arrive below it', async () => {
    await openPickerAndSearch({
      'GET /health': () => ({ capabilities: { logos: true }, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
      'GET /logos/search': () => [netflixRemote],
    });

    const remote = await screen.findByTestId('brandpicker-remote', {}, { timeout: 3000 });
    expect(screen.getByTestId('brandpicker-remote-netflix.com')).toBeTruthy();
    // the local segment leads and its hit survives the online answer (it once vanished when logo.dev responded)
    const local = screen.getByTestId('brandpicker-local');
    expect(local.compareDocumentPosition(remote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('brandpicker-netflix')).toBeTruthy();
    expect(screen.queryByTestId('brandpicker-offline-note')).toBeNull();

    fireEvent.click(screen.getByTestId('brandpicker-remote-netflix.com'));
    expect(screen.getByTestId('recform-logo-open').textContent).toContain('Brand logo');
  }, 15_000);

  it('says so when online search is unavailable and keeps the vendored set', async () => {
    await openPickerAndSearch({
      'GET /health': () => ({ capabilities: { logos: false }, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
    });

    await screen.findByTestId('brandpicker-offline-note', {}, { timeout: 3000 });
    expect(screen.queryByTestId('brandpicker-remote')).toBeNull();
    expect(screen.getByTestId('brandpicker-netflix')).toBeTruthy();
  }, 15_000);
});

describe('the recurring form fills its amount in its currency', () => {
  const cases = [
    { currency: 'JPY', shown: '1234' },
    { currency: 'EUR', shown: '12.34' },
    { currency: 'KWD', shown: '1.234' },
  ];

  it('from a cost without a currency in the space currency, and from a suggestion and a payment in theirs', () => {
    for (const { currency, shown } of cases) {
      const rec = { id: 'r1', spaceId: 's1', name: 'Gym', kind: 'subscription', amountCents: 1234, every: 'month', dueDay: 5, active: 1 } as RecurringRow;
      const suggestion = { merchantKey: 'gym', key: 'gym:1234', name: 'Gym', amountCents: 1234, currency, every: 'month', dueDay: 5 } as RecurringSuggestion;
      expect(formFromRec(rec, currency, 'en').amount, currency).toBe(shown);
      expect(formFromRec(rec, currency, 'en').currency, currency).toBeUndefined();
      expect(formFromSuggestion(suggestion, 'en').amount, currency).toBe(shown);
      expect(formFromSuggestion(suggestion, 'en').currency, currency).toBe(currency);
      expect(formFromTx({ merchant: 'Gym', amountCents: -1234, currency, date: '2026-01-05' }, 'en').amount, currency).toBe(shown);
      expect(formFromTx({ merchant: 'Gym', amountCents: -1234, currency, date: '2026-01-05' }, 'en').currency, currency).toBe(currency);
    }
  });

  it('from a cost in its own currency, whatever the space keeps', () => {
    const rec = { id: 'r1', spaceId: 's1', name: 'Gym', kind: 'subscription', amountCents: 1234, currency: 'JPY', every: 'month', dueDay: 5, active: 1 } as RecurringRow;
    expect(formFromRec(rec, 'EUR', 'en')).toMatchObject({ amount: '1234', currency: 'JPY' });
    expect(formFromRec({ ...rec, currency: 'EUR', amountCents: 123_456 }, 'EUR', 'nl').amount).toBe('1234,56');
  });

  it('a cost in the space’s currency writes no currency, one in another names it, and an edit back names the space’s', () => {
    expect(currencyPatch({ id: null, currency: 'EUR' }, 'EUR')).toEqual({});
    expect(currencyPatch({ id: null, currency: undefined }, 'EUR')).toEqual({});
    expect(currencyPatch({ id: 'r1', currency: undefined }, 'EUR')).toEqual({});
    expect(currencyPatch({ id: null, currency: 'USD' }, 'EUR')).toEqual({ currency: 'USD' });
    expect(currencyPatch({ id: 'r1', currency: 'EUR' }, 'EUR')).toEqual({ currency: 'EUR' });
  });
});

describe('reconcileRecurringLinks', () => {
  it('links matching unlinked expenses at most once per billing cycle', async () => {
    const db = new MunniDB(`munni_test_rec_${Math.random().toString(36).slice(2)}`);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('recurring', 's1', 'rec1', {
      name: 'Gym',
      kind: 'subscription',
      amountCents: 2499,
      every: 'month',
      dueDay: 10,
      active: 1,
      merchantKey: 'basic fit',
    });
    // two charges in one month (double-billing) + one the next month + a mismatch
    const rows: [string, string, number][] = [
      ['g1', '2026-06-10', -2499],
      ['g2', '2026-06-24', -2499],
      ['g3', '2026-07-10', -2599], // within 25% tolerance
      ['g4', '2026-07-12', -9900],
    ];
    for (const [id, date, amountCents] of rows) {
      await repo.upsert('transaction', 's1', id, {
        accountId: 'a',
        date,
        amountCents,
        currency: 'EUR',
        merchant: 'Basic-Fit 123',
        needsReview: 0,
      });
    }

    expect(await reconcileRecurringLinks(new DexieBackend(db), repo, 's1')).toBe(2); // g1 + g3
    expect((await db.transactions.get('g1'))?.recurringId).toBe('rec1');
    expect((await db.transactions.get('g2'))?.recurringId).toBeUndefined();
    expect((await db.transactions.get('g3'))?.recurringId).toBe('rec1');
    expect((await db.transactions.get('g4'))?.recurringId).toBeUndefined();
    expect(await reconcileRecurringLinks(new DexieBackend(db), repo, 's1')).toBe(0);
    db.close();
  });

  it('a dollar cost in a euro space takes its dollar payments, never a euro payment of the same figure', async () => {
    const db = new MunniDB(`munni_test_rec_${Math.random().toString(36).slice(2)}`);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('recurring', 's1', 'rec_usd', {
      name: 'Streambox',
      kind: 'subscription',
      amountCents: 999,
      currency: 'USD',
      every: 'month',
      dueDay: 9,
      active: 1,
      merchantKey: 'streambox',
    });
    const rows: [string, string, number, string][] = [
      ['u1', '2026-06-09', -999, 'USD'],
      ['e1', '2026-07-09', -999, 'EUR'],
    ];
    for (const [id, date, amountCents, currency] of rows) {
      await repo.upsert('transaction', 's1', id, { accountId: currency === 'USD' ? 'usd' : 'eur', date, amountCents, currency, merchant: 'STREAMBOX', needsReview: 0 });
    }

    expect(await reconcileRecurringLinks(new DexieBackend(db), repo, 's1')).toBe(1);
    expect((await db.transactions.get('u1'))?.recurringId).toBe('rec_usd');
    expect((await db.transactions.get('e1'))?.recurringId).toBeUndefined();
    db.close();
  });
});

describe('link a payment from the detail screen (user 2026-10-06)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    clearRecurringView();
  });

  it('lists the unlinked charges around a due date, searches every transaction, and a tap links the charge', async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-link'), { trackOutbox: false });
    const today = new Date();
    const dueDay = Math.min(today.getDate(), 28);
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_link', { name: 'Gym Link', kind: 'subscription', amountCents: 2_500, every: 'month', dueDay, active: 1 });
    const charge = (id: string, dayOffset: number) =>
      repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main',
        date: iso(new Date(today.getFullYear(), today.getMonth(), dueDay + dayOffset)),
        amountCents: -2_500,
        currency: 'EUR',
        merchant: 'GYM CLUB',
        catId: 'sport',
        needsReview: 0,
      });
    // three days after this month's due date, and twelve days before it (a week clear of either month's)
    await charge('gym_near', 3);
    await charge('gym_far', -12);
    db.close();
    cleanup();

    renderApp('/recurring/rec_link');
    await screen.findByTestId('recdetail-no-payments', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('recdetail-link-payment'));
    const near = await screen.findByTestId('reclink-near');
    expect(within(near).getByTestId('tx-row-gym_near')).toBeTruthy();
    expect(within(near).queryByTestId('tx-row-gym_far')).toBeNull();

    fireEvent.change(screen.getByTestId('reclink-search'), { target: { value: 'gym' } });
    const all = await screen.findByTestId('reclink-all');
    expect(within(all).getByTestId('tx-row-gym_far')).toBeTruthy();
    fireEvent.change(screen.getByTestId('reclink-search'), { target: { value: '' } });

    fireEvent.click(within(await screen.findByTestId('reclink-near')).getByTestId('tx-row-gym_near'));
    // the demo seed's own recent purchases sit around today's due day too, so the list stays; the linked row is what leaves
    await waitFor(() => expect(within(screen.getByTestId('reclink-near')).queryByTestId('tx-row-gym_near')).toBeNull(), { timeout: 5000 });
    fireEvent.keyDown(window, { key: 'Escape' });
    const payments = await screen.findByTestId('recdetail-payments', {}, { timeout: 5000 });
    expect(payments.textContent).toContain('GYM CLUB');
  }, 20_000);
});

describe('#832: a recurring cost saved before the space is read', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => cleanup());

  it('waits for the space’s currency: the amount is kept as typed in it, not read as euro', async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, { currency: 'JPY' });
    });
    const dbName = identityDbName(`offline_${(identity as { profileId: string }).profileId}`);
    const app = renderApp('/settings', { identity });
    await screen.findByTestId('screen-settings');
    const release = holdReads('space');
    await act(() => app.router.navigate({ to: '/recurring' }));
    fireEvent.click(await screen.findByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Gym' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '1500' } });
    fireEvent.click(screen.getByTestId('recform-save'));
    await release();
    const db = new MunniDB(dbName);
    await waitFor(async () => expect(await db.recurrings.toArray()).toMatchObject([{ name: 'Gym', amountCents: 1500 }]));
    expect((await db.recurrings.toArray())[0].currency).toBeUndefined();
    db.close();
  }, 20_000);
});

describe('a recurring cost’s form while another device changes the same cost', () => {
  const GYM = {
    name: 'Gym', kind: 'subscription', luxury: 0, amountCents: 2_500, icon: 'dumbbell', logo: '', every: 'month', everyN: 1, since: '', dueDay: 5,
    active: 1, notifyDaysBefore: 3, catId: 'subs', linkedAccountId: '',
  } as const;
  const value = (field: string): string => (screen.getByTestId(`recform-${field}`) as HTMLInputElement).value;
  const type = (field: string, text: string) => fireEvent.change(screen.getByTestId(`recform-${field}`), { target: { value: text } });
  const press = (field: string) => fireEvent.click(screen.getByTestId(`recform-${field}`));
  const lit = (field: string) => screen.getByTestId(`recform-${field}`).getAttribute('aria-pressed');
  const pickCategory = async (id: string) => {
    press('cat');
    fireEvent.click(await screen.findByTestId(`catpicker-${id}`));
  };

  /** the form open on a cost with one linked payment, in an offline profile of its own */
  const openForm = async (currency = 'EUR') => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, { currency });
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'main', { name: 'Main', type: 'checking', source: 'manual', currency, balanceCents: 0, openingCents: 0 });
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'dollars', { name: 'Dollars', type: 'checking', source: 'manual', currency: 'USD', balanceCents: 0, openingCents: 0 });
      await repo.upsert('account', OFFLINE_TEST_SPACE, 'pot', { name: 'Pot', type: 'savings', source: 'manual', currency, balanceCents: 0, openingCents: 0 });
      await repo.upsert('recurring', OFFLINE_TEST_SPACE, 'gym', GYM);
      await repo.upsert('transaction', OFFLINE_TEST_SPACE, 'paid', { accountId: 'main', date: monthsAgo(1, 5), amountCents: -2_500, currency, merchant: 'Gym', catId: 'subs', needsReview: 0, recurringId: 'gym' });
    });
    const dbName = identityDbName(`offline_${(identity as { profileId: string }).profileId}`);
    renderApp('/recurring/gym', { identity });
    fireEvent.click(await screen.findByTestId('recdetail-edit', {}, { timeout: 5000 }));
    await screen.findByTestId('recform-name');
    const db = new MunniDB(dbName);
    const row = async () => (await db.recurrings.get('gym'))!;
    const elsewhere = (changes: Partial<RecurringRow>) =>
      fromAnotherDevice(dbName, async (repo) => void (await repo.upsert('recurring', OFFLINE_TEST_SPACE, 'gym', changes)));
    /** saves, waits for the sheet to let go, and names the fields the save wrote */
    const save = async () => {
      const before = (await row()).fieldVersions;
      press('save');
      await waitFor(() => expect(screen.queryByTestId('recform-save')).toBeNull(), { timeout: 5000 });
      const after = (await row()).fieldVersions;
      return Object.keys(after).filter((field) => after[field] !== before[field]).sort();
    };
    return { db, row, elsewhere, save };
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.mocked(propagateRecurringCategory).mockClear();
  });
  afterEach(() => cleanup());

  it('shows what changed elsewhere in the fields nobody touched, and saves only the one the person changed', async () => {
    const { db, row, elsewhere, save } = await openForm();
    type('name', 'Swimming');
    await elsewhere({ name: 'Fitness', notifyDaysBefore: 7, every: 'month', everyN: 1, dueDay: 12 });
    await waitFor(() => expect(value('dueday')).toBe('12'));
    expect(lit('notify-7')).toBe('true');
    expect(value('name')).toBe('Swimming');
    expect(await save()).toEqual(['name']);
    expect(await row()).toMatchObject({ ...GYM, name: 'Swimming', notifyDaysBefore: 7, dueDay: 12 });
    db.close();
  }, 20_000);

  it('keeps what is typed while the cost arrives late, fills in the rest, and saves the typed field only', async () => {
    const { db, row, save } = await openForm();
    const release = holdReads('recurring');
    // put straight into the store: a Repo's own write reads the row first, and that read is held too
    await act(async () => void (await db.recurrings.update('gym', { name: 'Fitness', amountCents: 3_000, dueDay: 12 })));
    type('name', 'Swimming');
    expect(value('amount')).toBe('25.00');
    await release();
    await waitFor(() => expect(value('amount')).toBe('30.00'));
    expect(['name', 'dueday'].map(value)).toEqual(['Swimming', '12']);
    expect(await save()).toEqual(['name']);
    expect(await row()).toMatchObject({ name: 'Swimming', amountCents: 3_000, dueDay: 12 });
    db.close();
  }, 20_000);

  it('an amount changed here and a category changed elsewhere both stand, and no payment is refiled by this save', async () => {
    const { db, row, elsewhere, save } = await openForm();
    type('amount', '27.50');
    await elsewhere({ catId: 'restaurants' });
    await waitFor(() => expect(screen.getByTestId('recform-cat').textContent).toContain('Dining out'));
    expect(await save()).toEqual(['amountCents']);
    expect(await row()).toMatchObject({ amountCents: 2_750, catId: 'restaurants' });
    expect(propagateRecurringCategory).not.toHaveBeenCalled();
    db.close();
  }, 20_000);

  it('a category changed here refiles the payments, and the amount changed elsewhere stands', async () => {
    const { db, row, elsewhere, save } = await openForm();
    await pickCategory('restaurants');
    await elsewhere({ amountCents: 3_000 });
    await waitFor(() => expect(value('amount')).toBe('30.00'));
    expect(await save()).toEqual(['catId']);
    expect(await row()).toMatchObject({ amountCents: 3_000, catId: 'restaurants' });
    expect((await db.transactions.get('paid'))?.catId).toBe('restaurants');
    db.close();
  }, 20_000);

  it('another currency goes with the amount as it stands, and the name changed elsewhere stays', async () => {
    const { db, row, elsewhere, save } = await openForm();
    press('currency-USD');
    await elsewhere({ amountCents: 3_000, name: 'Fitness' });
    await waitFor(() => expect(value('amount')).toBe('30.00'));
    expect(await save()).toEqual(['amountCents', 'currency']);
    expect(await row()).toMatchObject({ amountCents: 3_000, currency: 'USD', name: 'Fitness' });
    db.close();
  }, 20_000);

  it('a counter account and a reminder taken off stay off when another device sets them meanwhile', async () => {
    const { db, row, elsewhere, save } = await openForm();
    await elsewhere({ catId: 'savingDeposit', linkedAccountId: 'pot' });
    fireEvent.click(await screen.findByTestId('recform-counter'));
    fireEvent.click(await screen.findByTestId('recform-counter-clear'));
    press('notify-0');
    await elsewhere({ linkedAccountId: 'main', notifyDaysBefore: 7, name: 'Fitness' });
    await waitFor(() => expect(value('name')).toBe('Fitness'));
    expect(lit('notify-0')).toBe('true');
    expect(await save()).toEqual(['linkedAccountId', 'notifyDaysBefore']);
    expect(await row()).toMatchObject({ name: 'Fitness', catId: 'savingDeposit', linkedAccountId: '', notifyDaysBefore: 0 });
    db.close();
  }, 20_000);

  it('a due day changed here is written with the rhythm set elsewhere', async () => {
    const { db, row, elsewhere, save } = await openForm();
    type('dueday', '20');
    fireEvent.blur(screen.getByTestId('recform-dueday'));
    await elsewhere({ every: 'year', everyN: 1, dueMonth: 9, dueDay: 12 });
    await waitFor(() => expect(value('duemonth')).toBe('9'));
    expect(value('dueday')).toBe('20');
    expect(await save()).toEqual(['dueDay', 'dueMonth', 'every', 'everyN', 'since']);
    expect(await row()).toMatchObject({ every: 'year', dueMonth: 9, dueDay: 20, amountCents: 2_500 });
    db.close();
  }, 20_000);

  it('a save without a change writes nothing, refiles nothing and leaves no line in the activity history', async () => {
    const { db, elsewhere, save } = await openForm();
    // typed over and put back: nothing is changed
    type('name', 'Swimming');
    type('name', 'Gym');
    await elsewhere({ dueDay: 12 });
    await waitFor(() => expect(value('dueday')).toBe('12'));
    expect(await save()).toEqual([]);
    expect(await db.activities.count()).toBe(0);
    expect(propagateRecurringCategory).not.toHaveBeenCalled();
    db.close();
  }, 20_000);

  it('an amount changed in the instant before the space is read is kept in the space’s currency', async () => {
    const { db, row } = await openForm('JPY');
    cleanup();
    const identity = { kind: 'offline', profileId: db.name.split('offline_')[1] } as const;
    const app = renderApp('/settings', { identity });
    await screen.findByTestId('screen-settings');
    const release = holdReads('space');
    await act(() => app.router.navigate({ to: '/recurring/$recId', params: { recId: 'gym' } }));
    fireEvent.click(await screen.findByTestId('recdetail-edit'));
    type('amount', '1500');
    press('save');
    await release();
    await waitFor(async () => expect((await row()).amountCents).toBe(1500));
    expect((await row()).currency).toBeUndefined();
    db.close();
  }, 20_000);
});
