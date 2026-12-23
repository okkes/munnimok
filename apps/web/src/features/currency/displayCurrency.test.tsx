// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '@/test/harness';
import type { RateBook } from '@/domain/fx';
import { fmtThroughLens } from './useDisplayMoney';

// demo identity is fully local — the lens must work with zero network
const fetchSpy = vi.fn(() => Promise.reject(new Error('network disabled in test')));

describe('display currency lens (demo identity, manual rates)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    vi.stubGlobal('fetch', fetchSpy);
    fetchSpy.mockClear();
  });

  it('profile picks TRY, pins a manual EUR rate, and the balance band renders ≈ in TRY', async () => {
    renderApp('/profile');

    fireEvent.click(await screen.findByTestId('profile-display-currency'));
    fireEvent.click(await screen.findByTestId('display-currency-TRY'));

    // demo accounts are EUR: exactly one manual pair input (offline identities have no rate feed by design)
    const rate = await screen.findByTestId('manual-rate-EUR');
    fireEvent.change(rate, { target: { value: '40' } });
    fireEvent.blur(rate);
    fireEvent.click(screen.getByTestId('profile-save'));
    await screen.findByText('Saved');

    cleanup();
    renderApp('/home');
    const band = await screen.findByTestId('home-total-balance');
    await waitFor(
      () => {
        expect(band.textContent).toContain('≈');
        expect(band.textContent).toMatch(/₺|TRY/);
      },
      { timeout: 5000 },
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 15_000);

  it('the balance-band quick toggle sets and clears the lens without visiting the profile', async () => {
    renderApp('/home');
    fireEvent.click(await screen.findByTestId('home-balance-band'));
    fireEvent.click(await screen.findByTestId('band-display-toggle'));
    fireEvent.click(await screen.findByTestId('band-lens-TRY'));

    await waitFor(() => expect(screen.getByTestId('band-display-toggle').textContent).toContain('TRY'));
    expect((await screen.findByTestId('band-display-save')).textContent).toBe('Saved');
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const profile = (await db.meta.get('profile'))?.value as { displayCurrency?: string } | undefined;
      expect(profile?.displayCurrency).toBe('TRY');
    });

    fireEvent.click(screen.getByTestId('band-display-toggle'));
    fireEvent.click(await screen.findByTestId('band-lens-off'));
    await waitFor(async () => {
      const profile = (await db.meta.get('profile'))?.value as { displayCurrency?: string } | undefined;
      expect(profile?.displayCurrency).toBeUndefined();
    });
    db.close();
    expect(fetchSpy).not.toHaveBeenCalled(); // demo identity: no /me push
  }, 15_000);

  it('safe-to-spend follows the display lens like every other band mode (#349)', async () => {
    renderApp('/profile');
    fireEvent.click(await screen.findByTestId('profile-display-currency'));
    fireEvent.click(await screen.findByTestId('display-currency-TRY'));
    const rate = await screen.findByTestId('manual-rate-EUR');
    fireEvent.change(rate, { target: { value: '40' } });
    fireEvent.blur(rate);
    fireEvent.click(screen.getByTestId('profile-save'));
    await screen.findByText('Saved');

    cleanup();
    renderApp('/home');
    fireEvent.click(await screen.findByTestId('home-balance-band'));
    fireEvent.click(screen.getByTestId('band-mode-spendable'));
    // the demo's checking account makes the number (#541) — converted
    // and marked, not pinned to the ledger euro
    const band = await screen.findByTestId('home-total-balance');
    await waitFor(
      () => {
        expect(band.textContent).not.toBe('—');
        expect(band.textContent).toMatch(/₺|TRY/);
      },
      { timeout: 5000 },
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 15_000);

  it('without a display currency nothing changes and nothing is marked', async () => {
    renderApp('/home');
    const band = await screen.findByTestId('home-total-balance');
    await waitFor(() => expect(band.textContent).toMatch(/€[1-9]/), { timeout: 5000 });
    expect(band.textContent).not.toContain('≈');
  }, 15_000);
});

describe('an amount through the display lens', () => {
  /** dollars per euro by fixing day, the way the rate book answers on or before a day */
  const book: RateBook = {
    between: (from, to, on) => {
      if (from !== 'EUR' || to !== 'USD') return null;
      if (on === 'latest') return { rate: 1.2, on: '2026-12-07', source: 'ECB' };
      return on >= '2026-12-01' ? { rate: 1.1, on: '2026-12-01', source: 'ECB' } : null;
    },
  };

  it('converts at the row’s own day and marks the estimate; a balance takes the latest', () => {
    expect(fmtThroughLens(1000, 'EUR', 'en', 'USD', book, { date: '2026-12-03' })).toBe('≈ $11.00');
    expect(fmtThroughLens(1000, 'EUR', 'en', 'USD', book)).toBe('≈ $12.00');
  });

  it('without a rate shows the amount in its own currency, never the same figure in the other', () => {
    expect(fmtThroughLens(1000, 'EUR', 'en', 'USD', book, { date: '2026-11-03' })).toBe('€10.00');
    expect(fmtThroughLens(1000, 'GBP', 'en', 'USD', book)).toBe('£10.00');
    expect(fmtThroughLens(1000, 'USD', 'en', 'USD', book)).toBe('$10.00');
    expect(fmtThroughLens(1000, 'EUR', 'en', null, book)).toBe('€10.00');
  });
});
