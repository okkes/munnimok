import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { TransactionRow, TxMetaRow } from '@/db/types';
import { legacyMintId, partMirrorSourceId } from '@/domain/feedIds';
import { openingMove } from '@/domain/manualBalance';
import { isLiability } from '@/features/accounts/accountTypes';

// a hand-kept account moves from its stored total to an opening once, as the server's ManualOpeningFold does: the same
// change under the same id and stamp, so whichever writer comes second changes nothing and a later write always wins.
// It runs before anything that adds rows to such an account, or a fresh row would be read as part of the old total

export interface OpeningPass {
  /** an account with an entry this copy does not hold: 'wait' where a server writes the opening from rows of its own,
   *  'write' on a copy that is all there is, or one the server confirmed */
  unseen: 'wait' | 'write';
}

type Pointer = { linkedAccountId?: string | null; transferPeerId?: string | null };

// two spaces that named a wallet of their own for one bank payment kept their entries under one id, and a device keeps
// one row per id: the wallet whose entry is not the row held here would get an opening that leaves the entry out, while
// the server counts it, and the two openings would compete
function accountsWithUnseenEntry(rows: readonly TransactionRow[], overlays: readonly TxMetaRow[]): Set<string> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const unseen = new Set<string>();
  const check = (sourceRef: string, pointer: Pointer) => {
    if (!pointer.linkedAccountId || !pointer.transferPeerId || pointer.transferPeerId !== legacyMintId(sourceRef)) return;
    const entry = byId.get(pointer.transferPeerId);
    if (entry?.deleted !== 0 || entry.accountId !== pointer.linkedAccountId) unseen.add(pointer.linkedAccountId);
  };
  const holders = [...rows.map((row) => ({ txId: row.id, holder: row })), ...overlays.map((overlay) => ({ txId: overlay.txId, holder: overlay }))];
  for (const { txId, holder } of holders) {
    if (holder.deleted !== 0) continue;
    check(txId, holder);
    for (const part of holder.splits ?? []) if (part.id) check(partMirrorSourceId(txId, part.id), part);
  }
  return unseen;
}

/** writes the opening of every hand-kept account that has none yet; returns how many it wrote */
export async function moveManualOpenings(store: StorageBackend, repo: Repo, pass: OpeningPass): Promise<number> {
  const pending = (await store.allRows('account')).filter((a) => a.deleted === 0 && a.source === 'manual' && (a.openingCents ?? null) === null);
  if (pending.length === 0) return 0;
  const rows = await store.allRows('transaction');
  const held = pass.unseen === 'wait' ? accountsWithUnseenEntry(rows, await store.allRows('txMeta')) : new Set<string>();
  let moved = 0;
  for (const account of pending) {
    if (held.has(account.id)) continue;
    const move = openingMove(account, isLiability(account.type), rows);
    moved += await repo.upsertStamped(account.spaceId, [
      { entity: 'account', entityId: account.id, fields: move.fields, hlc: move.hlc, opId: move.opId },
    ]);
  }
  return moved;
}
