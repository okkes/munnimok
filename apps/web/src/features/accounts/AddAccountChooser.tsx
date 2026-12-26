import { ScrollRow } from '@/ui/ScrollRow';
import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { minaSuggestedAccountName } from '@/features/mina/steps';
import { setCatalogueIntent } from '@/features/connectors/catalogueIntent';
import { StatementImportFlow } from './StatementImportFlow';
import { useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { useQuery } from '@/db/useQuery';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { useSession } from '@/app/session';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { logActivity } from '@/application/activity';
import { isPristineLoan } from '@/application/loanBalance';
import { openingDateOf } from '@/domain/manualBalance';
import { CURRENCIES } from '@/domain/countries';
import { amountPlaceholder, centsToInput, decimalPlaceholder, evalAmountCents, fieldCents, finerThanCurrency, parseDecimal } from '@/lib/money';
import type { AccountRow, AccountType, RecurringEvery } from '@/db/types';
import { ACCOUNT_TYPES, isLiability, manualBalanceDate, statedBalance, typeDef } from './accountTypes';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Chip } from '@/ui/primitives';
import { isCustomCadence, LoanCadenceControl, offersNoPlan, parsedDueDay } from './LoanCadenceControl';
import { Icon } from '@/ui/Icon';
import { InfoHint } from '@/ui/InfoHint';
import { Sheet } from '@/ui/Sheet';
import type { SheetSize } from '@/ui/Sheet';
import { AmountInput } from '@/ui/AmountInput';
import { DecimalInput } from '@/ui/DecimalInput';

// the ONE "Add an account" entry, routing by intent; the manual form is embedded and liability types add the debt story
const anyManualFieldFilled = (fields: readonly string[]): boolean => fields.some((field) => field !== '');

// #326: hosts that cannot pass props (the counterparty ask's Create door) stage a prefill here; review clears it on leave
// the chooser drinks it on open without a `prefill` prop; loan-plan fields apply once a liability type is picked
export interface ChooserLoanPrefill {
  name?: string;
  currency?: string;
  paymentCents?: number;
  paymentDay?: number;
  paymentEvery?: RecurringEvery;
}
let stagedLoanPrefill: ChooserLoanPrefill | null = null;
export const setChooserLoanPrefill = (next: ChooserLoanPrefill | null): void => {
  stagedLoanPrefill = next;
};

const prefillPaymentText = (cents: number | undefined, currency: string, lang: Lang): string => (cents ? centsToInput(cents, currency, lang) : '');
const prefillPayDayText = (day: number | undefined): string => (day ? String(day) : '');
// a currency handed in from outside the short list still shows as the one chosen
const currenciesOffered = (chosen: string): readonly string[] => (CURRENCIES.includes(chosen) ? CURRENCIES : [chosen, ...CURRENCIES]);

// #683: a liability's form has many fields: it stands close to the top edge, the short steps before it do not
const chooserSize = (step: 'intent' | 'manual', type: AccountType | null): SheetSize =>
  step === 'manual' && type !== null && isLiability(type) ? 'long' : 'tall';

function chooserRings(attempted: boolean, nameMissing: boolean, balanceMissing: boolean) {
  if (!attempted) return { nameBad: false, balanceBad: false };
  return { nameBad: nameMissing, balanceBad: balanceMissing };
}

