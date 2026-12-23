import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { LineCat, ReceiptItem, ReceiptRow } from '@/db/types';
import { importOpId } from '@/domain/feedIds';
import { BUNDLED_READER_KEYS } from '@/domain/readerCatalog';
import { NO_CATALOG, lineMark } from '@/domain/receiptLineCats';

// Builds before kept the reader's answers on the lines of a photo (`items[].catId`) and by line NAME on a fetched
// receipt (`itemCats`, `itemCatsFor`). They move to one answer per line (`lineCats`). The server's fold writes the very
// same ops, with the same ids and stamps — right behind the value they replace — so whichever lands second changes
// nothing, a later write wins over them, and a copy that never syncs moves its own rows the same way

type OldItem = ReceiptItem & { catId?: string | null };

/** a receipt row as those builds wrote it; read here alone, so the old fields stay out of the row's type */
interface OldShape extends Pick<ReceiptRow, 'id' | 'spaceId' | 'source' | 'deleted' | 'fieldVersions' | 'lineCats'> {
  items?: OldItem[];
  itemCats?: Record<string, string> | null;
}

type Stamped = Parameters<Repo['upsertStamped']>[1][number];

const behind = (stamp: string): string => `${stamp}~`;

// what JS calls white space, written out: the server's twin (ReceiptLineCatsFold) lists the very same, .NET's \s differs
const SPACES = /[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;

/** a name's key as the server computes it too: İ and Σ go first, the two letters JS lowercases otherwise than .NET (a dot
 *  kept, a final sigma) — a name an older build keyed with a final sigma finds nothing and is asked again */
export const plainNameKey = (name: string): string =>
  name.replaceAll('\u0130', 'i\u0307').replaceAll('\u03a3', '\u03c3').toLowerCase().replaceAll(SPACES, ' ').trim();

/** the same name as a device set to Turkish keyed it: I is ı there, İ is i */
export const turkishNameKey = (name: string): string => plainNameKey(name.replaceAll('I', '\u0131').replaceAll('\u0130', 'i'));

/** the answer kept for a line's name: under the plain key, else under the Turkish one */
function keptFor(byName: Readonly<Record<string, string>>, name: string): string | undefined {
  for (const key of [plainNameKey(name), turkishNameKey(name)]) if (Object.hasOwn(byName, key)) return byName[key];
  return undefined;
}

const answered = (item: Pick<ReceiptItem, 'name' | 'totalCents'>, said: Omit<LineCat, 'of' | 'v'>): LineCat => ({ of: lineMark(item), ...said, v: NO_CATALOG });

/** the old reader was told to give weights in kilograms: a photo's quantity that is no whole number was one. A reading
 *  that keeps answers per line says its unit itself, so its rows are never taken for old ones on any later start */
const weighedWithoutUnit = (row: OldShape, item: OldItem): boolean =>
  row.source === 'photo' && row.lineCats === undefined && item.qty !== undefined && !Number.isInteger(item.qty) && !item.unit;

function shaped(row: OldShape, item: OldItem): ReceiptItem {
  const line: OldItem = { ...item };
  delete line.catId;
  return weighedWithoutUnit(row, item) ? { ...(line as ReceiptItem), unit: 'kg' } : (line as ReceiptItem);
}

/** a photo's answers leave its lines; a key of another space's own, or one the list never had, leaves nothing */
function linesOp(row: OldShape): Stamped | null {
  const stamp = row.fieldVersions.items;
  const items = row.items;
  if (!stamp || !items?.some((item) => Object.hasOwn(item, 'catId') || weighedWithoutUnit(row, item))) return null;
  const moved = items.map((item) => shaped(row, item));
  const lineCats: Record<string, LineCat> = {};
  items.forEach((item, index) => {
    if (item.catId && BUNDLED_READER_KEYS.has(item.catId)) lineCats[String(index)] = answered(moved[index], { s: 'cat', k: item.catId });
  });
  return { entity: 'receipt', entityId: row.id, fields: { items: moved, lineCats }, hlc: behind(stamp), opId: importOpId(`repair:receipt-line-cats:${row.spaceId}:${row.id}:items`) };
}

/** a fetched receipt's answers by name go to each product line that carries the name; "none fits" is asked once more,
 *  as no list version is ever the one it was said against */
function namesOp(row: OldShape): Stamped | null {
  const stamp = row.fieldVersions.itemCats;
  const byName = row.itemCats;
  if (!stamp || !byName) return null;
  const lineCats: Record<string, LineCat> = {};
  (row.items ?? []).forEach((item, index) => {
    if (item.kind || (item.totalCents !== null && item.totalCents <= 0)) return;
    const said = keptFor(byName, item.name);
    if (said === undefined) return;
    if (BUNDLED_READER_KEYS.has(said)) lineCats[String(index)] = answered(item, { s: 'cat', k: said });
    else if (said === '') lineCats[String(index)] = answered(item, { s: 'none' });
  });
  return {
    entity: 'receipt',
    entityId: row.id,
    fields: { lineCats, itemCats: null, itemCatsFor: null },
    hlc: behind(stamp),
    opId: importOpId(`repair:receipt-line-cats:${row.spaceId}:${row.id}:itemCats`),
  };
}

/** every start of the app on a confirmed copy; a removed receipt stays as it is */
export async function foldLineCats(store: StorageBackend, repo: Repo): Promise<number> {
  let changed = 0;
  for (const held of await store.allRows('receipt')) {
    const row: OldShape = held;
    if (row.deleted !== 0) continue;
    const writes = [linesOp(row), namesOp(row)].filter((write): write is Stamped => write !== null);
    changed += await repo.upsertStamped(row.spaceId, writes);
  }
  return changed;
}
