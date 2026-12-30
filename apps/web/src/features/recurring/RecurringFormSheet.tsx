import { useState } from 'react';
import { amountPlaceholder, centsToInput, fieldCents } from '@/lib/money';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { useNavigate } from '@tanstack/react-router';
import { LOCALES, useLang, type Lang, type TFunc } from '@/i18n';
import { reportError } from '@/lib/report';
import { txTitle } from '@/lib/text';
import { setDebtHandoff } from '@/features/debts/handoff';
import { DebtHandoffInterstitial } from '@/features/debts/DebtHandoffInterstitial';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { propagateRecurringCategory, useRecurringOps } from '@/application/recurring';
import { useSpaceAccounts } from '@/application/transactions';
import { specialCatType } from '@/domain/categories';
import { counterTypesFor } from '@/domain/txType';
import { useCounterAccounts } from '@/application/accounts';
import { AddAccountChooser } from '@/features/accounts/AddAccountChooser';
import { CategoryPicker } from '@/features/categories/CategoryPicker';
// #343: one account face app-wide: logo when set, else the type icon in the account's color
import { LoanFace } from '@/features/home/UpcomingScreen';
import { catName, useCategories } from '@/features/categories/useCategories';
import type { RecurringSuggestion } from '@/domain/detectRecurring';
import { recurringCurrency } from '@/domain/recurring';
import type { RecurringEvery, RecurringKind, RecurringRow } from '@/db/types';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { BrandIconPicker } from './BrandIconPicker';
import { everyUnitKey } from './everyUnit';
import { KIND_ICON, RECURRING_ICONS, ownIcon } from './RecurringVisual';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { useFormField, useFormFill } from '@/ui/formFill';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { AmountInput } from '@/ui/AmountInput';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';

const NOTIFY_CHOICES = [0, 1, 3, 7];

export const notifyLabel = (n: number, t: TFunc): string =>
  n === 1 ? t('recurring.notifyDayOne') : t('recurring.notifyDays', { n });

export interface FormState {
  id: string | null;
  name: string;
  kind: RecurringKind;
  amount: string; // major units as typed
  /** the currency the amount is typed and kept in; absent = the space's */
  currency?: string;
  logo?: string;
  /** #520: an icon the person picked; absent = the kind's icon (it follows a kind change) */
  icon?: string;
  every: RecurringEvery;
  everyN: number;
  custom: boolean;
  firstDue: string; // ISO date, '' until picked
  dueDay: number;
  dueMonth: number;
  luxury: boolean;
  notify: number;
  active: boolean;
  merchantKey?: string;
  catId?: string;
  /** #274: counterparty account for a special category */
  linkedAccountId?: string;
}

export const emptyForm = (): FormState => ({
  id: null,
  name: '',
  kind: 'subscription',
  amount: '',
  every: 'month',
  everyN: 1,
  custom: false,
  firstDue: '',
  dueDay: 1,
  dueMonth: 1,
  luxury: false,
  notify: 0,
  active: true,
});

export const formFromTx = (tx: { merchant: string; titleOverride?: string; amountCents: number; currency: string; date: string }, lang: Lang): FormState => ({
  ...emptyForm(),
  name: txTitle(tx),
  amount: centsToInput(Math.abs(tx.amountCents), tx.currency, lang),
  currency: tx.currency,
  firstDue: tx.date,
  dueDay: Math.min(28, Number(tx.date.slice(8, 10)) || 1),
  dueMonth: Number(tx.date.slice(5, 7)) || 1,
});

