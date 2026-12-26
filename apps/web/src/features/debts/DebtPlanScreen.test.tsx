// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '@/test/harness';
import { settingsArrived } from '@/lib/settingsBus';
import { holdReads } from '@/test/lateData';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';

const demoRepo = (db: MunniDB) => new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });

/** two loans the three orders disagree on: the card carries the higher rate, the car the smaller balance */
/** the loans in the space's currency: a plan walks one currency, and the demo profile holds no rate */
async function seedLoans(currency = 'EUR') {
  const db = new MunniDB('munni_demo');
  const repo = demoRepo(db);
  await repo.upsert('account', 'demo_space', 'loan-car', {
    name: 'Car loan', type: 'loan', source: 'manual', currency, balanceCents: -400_000,
    interestPctYear: 5, paymentCents: 20_000, paymentEvery: 'month',
  });
  await repo.upsert('account', 'demo_space', 'loan-card', {
    name: 'Credit card', type: 'credit', source: 'manual', currency, balanceCents: -600_000,
    interestPctYear: 12, paymentCents: 15_000, paymentEvery: 'month', trackAsDebt: 1,
  });
  db.close();
}

const orderNames = () =>
  [...screen.getByTestId('debtplan-order').querySelectorAll('[data-testid^="debtplan-order-"]')].map((el) => (el as HTMLElement).textContent ?? '');

