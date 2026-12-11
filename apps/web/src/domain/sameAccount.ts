import type { AccountRow, AccountType, TransactionRow } from '@/db/types';
import { CARD_MATCH_DAYS, isIngCardRow, matchRows } from './rowMatch';

// q7: an account without an IBAN that a second source brought may be one the person already holds. munni asks and never
// merges by itself; a missed question costs little, a wrong one on every connect costs trust — so the rule is strict

const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;

/** an account its bank names by an IBAN; a card's, a wallet's or a statement file's own reference is none */
export const hasIban = (account: Pick<AccountRow, 'iban'>): boolean => IBAN_SHAPE.test((account.iban ?? '').replaceAll(/\s/g, '').toUpperCase());

/** the last four digits an account states: a masked card number, or the reference a statement file keeps instead of an IBAN */
export function lastDigitsOf(account: Pick<AccountRow, 'iban' | 'maskedNumber'>): string | null {
  const stated = account.maskedNumber ?? (hasIban(account) ? undefined : account.iban);
  const digits = (stated ?? '').replaceAll(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

export interface Party {
  /** what two accounts are compared by */
  word: string;
  /** what the question names */
  label: string;
}

export interface PartyNaming {
  /** a party that only passes a bank's data on: the bank it names is the party, not itself */
  aggregator: (provider: string) => boolean;
  nameOf: (id: string) => string;
}

const firstWord = (text: string): string | undefined =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .find((word) => word.length > 1);

function partyFrom(word: string | undefined, label: string): Party | null {
  return word ? { word, label: label.trim() || word } : null;
}

/** the bank or party behind an account: the bank an open-banking party names, a connector's party, a statement file's
 *  format (`refPrefix`: what its rows' references start with) */
export function partyOf(account: Pick<AccountRow, 'bankId' | 'provider' | 'source'>, naming: PartyNaming, refPrefix?: string): Party | null {
  if (account.bankId) return partyFrom(firstWord(account.bankId), account.bankId.split(/[|_]/)[0]);
  if (account.provider && account.source === 'connector') {
    return naming.aggregator(account.provider) ? null : partyFrom(firstWord(account.provider), naming.nameOf(account.provider));
  }
  return account.source === 'camt053' && refPrefix ? partyFrom(firstWord(refPrefix), naming.nameOf(refPrefix)) : null;
}

/** the prefix a statement file's references share (`ing:…`, `paypal:…`); none for a bank's own references */
export function refPrefixOf(rows: readonly Pick<TransactionRow, 'importRef'>[]): string | undefined {
  for (const row of rows) {
    const prefix = /^([a-z]+):/.exec(row.importRef ?? '')?.[1];
    if (prefix) return prefix;
  }
  return undefined;
}

/** a server's or a parser's stand-in name says nothing about which account it is */
const STAND_IN_NAMES = new Set(['card']);

const nameKey = (name: string): string => name.trim().toLowerCase().replaceAll(/\s+/g, ' ');

const kindOf = (account: Pick<AccountRow, 'type' | 'partyType'>): AccountType => account.partyType ?? account.type;

/** how far back from the last day both accounts cover the payments are compared */
export const RECENT_DAYS = 90;
/** fewer payments than this on a side tell nothing either way */
export const MIN_PAYMENTS = 3;
const MATCH_SHARE = 0.6;
const APART_SHARE = 0.3;

const DAY_MS = 86_400_000;
const shiftDate = (date: string, days: number): string => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

export interface PaymentsScore {
  pairs: number;
  /** the payments each side has in the days compared */
  here: number;
  there: number;
}

export interface PaymentsEvidence extends PaymentsScore {
  from: string;
  to: string;
}

export type PaymentsVerdict = 'match' | 'apart' | 'unclear';

/** what the pairs say: most of the payments are one, almost none are, or too few to tell. `minPayments` is the fewest a
 *  side needs before the pairs can say "apart" */
export function verdictOf({ pairs, here, there }: PaymentsScore, minPayments = MIN_PAYMENTS): PaymentsVerdict {
  const fewer = Math.min(here, there);
  if (fewer < minPayments || fewer === 0) return 'unclear';
  const share = Math.min(1, pairs / fewer);
  if (share < APART_SHARE) return 'apart';
  return pairs >= MIN_PAYMENTS && share >= MATCH_SHARE ? 'match' : 'unclear';
}

export interface AccountSide {
  account: AccountRow;
  /** the rows the account shows */
  rows: readonly TransactionRow[];
}

function rangeOf(rows: readonly TransactionRow[]): { from: string; to: string } | null {
  if (rows.length === 0) return null;
  let from = rows[0].date;
  let to = rows[0].date;
  for (const row of rows) {
    if (row.date < from) from = row.date;
    if (row.date > to) to = row.date;
  }
  return { from, to };
}

/** the payments of the recent days both accounts cover, paired by the one rule every feature uses */
export function recentPayments(a: AccountSide, b: AccountSide): PaymentsEvidence | null {
  const rangeA = rangeOf(a.rows);
  const rangeB = rangeOf(b.rows);
  if (!rangeA || !rangeB) return null;
  const to = rangeA.to < rangeB.to ? rangeA.to : rangeB.to;
  const start = rangeA.from > rangeB.from ? rangeA.from : rangeB.from;
  if (start > to) return null;
  const recent = shiftDate(to, -RECENT_DAYS);
  const from = start > recent ? start : recent;
  const within = (row: TransactionRow) => row.date >= from && row.date <= to;
  const left = a.rows.filter(within);
  // a payment on the edge of the window may be dated just outside it by the other source
  const right = b.rows.filter((row) => row.date >= shiftDate(from, -CARD_MATCH_DAYS) && row.date <= shiftDate(to, CARD_MATCH_DAYS));
  const accounts = new Map([[a.account.id, a.account], [b.account.id, b.account]]);
  const { pairs } = matchRows(left, right, { wide: (row) => isIngCardRow(row, accounts.get(row.accountId)) });
  return { from, to, pairs: pairs.length, here: left.length, there: b.rows.filter(within).length };
}

export interface SameAccountEvidence {
  kind: AccountType;
  /** the bank or party both come from */
  party: Party | null;
  /** the last digits both state */
  digits: string | null;
  /** the name both carry */
  name: string | null;
  payments: PaymentsEvidence | null;
}

/** an account a question may be about: live, one source's own, without an IBAN */
export const mayBeAsked = (account: AccountRow): boolean =>
  account.deleted === 0 && account.archived !== 1 && !account.mergedInto && account.keptApart !== 1 && !hasIban(account);

/** the two could be one: same currency, same kind, and no stated fact tells them apart */
export const couldBeOne = (a: AccountRow, b: AccountRow): boolean =>
  a.id !== b.id && a.currency === b.currency && kindOf(a) === kindOf(b) && !differentDigits(a, b);

function differentDigits(a: AccountRow, b: AccountRow): boolean {
  const here = lastDigitsOf(a);
  const there = lastDigitsOf(b);
  return !!here && !!there && here !== there;
}

function sameParty(a: AccountSide, b: AccountSide, naming: PartyNaming): Party | null {
  const here = partyOf(a.account, naming, refPrefixOf(a.rows));
  const there = partyOf(b.account, naming, refPrefixOf(b.rows));
  return here && here.word === there?.word ? here : null;
}

function sameName(a: AccountRow, b: AccountRow): string | null {
  const key = nameKey(a.name);
  return key && !STAND_IN_NAMES.has(key) && key === nameKey(b.name) ? a.name.trim() : null;
}

// the rule: two accounts without an IBAN, held by the person, of one currency and one kind, with nothing that tells them
// apart (other last digits, recent payments that do not pair), look like one when the same last digits or most of their
// recent payments pairing up is backed by one more fact: the same bank or party, the same name, or the other of the two
/** what makes `a` look like `b`, or null when it does not */
export function sameAccountEvidence(a: AccountSide, b: AccountSide, naming: PartyNaming): SameAccountEvidence | null {
  if (!mayBeAsked(a.account) || !mayBeAsked(b.account) || !couldBeOne(a.account, b.account)) return null;
  const payments = recentPayments(a, b);
  const verdict = payments ? verdictOf(payments) : 'unclear';
  if (verdict === 'apart') return null;
  const here = lastDigitsOf(a.account);
  const digits = here && here === lastDigitsOf(b.account) ? here : null;
  const party = sameParty(a, b, naming);
  const name = sameName(a.account, b.account);
  const backed = !!party || !!name;
  const paired = verdict === 'match';
  const looksLike = (!!digits && (backed || paired)) || (paired && backed);
  return looksLike ? { kind: kindOf(a.account), party, digits, name, payments } : null;
}

type Named = Pick<AccountRow, 'name' | 'iban' | 'maskedNumber'>;

const statedNumber = (account: Named): string => (account.iban ?? account.maskedNumber ?? '').replaceAll(/\s/g, '');

/** the two names as a sentence about both can use them: accounts called alike carry the number each states — its end,
 * or all of it when both end alike — and stay bare when no number tells them apart */
export function toldApartNames(a: Named, b: Named): [string, string] {
  const numberA = statedNumber(a);
  const numberB = statedNumber(b);
  if (nameKey(a.name) !== nameKey(b.name) || numberA === numberB) return [a.name, b.name];
  const whole = numberA.slice(-4) === numberB.slice(-4);
  const told = (name: string, number: string): string => {
    if (!number) return name;
    const shown = whole ? number : `…${number.slice(-4)}`;
    return `${name} (${shown})`;
  };
  return [told(a.name, numberA), told(b.name, numberB)];
}

/** one key per pair of accounts, whichever comes first */
export const pairKeyOf = (a: string, b: string): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
