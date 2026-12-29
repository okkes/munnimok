// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TEST_DB, renderApp, renderAppAsUser } from '@/test/harness';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';
import { MunniDB } from '@/db/schema';
import type { HoldingRow } from '@/db/types';

// #677: an account reads Coming soon; the workspace's own behaviour for an account (delayed quotes) is kept working
// for the day it opens, so its test opens the gate itself
const gate = vi.hoisted(() => ({ open: false }));
vi.mock('./portfolioGate', async (original) => {
  const real = await original<typeof import('./portfolioGate')>();
  return { usePortfolioOpen: () => gate.open || real.usePortfolioOpen() };
});

const DEGIRO_TX = [
  'Datum,Tijd,Product,ISIN,Beurs,Uitvoeringsplaats,Aantal,Koers,,Lokale waarde,,Waarde,,Wisselkoers,Transactiekosten en/of,,Totaal,,Order ID',
  '02-06-2026,09:15,ASML HOLDING,NL0010273215,EAM,,2,640,EUR,-1280,EUR,-1280.00,EUR,,-2.00,EUR,-1282.00,EUR,ord-1',
].join('\n');

async function createManualHolding(name: string, price: string, currency = 'EUR') {
  fireEvent.click(await screen.findByTestId('pf-add'));
  await screen.findByTestId('pf-name');
  await waitFor(() => expect(screen.getByTestId('pf-manual-price').getAttribute('aria-label')).toBe(`Price per unit (manual) (${currency})`));
  fireEvent.change(screen.getByTestId('pf-name'), { target: { value: name } });
  fireEvent.change(screen.getByTestId('pf-manual-price'), { target: { value: price } });
  fireEvent.click(screen.getByTestId('pf-save'));
  const row = await waitFor(
    () => {
      const el = document.querySelector('[data-testid^="pf-holding-"]');
      expect(el).toBeTruthy();
      return el!;
    },
    { timeout: 5000 },
  );
  return row;
}

