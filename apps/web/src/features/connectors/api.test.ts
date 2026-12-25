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

  it('asks as before when the server does not say either way', async () => {
    const { connectorApi } = await freshClient();

    expect(await connectorApi.sessions()).toEqual([]);
    expect(server.apiFetch).toHaveBeenCalledTimes(1);
  });
});
