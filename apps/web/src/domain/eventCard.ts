// the server's EventClaimCard.Masked, line for line: a claim the device masks alike is the claim the server stores
const MASK = '••••';
const IBAN_DIGITS = 10;
const IBAN_SHAPE = /(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}(?: ?[A-Za-z0-9]{4}){2,7}(?: ?[A-Za-z0-9]{1,4})?(?!\d)/g;
const DIGIT_RUN = /(?<!\d)\d(?:[ -]?\d){12,}(?!\d)/g;

/** a text with every IBAN and every run of thirteen digits or more (a card number, a long account number) masked */
export function maskAccountNumbers(text: string): string {
  const withoutIbans = text.replace(IBAN_SHAPE, (match) => ((match.match(/\d/g)?.length ?? 0) >= IBAN_DIGITS ? MASK : match));
  return withoutIbans.replace(DIGIT_RUN, MASK);
}

// what the members of an event's other spaces read of a payment: display-ready text and amounts, one field per block
// of the payment's own page. The server keeps exactly this shape (EventClaimCard) and masks its texts the same way, so
// the card a device builds is the card the server stores, and a card that did not change is not written again

export interface CardCategory {
  /** a category of the space's own, by its name */
  name?: string;
  /** a built-in, by its key: the reader sees it in their own language */
  nameKey?: string;
  icon?: string;
  color?: string;
}

export interface CardPart {
  absCents: number;
  category?: CardCategory;
  /** the part's own name, where the space gave it one */
  note?: string;
  /** the part is in this event */
  inEvent: boolean;
}

const UNITS = ['kg', 'g', 'l', 'ml'] as const;
export type CardUnit = (typeof UNITS)[number];

export interface CardReceiptItem {
  name: string;
  qty?: number;
  unit?: CardUnit;
  /** absent: the receipt states no price for the line */
  cents?: number;
  /** #797: `cents` was worked out, not stated */
  sure?: 'est';
}

export interface CardReceipt {
  /** absent: a photo the space took */
  merchant?: string;
  date?: string;
  /** absent: the receipt's total is not known */
  totalCents?: number;
  /** #797: `totalCents` was worked out, not stated */
  totalSure?: 'est';
  /** what its figures are in (ISO); absent on a card written before: the claim's */
  currency?: string;
  items?: CardReceiptItem[];
  /** the receipt's pictures, as rows of the event */
  fileIds?: string[];
}

export interface CardReimbursement {
  label: string;
  /** positive: money that came back to this payment; negative: money this payment paid back elsewhere */
  cents: number;
  /** what `cents` is in (ISO); absent on a card written before: the claim's */
  currency?: string;
  date?: string;
  settled?: boolean;
}

export interface CardLoan {
  name: string;
  cents: number;
}

export interface EventTxCard {
  account?: string;
  description?: string;
  counterparty?: string;
  category?: CardCategory;
  parts?: CardPart[];
  notes?: string;
  receipts?: CardReceipt[];
  reimbursements?: CardReimbursement[];
  loan?: CardLoan;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const flag = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);
const estimated = (value: unknown): 'est' | undefined => (value === 'est' ? value : undefined);
const currencyCode = (value: unknown): string | undefined => (typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : undefined);
const list = <T>(value: unknown, item: (entry: unknown) => T | undefined): T[] | undefined =>
  Array.isArray(value) ? value.map(item).filter((entry): entry is T => entry !== undefined) : undefined;

/** the fields that are there, none left undefined: two cards compare by what they hold */
function present<T extends Json>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

function categoryOf(value: unknown): CardCategory | undefined {
  if (!isObject(value)) return undefined;
  return present({ name: text(value.name), nameKey: text(value.nameKey), icon: text(value.icon), color: text(value.color) });
}

function partOf(value: unknown): CardPart | undefined {
  if (!isObject(value)) return undefined;
  const absCents = num(value.absCents);
  if (absCents === undefined) return undefined;
  return present({ absCents, category: categoryOf(value.category), note: text(value.note), inEvent: flag(value.inEvent) ?? false });
}

function itemOf(value: unknown): CardReceiptItem | undefined {
  if (!isObject(value)) return undefined;
  const name = text(value.name);
  return name === undefined
    ? undefined
    : present({ name, qty: num(value.qty), unit: UNITS.find((unit) => unit === value.unit), cents: num(value.cents), sure: estimated(value.sure) });
}

function receiptOf(value: unknown): CardReceipt | undefined {
  if (!isObject(value)) return undefined;
  return present({
    merchant: text(value.merchant),
    date: text(value.date),
    totalCents: num(value.totalCents),
    totalSure: estimated(value.totalSure),
    currency: currencyCode(value.currency),
    items: list(value.items, itemOf),
    fileIds: list(value.fileIds, text),
  });
}

function reimbursementOf(value: unknown): CardReimbursement | undefined {
  if (!isObject(value)) return undefined;
  const label = text(value.label);
  const cents = num(value.cents);
  if (label === undefined || cents === undefined) return undefined;
  return present({ label, cents, currency: currencyCode(value.currency), date: text(value.date), settled: flag(value.settled) });
}

function loanOf(value: unknown): CardLoan | undefined {
  if (!isObject(value)) return undefined;
  const name = text(value.name);
  const cents = num(value.cents);
  return name === undefined || cents === undefined ? undefined : { name, cents };
}

/** a card as it was stored or pulled: what is of its shape and nothing else; null where there is none */
export function parseCard(value: unknown): EventTxCard | null {
  if (!isObject(value)) return null;
  return present({
    account: text(value.account),
    description: text(value.description),
    counterparty: text(value.counterparty),
    category: categoryOf(value.category),
    parts: list(value.parts, partOf),
    notes: text(value.notes),
    receipts: list(value.receipts, receiptOf),
    reimbursements: list(value.reimbursements, reimbursementOf),
    loan: loanOf(value.loan),
  });
}

/** every text masked as the server masks it; the picture ids are ids and stay as they are */
export function maskedCard(card: EventTxCard): EventTxCard {
  const mask = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string') return maskAccountNumbers(value);
    if (key === 'fileIds' || typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) return value.map((entry) => mask(entry));
    return Object.fromEntries(Object.entries(value).map(([field, entry]) => [field, mask(entry, field)]));
  };
  return mask(card) as EventTxCard;
}

/** the same text for the same card, whatever order its fields came in */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort((a, b) => a.localeCompare(b));
    const pairs = keys.map((key) => JSON.stringify(key) + ':' + canonical(value[key]));
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** a stored card holds what the builder gives now */
export const sameCard = (stored: unknown, built: EventTxCard | null): boolean => canonical(parseCard(stored)) === canonical(built);

/** the pictures a card names */
export const cardFileIds = (card: unknown): string[] => (parseCard(card)?.receipts ?? []).flatMap((receipt) => receipt.fileIds ?? []);

/** only a picture is copied, never an invoice or a drawing: the server refuses anything else */
export const isPictureData = (dataUrl: string | undefined): dataUrl is string =>
  !!dataUrl && /^data:image\//i.test(dataUrl) && !/^data:image\/svg/i.test(dataUrl);
