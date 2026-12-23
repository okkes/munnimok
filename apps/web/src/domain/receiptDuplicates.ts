// #726: is a receipt just read one that is already kept? Decided from what readings and shops say, never by a model.
// "same": the shop, the day and the amount agree AND the receipt's own number or its time (to the minute) agree.
// "probably": the shop, the day and the amount agree and nothing tells the two apart, but nothing proves them one either
// — two equal purchases at one shop on one day look exactly like this, so the person decides.

/** what a reading, or a receipt already kept, says about the purchase */
export interface ReceiptFacts {
  merchant?: string | null;
  /** yyyy-mm-dd */
  date?: string | null;
  /** hh:mm */
  time?: string | null;
  number?: string | null;
  /** null = not known: two receipts are never one by an amount neither states */
  totalCents: number | null;
  currency?: string | null;
  reconciled?: boolean;
  items?: readonly { totalCents: number | null }[];
}

export interface KeptReceipt extends ReceiptFacts {
  id: string;
  /** 'photo', or the provider that handed it over */
  source: string;
  /** a photo taken on a payment starts with that payment's bank text and booking day in place of its own (#567) */
  standIn?: boolean;
}

export type Sameness = 'same' | 'probably';

export interface Duplicate<T extends KeptReceipt = KeptReceipt> {
  receipt: T;
  sameness: Sameness;
}

// words that say what a shop is rather than which one it is; numbers name a branch
const SHOP_NOISE = new Set(['bv', 'nv', 'vof', 'gmbh', 'ltd', 'inc', 'the', 'de', 'het', 'supermarkt', 'supermarkten', 'filiaal', 'store', 'shop']);

/** a shop's name as letters and digits only: "Jumbo Supermarkten B.V." and "JUMBO 4711 Utrecht" both start with "jumbo" */
export function shopKey(name: string | null | undefined): string {
  const words = (name ?? '')
    .normalize('NFKD')
    .replaceAll(/[̀-ͯ]/g, '')
    .toLowerCase()
    // "B.V." is one word, "Amazon.nl" one name
    .replaceAll('.', '')
    .replaceAll(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((word) => word && !SHOP_NOISE.has(word) && !/^\d+$/.test(word));
  return words.join('');
}

/** a provider id as a shop: 'amazon-nl' reads as "amazonnl", 'ah' as "ah" */
const providerKey = (source: string): string => source.toLowerCase().replaceAll(/[^a-z0-9]/g, '');

function sameShop(fresh: ReceiptFacts, kept: KeptReceipt): boolean {
  const a = shopKey(fresh.merchant);
  const names = [shopKey(kept.merchant), kept.source === 'photo' ? '' : providerKey(kept.source)].filter((name) => name.length > 0);
  // one name the start of the other: a bank's "ALBERT HEIJN 1234 AMSTERDAM" holds the receipt's "Albert Heijn"
  return a.length > 0 && names.some((b) => a === b || (Math.min(a.length, b.length) >= 2 && (a.startsWith(b) || b.startsWith(a))));
}

const dayNumber = (date: string): number => Math.round(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86_400_000);

/** a stand-in day is the payment's booking day: a card payment books a day or three after the purchase */
function sameDay(fresh: ReceiptFacts, kept: KeptReceipt): boolean {
  if (!fresh.date || !kept.date) return false;
  const apart = Math.abs(dayNumber(fresh.date) - dayNumber(kept.date));
  return apart === 0 || (kept.standIn === true && apart <= 3);
}

const sameMoney = (fresh: ReceiptFacts, kept: ReceiptFacts): boolean =>
  fresh.totalCents !== null && fresh.totalCents > 0 && fresh.totalCents === kept.totalCents && (!fresh.currency || !kept.currency || fresh.currency === kept.currency);

const minutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const numberKey = (number: string): string => number.toLowerCase().replaceAll(/[^a-z0-9]/g, '');

/** both say when, or both carry their own number, and it differs: two purchases */
function toldApart(fresh: ReceiptFacts, kept: ReceiptFacts): boolean {
  if (fresh.number && kept.number && numberKey(fresh.number) !== numberKey(kept.number)) return true;
  return !!fresh.time && !!kept.time && Math.abs(minutes(fresh.time) - minutes(kept.time)) > 1;
}

function provenOne(fresh: ReceiptFacts, kept: ReceiptFacts): boolean {
  if (fresh.number && kept.number) return numberKey(fresh.number) === numberKey(kept.number);
  return !!fresh.time && !!kept.time && Math.abs(minutes(fresh.time) - minutes(kept.time)) <= 1;
}

/** the share of lines both hold, by amount: a second reading names a line differently far more often than it prices it so;
 *  a line without a price shares nothing, yet it is still a line */
export function lineOverlap(a: readonly { totalCents: number | null }[], b: readonly { totalCents: number | null }[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const left = new Map<number, number>();
  for (const { totalCents } of a) if (totalCents !== null) left.set(totalCents, (left.get(totalCents) ?? 0) + 1);
  let shared = 0;
  for (const line of b) {
    if (line.totalCents === null) continue;
    const count = left.get(line.totalCents) ?? 0;
    if (count > 0) {
      shared += 1;
      left.set(line.totalCents, count - 1);
    }
  }
  return shared / Math.max(a.length, b.length);
}

/** two lists of lines that hardly share an amount are two purchases that happen to cost the same */
const linesDisagree = (fresh: ReceiptFacts, kept: ReceiptFacts): boolean =>
  (fresh.items?.length ?? 0) >= 2 && (kept.items?.length ?? 0) >= 2 && lineOverlap(fresh.items ?? [], kept.items ?? []) < 0.5;

export function sameness(fresh: ReceiptFacts, kept: KeptReceipt): Sameness | null {
  if (!sameShop(fresh, kept) || !sameDay(fresh, kept) || !sameMoney(fresh, kept)) return null;
  if (toldApart(fresh, kept) || linesDisagree(fresh, kept)) return null;
  return provenOne(fresh, kept) ? 'same' : 'probably';
}

/** the receipt a reading is most surely a second copy of: "same" before "probably", then the one sharing most lines */
export function findDuplicate<T extends KeptReceipt>(fresh: ReceiptFacts, kept: readonly T[]): Duplicate<T> | null {
  let best: { found: Duplicate<T>; overlap: number } | null = null;
  for (const receipt of kept) {
    const verdict = sameness(fresh, receipt);
    if (!verdict) continue;
    const overlap = lineOverlap(fresh.items ?? [], receipt.items ?? []);
    const better = !best || (verdict === 'same' && best.found.sameness === 'probably') || (verdict === best.found.sameness && overlap > best.overlap);
    if (better) best = { found: { receipt, sameness: verdict }, overlap };
  }
  return best?.found ?? null;
}

const knownFields = (facts: ReceiptFacts): number => [facts.merchant, facts.date, facts.time, facts.number, facts.currency].filter((value) => !!value).length;

/** a reading is better when its lines make the total where the old ones did not, else when it read more lines, else when
 *  it knows a field the old one lacked */
export function betterReading(fresh: ReceiptFacts, kept: ReceiptFacts): boolean {
  const rank = (facts: ReceiptFacts): number[] => {
    const lines = facts.items?.length ?? 0;
    return [facts.reconciled === true && lines > 0 ? 1 : 0, lines, knownFields(facts)];
  };
  const [a, b] = [rank(fresh), rank(kept)];
  const differs = a.findIndex((value, index) => value !== b[index]);
  return differs >= 0 && a[differs] > b[differs];
}
