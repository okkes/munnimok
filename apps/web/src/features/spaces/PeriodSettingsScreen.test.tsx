// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '@/test/harness';
import { personHistory } from '@/test/personHistory';
import { refuseWrites } from '@/test/refusedWrites';

describe('PeriodSettingsScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  const openFromSettings = async () => {
    renderApp('/settings');
    fireEvent.click(await screen.findByTestId('settings-period-row'));
    await screen.findByTestId('screen-period-settings');
  };

  it('opens from the Settings tab and switches to a bi-weekly period starting Wednesday', async () => {
    await openFromSettings();
    // the form renders only once the space row loaded (fast-tap guard)
    fireEvent.click(await screen.findByTestId('space-period-biweekly', {}, { timeout: 5000 }));
    expect(screen.queryByTestId('period-explain')).toBeNull();
    fireEvent.click(screen.getByTestId('period-explain-toggle'));
    expect(screen.getByTestId('period-explain')).toBeTruthy();
    fireEvent.click(screen.getByTestId('period-explain-toggle'));
    expect(screen.queryByTestId('period-explain')).toBeNull();
    expect(await screen.findByTestId('space-weekday-3', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByTestId('space-period-day')).toBeNull();
    fireEvent.click(screen.getByTestId('space-weekday-3'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const space = (await db.spaces.toArray()).find((s) => s.deleted === 0);
        expect(space?.periodType).toBe('biweekly');
        expect(space?.periodDay).toBe(3);
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('a choice the device cannot store is not shown as made, and the page says so', async () => {
    renderApp('/spaces/demo_space/period');
    const sunday = await screen.findByTestId('space-weekstart-sunday');
    const mend = refuseWrites('space');
    fireEvent.click(sunday);
    expect(await screen.findByTestId('period-failed')).toBeTruthy();
    expect(sunday.getAttribute('aria-pressed')).toBe('false');
    await mend();
    fireEvent.click(sunday);
    await waitFor(() => expect(sunday.getAttribute('aria-pressed')).toBe('true'));
    expect(screen.queryByTestId('period-failed')).toBeNull();
  });

  it('a start day typed and left at once is stored; one the device cannot store holds the page until it is let go', async () => {
    const { MunniDB } = await import('@/db/schema');
    const stored = async () => {
      const db = new MunniDB('munni_demo');
      const day = (await db.spaces.get('demo_space'))?.periodDay;
      db.close();
      return day;
    };
    const { history, personBack } = personHistory(['/settings', '/spaces/demo_space/period', '/spaces/demo_space/period']);
    renderApp('/spaces/demo_space/period', { history });
    const day = (await screen.findByTestId('space-period-day')) as HTMLInputElement;
    const before = await stored();
    refuseWrites('space');
    fireEvent.change(day, { target: { value: '17' } });
    fireEvent.click(screen.getByTestId('tab-home'));
    expect(await screen.findByTestId('space-period-day-failed')).toBeTruthy();
    expect(day.value).toBe('17');
    fireEvent.click(screen.getByTestId('space-period-day-failed-discard'));
    await screen.findByTestId('screen-home');
    expect(await stored()).toBe(before);
    vi.restoreAllMocks();

    personBack();
    const again = await screen.findByTestId('space-period-day');
    fireEvent.change(again, { target: { value: '17' } });
    fireEvent.click(screen.getByTestId('tab-home'));
    await screen.findByTestId('screen-home');
    expect(await stored()).toBe(17);
  }, 20_000);

  it('monthly start day is free while typing and clamps + persists on blur', async () => {
    await openFromSettings();
    const day = await screen.findByTestId('space-period-day');
    fireEvent.change(day, { target: { value: '40' } });
    expect((day as HTMLInputElement).value).toBe('40'); // free while typing (deletable '1')
    fireEvent.blur(day);
    await waitFor(() => expect((day as HTMLInputElement).value).toBe('28'));

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(
      async () => {
        const space = (await db.spaces.toArray()).find((s) => s.deleted === 0);
        expect(space?.periodType).toBe('month');
        expect(space?.periodDay).toBe(28);
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);
});