describe('Portfolio (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    indexedDB.deleteDatabase(USER_TEST_DB);
    gate.open = false;
  });

  it('a manual holding with lots values the position and totals', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('screen-portfolio');
    await screen.findByTestId('pf-empty');
    // demo identity: the live symbol search never renders (no network)
    fireEvent.click(screen.getByTestId('pf-add'));
    await screen.findByTestId('pf-name');
    expect(screen.queryByTestId('pf-search')).toBeNull();
    fireEvent.click(screen.getByTestId('pf-save')); // empty name: refused with the blocker (#195)
    expect(await screen.findByTestId('pf-save-blocker')).toBeTruthy();
    fireEvent.change(screen.getByTestId('pf-name'), { target: { value: 'Garage fund' } });
    await waitFor(() => expect(screen.queryByTestId('pf-save-blocker')).toBeNull());
    fireEvent.change(screen.getByTestId('pf-manual-price'), { target: { value: '50' } });
    fireEvent.click(screen.getByTestId('pf-save'));

    const row = await waitFor(() => {
      const el = document.querySelector('[data-testid^="pf-holding-"]');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(row);
    await screen.findByTestId('pfdetail-hero');

    // buy 3 @ €40 → value 3 × €50 manual = €150, gain +€30
    fireEvent.click(screen.getByTestId('pfdetail-addlot'));
    await screen.findByTestId('pf-lot-qty');
    fireEvent.change(screen.getByTestId('pf-lot-qty'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('pf-lot-price'), { target: { value: '40' } });
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    await waitFor(() => expect(screen.getByTestId('pfdetail-value').textContent).toMatch(/€150[.,]00/), { timeout: 5000 });
    expect(screen.getByTestId('pfdetail-qty').textContent).toContain('3');

    cleanup();
    renderApp('/portfolio');
    const total = await screen.findByTestId('pf-total', {}, { timeout: 5000 });
    expect(total.textContent).toMatch(/€150[.,]00/);
    // every holding in the space's currency: nothing converted, nothing marked, nothing left out
    expect(total.textContent).not.toContain('≈');
    expect(screen.queryByTestId('pf-not-counted')).toBeNull();
  }, 15_000);

  it('a holding and a lot the device cannot store stay in their forms, which say so; the next press stores each once', async () => {
    renderApp('/portfolio');
    fireEvent.click(await screen.findByTestId('pf-add'));
    fireEvent.change(await screen.findByTestId('pf-name'), { target: { value: 'Garage fund' } });
    const mendHoldings = refuseWrites('holding');
    fireEvent.click(screen.getByTestId('pf-save'));
    expect((await screen.findByTestId('pf-save-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('pf-name') as HTMLInputElement).value).toBe('Garage fund');
    await mendHoldings();
    fireEvent.click(screen.getByTestId('pf-save'));
    fireEvent.click(await waitFor(() => {
      const rows = document.querySelectorAll('[data-testid^="pf-holding-"]');
      expect(rows).toHaveLength(1);
      return rows[0];
    }));

    fireEvent.click(await screen.findByTestId('pfdetail-addlot'));
    // an empty lot is refused with the reason under each field
    fireEvent.click(await screen.findByTestId('pf-lot-save'));
    expect((await screen.findByTestId('pf-lot-price-blocker')).textContent).toBe('Enter an amount first');
    expect(screen.getByTestId('pf-lot-qty-blocker')).toBeTruthy();
    fireEvent.change(await screen.findByTestId('pf-lot-qty'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('pf-lot-price'), { target: { value: '40' } });
    const mendLots = refuseWrites('lot');
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    expect(await screen.findByTestId('pf-lot-save-failed')).toBeTruthy();
    expect((screen.getByTestId('pf-lot-qty') as HTMLInputElement).value).toBe('3');
    await mendLots();
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="pf-lot-del-"]')).toHaveLength(1));
  }, 15_000);

  it('a worthless holding: its price can be nothing, and pieces can come for nothing; a dividend of nothing is refused', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    fireEvent.click(await createManualHolding('Old mine', '0', 'EUR'));
    fireEvent.click(await screen.findByTestId('pfdetail-addlot'));
    fireEvent.change(await screen.findByTestId('pf-lot-qty'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('pf-lot-price'), { target: { value: '0' } });
    fireEvent.click(screen.getByTestId('pf-lotkind-dividend'));
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    expect((await screen.findByTestId('pf-lot-price-blocker')).textContent).toBe('Enter an amount above zero');
    fireEvent.click(screen.getByTestId('pf-lotkind-buy'));
    expect(screen.queryByTestId('pf-lot-price-blocker')).toBeNull();
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.lots.toArray()).map((lot) => [lot.quantity, lot.priceCents, lot.totalCents])).toEqual([[3, 0, 0]]));
    expect((await db.holdings.toArray())[0].manualPriceCents).toBe(0);
    db.close();
  }, 15_000);

  it('a price finer than the currency is typed, kept, shown again and worked with whole; a price to settle is not saved', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    fireEvent.click(await createManualHolding('Coin', '1234.5678'));
    fireEvent.click(await screen.findByTestId('pfdetail-addlot'));
    fireEvent.change(await screen.findByTestId('pf-lot-qty'), { target: { value: '0.123456' } });
    const price = screen.getByTestId('pf-lot-price') as HTMLInputElement;
    fireEvent.change(price, { target: { value: '1,234' } });
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    expect(price.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(await screen.findByTestId('two-ways-pf-lot-price-fraction'));
    expect(price.value).toBe('1.234');
    fireEvent.change(price, { target: { value: '1000.0555' } });
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    // 0.123456 × 1000.0555 is 123.4628…
    await waitFor(async () => expect(await db.lots.toArray()).toMatchObject([{ quantity: 0.123456, priceCents: 100_006, priceExact: '1000.0555', totalCents: -12_346 }]));
    expect((await db.holdings.toArray())[0]).toMatchObject({ manualPriceCents: 123_457, manualPriceExact: '1234.5678' });
    await waitFor(() => expect(screen.getByTestId('pfdetail-value').textContent).toBe('€152.41'));
    expect(screen.getByTestId('pfdetail-qty').textContent).toContain('0.123456');

    fireEvent.click(screen.getByTestId('pfdetail-edit'));
    const kept = (await screen.findByTestId('pf-manual-price')) as HTMLInputElement;
    expect(kept.value).toBe('1234.5678');
    fireEvent.change(kept, { target: { value: '50' } });
    fireEvent.blur(kept);
    expect(kept.value).toBe('50.00');
    fireEvent.click(screen.getByTestId('pf-save'));
    await waitFor(async () => expect((await db.holdings.toArray())[0]).toMatchObject({ manualPriceCents: 5000, manualPriceExact: null }));
    db.close();
  }, 20_000);

  it('a space kept in dollars shows its holdings in dollars and stores that on a new holding', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await db.spaces.update('demo_space', { currency: 'USD' });
    cleanup();

    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    const row = await createManualHolding('Garage fund', '50', 'USD');
    fireEvent.click(row);
    await screen.findByTestId('pfdetail-hero');
    fireEvent.click(screen.getByTestId('pfdetail-addlot'));
    await screen.findByTestId('pf-lot-qty');
    fireEvent.change(screen.getByTestId('pf-lot-qty'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('pf-lot-price'), { target: { value: '40' } });
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    await waitFor(() => expect(screen.getByTestId('pfdetail-value').textContent).toMatch(/\$150[.,]00/), { timeout: 5000 });
    expect(screen.getByTestId('pfdetail-value').textContent).not.toContain('€');
    expect((await db.holdings.toArray()).map((h) => h.currency)).toEqual(['USD']);

    cleanup();
    renderApp('/portfolio');
    const total = await screen.findByTestId('pf-total', {}, { timeout: 5000 });
    expect(total.textContent).toMatch(/\$150[.,]00/);
    db.close();
  }, 20_000);

  it('a bought lot costs its quantity times its price worked on the typed digits: yen, euro and dinar', async () => {
    const { MunniDB } = await import('@/db/schema');
    // 1,005 × 100 minor units is 100.5 on paper but 100.4999… as a float: it rounds to 101
    for (const [currency, price] of [['JPY', '100'], ['EUR', '1'], ['KWD', '0,1']]) {
      cleanup();
      indexedDB.deleteDatabase('munni_demo');
      renderApp('/portfolio');
      await screen.findByTestId('pf-empty');
      const db = new MunniDB('munni_demo');
      await db.spaces.update('demo_space', { currency });
      cleanup();
      renderApp('/portfolio');
      await screen.findByTestId('pf-empty');
      fireEvent.click(await createManualHolding('Garage fund', price, currency));
      await screen.findByTestId('pfdetail-hero');
      fireEvent.click(screen.getByTestId('pfdetail-addlot'));
      await screen.findByTestId('pf-lot-qty');
      expect(screen.getByTestId('pf-lot-price').getAttribute('aria-label')).toBe(`Price per unit (${currency})`);
      fireEvent.change(screen.getByTestId('pf-lot-qty'), { target: { value: '1,005' } });
      fireEvent.change(screen.getByTestId('pf-lot-price'), { target: { value: price } });
      fireEvent.click(screen.getByTestId('pf-lot-save'));
      await waitFor(async () => {
        const lots = await db.lots.toArray();
        expect(lots.map((lot) => [lot.priceCents, lot.totalCents]), currency).toEqual([[100, -101]]);
      }, { timeout: 5000 });
      db.close();
    }
  }, 40_000);

  it('a holding\'s lots are shown in the holding\'s own currency: yen, dinar and euro side by side', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    const { MunniDB } = await import('@/db/schema');
    const { DexieBackend } = await import('@/db/backend');
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('pf-cur'), { trackOutbox: false });
    for (const currency of ['JPY', 'KWD', 'EUR']) {
      await repo.upsert('holding', 'demo_space', `h-${currency}`, { name: `Fund ${currency}`, assetClass: 'etf', currency, priceSource: 'manual' });
      await repo.upsert('lot', 'demo_space', `lot-${currency}`, { holdingId: `h-${currency}`, kind: 'buy', date: '2026-06-02', quantity: 2, totalCents: -1234 });
    }
    db.close();

    const lotText = async (currency: string) => {
      cleanup();
      renderApp(`/portfolio/h-${currency}`);
      return (await screen.findByTestId(`pf-lot-lot-${currency}`, {}, { timeout: 5000 })).textContent;
    };
    expect(await lotText('JPY')).toContain('¥1,234');
    expect(await lotText('KWD')).toMatch(/KWD\s1\.234/);
    expect(await lotText('EUR')).toContain('€12.34');
  }, 20_000);

  it('a dollar holding in a euro space: its row and gain in dollars, the total in euro with ≈, or left out and said without a rate', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    const { MunniDB } = await import('@/db/schema');
    const { DexieBackend } = await import('@/db/backend');
    const { Repo } = await import('@/db/repo');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('pf-fx'), { trackOutbox: false });
    // $50 × 3 = $150.00 over a $120.00 cost; €10 × 10 = €100.00 over €50.00
    await repo.upsert('holding', 'demo_space', 'h-usd', { name: 'Dollar fund', assetClass: 'stock', currency: 'USD', priceSource: 'manual', manualPriceCents: 5_000 });
    await repo.upsert('lot', 'demo_space', 'lot-usd', { holdingId: 'h-usd', kind: 'buy', date: '2026-06-02', quantity: 3, totalCents: -12_000 });
    await repo.upsert('holding', 'demo_space', 'h-eur', { name: 'Euro fund', assetClass: 'etf', currency: 'EUR', priceSource: 'manual', manualPriceCents: 1_000 });
    await repo.upsert('lot', 'demo_space', 'lot-eur', { holdingId: 'h-eur', kind: 'buy', date: '2026-06-02', quantity: 10, totalCents: -5_000 });

    // no rate: the dollar holding keeps its own figure and stays out of the euro total, which says so
    cleanup();
    renderApp('/portfolio');
    await waitFor(() => expect(screen.getByTestId('pf-value-h-usd').textContent).toBe('$150.00'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('pf-total').textContent).toBe('€100.00'));
    expect(screen.getByTestId('pf-not-counted').textContent).toBe('1 amount without an exchange rate is not counted');
    expect(screen.getByTestId('pf-value-h-eur').textContent).toBe('€100.00');

    // a rate the person typed: the total converts and says it is an estimate
    await db.meta.put({ key: 'fxManualRates', value: { 'USD>EUR': 0.5 } });
    cleanup();
    renderApp('/portfolio');
    await waitFor(() => expect(screen.getByTestId('pf-total').textContent).toBe('≈ €175.00'), { timeout: 5000 });
    expect(screen.getByTestId('pf-gain').textContent).toContain('≈ +€65.00');
    expect(screen.queryByTestId('pf-not-counted')).toBeNull();
    expect(screen.getByTestId('pf-value-h-usd').textContent).toBe('$150.00');

    cleanup();
    renderApp('/portfolio/h-usd');
    await waitFor(() => expect(screen.getByTestId('pfdetail-value').textContent).toBe('$150.00'), { timeout: 5000 });
    expect(screen.getByTestId('pfdetail-gain').textContent).toBe('+$30.00');
    db.close();
  }, 20_000);

  it('the DEGIRO transactions export imports idempotently', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('screen-portfolio');
    await screen.findByTestId('pf-empty');

    const file = new File([DEGIRO_TX], 'Transactions.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByTestId('pf-import-file'), { target: { files: [file] } });
    const result = await screen.findByTestId('pf-import-result', {}, { timeout: 5000 });
    expect(result.textContent).toContain('1');
    await waitFor(() => expect(document.querySelector('[data-testid^="pf-holding-"]')?.textContent).toContain('ASML'));

    // second import: nothing new (deterministic ids)
    fireEvent.change(screen.getByTestId('pf-import-file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('pf-import-result').textContent).toMatch(/0 .* 0|0 pos|0 holdings/i));
  }, 15_000);

  it('an import keeps each holding in the currency the file booked its cost in, and leaves out what it cannot place', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    const header = DEGIRO_TX.split('\n')[0];
    const first = [
      header,
      '02-06-2026,09:15,WORLD FUND,XX0000000001,EAM,XAMS,4,25.50,EUR,-102.00,EUR,-102.00,EUR,,-1.00,EUR,-103.00,EUR,ord-a',
      // booked from a dollar account, its cost charged in euro: the cost has no place in a dollar holding
      '03-06-2026,15:40,EXAMPLE TECH INC,XX0000000002,NDQ,XNAS,10,150.00,USD,-1500.00,USD,-1500.00,USD,,-2.50,EUR,-1502.50,USD,ord-b',
      '04-06-2026,02:10,SAMPLE MOTORS,XX0000000003,TYO,XTKS,100,2500,JPY,-250000,JPY,-250000,JPY,,-500,JPY,-250500,JPY,ord-c',
      '05-06-2026,10:00,BROKEN ROW CO,XX0000000004,EAM,XAMS,1,10.00,E?R,-10.00,,-10.00,,,,,-10.00,,ord-d',
    ].join('\n');
    fireEvent.change(screen.getByTestId('pf-import-file'), { target: { files: [new File([first], 'Transactions.csv', { type: 'text/csv' })] } });
    await waitFor(() => expect(screen.getByTestId('pf-import-skipped').textContent).toBe('2 entries left out: the file gives no currency for them, or another than their holding’s.'), { timeout: 5000 });

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    const holdings = async () => Object.fromEntries((await db.holdings.toArray()).map((h) => [h.id, h.currency]));
    const lots = async () => Object.fromEntries((await db.lots.toArray()).map((l) => [l.id, l.totalCents]));
    expect(await holdings()).toEqual({ 'hold:XX0000000001': 'EUR', 'hold:XX0000000002': 'USD', 'hold:XX0000000003': 'JPY' });
    expect(await lots()).toEqual({ 'deg:ord-a': -10_200, 'deg:ord-a:fee': -100, 'deg:ord-b': -150_000, 'deg:ord-c': -250_000, 'deg:ord-c:fee': -500 });

    // a holding already kept is not rewritten: a later file booking it in another currency adds nothing to it
    const later = [header, '10-06-2026,09:00,SAMPLE MOTORS,XX0000000003,TYO,XTKS,10,2600,JPY,-26000,JPY,-160.00,EUR,163.0,,,-160.00,EUR,ord-e'].join('\n');
    fireEvent.change(screen.getByTestId('pf-import-file'), { target: { files: [new File([later], 'Transactions.csv', { type: 'text/csv' })] } });
    await waitFor(() => expect(screen.getByTestId('pf-import-skipped').textContent).toBe('1 entry left out: the file gives no currency for it, or another than its holding’s.'), { timeout: 5000 });
    expect((await holdings())['hold:XX0000000003']).toBe('JPY');
    expect(Object.keys(await lots())).not.toContain('deg:ord-e');
    db.close();
  }, 20_000);

  it('a portfolio export makes its positions in the currency its value column names, and none when it names none', async () => {
    renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    const unnamed = ['Product,Symbool/ISIN,Aantal,Slotkoers,Lokale waarde,Waarde', 'EXAMPLE TECH INC,XX0000000002,3,650,1950,1950.00'].join('\n');
    fireEvent.change(screen.getByTestId('pf-import-file'), { target: { files: [new File([unnamed], 'Portfolio.csv', { type: 'text/csv' })] } });
    await waitFor(() => expect(screen.getByTestId('pf-import-skipped').textContent).toMatch(/^1 entry left out/), { timeout: 5000 });
    expect(screen.queryByTestId('pf-holding-hold:XX0000000002')).toBeNull();

    const named = ['Product,Symbool/ISIN,Aantal,Slotkoers,Lokale waarde,Waarde in USD', 'EXAMPLE TECH INC,XX0000000002,3,650,1950,1950.00'].join('\n');
    fireEvent.change(screen.getByTestId('pf-import-file'), { target: { files: [new File([named], 'Portfolio.csv', { type: 'text/csv' })] } });
    await waitFor(() => expect(screen.getByTestId('pf-import-result').textContent).toBe('Imported 1 holdings and 1 lots.'), { timeout: 5000 });
    expect(screen.queryByTestId('pf-import-skipped')).toBeNull();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    expect((await db.holdings.toArray()).map((h) => [h.id, h.currency])).toEqual([['hold:XX0000000002', 'USD']]);
    db.close();
  }, 15_000);

  it('an account reads Coming soon: no way to add or import, and a holding address leads back to it', async () => {
    renderAppAsUser('/portfolio/h_any');
    await screen.findByTestId('pf-coming-soon', {}, { timeout: 5000 });
    expect(screen.getByTestId('screen-portfolio').textContent).toContain('Coming soon');
    expect(screen.queryByTestId('pf-add')).toBeNull();
    expect(screen.queryByTestId('pf-import')).toBeNull();
    expect(screen.queryByTestId('pfdetail-hero')).toBeNull();

    cleanup();
    renderAppAsUser('/help');
    await screen.findByTestId('help-tour-budgets', {}, { timeout: 5000 });
    expect(screen.queryByTestId('help-tour-portfolio')).toBeNull();
  }, 15_000);

  it('a signed-in user searches a symbol and delayed quotes price the position', async () => {
    gate.open = true;
    const api = {
      'GET /quotes/search': () => ({ stocks: [{ symbol: 'ASML.AS', name: 'ASML Holding', exchange: 'Amsterdam' }], coins: [] }),
      'GET /quotes': () => ({
        quotes: [{ key: 'yahoo:ASML.AS', price: 650, currency: 'EUR', dayChangePct: 2 }],
      }),
    };
    renderAppAsUser('/portfolio', { api });
    await screen.findByTestId('screen-portfolio');

    fireEvent.click(await screen.findByTestId('pf-add'));
    fireEvent.change(await screen.findByTestId('pf-search'), { target: { value: 'asml' } });
    fireEvent.click(await screen.findByTestId('pf-hit-ASML.AS', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('pf-live-price').textContent).toContain('ASML.AS'));
    fireEvent.click(screen.getByTestId('pf-save'));

    const row = await waitFor(() => {
      const el = document.querySelector('[data-testid^="pf-holding-"]');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(row);
    await screen.findByTestId('pfdetail-hero');
    fireEvent.click(screen.getByTestId('pfdetail-addlot'));
    await screen.findByTestId('pf-lot-qty');
    fireEvent.change(screen.getByTestId('pf-lot-qty'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('pf-lot-price'), { target: { value: '600' } });
    fireEvent.click(screen.getByTestId('pf-lot-save'));
    await waitFor(() => expect(screen.getByTestId('pfdetail-qty').textContent).toContain('2'));

    // a fresh mount refreshes quotes → 2 × €650 with the +2% day move
    cleanup();
    renderAppAsUser('/portfolio', { api });
    const total = await screen.findByTestId('pf-total', {}, { timeout: 5000 });
    await waitFor(() => expect(total.textContent).toMatch(/€1[.,]300[.,]00/), { timeout: 5000 });
    expect(screen.getByTestId('pf-day').textContent).toMatch(/\+/);
  }, 20_000);

  it('the tab bar reaches the portfolio (own tab, user ruling)', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getAllByTestId('tab-portfolio')[0]);
    await screen.findByTestId('screen-portfolio');
    const row = await createManualHolding('Garage fund', '50');
    expect(row.textContent).toContain('Garage fund');
  }, 15_000);
});

