import { useState } from 'react';
import { useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useQuery } from '@/db/useQuery';
import { logActivity } from '@/application/activity';
import { removeManualAccount } from '@/application/accountPurge';
import { settlePristineLoan } from '@/application/loanBalance';
import { newestTxDate } from '@/application/accounts';
import { currencyOfRows, nameRowCurrencies, namesNoCurrency } from '@/application/accountCurrency';
import { useMyFeedIds } from '@/application/connections';
import { ownsFeed } from '@/domain/accountCoverage';
import { CURRENCIES } from '@/domain/countries';
import { useReconnectReader } from '@/features/connectors/useReconnect';
import { fmtDay } from '@/features/connectors/syncText';
import { ReconnectNote } from './ReconnectNote';
import { hasNoFixedPayment, isDebtTracked } from '@/domain/debts';
import { amountPlaceholder, centsToInput, decimalPlaceholder, decimalToInput, fieldCents, parseDecimal } from '@/lib/money';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import type { AccountRow, RecurringEvery } from '@/db/types';
import { BrandIconPicker } from '@/features/recurring/BrandIconPicker';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { sourceKeyFor, sourceParamsFor } from './AttachSheet';
import { AccountTypeRow } from './AccountTypeRow';
import { isLiability, manualBalanceDate, statedBalance, typeDef } from './accountTypes';
import { isCustomCadence, LoanCadenceControl, offersNoPlan, parsedDueDay } from './LoanCadenceControl';
import { AmountInput } from '@/ui/AmountInput';
import { DecimalInput } from '@/ui/DecimalInput';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';

/** typed, and no number: saving past it would clear what is stored, or leave a balance the person thinks they corrected */
const unreadable = (text: string, read: (text: string) => number | null): boolean => text.trim() !== '' && read(text) === null;

/** the fields whose text reads as no number (a save past one would clear what is stored), and the ones to mark once
 *  a save was tried */
function unreadFields(form: {
  manual: boolean;
  liability: boolean;
  whenever: boolean;
  attempted: boolean;
  balance: string;
  original: string;
  apr: string;
  payment: string;
  currency: string;
  lang: Lang;
}) {
  const readAmount = (text: string) => fieldCents(text, form.currency, form.lang);
  const balance = form.manual && unreadable(form.balance, readAmount);
  const original = form.liability && unreadable(form.original, readAmount);
  const apr = form.liability && unreadable(form.apr, parseDecimal);
  const payment = form.liability && !form.whenever && unreadable(form.payment, readAmount);
  const any = balance || original || apr || payment;
  const marked = (bad: boolean) => form.attempted && bad;
  return { any, marked: { balance: marked(balance), original: marked(original), apr: marked(apr), payment: marked(payment), any: marked(any) } };
}

/** an emptied field must clear the row (null): undefined would drop from the op and leave the stale value */
const orClear = <T,>(value: T | undefined): T | null => value ?? null;

/** what the form says about paying: "whenever" is a payment of 0 with no rhythm (hasNoFixedPayment reads it) */
function paymentPlanChanges(plan: { whenever: boolean; payment: string; every: RecurringEvery; everyN: number; day: string; currency: string; lang: Lang }): Partial<AccountRow> {
  const paymentCents = fieldCents(plan.payment, plan.currency, plan.lang);
  const hasPayment = !plan.whenever && !!paymentCents && paymentCents > 0;
  const amount = orClear(hasPayment ? paymentCents : undefined);
  return {
    paymentCents: (plan.whenever ? 0 : amount) as never,
    paymentEvery: orClear(hasPayment ? plan.every : undefined) as never,
    paymentEveryN: orClear(hasPayment && plan.everyN > 1 ? plan.everyN : undefined) as never,
    // #190: the due day rides the plan; weekly plans carry none
    paymentDay: orClear(hasPayment && plan.every !== 'week' ? parsedDueDay(plan.day) : undefined) as never,
  };
}

/** #269: the signed cents the adjustment row of a save holds; null while unparseable or unchanged */
const balanceDelta = (account: AccountRow, balance: string, negative: boolean, lang: Lang): number | null => {
  const cents = fieldCents(balance || '', account.currency, lang);
  if (cents === null) return null;
  const signed = statedBalance(cents, negative);
  return signed === account.balanceCents ? null : signed - account.balanceCents;
};

