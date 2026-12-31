import { reportError } from '@/lib/report';
import { apiFetch } from '@/lib/api';
import { ServerSaidNo } from '@/lib/serverChange';
import type { StorageBackend } from '@/db/backend';
import type { ConnectorBackfill, ConnectorConnRow } from '@/db/types';
import { decryptJson, encryptJson, generateDeviceKeys, mintCsk, unwrapCsk, wrapCsk } from '@/lib/connCrypto';
import { nativePlatform } from '@/lib/platform';
import { custodyHere, heldNumber, keepBundle, readBundle } from '@/features/connectors/bundles';

// E2EE connection sync (SC1/SC2, #367): the server only ferries public keys, wrapped sync keys and ciphertext
// device-local meta: connectionSyncDevice = keys; connectionSyncCsk = the unwrapped CSK, present = ENABLED
const DEVICE_KEY = 'connectionSyncDevice';
const CSK_KEY = 'connectionSyncCsk';
const ERASE_PENDING_KEY = 'connectionSyncErasePending';
/** this device's own keys: no file takes them along */
export const CONNECTION_SECRETS: readonly string[] = [DEVICE_KEY, CSK_KEY];
const BASE = '/me/connection-sync';

interface DeviceRecord {
  deviceId: string;
  publicJwk: string;
  privateJwk: string;
}

export interface SyncDeviceInfo {
  deviceId: string;
  publicJwk: string;
  name: string;
  hasWrap: boolean;
  createdAt: string;
}

/** what travels: the device row with the bundle filled in from custody */
type ConnectionPayload = ConnectorConnRow;

const deviceName = (): string => {
  const platform = nativePlatform();
  if (platform === 'ios') return 'iPhone/iPad';
  if (platform === 'android') return 'Android';
  return 'Browser';
};

async function ensureDevice(store: StorageBackend): Promise<DeviceRecord> {
  const existing = (await store.metaGet(DEVICE_KEY))?.value as DeviceRecord | undefined;
  if (existing) return existing;
  const keys = await generateDeviceKeys();
  const record: DeviceRecord = { deviceId: crypto.randomUUID(), ...keys };
  await store.metaPut(DEVICE_KEY, record);
  return record;
}

export async function localDevice(store: StorageBackend): Promise<DeviceRecord> {
  return ensureDevice(store);
}

export async function syncEnabled(store: StorageBackend): Promise<boolean> {
  return !!(await store.metaGet(CSK_KEY))?.value;
}

const registerBody = (device: DeviceRecord): RequestInit => ({
  method: 'POST',
  body: JSON.stringify({ deviceId: device.deviceId, publicJwk: device.publicJwk, name: deviceName() }),
});

// "later" or "no" is not "there is no key yet": read as one, a second key was made and the devices could not read each other
async function accepted(path: string, init?: RequestInit): Promise<Response> {
  const res = await apiFetch(path, init);
  if (!res.ok) throw new ServerSaidNo('connection sync', res.status);
  return res;
}

export async function enableConnectionSync(store: StorageBackend): Promise<void> {
  // turned on again before an earlier off reached the server: the on is the person's latest word
  await store.metaDelete(ERASE_PENDING_KEY);
  const device = await ensureDevice(store);
  await accepted(`${BASE}/devices`, registerBody(device));
  let csk = (await store.metaGet(CSK_KEY))?.value as string | undefined;
  if (!csk) {
    // maybe another device enabled first — adopt its wrap if one waits
    const wrapRes = await accepted(`${BASE}/devices/${device.deviceId}/wrap`);
    if (wrapRes.status !== 204) {
      const { wrappedCsk } = (await wrapRes.json()) as { wrappedCsk: string };
      csk = await unwrapCsk(wrappedCsk, device.privateJwk);
    } else {
      csk = mintCsk();
      // self-wrap so the server state is complete from day one
      await accepted(`${BASE}/devices/${device.deviceId}/wrap`, {
        method: 'POST',
        body: JSON.stringify({ wrappedCsk: await wrapCsk(csk, device.publicJwk) }),
      });
    }
    await store.metaPut(CSK_KEY, csk);
  }
  await pushAllConnections(store);
}

