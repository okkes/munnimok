import type { StorageBackend } from '@/db/backend';
import type { ConnectorConnRow } from '@/db/types';
import { isNativeApp } from '@/lib/platform';
import { ConnectorError } from './api';

// device: the encrypted store's device-only row; web: sessionStorage, dies with the tab (the row stays and the
// connection reads "sign in to sync"); the bundle is never synced through spaces and never exported

export type Custody = 'device' | 'ephemeral';

export const custodyHere = (): Custody => (isNativeApp() ? 'device' : 'ephemeral');

/** a sign-in as the relay hands it out: sealed, with its number among the session's */
export interface HandedBundle {
  bundle: string;
  number?: number | null;
}

const key = (connectionId: string): string => `munni_connector_bundle:${connectionId}`;
// a tab's own: another tab of the same browser shares the row, never this tab's bundle
const numberKey = (connectionId: string): string => `munni_connector_bundle_number:${connectionId}`;

const mark = (row: ConnectorConnRow, number: number): string => `${row.sessionId ?? ''}|${number}`;

function sessionRead(connectionId: string): string | undefined {
  try {
    return sessionStorage.getItem(key(connectionId)) ?? undefined;
  } catch {
    return undefined; // a private window with storage blocked: no custody at all
  }
}

function sessionNumber(row: ConnectorConnRow): number | undefined {
  try {
    const [sessionId, number] = (sessionStorage.getItem(numberKey(row.id)) ?? '').split('|');
    // numbers count within one session: a new sign-in starts again
    return number && sessionId === (row.sessionId ?? '') ? Number(number) : undefined;
  } catch {
    return undefined;
  }
}

/** true when the tab holds the bundle afterwards; false when the browser keeps no site data (a private window, storage blocked) */
function sessionWrite(connectionId: string, bundle: string | null, numberMark?: string): boolean {
  try {
    if (bundle === null) {
      sessionStorage.removeItem(key(connectionId));
      sessionStorage.removeItem(numberKey(connectionId));
      return true;
    }
    sessionStorage.setItem(key(connectionId), bundle);
    if (numberMark) sessionStorage.setItem(numberKey(connectionId), numberMark);
    else sessionStorage.removeItem(numberKey(connectionId));
    return sessionStorage.getItem(key(connectionId)) === bundle;
  } catch {
    return false;
  }
}

/** prod 2026-10-05: a sign-in that landed and was kept nowhere read as "nothing happened" - now it says why */
const custodyUnavailable = (): ConnectorError =>
  new ConnectorError(0, { code: 'custody_unavailable', retriable: false, userAction: 'none', messageKey: 'connect.error.custody_unavailable' });

/** a bundle in the row means device custody, wherever the row was written; the tab's copy otherwise */
export async function readBundle(store: StorageBackend, connectionId: string): Promise<string | undefined> {
  const row = await store.connectorConnGet(connectionId);
  return row?.bundle ?? sessionRead(connectionId);
}

/** which of the session's sign-ins this device, or on the web this tab, holds */
export const heldNumber = (row: ConnectorConnRow): number | undefined => (row.bundle ? row.bundleNumber : sessionNumber(row));

/** `unsaid`: false for one another device of the person handed on, which has said it itself */
export async function keepBundle(store: StorageBackend, connectionId: string, handed: HandedBundle, unsaid = true): Promise<void> {
  const row = await store.connectorConnGet(connectionId);
  if (!row) return;
  const number = handed.number ?? undefined;
  // two answers can overtake each other: the late one brings a sign-in the party has replaced since
  if (number !== undefined && number < (heldNumber(row) ?? number)) return;
  const kept = {
    ...row,
    bundleNumber: number,
    bundleUnsaid: unsaid && number !== undefined ? true : undefined,
    refreshedAt: new Date().toISOString(),
  };
  if (custodyHere() === 'ephemeral') {
    if (!sessionWrite(connectionId, handed.bundle, number === undefined ? undefined : mark(row, number))) throw custodyUnavailable();
    await store.connectorConnPut({ ...kept, bundle: undefined });
    return;
  }
  await store.connectorConnPut({ ...kept, bundle: handed.bundle });
}

export async function dropBundle(store: StorageBackend, connectionId: string): Promise<void> {
  sessionWrite(connectionId, null);
  const row = await store.connectorConnGet(connectionId);
  if (row && (row.bundle || row.bundleUnsaid)) await store.connectorConnPut({ ...row, bundle: undefined, bundleUnsaid: undefined });
}

export async function forgetConnection(store: StorageBackend, connectionId: string): Promise<void> {
  sessionWrite(connectionId, null);
  await store.connectorConnDelete(connectionId);
}
