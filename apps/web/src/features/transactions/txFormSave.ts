import type { TransactionRow, TxSplitCat } from '@/db/types';
import { REIMBURSED_ID, UNCATEGORIZED_ID, autoSubFor, isValueStory, stampMovementSub } from '@/domain/categories';
import { correctionMark } from '@/domain/manualBalance';
import { catsAtAmount } from '@/domain/txSlices';
import { centsToInput } from '@/lib/money';
import type { Lang } from '@/i18n';
import { settledEntriesOf } from './PartCatsSheet';
import type { TxFormEntry, TxFormReading } from './txFormReading';

/** What the payment is filed as. One field of the form: a category, its spread and the balance-correction mark say it
 *  together, so another device's half never ends up beside the person's. */
export interface TxFiling {
  catId: string;
  /** #684: the category follows the counterparty and the sign until the person picks one */
  fromCounter: boolean;
  cats: TxSplitCat[] | null;
  adjustment: boolean;
  /** the counterparty the payment had when the person confirmed the category and gave no answer of their own about it */
  beside?: string | null;
  /** the confirmed category lets that counterparty go */
  letsGo?: boolean;
  /** the counterparty the payment had when the person marked it a balance correction */
  correctedBeside?: string | null;
}

/** the fields a person can set on the transaction form */
export interface TxFormValues {
  amount: string;
  isExpense: boolean;
  merchant: string;
  date: string;
  accountId: string | null;
  filing: TxFiling;
  linkedAccountId: string | null;
  recurringId: string | null;
  notes: string;
  eventId: string | null;
  /** #547: an entry on a bank account counts in its balance */
  countIn: boolean;
}

export type TxFormTouched = Readonly<Record<keyof TxFormValues, boolean>>;

type TxFields = Partial<Omit<TransactionRow, 'id' | 'spaceId'>>;

export function storedValues(row: TransactionRow, lang: Lang): TxFormValues {
  return {
    amount: centsToInput(Math.abs(row.amountCents), row.currency, lang),
    isExpense: row.amountCents < 0,
    merchant: row.merchant,
    date: row.date,
    accountId: row.accountId,
    filing: { catId: row.catId ?? UNCATEGORIZED_ID, fromCounter: false, cats: row.cats ?? null, adjustment: row.adjustment === 1 },
    linkedAccountId: row.linkedAccountId ?? null,
    recurringId: row.recurringId ?? null,
    notes: row.notes ?? '',
    eventId: row.eventId ?? null,
    countIn: row.inBalance !== 0,
  };
}

/** what the person changed, laid over the payment as it is stored now */
export function valuesOnRow(values: TxFormValues, touched: TxFormTouched, row: TransactionRow, lang: Lang): TxFormValues {
  const now = storedValues(row, lang);
  const pick = <K extends keyof TxFormValues>(key: K): TxFormValues[K] => (touched[key] ? values[key] : now[key]);
  return {
    amount: pick('amount'),
    isExpense: pick('isExpense'),
    merchant: pick('merchant'),
    date: pick('date'),
    accountId: pick('accountId'),
    filing: pick('filing'),
    linkedAccountId: pick('linkedAccountId'),
    recurringId: pick('recurringId'),
    notes: pick('notes'),
    eventId: pick('eventId'),
    countIn: pick('countIn'),
  };
}

export interface HeldValues {
  values: TxFormValues;
  touched: TxFormTouched;
  /** a counterparty another device set since the category was confirmed: it has to go with that category */
  elsewhere: string | null;
}

/** #834: confirming a category answers for the counterparty that stood beside it and for no other: one set elsewhere
 *  meanwhile is no change of the person's, so it is kept or asked about, never replaced */
export function heldCounter(values: TxFormValues, touched: TxFormTouched): HeldValues {
  const { filing, linkedAccountId } = values;
  const beside = filing.adjustment ? filing.correctedBeside : filing.beside;
  const asIs = { values, touched, elsewhere: null };
  if (!touched.filing || touched.linkedAccountId || beside === undefined) return asIs;
  if (linkedAccountId !== beside) return { ...asIs, elsewhere: linkedAccountId };
  if (filing.adjustment || !filing.letsGo) return asIs;
  return { ...asIs, values: { ...values, linkedAccountId: null }, touched: { ...touched, linkedAccountId: true } };
}

