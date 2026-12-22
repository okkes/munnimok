import { v7 as uuidv7 } from 'uuid';
import { forgetNavCache } from '@/features/navigation/navCache';
import { forgetReceiptSettings } from '@/features/shopping/receiptConsent';

/** fully local: no network, no sync; signing out keeps the profile and its data, only explicit deletion removes anything */
export interface OfflineProfile {
  id: string;
  name: string;
  createdAt: number;
  /** avatar preset id ("icon|color"), set from the profile screen */
  picture?: string;
  /** a profile born from "Go offline" ADOPTS the signed-in identity's store: this is that identity key (e.g. "user_abc") */
  storeKey?: string;
}

const KEY = 'munni_offline_profiles';

export function listOfflineProfiles(): OfflineProfile[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as OfflineProfile[]) : [];
    return Array.isArray(parsed) ? parsed.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string') : [];
  } catch {
    return [];
  }
}

function keep(profile: OfflineProfile): OfflineProfile {
  localStorage.setItem(KEY, JSON.stringify([...listOfflineProfiles(), profile]));
  return profile;
}

const newProfile = (name: string, picture?: string): OfflineProfile => ({ id: uuidv7(), name: name.trim() || 'munni', createdAt: Date.now(), picture });

/** always a fresh profile: each is a fully separate world with its own store */
export const addOfflineProfile = (name: string): OfflineProfile => keep(newProfile(name));

/** a profile that is filled before anybody can choose it: one that could not be filled was never there */
export async function addFilledProfile(name: string, picture: string | undefined, fill: (storeName: string) => Promise<void>): Promise<OfflineProfile> {
  const profile = newProfile(name, picture);
  const { identityDbName } = await import('@/db/schema');
  await fill(identityDbName(`offline_${profile.id}`));
  return keep(profile);
}

/** online→offline conversion: adopts the identity's store, no copying (the local-first store IS the data); nothing merges */
export function adoptOfflineProfile(name: string, picture: string | undefined, storeKey: string): OfflineProfile {
  return keep({ ...newProfile(name, picture), storeKey });
}

/** the stores "Go offline" handed to a profile: no signed-in identity opens one again */
export function adoptedStoreKeys(): Set<string> {
  return new Set(listOfflineProfiles().flatMap((p) => (p.storeKey ? [p.storeKey] : [])));
}

export function offlineProfileName(id: string): string | undefined {
  return listOfflineProfiles().find((p) => p.id === id)?.name;
}

export function getOfflineProfile(id: string): OfflineProfile | undefined {
  return listOfflineProfiles().find((p) => p.id === id);
}

export function updateOfflineProfile(id: string, changes: Pick<Partial<OfflineProfile>, 'name' | 'picture'>): void {
  const updated = listOfflineProfiles().map((p) => (p.id === id ? { ...p, ...changes } : p));
  localStorage.setItem(KEY, JSON.stringify(updated));
}

// deletes the profile AND everything it owns: the identity database (Dexie or SQLCipher), the app-lock config,
// the registry row; irreversible
export async function deleteOfflineProfile(id: string): Promise<void> {
  const { destroyStorage } = await import('@/db/openStore');
  const { identityDbName } = await import('@/db/schema');
  // an adopted profile lives in the rebound store — destroy THAT one
  const key = getOfflineProfile(id)?.storeKey ?? `offline_${id}`;
  await destroyStorage(identityDbName(key)).catch(() => undefined);
  localStorage.removeItem(`munni_lock_${key}`);
  forgetNavCache(key);
  forgetReceiptSettings({ kind: 'offline', profileId: id });
  localStorage.setItem(KEY, JSON.stringify(listOfflineProfiles().filter((p) => p.id !== id)));
}
