import type { StorageBackend } from '@/db/backend';
import { rowProblems } from '@/db/invariants';
import type { Repo } from '@/db/repo';
import type { EntityName } from '@/db/types';
import { minorUnits } from '@/domain/currency';
import { MINOR_UNITS_MARKER, MINOR_UNIT_ORDER, MINOR_UNIT_RULES, minorUnitChange } from '@/domain/minorUnitFields';
import type { CurrencyFrom } from '@/domain/minorUnitFields';
import { applyOp } from '@/sync/merge';

// every writer stored hundredths of the major unit, whatever the currency. A row in a currency without two decimals moves
// to its minor units as the server's MinorUnitFold moves it: the same change under the same id and stamp, so whichever
// writer comes second changes nothing and a later write always wins. It runs before the first round: a change an older
// build queued in hundredths must leave with the one that outranks it

type Row = Record<string, unknown> & { id: string; spaceId: string; deleted: 0 | 1; fieldVersions: Record<string, string> };

interface Pending {
  entity: EntityName;
  id: string;
  spaceId: string;
  currency: string;
}

const present = (value: unknown): boolean => value !== undefined && value !== null;
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const needsIt = (currency: string | null, row: Row): currency is string => !!currency && minorUnits(currency) !== 2 && !present(row[MINOR_UNITS_MARKER]);

/** the parents whose rows still need it, by id: what their children are written in */
function pendingCurrencies(rows: readonly Row[]): Map<string, string> {
  const pending = new Map<string, string>();
  for (const row of rows) {
    const currency = text(row.currency);
    if (needsIt(currency, row) && !pending.has(row.id)) pending.set(row.id, currency);
  }
  return pending;
}

function currencyOf(from: CurrencyFrom, row: Row, parents: Record<'transaction' | 'holding', Map<string, string>>): string | null {
  if (from === 'own') return text(row.currency);
  const parentId = text(from === 'transaction' ? row.txId : row.holdingId);
  return parentId === null ? null : (parents[from].get(parentId) ?? null);
}

/** the rows still in hundredths, read before any write: on almost every start there is none and no write set opens */
async function pendingRows(store: StorageBackend): Promise<Pending[]> {
  const read = new Map<EntityName, Row[]>();
  const rowsOf = async (entity: EntityName): Promise<Row[]> => {
    const known = read.get(entity);
    if (known) return known;
    const rows = (await store.allRows(entity)) as unknown as Row[];
    read.set(entity, rows);
    return rows;
  };
  const parents = { transaction: pendingCurrencies(await rowsOf('transaction')), holding: pendingCurrencies(await rowsOf('holding')) };
  const pending: Pending[] = [];
  for (const entity of MINOR_UNIT_ORDER) {
    const rule = MINOR_UNIT_RULES[entity];
    if (!rule) continue;
    for (const row of await rowsOf(entity)) {
      const currency = currencyOf(rule.from, row, parents);
      if (row.deleted === 0 && needsIt(currency, row)) pending.push({ entity, id: row.id, spaceId: row.spaceId, currency });
    }
  }
  return pending;
}

/** rescales every row still in hundredths of a currency without two decimals, all in one set; returns how many it wrote.
 *  A row the store would refuse as rescaled is left for the server's change to reach it */
export async function foldMinorUnits(store: StorageBackend, repo: Repo): Promise<number> {
  const pending = await pendingRows(store);
  if (pending.length === 0) return 0;
  return repo.atomic(async (tx) => {
    let written = 0;
    for (const { entity, id, spaceId, currency } of pending) {
      const row = (await tx.store.get(entity, id)) as Row | undefined;
      if (row?.deleted !== 0) continue;
      const change = minorUnitChange(entity, row, MINOR_UNIT_RULES[entity]?.from === 'own' ? text(row.currency) : currency);
      if (!change) continue;
      const op = { opId: change.opId, spaceId, entity, entityId: id, fields: change.fields, hlc: change.hlc };
      if (rowProblems(entity, { ...applyOp(row, op).row, id, spaceId }).length > 0) continue;
      written += await tx.upsertStamped(spaceId, [{ entity, entityId: id, fields: change.fields, hlc: change.hlc, opId: change.opId }]);
    }
    return written;
  });
}