const seedFrom = (account: AccountRow, lang: Lang) => ({
  name: account.name,
  balance: centsToInput(Math.abs(account.balanceCents), account.currency, lang),
  negative: account.balanceCents < 0 || (account.balanceCents === 0 && isLiability(account.type)),
  logo: account.logo || undefined,
  iban: account.iban ?? '',
  original: account.originalCents ? centsToInput(account.originalCents, account.currency, lang) : '',
  // a cleared rate is stored as null
  apr: account.interestPctYear == null ? '' : decimalToInput(account.interestPctYear, lang),
  // #413: weight the payoff planner's tsunami order reads (0 = unranked)
  stress: account.debtStress ?? 0,
  payment: account.paymentCents ? centsToInput(account.paymentCents, account.currency, lang) : '',
  noPlan: offersNoPlan(account.type) && hasNoFixedPayment(account),
  payDay: account.paymentDay ? String(account.paymentDay) : '',
  payEvery: account.paymentEvery ?? ('month' as RecurringEvery),
  payEveryN: Math.max(1, account.paymentEveryN ?? 1),
  payCustom: isCustomCadence(account.paymentEvery, account.paymentEveryN),
  note: account.note ?? '',
  // the switch shows the EFFECTIVE state (type default or explicit)
  track: isDebtTracked(account),
});

// explicit −/+ sign: an overpaid credit card IS positive. Bank-fed accounts keep their balance (the bank's)
// and cannot be deleted from here.
function editedVsSeed(
  seed: ReturnType<typeof seedFrom>,
  now: {
    name: string; balance: string; negative: boolean; iban: string; original: string; apr: string;
    payment: string; payDay: string; payEvery: RecurringEvery; payEveryN: number; note: string; track: boolean; stress: number;
    noPlan: boolean; named: string | undefined;
  },
  manual: boolean,
  liability: boolean,
): boolean {
  if (now.name !== seed.name || now.named !== undefined) return true;
  if (manual && (now.balance !== seed.balance || now.negative !== seed.negative)) return true;
  if (!liability) return false;
  return (
    now.iban !== seed.iban || now.original !== seed.original || now.apr !== seed.apr ||
    now.payment !== seed.payment || now.payDay !== seed.payDay || now.payEvery !== seed.payEvery ||
    now.payEveryN !== seed.payEveryN || now.note !== seed.note || now.track !== seed.track || now.stress !== seed.stress ||
    now.noPlan !== seed.noPlan
  );
}

// #348: manual accounts delete, the cash wallet included; the other defaults are the space's fixtures
const stressLabel = (t: (key: 'debtplan.stress1' | 'debtplan.stress5') => string, level: number): string => {
  if (level === 1) return t('debtplan.stress1');
  if (level === 5) return t('debtplan.stress5');
  return String(level);
};

const deletableAccount = (manual: boolean, defaultFor?: string): boolean =>
  manual && (!defaultFor || defaultFor === 'cash');

const typeIconOf = (account: AccountRow | null): string => (account ? typeDef(account.type).icon : 'bank-outline');

/** #445/#528: the feed set decides ownership, never a default: a friend's row reaching this editor stays quiet */
function UncoveredRow({ account, onClose }: Readonly<{ account: AccountRow; onClose: () => void }>) {
  const reader = useReconnectReader();
  const myFeeds = useMyFeedIds();
  const need = reader?.needOf(account, ownsFeed(account.spaceId, myFeeds, [], undefined)) ?? null;
  if (!reader || !need) return null;
  return (
    <ReconnectNote
      account={account}
      need={need}
      door={reader.doorOf(account, need)}
      onLeave={onClose}
      testId="acctedit-uncovered"
      actionTestId="acctedit-reconnect"
      className="border-b border-line-2 px-4 py-3 text-[13px] text-ink-2 last:border-0"
    />
  );
}

const asksFirst = (named: string | undefined, sure: boolean): boolean => named !== undefined && !sure;

/** what a save writes of the currency: the one chosen for an account that names none, nothing for any other */
const currencyChange = (account: AccountRow | null, chosen: string): { currency?: string } =>
  account && chosen !== '' && namesNoCurrency(account) ? { currency: chosen } : {};

/** #804: an account that came without a currency takes one from the person, once. Nothing is picked ahead: a guess would
 *  be read as the account's own word in every space */
function CurrencyChooser({ account, ...choice }: Readonly<{ account: AccountRow; value: string; onPick: (currency: string) => void; disabled: boolean }>) {
  return namesNoCurrency(account) ? <CurrencyChoices accountId={account.id} {...choice} /> : null;
}

