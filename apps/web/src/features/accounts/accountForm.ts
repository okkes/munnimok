import type { Lang } from '@/i18n';
import { namesNoCurrency } from '@/application/accountCurrency';
import type { StorageBackend } from '@/db/backend';
import type { AccountRow, RecurringEvery } from '@/db/types';
import { hasNoFixedPayment, isDebtTracked } from '@/domain/debts';
import { shownBalanceCents } from '@/domain/manualBalance';
import { centsToInput, decimalToInput, fieldCents, parseDecimal } from '@/lib/money';
import { isLiability, statedBalance } from './accountTypes';
import { isCustomCadence, offersNoPlan, parsedDueDay } from './LoanCadenceControl';

/** the balance and its sign state one value: whoever changes either one states both */
export interface BalanceText {
  text: string;
  negative: boolean;
}

export interface CadenceChoice {
  every: RecurringEvery;
  everyN: number;
  custom: boolean;
}

export interface AccountForm {
  name: string;
  balance: BalanceText;
  iban: string;
  original: string;
  /** a rate in percent; empty = not known */
  apr: string;
  payment: string;
  payDay: string;
  cadence: CadenceChoice;
  /** #683: a loan paid back whenever */
  noPlan: boolean;
  note: string;
  /** the EFFECTIVE state (type default or explicit) */
  track: boolean;
  /** #413: weight the payoff planner's tsunami order reads (0 = unranked) */
  stress: number;
}

/** only the fields the person changed */
export type AccountEdits = Partial<AccountForm>;

/** what the form shows, narrowed to the fields somebody typed in: the others keep following the stored account */
export function typedEdits(shown: AccountForm, typed: Readonly<Record<keyof AccountForm, boolean>>): AccountEdits {
  const fields = Object.keys(shown) as (keyof AccountForm)[];
  return Object.fromEntries(fields.filter((field) => typed[field]).map((field) => [field, shown[field]])) as AccountEdits;
}

const EMPTY_FORM: AccountForm = {
  name: '',
  balance: { text: '', negative: false },
  iban: '',
  original: '',
  apr: '',
  payment: '',
  payDay: '',
  cadence: { every: 'month', everyN: 1, custom: false },
  noPlan: false,
  note: '',
  track: false,
  stress: 0,
};

/** the form as it reads for a stored account */
export function accountForm(account: AccountRow | null, lang: Lang): AccountForm {
  if (!account) return EMPTY_FORM;
  const money = (cents: number | null | undefined) => (cents ? centsToInput(cents, account.currency, lang) : '');
  return {
    name: account.name,
    balance: {
      text: centsToInput(Math.abs(account.balanceCents), account.currency, lang),
      negative: account.balanceCents < 0 || (account.balanceCents === 0 && isLiability(account.type)),
    },
    iban: account.iban ?? '',
    original: money(account.originalCents),
    // a cleared rate is stored as null
    apr: account.interestPctYear == null ? '' : decimalToInput(account.interestPctYear, lang),
    payment: money(account.paymentCents),
    payDay: account.paymentDay ? String(account.paymentDay) : '',
    cadence: {
      every: account.paymentEvery ?? 'month',
      everyN: Math.max(1, account.paymentEveryN ?? 1),
      custom: isCustomCadence(account.paymentEvery, account.paymentEveryN),
    },
    noPlan: offersNoPlan(account.type) && hasNoFixedPayment(account),
    note: account.note ?? '',
    track: isDebtTracked(account),
    stress: account.debtStress ?? 0,
  };
}

const facts = (value: AccountForm[keyof AccountForm]): unknown => {
  if (typeof value !== 'object') return value;
  // which chip is lit says nothing about the rhythm
  return 'text' in value ? `${value.negative}:${value.text}` : `${value.everyN}:${value.every}`;
};

/** whether anything the person set differs from what is stored */
export const hasEdits = (edits: AccountEdits, stored: AccountForm): boolean =>
  (Object.keys(edits) as (keyof AccountForm)[]).some((field) => facts(edits[field] ?? stored[field]) !== facts(stored[field]));

/** what a save writes of the currency: the one chosen for an account that names none, nothing for any other */
export const currencyChange = (account: AccountRow | null, chosen: string): { currency?: string } =>
  account && chosen !== '' && namesNoCurrency(account) ? { currency: chosen } : {};

type Unread = Record<'balance' | 'original' | 'apr' | 'payment', boolean>;

/** the typed fields whose text reads as no number: a save past one would clear what is stored, or leave a balance the
 *  person thinks they corrected */
export function unreadFields(edits: AccountEdits, whenever: boolean, currency: string, lang: Lang): Unread {
  const unreadable = (text: string | undefined, read: (text: string) => number | null) => !!text?.trim() && read(text) === null;
  const amount = (text: string) => fieldCents(text, currency, lang);
  return {
    balance: unreadable(edits.balance?.text, amount),
    original: unreadable(edits.original, amount),
    apr: unreadable(edits.apr, parseDecimal),
    payment: !whenever && unreadable(edits.payment, amount),
  };
}

