import { useState } from 'react';
import { useLang } from '@/i18n';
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
import { amountPlaceholder, decimalPlaceholder } from '@/lib/money';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import type { AccountRow } from '@/db/types';
import { BrandIconPicker } from '@/features/recurring/BrandIconPicker';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { sourceKeyFor, sourceParamsFor } from './AttachSheet';
import { AccountTypeRow } from './AccountTypeRow';
import { accountChanges, accountForm, accountNow, balanceDelta, currencyChange, hasEdits, typedEdits, unreadFields } from './accountForm';
import { isLiability, manualBalanceDate, typeDef } from './accountTypes';
import { LoanCadenceControl, offersNoPlan } from './LoanCadenceControl';
import { AmountInput } from '@/ui/AmountInput';
import { DecimalInput } from '@/ui/DecimalInput';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { useFormField, useFormFill } from '@/ui/formFill';
import { WriteFailedNote, useFormSave, useWriteFailure } from '@/ui/WriteFailedNote';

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

/** `account` is the live row: what another device changes while the sheet is open reaches the fields nobody touched */
export function EditAccountSheet({ account, onClose }: Readonly<{ account: AccountRow | null; onClose: () => void }>) {
  const { t, lang } = useLang();
  // #530: sensitive fields read as dots while the device hides them
  const { fmtSensitive, hideSensitive } = useDisplayMoney();
  const { store, repo } = useData();
  // #505: the account's own space decides — a manual row of a space this identity only reads, or a feed someone else owns
  const canEdit = useCanEdit(account?.spaceId);
  const stored = accountForm(account, lang);
  const form = useFormFill(account?.id ?? null);
  const [name, setName, nameTyped] = useFormField(form, stored.name);
  const [balance, setBalance, balanceTyped] = useFormField(form, stored.balance);
  const [iban, setIban, ibanTyped] = useFormField(form, stored.iban);
  const [original, setOriginal, originalTyped] = useFormField(form, stored.original);
  const [apr, setApr, aprTyped] = useFormField(form, stored.apr);
  const [payment, setPayment, paymentTyped] = useFormField(form, stored.payment);
  const [payDay, setPayDay, payDayTyped] = useFormField(form, stored.payDay);
  const [cadence, setCadence, cadenceTyped] = useFormField(form, stored.cadence);
  const [planless, setNoPlan, noPlanTyped] = useFormField(form, stored.noPlan);
  // a payment typed here is a plan, also when another device says "paid back whenever" meanwhile
  const typedPlan = paymentTyped && !noPlanTyped;
  const noPlan = planless && !typedPlan;
  const [note, setNote, noteTyped] = useFormField(form, stored.note);
  const [track, setTrack, trackTyped] = useFormField(form, stored.track);
  const [stress, setStress, stressTyped] = useFormField(form, stored.stress);
  const [currency, setCurrency] = useFormField(form, '');
  const [attempted, setAttempted] = useFormField(form, false);
  const { failed, save: saveForm } = useFormSave('account-edit', form.opening);
  const logoFailure = useWriteFailure('account-logo');
  const [logoOpen, setLogoOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const removal = useFormSave('account-remove', confirmRemove);
  const [confirmCurrency, setConfirmCurrency] = useState(false);
  const edits = typedEdits(
    { name, balance, iban, original, apr, payment, payDay, cadence, noPlan, note, track, stress },
    {
      name: nameTyped,
      balance: balanceTyped,
      iban: ibanTyped,
      original: originalTyped,
      apr: aprTyped,
      payment: paymentTyped,
      payDay: payDayTyped,
      cadence: cadenceTyped,
      noPlan: noPlanTyped || typedPlan,
      note: noteTyped,
      track: trackTyped,
      stress: stressTyped,
    },
  );

  const manual = account?.source === 'manual';
  const liability = !!account && isLiability(account.type);
  const noPlanOffered = !!account && offersNoPlan(account.type);
  const named = currencyChange(account, currency).currency;
  // the amounts typed beside a currency named just now are in that currency
  const money = named ?? account?.currency ?? 'EUR';
  // #269: the note below the field names the adjustment side effect before saving
  const adjustDelta = account ? balanceDelta(account, edits, money, lang) : null;
  const newest = useQuery(store, async () => (account ? newestTxDate(store, account.id) : undefined), [account?.id]);

  // an untouched sheet closes freely, an edited one asks; the logo saves on pick and is no part of it
  const chooseSign = (negative: boolean) => {
    if (negative !== balance.negative) setBalance((was) => ({ ...was, negative }));
  };
  const dirty = !!account && (named !== undefined || hasEdits(edits, stored));

  const unread = unreadFields(edits, noPlanOffered && noPlan, money, lang);
  const anyUnread = Object.values(unread).some(Boolean);
  const marked = (bad: boolean) => attempted && bad;

  // the account as it is stored now, so what another device changed while the sheet was open stands; its own changes and
  // the adjustment row stand or fall together
  const writeEdits = (shown: AccountRow) =>
    repo.atomic(async (tx) => {
      const now = await accountNow(tx.store, shown, edits, currency);
      const changes = accountChanges(now, edits, currency, lang);
      const rowCurrency = changes.currency ?? now.currency;
      // a hand-kept balance is its opening plus its rows: a typed balance is reached by an adjustment row, nothing else
      const delta = balanceDelta(now, edits, rowCurrency, lang);
      if (delta !== null) {
        await tx.upsert('transaction', now.spaceId, tx.newId(), {
          accountId: now.id,
          date: manualBalanceDate(),
          amountCents: delta,
          currency: rowCurrency,
          merchant: t('cat.balanceAdjustment'),
          adjustment: 1,
          catId: 'balanceAdjustment',
          needsReview: 0,
        });
      }
      const changed = Object.keys(changes).length > 0;
      if (changed) await tx.upsert('account', now.spaceId, now.id, changes);
      return { name: changes.name ?? now.name, wrote: changed || delta !== null, delta, fromCents: now.balanceCents };
    });

  const save = (sure = false) => {
    if (!account || !name.trim()) return;
    if (anyUnread) {
      setAttempted(true);
      return;
    }
    // a currency is named for good: it is asked once more before it is written
    if (asksFirst(named, sure)) {
      setConfirmCurrency(true);
      return;
    }
    setConfirmCurrency(false);
    void saveForm(async () => {
      const saved = await writeEdits(account);
      if (named) void nameRowCurrencies(store, repo);
      if (saved.wrote) {
        // #509: an original amount that now matches a loan nobody paid on lifts its date too
        if (liability && manual) void settlePristineLoan(store, repo, account.id);
        void logActivity(store, repo, account.spaceId, 'accountEdit', saved.name);
      }
      if (saved.delta !== null) {
        void logActivity(store, repo, account.spaceId, 'balanceAdjust', saved.name, {
          fromCents: saved.fromCents,
          amountCents: saved.fromCents + saved.delta,
        });
      }
    }, onClose);
  };

  const remove = () => {
    if (!account) return;
    void removal.save(
      async () => {
        // #544: the rows that named it as their counterparty let go with it
        await repo.atomic((set) => removeManualAccount(set.store, set, account));
        void logActivity(store, repo, account.spaceId, 'accountRemove', account.name);
      },
      () => {
        setConfirmRemove(false);
        onClose();
      },
    );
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
            {account?.logo ? (
              <Picture src={account.logo} className="h-6 w-6 rounded object-contain" />
            ) : (
              <Icon name={typeIconOf(account)} size={20} color="var(--m-ink-3)" />
            )}
            <span className="flex-1">{t('acct.changeIcon')}</span>
            <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
          </button>
          <WriteFailedNote show={logoFailure.failed} testId="acctedit-icon-failed" />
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
                    onClick={() => chooseSign(true)}
                    className={`m-tap rounded-l-input border-none px-3 text-[13px] font-medium ${balance.negative ? 'bg-negative-soft text-negative' : 'bg-surface text-ink-3'}`}
                  >
                    −
                  </button>
                  <button
                    data-testid="acctedit-pos"
                    onClick={() => chooseSign(false)}
                    className={`m-tap rounded-r-input border-none px-3 text-[13px] font-medium ${balance.negative ? 'bg-surface text-ink-3' : 'bg-accent-soft text-accent-deep'}`}
                  >
                    +
                  </button>
                </div>
                <AmountInput
                  testId="acctedit-balance"
                  entry="plain"
                  currency={money}
                  label={t('acct.balanceNow')}
                  invalid={marked(unread.balance)}
                  value={balance.text}
                  onValue={(text) => setBalance((was) => ({ ...was, text }))}
                  masked={hideSensitive}
                  autoComplete="off"
                  placeholder={t('acct.balanceNow')}
                  wrapClassName="min-w-0 flex-1"
                  className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(marked(unread.balance))}`}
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
                    currency={money}
                    label={t('debts.original')}
                    invalid={marked(unread.original)}
                    masked={hideSensitive}
                    autoComplete="off"
                    value={original}
                    onValue={setOriginal}
                    placeholder={amountPlaceholder(account?.currency ?? 'EUR', lang)}
                    wrapClassName="mt-1"
                    className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(marked(unread.original))}`}
                  />
                </label>
                <label className="min-w-0 flex-1 text-[12px] text-ink-3">
                  {t('debts.apr')}
                  <DecimalInput
                    data-testid="acctedit-apr"
                    aria-invalid={marked(unread.apr)}
                    value={apr}
                    onValue={setApr}
                    placeholder={decimalPlaceholder(1, lang)}
                    className={`mt-1 h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(marked(unread.apr))}`}
                  />
                </label>
              </div>
              {/* #377: the due day is asked after the rhythm (inside the control), like recurring */}
              <LoanCadenceControl
                value={cadence}
                custom={cadence.custom}
                onChange={(next, isCustom) => setCadence({ every: next.every, everyN: next.everyN, custom: isCustom })}
                offersFlexible={noPlanOffered}
                flexible={noPlan}
                onFlexible={setNoPlan}
                amount={
                  <label className="text-[12px] text-ink-3">
                    {t('debts.payment')}
                    <AmountInput
                      testId="acctedit-payment"
                      entry="decimal"
                      currency={money}
                      label={t('debts.payment')}
                      invalid={marked(unread.payment)}
                      value={payment}
                      onValue={setPayment}
                      placeholder={amountPlaceholder(account?.currency ?? 'EUR', lang)}
                      wrapClassName="mt-1"
                      className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(marked(unread.payment))}`}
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
          {/* an amount says under itself what is wrong with it; the percentage has no such line */}
          <FormBlockerNote show={marked(unread.apr)} text={t('form.needFields')} testId="acctedit-save-blocker" />
          <WriteFailedNote show={failed} testId="acctedit-save-failed" />
          <Button data-testid="acctedit-save" onClick={() => save()} disabled={!name.trim() || !canEdit}>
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
            void logoFailure.run(async () => {
              await repo.upsert('account', account.spaceId, account.id, { logo: picked ?? (null as never) });
              void logActivity(store, repo, account.spaceId, 'accountEdit', account.name);
            });
          }
          setLogoOpen(false);
        }}
      />
      <DangerConfirmSheet
        open={confirmCurrency}
        onOpenChange={setConfirmCurrency}
        title={t('acct.currencyConfirmTitle', { currency: named ?? '' })}
        body={t('acct.currencyConfirmBody')}
        onConfirm={() => save(true)}
        testId="acctedit-currency-confirm"
        cooldown={0}
      />
      <DangerConfirmSheet
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t('acct.deleteConfirmTitle')}
        body={t('acct.deleteManualBody')}
        error={removal.failed ? t('common.notSaved') : null}
        onConfirm={remove}
        testId="acctedit-remove"
      />
    </>
  );
}
