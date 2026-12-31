import { ConnectorError, connectorApi } from '@/features/connectors/api';
import { readBindings } from '@/features/connectors/bindings';
import type { BindingView } from '@/features/connectors/types';
import type { StorageBackend } from '@/db/backend';
import { deleteFeed } from './storeFeed';

// A removed connection is ended on the server by requests a device may not get through at once (offline, closed
// mid-way): they are kept on the device and sent after each sync round until the server has answered them
const KEY = 'connectionRemovals';

export interface PendingRemoval {
  connectionId: string;
  /** the relay's binding still to end: by the session this device holds, or looked up by connection id */
  relay?: { provider: string; sessionId: string } | 'lookup';
  /** the receipt feed still to erase */
  feedId?: string;
}

export interface RemovalCalls {
  disconnect: (provider: string, sessionId: string, bundle: undefined, connectionId: string) => Promise<unknown>;
  sessions: (store: StorageBackend) => Promise<Pick<BindingView, 'provider' | 'sessionId' | 'connectionId'>[]>;
  deleteFeed: (feedId: string) => Promise<void>;
}

const liveCalls: RemovalCalls = {
  disconnect: (provider, sessionId, bundle, connectionId) => connectorApi.disconnect(provider, sessionId, bundle, connectionId),
  sessions: readBindings,
  deleteFeed,
};

export async function pendingRemovals(store: StorageBackend): Promise<PendingRemoval[]> {
  const row = await store.metaGet(KEY);
  return Array.isArray(row?.value) ? (row.value as PendingRemoval[]) : [];
}

async function keep(store: StorageBackend, removals: PendingRemoval[]): Promise<void> {
  if (removals.length === 0) await store.metaDelete(KEY);
  else await store.metaPut(KEY, removals);
}

export async function queueRemoval(store: StorageBackend, removal: PendingRemoval): Promise<void> {
  const others = (await pendingRemovals(store)).filter((pending) => pending.connectionId !== removal.connectionId);
  await keep(store, [...others, removal]);
}

/** the connection is signed in again (an ended shop taken up anew): nothing is owed for it any more */
export async function dropRemoval(store: StorageBackend, connectionId: string): Promise<void> {
  const all = await pendingRemovals(store);
  if (all.some((pending) => pending.connectionId === connectionId)) await keep(store, all.filter((pending) => pending.connectionId !== connectionId));
}

// an answer from the relay settles it (a binding it no longer knows is ended too); no answer, a fault on its side or
// a request to wait leaves it for the next round
export const relayAnswered = (err: unknown): boolean => err instanceof ConnectorError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;

async function endBinding(store: StorageBackend, relay: NonNullable<PendingRemoval['relay']>, connectionId: string, calls: RemovalCalls): Promise<boolean> {
  try {
    const binding = relay === 'lookup' ? (await calls.sessions(store)).find((row) => row.connectionId === connectionId) : relay;
    if (binding) await calls.disconnect(binding.provider, binding.sessionId, undefined, connectionId);
    return true;
  } catch (err) {
    return relayAnswered(err);
  }
}

// the removals queued for the feed's receipts reach the server before the feed they are in is erased there
async function eraseFeed(store: StorageBackend, feedId: string, calls: RemovalCalls): Promise<boolean> {
  if ((await store.outboxBySpace(feedId)).length > 0) return false;
  return calls.deleteFeed(feedId).then(
    () => true,
    () => false,
  );
}

async function sendOne(store: StorageBackend, removal: PendingRemoval, calls: RemovalCalls): Promise<PendingRemoval | null> {
  const { relay, feedId, connectionId } = removal;
  const relayOpen = relay !== undefined && !(await endBinding(store, relay, connectionId, calls));
  const feedOpen = feedId !== undefined && !(await eraseFeed(store, feedId, calls));
  if (!relayOpen && !feedOpen) return null;
  return { connectionId, ...(relayOpen ? { relay } : {}), ...(feedOpen ? { feedId } : {}) };
}

let sending: Promise<void> | null = null;

/** every request still open, once each; a round already sending is the one awaited */
export function sendRemovals(store: StorageBackend, calls: RemovalCalls = liveCalls): Promise<void> {
  sending ??= (async () => {
    try {
      const sent = await pendingRemovals(store);
      const open: PendingRemoval[] = [];
      for (const removal of sent) {
        const left = await sendOne(store, removal, calls);
        if (left) open.push(left);
      }
      // a removal queued while this round sent stays as it was queued; one dropped meanwhile stays dropped
      const now = await pendingRemovals(store);
      const sentIds = new Set(sent.map((removal) => removal.connectionId));
      const stillOwed = open.filter((left) => now.some((pending) => pending.connectionId === left.connectionId));
      await keep(store, [...stillOwed, ...now.filter((pending) => !sentIds.has(pending.connectionId))]);
    } finally {
      sending = null;
    }
  })();
  return sending;
}
