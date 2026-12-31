import type { StorageBackend } from '@/db/backend';
import { pushConnection } from '@/application/connectionSync';
import { ConnectorError, connectorApi } from './api';
import { heldNumber } from './bundles';

// a sign-in the party renewed waits at the connector until this device says it has stored it. Said by a call of its own
// after the store has written, never with the answer that brought it; the mark on the row outlives an app that closes in
// between, and the next open or sync says it then

/** the person's other devices find it first: from then on the connector's copy is nobody's only way to the newest one */
export async function shareAndSayStored(storage: StorageBackend, connectionId: string): Promise<void> {
  try {
    const shared = await pushConnection(storage, connectionId);
    const row = await storage.connectorConnGet(connectionId);
    const number = row?.bundleNumber;
    // a tab says it only of what this tab holds
    if (!shared || !row?.bundleUnsaid || !row.sessionId || number === undefined || heldNumber(row) !== number) return;
    await connectorApi.stored(row.provider, row.sessionId, number).catch(ofNoSession);
    const now = await storage.connectorConnGet(connectionId);
    if (now?.bundleNumber === number) await storage.connectorConnPut({ ...now, bundleUnsaid: undefined });
  } catch {
    // not heard: the connector keeps its copy and the mark stays
  }
}

/** the same, where this device still owes it; asks nobody anything otherwise */
export async function sayStored(storage: StorageBackend, connectionId: string): Promise<void> {
  const row = await storage.connectorConnGet(connectionId).catch(() => undefined);
  if (row?.bundleUnsaid) await shareAndSayStored(storage, connectionId);
}

/** a session the connector no longer has keeps no copy either */
function ofNoSession(err: unknown): void {
  if (!(err instanceof ConnectorError) || err.envelope.code !== 'unsupported_resource') throw err;
}

export async function sayAllStored(storage: StorageBackend): Promise<void> {
  for (const row of await storage.connectorConnAll()) await sayStored(storage, row.id);
}
