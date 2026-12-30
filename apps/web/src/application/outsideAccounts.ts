import type { StorageBackend } from '@/db/backend';
import { otherSpacesType, spaceAccountLinks, visibleAccounts } from '@/db/joined';
import type { SpaceAccount } from '@/db/joined';

export interface OutsideAccount {
  account: SpaceAccount;
  /** the space a hand-kept account lives in; absent for a bank or statement account, which lives in none */
  spaceName?: string;
}

/** #815: the accounts on this device that a space does not show. A movement may name one as its other side, and nothing
 *  is booked on it from that space. Pots, wallets munni made, archived and merged accounts and those of a space that
 *  is gone are no counterparties */
export async function outsideAccounts(store: StorageBackend, spaceId: string): Promise<OutsideAccount[]> {
  const [spaces, accounts, links, allLinks] = await Promise.all([
    store.allRows('space'),
    store.allRows('account'),
    spaceAccountLinks(store, spaceId),
    store.allRows('accountLink'),
  ]);
  const names = new Map(spaces.filter((space) => space.deleted === 0).map((space) => [space.id, space.name]));
  const gone = new Set(spaces.filter((space) => space.deleted !== 0).map((space) => space.id));
  const attached = new Set(links.map((link) => link.accountId));
  return accounts
    .filter((account) => account.deleted === 0 && account.spaceId !== spaceId && !attached.has(account.id) && !gone.has(account.spaceId))
    .filter((account) => !account.archived && !account.defaultFor && !account.mergedInto && account.type !== 'funding')
    .map((account) => ({ account: { ...account, type: otherSpacesType(account, allLinks), outside: true as const }, spaceName: names.get(account.spaceId) }));
}

/** every account a payment of this space may be recognised to name, the space's own first: what recognises by a number
 *  reads all of them, what recognises by a name only the space's own (matchCounterAccount) */
export async function reachableAccounts(store: StorageBackend, spaceId: string): Promise<SpaceAccount[]> {
  const [own, outside] = await Promise.all([visibleAccounts(store, spaceId), outsideAccounts(store, spaceId)]);
  return [...own, ...outside.map((entry) => entry.account)];
}