export function AddAccountChooser({
  open,
  onOpenChange,
  onConnect,
  onImport,
  onCreated,
  hideManual,
  initialStep,
  manualTypes,
  loanFlavor,
  prefill,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** hosts without an in-place bank connect go to All accounts with its bank picker open (#527) */
  onConnect?: () => void;
  /** hosts with an in-place import flow pass it; others get the door */
  onImport?: () => void;
  onCreated?: (account: { id: string; type: AccountType }) => void;
  /** manual accounts live inside a space, so the global accounts screen points at the space instead */
  hideManual?: boolean;
  initialStep?: 'intent' | 'manual';
  manualTypes?: readonly AccountType[];
  /** the Debts "+" flavor: titled "New loan", the note says the loan is stored as an account behind the scenes */
  loanFlavor?: boolean;
  prefill?: ChooserLoanPrefill & { merchantKey?: string };
}>) {
  const { t, lang } = useLang();
  const { store, repo, spaceId } = useData();
  const canEdit = useCanEdit(); // #505
  const navigate = useNavigate();
  const syncing = useSession((s) => s.identity?.kind === 'user');
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const [step, setStep] = useState<'intent' | 'manual'>(initialStep ?? 'intent');
  // #326: drink the staged one-shot prefill on open: hosts that mount the chooser themselves cannot pass `prefill`
  useEffect(() => {
    if (!open || prefill) return;
    const staged = stagedLoanPrefill;
    if (!staged) return;
    if (staged.name) setName(staged.name);
    if (staged.currency) setCurrency(staged.currency);
    if (staged.paymentCents) setPayment(prefillPaymentText(staged.paymentCents, staged.currency ?? space?.currency ?? 'EUR', lang));
    if (staged.paymentDay) setPayDay(prefillPayDayText(staged.paymentDay));
    if (staged.paymentEvery) {
      setPayEvery(staged.paymentEvery);
      setPayCustom(isCustomCadence(staged.paymentEvery, 1));
    }
    // one-shot per open — the staged facts are the OPEN's starting point
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // no in-place import host: the flow embeds itself (the old door bounced to the global overview mid-flow)
  const [importOpen, setImportOpen] = useState(false);
  const [newType, setNewType] = useState<AccountType | null>(null);
  const [name, setName] = useState(prefill?.name ?? '');
  const [balance, setBalance] = useState('');
  // liabilities default to negative but may be positive (an overpaid credit card)
  const [negative, setNegative] = useState(false);
  const [currency, setCurrency] = useState<string | null>(prefill?.currency ?? null);
  const [iban, setIban] = useState('');
  const [original, setOriginal] = useState('');
  const [apr, setApr] = useState('');
  // the account starts in the currency of the payment handed to it, else in the space's
  const [payment, setPayment] = useState(prefillPaymentText(prefill?.paymentCents, prefill?.currency ?? space?.currency ?? 'EUR', lang));
  // #190: the due day says which period a payment belongs to
  const [payDay, setPayDay] = useState(prefillPayDayText(prefill?.paymentDay));
  const [payEvery, setPayEvery] = useState<RecurringEvery>(prefill?.paymentEvery ?? 'month');
  const [payEveryN, setPayEveryN] = useState(1);
  const [payCustom, setPayCustom] = useState(isCustomCadence(prefill?.paymentEvery, 1));
  const [noPlan, setNoPlan] = useState(false);
  const [note, setNote] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const effectiveCurrency = currency ?? space?.currency ?? 'EUR';
  const offeredCurrencies = currenciesOffered(effectiveCurrency);

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setStep(initialStep ?? 'intent');
      setNewType(null);
      setName('');
      setBalance('');
      setNegative(false);
      setCurrency(null);
      setIban('');
      setOriginal('');
      setApr('');
      setPayment('');
      setPayEvery('month');
      setPayEveryN(1);
      setPayCustom(false);
      setNoPlan(false);
      setNote('');
      setAttempted(false);
      setSaveFailed(false);
    }
  };

  // #308: connect and import create global accounts and never auto-attach; the shared-space heads-up lives at the attach step

  // Mina suggests the demo account's name; the user still presses Add
  useEffect(() => {
    if (step === 'manual' && newType && !name) setName(minaSuggestedAccountName() ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, newType]);

  // amount fields evaluate small arithmetic ("3*250+100") on blur
  const evalField = (raw: string, set: (next: string) => void) => {
    if (!/[+*/]|.-/.test(raw)) return; // plain numbers pass through
    // a number finer than the currency stays as typed and shows as invalid: a sum would round it away
    if (finerThanCurrency(raw, effectiveCurrency, lang)) return;
    const cents = evalAmountCents(raw, effectiveCurrency, lang);
    if (cents !== null) set(centsToInput(cents, effectiveCurrency, lang));
  };

  // a loan/mortgage tracks what is owed: its current value is required, no zero default
  const balanceRequired = newType === 'loan' || newType === 'mortgage';
  const nameMissing = !name.trim();
  const balanceMissing = (balanceRequired || balance.trim() !== '') && fieldCents(balance, effectiveCurrency, lang) === null;
  // the loan's story fields show their own invalid line: a fraction the currency cannot hold is never saved as rounded
  const storyTooFine = !!newType && isLiability(newType) && (finerThanCurrency(original, effectiveCurrency, lang) || finerThanCurrency(payment, effectiveCurrency, lang));
  const saveDisabled = nameMissing || balanceMissing || storyTooFine;
  const { nameBad, balanceBad } = chooserRings(attempted, nameMissing, balanceMissing);

  const noPlanOffered = offersNoPlan(newType);
  const paymentPlanFields = (): Partial<AccountRow> => {
    if (noPlanOffered && noPlan) return { paymentCents: 0 };
    const paymentCents = fieldCents(payment, effectiveCurrency, lang);
    if (!paymentCents || paymentCents <= 0) return {};
    return {
      paymentCents,
      paymentEvery: payEvery,
      ...(payEveryN > 1 ? { paymentEveryN: payEveryN } : {}),
      // #190: weekly plans have no day-of-month
      ...(payEvery !== 'week' && parsedDueDay(payDay) ? { paymentDay: parsedDueDay(payDay) } : {}),
    };
  };

  /** the debt story a liability account carries; blank fields stay off the row */
  const liabilityFields = (): Partial<AccountRow> => {
    const originalCents = fieldCents(original, effectiveCurrency, lang);
    const aprNumber = parseDecimal(apr) ?? Number.NaN;
    return {
      ...(iban.trim() ? { iban: iban.trim() } : {}),
      ...(originalCents && originalCents > 0 ? { originalCents } : {}),
      // 0% is a real answer; only the EMPTY field means "remind me"
      ...(Number.isFinite(aprNumber) && aprNumber >= 0 ? { interestPctYear: aprNumber } : {}),
      ...paymentPlanFields(),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(prefill?.merchantKey ? { merchantKey: prefill.merchantKey } : {}),
    };
  };

  const createManual = async () => {
    // #342: funding pots always start at zero — the field is not shown
    const cents = newType === 'funding' ? 0 : fieldCents(balance || '0', effectiveCurrency, lang);
    if (!newType || saveDisabled || cents === null) return;
    const id = repo.newId();
    const balanceCents = statedBalance(cents, negative);
    const story: Partial<AccountRow> = isLiability(newType) ? liabilityFields() : {};
    // #509: a loan typed at its original amount holds no payment yet: no date, every linked payment counts
    const asOf = isPristineLoan({ originalCents: story.originalCents, balanceCents }) ? undefined : manualBalanceDate();
    const openingDate = asOf ? openingDateOf({ balanceAsOf: asOf }, isLiability(newType)) : undefined;
    setSaveFailed(false);
    try {
      // the typed balance is the opening its rows add to from that day on
      await repo.upsert('account', spaceId, id, {
        name: name.trim(),
        type: newType,
        source: 'manual',
        currency: effectiveCurrency,
        balanceCents,
        openingCents: balanceCents,
        ...(asOf ? { balanceAsOf: asOf } : {}),
        ...(openingDate ? { openingDate } : {}),
        ...story,
      });
    } catch {
      setSaveFailed(true);
      return;
    }
    void logActivity(store, repo, spaceId, 'accountAdd', name.trim());
    onCreated?.({ id, type: newType });
    close(false);
  };

  // a filled manual form asks "discard?" before a stray backdrop tap drops it; the intent step never asks
  const manualDirty = step === 'manual' && newType !== null && anyManualFieldFilled([name.trim(), balance, iban, original, apr, payment, note, noPlan ? 'on' : '']);

  return (
    <>
    <Sheet open={open} onOpenChange={close} title={t(loanFlavor ? 'debts.new' : 'acct.addAccount')} size={chooserSize(step, newType)} dirty={manualDirty}>
      {step === 'intent' && (
        <div className="flex flex-col gap-2 pt-1" data-testid="add-account-chooser">
          {syncing && (
            <IntentRow
              testId="chooser-connect"
              icon="bank-transfer"
              accent
              title={t('chooser.connect')}
              sub={t('chooser.connectSub')}
              onClick={() => {
                close(false);
                if (onConnect) {
                  onConnect();
                  return;
                }
                // #527: banks are connected on All accounts — its bank
                // picker opens right away, the choice already made here
                setCatalogueIntent();
                void navigate({ to: '/accounts' });
              }}
            />
          )}
          {/* #505: an import and a manual account land in THIS space — not one this identity only reads */}
          <ReadOnlyNote testId="chooser-readonly-note" />
          {canEdit && (
            <IntentRow
              testId="chooser-import"
              icon="file-upload-outline"
              title={t('chooser.import')}
              sub={t('chooser.importSub')}
              onClick={() => {
                close(false);
                if (onImport) onImport();
                else setImportOpen(true);
              }}
            />
          )}
          {canEdit && hideManual && (
            <button
              data-testid="chooser-manual-door"
              onClick={() => {
                close(false);
                void navigate({ to: '/spaces/$spaceId/accounts', params: { spaceId } });
              }}
              className="m-tap flex items-center gap-3 rounded-card border border-dashed border-line bg-transparent p-4 text-left"
            >
              <Icon name="pencil-plus-outline" size={24} color="var(--m-ink-4)" />
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-semibold text-ink-2">{t('chooser.manual')}</span>
                <span className="block text-[12px] text-ink-4">{t('chooser.manualSpaceDoor', { space: space?.name ?? '' })}</span>
              </span>
              <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
            </button>
          )}
          {canEdit && !hideManual && (
            <IntentRow
              testId="chooser-manual"
              icon="pencil-plus-outline"
              title={t('chooser.manual')}
              sub={t('chooser.manualSub', { space: space?.name ?? '' })}
              onClick={() => setStep('manual')}
            />
          )}
        </div>
      )}

      {step === 'manual' && (
        <div className="flex flex-col gap-3 pt-1" data-testid="chooser-manual-form">
          {/* #283: the scope/storage story folds behind a hint: the visible paragraph shouted over the form */}
          <div className="m-cap flex flex-wrap items-center gap-1.5">
            {t('acct.manual')}
            <InfoHint
              text={loanFlavor ? t('debts.chooserNote') : t('acct.spaceScopedNote', { space: space?.name ?? '' })}
              testId="chooser-hint"
            />
          </div>
          {newType ? (
            <>
              <div className="flex items-center gap-2 text-[13px] text-ink-3">
                <Icon name={typeDef(newType).icon} size={16} />
                {t(typeDef(newType).labelKey)} · {t('acct.manual')}
              </div>
              <input
                data-testid="chooser-acctform-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('acct.accountName')}
                aria-invalid={nameBad}
                className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-4${blockerRing(nameBad)}`}
              />
              <FormBlockerNote show={nameBad} text={t('form.needName')} testId="chooser-acctform-save-blocker" />
              {/* #342: a funding pot counts nowhere and starts at zero: no balance field */}
              {newType !== 'funding' && (
              <div className="flex items-start gap-2">
                {/* #327: each half owns its corners of the clipping frame so the inset focus ring hugs the visible shape */}
                <div className="flex h-12 overflow-hidden rounded-input border border-line">
                  <button
                    data-testid="chooser-acctform-neg"
                    onClick={() => setNegative(true)}
                    className={`m-tap rounded-l-input border-none px-3 text-[13px] font-medium ${negative ? 'bg-negative-soft text-negative' : 'bg-surface text-ink-3'}`}
                  >
                    −
                  </button>
                  <button
                    data-testid="chooser-acctform-pos"
                    onClick={() => setNegative(false)}
                    className={`m-tap rounded-r-input border-none px-3 text-[13px] font-medium ${negative ? 'bg-surface text-ink-3' : 'bg-accent-soft text-accent-deep'}`}
                  >
                    +
                  </button>
                </div>
                <AmountInput
                  testId="chooser-acctform-balance"
                  entry="sum"
                  currency={effectiveCurrency}
                  value={balance}
                  onValue={setBalance}
                  onBlur={() => evalField(balance, setBalance)}
                  // a liability's balance is what is owed right now: "Initial balance" beside "Original amount" read as the same thing twice
                  label={t(isLiability(newType) ? 'debts.current' : 'acct.initialBalance')}
                  placeholder={t(isLiability(newType) ? 'debts.current' : 'acct.initialBalance')}
                  invalid={balanceBad}
                  wrapClassName="min-w-0 flex-1"
                  className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-4${blockerRing(balanceBad)}`}
                />
              </div>
              )}
              <FormBlockerNote show={!nameBad && balanceBad} text={t('form.needAmount')} testId="chooser-acctform-save-blocker" />
              <div className="m-cap px-1">{t('space.currency')}</div>
              <ScrollRow>
                {offeredCurrencies.map((c) => (
                  <Chip key={c} className="font-mono" testId={`chooser-currency-${c}`} selected={effectiveCurrency === c} onClick={() => setCurrency(c)}>
                    {c}
                  </Chip>
                ))}
              </ScrollRow>
              {isLiability(newType) && (
                <>
                  <div className="m-cap px-1 pt-1">{t('debts.loanDetails')}</div>
                  <input
                    data-testid="chooser-acctform-iban"
                    value={iban}
                    onChange={(e) => setIban(e.target.value)}
                    placeholder={t('debts.iban')}
                    className="h-11 w-full rounded-input border border-line bg-surface px-4 font-mono text-[13px] text-ink outline-none placeholder:text-ink-4"
                  />
                  <div className="flex gap-2">
                    <label className="min-w-0 flex-1 text-[12px] text-ink-3">
                      {t('debts.original')}
                      <AmountInput
                        testId="chooser-acctform-original"
                        entry="sum"
                        currency={effectiveCurrency}
                        label={t('debts.original')}
                        value={original}
                        onValue={setOriginal}
                        onBlur={() => evalField(original, setOriginal)}
                        placeholder={amountPlaceholder(effectiveCurrency, lang)}
                        wrapClassName="mt-1"
                        className="h-11 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-4"
                      />
                    </label>
                    <label className="min-w-0 flex-1 text-[12px] text-ink-3">
                      {t('debts.apr')}
                      <DecimalInput
                        data-testid="chooser-acctform-apr"
                        value={apr}
                        onValue={setApr}
                        placeholder={decimalPlaceholder(1, lang)}
                        className="mt-1 h-11 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-4"
                      />
                    </label>
                  </div>
                  {/* #377: the due day is asked after the rhythm (inside the control), like recurring */}
                  <LoanCadenceControl
                    value={{ every: payEvery, everyN: payEveryN }}
                    custom={payCustom}
                    onChange={(next, isCustom) => {
                      setPayEvery(next.every);
                      setPayEveryN(next.everyN);
                      setPayCustom(isCustom);
                    }}
                    offersFlexible={noPlanOffered}
                    flexible={noPlan}
                    onFlexible={setNoPlan}
                    amount={
                      <label className="text-[12px] text-ink-3">
                        {t('debts.payment')}
                        <AmountInput
                          testId="chooser-acctform-payment"
                          entry="sum"
                          currency={effectiveCurrency}
                          label={t('debts.payment')}
                          value={payment}
                          onValue={setPayment}
                          onBlur={() => evalField(payment, setPayment)}
                          placeholder={amountPlaceholder(effectiveCurrency, lang)}
                          wrapClassName="mt-1"
                          className="h-11 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-4"
                        />
                      </label>
                    }
                    dueDay={payDay}
                    onDueDay={setPayDay}
                    testIdPrefix="chooser-acctform"
                  />
                  <textarea
                    data-testid="chooser-acctform-note"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t('debts.note')}
                    rows={2}
                    className="w-full resize-none rounded-input border border-line bg-surface px-4 py-2.5 text-[14px] text-ink outline-none placeholder:text-ink-4"
                  />
                </>
              )}
              {saveFailed && (
                <p className="px-1 text-[12px] leading-snug text-negative" role="alert" data-testid="chooser-acctform-save-failed">
                  {t('acct.saveFailed')}
                </p>
              )}
              <Button
                data-testid="chooser-acctform-save"
                onClick={() => {
                  if (saveDisabled) {
                    setAttempted(true);
                    return;
                  }
                  void createManual();
                }}
              >
                {t('action.add')}
              </Button>
            </>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {ACCOUNT_TYPES.filter((def) => !manualTypes || manualTypes.includes(def.type)).map((def) => (
                <button
                  key={def.type}
                  data-testid={`chooser-accttype-${def.type}`}
                  onClick={() => {
                    setNewType(def.type);
                    setNegative(isLiability(def.type));
                  }}
                  className="m-tap flex flex-col items-start gap-2 rounded-card border border-line bg-surface p-4 text-left"
                >
                  <Icon name={def.icon} size={22} color="var(--m-accent)" />
                  <span className="text-[13px] font-medium text-ink">{t(def.labelKey)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
    {/* only for hosts without their own onImport (no duplicate mount); beside the sheet so it survives its close */}
    {!onImport && (
      <StatementImportFlow
        open={importOpen}
        onOpenChange={setImportOpen}
        note={t('chooser.importGlobalNote', { space: space?.name ?? '' })}
      />
    )}
    </>
  );
}

function IntentRow({
  testId,
  icon,
  title,
  sub,
  accent,
  onClick,
}: Readonly<{ testId: string; icon: string; title: string; sub: string; accent?: boolean; onClick: () => void }>) {
  return (
    <button
      data-testid={testId}
      onClick={onClick}
      className={`m-tap flex items-center gap-3 rounded-card border p-4 text-left ${accent ? 'border-accent bg-accent-soft' : 'border-line bg-surface'}`}
    >
      <Icon name={icon} size={24} color={accent ? 'var(--m-accent-deep)' : 'var(--m-accent)'} />
      <span className="min-w-0 flex-1">
        <span className={`block text-[14px] font-semibold ${accent ? 'text-accent-deep' : 'text-ink'}`}>{title}</span>
        <span className="block text-[12px] text-ink-3">{sub}</span>
      </span>
      <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
    </button>
  );
}