function CurrencyChoices({ accountId, value, onPick, disabled }: Readonly<{ accountId: string; value: string; onPick: (currency: string) => void; disabled: boolean }>) {
  const { t } = useLang();
  const { store } = useData();
  const ofRows = useQuery(store, async () => currencyOfRows((await store.allRows('transaction')).filter((row) => row.accountId === accountId)), [accountId]);
  return (
    <div className="flex flex-col gap-2" data-testid="acctedit-currency">
      <div className="m-cap px-1 pt-1">{t('acct.currency')}</div>
      <p className="px-1 text-[12px] leading-snug text-ink-3">{t('acct.currencyAsk')}</p>
      {ofRows && (
        <p className="px-1 text-[12px] leading-snug text-ink-3" data-testid="acctedit-currency-hint">
          {t('acct.currencyHint', { currency: ofRows })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {CURRENCIES.map((c) => (
          <Chip key={c} className="font-mono" testId={`acctedit-currency-${c}`} disabled={disabled} selected={value === c} onClick={() => onPick(c)}>
            {c}
          </Chip>
        ))}
      </div>
    </div>
  );
}

export function EditAccountSheet({ account, onClose }: Readonly<{ account: AccountRow | null; onClose: () => void }>) {
  const { t, lang } = useLang();
  // #530: sensitive fields read as dots while the device hides them
  const { fmtSensitive, hideSensitive } = useDisplayMoney();
  const { store, repo } = useData();
  // #505: the account's own space decides — a manual row of a space this identity only reads, or a feed someone else owns
  const canEdit = useCanEdit(account?.spaceId);
  const [seedId, setSeedId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [balance, setBalance] = useState('');
  const [negative, setNegative] = useState(false);
  const [logo, setLogo] = useState<string | undefined>(undefined);
  const [logoOpen, setLogoOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [iban, setIban] = useState('');
  const [original, setOriginal] = useState('');
  const [apr, setApr] = useState('');
  const [payment, setPayment] = useState('');
  const [payDay, setPayDay] = useState('');
  const [payEvery, setPayEvery] = useState<RecurringEvery>('month');
  const [payEveryN, setPayEveryN] = useState(1);
  const [payCustom, setPayCustom] = useState(false);
  const [noPlan, setNoPlan] = useState(false);
  const [note, setNote] = useState('');
  const [track, setTrack] = useState(false);
  const [stress, setStress] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [currency, setCurrency] = useState('');
  const [confirmCurrency, setConfirmCurrency] = useState(false);

  // seed during render keyed on the account id, no effect: a late flush could clobber typing right after open
  if (account && account.id !== seedId) {
    setSeedId(account.id);
    const seed = seedFrom(account, lang);
    setName(seed.name);
    setBalance(seed.balance);
    setNegative(seed.negative);
    setLogo(seed.logo);
    setIban(seed.iban);
    setOriginal(seed.original);
    setApr(seed.apr);
    setPayment(seed.payment);
    setPayDay(seed.payDay);
    setPayEvery(seed.payEvery);
    setPayEveryN(seed.payEveryN);
    setPayCustom(seed.payCustom);
    setNoPlan(seed.noPlan);
    setNote(seed.note);
    setTrack(seed.track);
    setStress(seed.stress);
    setCurrency('');
    setAttempted(false);
  }
  if (!account && seedId !== null) setSeedId(null);

  const manual = account?.source === 'manual';
  const liability = !!account && isLiability(account.type);
  const noPlanOffered = !!account && offersNoPlan(account.type);
  const whenever = noPlanOffered && noPlan;
  const naming = currencyChange(account, currency);
  const named = naming.currency;
  // #269: the note below the field names the adjustment side effect before saving
  const adjustDelta = account && manual ? balanceDelta(account, balance, negative, lang) : null;
  const newest = useQuery(store, async () => (account ? newestTxDate(store, account.id) : undefined), [account?.id]);

  // an untouched sheet closes freely, an edited one asks; the logo saves on pick and stays out of the comparison
  const seedNow = account ? seedFrom(account, lang) : null;
  const dirty =
    !!seedNow &&
    editedVsSeed(
      seedNow,
      { name, balance, negative, iban, original, apr, payment, payDay, payEvery, payEveryN, note, track, stress, noPlan: whenever, named },
      manual,
      liability,
    );

  const storyChanges = (currency: string): Partial<AccountRow> => {
    const originalCents = fieldCents(original, currency, lang);
    const aprNumber = parseDecimal(apr) ?? Number.NaN;
    return {
      ...(manual ? { iban: orClear(iban.trim() || undefined) as never } : {}),
      originalCents: orClear(originalCents && originalCents > 0 ? originalCents : undefined) as never,
      // 0% is a real answer; only the EMPTY field means "remind me"
      interestPctYear: orClear(Number.isFinite(aprNumber) && aprNumber >= 0 ? aprNumber : undefined) as never,
      ...paymentPlanChanges({ whenever, payment, every: payEvery, everyN: payEveryN, day: payDay, currency, lang }),
      note: orClear(note.trim() || undefined) as never,
      trackAsDebt: track ? 1 : 0,
      debtStress: orClear(stress >= 1 && stress <= 5 ? (stress as 1 | 2 | 3 | 4 | 5) : undefined) as never,
    };
  };

  const unread = unreadFields({ manual, liability, whenever, attempted, balance, original, apr, payment, currency: account?.currency ?? 'EUR', lang });

  const save = async (sure = false) => {
    if (!account || !name.trim()) return;
    if (unread.any) {
      setAttempted(true);
      return;
    }
    // a currency is named for good: it is asked once more before it is written
    if (asksFirst(named, sure)) {
      setConfirmCurrency(true);
      return;
    }
    setConfirmCurrency(false);
    // the amounts saved with a currency named just now are in that currency
    const money = named ?? account.currency;
    const changes: Partial<AccountRow> = { name: name.trim(), ...naming };
    const story = liability ? storyChanges(money) : {};
    // a hand-kept balance is its opening plus its rows: a typed balance is reached by an adjustment row, nothing else
    const delta = manual ? balanceDelta(account, balance, negative, lang) : null;
    setSaveFailed(false);
    try {
      // the account's own changes and the adjustment row stand or fall together
      await repo.atomic(async (tx) => {
        if (delta !== null) {
          await tx.upsert('transaction', account.spaceId, tx.newId(), {
            accountId: account.id,
            date: manualBalanceDate(),
            amountCents: delta,
            currency: money,
            merchant: t('cat.balanceAdjustment'),
            adjustment: 1,
            catId: 'balanceAdjustment',
            needsReview: 0,
          });
        }
        await tx.upsert('account', account.spaceId, account.id, { ...changes, ...story });
      });
    } catch {
      setSaveFailed(true);
      return;
    }
    if (named) void nameRowCurrencies(store, repo);
    // #509: an original amount that now matches a loan nobody paid on lifts its date too
    if (liability && manual) void settlePristineLoan(store, repo, account.id);
    void logActivity(store, repo, account.spaceId, 'accountEdit', name.trim());
    if (delta !== null) {
      void logActivity(store, repo, account.spaceId, 'balanceAdjust', name.trim(), {
        fromCents: account.balanceCents,
        amountCents: account.balanceCents + delta,
      });
    }
    onClose();
  };

  const remove = () => {
    if (!account) return;
    // #544: the rows that named it as their counterparty let go with it
    void removeManualAccount(store, repo, account);
    void logActivity(store, repo, account.spaceId, 'accountRemove', account.name);
    setConfirmRemove(false);
    onClose();
  };

  return (
    <>
      <Sheet open={!!account} onOpenChange={(open) => !open && onClose()} title={t('acct.editAccount')} size={liability ? 'long' : 'form'} dirty={dirty}>
        <div className="flex flex-col gap-3 pt-1">
          <div className="m-cap px-1">{t('acct.sectionBasics')}</div>
          <label className="text-[12px] text-ink-3">
            {t('acct.accountName')}
            <input
              data-testid="acctedit-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none"
            />
          </label>
          <button
            data-testid="acctedit-change-icon"
            onClick={() => setLogoOpen(true)}
            className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[15px] text-ink"
          >
            {logo ? (
              <Picture src={logo} className="h-6 w-6 rounded object-contain" />
            ) : (
              <Icon name={typeIconOf(account)} size={20} color="var(--m-ink-3)" />
            )}
            <span className="flex-1">{t('acct.changeIcon')}</span>
            <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
          </button>
          {account && (
            <>
              <AccountTypeRow account={account} />
              <CurrencyChooser account={account} value={currency} onPick={setCurrency} disabled={!canEdit} />
            </>
          )}
          {manual && (
            <>
              <div className="m-cap px-1 pt-1">{t('acct.sectionBalance')}</div>
              <div className="flex items-start gap-2">
                {/* #327: halves own their corners so the inset focus ring follows the group's rounding */}
                <div className="flex h-12 overflow-hidden rounded-input border border-line">
                  <button
                    data-testid="acctedit-neg"
                    onClick={() => setNegative(true)}
                    className={`m-tap rounded-l-input border-none px-3 text-[13px] font-medium ${negative ? 'bg-negative-soft text-negative' : 'bg-surface text-ink-3'}`}
                  >
                    −
                  </button>
                  <button
                    data-testid="acctedit-pos"
                    onClick={() => setNegative(false)}
                    className={`m-tap rounded-r-input border-none px-3 text-[13px] font-medium ${negative ? 'bg-surface text-ink-3' : 'bg-accent-soft text-accent-deep'}`}
                  >
                    +
                  </button>
                </div>
                <AmountInput
                  testId="acctedit-balance"
                  entry="plain"
                  currency={named ?? account?.currency ?? 'EUR'}
                  label={t('acct.balanceNow')}
                  invalid={unread.marked.balance}
                  value={balance}
                  onValue={setBalance}
                  masked={hideSensitive}
                  autoComplete="off"
                  placeholder={t('acct.balanceNow')}
                  wrapClassName="min-w-0 flex-1"
                  className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(unread.marked.balance)}`}
                />
              </div>
              {account && adjustDelta !== null && (
                <p className="px-1 text-[11px] leading-snug text-warning" data-testid="acctedit-adjust-note">
                  {t('acct.adjustNote', { delta: fmtSensitive(adjustDelta, account.currency, { sign: true, asRecorded: true }) })}
                </p>
              )}
              {account?.balanceAsOf && (
                <p className="px-1 text-[11px] leading-snug text-ink-3" data-testid="acctedit-balance-asof">
                  {t('acct.balanceAsOf', { date: fmtDay(account.balanceAsOf, lang) })}
                </p>
              )}
            </>
          )}
          {liability && (
            <>
              <div className="m-cap px-1 pt-1">{t('debts.loanDetails')}</div>
              {account?.bankTerms && (
                <p className="px-1 text-[11px] leading-snug text-ink-3" data-testid="acctedit-bank-terms">{t('acct.bankTerms')}</p>
              )}
              {manual && (
                <input
                  data-testid="acctedit-iban"
                  value={iban}
                  onChange={(e) => setIban(e.target.value)}
                  placeholder={t('debts.iban')}
                  className="h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[13px] text-ink outline-none placeholder:text-ink-3"
                />
              )}
              <div className="flex gap-2">
                <label className="min-w-0 flex-1 text-[12px] text-ink-3">
                  {t('debts.original')}
                  <AmountInput
                    testId="acctedit-original"
                    entry="decimal"
                    currency={named ?? account?.currency ?? 'EUR'}
                    label={t('debts.original')}
                    invalid={unread.marked.original}
                    masked={hideSensitive}
                    autoComplete="off"
                    value={original}
                    onValue={setOriginal}
                    placeholder={amountPlaceholder(account?.currency ?? 'EUR', lang)}
                    wrapClassName="mt-1"
                    className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(unread.marked.original)}`}
                  />
                </label>
                <label className="min-w-0 flex-1 text-[12px] text-ink-3">
                  {t('debts.apr')}
                  <DecimalInput
                    data-testid="acctedit-apr"
                    aria-invalid={unread.marked.apr}
                    value={apr}
                    onValue={setApr}
                    placeholder={decimalPlaceholder(1, lang)}
                    className={`mt-1 h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(unread.marked.apr)}`}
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
                      testId="acctedit-payment"
                      entry="decimal"
                      currency={named ?? account?.currency ?? 'EUR'}
                      label={t('debts.payment')}
                      invalid={unread.marked.payment}
                      value={payment}
                      onValue={setPayment}
                      placeholder={amountPlaceholder(account?.currency ?? 'EUR', lang)}
                      wrapClassName="mt-1"
                      className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(unread.marked.payment)}`}
                    />
                  </label>
                }
                dueDay={payDay}
                onDueDay={setPayDay}
                testIdPrefix="acctedit"
              />
              {/* #413: how much the debt weighs on the person — the planner's tsunami order pays the heaviest first */}
              <div className="text-[12px] text-ink-3">
                {t('debtplan.stress')}
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((level) => (
                    <Chip key={level} selected={stress === level} onClick={() => setStress(stress === level ? 0 : level)} testId={`acctedit-stress-${level}`} className="px-2.5">
                      {stressLabel(t, level)}
                    </Chip>
                  ))}
                </div>
              </div>
              <textarea
                data-testid="acctedit-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t('debts.note')}
                rows={2}
                className="w-full resize-none rounded-input border border-line bg-surface px-4 py-2.5 text-[14px] text-ink outline-none placeholder:text-ink-3"
              />
              {/* a loan/mortgage is a debt by nature, a credit card only when the user says so */}
              <label className="flex items-center justify-between rounded-input border border-line bg-surface px-4 py-3 text-[14px] text-ink">
                <span>{t('debts.trackAsDebt')}</span>
                <input
                  data-testid="acctedit-track-debt"
                  type="checkbox"
                  checked={track}
                  onChange={(e) => setTrack(e.target.checked)}
                  className="h-5 w-5 accent-[var(--m-accent)]"
                />
              </label>
            </>
          )}
          {account && (
            <>
              <div className="m-cap px-1 pt-1">{t('acct.sectionAbout')}</div>
              <div className="overflow-hidden rounded-card border border-line bg-surface">
                <div className="flex items-center justify-between gap-3 border-b border-line-2 px-4 py-3 text-[13px] last:border-0" data-testid="acctedit-source">
                  <span className="text-ink-3">{t('acct.source')}</span>
                  <span className="text-ink-2">{t(sourceKeyFor(account), sourceParamsFor(account))}</span>
                </div>
                {account.dataThroughDate && (
                  <div className="flex items-center justify-between gap-3 border-b border-line-2 px-4 py-3 text-[13px] last:border-0" data-testid="acctedit-datathrough">
                    <span className="text-ink-3">{t('acct.dataThroughLabel')}</span>
                    <span className="font-mono text-[12px] text-ink">{account.dataThroughDate}</span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-3 border-b border-line-2 px-4 py-3 text-[13px] last:border-0" data-testid="acctedit-newest-tx">
                  <span className="text-ink-3">{t('acct.newestTx')}</span>
                  <span className="font-mono text-[12px] text-ink">{newest ?? '—'}</span>
                </div>
                <UncoveredRow account={account} onClose={onClose} />
              </div>
            </>
          )}
          <ReadOnlyNote spaceId={account?.spaceId} testId="acctedit-readonly-note" />
          <FormBlockerNote show={unread.marked.any} text={t('form.needFields')} testId="acctedit-save-blocker" />
          {saveFailed && (
            <p className="px-1 text-[12px] leading-snug text-negative" role="alert" data-testid="acctedit-save-failed">
              {t('acct.saveFailed')}
            </p>
          )}
          <Button data-testid="acctedit-save" onClick={() => void save()} disabled={!name.trim() || !canEdit}>
            {t('action.save')}
          </Button>
          {/* #221: default accounts are the space's fixtures, no delete; #348: the cash wallet is deletable */}
          {canEdit && deletableAccount(manual, account?.defaultFor) && (
            <Button variant="danger" data-testid="acctedit-delete" onClick={() => setConfirmRemove(true)}>
              {t('action.delete')}
            </Button>
          )}
        </div>
      </Sheet>
      <BrandIconPicker
        open={logoOpen}
        onOpenChange={setLogoOpen}
        initialQuery={account?.name ?? ''}
        onPick={({ logo: picked }) => {
          if (account) {
            void repo.upsert('account', account.spaceId, account.id, { logo: picked ?? (null as never) });
            void logActivity(store, repo, account.spaceId, 'accountEdit', account.name);
            setLogo(picked ?? undefined);
          }
          setLogoOpen(false);
        }}
      />
      <DangerConfirmSheet
        open={confirmCurrency}
        onOpenChange={setConfirmCurrency}
        title={t('acct.currencyConfirmTitle', { currency: named ?? '' })}
        body={t('acct.currencyConfirmBody')}
        onConfirm={() => void save(true)}
        testId="acctedit-currency-confirm"
        cooldown={0}
      />
      <DangerConfirmSheet
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t('acct.deleteConfirmTitle')}
        body={t('acct.deleteManualBody')}
        onConfirm={remove}
        testId="acctedit-remove"
      />
    </>
  );
}