describe('Payoff planner (#413)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('names the debt-free month, orders the loans per strategy, compares the three, and reacts to an extra per month', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-hero');
    expect((await screen.findByTestId('debtplan-free')).textContent).toMatch(/Debt-free/);
    await waitFor(() => expect(orderNames()[0]).toMatch(/Credit card/));
    expect(orderNames()[1]).toMatch(/Car loan/);
    expect(screen.getByTestId('debtplan-order-loan-card').textContent).toMatch(/12% interest/);
    expect(screen.getByTestId('debtplan-order-loan-card').textContent).toMatch(/paid off/);
    for (const s of ['avalanche', 'snowball', 'tsunami']) expect(screen.getByTestId(`debtplan-compare-${s}`).textContent).toMatch(/free .+ · €/);
    fireEvent.click(screen.getByTestId('debtplan-strategy-snowball'));
    await waitFor(() => expect(orderNames()[0]).toMatch(/Car loan/));
    expect(screen.getByTestId('debtplan-strategy-snowball').getAttribute('aria-pressed')).toBe('true');
    const before = screen.getByTestId('debtplan-hero').textContent;
    fireEvent.click(screen.getByTestId('debtplan-extra-chip-10000'));
    await waitFor(() => expect(screen.getByTestId('debtplan-vs').textContent).toMatch(/months earlier/));
    expect(screen.getByTestId('debtplan-hero').textContent).not.toBe(before);
    expect((screen.getByTestId('debtplan-extra') as HTMLInputElement).value).toBe('100.00');
    fireEvent.click(screen.getByTestId('debtplan-ladder-2500'));
    await waitFor(() => expect((screen.getByTestId('debtplan-extra') as HTMLInputElement).value).toBe('125.00'));
    expect(screen.getByTestId('debtplan-chart')).toBeTruthy();
    cleanup();
    renderApp('/debts/plan');
    await screen.findByTestId('debtplan-hero');
    expect(screen.getByTestId('debtplan-strategy-snowball').getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByTestId('debtplan-extra') as HTMLInputElement).value).toBe('125.00');
    expect((screen.getByTestId('debtplan-lump') as HTMLInputElement).placeholder).toBe('0.00');
  }, 20_000);

  it('the extra per month is written in whole units of the plan’s currency, and a preset is whole units of it: 100 yen, 100 dinar', async () => {
    for (const [currency, chip, shown] of [['JPY', '100', '100'], ['KWD', '100000', '100.000']]) {
      indexedDB.deleteDatabase('munni_demo');
      renderApp('/debts/plan');
      await screen.findByTestId('screen-debtplan');
      const db = new MunniDB('munni_demo');
      await demoRepo(db).upsert('space', 'demo_space', 'demo_space', { currency });
      db.close();
      await seedLoans(currency);
      fireEvent.click(await screen.findByTestId(`debtplan-extra-chip-${chip}`));
      await waitFor(() => expect((screen.getByTestId('debtplan-extra') as HTMLInputElement).value).toBe(shown));
      expect(screen.getByTestId('debtplan-extra').getAttribute('aria-label')).toBe(`Extra per month (${currency})`);
      // the code a person sees beside each amount field of the plan
      expect(screen.getByTestId('currency-of-debtplan-extra').textContent).toBe(currency);
      expect(screen.getByTestId('currency-of-debtplan-lump').textContent).toBe(currency);
      expect(screen.queryByTestId('switched-debtplan-extra')).toBeNull();
      cleanup();
      // opened again, the kept extra is written once the space has said its currency
      renderApp('/debts/plan');
      await screen.findByTestId('debtplan-hero');
      await waitFor(() => expect((screen.getByTestId('debtplan-extra') as HTMLInputElement).value).toBe(shown));
      cleanup();
    }
  }, 30_000);

  it('a loan in another currency than the space\'s, with no rate known, is left out of the plan and named as not counted', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    const db = new MunniDB('munni_demo');
    await demoRepo(db).upsert('account', 'demo_space', 'loan-usd', {
      name: 'Dollar loan', type: 'loan', source: 'manual', currency: 'USD', balanceCents: -300_000, interestPctYear: 7, paymentCents: 10_000, paymentEvery: 'month',
    });
    db.close();
    await waitFor(() => expect(screen.getByTestId('debtplan-not-counted')).toBeTruthy(), { timeout: 5000 });
    await waitFor(() => expect(orderNames()).toHaveLength(2));
    expect(orderNames().join(' ')).not.toMatch(/Dollar loan/);
  });

  it('tsunami: the weight chips write to the loan and the heaviest goes first', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-hero');
    fireEvent.click(screen.getByTestId('debtplan-strategy-tsunami'));
    await screen.findByTestId('debtplan-stress-loan-car-5');
    // unranked: both sit in the middle, the rate decides — the card first. Waited for: the car loan's chips can stand
    // before the card's row is read
    await waitFor(() => expect(orderNames()[0]).toMatch(/Credit card/));
    fireEvent.click(screen.getByTestId('debtplan-stress-loan-car-5'));
    await waitFor(() => expect(orderNames()[0]).toMatch(/Car loan/));
    expect(screen.getByTestId('debtplan-stress-loan-car-5').getAttribute('aria-pressed')).toBe('true');
    const db = new MunniDB('munni_demo');
    try {
      await waitFor(async () => expect((await db.accounts.get('loan-car'))?.debtStress).toBe(5));
      // un-ticking clears with null — an undefined field would vanish from the synced op
      fireEvent.click(screen.getByTestId('debtplan-stress-loan-car-5'));
      await waitFor(async () => expect((await db.accounts.get('loan-car'))?.debtStress).toBeNull());
    } finally {
      db.close();
    }
  }, 15_000);

  it('a payment that does not beat its interest is flagged and the plan says so', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    const db = new MunniDB('munni_demo');
    await demoRepo(db).upsert('account', 'demo_space', 'loan-trap', {
      name: 'Trap', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -1_000_000, interestPctYear: 24, paymentCents: 10_000, paymentEvery: 'month',
    });
    db.close();
    await screen.findByTestId('debtplan-hero');
    expect((await screen.findByTestId('debtplan-free')).textContent).toMatch(/Not paid off at this pace/);
    expect(screen.getByTestId('debtplan-order-loan-trap').textContent).toMatch(/never at this payment/);
    fireEvent.click(screen.getByTestId('debtplan-extra-chip-25000'));
    await waitFor(() => expect(screen.getByTestId('debtplan-free').textContent).toMatch(/Debt-free/));
  });

  it('#683: a loan paid back whenever is no payment losing to its interest — it says so, and an extra pays it off', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    const db = new MunniDB('munni_demo');
    await demoRepo(db).upsert('account', 'demo_space', 'loan-family', {
      name: 'Family loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -300_000, paymentCents: 0,
    });
    db.close();
    await screen.findByTestId('debtplan-hero');
    await waitFor(() => expect(screen.getByTestId('debtplan-hero').textContent).toMatch(/no fixed payment is paid off by what you add/));
    const card = () => screen.getByTestId('debtplan-order-loan-family').textContent;
    expect(screen.getByTestId('debtplan-debt-end-loan-family').textContent).toMatch(/No fixed payment/);
    expect(card()).not.toMatch(/never/);
    expect(screen.getByTestId('debtplan-debt-numbers-loan-family').textContent).toMatch(/Up to you/);
    fireEvent.click(screen.getByTestId('debtplan-debt-extra-chip-loan-family-5000'));
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-end-loan-family').textContent).toMatch(/paid off/));
  }, 15_000);

  it('one chart for all debts, one per debt: an extra aimed at one debt moves its end, the hero and the budget, and survives a reopen (user 2026-10-08)', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-hero');
    await screen.findByTestId('debtplan-order-loan-car');
    // both seeded loans are in once the scale reads their total (the live query lands the writes one by one)
    await waitFor(() => expect(screen.getByTestId('debtplan-chart-scale').textContent).toMatch(/€10K/));
    expect(screen.getByTestId('debtplan-chart').querySelectorAll('path')).toHaveLength(2);
    expect(screen.getByTestId('debtplan-chart-baseline').getAttribute('stroke-dasharray')).toBe('5 4');
    expect(screen.getByTestId('debtplan-chart-plan').getAttribute('stroke-dasharray')).toBeNull();
    expect(screen.getByTestId('debtplan-chart-legend').textContent).toMatch(/Minimums only · free/);
    expect(screen.getByTestId('debtplan-debt-chart-loan-car').querySelectorAll('path')).toHaveLength(2);
    expect(screen.getByTestId('debtplan-debt-legend-loan-car').textContent).toMatch(/Payment \+ extra.*Minimum alone · free/);
    // #698: the amounts stand on a scale at the left edge, short enough for its gutter
    expect([...screen.getByTestId('debtplan-chart-scale').querySelectorAll('text')].map((el) => el.textContent)).toEqual(['€10K', '€5K', '€0']);
    expect(screen.getByTestId('debtplan-debt-chart-loan-car-scale').textContent).toMatch(/€4K/);
    const labels = [...screen.getByTestId('debtplan-chart-marks').querySelectorAll('text')].map((el) => el.textContent);
    expect(labels.length).toBeGreaterThan(1);
    expect(labels.length).toBeLessThanOrEqual(7);
    expect(new Set(labels).size).toBe(labels.length);
    const endBefore = screen.getByTestId('debtplan-debt-end-loan-car').textContent;
    const heroBefore = screen.getByTestId('debtplan-hero').textContent;
    expect(screen.getByTestId('currency-of-debtplan-debt-extra-loan-car').textContent).toBe('EUR');
    fireEvent.change(screen.getByTestId('debtplan-debt-extra-loan-car'), { target: { value: '100' } });
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-end-loan-car').textContent).not.toBe(endBefore));
    expect(screen.getByTestId('debtplan-hero').textContent).not.toBe(heroBefore);
    // the budget line counts it: minimums 350 + the car's 100
    expect(screen.getByTestId('debtplan-budget').textContent).toMatch(/450/);
    fireEvent.click(screen.getByTestId('debtplan-debt-extra-chip-loan-car-5000'));
    await waitFor(() => expect((screen.getByTestId('debtplan-debt-extra-loan-car') as HTMLInputElement).value).toBe('50.00'));
    expect(screen.getByTestId('debtplan-debt-extra-chip-loan-car-5000').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('debtplan-budget').textContent).toMatch(/400/);
    fireEvent.change(screen.getByTestId('debtplan-lump'), { target: { value: '9900' } });
    await waitFor(() =>
      expect([...screen.getByTestId('debtplan-chart-marks').querySelectorAll('text')].some((el) => /’[0-9]{2}$/.test(el.textContent ?? ''))).toBe(true),
    );
    cleanup();
    renderApp('/debts/plan');
    await screen.findByTestId('debtplan-hero');
    expect(((await screen.findByTestId('debtplan-debt-extra-loan-car')) as HTMLInputElement).value).toBe('50.00');
  }, 20_000);

  it('each card walks its loan alone (user 2026-10-09): the slider moves one card’s chart and numbers, the other card stands still, the combined plan above counts the extra', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-hero');
    await screen.findByTestId('debtplan-order-loan-car');
    // the live query lands the two seeded loans one by one: the card's own block says both are in
    await screen.findByTestId('debtplan-debt-end-loan-card');
    const carEnd = screen.getByTestId('debtplan-debt-end-loan-car').textContent;
    const carPath = screen.getByTestId('debtplan-debt-chart-plan-loan-car').getAttribute('d');
    const carNumbers = screen.getByTestId('debtplan-debt-numbers-loan-car').textContent;
    const cardEnd = screen.getByTestId('debtplan-debt-end-loan-card').textContent;
    const cardPath = screen.getByTestId('debtplan-debt-chart-plan-loan-card').getAttribute('d');
    const heroBefore = screen.getByTestId('debtplan-hero').textContent;
    const numbers = screen.getByTestId('debtplan-debt-numbers-loan-card').textContent ?? '';
    expect(numbers).toMatch(/Owed now€6,000\.00/);
    expect(numbers).toMatch(/Per month€150\.00/);
    expect(numbers).toMatch(/Interest rate12%/);
    expect(numbers).toMatch(/Interest to pay€[1-9]/);
    expect(numbers).toMatch(/Paid off.+[0-9]{4}[0-9]+ months/);
    expect(numbers).toMatch(/no extra yet/);
    // #539: no extra yet, and still every fact has its sub line's room
    for (const fact of screen.getByTestId('debtplan-debt-numbers-loan-card').children) expect(fact.children).toHaveLength(3);
    expect(screen.getByTestId('debtplan-debt-alone-loan-card').textContent).toMatch(/This loan on its own/);
    expect((screen.getByTestId('debtplan-debt-apply-loan-card') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('debtplan-debt-slider-loan-card'), { target: { value: '20000' } });
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-end-loan-card').textContent).not.toBe(cardEnd));
    expect(screen.getByTestId('debtplan-debt-chart-plan-loan-card').getAttribute('d')).not.toBe(cardPath);
    const moved = screen.getByTestId('debtplan-debt-numbers-loan-card').textContent ?? '';
    expect(moved).toMatch(/Per month€350\.00€150\.00 \+ €200\.00/);
    expect(moved).toMatch(/[0-9]+ months earlier€[1-9].* less interest/);
    // #539: the card kept its shape — every fact still one value line and one sub line
    for (const fact of screen.getByTestId('debtplan-debt-numbers-loan-card').children) expect(fact.children).toHaveLength(3);
    expect((screen.getByTestId('debtplan-debt-extra-loan-card') as HTMLInputElement).value).toBe('200.00');
    expect((screen.getByTestId('debtplan-debt-apply-loan-card') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('debtplan-debt-end-loan-car').textContent).toBe(carEnd);
    expect(screen.getByTestId('debtplan-debt-chart-plan-loan-car').getAttribute('d')).toBe(carPath);
    expect(screen.getByTestId('debtplan-debt-numbers-loan-car').textContent).toBe(carNumbers);
    expect(screen.getByTestId('debtplan-hero').textContent).not.toBe(heroBefore);
    expect(screen.getByTestId('debtplan-overall-numbers').textContent).toMatch(/Per month€550\.00€350\.00/);
    expect(screen.getByTestId('debtplan-overall-numbers').textContent).toMatch(/Owed now€10,000\.00/);
    expect(screen.getByTestId('debtplan-overall-saved').textContent).toMatch(/months earlier/);
  }, 20_000);

  it.each([
    ['en', '1 month', '2 months', '1 month earlier', 'months'],
    ['nl', '1 maand', '2 maanden', '1 maand eerder', 'maanden'],
    ['tr', '1 ay', '2 ay', '1 ay erken', 'aylar'],
  ])('a single month reads as one: a debt two months away that an extra brings a month nearer (%s)', async (lang, one, many, earlier, plural) => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    const db = new MunniDB('munni_demo');
    await demoRepo(db).upsert('account', 'demo_space', 'loan-bike', {
      name: 'Bike', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -40_000, interestPctYear: 0, paymentCents: 20_000, paymentEvery: 'month',
    });
    db.close();
    localStorage.setItem('munni_lang', lang);
    act(() => settingsArrived());
    await waitFor(() => expect(screen.getByTestId('debtplan-hero').textContent).toContain(`${many} · €`));
    expect(screen.getByTestId('debtplan-debt-numbers-loan-bike').textContent).toContain(many);
    // the biggest step of the ladder pays it off a month sooner
    expect(screen.getByTestId('debtplan-ladder-25000').textContent).toContain(`${one} `);
    fireEvent.change(screen.getByTestId('debtplan-debt-slider-loan-bike'), { target: { value: '20000' } });
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-numbers-loan-bike').textContent).toContain(earlier));
    expect(screen.getByTestId('debtplan-vs').textContent).toContain(`${one} `);
    expect(screen.getByTestId('debtplan-hero').textContent).toContain(`${one} · €`);
    expect(screen.getByTestId('debtplan-debt-numbers-loan-bike').textContent).not.toContain(plural);
    expect(screen.getByTestId('debtplan-hero').textContent).not.toContain(plural);
  }, 20_000);

  it('Apply writes the raised payment to the loan and logs it; the card starts over from the new minimum; a weekly payer gets the extra in its own rhythm', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    const seed = new MunniDB('munni_demo');
    await demoRepo(seed).upsert('account', 'demo_space', 'loan-week', {
      name: 'Weekly loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -300_000, interestPctYear: 6, paymentCents: 5_000, paymentEvery: 'week',
    });
    seed.close();
    await screen.findByTestId('debtplan-hero');
    await screen.findByTestId('debtplan-order-loan-week');
    fireEvent.change(screen.getByTestId('debtplan-debt-slider-loan-card'), { target: { value: '20000' } });
    await waitFor(() => expect((screen.getByTestId('debtplan-debt-apply-loan-card') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('debtplan-debt-apply-loan-card'));
    const body = await screen.findByTestId('debtplan-apply-loan-card-body');
    expect(body.textContent).toMatch(/€350\.00 per month — €150\.00 now plus €200\.00 extra/);
    fireEvent.click(screen.getByTestId('debtplan-apply-loan-card-confirm'));
    const db = new MunniDB('munni_demo');
    try {
      await waitFor(async () => expect((await db.accounts.get('loan-card'))?.paymentCents).toBe(35_000));
      await waitFor(async () =>
        expect(await db.activities.filter((row) => row.kind === 'debtPayment').first()).toMatchObject({
          detail: 'Credit card',
          fromCents: 15_000,
          amountCents: 35_000,
        }),
      );
    } finally {
      db.close();
    }
    await waitFor(() => expect((screen.getByTestId('debtplan-debt-extra-loan-card') as HTMLInputElement).value).toBe(''));
    expect((screen.getByTestId('debtplan-debt-slider-loan-card') as HTMLInputElement).value).toBe('0');
    expect((screen.getByTestId('debtplan-debt-apply-loan-card') as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-numbers-loan-card').textContent).toMatch(/Per month€350\.00/));
    expect(screen.getByTestId('debtplan-budget').textContent).toMatch(/Minimums €766\.67/);
    // the weekly loan: €50 a month is €11.54 a week on top of its €50 a week
    fireEvent.change(screen.getByTestId('debtplan-debt-slider-loan-week'), { target: { value: '5000' } });
    await waitFor(() => expect((screen.getByTestId('debtplan-debt-apply-loan-week') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('debtplan-debt-apply-loan-week'));
    const weekly = await screen.findByTestId('debtplan-apply-loan-week-body');
    expect(weekly.textContent).toMatch(/\(Weekly\): the €50\.00 per month extra is €11\.54 per payment, so its payment becomes €61\.54 per payment — €50\.00 now plus €11\.54/);
    fireEvent.click(screen.getByTestId('debtplan-apply-loan-week-confirm'));
    const after = new MunniDB('munni_demo');
    try {
      await waitFor(async () => expect((await after.accounts.get('loan-week'))?.paymentCents).toBe(6_154));
      expect((await after.accounts.get('loan-week'))?.paymentEvery).toBe('week');
    } finally {
      after.close();
    }
  }, 20_000);

  it('a raised payment the device cannot store says so on the card and keeps the extra for another try', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-order-loan-card');
    const upsert = Repo.prototype.upsert;
    const refused = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<Repo['upsert']>) {
      if (args[0] === 'account' && 'paymentCents' in args[3]) return Promise.reject(new Error('storage full'));
      return upsert.apply(this, args);
    } as Repo['upsert']);
    fireEvent.change(screen.getByTestId('debtplan-debt-slider-loan-card'), { target: { value: '20000' } });
    await waitFor(() => expect((screen.getByTestId('debtplan-debt-apply-loan-card') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('debtplan-debt-apply-loan-card'));
    fireEvent.click(await screen.findByTestId('debtplan-apply-loan-card-confirm'));

    expect(await screen.findByTestId('debtplan-apply-failed-loan-card')).toBeTruthy();
    refused.mockRestore();
    expect((screen.getByTestId('debtplan-debt-slider-loan-card') as HTMLInputElement).value).toBe('20000');
    const db = new MunniDB('munni_demo');
    try {
      expect((await db.accounts.get('loan-card'))?.paymentCents).toBe(15_000);
      expect(await db.activities.filter((row) => row.kind === 'debtPayment').count()).toBe(0);
    } finally {
      db.close();
    }
  }, 20_000);

  it('the rollover switch (user 2026-10-09): on, a paid-off loan’s payment flows on and the plan beats the minimums with no extra; off, the plan line IS the minimums line', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-hero');
    // both loans, or the rollover has nothing to roll over (the seed lands one write at a time)
    await screen.findByTestId('debtplan-order-loan-car');
    await screen.findByTestId('debtplan-order-loan-card');
    const pathOf = (id: string) => screen.getByTestId(id).getAttribute('d');
    expect(screen.getByTestId('debtplan-rollover').getAttribute('aria-checked')).toBe('true');
    await waitFor(() => {
      expect(pathOf('debtplan-chart-plan')).not.toBe(pathOf('debtplan-chart-baseline'));
      expect(screen.getByTestId('debtplan-vs').textContent).toMatch(/months earlier/);
    });
    expect(screen.getByTestId('debtplan-rollover-hint').textContent).toMatch(/keeps €350\.00 per month flowing until the last debt is gone/);
    fireEvent.click(screen.getByTestId('debtplan-rollover'));
    await waitFor(() => {
      expect(screen.getByTestId('debtplan-rollover').getAttribute('aria-checked')).toBe('false');
      expect(pathOf('debtplan-chart-plan')).toBe(pathOf('debtplan-chart-baseline'));
    });
    expect(screen.getByTestId('debtplan-vs').textContent).toMatch(/The same as paying the minimums only/);
    expect(screen.getByTestId('debtplan-overall-saved').textContent).toMatch(/The same as paying the minimums only/);
    expect(screen.getByTestId('debtplan-rollover-hint').textContent).toMatch(/Each payment stops with its loan/);
    const free = screen.getByTestId('debtplan-overall-free').textContent;
    for (const s of ['avalanche', 'snowball', 'tsunami']) expect(screen.getByTestId(`debtplan-compare-${s}`).textContent).toContain(`free ${free}`);
    fireEvent.click(screen.getByTestId('debtplan-extra-chip-5000'));
    await waitFor(() => expect(screen.getByTestId('debtplan-vs').textContent).toMatch(/months earlier/));
    expect(pathOf('debtplan-chart-plan')).not.toBe(pathOf('debtplan-chart-baseline'));
    cleanup();
    renderApp('/debts/plan');
    await screen.findByTestId('debtplan-hero');
    expect(screen.getByTestId('debtplan-rollover').getAttribute('aria-checked')).toBe('false');
  }, 20_000);

  it('an end month instead of an amount (#514): a debt’s card works out its extra, the plan its debt-free extra; dragging by hand takes over again', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-hero');
    await screen.findByTestId('debtplan-order-loan-card');
    expect(screen.getByTestId('debtplan-debt-by-loan-card-note').textContent).toMatch(/Pick a month/);
    // the card (€6,000 at 12%, €150 a month) paid off in about two years
    const now = new Date();
    const inMonths = (n: number) => {
      const d = new Date(now.getFullYear(), now.getMonth() + n, 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    };
    // #513: a month list and a year list, which every browser has; desktop Safari has no month input
    const pickMonth = (id: string, yyyymm: string) => {
      const [year, month] = yyyymm.split('-');
      fireEvent.change(screen.getByTestId(`${id}-month`), { target: { value: month } });
      fireEvent.change(screen.getByTestId(`${id}-year`), { target: { value: year } });
    };
    pickMonth('debtplan-debt-by-loan-card', inMonths(24));
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-by-loan-card-note').textContent).toMatch(/€[1-9][0-9.,]* extra a month gets it done by/));
    const extra = Number((screen.getByTestId('debtplan-debt-extra-loan-card') as HTMLInputElement).value);
    expect(extra).toBeGreaterThan(0);
    expect(screen.getByTestId('debtplan-debt-numbers-loan-card').textContent).toMatch(/Paid off.+24 months|Paid off.+2[0-3] months/);
    pickMonth('debtplan-debt-by-loan-card', inMonths(240));
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-by-loan-card-note').textContent).toMatch(/No extra needed/));
    expect((screen.getByTestId('debtplan-debt-extra-loan-card') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByTestId('debtplan-debt-extra-chip-loan-card-5000'));
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-by-loan-card-note').textContent).toMatch(/Pick a month/));

    pickMonth('debtplan-free-by', inMonths(12));
    await waitFor(() => expect(screen.getByTestId('debtplan-free-by-note').textContent).toMatch(/extra a month gets it done by/));
    expect(Number((screen.getByTestId('debtplan-extra') as HTMLInputElement).value)).toBeGreaterThan(0);
    expect(screen.getByTestId('debtplan-overall-numbers').textContent).toMatch(/Debt-free/);
    fireEvent.click(screen.getByTestId('debtplan-extra-chip-2500'));
    await waitFor(() => expect(screen.getByTestId('debtplan-free-by-note').textContent).toMatch(/Pick a month/));
  }, 20_000);

  it('the charts end where the walks end (#513): the plan stops at its landing and the minimums line always shows its end', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await seedLoans();
    await screen.findByTestId('debtplan-hero');
    await screen.findByTestId('debtplan-order-loan-car');
    expect(screen.getByTestId('debtplan-chart-baseline-end')).toBeTruthy();
    expect(screen.getByTestId('debtplan-debt-chart-min-loan-car-end')).toBeTruthy();
    // a big extra on the card (its minimum runs over four years): the plan lands within months — its line ends at its
    // dot, and the axis breaks to run on, compressed, to the minimum's end
    fireEvent.change(await screen.findByTestId('debtplan-debt-extra-loan-card'), { target: { value: '2000' } });
    await waitFor(() => expect(screen.getByTestId('debtplan-debt-chart-loan-card-break')).toBeTruthy());
    const planEnd = Number(screen.getByTestId('debtplan-debt-chart-plan-loan-card').getAttribute('d')!.split(' ').at(-1)!.split(',')[0]);
    const minEnd = Number(screen.getByTestId('debtplan-debt-chart-min-loan-card-end').getAttribute('cx'));
    expect(planEnd).toBeLessThan(160);
    expect(minEnd).toBe(315);
  }, 20_000);

  it('no active debts: the empty state points back to Debts', async () => {
    renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    await screen.findByTestId('debtplan-empty');
    expect(screen.queryByTestId('debtplan-hero')).toBeNull();
  });

  it('the Debts screen offers the planner once a loan exists — as a tool with a teaser from the minimums, not another loan — and opens it', async () => {
    renderApp('/debts');
    await screen.findByTestId('screen-debts');
    expect(screen.queryByTestId('debts-plan')).toBeNull();
    await seedLoans();
    const card = await screen.findByTestId('debts-plan');
    expect(card.textContent).toMatch(/Tool/);
    expect(card.querySelector('progress')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('debts-plan-preview').textContent).toMatch(/At the minimums you’re free .+ — see what a little extra does/));
    fireEvent.click(card);
    await screen.findByTestId('screen-debtplan');
    await screen.findByTestId('debtplan-hero');
  });
});

  it('asks for no amount before the space has said its currency', async () => {
    const app = renderApp('/debts/plan');
    await screen.findByTestId('screen-debtplan');
    const db = new MunniDB('munni_demo');
    await demoRepo(db).upsert('space', 'demo_space', 'demo_space', { currency: 'JPY' });
    await seedLoans('JPY');
    db.close();
    fireEvent.click(await screen.findByTestId('debtplan-extra-chip-100'));
    await act(() => app.router.navigate({ to: '/debts' }));
    await screen.findByTestId('debt-card-loan-car');

    const release = holdReads('space');
    await act(() => app.router.navigate({ to: '/debts/plan' }));
    await screen.findByTestId('screen-debtplan');
    await act(async () => undefined);
    expect(screen.queryByTestId('debtplan-extra')).toBeNull();
    expect(screen.queryByTestId('debtplan-empty')).toBeNull();
    await release();
    expect(((await screen.findByTestId('debtplan-extra')) as HTMLInputElement).value).toBe('100');
  }, 20_000);