describe('a holding’s form while another device changes the same holding', () => {
  const FUND = { name: 'World fund', assetClass: 'etf', currency: 'EUR', symbol: 'WLD', priceSource: 'manual', manualPriceCents: 5_000, archived: 0 } as const;
  const value = (field: string): string => (screen.getByTestId(`pf-${field}`) as HTMLInputElement).value;
  const type = (field: string, text: string) => fireEvent.change(screen.getByTestId(`pf-${field}`), { target: { value: text } });
  const lit = (kind: string) => screen.getByTestId(`pf-class-${kind}`).getAttribute('aria-pressed');

  /** the form open on a holding; signed in, the search for a price source is there and finds one share and one coin */
  const openForm = async (fields: Partial<HoldingRow> = {}, signedIn = false) => {
    const [dbName, spaceId] = signedIn ? [USER_TEST_DB, 's-user'] : ['munni_demo', 'demo_space'];
    if (signedIn) {
      gate.open = true;
      localStorage.setItem('munni_onboarded', '1');
      renderAppAsUser('/portfolio', {
        api: { 'GET /quotes/search': () => ({ stocks: [{ symbol: 'IWDA.AS', name: 'Found fund' }], coins: [{ id: 'some-coin', name: 'Some coin', symbol: 'smc' }] }) },
      });
    } else renderApp('/portfolio');
    await screen.findByTestId('screen-portfolio');
    const elsewhere = (changes: Partial<HoldingRow>) => fromAnotherDevice(dbName, async (repo) => void (await repo.upsert('holding', spaceId, 'fund', changes)));
    await elsewhere({ ...FUND, ...fields });
    fireEvent.click(await screen.findByTestId('pf-holding-fund', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('pfdetail-edit'));
    await screen.findByTestId('pf-name');
    const db = new MunniDB(dbName);
    const row = async () => (await db.holdings.get('fund'))!;
    /** saves, waits for the sheet to let go, and names the fields the save wrote */
    const save = async () => {
      const before = (await row()).fieldVersions;
      fireEvent.click(screen.getByTestId('pf-save'));
      await waitFor(() => expect(screen.queryByTestId('pf-delete')).toBeNull(), { timeout: 5000 });
      const after = (await row()).fieldVersions;
      return Object.keys(after).filter((field) => after[field] !== before[field]).sort();
    };
    return { db, row, elsewhere, save };
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    indexedDB.deleteDatabase(USER_TEST_DB);
    gate.open = false;
  });

  it('shows what changed elsewhere in the fields nobody touched, and saves only the one the person changed', async () => {
    const { db, row, elsewhere, save } = await openForm();
    type('name', 'My fund');
    await elsewhere({ name: 'Their fund', assetClass: 'stock', manualPriceCents: 6_000 });
    await waitFor(() => expect(value('manual-price')).toBe('60.00'));
    expect(lit('stock')).toBe('true');
    expect(value('name')).toBe('My fund');
    expect(await save()).toEqual(['name']);
    expect(await row()).toMatchObject({ ...FUND, name: 'My fund', assetClass: 'stock', manualPriceCents: 6_000 });
    db.close();
  }, 20_000);

  it('keeps what is typed while the holding arrives late, fills in the rest, and saves the typed field only', async () => {
    const { db, row, save } = await openForm();
    const release = holdReads('holding');
    // put straight into the store: a Repo's own write reads the row first, and that read is held too
    await act(async () => void (await db.holdings.update('fund', { name: 'Their fund', manualPriceCents: 6_000 })));
    type('name', 'My fund');
    expect(value('manual-price')).toBe('50.00');
    await release();
    await waitFor(() => expect(value('manual-price')).toBe('60.00'));
    expect(value('name')).toBe('My fund');
    expect(await save()).toEqual(['name']);
    expect(await row()).toMatchObject({ name: 'My fund', manualPriceCents: 6_000 });
    db.close();
  }, 20_000);

  it('a price emptied on purpose stays empty when another device types one meanwhile, and the holding then has no price', async () => {
    const { db, row, elsewhere, save } = await openForm();
    type('manual-price', '');
    await elsewhere({ manualPriceCents: 6_000, name: 'Their fund' });
    await waitFor(() => expect(value('name')).toBe('Their fund'));
    expect(value('manual-price')).toBe('');
    await save();
    expect(await row()).toMatchObject({ name: 'Their fund', priceSource: 'manual', manualPriceCents: null });
    cleanup();
    renderApp('/portfolio');
    expect((await screen.findByTestId('pf-value-fund', {}, { timeout: 5000 })).textContent).toBe('—');
    expect(screen.getByTestId('pf-unpriced').textContent).toBe('1 holding has no usable price and is left out of the totals.');
    db.close();
  }, 20_000);

  it('a price source picked here goes with the name and class given elsewhere', async () => {
    const { db, row, elsewhere, save } = await openForm({}, true);
    type('search', 'fund');
    fireEvent.click(await screen.findByTestId('pf-hit-IWDA.AS', {}, { timeout: 5000 }));
    await elsewhere({ name: 'Their fund', assetClass: 'stock' });
    await waitFor(() => expect(value('name')).toBe('Their fund'));
    expect(screen.getByTestId('pf-live-price').textContent).toContain('IWDA.AS');
    expect(await save()).toEqual(['manualPriceCents', 'manualPriceExact', 'priceKey', 'priceSource', 'symbol']);
    expect(await row()).toMatchObject({ name: 'Their fund', assetClass: 'stock', priceSource: 'yahoo', priceKey: 'IWDA.AS', symbol: 'IWDA.AS', manualPriceCents: 5_000 });
    db.close();
  }, 20_000);

  it('a hand-typed price replaces a source whole, also when another device picked another source meanwhile', async () => {
    const { db, row, elsewhere, save } = await openForm({ priceSource: 'yahoo', priceKey: 'WLD.AS' });
    fireEvent.click(await screen.findByTestId('pf-live-clear'));
    type('manual-price', '55');
    await elsewhere({ priceSource: 'coingecko', priceKey: 'some-coin', name: 'Their fund' });
    await waitFor(() => expect(value('name')).toBe('Their fund'));
    expect(value('manual-price')).toBe('55');
    await save();
    expect(await row()).toMatchObject({ name: 'Their fund', priceSource: 'manual', priceKey: null, manualPriceCents: 5_500 });
    db.close();
  }, 20_000);

  it.each([
    ['digits that make no number', '1.2.3,4', 'unreadable-pf-manual-price'],
    ['marks alone', ',', 'unreadable-pf-manual-price'],
  ])('a price that reads as no amount is refused, %s: the sheet stays open and the stored price stands', async (_, text, note) => {
    const { db, row, elsewhere, save } = await openForm();
    const lines = await db.activities.count();
    type('manual-price', text);
    fireEvent.click(screen.getByTestId('pf-save'));
    expect(await screen.findByTestId(note)).toBeTruthy();
    expect(screen.getByTestId('pf-manual-price').getAttribute('aria-invalid')).toBe('true');
    // what another device writes still arrives in the open form: nothing closed it meanwhile
    await elsewhere({ name: 'Their fund' });
    await waitFor(() => expect(value('name')).toBe('Their fund'));
    expect(await row()).toMatchObject({ manualPriceCents: 5_000, priceSource: 'manual' });
    expect(await db.activities.count()).toBe(lines);
    type('manual-price', '70');
    // a price is written with where it comes from: one choice
    expect(await save()).toEqual(['manualPriceCents', 'manualPriceExact', 'priceKey', 'priceSource']);
    expect(await row()).toMatchObject({ manualPriceCents: 7_000 });
    db.close();
  }, 20_000);

  it('asks before it drops what was typed, and closes without a question when only another device changed the holding', async () => {
    const { db, row, elsewhere } = await openForm();
    await elsewhere({ name: 'Their fund' });
    await waitFor(() => expect(value('name')).toBe('Their fund'));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('pf-delete')).toBeNull(), { timeout: 5000 });
    expect(screen.queryByTestId('sheet-discard')).toBeNull();
    fireEvent.click(await screen.findByTestId('pfdetail-edit'));
    type('name', 'My fund');
    fireEvent.keyDown(window, { key: 'Escape' });
    await screen.findByTestId('sheet-discard');
    fireEvent.click(screen.getByTestId('sheet-keep-editing'));
    expect(value('name')).toBe('My fund');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('sheet-discard'));
    await waitFor(() => expect(screen.queryByTestId('sheet-discard')).toBeNull());
    expect((await row()).name).toBe('Their fund');
    db.close();
  }, 20_000);

  it('a save without a change writes nothing and leaves no line in the activity history', async () => {
    const { db, elsewhere, save } = await openForm();
    const lines = await db.activities.count();
    // typed over and put back: nothing is changed
    type('manual-price', '51');
    type('manual-price', '50.00');
    await elsewhere({ name: 'Their fund' });
    await waitFor(() => expect(value('name')).toBe('Their fund'));
    expect(await save()).toEqual([]);
    expect(await db.activities.count()).toBe(lines);
    db.close();
  }, 20_000);

  it('a holding added before the space is read is kept in the space’s currency, its price as typed', async () => {
    const app = renderApp('/portfolio');
    await screen.findByTestId('pf-empty');
    const db = new MunniDB('munni_demo');
    await act(() => app.router.navigate({ to: '/settings' }));
    await screen.findByTestId('screen-settings');
    await db.spaces.update('demo_space', { currency: 'JPY' });
    const release = holdReads('space');
    await act(() => app.router.navigate({ to: '/portfolio' }));
    fireEvent.click(await screen.findByTestId('pf-add'));
    type('name', 'My fund');
    type('manual-price', '1500');
    fireEvent.click(screen.getByTestId('pf-save'));
    await release();
    await waitFor(async () => expect(await db.holdings.toArray()).toMatchObject([{ name: 'My fund', currency: 'JPY', manualPriceCents: 1500 }]));
    db.close();
  }, 20_000);
});
