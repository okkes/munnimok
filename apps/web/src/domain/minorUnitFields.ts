import type { EntityName } from '@/db/types';
import { convertMinor, legacyHundredths, minorUnits } from '@/domain/currency';
import { importOpId } from '@/domain/feedIds';
import { lineMark } from '@/domain/receiptLineCats';
import { FLOOR_STAMP, STAMP_ROOM, behindStamp } from '@/sync/hlc';

// Where each synced row keeps amounts and which currency they are in: the same table as the server's
// Sync/MinorUnitFields.cs, path for path. "a[]" is every element of an array, "a{}" every value of an object.

/** on a row whose amounts are minor units of a currency without two decimals */
export const MINOR_UNITS_MARKER = 'minorUnits';

/** own: the row's currency field; transaction / holding: the currency of the row its txId / holdingId names */
export type CurrencyFrom = 'own' | 'transaction' | 'holding';

export interface MinorUnitRule {
  readonly from: CurrencyFrom;
  readonly paths: readonly string[];
}

// rows in the space's currency (budget, goal, recurring, plan, event, activity) are absent: every currency a space can
// have has two decimals, and a receipt without a currency of its own is one of them. A recurring cost or a card's receipt
// that names a currency of its own is written only by a build past this move, already in minor units
export const MINOR_UNIT_RULES: Readonly<Partial<Record<EntityName, MinorUnitRule>>> = {
  account: { from: 'own', paths: ['balanceCents', 'openingCents', 'originalCents', 'paymentCents', 'bankTerms.originalCents', 'bankTerms.paymentCents'] },
  // a link's `creditCents` is left out on purpose: only a build past this move writes it, already in minor units
  transaction: { from: 'own', paths: ['amountCents', 'splits[].amountCents', 'splits[].cats[].amountCents', 'cats[].amountCents', 'reimbursements[].amountCents'] },
  txMeta: { from: 'transaction', paths: ['splits[].amountCents', 'splits[].cats[].amountCents', 'cats[].amountCents', 'reimbursements[].amountCents'] },
  receipt: { from: 'own', paths: ['totalCents', 'items[].unitCents', 'items[].totalCents', 'items[].discountCents'] },
  receiptLink: { from: 'transaction', paths: ['picks{}[].amountCents'] },
  eventTx: {
    from: 'own',
    paths: [
      'txAbsCents',
      'absCents',
      'amountCents',
      'spentCents',
      'receivedCents',
      'card.parts[].absCents',
      'card.receipts[].totalCents',
      'card.receipts[].items[].cents',
      'card.reimbursements[].cents',
      'card.loan.cents',
    ],
  },
  holding: { from: 'own', paths: ['manualPriceCents'] },
  lot: { from: 'holding', paths: ['priceCents', 'totalCents'] },
};

/** the rows whose currency another row holds come first: their parent's marker is what says they still need it */
export const MINOR_UNIT_ORDER: readonly EntityName[] = ['txMeta', 'receiptLink', 'lot', 'account', 'transaction', 'receipt', 'eventTx', 'holding'];

// what an amount stood in before minor units: hundredths of the major unit, read as a code without a minor unit of its own
const LEGACY_SCALE = 'XXX';
const LINE_CATS = 'lineCats';

const ordinal = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