const eraseServer = async (): Promise<boolean> => {
  const res = await apiFetch(BASE, { method: 'DELETE' }).catch(() => null);
  return !!res?.ok;
};

/** the global OFF switch: erase server state, keep local connections. Off here at once; an erase that did not reach
 *  the server is kept and sent again on the next app open */
export async function disableConnectionSync(store: StorageBackend): Promise<void> {
  await store.metaDelete(CSK_KEY);
  if (await eraseServer()) await store.metaDelete(ERASE_PENDING_KEY);
  else await store.metaPut(ERASE_PENDING_KEY, true);
}

async function settlePendingErase(store: StorageBackend): Promise<void> {
  if (!(await store.metaGet(ERASE_PENDING_KEY))?.value) return;
  if (await eraseServer()) await store.metaDelete(ERASE_PENDING_KEY);
}

interface SharedCopy {
  connectionId: string;
  cipher: string;
  updatedAt: string;
}

async function sharedCopies(): Promise<SharedCopy[] | null> {
  const res = await apiFetch(`${BASE}/connections`).catch(() => null);
  return res?.ok ? ((await res.json()) as SharedCopy[]) : null;
}

// two devices that sync at the same moment each hold a sign-in: within one session its number says which is the newer,
// whatever their clocks say
const isNewer = (theirs: ConnectorConnRow, mine: ConnectorConnRow): boolean => {
  const held = numberHere(mine);
  return theirs.sessionId === mine.sessionId && theirs.bundleNumber !== undefined && held !== undefined
    ? theirs.bundleNumber > held
    : Date.parse(theirs.refreshedAt) > Date.parse(mine.refreshedAt);
};

const numberHere = (row: ConnectorConnRow): number | undefined => heldNumber(row) ?? row.bundleNumber;

const PUSH_TRIES = 3;

/** true when the person's other devices find this device's sign-in, or a newer one, there — or none shares it at all.
 *  A newer one it meets is taken over instead of written over */
export async function pushConnection(store: StorageBackend, connectionId: string): Promise<boolean> {
  const csk = (await store.metaGet(CSK_KEY))?.value as string | undefined;
  if (!csk) return true;
  for (let tries = 0; tries < PUSH_TRIES; tries++) {
    const pushed = await pushOnce(store, csk, connectionId);
    if (pushed !== 'overtaken') return pushed;
  }
  return false;
}

async function pushOnce(store: StorageBackend, csk: string, connectionId: string): Promise<boolean | 'overtaken'> {
  const copies = await sharedCopies();
  if (!copies) return false; // offline: the next push wins
  const row = await store.connectorConnGet(connectionId);
  const bundle = await readBundle(store, connectionId);
  if (!row || !bundle) return false;
  const shared = copies.find((copy) => copy.connectionId === connectionId);
  // one this device cannot read any more is replaced
  const theirs = shared ? await decryptJson<ConnectionPayload>(csk, shared.cipher).catch(() => undefined) : undefined;
  if (theirs && isNewer(theirs, row)) {
    await adopt(store, theirs, row);
    return true;
  }
  const payload: ConnectionPayload = { ...row, bundle, bundleNumber: numberHere(row), bundleUnsaid: undefined };
  const cipher = await encryptJson(csk, payload);
  const res = await apiFetch(`${BASE}/connections/${connectionId}`, {
    method: 'PUT',
    body: JSON.stringify({ cipher, seen: shared?.updatedAt ?? null }),
  }).catch(() => null);
  return res?.status === 409 ? 'overtaken' : !!res?.ok;
}

export async function removeConnectionCipher(store: StorageBackend, connectionId: string): Promise<void> {
  if (!(await syncEnabled(store))) return;
  await apiFetch(`${BASE}/connections/${connectionId}`, { method: 'DELETE' }).catch(() => undefined);
}

export async function pushAllConnections(store: StorageBackend): Promise<void> {
  for (const row of await store.connectorConnAll()) {
    await pushConnection(store, row.id);
  }
}

const later = (a: string | undefined, b: string | undefined): string | undefined => {
  if (!a || !b) return a ?? b;
  return a > b ? a : b;
};