/** a cost is shown in its own currency; one that names none in the space's, and the form keeps naming none */
export const formFromRec = (rec: RecurringRow, spaceCurrency: string, lang: Lang): FormState => ({
  id: rec.id,
  name: rec.name,
  kind: rec.kind,
  amount: centsToInput(rec.amountCents, recurringCurrency(rec, spaceCurrency), lang),
  currency: rec.currency,
  logo: rec.logo || undefined,
  icon: ownIcon(rec),
  every: rec.every,
  everyN: Math.max(1, rec.everyN ?? 1),
  custom: rec.every === 'week' || (rec.everyN ?? 1) > 1,
  firstDue: rec.since ?? '',
  dueDay: rec.dueDay,
  dueMonth: rec.dueMonth ?? 1,
  luxury: rec.luxury === 1,
  notify: rec.notifyDaysBefore ?? 0,
  active: rec.active === 1,
  merchantKey: rec.merchantKey,
  catId: rec.catId,
  linkedAccountId: rec.linkedAccountId,
});

export const formFromSuggestion = (s: RecurringSuggestion, lang: Lang): FormState => ({
  ...emptyForm(),
  name: s.name,
  kind: s.every === 'year' ? 'fixed' : 'subscription',
  amount: centsToInput(s.amountCents, s.currency, lang),
  currency: s.currency,
  every: s.every,
  dueDay: s.dueDay,
  merchantKey: s.merchantKey,
});

/** a cost in the space's currency is stored without one, as every cost was before it could name one; an edited cost
 *  that named one names whichever it is now, so a cost moved back to the space's currency does not keep the old code */
export const currencyPatch = (form: Pick<FormState, 'id' | 'currency'>, spaceCurrency: string): { currency?: string } => {
  const own = form.currency ?? spaceCurrency;
  return own !== spaceCurrency || (form.id !== null && form.currency !== undefined) ? { currency: own } : {};
};

/** what a cost may be paid in: the currencies of the space's accounts, the space's own, and the one it is in now */
const costCurrencies = (spaceCurrency: string, current: string, accounts: readonly { currency?: string }[] | undefined): string[] => {
  const codes = new Set([spaceCurrency, current, ...(accounts ?? []).flatMap((a) => (a.currency ? [a.currency] : []))]);
  return [...codes].sort((a, b) => a.localeCompare(b));
};

const faceOf = (form: Pick<FormState, 'logo' | 'icon'>): 'logo' | 'own' | 'default' => {
  if (form.logo) return 'logo';
  return form.icon ? 'own' : 'default';
};
const FACE_LABEL = { logo: 'recurring.iconChosen', own: 'recurring.iconOwn', default: 'recurring.iconNone' } as const;
const faceLabelKey = (form: Pick<FormState, 'logo' | 'icon'>) => FACE_LABEL[faceOf(form)];
const faceIconColor = (icon: string | undefined): string => (icon ? 'var(--m-accent-deep)' : 'var(--m-ink-3)');

const switchTrack = (on: boolean): string => (on ? 'justify-end bg-accent' : 'justify-start bg-ink-4');

const wrongAmount = (form: FormState, currency: string, lang: Lang) => amountProblem(form.amount, { currency, lang });

/** the first field that keeps the cost from being saved */
const blockerFor = (form: FormState | null, currency: string, lang: Lang): 'name' | 'amount' | 'date' | null => {
  if (form === null) return null;
  if (!form.name.trim()) return 'name';
  if (wrongAmount(form, currency, lang)) return 'amount';
  return form.custom && !form.firstDue ? 'date' : null;
};

const formKeyOf = (initial: FormState | null): string | null => (initial === null ? null : (initial.id ?? 'new'));

/** the recurring owns its payments' category and counterparty: a change re-files them. False when that failed; the
 *  failure is reported, and the cost itself is saved either way */
async function refile(deps: { store: StorageBackend; repo: Repo; spaceId: string }, recurringId: string, form: FormState): Promise<boolean> {
  // the payments move as one set: a failed write leaves every one of them where it was, so Save again starts clean
  return deps.repo.atomic((set) => propagateRecurringCategory(set.store, set, deps.spaceId, recurringId, form.catId || undefined, form.linkedAccountId || undefined)).then(
    () => true,
    (err: unknown) => {
      reportError('recurring-refile', err);
      return false;
    },
  );
}

