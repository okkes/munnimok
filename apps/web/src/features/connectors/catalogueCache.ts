import type { StorageBackend } from '@/db/backend';
import type { Catalogue, ProviderManifest } from './types';

// cached in the identity's meta store so the hub renders offline and the next fetch rides the ETag;
// demo and offline identities get no call
export const CATALOGUE_META_KEY = 'connectorCatalogue';

export interface Cached {
  etag: string | null;
  catalogue: Catalogue;
  at: string;
}

export async function readCachedCatalogue(store: StorageBackend): Promise<Cached | undefined> {
  return (await store.metaGet(CATALOGUE_META_KEY))?.value as Cached | undefined;
}

/** a party's manifest as this device last heard it; undefined before the catalogue was ever read here */
export async function cachedManifest(store: StorageBackend, provider: string): Promise<ProviderManifest | undefined> {
  return (await readCachedCatalogue(store))?.catalogue.providers.find((p) => p.id === provider);
}
