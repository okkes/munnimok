// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { readBindings } from '@/features/connectors/bindings';
import { connectorApi } from '@/features/connectors/api';
import type { BindingView } from '@/features/connectors/types';
import { HlcClock } from '@/sync/hlc';
import { HELD_CONNECTIONS_KEY, followHeldConnections, heldConnections, knowsOfHeld, listenForHeld, noteHeld } from './heldConnections';

const FEED = 'feed-connections';
let counter = 0;
let backend: DexieBackend;
let repo: Repo;

beforeEach(async () => {
  vi.restoreAllMocks();
  backend = new DexieBackend(new MunniDB(`held_connections_${++counter}`));
  repo = new Repo(backend, new HlcClock('dev'), { trackOutbox: false });
  for (const id of ['c-1', 'c-2']) await repo.upsert('storeConn', FEED, id, { store: 'mock-shop', displayName: id, connectedAt: '2026-09-01', status: 'ok' });
});

const held = async () => [...(await heldConnections(backend))].sort((a, b) => a.localeCompare(b));
const binding = (connectionId: string, isHeld?: boolean): BindingView => ({
  sessionId: `ses-${connectionId}`,
  provider: 'mock-shop',
  connectionId,
  state: 'active',
  createdAt: '2026-09-01T00:00:00Z',
  lastSeenAt: '2026-09-01T00:00:00Z',
  scheduled: false,
  ...(isHeld === undefined ? {} : { held: isHeld }),
});

describe('#890: what a device remembers of its connections on hold', () => {
  it('follows the list of connections: put on hold, lifted or removed elsewhere, or not said at all', async () => {
    const answer = vi.spyOn(connectorApi, 'sessions');
    answer.mockResolvedValue([binding('c-1', true), binding('c-2', true)]);
    expect(await readBindings(backend)).toHaveLength(2);
    expect(await held()).toEqual(['c-1', 'c-2']);

    // one kept on another device, the other removed there
    answer.mockResolvedValue([binding('c-1', false)]);
    await readBindings(backend);
    expect(await held()).toEqual([]);

    answer.mockResolvedValue([binding('c-1')]);
    await readBindings(backend);
    expect(await backend.metaGet(HELD_CONNECTIONS_KEY)).toBeUndefined();
  });

  it('a list that did not arrive changes nothing', async () => {
    await noteHeld(backend, 'c-1', true);
    vi.spyOn(connectorApi, 'sessions').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(readBindings(backend)).rejects.toThrow();
    expect(await held()).toEqual(['c-1']);
  });

  it('a word given while the list was on its way is newer than the list, for that connection alone', async () => {
    const heard = listenForHeld();
    await noteHeld(backend, 'c-1', false);
    await heard(backend, [binding('c-1', true), binding('c-2', true)]);
    expect(await held()).toEqual(['c-2']);

    const again = listenForHeld();
    await noteHeld(backend, 'c-1', true);
    await again(backend, [binding('c-1', false), binding('c-2', false)]);
    expect(await held()).toEqual(['c-1']);
  });

  it('does not outlive the connection: removed, ended, or never the person’s own', async () => {
    await listenForHeld()(backend, [binding('c-1', true), binding('c-2', true), binding('c-unknown', true)]);
    expect(await held()).toEqual(['c-1', 'c-2']);
    await repo.remove('storeConn', FEED, 'c-1');
    await repo.upsert('storeConn', FEED, 'c-2', { status: 'ended' });
    expect(await held()).toEqual([]);
  });

  it('follows the heads of a sync round where they carry the word, and leaves it alone where they do not', async () => {
    await followHeldConnections(backend, [{}, { heldConnections: ['c-1'] }]);
    expect(await held()).toEqual(['c-1']);
    await followHeldConnections(backend, [{}, { heldConnections: null }]);
    expect(await held()).toEqual(['c-1']);
    await followHeldConnections(backend, [{ heldConnections: [] }]);
    expect(await held()).toEqual([]);
  });

  it('a word given while a round’s heads were on their way is newer than the heads', async () => {
    await noteHeld(backend, 'c-1', true);
    await noteHeld(backend, 'c-2', true);
    const heard = listenForHeld();
    await noteHeld(backend, 'c-1', false);
    await followHeldConnections(backend, [{ heldConnections: ['c-1', 'c-2'] }], heard);
    expect(await held()).toEqual(['c-2']);
    expect(await knowsOfHeld(backend)).toBe(true);
    await followHeldConnections(backend, [{ heldConnections: [] }]);
    expect(await knowsOfHeld(backend)).toBe(false);
  });
});
