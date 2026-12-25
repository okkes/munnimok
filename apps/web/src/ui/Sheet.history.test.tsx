// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Outlet, RouterProvider, createRootRoute, createRoute, createRouter, useRouter } from '@tanstack/react-router';
import { LangProvider } from '@/i18n';
// harness registers RTL cleanup between tests
import '@/test/harness';
import { personHistory } from '@/test/personHistory';
import { useDiscardGuard } from './DiscardGuard';
import { Sheet } from './Sheet';

function Page({ historyEntry }: Readonly<{ historyEntry?: boolean }>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  return (
    <div data-testid="page">
      <output data-testid="state">{open ? 'open' : 'closed'}</output>
      <button data-testid="open" onClick={() => setOpen(true)}>
        open
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Sheet" dirty={dirty} historyEntry={historyEntry}>
        <button data-testid="edit" onClick={() => setDirty(true)}>
          edit
        </button>
        <button data-testid="done" onClick={() => setOpen(false)}>
          done
        </button>
        <button
          data-testid="done-and-leave"
          onClick={() => {
            setOpen(false);
            router.history.back();
          }}
        >
          done and leave
        </button>
      </Sheet>
    </div>
  );
}

function EditedScreen() {
  const { guardedBack, sheet } = useDiscardGuard(true);
  return (
    <div data-testid="edited">
      <button data-testid="edited-back" onClick={guardedBack}>
        back
      </button>
      {sheet}
    </div>
  );
}

function renderPage(historyEntry?: boolean, path = '/page') {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const before = createRoute({ getParentRoute: () => rootRoute, path: '/before', component: () => <p data-testid="before">before</p> });
  const page = createRoute({ getParentRoute: () => rootRoute, path: '/page', component: () => <Page historyEntry={historyEntry} /> });
  const edited = createRoute({ getParentRoute: () => rootRoute, path: '/edited', component: EditedScreen });
  const { history, personBack, steps } = personHistory(['/before', path]);
  const router = createRouter({ routeTree: rootRoute.addChildren([before, page, edited]), history });
  render(
    <LangProvider>
      <RouterProvider router={router} />
    </LangProvider>,
  );
  const entry = () => router.history.location.state.__TSR_index;
  return { entry, steps, back: () => act(() => personBack()) };
}

async function openSheet(entry: () => number, expected: number) {
  fireEvent.click(await screen.findByTestId('open'));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('open'));
  await waitFor(() => expect(entry()).toBe(expected));
}

describe('a sheet answers back like its own close control', () => {
  it('closes on back with the page still shown, and the next back leaves the page', async () => {
    const { entry, back } = renderPage();
    await openSheet(entry, 2);
    back();
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('closed'));
    expect(screen.getByTestId('page')).toBeTruthy();
    expect(entry()).toBe(1);
    back();
    expect(await screen.findByTestId('before')).toBeTruthy();
  });

  it('takes its entry out when it closes by its own control, so one back leaves the page', async () => {
    const { entry, back } = renderPage();
    await openSheet(entry, 2);
    fireEvent.click(screen.getByTestId('done'));
    await waitFor(() => expect(entry()).toBe(1));
    expect(screen.getByTestId('state').textContent).toBe('closed');
    back();
    expect(await screen.findByTestId('before')).toBeTruthy();
  });

  it('asks before dropping edits, and staying keeps the sheet open with its own entry', async () => {
    const { entry, back } = renderPage();
    await openSheet(entry, 2);
    fireEvent.click(screen.getByTestId('edit'));
    back();
    // the sheet and its "discard?" ask each own an entry again
    await waitFor(() => expect(entry()).toBe(3));
    fireEvent.click(screen.getByTestId('sheet-keep-editing'));
    await waitFor(() => expect(entry()).toBe(2));
    expect(screen.getByTestId('state').textContent).toBe('open');
    back();
    await waitFor(() => expect(entry()).toBe(3));
    fireEvent.click(screen.getByTestId('sheet-discard'));
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('closed'));
    await waitFor(() => expect(entry()).toBe(1));
  });

  it('lets a control that closes the sheet and steps back leave the page in one go', async () => {
    const { entry } = renderPage();
    await openSheet(entry, 2);
    fireEvent.click(screen.getByTestId('done-and-leave'));
    expect(await screen.findByTestId('before')).toBeTruthy();
    expect(entry()).toBe(0);
  });

  it('leaves an edited screen from its "discard?" ask in one step of the browser', async () => {
    const { entry, steps } = renderPage(undefined, '/edited');
    fireEvent.click(await screen.findByTestId('edited-back'));
    await screen.findByTestId('screen-discard');
    await waitFor(() => expect(entry()).toBe(2));
    fireEvent.click(screen.getByTestId('screen-discard-leave'));
    expect(await screen.findByTestId('before')).toBeTruthy();
    expect(entry()).toBe(0);
    // WebKit makes ONE step of two asked for in the same moment
    expect(steps()).toBe(1);
  });

  it('takes no entry when it already is a step of the router', async () => {
    const { entry, back } = renderPage(false);
    fireEvent.click(await screen.findByTestId('open'));
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('open'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(entry()).toBe(1);
    back();
    expect(await screen.findByTestId('before')).toBeTruthy();
  });
});
