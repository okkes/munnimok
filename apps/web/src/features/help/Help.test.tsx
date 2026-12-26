// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider } from '@tanstack/react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAppRouter } from '@/app/router';
import { useSession } from '@/app/session';
import { ThemeProvider } from '@/app/theme';
import { LogtoAppProvider } from '@/features/auth/logto';
import { LangProvider } from '@/i18n';
import { renderApp } from '@/test/harness';
import { personHistory } from '@/test/personHistory';
import { TOURS } from './tours';
import { en } from '@/i18n/en';
import { nl } from '@/i18n/nl';
import { tr } from '@/i18n/tr';

describe('tour registry', () => {
  it('every step key exists in all three languages', () => {
    for (const tour of TOURS) {
      for (const step of tour.steps) {
        for (const [lang, dict] of Object.entries({ en, nl, tr })) {
          expect(dict[step.titleKey], `${lang} ${step.titleKey}`).toBeTruthy();
          expect(dict[step.bodyKey], `${lang} ${step.bodyKey}`).toBeTruthy();
        }
        expect(step.illustration).toBeTruthy();
      }
    }
  });
});

describe('Tutorials (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('the intro card nudges once and stays dismissed', async () => {
    renderApp('/review');
    const card = await screen.findByTestId('intro-card-review', {}, { timeout: 5000 });
    expect(card.textContent).toContain('60-second');
    fireEvent.click(screen.getByTestId('intro-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('intro-card-review')).toBeNull());

    cleanup();
    renderApp('/review');
    await screen.findByTestId('screen-review');
    expect(screen.queryByTestId('intro-card-review')).toBeNull();
  }, 15_000);

  it('the ? opens slides; finishing marks the tour as seen', async () => {
    renderApp('/budgets');
    await screen.findByTestId('screen-budgets');
    await screen.findByTestId('intro-card-budgets');
    fireEvent.click(screen.getByTestId('help-btn-budgets'));
    await screen.findByTestId('help-slides');
    expect(screen.getByTestId('help-slide-title').textContent).toBe(en['tour.budgets.1t']);
    expect(screen.queryByTestId('help-interactive')).toBeNull();

    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTestId('help-next'));
    await waitFor(() => expect(screen.getByTestId('help-slide-title').textContent).toBe(en['tour.budgets.4t']));
    fireEvent.click(screen.getByTestId('help-next'));
    await waitFor(() => expect(screen.queryByTestId('intro-card-budgets')).toBeNull());
  }, 15_000);

  it('the spotlight walks the home screen and hands over on the tap step', async () => {
    renderApp('/home');
    await screen.findByTestId('home-balance-band');
    fireEvent.click(screen.getByTestId('help-btn-home'));
    await screen.findByTestId('help-slides');
    fireEvent.click(screen.getByTestId('help-interactive'));

    const overlay = await screen.findByTestId('spotlight-overlay');
    expect(overlay).toBeTruthy();
    expect(screen.getByTestId('spotlight-title').textContent).toBe(en['tour.home.1t']);

    fireEvent.click(screen.getByTestId('spotlight-next'));
    await waitFor(() => expect(screen.getByTestId('spotlight-title').textContent).toBe(en['tour.home.2t']));
    await screen.findByTestId('spotlight-target');

    fireEvent.click(screen.getByTestId('spotlight-next'));
    await waitFor(() => expect(screen.getByTestId('spotlight-title').textContent).toBe(en['tour.home.3t']));
    fireEvent.click(screen.getByTestId('spotlight-next'));
    await waitFor(() => expect(screen.getByTestId('spotlight-title').textContent).toBe(en['tour.home.4t']));

    fireEvent.click(await screen.findByTestId('spotlight-target'));
    await waitFor(() => expect(screen.queryByTestId('spotlight-overlay')).toBeNull());
    await screen.findByTestId('home-customize-list');
  }, 15_000);

  it('a missing anchor shows the sample instead of skipping', async () => {
    // review with nothing to review: the card/confirm anchors are absent
    renderApp('/review');
    await screen.findByTestId('screen-review');
    fireEvent.click(screen.getByTestId('help-btn-review'));
    await screen.findByTestId('help-slides');
    fireEvent.click(screen.getByTestId('help-interactive'));

    await screen.findByTestId('spotlight-overlay');
    fireEvent.click(screen.getByTestId('spotlight-next'));
    await waitFor(() => expect(screen.getByTestId('spotlight-title').textContent).toBe(en['tour.review.2t']), { timeout: 4000 });
    fireEvent.click(screen.getByTestId('spotlight-end'));
    await waitFor(() => expect(screen.queryByTestId('spotlight-overlay')).toBeNull());
  }, 15_000);

  it('the install hint opens the install slides and stays dismissed', async () => {
    renderApp('/home');
    const hint = await screen.findByTestId('install-hint', {}, { timeout: 5000 });
    expect(hint.textContent).toContain(en['install.title']);

    fireEvent.click(screen.getByTestId('install-hint-how'));
    await screen.findByTestId('help-slides');
    expect(screen.getByTestId('help-slide-title').textContent).toBe(en['tour.install.1t']);
    expect(screen.queryByTestId('help-interactive')).toBeNull();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTestId('help-next'));
    await waitFor(() => expect(screen.getByTestId('help-slide-title').textContent).toBe(en['tour.install.4t']));
    fireEvent.click(screen.getByTestId('help-next'));
    await waitFor(() => expect(screen.queryByTestId('help-slides')).toBeNull());

    fireEvent.click(await screen.findByTestId('install-hint-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('install-hint')).toBeNull());
    cleanup();
    renderApp('/home');
    await screen.findByTestId('home-balance-band');
    expect(screen.queryByTestId('install-hint')).toBeNull();
  }, 15_000);

  it('release notes: land in the bell inbox once per version, help keeps the door (arc 6)', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    fireEvent.click(await screen.findByTestId('home-notifications'));
    const row = await waitFor(() => {
      const el = document.querySelector('[data-testid^="notif-inbox-"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(row.textContent).toContain('What’s new');
    fireEvent.click(row);
    expect(await screen.findByTestId('whatsnew-list')).toBeTruthy();

    cleanup();
    renderApp('/help');
    await screen.findByTestId('screen-help');
    fireEvent.click(screen.getByTestId('help-whatsnew-row'));
    expect(await screen.findByTestId('whatsnew-list')).toBeTruthy();
  }, 15_000);

  it('settings reaches the index; every tour is listed and opens', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-global-row'));
    fireEvent.click(await screen.findByTestId('settings-help-row'));
    await screen.findByTestId('screen-help');
    for (const tour of TOURS) expect(screen.getByTestId(`help-tour-${tour.id}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId('help-tour-review'));
    await screen.findByTestId('help-slides');
    expect(screen.getByTestId('help-slide-title').textContent).toBe(en['tour.review.1t']);
  }, 15_000);
});

describe('back around a tour (#825)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('a tour started on its own screen ends on back, and the next back leaves that screen', async () => {
    localStorage.setItem('munni_lang', 'en');
    useSession.getState().login({ kind: 'demo' });
    const person = personHistory(['/transactions', '/home']);
    const router = createAppRouter(person.history);
    render(
      <LogtoAppProvider>
        <ThemeProvider>
          <LangProvider>
            <RouterProvider router={router} />
          </LangProvider>
        </ThemeProvider>
      </LogtoAppProvider>,
    );
    await screen.findByTestId('home-balance-band');
    fireEvent.click(screen.getByTestId('help-btn-home'));
    await screen.findByTestId('help-slides');
    fireEvent.click(screen.getByTestId('help-interactive'));
    await screen.findByTestId('spotlight-overlay');
    await waitFor(() => expect(router.history.location.state.__TSR_index).toBe(2));
    act(() => person.personBack());
    await waitFor(() => expect(screen.queryByTestId('spotlight-overlay')).toBeNull());
    expect(router.history.location.pathname).toBe('/home');
    act(() => person.personBack());
    await waitFor(() => expect(router.history.location.pathname).toBe('/transactions'));
  }, 15_000);
});