function recformRings(attempted: boolean, form: FormState | null, currency: string, lang: Lang) {
  if (!attempted || form === null) return { nameBad: false, amountBad: false, dateBad: false };
  return { nameBad: !form.name.trim(), amountBad: !!wrongAmount(form, currency, lang), dateBad: !form.firstDue };
}

// custom cadences anchor on the first due date; presets leave `since` unset so a cost added mid-period
// counts for the whole period (accepted suggestions own their history)
function cadenceFieldsFor(form: FormState) {
  if (form.custom) {
    return {
      every: form.every,
      everyN: Math.min(99, Math.max(1, Math.round(form.everyN) || 1)),
      since: form.firstDue,
      dueDay: Number(form.firstDue.slice(8, 10)),
      dueMonth: Number(form.firstDue.slice(5, 7)),
    };
  }
  return {
    every: form.every,
    everyN: 1, // overwrite a previous custom cadence
    since: '', // '' clears — an absent field would not sync
    dueDay: Math.min(31, Math.max(1, form.dueDay || 1)),
    ...(form.every === 'year' ? { dueMonth: Math.min(12, Math.max(1, form.dueMonth || 1)) } : {}),
  };
}

/** everything a form says of its cost, in the parts a save writes whole: an amount means nothing without its currency,
 *  nor does a due day without its rhythm */
function costParts(form: FormState, amountCents: number, spaceCurrency: string): Partial<RecurringRow>[] {
  return [
    { name: form.name.trim() },
    { kind: form.kind },
    // #332: a fixed cost is never a luxury
    { luxury: form.luxury && form.kind !== 'fixed' ? 1 : 0 },
    { amountCents, ...currencyPatch(form, spaceCurrency) },
    { icon: form.icon ?? KIND_ICON[form.kind] },
    { logo: form.logo ?? '' }, // '' clears — an absent field would not sync
    cadenceFieldsFor(form),
    { active: form.active ? 1 : 0 },
    { notifyDaysBefore: form.notify },
    { catId: form.catId ?? '' }, // '' clears -- an absent field would not sync
    { linkedAccountId: form.linkedAccountId ?? '' }, // #274 — same clear rule
  ];
}

/** the parts the person's changes made different from the cost as it is stored */
function changedParts(form: FormState, amountCents: number, stored: { form: FormState; cents: number }, spaceCurrency: string): Partial<RecurringRow> {
  const before = costParts(stored.form, stored.cents, spaceCurrency);
  const changed = costParts(form, amountCents, spaceCurrency).filter((part, i) => JSON.stringify(part) !== JSON.stringify(before[i]));
  return Object.assign({}, ...changed) as Partial<RecurringRow>;
}

const newCost = (form: FormState, amountCents: number, spaceCurrency: string): Partial<RecurringRow> => ({
  ...(Object.assign({}, ...costParts(form, amountCents, spaceCurrency)) as Partial<RecurringRow>),
  notifyDaysBefore: form.notify || undefined,
  merchantKey: form.merchantKey,
});

const NO_EDITS: Partial<FormState> = {};

interface RecurringFormSheetProps {
  /** what the form shows where the person typed nothing: a new cost's prefill, or the LIVE record through formFromRec */
  initial: FormState | null;
  onClose: () => void;
  onDeleted?: () => void;
  /** hosts get the saved row's id here: sniffing the live-query list after close is a lost race */
  onSaved?: (id: string) => void;
  /** #257: an accepted SUGGESTION hands off to the occurrence review; hosts without one reconcile blindly */
  onAccepted?: (id: string) => void;
}

