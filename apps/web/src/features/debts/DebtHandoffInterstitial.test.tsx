// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Outlet, RouterProvider, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/harness';
import { personHistory } from '@/test/personHistory';
import { DebtHandoffInterstitial } from './DebtHandoffInterstitial';

describe('back on the debt hand-off (#825)', () => {
  function Page() {
    const [asking, setAsking] = useState(true);
    return (
      <div data-testid="page">
        {asking && <DebtHandoffInterstitial onContinue={() => setAsking(false)} onStay={() => setAsking(false)} />}
      </div>
    );
  }
  const renderPage = () => {
    localStorage.setItem('munni_lang', 'en');
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const before = createRoute({ getParentRoute: () => rootRoute, path: '/before', component: () => <p data-testid="before">before</p> });
    const page = createRoute({ getParentRoute: () => rootRoute, path: '/page', component: Page });
    const { history, personBack } = personHistory(['/before', '/page']);
    const router = createRouter({ routeTree: rootRoute.addChildren([before, page]), history });
    renderWithProviders(<RouterProvider router={router} />);
    return { entry: () => router.history.location.state.__TSR_index, back: () => act(() => personBack()) };
  };

  it('means stay: the question goes, the screen under it stays, and the next back leaves that screen', async () => {
    const { entry, back } = renderPage();
    await screen.findByTestId('mina-debt-handoff');
    await waitFor(() => expect(entry()).toBe(2));
    back();
    await waitFor(() => expect(screen.queryByTestId('mina-debt-handoff')).toBeNull());
    expect(screen.getByTestId('page')).toBeTruthy();
    expect(entry()).toBe(1);
    back();
    expect(await screen.findByTestId('before')).toBeTruthy();
  });

  it('the Stay button spends no back press: the very next back leaves the screen', async () => {
    const { entry, back } = renderPage();
    await waitFor(() => expect(entry()).toBe(2));
    fireEvent.click(screen.getByTestId('mina-debt-handoff-stay'));
    await waitFor(() => expect(entry()).toBe(1));
    expect(screen.queryByTestId('mina-debt-handoff')).toBeNull();
    back();
    expect(await screen.findByTestId('before')).toBeTruthy();
  });
});