export const formEntry = ({ values: { filing, ...values }, elsewhere }: Omit<HeldValues, 'touched'>): TxFormEntry => ({
  counterElsewhere: elsewhere,
  amount: values.amount,
  isExpense: values.isExpense,
  merchant: values.merchant,
  date: values.date,
  accountId: values.accountId,
  linkedAccountId: values.linkedAccountId,
  catId: filing.catId,
  catFromCounter: filing.fromCounter,
  cats: filing.cats,
  adjustment: filing.adjustment,
});

/** an explicit null clears what was stored: undefined would drop out of the op and leave the old value */
function clearable<K extends 'cats' | 'linkedAccountId' | 'recurringId' | 'notes' | 'eventId'>(
  field: K,
  next: TransactionRow[K] | null,
  before: TransactionRow[K] | null,
): TxFields {
  if (next) return { [field]: next };
  return before ? { [field]: null } : {};
}

function filedCatId(values: TxFormValues, reading: TxFormReading): string {
  // #269: an adjustment is its category
  if (values.filing.adjustment) return 'balanceAdjustment';
  const { catId, ownStamp, signed, effectiveType } = reading;
  // Q8: a stamped row naming a counterparty is a movement: the category is forced from the special account's own side;
  // interest, fees and the like stay what the person filed
  const names = !!values.linkedAccountId && !isValueStory(catId);
  const forced = ownStamp && (names || catId === UNCATEGORIZED_ID) ? stampMovementSub(ownStamp, signed) : undefined;
  if (forced) return forced;
  // an uncategorized transfer-family row files under the family's sign-picked sub, not the hidden placeholder
  const family = catId === UNCATEGORIZED_ID && !values.filing.cats?.length ? autoSubFor(effectiveType, signed) : undefined;
  return family ?? catId;
}

/** #211: the spread shared out over the amount the row ends with: it must sum to the gross. What was paid back is read
 *  from the stored row, since it belongs to the link and not to the form. */
function spreadFor(filing: TxFiling, stored: Pick<TransactionRow, 'cats'> | undefined, catId: string, amountCents: number): TxSplitCat[] | null {
  if (filing.adjustment) return null;
  const open = (filing.cats ?? []).filter((c) => c.catId !== REIMBURSED_ID);
  return catsAtAmount([...open, ...settledEntriesOf(stored?.cats)], catId, Math.abs(amountCents)) ?? null;
}

const filingFields = (filing: TxFiling, stored: Pick<TransactionRow, 'cats'> | undefined, catId: string, amountCents: number): TxFields => ({
  catId,
  // the row's own stored flag marks a manual correction; the view derives the adjustment type from it (#133)
  adjustment: filing.adjustment ? 1 : 0,
  ...clearable('cats', spreadFor(filing, stored, catId, amountCents) ?? undefined, stored?.cats),
});

const bankEntryFields = (reading: TxFormReading, countIn: boolean, enteredAt: string | undefined): TxFields =>
  reading.onBank ? { enteredAt: enteredAt ?? new Date().toISOString(), inBalance: reading.canCount && countIn ? 1 : 0 } : {};

const counterOf = ({ filing, linkedAccountId }: TxFormValues): string | null => (filing.adjustment ? null : linkedAccountId);
const recurringOf = ({ filing, isExpense, recurringId }: TxFormValues): string | null => (filing.adjustment || !isExpense ? null : recurringId);
const eventOf = ({ filing, eventId }: TxFormValues): string | null => (filing.adjustment ? null : eventId);

const handMark = (values: TxFormValues, { account }: TxFormReading): TxFields =>
  values.filing.adjustment && account?.source === 'manual' ? correctionMark(account, values.date) : {};

/** a new payment: every field the form holds */
export function newTxFields(values: TxFormValues, reading: TxFormReading & { accountId: string }): TxFields {
  return {
    accountId: reading.accountId,
    date: values.date,
    amountCents: reading.signed,
    currency: reading.currency,
    merchant: values.merchant.trim(),
    needsReview: 0,
    ...filingFields({ ...values.filing, cats: reading.cats }, undefined, filedCatId(values, reading), reading.signed),
    ...clearable('linkedAccountId', counterOf(values), undefined),
    ...clearable('recurringId', recurringOf(values), undefined),
    ...clearable('notes', values.notes.trim(), undefined),
    ...clearable('eventId', eventOf(values), undefined),
    ...bankEntryFields(reading, values.countIn, undefined),
    ...handMark(values, reading),
  };
}

