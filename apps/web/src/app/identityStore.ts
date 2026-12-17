import { identityDbName } from '@/db/schema';
import type { StoreUse } from '@/db/openStore';
import { identityKey } from './session';
import type { Identity } from './session';

const USE: Record<Identity['kind'], StoreUse> = { user: 'synced', offline: 'own', demo: 'demo' };

/** the database an identity lives in on this device, and what stands behind it */
export const identityStore = (identity: Identity): { name: string; use: StoreUse } => ({
  name: identityDbName(identityKey(identity)),
  use: USE[identity.kind],
});
