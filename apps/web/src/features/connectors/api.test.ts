import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCapabilities } from '@/lib/api';

const server = vi.hoisted(() => ({
  known: true,
  capabilities: {} as Record<string, unknown>,
  apiFetch: vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })),
}));

vi.mock('@/lib/api', () => ({
  apiFetch: server.apiFetch,
  apiCapabilitiesKnown: () => server.known,
  getApiCapabilities: async () => server.capabilities as ApiCapabilities,
}));

async function freshClient() {
  vi.resetModules();
  return import('./api');
}

describe('connectorApi on a server that runs no connectors', () => {
  beforeEach(() => {
    server.known = true;
    server.capabilities = {};
    server.apiFetch.mockClear();
  });

  it('asks none of the connector addresses once /health says connectors are off', async () => {
    server.capabilities = { connectors: false };
    const { ConnectorError, connectorApi } = await freshClient();

    expect(await connectorApi.info()).toBeNull();
    await expect(connectorApi.sessions()).rejects.toBeInstanceOf(ConnectorError);
    await expect(connectorApi.accounts()).rejects.toMatchObject({ status: 404 });
    await expect(connectorApi.catalogue(null)).rejects.toMatchObject({ status: 404 });
    expect(server.apiFetch).not.toHaveBeenCalled();
  });

  it('asks as before when /health says connectors are on', async () => {
    server.capabilities = { connectors: true };
    const { connectorApi } = await freshClient();

    expect(await connectorApi.sessions()).toEqual([]);
    expect(server.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('a "not found" that is no word of the relay is munni out of reach, never a session that is gone', async () => {
    server.capabilities = { connectors: true };
    const { connectorApi, relayAway } = await freshClient();

    server.apiFetch.mockResolvedValueOnce(new Response('404 page not found', { status: 404 }));
    const gateway = await connectorApi.job('ah', 'job_1').catch((err: unknown) => err);
    expect(gateway).toMatchObject({ envelope: { code: 'munni_unavailable' } });
    expect(relayAway(gateway)).toBe(true);

    server.apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'unsupported_resource' } }), { status: 404 }));
    const relay = await connectorApi.job('ah', 'job_1').catch((err: unknown) => err);
    expect(relay).toMatchObject({ envelope: { code: 'unsupported_resource' } });
    expect(relayAway(relay)).toBe(false);
  });

  it('asks as before when the server does not say either way', async () => {
    const { connectorApi } = await freshClient();

    expect(await connectorApi.sessions()).toEqual([]);
    expect(server.apiFetch).toHaveBeenCalledTimes(1);
  });
});