const positive = (cents: number | null): number | null => (cents !== null && cents > 0 ? cents : null);

type PlanFields = Record<'paymentCents' | 'paymentEvery' | 'paymentEveryN' | 'paymentDay', number | string | null>;

/** what the form says about paying: "whenever" is a payment of 0 with no rhythm (hasNoFixedPayment reads it) */
function planFields(form: AccountForm, noPlanOffered: boolean, cents: number | null): PlanFields {
  const { every, everyN } = form.cadence;
  if (noPlanOffered && form.noPlan) return { paymentCents: 0, paymentEvery: null, paymentEveryN: null, paymentDay: null };
  if (positive(cents) === null) return { paymentCents: null, paymentEvery: null, paymentEveryN: null, paymentDay: null };
  return {
    paymentCents: cents,
    paymentEvery: every,
    paymentEveryN: everyN > 1 ? everyN : null,
    // #190: the due day rides the plan; weekly plans carry none
    paymentDay: every === 'week' ? null : (parsedDueDay(form.payDay) ?? null),
  };
}

/** the fields of a loan or a card the person changed; `money` is the currency the amounts are typed in */
function storyChanges(now: AccountRow, edits: AccountEdits, money: string, lang: Lang): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  // an emptied field clears the row with null: undefined would drop from the op and leave the stale value
  const put = (field: 'iban' | 'originalCents' | 'interestPctYear' | 'note' | 'debtStress', value: string | number | null) => {
    if (value !== (now[field] ?? null)) changes[field] = value;
  };

  if (edits.iban !== undefined && now.source === 'manual') put('iban', edits.iban.trim() || null);
  if (edits.original !== undefined) put('originalCents', positive(fieldCents(edits.original, money, lang)));
  if (edits.apr !== undefined) {
    // 0% is a real answer; only the EMPTY field means "remind me"
    const apr = parseDecimal(edits.apr);
    put('interestPctYear', apr !== null && apr >= 0 ? apr : null);
  }
  if (edits.note !== undefined) put('note', edits.note.trim() || null);
  if (edits.stress !== undefined) put('debtStress', edits.stress || null);

  // the payment, its rhythm and its day are one plan: written whole, or not at all
  const stored = accountForm(now, lang);
  const offered = offersNoPlan(now.type);
  const before = planFields(stored, offered, now.paymentCents ?? null);
  const paymentCents = edits.payment === undefined ? now.paymentCents : fieldCents(edits.payment, money, lang);
  const plan = planFields({ ...stored, ...edits }, offered, paymentCents ?? null);
  if (JSON.stringify(plan) !== JSON.stringify(before)) Object.assign(changes, plan);
  // a card given its first loan figures would start to count as a debt by itself: it stays what the switch says
  const track = edits.track ?? stored.track;
  if (track !== isDebtTracked({ ...now, ...changes })) changes.trackAsDebt = track ? 1 : 0;
  return changes;
}

/** #269: what the adjustment row of a save holds; null while the balance is untouched, unreadable or as it stands */
export function balanceDelta(now: AccountRow, edits: AccountEdits, money: string, lang: Lang): number | null {
  if (!edits.balance || now.source !== 'manual') return null;
  const cents = fieldCents(edits.balance.text, money, lang);
  if (cents === null) return null;
  return statedBalance(cents, edits.balance.negative) - now.balanceCents || null;
}

/** what a save writes on the account's own row: the fields the person changed, and nothing another device changed meanwhile */
export function accountChanges(now: AccountRow, edits: AccountEdits, chosen: string, lang: Lang): Partial<AccountRow> {
  const naming = currencyChange(now, chosen);
  const name = edits.name?.trim();
  return {
    ...(name && name !== now.name ? { name } : {}),
    ...naming,
    ...(isLiability(now.type) ? storyChanges(now, edits, naming.currency ?? now.currency, lang) : {}),
  };
}

/** the account as it is stored at the moment of a save, under the name and type its host shows. A hand-kept balance is
 *  its opening plus its rows, read as they count once the chosen currency is the account's */
export async function accountNow(store: StorageBackend, shown: AccountRow, edits: AccountEdits, chosen: string): Promise<AccountRow> {
  const row = await store.get('account', shown.id);
  if (!row) return shown;
  const now = { ...row, name: shown.name, type: shown.type, balanceCents: shown.balanceCents };
  if (now.source !== 'manual' || !edits.balance) return now;
  const rows = (await store.allRows('transaction')).filter((tx) => tx.accountId === now.id);
  return { ...now, balanceCents: shownBalanceCents({ ...row, ...currencyChange(row, chosen) }, rows) };
}
