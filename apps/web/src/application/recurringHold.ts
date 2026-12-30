import { writeTxTransform } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { RecurringRow } from '@/db/types';
import { canBeRecurringCost, costIdsOf } from '@/domain/recurring';
import { rowsTurningAlong } from './reimbursementHold';
import { otherReadings, txAsStored } from './txRecord';

// Money coming in is no recurring cost, so a payment one counts is not turned around under it. As with reimbursements
// every space says for itself what a payment belongs to, and its direction is one fact for all of them

export interface CountingCost {
  txId: string;
  recurringId: string;
  name: string;
}

export interface RecurringHold {
  /** the costs of this space, which the person can take the payment out of here */
  here: CountingCost[];
  /** the names of those of another space */
  elsewhere: string[];
}

/** a cost that is gone counts nothing any more */
async function liveCost(store: StorageBackend, id: string): Promise<RecurringRow | undefined> {
  const cost = await store.get('recurring', id);
  return cost?.deleted === 0 ? cost : undefined;
}

async function costsOf(store: StorageBackend, tx: Pick<SpaceTx, 'id' | 'recurringId' | 'splits'>): Promise<CountingCost[]> {
  const costs = await Promise.all(costIdsOf(tx).map((id) => liveCost(store, id)));
  return costs.flatMap((cost) => (cost ? [{ txId: tx.id, recurringId: cost.id, name: cost.name }] : []));
}

/** the recurring costs that count `tx`, or a row that would turn along with it; null when nothing would come in */
export async function recurringHoldOf(store: StorageBackend, tx: SpaceTx): Promise<RecurringHold | null> {
  const hold: RecurringHold = { here: [], elsewhere: [] };
  for (const raw of [tx, ...(await rowsTurningAlong(store, tx))]) {
    if (!canBeRecurringCost(raw.amountCents)) continue;
    const seen = raw === tx ? tx : await txAsStored(store, tx.spaceId, raw.id);
    if (seen) hold.here.push(...(await costsOf(store, seen)));
    const record = await store.get('transaction', raw.id);
    for (const reading of record ? await otherReadings(store, tx.spaceId, record) : []) {
      hold.elsewhere.push(...(await costsOf(store, reading)).map((cost) => cost.name));
    }
  }
  return hold.here.length + hold.elsewhere.length > 0 ? hold : null;
}

/** what is still held once the person took the payment out of `letGo` */
export function stillHeld(hold: RecurringHold | null | undefined, letGo: readonly string[]): RecurringHold | null {
  if (!hold) return null;
  const here = hold.here.filter((cost) => !letGo.includes(cost.recurringId));
  return here.length + hold.elsewhere.length > 0 ? { ...hold, here } : null;
}

/** Takes payments out of the recurring costs the person named: only the payments' own links go, the costs with their
 *  amounts, their schedules and their other payments stay as they are. True when a link went */
export async function takeOutOfCosts(set: Repo, spaceId: string, costs: readonly CountingCost[]): Promise<boolean> {
  let went = false;
  for (const txId of new Set(costs.map((cost) => cost.txId))) {
    const ids = new Set(costs.filter((cost) => cost.txId === txId).map((cost) => cost.recurringId));
    const tx = await txAsStored(set.store, spaceId, txId);
    if (!tx || !costIdsOf(tx).some((id) => ids.has(id))) continue;
    const parts = tx.splits?.some((part) => part.recurringId && ids.has(part.recurringId))
      ? { splits: tx.splits.map((part) => (part.recurringId && ids.has(part.recurringId) ? { ...part, recurringId: undefined } : part)) }
      : {};
    await writeTxTransform(set, tx, { ...(tx.recurringId && ids.has(tx.recurringId) ? { recurringId: '' } : {}), ...parts });
    went = true;
  }
  return went;
}