const addsUpTo = (cats: readonly TxSplitCat[] | null | undefined, amountCents: number): boolean =>
  !cats?.length || cats.reduce((sum, c) => sum + c.amountCents, 0) === Math.abs(amountCents);

/** amount, sign and currency are one stored fact; so is the balance a correction lands on */
function moneyEdit(touched: TxFormTouched, reading: TxFormReading, row: TransactionRow, lands: boolean): TxFields {
  const moved = touched.accountId && reading.currency !== row.currency;
  return touched.amount || touched.isExpense || moved || lands ? { amountCents: reading.signed, currency: reading.currency } : {};
}

function filingEdit(values: TxFormValues, touched: TxFormTouched, reading: TxFormReading, row: TransactionRow, amountCents: number): TxFields {
  const stored = row.catId ?? UNCATEGORIZED_ID;
  // an account, a counterparty or a sign the person changed can mean another category
  const follows = touched.filing || touched.linkedAccountId || touched.isExpense || touched.accountId;
  const catId = follows ? filedCatId(values, reading) : stored;
  if (!touched.filing && catId === stored && reading.cats === values.filing.cats && addsUpTo(row.cats, amountCents)) return {};
  return { ...filingFields({ ...values.filing, cats: reading.cats }, row, catId, amountCents), ...(touched.filing ? { needsReview: 0 } : {}) };
}

function linkEdits(values: TxFormValues, touched: TxFormTouched, row: TransactionRow): TxFields {
  const { filing } = values;
  const corrected = touched.filing && filing.adjustment;
  const recurringId = recurringOf(values);
  return {
    ...(touched.linkedAccountId || corrected ? clearable('linkedAccountId', counterOf(values), row.linkedAccountId) : {}),
    // money coming in and a balance correction are no recurring cost: the link goes with the change that made it one
    ...(touched.recurringId || ((touched.isExpense || corrected) && !recurringId) ? clearable('recurringId', recurringId, row.recurringId) : {}),
    ...(touched.notes ? clearable('notes', values.notes.trim(), row.notes) : {}),
    ...(touched.eventId ? clearable('eventId', eventOf(values), row.eventId) : {}),
  };
}

/**
 * The fields a save writes on a stored payment: what the person changed and what follows from it, nothing else. Fields
 * that only make sense together are written together, so a payment never holds one device's half beside another's.
 * `values` and `reading` are of the row as it is stored at the save (`valuesOnRow`), never of the form's older copy.
 */
export function editedTxFields(
  values: TxFormValues,
  touched: TxFormTouched,
  reading: TxFormReading & { accountId: string },
  row: TransactionRow,
  /** the typed number is the balance to land on */
  adjustTarget: boolean,
): TxFields {
  const lands = adjustTarget && values.filing.adjustment;
  const money = moneyEdit(touched, reading, row, lands);
  return {
    ...(touched.accountId ? { accountId: reading.accountId } : {}),
    ...(touched.date ? { date: values.date } : {}),
    ...(touched.merchant ? { merchant: values.merchant.trim() } : {}),
    ...money,
    ...filingEdit(values, touched, reading, row, money.amountCents ?? row.amountCents),
    ...linkEdits(values, touched, row),
    ...markEdit(values, touched, reading, row, lands),
    ...(touched.accountId || touched.date || touched.countIn ? bankEntryFields(reading, values.countIn, row.enteredAt) : {}),
  };
}

/** a correction counts whatever its day; the mark goes when the row is an ordinary payment again. One whose money nobody
 *  touched keeps counting as it did */
function markEdit(values: TxFormValues, touched: TxFormTouched, reading: TxFormReading, row: TransactionRow, lands: boolean): TxFields {
  const money = touched.filing || touched.amount || touched.isExpense || touched.accountId || touched.date || lands;
  if (!money) return {};
  if (values.filing.adjustment) return row.loanCounted === 1 ? {} : handMark(values, reading);
  return row.adjustment === 1 && row.loanCounted === 1 ? { loanCounted: null as never } : {};
}

const ON_THE_LEG = ['accountId', 'amountCents', 'currency', 'date', 'merchant', 'linkedAccountId'] as const;

/** the counterparty's own entry repeats these: a save that changed none of them leaves that entry alone */
export const movesTheLeg = (fields: TxFields): boolean => ON_THE_LEG.some((field) => field in fields);