/** both devices' older history still to come: the lower bound absent is the party's floor, the earliest of all */
function joinedBackfill(a: ConnectorBackfill | undefined, b: ConnectorBackfill | undefined): ConnectorBackfill | undefined {
  if (!a || !b) return a ?? b;
  const until = a.until > b.until ? a.until : b.until;
  if (!a.since || !b.since) return { until };
  return { since: a.since < b.since ? a.since : b.since, until };
}

// a sibling's fresher sign-in brings its bundle, not its memory: its row that never synced would wipe this device's
// last sync (the next sync would ask the party's whole history) and the older history this device still owes
const adoptedRow = (remote: ConnectorConnRow, local: ConnectorConnRow | undefined): ConnectorConnRow => {
  const lastSyncAt = later(remote.lastSyncAt, local?.lastSyncAt);
  const backfill = joinedBackfill(remote.backfill, local?.backfill);
  return { ...remote, ...(lastSyncAt ? { lastSyncAt } : {}), ...(backfill ? { backfill } : {}) };
};

async function adopt(store: StorageBackend, remote: ConnectionPayload, local: ConnectorConnRow | undefined): Promise<void> {
  const { bundle, bundleUnsaid: _theirs, ...row } = adoptedRow(remote, local);
  // one write where the row holds the sign-in: an app closed between two would have neither the old one nor the new
  const inRow = custodyHere() === 'device';
  await store.connectorConnPut(inRow ? { ...row, bundle } : row);
  if (bundle && !inRow) await keepBundle(store, remote.id, { bundle, number: row.bundleNumber }, false);
}

export async function pullConnections(store: StorageBackend): Promise<number> {
  await settlePendingErase(store);
  const csk = (await store.metaGet(CSK_KEY))?.value as string | undefined;
  if (!csk) return 0;
  let adopted = 0;
  for (const row of (await sharedCopies()) ?? []) {
    try {
      const remote = await decryptJson<ConnectionPayload>(csk, row.cipher);
      const local = await store.connectorConnGet(remote.id);
      if (local && !isNewer(remote, local)) continue;
      await adopt(store, remote, local);
      adopted++;
    } catch (err) {
      // undecryptable blob (rotated CSK?) — never break the pull loop,
      // but DO tell GlitchTip: silent decrypt failures hid real bugs
      reportError('connectionsync', err);
    }
  }
  return adopted;
}

export async function requestEnrollment(store: StorageBackend): Promise<void> {
  await store.metaDelete(ERASE_PENDING_KEY);
  const device = await ensureDevice(store);
  await accepted(`${BASE}/devices`, registerBody(device));
}

export async function adoptWrapIfApproved(store: StorageBackend): Promise<boolean> {
  if (await syncEnabled(store)) return true;
  const device = await ensureDevice(store);
  const res = await apiFetch(`${BASE}/devices/${device.deviceId}/wrap`).catch(() => null);
  if (!res?.ok || res.status === 204) return false;
  const { wrappedCsk } = (await res.json()) as { wrappedCsk: string };
  await store.metaPut(CSK_KEY, await unwrapCsk(wrappedCsk, device.privateJwk));
  await pullConnections(store);
  return true;
}

export async function listSyncDevices(): Promise<SyncDeviceInfo[]> {
  const res = await apiFetch(`${BASE}/devices`).catch(() => null);
  if (!res?.ok) return [];
  return (await res.json()) as SyncDeviceInfo[];
}

export async function approveDevice(store: StorageBackend, target: SyncDeviceInfo): Promise<void> {
  const csk = (await store.metaGet(CSK_KEY))?.value as string | undefined;
  if (!csk) throw new Error('connection sync is not enabled on this device');
  await accepted(`${BASE}/devices/${target.deviceId}/wrap`, {
    method: 'POST',
    body: JSON.stringify({ wrappedCsk: await wrapCsk(csk, target.publicJwk) }),
  });
}

export async function revokeDevice(deviceId: string): Promise<void> {
  await accepted(`${BASE}/devices/${deviceId}`, { method: 'DELETE' });
}
