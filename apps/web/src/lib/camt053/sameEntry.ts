import type { TransactionRow } from '@/db/types';
import type { CamtEntry } from './parse';

// the rule for "this statement entry is a payment the account already holds under another id": docs/connectors/camt053.md,
// "One payment, two routes"; the C# twin is server/src/Munni.Api/ImportWatch/SameEntry.cs

type HeldRow = Pick<TransactionRow, 'id' | 'accountId' | 'date' | 'amountCents' | 'currency' | 'merchant' | 'importRef' | 'deleted'> &
  Partial<Pick<TransactionRow, 'pending' | 'adjustment' | 'description'>>;

type Entry = Pick<CamtEntry, 'date' | 'amountCents' | 'currency' | 'counterpartyName' | 'description'> & { bankRefs: readonly string[] };

/** references a file reader built from content, the old placeholder included */
const isFileBuiltRef = (ref: string): boolean => /^(?:\d{4}-\d{2}-\d{2})?:\d+:/.test(ref) || ref.toUpperCase() === 'NOTPROVIDED';

/** references some reader built from content: the connector's (`syn-`, `ing-d-`) and the file readers' */
export const isBuiltRef = (ref: string): boolean => /^(?:syn-|ing-d-)/.test(ref) || isFileBuiltRef(ref);

/** the name a row of this entry shows, as every route writes it */
export const merchantFace = (entry: Pick<CamtEntry, 'counterpartyName' | 'description'>): string =>
  entry.counterpartyName ?? entry.description.slice(0, 40);

const face = (text: string | undefined): string => (text ?? '').trim().toUpperCase();

function sameFacts(entry: Entry, row: HeldRow): boolean {
  return (
    row.deleted === 0 &&
    row.pending !== 1 &&
    row.adjustment !== 1 &&
    !!row.importRef &&
    row.date === entry.date &&
    row.amountCents === entry.amountCents &&
    row.currency === entry.currency
  );
}

/** a row two references tell apart is another payment; where either side built its own, the name decides, and for a row
 *  a file reader built its id for, the text too: that reader wrote the entry's own */
function samePayment(entry: Entry, row: HeldRow): boolean {
  const ref = row.importRef ?? '';
  if (entry.bankRefs.includes(ref)) return true;
  if (entry.bankRefs.length > 0 && !isBuiltRef(ref)) return false;
  return face(row.merchant) === face(merchantFace(entry)) && (!isFileBuiltRef(ref) || row.description === entry.description);
}

/**
 * The row of `rows` (one account's) this entry is, when it is not the entry's own id: the first not yet taken, so identical
 * entries take identical rows one each in the file's order and an entry with no row left becomes a row of its own.
 * `own` are the ids the statement's entries map to: those rows are theirs.
 */
export function heldRowFor<R extends HeldRow>(
  entry: Entry,
  rows: readonly R[],
  taken: ReadonlySet<string>,
  own: ReadonlySet<string>,
): R | undefined {
  const free = rows.filter((row) => !taken.has(row.id) && !own.has(row.id) && sameFacts(entry, row));
  return free.find((row) => entry.bankRefs.includes(row.importRef ?? '')) ?? free.find((row) => samePayment(entry, row));
}