/** the recurring's amount and rhythm are the loan's PAYMENT plan, not its original size; #190: the due day rides along */
function debtHandoffFrom(form: FormState, currency: string, lang: Lang) {
  const cents = fieldCents(form.amount, currency, lang) ?? Number.NaN;
  return {
    name: form.name.trim() || undefined,
    paymentCents: Number.isFinite(cents) && cents > 0 ? cents : undefined,
    currency,
    paymentEvery: form.every,
    paymentDay: form.every !== 'week' ? form.dueDay || undefined : undefined,
    merchantKey: form.merchantKey ?? undefined,
  };
}

// a recurring cost names no ledger of its own: it is money leaving a regular account
const costCounterTypes = (catId: string | undefined) => counterTypesFor(catId, undefined, 'debit');

function counterChoicesFor<T extends { type: import('@/db/types').AccountType }>(
  catId: string | undefined,
  accounts: readonly T[] | undefined,
): T[] {
  if (!catId || !specialCatType(catId)) return [];
  const allowed = costCounterTypes(catId);
  return (accounts ?? []).filter((acct) => !allowed || allowed.includes(acct.type));
}

export function RecurringFormSheet({ initial, onClose, onDeleted, onSaved, onAccepted }: Readonly<RecurringFormSheetProps>) {
  const { t, lang } = useLang();
  const ops = useRecurringOps();
  const navigate = useNavigate();
  const { store, repo, spaceId } = useData();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const spaceCurrency = space?.currency ?? 'EUR';
  const cats = useCategories();
  const accounts = useSpaceAccounts();
  const fill = useFormFill(formKeyOf(initial));
  // only what the person changed; everything else follows `initial`
  const [edits, setEdits] = useFormField(fill, NO_EDITS);
  const change = (patch: Partial<FormState>) => setEdits((prev) => ({ ...prev, ...patch }));
  const form: FormState | null = initial && { ...initial, ...edits };
  const currency = form?.currency ?? spaceCurrency;
  const currencies = costCurrencies(spaceCurrency, currency, accounts);
  const [brandPickerOpen, setBrandPickerOpen] = useState(false);
  const [catPickerOpen, setCatPickerOpen] = useState(false);
  const [counterPickerOpen, setCounterPickerOpen] = useState(false);
  const [counterChooserOpen, setCounterChooserOpen] = useState(false);
  const [debtIntent, setDebtIntent] = useState(false);
  const [confirmDelete, setConfirmDelete] = useFormField(fill, false);
  // free-typed so the '1' can be deleted while editing; clamped on blur
  const [dueDayTyped, setDueDayTyped] = useFormField<string | null>(fill, null);
  const [everyNTyped, setEveryNTyped] = useFormField<string | null>(fill, null);
  const dueDayText = dueDayTyped ?? String(form?.dueDay ?? 1);
  const everyNText = everyNTyped ?? String(form?.everyN ?? 1);
  const [attempted, setAttempted] = useFormField(fill, false);
  const [refileFailed, setRefileFailed] = useFormField(fill, false);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const blocker = blockerFor(form, currency, lang);
  const blockerNote = (field: typeof blocker, text: string) => (
    <FormBlockerNote show={attempted && blocker === field} text={text} testId="recform-save-blocker" className="px-1" />
  );
  const counterAccounts = useCounterAccounts();
  const counterChoices = counterChoicesFor(form?.catId, counterAccounts);
  const { nameBad, amountBad, dateBad } = recformRings(attempted, form, currency, lang);

  const { failed, save: saveForm } = useFormSave('recurring-save', fill.opening);
  const write = async () => {
    if (initial === null) return false;
    // a save made before the space is read waits for its currency: an amount is never read as euro for want of it
    const spaceMoney = space?.currency ?? (await store.get('space', spaceId))?.currency ?? 'EUR';
    // the person's changes go onto the cost as it is stored now, not onto the one the form last showed
    const row = initial.id ? await store.get('recurring', initial.id) : undefined;
    const stored = row ? formFromRec(row, spaceMoney, lang) : initial;
    const saving = { ...stored, ...edits };
    const money = saving.currency ?? spaceMoney;
    if (blockerFor(saving, money, lang) !== null) {
      setAttempted(true);
      return false;
    }
    const amountCents = fieldCents(saving.amount, money, lang) ?? 0;
    const fields = row ? changedParts(saving, amountCents, { form: stored, cents: row.amountCents }, spaceMoney) : newCost(saving, amountCents, spaceMoney);
    const savedId = row && Object.keys(fields).length === 0 ? row.id : await ops.save(saving.id, fields);
    // the recurring OWNS its transactions' category: a change re-files every linked tx; #274: a changed counterparty rides
    // along. One that failed is owed: the next Save finds the cost already changed
    const moved = 'catId' in fields || 'linkedAccountId' in fields || refileFailed;
    const refiled = !row || !moved || (await refile({ store, repo, spaceId }, savedId, saving));
    // the cost is saved but its payments are not: the sheet stays, says so, and Save tries them again
    setRefileFailed(!refiled);
    return refiled && { savedId, accepted: initial.id === null && !!saving.merchantKey };
  };
  const landed = async ({ savedId, accepted }: { savedId: string; accepted: boolean }) => {
    onSaved?.(savedId);
    onClose();
    // an accepted suggestion owns its past payments at once: hosts with an occurrence review (#257) take over, others reconcile
    if (!accepted) return;
    if (onAccepted) onAccepted(savedId);
    else await ops.reconcile();
  };

  const removeCurrent = () => {
    const id = form?.id;
    if (!id) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    void saveForm(
      () => ops.remove(id),
      () => {
        onClose();
        onDeleted?.();
      },
    );
  };

  return (
    <>
      <Sheet
        open={form !== null}
        onOpenChange={(open) => !open && onClose()}
        title={form?.id ? t('recurring.edit') : t('recurring.add')}
        size="tall"
        dirty={dirty}
      >
        {form && (
          <div className="flex flex-col gap-3 pt-1">
            <input
              data-testid="recform-name"
              value={form.name}
              onChange={(e) => change({ name: e.target.value })}
              placeholder={t('recurring.name')}
              aria-invalid={nameBad}
              className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(nameBad)}`}
            />
            {blockerNote('name', t('form.needName'))}
            <div className="flex gap-2">
              {/* #332: a fixed cost is never a luxury — picking it clears the flag so no hidden value survives */}
              <Chip testId="recform-kind-fixed" selected={form.kind === 'fixed'} onClick={() => change({ kind: 'fixed', luxury: false })}>
                {t('recurring.kindFixed')}
              </Chip>
              <Chip testId="recform-kind-subscription" selected={form.kind === 'subscription'} onClick={() => change({ kind: 'subscription' })}>
                {t('recurring.kindSub')}
              </Chip>
              {/* a cost that pays something OFF is a DEBT: picking it asks first, then hands the form's facts to debt creation */}
              <Chip testId="recform-kind-debt" selected={false} onClick={() => setDebtIntent(true)}>
                {t('recurring.kindDebt')}
              </Chip>
            </div>

            <button
              data-testid="recform-cat"
              onClick={() => setCatPickerOpen(true)}
              className="m-tap flex h-11 w-full items-center gap-2 rounded-input border border-line bg-surface px-3 text-left text-[14px] text-ink"
            >
              <Icon name={form.catId ? cats.byId(form.catId).icon : 'shape-outline'} size={17} color="var(--m-accent-deep)" />
              <span className="min-w-0 flex-1 truncate">{form.catId ? catName(cats.byId(form.catId), t) : t('recurring.pickCat')}</span>
              <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
            </button>

            {/* #274: a special category carries a counterparty; attached transactions inherit it */}
            {form.catId && specialCatType(form.catId) && (
              <button
                data-testid="recform-counter"
                onClick={() => setCounterPickerOpen(true)}
                className="m-tap flex h-11 w-full items-center gap-2 rounded-input border border-line bg-surface px-3 text-left text-[14px] text-ink"
              >
                <Icon name="swap-horizontal" size={17} color="var(--m-accent-deep)" />
                <span className={`min-w-0 flex-1 truncate${form.linkedAccountId ? '' : ' text-ink-3'}`}>
                  {counterAccounts?.find((a) => a.id === form.linkedAccountId)?.name ?? t('recurring.pickCounter')}
                </span>
                <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
              </button>
            )}

            <div className="m-cap px-1">{t('recurring.amount')}</div>
            <AmountInput
              testId="recform-amount"
              entry="decimal"
              label={t('recurring.amount')}
              currency={currency}
              value={form.amount}
              onValue={(typed) => change({ amount: typed })}
              placeholder={amountPlaceholder(currency, lang)}
              invalid={amountBad}
              className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(amountBad)}`}
            />
            {blockerNote('amount', amountSays(t, wrongAmount(form, currency, lang)))}
            {currencies.length > 1 && (
              <div className="flex flex-wrap items-center gap-2" data-testid="recform-currency">
                <span className="px-1 text-[12px] text-ink-3">{t('recurring.paidIn')}</span>
                {currencies.map((code) => (
                  <Chip key={code} testId={`recform-currency-${code}`} selected={code === currency} onClick={() => change({ currency: code })}>
                    {code}
                  </Chip>
                ))}
              </div>
            )}

            <div className="m-cap px-1">{t('recurring.faceTitle')}</div>
            <button
              data-testid="recform-logo-open"
              onClick={() => setBrandPickerOpen(true)}
              className="m-tap flex h-12 w-full items-center gap-3 rounded-input border border-line bg-surface px-4 text-left text-[14px]"
            >
              {form.logo ? (
                <Picture src={form.logo} className="h-6 w-6 rounded object-contain" />
              ) : (
                <Icon name={form.icon ?? KIND_ICON[form.kind]} size={18} color={faceIconColor(form.icon)} />
              )}
              <span className={`min-w-0 flex-1 truncate ${form.logo || form.icon ? 'text-ink' : 'text-ink-3'}`} data-testid="recform-face">
                {t(faceLabelKey(form))}
              </span>
              <Icon name="chevron-down" size={17} color="var(--m-ink-4)" />
            </button>

            <div className="m-cap px-1">{t('recurring.cadence')}</div>
            <div className="flex flex-wrap items-center gap-2">
              <Chip
                testId="recform-every-month"
                selected={!form.custom && form.every === 'month'}
                onClick={() => change({ custom: false, every: 'month', everyN: 1 })}
              >
                {t('recurring.everyMonth')}
              </Chip>
              <Chip
                testId="recform-every-year"
                selected={!form.custom && form.every === 'year'}
                onClick={() => change({ custom: false, every: 'year', everyN: 1 })}
              >
                {t('recurring.everyYear')}
              </Chip>
              <Chip testId="recform-every-custom" selected={form.custom} onClick={() => change({ custom: true })}>
                {t('recurring.everyCustom')}
              </Chip>
            </div>
            {form.custom ? (
              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2 text-[13px] text-ink-2">
                  {t('recurring.everyLabel')}
                  <input
                    data-testid="recform-everyn"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={99}
                    value={everyNText}
                    onChange={(e) => setEveryNTyped(e.target.value)}
                    onBlur={() => {
                      if (everyNTyped === null) return;
                      const clamped = Math.min(99, Math.max(1, Math.round(Number(everyNText)) || 1));
                      change({ everyN: clamped });
                      setEveryNTyped(null);
                    }}
                    className="h-10 w-16 rounded-input border border-line bg-surface px-3 text-center text-[14px] text-ink outline-none"
                  />
                  <select
                    data-testid="recform-every-unit"
                    value={form.every}
                    onChange={(e) => change({ every: e.target.value as RecurringEvery })}
                    className="h-10 rounded-input border border-line bg-surface px-2 text-[13px] text-ink"
                  >
                    <option value="week">{t(everyUnitKey('week', everyNText))}</option>
                    <option value="month">{t(everyUnitKey('month', everyNText))}</option>
                    <option value="year">{t(everyUnitKey('year', everyNText))}</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-[13px] text-ink-2">
                  {t('recurring.firstDue')}
                  <input
                    data-testid="recform-firstdue"
                    type="date"
                    value={form.firstDue}
                    onChange={(e) => change({ firstDue: e.target.value })}
                    aria-invalid={dateBad}
                    className={`h-10 rounded-input border border-line bg-surface px-3 text-[13px] text-ink outline-none${blockerRing(dateBad)}`}
                  />
                </label>
                {blockerNote('date', t('form.needDate'))}
              </div>
            ) : (
              <label className="flex items-center gap-3 text-[13px] text-ink-2">
                {t('recurring.dueDay')}
                <input
                  data-testid="recform-dueday"
                  type="number"
                  min={1}
                  max={31}
                  value={dueDayText}
                  onChange={(e) => setDueDayTyped(e.target.value)}
                  onBlur={() => {
                    if (dueDayTyped === null) return;
                    const clamped = Math.min(31, Math.max(1, Number(dueDayText) || 1));
                    change({ dueDay: clamped });
                    setDueDayTyped(null);
                  }}
                  className="h-10 w-20 rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none"
                />
                {form.every === 'year' && (
                  <>
                    {t('recurring.dueMonth')}
                    <select
                      data-testid="recform-duemonth"
                      value={form.dueMonth}
                      onChange={(e) => change({ dueMonth: Number(e.target.value) })}
                      className="h-10 rounded-input border border-line bg-surface px-2 text-[13px] text-ink"
                    >
                      {Array.from({ length: 12 }, (_, i) => (
                        <option key={i + 1} value={i + 1}>
                          {new Date(2026, i, 1).toLocaleDateString(LOCALES[lang], { month: 'short' })}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </label>
            )}

            {form.kind !== 'fixed' && (
              <button
                data-testid="recform-luxury"
                aria-pressed={!!form.luxury}
                onClick={() => change({ luxury: !form.luxury })}
                className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] text-ink">{t('recurring.luxury')}</span>
                  <span className="block text-[11px] text-ink-3">{t('recurring.luxuryHint')}</span>
                </span>
                <span
                  className={`flex h-6 w-10 items-center rounded-full p-0.5 transition-colors ${switchTrack(form.luxury)}`}
                >
                  <span className="h-5 w-5 rounded-full bg-surface shadow" />
                </span>
              </button>
            )}

            <div className="m-cap px-1">{t('recurring.notify')}</div>
            <div className="flex flex-wrap gap-2">
              {NOTIFY_CHOICES.map((n) => (
                <Chip key={n} testId={`recform-notify-${n}`} selected={form.notify === n} onClick={() => change({ notify: n })}>
                  {n === 0 ? t('recurring.notifyOff') : notifyLabel(n, t)}
                </Chip>
              ))}
            </div>

            {form.id && (
              <button
                data-testid="recform-active"
                onClick={() => change({ active: !form.active })}
                className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
              >
                <span className="min-w-0 flex-1 text-[14px] text-ink">{t('recurring.activeLabel')}</span>
                <span
                  className={`flex h-6 w-10 items-center rounded-full p-0.5 transition-colors ${switchTrack(form.active)}`}
                >
                  <span className="h-5 w-5 rounded-full bg-surface shadow" />
                </span>
              </button>
            )}

            <FormBlockerNote show={refileFailed && !failed} text={t('recurring.refileFailed')} testId="recform-refile-failed" />
            <WriteFailedNote show={failed} testId="recform-save-failed" />
            <Button
              data-testid="recform-save"
              onClick={() => {
                if (blocker !== null) {
                  setAttempted(true);
                  return;
                }
                void saveForm(write, landed);
              }}
            >
              {form.id ? t('action.save') : t('action.add')}
            </Button>
            {form.id && (
              <Button variant="danger" data-testid="recform-delete" onClick={removeCurrent}>
                {confirmDelete ? t('action.confirm') : t('action.delete')}
              </Button>
            )}
          </div>
        )}
      </Sheet>

      <BrandIconPicker
        open={brandPickerOpen}
        onOpenChange={setBrandPickerOpen}
        initialQuery={form?.name ?? ''}
        icons={form ? { value: form.icon ?? KIND_ICON[form.kind], featured: RECURRING_ICONS, face: faceOf(form) } : undefined}
        onPick={({ logo, icon }) => {
          change({ logo: logo ?? undefined, ...(icon ? { icon } : {}) });
        }}
      />
      <CategoryPicker
        open={catPickerOpen}
        onOpenChange={setCatPickerOpen}
        direction="debit"
        selectedId={form?.catId}
        onPick={(catId) => {
          // #274: a counter only means something under a special category
          change({ catId, ...(specialCatType(catId) ? {} : { linkedAccountId: undefined }) });
        }}
      />
      {/* #274: sheet SIBLING, never nested (portal order) */}
      <Sheet open={counterPickerOpen} onOpenChange={setCounterPickerOpen} title={t('recurring.counterTitle')} size="form">
        <div className="flex flex-col gap-2 pt-1" data-testid="recform-counter-sheet">
          {counterChoices.map((acct) => (
            <button
              key={acct.id}
              data-testid={`recform-counter-acct-${acct.id}`}
              onClick={() => {
                change({ linkedAccountId: acct.id });
                setCounterPickerOpen(false);
              }}
              className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[14px] text-ink"
            >
              <LoanFace loan={acct} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{acct.name}</span>
                {acct.outside && (
                  <span className="block truncate text-[11px] text-ink-3" data-testid={`recform-counter-outside-${acct.id}`}>
                    {t('tx.counterOutsideMark')}
                  </span>
                )}
              </span>
              {form?.linkedAccountId === acct.id && <Icon name="check" size={16} color="var(--m-accent-deep)" />}
            </button>
          ))}
          {counterChoices.length === 0 && (
            <p className="px-1 py-4 text-center text-[13px] text-ink-3" data-testid="recform-counter-empty">
              {t('recurring.counterEmpty')}
            </p>
          )}
          <button
            data-testid="recform-counter-create"
            onClick={() => setCounterChooserOpen(true)}
            className="m-tap mt-2 flex w-full items-center gap-2 rounded-card border border-dashed border-line bg-transparent px-4 py-3 text-left text-[14px] font-medium text-accent-deep"
          >
            <Icon name="plus-circle-outline" size={18} />
            {t('tx.counterFullSetup')}
          </button>
          {form?.linkedAccountId && (
            <Button
              variant="outline"
              data-testid="recform-counter-clear"
              onClick={() => {
                change({ linkedAccountId: undefined });
                setCounterPickerOpen(false);
              }}
            >
              {t('recurring.counterNone')}
            </Button>
          )}
        </div>
      </Sheet>
      {/* #341: chooser as a SIBLING, never nested (#241 portal order); the type grid narrows to the category's matrix */}
      <AddAccountChooser
        open={counterChooserOpen}
        onOpenChange={setCounterChooserOpen}
        manualTypes={costCounterTypes(form?.catId)}
        onCreated={(account) => {
          change({ linkedAccountId: account.id });
          setCounterChooserOpen(false);
          setCounterPickerOpen(false);
        }}
      />
      {debtIntent && form && (
        <DebtHandoffInterstitial
          onStay={() => setDebtIntent(false)}
          onContinue={() => {
            setDebtHandoff(debtHandoffFrom(form, currency, lang));
            setDebtIntent(false);
            onClose();
            void navigate({ to: '/debts' });
          }}
        />
      )}
    </>
  );
}
