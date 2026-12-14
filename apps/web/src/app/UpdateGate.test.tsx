// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetApiCapabilitiesCache } from '@/lib/api';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';
import { reloadIntoNewBuild } from './newBuild';

vi.mock(import('./newBuild'), async (original) => ({ ...(await original()), reloadIntoNewBuild: vi.fn(async () => undefined) }));

/** the forced update: a server that no longer speaks this build takes the screen, not just the banner */
describe('UpdateGate', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('takes the screen when the server says this build is too old, and offers the reload on the web', async () => {
    renderAppAsUser('/home', {
      api: {
        'GET /health': () => ({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: CLIENT_PROTOCOL + 1 }),
      },
    });
    const gate = await screen.findByTestId('update-gate', {}, { timeout: 5000 });
    expect(gate.textContent).toContain('Update munni');
    expect(screen.getByTestId('update-gate-go').textContent).toBe('Reload');
    fireEvent.click(screen.getByTestId('update-gate-go'));
    expect(reloadIntoNewBuild).toHaveBeenCalledTimes(1);
    // #742: the press shows at once, and cannot be made twice while the new build comes in
    const pressed = screen.getByTestId<HTMLButtonElement>('update-gate-go');
    expect(pressed.textContent).toBe('Getting the new version…');
    expect(pressed.disabled).toBe(true);
  }, 15_000);

  it('#752: takes the screen when the server refuses a sync request as too old, whatever the handshake heard', async () => {
    const refused = () => new Response(JSON.stringify({ error: 'client-outdated', minClientProtocol: CLIENT_PROTOCOL + 1 }), { status: 426 });
    try {
      renderAppAsUser('/home', { api: { 'GET /sync/heads': refused } });
      const gate = await screen.findByTestId('update-gate', {}, { timeout: 5000 });
      expect(gate.textContent).toContain('Update munni');
    } finally {
      resetApiCapabilitiesCache();
    }
  }, 15_000);

  it('stays out of the way while the handshake agrees', async () => {
    renderAppAsUser('/home');
    await screen.findByTestId('screen-home', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('update-gate')).toBeNull());
  }, 15_000);
});
