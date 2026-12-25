import { writeTxTransform } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { TransactionRow } from '@/db/types';
import { unitsOf, withUnitEvents } from '@/domain/eventClaims';
import { txMetaId } from '@/domain/feedIds';
import { reportError } from '@/lib/report';
import { followEvents } from './eventFollow';

/** the space's own word on a payment's event: its row, or its overlay of a bank payment (never the view's derived parts) */
async function storedWord(repo: Repo, tx: SpaceTx): Promise<Pick<TransactionRow, 'amountCents' | 'currency' | 'eventId' | 'splits'>> {
  if (!tx.feedSpaceId) {
    const row = await repo.store.get('transaction', tx.id);
    return { amountCents: tx.amountCents, currency: tx.currency, eventId: row?.eventId, splits: row?.splits };
  }
  const meta = await repo.store.get('txMeta', txMetaId(tx.spaceId, tx.id));
  return meta?.deleted === 0 ? { amountCents: tx.amountCents, currency: tx.currency, eventId: meta.eventId, splits: meta.splits } : { amountCents: tx.amountCents, currency: tx.currency };
}

export interface UnitPick {
  tx: SpaceTx;
  /** the unit keys of the payment (see `unitsOf`) */
  keys: readonly string[];
}

/** units of payments into an event, or out of the one they are in (null); the claims follow in the same step, and the
 *  event's other spaces on this device with them. Returns the units it moved */
export async function setUnitsEvent(repo: Repo, picks: readonly UnitPick[], eventId: string | null): Promise<number> {
  const touched = new Set<string>(eventId ? [eventId] : []);
  let moved = 0;
  for (const { tx, keys } of picks) {
    const stored = await storedWord(repo, tx);
    const units = unitsOf(stored).filter((unit) => keys.includes(unit.key));
    for (const unit of units) if (unit.eventId) touched.add(unit.eventId);
    const fields = withUnitEvents(stored, new Map(keys.map((key) => [key, eventId])));
    if (Object.keys(fields).length === 0) continue;
    await writeTxTransform(repo, tx, fields);
    moved += units.length;
  }
  // the one place that decides what a space attaching or letting go writes into the event: the pass
  if (touched.size > 0) await followEvents(repo.store, repo.upkeep(), [...touched]).catch((err: unknown) => reportError('eventFollow', err));
  return moved;
}

export const setUnitEvent = (repo: Repo, tx: SpaceTx, key: string, eventId: string | null): Promise<number> => setUnitsEvent(repo, [{ tx, keys: [key] }], eventId);