/** the field a path step names: "splits[]" and "picks{}[]" are splits and picks */
const fieldOf = (step: string): string => {
  const mark = step.search(/[[{]/);
  return mark < 0 ? step : step.slice(0, mark);
};

/** the top-level fields the rule's paths start in, in the order a digest names them */
export const ruleFields = (rule: MinorUnitRule): string[] => [...new Set(rule.paths.map((p) => fieldOf(p.split('.')[0])))].sort(ordinal);

/** an amount stored in hundredths as minor units of the currency: half away from zero where it has fewer decimals, exact
 *  where it has more; null where either is past what a device holds exactly */
export function rescaledMinor(hundredths: number, currency: string): number | null {
  try {
    return convertMinor(hundredths, LEGACY_SCALE, currency, 1, 1);
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const whole = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) ? value : null);
const amount = (value: unknown): number => whole(value) ?? 0;

const eachOf = (step: string): string => {
  const mark = step.search(/[[{]/);
  return mark < 0 ? '' : step.slice(mark);
};

function rescaleValue(owner: Json, name: string, currency: string): number {
  const hundredths = whole(owner[name]);
  const minor = hundredths === null ? null : rescaledMinor(hundredths, currency);
  if (hundredths === null || minor === null) return 0;
  owner[name] = minor;
  return legacyHundredths(minor, currency) === hundredths ? 0 : 1;
}

function walk(node: unknown, rest: readonly string[], each: string, currency: string, owner: Json | null, name: string | null): number {
  if (node === null || node === undefined) return 0;
  if (each.length > 0) {
    let spread: unknown[] = [];
    if (each.startsWith('[')) spread = Array.isArray(node) ? node : [];
    else if (isObject(node)) spread = Object.values(node);
    return spread.reduce<number>((sum, item) => sum + walk(item, rest, each.slice(2), currency, null, null), 0);
  }
  if (rest.length > 0) {
    const step = rest[0];
    const key = fieldOf(step);
    return isObject(node) ? walk(node[key], rest.slice(1), eachOf(step), currency, node, key) : 0;
  }
  return owner && name ? rescaleValue(owner, name, currency) : 0;
}

/** every amount the rule's paths reach inside `fields`, rescaled in place; answers how many held a fraction of a minor unit
 *  that was rounded away */
export const rescaleFields = (fields: Json, rule: MinorUnitRule, currency: string): number =>
  rule.paths.reduce((sum, path) => sum + walk(fields, path.split('.'), '', currency, null, null), 0);

function fit(before: unknown, after: unknown, wholeBefore: number, wholeAfter: number): void {
  if (!Array.isArray(before) || !Array.isArray(after) || after.length === 0 || before.length !== after.length) return;
  const sum = (parts: unknown[]) => parts.reduce<number>((total, part) => total + amount(isObject(part) ? part.amountCents : null), 0);
  if (sum(before) !== wholeBefore) return;
  const gap = wholeAfter - sum(after);
  if (gap === 0) return;
  let at = 0;
  for (let i = 1; i < after.length; i++) {
    if (amount((after[i] as Json | null)?.amountCents) > amount((after[at] as Json | null)?.amountCents)) at = i;
  }
  const largest = after[at];
  if (isObject(largest)) largest.amountCents = amount(largest.amountCents) + gap;
}

/** parts that added up to their whole before still do: rounded one by one they can miss it by a unit, and the largest part
 *  (the first of equals) takes the difference. A transaction's own parts, and a part's categories */
export function keepPartsWhole(entity: EntityName, before: Json, after: Json): void {
  if (entity === 'transaction') {
    const wholeBefore = Math.abs(amount(before.amountCents));
    const wholeAfter = Math.abs(amount(after.amountCents));
    fit(before.cats, after.cats, wholeBefore, wholeAfter);
    fit(before.splits, after.splits, wholeBefore, wholeAfter);
  }
  if ((entity !== 'transaction' && entity !== 'txMeta') || !Array.isArray(before.splits) || !Array.isArray(after.splits)) return;
  const partsBefore: unknown[] = before.splits;
  const parts: unknown[] = after.splits;
  for (let i = 0; i < Math.min(partsBefore.length, parts.length); i++) {
    const partBefore = partsBefore[i];
    const part = parts[i];
    if (isObject(partBefore) && isObject(part)) fit(partBefore.cats, part.cats, amount(partBefore.amountCents), amount(part.amountCents));
  }
}

function markOf(items: unknown, index: number): string | null {
  const item = Array.isArray(items) ? items[index] : undefined;
  if (!isObject(item) || typeof item.name !== 'string' || whole(item.totalCents) === null) return null;
  return lineMark({ name: item.name, totalCents: item.totalCents as number });
}

// an answer said for a line as it read keeps standing for the same line in minor units; one said for a line the shop
// rewrote since stays as unmatched as it was
function remarked(lineCats: Json, before: unknown, after: unknown): Json {
  const answers = structuredClone(lineCats);
  for (const [key, said] of Object.entries(answers)) {
    if (!isObject(said) || !/^\d+$/.test(key)) continue;
    const old = markOf(before, Number(key));
    const now = markOf(after, Number(key));
    if (old !== null && said.of === old && now !== null) said.of = now;
  }
  return answers;
}

export interface MinorUnitChange {
  opId: string;
  hlc: string;
  fields: Record<string, unknown>;
  rounded: number;
}

const present = (value: unknown): boolean => value !== undefined && value !== null;

/** the one change for one row, pinned against the server's MinorUnitFold.ChangeOf on the shared vectors; null where the
 *  row keeps what it holds: a two-decimal currency, an unknown one, a row already marked or one without amounts */
export function minorUnitChange(entity: EntityName, row: Json & { id: string; fieldVersions?: Record<string, string> }, currency: string | null | undefined): MinorUnitChange | null {
  const rule = MINOR_UNIT_RULES[entity];
  if (!rule || !currency) return null;
  const digits = minorUnits(currency);
  if (digits === 2 || present(row[MINOR_UNITS_MARKER])) return null;
  const names = ruleFields(rule).filter((name) => present(row[name]));
  if (names.length === 0) return null;
  const before: Json = structuredClone(Object.fromEntries(names.map((name) => [name, row[name]])));
  const after: Json = structuredClone(before);
  const rounded = rescaleFields(after, rule, currency);
  keepPartsWhole(entity, before, after);
  if (entity === 'receipt' && isObject(row[LINE_CATS])) {
    after[LINE_CATS] = remarked(row[LINE_CATS], before.items, after.items);
    names.push(LINE_CATS);
  }
  names.sort(ordinal);
  const stamp = names.map((name) => row.fieldVersions?.[name]).reduce<string>((max, s) => (s && s > max ? s : max), '') || FLOOR_STAMP;
  const digest = importOpId(`minor-units:${digits}:${names.join(',')}`).slice(0, 8);
  // as every derived write stands behind what it replaces; the digest gives way where the room for a stamp runs out
  const head = behindStamp(stamp);
  return {
    opId: importOpId(`minor-units:${entity}:${row.id}:${stamp}:${digest}`),
    hlc: head + digest.slice(0, Math.max(1, STAMP_ROOM - head.length)),
    fields: { ...after, [MINOR_UNITS_MARKER]: digits },
    rounded,
  };
}
