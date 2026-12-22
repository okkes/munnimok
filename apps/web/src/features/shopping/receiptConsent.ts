import type { Identity } from '@/app/session';

// the reader's consent and its standing orders belong to a person, not to the device: a shared phone must never hand one
// person's "yes" to the next. Kept light (no app imports) so the sign-out in app/session can forget them

/** the account's name for each (application/accountSettings) and its home on the device, before the owner */
export const RECEIPT_SETTINGS = [
  { key: 'receiptAi', name: 'munni_receipt_ai' },
  { key: 'receiptAutoRead', name: 'munni_receipt_auto_read' },
  { key: 'receiptAutoCategorise', name: 'munni_receipt_auto_categorise' },
  { key: 'receiptPhotoCleanup', name: 'munni_receipt_photo_cleanup' },
] as const;

export type ReceiptSettingName = (typeof RECEIPT_SETTINGS)[number]['name'];

export const accountSettingsStateKey = (sub: string): string => `munni_account_settings:${sub}`;

function ownerOf(identity: Identity): string {
  switch (identity.kind) {
    case 'user':
      return `user:${identity.sub}`;
    case 'offline':
      return `offline:${identity.profileId}`;
    case 'demo':
      return 'demo';
  }
}

export const ownedKey = (name: ReceiptSettingName, identity: Identity): string => `${name}:${ownerOf(identity)}`;

let takenOver = false;

/** null without an owner: nobody signed in has consented to anything */
export function readOwned(name: ReceiptSettingName, identity: Identity | null): string | null {
  if (!identity) return null;
  try {
    if (!takenOver) takeOverDeviceSettings();
    return localStorage.getItem(ownedKey(name, identity));
  } catch {
    return null;
  }
}

export function writeOwned(name: ReceiptSettingName, identity: Identity | null, value: string | null): void {
  if (!identity) return;
  try {
    if (!takenOver) takeOverDeviceSettings();
    if (value === null) localStorage.removeItem(ownedKey(name, identity));
    else localStorage.setItem(ownedKey(name, identity), value);
  } catch {
    // a private window keeps nothing: the setting holds its default here
  }
}

interface StoredState {
  at?: Record<string, string>;
  known?: Record<string, string | null>;
  pending?: string[];
  adopted?: boolean;
}

function readState(sub: string): StoredState | null {
  try {
    const raw = JSON.parse(localStorage.getItem(accountSettingsStateKey(sub)) ?? 'null') as StoredState | null;
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

/** the account's bookkeeping forgets a value this device no longer holds, so the next round takes the account's entry
 *  instead of sending the default over it; a choice not yet sent stays pending and goes out as the default */
function forgetKnown(state: StoredState, key: string): void {
  if (state.pending?.includes(key)) return;
  if (state.known) delete state.known[key];
  if (state.at) delete state.at[key];
}

/** the device-wide values of older builds go only to an account whose own entry, as the account confirmed it, says the
 *  same; an offline profile or the demo has no such entry and is asked again */
export function takeOverDeviceSettings(): void {
  takenOver = true;
  const device = RECEIPT_SETTINGS.map((setting) => ({ ...setting, value: localStorage.getItem(setting.name) }));
  if (device.every((setting) => setting.value === null)) return;
  for (const sub of accountsOnDevice()) takeOverFor(sub, device);
  for (const { name } of RECEIPT_SETTINGS) localStorage.removeItem(name);
}

type DeviceSetting = (typeof RECEIPT_SETTINGS)[number] & { value: string | null };

function accountsOnDevice(): string[] {
  const prefix = accountSettingsStateKey('');
  const subs: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) subs.push(key.slice(prefix.length));
  }
  return subs;
}

function takeOverFor(sub: string, device: readonly DeviceSetting[]): void {
  const state = readState(sub);
  if (!state) return;
  const identity: Identity = { kind: 'user', sub };
  for (const { key, name, value } of device) {
    const confirmed = state.adopted === true && !state.pending?.includes(key) && state.known?.[key] === value;
    if (value !== null && confirmed && localStorage.getItem(ownedKey(name, identity)) === null) localStorage.setItem(ownedKey(name, identity), value);
    else if (!confirmed && state.known?.[key] !== null) forgetKnown(state, key);
  }
  localStorage.setItem(accountSettingsStateKey(sub), JSON.stringify(state));
}

/** a person who leaves the device takes their consent along: a later sign-in gets it back from the account */
export function forgetReceiptSettings(identity: Identity): void {
  try {
    for (const { name } of RECEIPT_SETTINGS) localStorage.removeItem(ownedKey(name, identity));
    if (identity.kind !== 'user') return;
    const state = readState(identity.sub);
    if (!state) return;
    for (const { key } of RECEIPT_SETTINGS) forgetKnown(state, key);
    localStorage.setItem(accountSettingsStateKey(identity.sub), JSON.stringify(state));
  } catch {
    // storage may be unavailable mid-sign-out; nothing of it is read without its owner
  }
}
