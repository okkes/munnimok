import type { StorageBackend } from '@/db/backend';
import type { StoreConnRow } from '@/db/types';
import { sourcesOf } from '@/domain/accountSources';
import type { ProviderManifest } from './types';

/** the field a party lists its banks in (an aggregator's institutions); a party that is one bank has none */
export const bankFieldOf = (manifest: Pick<ProviderManifest, 'auth'>): string | undefined =>
  manifest.auth.steps.flatMap((step) => step.fields).find((field) => field.type === 'lookup')?.key;

// the person's live connections a new sign-in would reach the same bank through: of the same party, and where the party
// lists banks, one whose accounts name the bank picked (an account row carries the institution its consent was for)
export async function sameBankConnections(
  store: StorageBackend,
  manifest: Pick<ProviderManifest, 'id' | 'kind' | 'auth'>,
  values: Readonly<Record<string, string>>,
): Promise<StoreConnRow[]> {
  if (manifest.kind !== 'bank') return [];
  const metas = (await store.allRows('storeConn')).filter((meta) => meta.deleted === 0 && meta.store === manifest.id);
  if (metas.length === 0) return [];
  const field = bankFieldOf(manifest);
  if (!field) return metas;
  const picked = values[field];
  if (!picked) return [];
  const accounts = (await store.allRows('account')).filter((account) => account.deleted === 0 && account.bankId === picked);
  return metas.filter((meta) =>
    accounts.some((account) => account.connectionId === meta.id || sourcesOf(account).some((source) => source.connectionId === meta.id)),
  );
}
