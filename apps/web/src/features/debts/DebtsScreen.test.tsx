// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '@/test/harness';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock, encodeHlc } from '@/sync/hlc';
import { shownBalance } from '@/test/balances';
import type { SpaceTx } from '@/db/joined';
import { loanMatchCandidates } from './LoanMatchSheet';

async function createLoan(name: string, current: string, apr?: string, payment?: string, original?: string) {
  fireEvent.click(await screen.findByTestId('debts-add'));
  fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
  fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: name } });
  fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: current } });
  if (original) fireEvent.change(screen.getByTestId('chooser-acctform-original'), { target: { value: original } });
  if (apr) fireEvent.change(screen.getByTestId('chooser-acctform-apr'), { target: { value: apr } });
  if (payment) fireEvent.change(screen.getByTestId('chooser-acctform-payment'), { target: { value: payment } });
  fireEvent.click(screen.getByTestId('chooser-acctform-save'));
  await waitFor(() => {
    expect(document.querySelector('[data-testid^="debt-card-"]')).toBeTruthy();
  });
  // creation auto-offers matching payments only when history holds candidates (#286); these seeds start empty
  expect(screen.queryByTestId('loanmatch-list')).toBeNull();
  return document.querySelector('[data-testid^="debt-card-"]')!;
}

/** A phone's number field hands the page an empty value for text it does not read as a number, and the test DOM does not: this applies that rule. */
const typeOnAPhone = (input: HTMLElement, text: string) => {
  const refused = (input as HTMLInputElement).type === 'number' && !/^\d*\.?\d+$/.test(text);
  fireEvent.change(input, { target: { value: refused ? '' : text } });
};

const demoRepo = (db: MunniDB) => new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });

function isoDayOffset(deltaDays: number): string {
  const d = new Date(Date.now() + deltaDays * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const seedPayment = (repo: Repo, id: string, date: string, cents = -15_000) =>
  repo.upsert('transaction', 'demo_space', id, {
    accountId: 'demo_main', date, amountCents: cents, merchant: 'Aflossing',
    currency: 'EUR', needsReview: 0, catId: 'loanRepayment',
  });

describe('Debts (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('loans in two currencies are each summed in their own; the total leaves out the one without a rate and says so', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await repo.upsert('account', 'demo_space', 'eur-loan', { name: 'Euro loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -120_000, openingCents: -120_000, paymentCents: 10_000 });
    await repo.upsert('account', 'demo_space', 'usd-loan', { name: 'Dollar loan', type: 'loan', source: 'manual', currency: 'USD', balanceCents: -50_000, openingCents: -50_000, paymentCents: 5_000 });
    db.close();
    cleanup();
    renderApp('/debts');
    await waitFor(() => expect(screen.getByTestId('debts-not-counted').textContent).toMatch(/not counted|rate/i), { timeout: 5000 });
    expect(screen.getByTestId('debts-by-currency-USD').textContent).toContain('500');
    expect(screen.getByTestId('debts-by-currency-EUR').textContent).toContain('1,200');
    expect(screen.getByTestId('debts-total-owed').textContent).not.toContain('1,700');
  });

  it('a loan kept in dollars shows its own figures in dollars, on its card and on its own screen', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await repo.upsert('account', 'demo_space', 'usd-loan', { name: 'Dollar loan', type: 'loan', source: 'manual', currency: 'USD', balanceCents: -50_000, openingCents: -50_000, originalCents: 80_000, paymentCents: 5_000 });
    db.close();
    cleanup();
    renderApp('/debts');
    const card = await screen.findByTestId('debt-card-usd-loan', undefined, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('debt-remaining-usd-loan').textContent).toBe('$500.00'));
    expect(card.textContent).toContain('$800.00');
    expect(card.textContent).toContain('$50.00');
    fireEvent.click(card);
    await waitFor(() => expect(screen.getByTestId('debtdetail-remaining').textContent).toBe('$500.00'), { timeout: 5000 });
    const detail = screen.getByTestId('screen-debt-detail').textContent ?? '';
    expect(detail).toContain('$800.00');
    expect(detail).toContain('$50.00');
  }, 15_000);

  it('bare payments in two currencies are not added up as one: the one without a rate is left out, and the card says so', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    const base = { accountId: 'demo_main', needsReview: 0 as const, txType: 'debtPayment' as const, catId: 'loanRepayment' };
    await repo.upsert('transaction', 'demo_space', 'bare-eur', { ...base, currency: 'EUR', date: '2026-07-01', amountCents: -15_000, merchant: 'Loan Example' });
    await repo.upsert('transaction', 'demo_space', 'bare-usd', { ...base, currency: 'USD', date: '2026-07-15', amountCents: -4_000, merchant: 'Loan Example' });
    db.close();
    await waitFor(() => expect(screen.getByTestId('debts-unassigned-not-counted').textContent).toMatch(/not counted/i), { timeout: 5000 });
    const card = screen.getByTestId('debts-unassigned').textContent ?? '';
    expect(card).toContain('€150.00');
    expect(card).not.toContain('190');
  }, 15_000);

  it('#693: a loan paid back beyond what it owed says so — on the list, on the loan with the payment that went past zero, and on that payment', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const repo = demoRepo(seed);
    // borrowed 800, then paid back 750 twice on one day: the loan stands 700 above zero
    await repo.upsert('account', 'demo_space', 'loan693', { name: 'Loan from a friend', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: 70_000, openingCents: 70_000, originalCents: 80_000 });
    const leg = (id: string, date: string, cents: number) =>
      repo.upsert('transaction', 'demo_space', id, { accountId: 'loan693', date, amountCents: cents, currency: 'EUR', merchant: 'A friend', needsReview: 0, catId: 'uncategorized' });
    await leg('borrow693', isoDayOffset(-14), -80_000);
    await leg('pay693a', isoDayOffset(-2), 75_000);
    await leg('pay693b', isoDayOffset(-2), 75_000);
    // created owing nothing: what it borrowed by the day it was made never moved its balance, the repayments after did
    await repo.upsert('account', 'demo_space', 'even693', { name: 'Loan from family', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: 120_000, openingCents: 120_000, balanceAsOf: isoDayOffset(-10) });
    const evenLeg = (id: string, date: string, cents: number) =>
      repo.upsert('transaction', 'demo_space', id, { accountId: 'even693', date, amountCents: cents, currency: 'EUR', merchant: 'Family', needsReview: 0, catId: 'uncategorized' });
    await evenLeg('even-borrow-a', isoDayOffset(-12), -70_000);
    await evenLeg('even-borrow-b', isoDayOffset(-10), -50_000);
    await evenLeg('even-repay-a', isoDayOffset(-5), 60_000);
    await evenLeg('even-repay-b', isoDayOffset(-3), 60_000);
    seed.close();
    cleanup();

    renderApp('/debts');
    expect((await screen.findByTestId('debt-overpaid-loan693', {}, { timeout: 8000 })).textContent).toBe('Paid back €700.00 too much');
    // borrowed 1,200 and paid back 1,200: nothing was too much
    expect(screen.queryByTestId('debt-overpaid-even693')).toBeNull();
    fireEvent.click(screen.getByTestId('debt-card-loan693'));
    expect((await screen.findByTestId('debtdetail-overpaid')).textContent).toMatch(/^Paid back €700\.00 too much.*add up to more than it owed/);
    // one of the two payments of that day carries the whole excess; the other and the draw carry none
    expect((await screen.findByTestId('debtdetail-over-pay693b')).textContent).toBe('€700.00 of this was too much');
    expect(screen.queryByTestId('debtdetail-over-pay693a')).toBeNull();
    expect(screen.queryByTestId('debtdetail-over-borrow693')).toBeNull();

    cleanup();
    renderApp('/transactions/pay693b');
    expect((await screen.findByTestId('tx-detail-loan-overpaid', {}, { timeout: 8000 })).textContent).toBe('€700.00 of this went beyond what Loan from a friend still owed');
    cleanup();
    renderApp('/transactions/pay693a');
    await screen.findByTestId('tx-detail-account-row', {}, { timeout: 8000 });
    expect(screen.queryByTestId('tx-detail-loan-overpaid')).toBeNull();

    cleanup();
    renderApp('/debts/even693');
    await screen.findByTestId('tx-row-even-repay-b', {}, { timeout: 8000 });
    expect(screen.queryByTestId('debtdetail-overpaid')).toBeNull();
    expect(document.querySelector('[data-testid^="debtdetail-over-"]')).toBeNull();
  }, 30_000);

  it('the Debts + mints a loan account carrying the whole story', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await screen.findByTestId('debts-empty');

    fireEvent.click(screen.getByTestId('debts-add'));
    await screen.findByTestId('chooser-accttype-loan');
    expect(screen.queryByTestId('chooser-accttype-cash')).toBeNull();
    fireEvent.click(screen.getByTestId('chooser-accttype-loan'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Student loan' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-original'), { target: { value: '12000' } });
    // save refuses until the current value anchors the loan, naming the missing amount (#195)
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    expect(await screen.findByTestId('chooser-acctform-save-blocker')).toBeTruthy();
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '10000' } });
    await waitFor(() => expect(screen.queryByTestId('chooser-acctform-save-blocker')).toBeNull());
    fireEvent.change(screen.getByTestId('chooser-acctform-iban'), { target: { value: 'NL77LOAN0000000077' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-apr'), { target: { value: '12' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-payment'), { target: { value: '120' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-every-custom'));
    expect([...(screen.getByTestId('chooser-acctform-every-unit') as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(['week', 'month', 'year']);
    fireEvent.change(screen.getByTestId('chooser-acctform-every-unit'), { target: { value: 'week' } });
    // figures under each other in one form are written in one typeface and size
    const type = (id: string) => [...screen.getByTestId(id).classList].filter((name) => /^(font-|text-\[)/.test(name));
    for (const id of ['chooser-acctform-balance', 'chooser-acctform-original', 'chooser-acctform-apr', 'chooser-acctform-payment']) expect(type(id), id).toEqual(['font-mono', 'text-[14px]']);
    fireEvent.change(screen.getByTestId('chooser-acctform-note'), { target: { value: 'DUO, samen met Kim' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));

    const card = await waitFor(() => {
      const el = document.querySelector('[data-testid^="debt-card-"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(card.textContent).toContain('Student loan');
    expect(card.textContent).toMatch(/10.000/); // the balance is the remaining truth
    expect(card.textContent).toMatch(/of.*12.000/);
    expect(card.textContent).toMatch(/week/);
    expect(card.textContent).toMatch(/free by/);

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const account = (await db.accounts.toArray()).find((a) => a.name === 'Student loan');
      expect(account).toMatchObject({
        type: 'loan',
        source: 'manual',
        balanceCents: -1_000_000, openingCents: -1_000_000,
        iban: 'NL77LOAN0000000077',
        originalCents: 1_200_000,
        interestPctYear: 12,
        paymentCents: 12_000,
        paymentEvery: 'week',
        note: 'DUO, samen met Kim',
      });
    }, { timeout: 5000 });
    // weekly €120 ≈ €520/month on the overview (cadence-normalized)
    expect(screen.getByTestId('debts-overview').textContent).toMatch(/520/);
    db.close();
  }, 15_000);

  it('takes the comma a phone keypad offers as the decimal sign (#611)', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    fireEvent.click(await screen.findByTestId('debts-add'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Car loan' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '19000' } });
    typeOnAPhone(screen.getByTestId('chooser-acctform-apr'), '7,5');
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const account = (await db.accounts.toArray()).find((a) => a.name === 'Car loan');
      expect(account?.interestPctYear).toBe(7.5);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('detail projects the payoff; the account editor round-trips; delete leaves cleanly', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    const card = await createLoan('Student loan', '10000', '12', '500');

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    expect(screen.getByTestId('debtdetail-remaining').textContent).toMatch(/10.000/);
    expect(screen.getByTestId('debtdetail-projection').textContent).toMatch(/interest/);

    fireEvent.click(screen.getByTestId('debtdetail-edit'));
    await waitFor(() => expect((screen.getByTestId('acctedit-name') as HTMLInputElement).value).toBe('Student loan'));
    expect((screen.getByTestId('acctedit-balance') as HTMLInputElement).value).toBe('10000.00');
    fireEvent.change(screen.getByTestId('acctedit-payment'), { target: { value: '1000' } });
    fireEvent.change(screen.getByTestId('acctedit-payday'), { target: { value: '28' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    // await the write: the sheet lingers through its close animation
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const account = (await db.accounts.toArray()).find((a) => a.name === 'Student loan');
      expect(account?.paymentCents).toBe(100_000);
      expect(account?.paymentDay).toBe(28);
    }, { timeout: 5000 });
    db.close();
    // the live query re-emits after the write, so the text is awaited
    await waitFor(() => expect(document.body.textContent).toContain('Due day 28'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('debtdetail-edit'));
    fireEvent.click(await screen.findByTestId('acctedit-delete'));
    fireEvent.click(await screen.findByTestId('acctedit-remove-confirm'));
    await screen.findByTestId('debts-empty');
  }, 15_000);

  it("the recurring form's Debt kind asks fullscreen first, then hands off prefilled", async () => {
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(await screen.findByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Car loan' } });
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '250' } });
    fireEvent.click(screen.getByTestId('recform-kind-debt'));
    await screen.findByTestId('mina-debt-handoff');
    fireEvent.click(screen.getByTestId('mina-debt-handoff-stay'));
    await waitFor(() => expect(screen.queryByTestId('mina-debt-handoff')).toBeNull());
    expect((screen.getByTestId('recform-name') as HTMLInputElement).value).toBe('Car loan');

    fireEvent.click(screen.getByTestId('recform-kind-debt'));
    await screen.findByTestId('mina-debt-handoff');
    fireEvent.click(screen.getByTestId('mina-debt-handoff-continue'));
    // the recurring's amount and rhythm seed the loan's payment plan, never its original size
    await screen.findByTestId('screen-debts');
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    await waitFor(() => expect((screen.getByTestId('chooser-acctform-name') as HTMLInputElement).value).toBe('Car loan'));
    expect((screen.getByTestId('chooser-acctform-payment') as HTMLInputElement).value).toBe('250.00');
  }, 15_000);

  it('a loan started from a cost paid in another currency starts in that currency, with the payment as typed', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    await demoRepo(db).upsert('account', 'demo_space', 'yen-pot', { name: 'Travel pot', type: 'checking', source: 'manual', currency: 'JPY', balanceCents: 0, openingCents: 0 });
    db.close();
    cleanup();
    renderApp('/recurring');
    await screen.findByTestId('screen-recurring');
    fireEvent.click(await screen.findByTestId('recurring-add'));
    fireEvent.change(await screen.findByTestId('recform-name'), { target: { value: 'Bike loan' } });
    fireEvent.click(await screen.findByTestId('recform-currency-JPY'));
    fireEvent.change(screen.getByTestId('recform-amount'), { target: { value: '25000' } });
    fireEvent.click(screen.getByTestId('recform-kind-debt'));
    fireEvent.click(await screen.findByTestId('mina-debt-handoff-continue'));
    await screen.findByTestId('screen-debts');
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    await waitFor(() => expect((screen.getByTestId('chooser-acctform-name') as HTMLInputElement).value).toBe('Bike loan'));
    expect(screen.getByTestId('chooser-currency-JPY').getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByTestId('chooser-acctform-payment') as HTMLInputElement).value).toBe('25000');
  }, 15_000);

  it('the home block counts a single debt without a monthly payment as one debt', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await createLoan('Car loan', '5000');

    cleanup();
    renderApp('/home');
    const block = await screen.findByTestId('home-debts', {}, { timeout: 5000 });
    expect(block.textContent).toContain('1 debt');
    expect(block.textContent).not.toContain('1 debts');
  }, 15_000);

  it('the home block totals the debts; the settings row reaches debts', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await createLoan('Car loan', '5000', undefined, '250');

    cleanup();
    renderApp('/home');
    const block = await screen.findByTestId('home-debts', {}, { timeout: 5000 });
    expect(block.textContent).toMatch(/5.000/);
    fireEvent.click(block);
    await screen.findByTestId('screen-debts');

    cleanup();
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-debts-row'));
    await screen.findByTestId('screen-debts');
  }, 15_000);

  it('bare debt payments gather in the virtual card and assign to a loan', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    // the #221 bare-row fold default-links bare rows: drain the boot chain before seeding so deliberately-bare rows stay bare
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const card = await createLoan('Car loan', '5000');
    const accountId = card.getAttribute('data-testid')!.replace('debt-card-', '');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    const base = { accountId: 'demo_main', currency: 'EUR', needsReview: 0 as const, txType: 'debtPayment' as const, catId: 'loanRepayment' };
    await repo.upsert('transaction', 'demo_space', 'bare1', { ...base, date: '2026-07-01', amountCents: -15_000, merchant: 'Aflossing' });
    await waitFor(() => expect(screen.getByTestId('debts-unassigned').textContent).toContain('1 debt payment without a loan yet'), { timeout: 5000 });
    await repo.upsert('transaction', 'demo_space', 'bare2', { ...base, date: '2026-07-15', amountCents: -15_000, merchant: 'Aflossing' });

    const unassigned = await screen.findByTestId('debts-unassigned');
    expect(unassigned.textContent).toContain('Unassigned');
    await waitFor(() => expect(screen.getByTestId('debts-unassigned').textContent).toMatch(/300.*2 debt payments without a loan yet/), { timeout: 5000 });
    fireEvent.click(unassigned);
    await screen.findByTestId('debts-unassigned-list');
    fireEvent.click(await screen.findByTestId('tx-row-bare1'));
    await screen.findByTestId('debts-assign-options');
    fireEvent.click(screen.getByTestId(`debts-assign-${accountId}`));

    await waitFor(async () => {
      expect((await db.transactions.get('bare1'))?.linkedAccountId).toBe(accountId);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('empty payment fields estimate from ≥3 payments; the add-payment door pre-stages the loan', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    const card = await createLoan('Car loan', '5000');
    const accountId = card.getAttribute('data-testid')!.replace('debt-card-', '');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    const base = { accountId: 'demo_main', currency: 'EUR', needsReview: 0 as const, txType: 'debtPayment' as const, catId: 'loanRepayment', linkedAccountId: accountId };
    await repo.upsert('transaction', 'demo_space', 'pay1', { ...base, date: '2026-04-01', amountCents: -25_000, merchant: 'Termijn' });
    await repo.upsert('transaction', 'demo_space', 'pay2', { ...base, date: '2026-05-01', amountCents: -25_000, merchant: 'Termijn' });
    await repo.upsert('transaction', 'demo_space', 'pay3', { ...base, date: '2026-06-01', amountCents: -25_000, merchant: 'Termijn' });
    // the balance was typed a while ago: a payment of today moves it (one of the very day it was typed would not)
    await repo.upsert('account', 'demo_space', accountId, { balanceAsOf: '2026-01-01', openingDate: '2026-01-02' });

    // the list card dates the payoff from the same estimate as the loan's page
    await waitFor(() => expect(screen.getByTestId(`debt-card-${accountId}`).textContent).toMatch(/free by/));
    const listed = screen.getByTestId(`debt-card-${accountId}`).textContent!.match(/free by (.+)$/)![1];

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    expect(screen.getByTestId('debtdetail-projection').textContent).toContain(listed.split(' ').at(-1)!);
    const estimate = await screen.findByTestId('debtdetail-estimate');
    expect(estimate.textContent).toMatch(/250/);
    expect(estimate.textContent).toMatch(/estimated from payments/);
    expect(screen.getByTestId('debtdetail-projection')).toBeTruthy();

    fireEvent.click(screen.getByTestId('debtdetail-add-payment'));
    await screen.findByTestId('txform-save');
    await waitFor(() => expect(screen.getByTestId('txform-counter').textContent).toContain('Car loan'));
    expect((screen.getByTestId('txform-merchant') as HTMLInputElement).value).toBe('Car loan');
    // #693: a payment typed here that is more than the loan still owes says so before it is saved
    expect(screen.queryByTestId('txform-loan-over')).toBeNull();
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '6000' } });
    expect((await screen.findByTestId('txform-loan-over')).textContent).toBe('€1,000.00 more than Car loan still owes (€5,000.00 left)');
    fireEvent.change(screen.getByTestId('txform-amount'), { target: { value: '5000' } });
    await waitFor(() => expect(screen.queryByTestId('txform-loan-over')).toBeNull());
    db.close();
  }, 15_000);

  it('#683: a loan paid back whenever stores no plan, says so on the card and the detail, and never estimates one from its payments', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    fireEvent.click(await screen.findByTestId('debts-add'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Loan from family' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '3000' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-payment'), { target: { value: '100' } });
    // "Flexible" is one of the rhythms
    expect(screen.getByTestId('chooser-acctform-every-month').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('chooser-acctform-every-flexible'));
    expect(screen.getByTestId('chooser-acctform-every-flexible').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('chooser-acctform-every-month').getAttribute('aria-pressed')).toBe('false');
    // no amount, no due day to ask
    expect(screen.queryByTestId('chooser-acctform-payment')).toBeNull();
    expect(screen.queryByTestId('chooser-acctform-payday')).toBeNull();
    expect(screen.getByTestId('chooser-acctform-flexible-note').textContent).toBe('No fixed payment — paid back whenever');
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));

    const db = new MunniDB('munni_demo');
    const account = await waitFor(async () => {
      const row = (await db.accounts.toArray()).find((a) => a.name === 'Loan from family');
      expect(row?.paymentCents).toBe(0);
      return row!;
    }, { timeout: 5000 });
    expect(account.paymentEvery).toBeUndefined();
    expect(account.paymentDay).toBeUndefined();
    const card = await screen.findByTestId(`debt-card-${account.id}`);
    expect(card.textContent).toContain('No fixed payment');
    expect(card.textContent).not.toMatch(/free by/);

    const repo = demoRepo(db);
    const base = { accountId: 'demo_main', currency: 'EUR', needsReview: 0 as const, txType: 'debtPayment' as const, catId: 'loanRepayment', linkedAccountId: account.id };
    await repo.upsert('transaction', 'demo_space', 'fam1', { ...base, date: '2026-04-01', amountCents: -25_000, merchant: 'Terug' });
    await repo.upsert('transaction', 'demo_space', 'fam2', { ...base, date: '2026-05-01', amountCents: -25_000, merchant: 'Terug' });
    await repo.upsert('transaction', 'demo_space', 'fam3', { ...base, date: '2026-06-01', amountCents: -25_000, merchant: 'Terug' });

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    await waitFor(() => expect(screen.getByTestId('debtdetail-payments').textContent).toMatch(/Terug/));
    const noPlan = screen.getByTestId('debtdetail-no-plan');
    expect(noPlan.textContent).toBe('No fixed payment · paid back whenever');
    expect(screen.queryByTestId('debtdetail-estimate')).toBeNull();
    expect(screen.queryByTestId('debtdetail-projection')).toBeNull();
    // the stored 0 never renders as a stray number beside it
    expect([...noPlan.parentElement!.childNodes].map((node) => node.textContent)).not.toContain('0');
    db.close();
  }, 20_000);

  it('#683: the loan editor turns a fixed payment into "paid back whenever" and back', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    const card = await createLoan('Car loan', '5000', undefined, '250');
    const accountId = card.getAttribute('data-testid')!.replace('debt-card-', '');
    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');

    fireEvent.click(screen.getByTestId('debtdetail-edit'));
    const flexible = await screen.findByTestId('acctedit-every-flexible');
    expect(flexible.getAttribute('aria-pressed')).toBe('false');
    fireEvent.change(screen.getByTestId('acctedit-payday'), { target: { value: '15' } });
    fireEvent.click(flexible);
    expect(screen.queryByTestId('acctedit-payment')).toBeNull();
    fireEvent.click(screen.getByTestId('acctedit-save'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await db.accounts.get(accountId);
      expect(row?.paymentCents).toBe(0);
      expect(row?.paymentEvery ?? undefined).toBeUndefined();
      expect(row?.paymentDay ?? undefined).toBeUndefined();
    }, { timeout: 5000 });
    await screen.findByTestId('debtdetail-no-plan');

    fireEvent.click(screen.getByTestId('debtdetail-edit'));
    await waitFor(() => expect(screen.getByTestId('acctedit-every-flexible').getAttribute('aria-pressed')).toBe('true'));
    // any other rhythm brings the amount back
    fireEvent.click(screen.getByTestId('acctedit-every-month'));
    fireEvent.change(await screen.findByTestId('acctedit-payment'), { target: { value: '300' } });
    fireEvent.click(screen.getByTestId('acctedit-save'));
    await waitFor(async () => {
      const row = await db.accounts.get(accountId);
      expect(row).toMatchObject({ paymentCents: 30_000, paymentEvery: 'month' });
    }, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('debtdetail-no-plan')).toBeNull());
    db.close();
  }, 20_000);

  it('found-payments links history to the loan; pre-anchor rows count only on request', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    // drain the boot chain: its late bare-row fold could win the apply's link by LWW
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const card = await createLoan('Car loan', '5000');
    const accountId = card.getAttribute('data-testid')!.replace('debt-card-', '');

    // yesterday's payment predates the loan's balance date (typed today): linking must not move the number
    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    const y = new Date(Date.now() - 86_400_000);
    const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
    await repo.upsert('transaction', 'demo_space', 'oldpay', {
      accountId: 'demo_main', date: yesterday, amountCents: -15_000, merchant: 'Aflossing',
      currency: 'EUR', needsReview: 0, catId: 'loanRepayment',
    });

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    await screen.findByTestId('loanmatch-pick-oldpay');
    // the strong-match pre-check settles an effect tick after the row
    await waitFor(() => expect((screen.getByTestId('loanmatch-pick-oldpay') as HTMLInputElement).checked).toBe(true));
    expect(screen.getByTestId('loanmatch-old-caption').textContent).toContain('Deducts');
    expect(screen.getByTestId('loanmatch-count-oldpay').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('loanmatch-apply').textContent).toBe('Link 1 payment');
    fireEvent.click(screen.getByTestId('loanmatch-apply'));

    await waitFor(async () => {
      expect((await db.transactions.get('oldpay'))?.linkedAccountId).toBe(accountId);
    }, { timeout: 5000 });
    // linked but NOT counted: the typed balance already contained it
    expect((await shownBalance(db, accountId))).toBe(-500_000);

    cleanup();
    renderApp('/transactions/oldpay');
    fireEvent.click(await screen.findByTestId('tx-detail-loan-count', {}, { timeout: 5000 }));
    await waitFor(async () => {
      expect((await shownBalance(db, accountId))).toBe(-485_000);
    }, { timeout: 5000 });
    expect((await db.transactions.get('oldpay'))?.loanCounted).toBe(1);
    db.close();
  }, 20_000);

  it('#286 r3: flipping the trailing Deducts switch subtracts a pre-anchor payment at apply', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    // drain the boot chain: its late bare-row fold could win the apply's link by LWW
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const card = await createLoan('Car loan', '5000');
    const accountId = card.getAttribute('data-testid')!.replace('debt-card-', '');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    const y = new Date(Date.now() - 86_400_000);
    const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
    await repo.upsert('transaction', 'demo_space', 'oldpay2', {
      accountId: 'demo_main', date: yesterday, amountCents: -15_000, merchant: 'Aflossing',
      currency: 'EUR', needsReview: 0, catId: 'loanRepayment',
    });

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    await screen.findByTestId('loanmatch-pick-oldpay2');
    await waitFor(() => expect((screen.getByTestId('loanmatch-pick-oldpay2') as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByTestId('loanmatch-count-oldpay2'));
    expect(screen.getByTestId('loanmatch-count-oldpay2').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByTestId('loanmatch-apply'));

    await waitFor(async () => {
      expect((await db.transactions.get('oldpay2'))?.loanCounted).toBe(1);
      // counted: the pre-anchor payment lowers the loan (−5000 → −4850)
      expect((await shownBalance(db, accountId))).toBe(-485_000);
    }, { timeout: 5000 });
    db.close();
  }, 20_000);

  it('a paid-off loan archives from the detail; a card stops tracking instead', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    const card = await createLoan('Car loan', '5000');
    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');

    fireEvent.click(screen.getByTestId('debtdetail-archive'));
    await waitFor(() => expect(screen.getByTestId('debtdetail-archive').textContent).toContain('Reopen'));
    cleanup();
    renderApp('/debts');
    // #697: it folds away under "Paid off this year" and is no card until the fold is opened
    const toggle = await screen.findByTestId('debts-paidoff-toggle', undefined, { timeout: 5000 });
    expect(toggle.textContent).toBe('Paid off this year · 1');
    expect(document.querySelector('[data-testid^="debt-card-"]')).toBeNull();
    expect(screen.queryByTestId('debts-overview')).toBeNull();
    fireEvent.click(toggle);
    const archived = await waitFor(() => {
      const el = document.querySelector('[data-testid^="debt-card-"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(archived.className).toContain('bg-transparent');
    expect(archived.className).not.toContain('opacity');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  }, 15_000);

  it('marking a loan paid off that the device cannot store says so and leaves the loan open', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    fireEvent.click(await createLoan('Boat loan', '3000'));
    await screen.findByTestId('debtdetail-hero');
    const upsert = Repo.prototype.upsert;
    const refused = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<Repo['upsert']>) {
      if (args[0] === 'account' && 'archived' in args[3]) return Promise.reject(new Error('storage full'));
      return upsert.apply(this, args);
    } as Repo['upsert']);

    fireEvent.click(screen.getByTestId('debtdetail-archive'));

    expect(await screen.findByTestId('debtdetail-archive-failed')).toBeTruthy();
    refused.mockRestore();
    expect(screen.getByTestId('debtdetail-archive').textContent).not.toContain('Reopen');
  }, 15_000);

  it('#697: a loan paid off in an earlier year is gone from the list; this year’s wait behind the fold, open loans stay', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    const loan = { type: 'loan', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 } as const;
    const at = (iso: string) => encodeHlc({ wallMs: new Date(iso).getTime(), counter: 0, deviceId: 't' });
    const lastYear = `${new Date().getFullYear() - 1}-06-15T12:00:00`;
    await repo.upsert('account', 'demo_space', 'loan-open', { ...loan, name: 'Open loan', balanceCents: -50_000 });
    await repo.upsert('account', 'demo_space', 'loan-now', { ...loan, name: 'Paid this year', archived: 1 });
    await repo.upsertStamped('demo_space', [{ entity: 'account', entityId: 'loan-old', fields: { ...loan, name: 'Paid last year', archived: 1 }, hlc: at(lastYear) }]);
    await screen.findByTestId('debt-card-loan-open');
    expect(await screen.findByTestId('debts-paidoff-toggle')).toHaveProperty('textContent', 'Paid off this year · 1');
    expect(screen.queryByTestId('debt-card-loan-now')).toBeNull();
    fireEvent.click(screen.getByTestId('debts-paidoff-toggle'));
    expect(await screen.findByTestId('debt-card-loan-now')).toBeTruthy();
    expect(screen.queryByTestId('debt-card-loan-old')).toBeNull();
    fireEvent.click(screen.getByTestId('debts-paidoff-toggle'));
    await waitFor(() => expect(screen.queryByTestId('debt-card-loan-now')).toBeNull());
    db.close();
  }, 15_000);

  it('#286 r2: a loan created WITH matching history still auto-offers the sheet', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    // drain the boot chain before seeding: its late bare-row fold would link the seed
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await repo.upsert('transaction', 'demo_space', 'prepay', {
      accountId: 'demo_main', date: '2026-08-01', amountCents: -15_000, merchant: 'Aflossing',
      currency: 'EUR', needsReview: 0, catId: 'loanRepayment',
    });
    // the live queries must have folded the row in before the create begins
    await screen.findByTestId('debts-unassigned');

    fireEvent.click(screen.getByTestId('debts-add'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Car loan' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '5000' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));

    // awaited: a floating find leaked a rejection into later specs
    expect(await screen.findByTestId('loanmatch-pick-prepay')).toBeTruthy();
    db.close();
  }, 15_000);

  it('#286 r2: manual Find payments with nothing to link shows one quiet line only', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    const card = await createLoan('Car loan', '5000');
    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    const empty = await screen.findByTestId('loanmatch-empty');
    expect(empty.textContent).toBe('No transactions found to link.');
    expect(screen.queryByTestId('loanmatch-hint')).toBeNull();
    expect(screen.queryByTestId('loanmatch-apply')).toBeNull();
  }, 15_000);

  it('#286 r3: the pinned footer sums deducting picks; the row face toggles the pick', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    // drain the boot chain before seeding: its late bare-row fold would link the seed
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const card = await createLoan('Car loan', '5000');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await seedPayment(repo, 'sum1', isoDayOffset(-1));

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    await screen.findByTestId('loanmatch-pick-sum1');
    await waitFor(() => expect((screen.getByTestId('loanmatch-pick-sum1') as HTMLInputElement).checked).toBe(true));

    expect(screen.getByTestId('loanmatch-summary').textContent).toContain('1 selected');
    expect(screen.getByTestId('loanmatch-deduct-sum').textContent).toMatch(/0\.00/);
    expect(screen.getByTestId('loanmatch-new-balance').textContent).toMatch(/5.000\.00.*→.*5.000\.00/);

    fireEvent.click(screen.getByTestId('loanmatch-count-sum1'));
    expect(screen.getByTestId('loanmatch-deduct-sum').textContent).toMatch(/150\.00/);
    expect(screen.getByTestId('loanmatch-new-balance').textContent).toMatch(/4.850\.00/);

    fireEvent.click(screen.getByTestId('tx-row-sum1'));
    expect((screen.getByTestId('loanmatch-pick-sum1') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByTestId('loanmatch-summary').textContent).toContain('0 selected');
    expect(screen.getByTestId('loanmatch-deduct-sum').textContent).toMatch(/0\.00/);
    fireEvent.click(screen.getByTestId('tx-row-sum1'));
    expect((screen.getByTestId('loanmatch-pick-sum1') as HTMLInputElement).checked).toBe(true);
    db.close();
  }, 20_000);

  it('#286 r3: original == current balance auto-deducts every candidate; apply moves the number', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    // the loan still stands at its full size, so found payments must deduct
    const card = await createLoan('Car loan', '5000', undefined, undefined, '5000');
    const accountId = card.getAttribute('data-testid')!.replace('debt-card-', '');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await seedPayment(repo, 'auto1', isoDayOffset(-1));

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    await screen.findByTestId('loanmatch-pick-auto1');
    await waitFor(() => expect(screen.getByTestId('loanmatch-count-auto1').getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByTestId('loanmatch-new-balance').textContent).toMatch(/4.850\.00/);

    fireEvent.click(screen.getByTestId('loanmatch-apply'));
    await waitFor(async () => {
      expect((await db.transactions.get('auto1'))?.linkedAccountId).toBe(accountId);
      expect((await shownBalance(db, accountId))).toBe(-485_000);
    }, { timeout: 5000 });
    // #509: a loan typed at its original amount carries no balance date — every payment counts by itself
    expect((await db.accounts.get(accountId))?.balanceAsOf ?? undefined).toBeUndefined();
    db.close();
  }, 20_000);

  it('#286 r3: select-all and deduct-all sweep both columns', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const card = await createLoan('Car loan', '5000');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await seedPayment(repo, 'bulk1', isoDayOffset(-1));
    await seedPayment(repo, 'bulk2', isoDayOffset(-2));

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    await screen.findByTestId('loanmatch-pick-bulk2');
    await waitFor(() => expect((screen.getByTestId('loanmatch-pick-bulk1') as HTMLInputElement).checked).toBe(true));

    const pickAll = screen.getByTestId('loanmatch-pick-all');
    expect(pickAll.dataset.state).toBe('all');
    fireEvent.click(pickAll);
    expect(screen.getByTestId('loanmatch-summary').textContent).toContain('0 selected');
    expect((screen.getByTestId('loanmatch-pick-bulk1') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(pickAll);
    expect(screen.getByTestId('loanmatch-summary').textContent).toContain('2 selected');

    fireEvent.click(screen.getByTestId('loanmatch-deduct-all'));
    expect(screen.getByTestId('loanmatch-count-bulk1').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('loanmatch-count-bulk2').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('loanmatch-deduct-sum').textContent).toMatch(/300\.00/);
    fireEvent.click(screen.getByTestId('loanmatch-deduct-all'));
    expect(screen.getByTestId('loanmatch-count-bulk1').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('loanmatch-deduct-sum').textContent).toMatch(/0\.00/);
    db.close();
  }, 20_000);

  it('#286 r3: a post-anchor row wears a disabled always-on deduct switch', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const card = await createLoan('Car loan', '5000');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await seedPayment(repo, 'newpay', isoDayOffset(1));

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    await screen.findByTestId('loanmatch-pick-newpay');
    await waitFor(() => expect((screen.getByTestId('loanmatch-pick-newpay') as HTMLInputElement).checked).toBe(true));

    const sw = screen.getByTestId('loanmatch-count-newpay');
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByTestId('loanmatch-old-caption')).toBeNull();
    expect(screen.getByTestId('loanmatch-deduct-all').getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('loanmatch-new-balance').textContent).toMatch(/4.850\.00/);
    db.close();
  }, 20_000);

  it('#286 r3: dismissing with candidates asks first; discard closes without linking', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const card = await createLoan('Car loan', '5000');

    const db = new MunniDB('munni_demo');
    const repo = demoRepo(db);
    await seedPayment(repo, 'guard1', isoDayOffset(-1));

    fireEvent.click(card);
    await screen.findByTestId('debtdetail-hero');
    fireEvent.click(screen.getByTestId('debtdetail-find-payments'));
    await screen.findByTestId('loanmatch-pick-guard1');
    await waitFor(() => expect((screen.getByTestId('loanmatch-pick-guard1') as HTMLInputElement).checked).toBe(true));

    fireEvent.keyDown(window, { key: 'Escape' });
    await screen.findByTestId('sheet-discard');
    fireEvent.click(screen.getByTestId('sheet-keep-editing'));
    expect((screen.getByTestId('loanmatch-pick-guard1') as HTMLInputElement).checked).toBe(true);

    // test-mode sheets stay mounted: the emptied candidate list is the observable, not the sheet's absence
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('sheet-discard'));
    await waitFor(() => expect(screen.queryByTestId('loanmatch-pick-guard1')).toBeNull());
    expect((await db.transactions.get('guard1'))?.linkedAccountId).toBeUndefined();
    expect((await db.accounts.toArray()).find((a) => a.name === 'Car loan')?.balanceCents).toBe(-500_000);
    db.close();
  }, 20_000);
});

describe('loan match candidates', () => {
  const payment = (id: string, amountCents: number, currency: string) =>
    ({ id, accountId: 'acc-pay', date: '2026-11-02', amountCents: -amountCents, currency, merchant: 'Garage', deleted: 0 }) as unknown as SpaceTx;
  const matched = (paymentCents: number, currency: string, amounts: number[]) =>
    loanMatchCandidates(
      { id: 'loan-1', name: 'Car', paymentCents, currency },
      amounts.map((cents) => payment(`tx-${cents}`, cents, currency)),
    ).map((hit) => hit.tx.amountCents);

  it('a payment near the loan’s instalment counts as it: a tenth off, and at least half a unit of the loan’s currency', () => {
    expect(matched(100, 'EUR', [150, 151])).toEqual([-150]);
    expect(matched(100, 'JPY', [110, 111])).toEqual([-110]);
    expect(matched(1_000, 'KWD', [1_500, 1_501])).toEqual([-1_500]);
  });
});
