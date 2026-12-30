import { useEffect, useRef, useState } from 'react';
import { v7 as uuidv7 } from 'uuid';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { useData } from '@/app/data';
import { refreshRates, useRateBook } from '@/application/fxBook';
import { localToday } from '@/application/recurring';
import type { SplitEntry, SplitEntryDraft, SplitMember, SplitShareMode, SplitsApi } from '@/application/splitsApi';
import { CURRENCIES } from '@/domain/countries';
import { convert } from '@/domain/fx';
import { downscaleImage } from '@/lib/image';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { amountPlaceholder, centsToInput, decimalToInput, fieldCents, fmtCents, parsePct } from '@/lib/money';
import { AmountInput } from '@/ui/AmountInput';
import { SplitAmountField } from '@/ui/SplitAmountField';
import { Button } from '@/ui/Button';
import { TickInput } from '@/ui/ChoiceMark';
import { FormBlockerNote } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Chip } from '@/ui/primitives';
import { ScrollRow } from '@/ui/ScrollRow';
import { ChangeNote, useServerChange } from '@/ui/serverChange';
import { Sheet } from '@/ui/Sheet';
import { entryStands, memberName } from './splitsCore';

const INPUT = 'h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3';
const MODES: readonly SplitShareMode[] = ['equal', 'exact', 'percent'];
const parseShare = (text: string): number => Math.max(0, parsePct(text));
const pctText = (pct: number | null | undefined, lang: Lang): string => (pct == null ? '' : decimalToInput(pct, lang));

export interface EntrySeed {
  description: string;
  amountCents: number;
  date: string;
  currency: string;
  sourceTxId: string;
  sourceSpaceId: string;
}

interface Draft {
  description: string;
  /** what counts, in the split's currency */
  amount: string;
  date: string;
  paidBy: string;
  mode: SplitShareMode;
  included: ReadonlySet<string>;
  values: Readonly<Record<string, string>>;
  foreign: { currency: string; amount: string } | null;
  /** what was paid elsewhere, and when, that the amount stands for: a stored entry's own, so opening it converts nothing */
  countedFor: string | null;
  /** undefined = as it was; a picture = new; '' = taken off */
  receipt: string | undefined;
}

const paidElsewhere = (currency: string, cents: number, date: string) => `${currency} ${cents} ${date}`;

function startDraft(entry: SplitEntry | undefined, seed: EntrySeed | undefined, members: readonly SplitMember[], currency: string, lang: Lang): Draft {
  const me = members.find((member) => member.isMe)?.userId ?? members[0]?.userId ?? '';
  const everyone = new Set(members.map((member) => member.userId));
  if (entry) {
    const exact = entry.shareMode === 'exact';
    return {
      description: entry.description,
      amount: centsToInput(entry.amountCents, currency, lang),
      date: entry.date,
      paidBy: entry.paidByUserId,
      mode: entry.shareMode,
      included: new Set(entry.shares.map((share) => share.userId)),
      values: Object.fromEntries(entry.shares.map((share) => [share.userId, exact ? centsToInput(share.cents, currency, lang) : pctText(share.pct, lang)])),
      foreign: entry.originalCurrency && entry.originalCents ? { currency: entry.originalCurrency, amount: centsToInput(entry.originalCents, entry.originalCurrency, lang) } : null,
      countedFor: entry.originalCurrency && entry.originalCents ? paidElsewhere(entry.originalCurrency, entry.originalCents, entry.date) : null,
      receipt: undefined,
    };
  }
  const foreign = seed && seed.currency !== currency ? { currency: seed.currency, amount: centsToInput(seed.amountCents, seed.currency, lang) } : null;
  return {
    description: seed?.description ?? '',
    amount: seed && !foreign ? centsToInput(seed.amountCents, currency, lang) : '',
    date: seed?.date ?? localToday(),
    paidBy: me,
    mode: 'equal',
    included: everyone,
    values: {},
    foreign,
    countedFor: null,
    receipt: undefined,
  };
}

function sharesOf(draft: Draft, cents: number, members: readonly SplitMember[], currency: string, lang: Lang): { shares: SplitEntryDraft['shares']; left: number; unit: 'cents' | 'pct' | null } {
  if (draft.mode === 'equal') {
    return { shares: members.filter((member) => draft.included.has(member.userId)).map((member) => ({ userId: member.userId })), left: 0, unit: null };
  }
  if (draft.mode === 'exact') {
    const shares = members.map((member) => ({ userId: member.userId, cents: fieldCents(draft.values[member.userId] ?? '', currency, lang) ?? 0 })).filter((share) => share.cents > 0);
    return { shares, left: cents - shares.reduce((sum, share) => sum + share.cents, 0), unit: 'cents' };
  }
  const shares = members.map((member) => ({ userId: member.userId, pct: parseShare(draft.values[member.userId] ?? '') })).filter((share) => share.pct > 0);
  return { shares, left: Math.round((100 - shares.reduce((sum, share) => sum + share.pct, 0)) * 100) / 100, unit: 'pct' };
}

function SharesEditor({
  draft,
  cents,
  members,
  currency,
  left,
  unit,
  onChange,
}: Readonly<{
  draft: Draft;
  cents: number;
  members: readonly SplitMember[];
  currency: string;
  left: number;
  unit: 'cents' | 'pct' | null;
  onChange: (patch: Partial<Draft>) => void;
}>) {
  const { t, lang } = useLang();
  const each = draft.included.size > 0 ? Math.floor(cents / draft.included.size) : 0;
  const toggle = (userId: string) => {
    const next = new Set(draft.included);
    if (!next.delete(userId)) next.add(userId);
    onChange({ included: next });
  };
  const leftover = () => {
    if (unit === null || left === 0) return null;
    const amount = unit === 'cents' ? fmtCents(Math.abs(left), currency, lang) : `${String(Math.abs(left)).replace('.', ',')}%`;
    return (
      <p className={`px-1 text-[12px] ${left > 0 ? 'text-warning' : 'text-negative'}`} data-testid="splitentry-left">
        {t(left > 0 ? 'splits.entry.remaining' : 'splits.entry.over', { amount })}
      </p>
    );
  };
  return (
    <div data-testid="splitentry-shares">
      <div className="mb-1 px-1 text-[12px] text-ink-3">{t('splits.entry.sharedBy')}</div>
      <div className="mb-2 flex gap-1.5">
        {MODES.map((mode) => (
          <Chip key={mode} selected={draft.mode === mode} onClick={() => onChange({ mode, values: {} })} testId={`splitentry-mode-${mode}`}>
            {t(`splits.mode.${mode}`)}
          </Chip>
        ))}
      </div>
      <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3">
        {members.map((member) => (
          <label key={member.userId} className="flex items-center gap-3 py-2 text-[14px] text-ink">
            {draft.mode === 'equal' && (
              <TickInput
                data-testid={`splitentry-share-${member.userId}`}
                checked={draft.included.has(member.userId)}
                onChange={() => toggle(member.userId)}
              />
            )}
            <span className="min-w-0 flex-1 truncate">{memberName(member, t)}</span>
            {draft.mode === 'equal' ? (
              <span className="m-num text-[13px] text-ink-3">{draft.included.has(member.userId) ? fmtCents(each, currency, lang) : ''}</span>
            ) : (
              <SplitAmountField
                testId={`splitentry-value-${member.userId}`}
                pct={draft.mode === 'percent'}
                currency={currency}
                label={memberName(member, t)}
                placeholder={draft.mode === 'percent' ? '%' : amountPlaceholder(currency, lang)}
                value={draft.values[member.userId] ?? ''}
                onValue={(text) => onChange({ values: { ...draft.values, [member.userId]: text } })}
              />
            )}
          </label>
        ))}
      </div>
      {leftover()}
    </div>
  );
}

function ForeignAmount({
  draft,
  currency,
  invalid,
  onChange,
}: Readonly<{ draft: Draft; currency: string; invalid: boolean; onChange: (patch: Partial<Draft>) => void }>) {
  const { t, lang } = useLang();
  const { store } = useData();
  const book = useRateBook();
  const foreign = draft.foreign;
  const original = foreign ? fieldCents(foreign.amount, foreign.currency, lang) : null;
  const foreignCurrency = foreign?.currency;

  const paid = foreignCurrency && original ? paidElsewhere(foreignCurrency, original, draft.date) : null;
  const wantsRate = !!foreignCurrency && !!original && paid !== draft.countedFor;

  // the day's reference rate fills in what it counts as; typing over it afterwards stands until the original changes
  useEffect(() => {
    if (wantsRate && foreignCurrency) void refreshRates(store, { from: draft.date, currencies: [foreignCurrency, currency] }).catch(() => undefined);
  }, [wantsRate, foreignCurrency, currency, draft.date, store]);
  useEffect(() => {
    if (!wantsRate || !foreignCurrency || !original) return;
    const counted = convert({ cents: original, currency: foreignCurrency }, currency, draft.date, book);
    if (counted.kind === 'estimated') onChange({ amount: centsToInput(counted.cents, currency, lang), countedFor: paid });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsRate, foreignCurrency, original, draft.date, currency, book]);

  const others = CURRENCIES.filter((code) => code !== currency);
  return (
    <div data-testid="splitentry-foreign">
      <label className="flex items-center gap-2 px-1 text-[13px] text-ink-2">
        <input
          type="checkbox"
          data-testid="splitentry-foreign-toggle"
          checked={foreign !== null}
          onChange={() => onChange({ foreign: foreign ? null : { currency: others[0], amount: '' }, countedFor: null })}
          className="h-5 w-5 accent-[var(--m-accent-deep)]"
        />
        {t('splits.entry.foreign')}
      </label>
      {foreign && (
        <div className="mt-2 flex flex-col gap-2">
          <ScrollRow testId="splitentry-foreign-currencies">
            {(others.includes(foreign.currency) ? others : [foreign.currency, ...others]).map((code) => (
              <Chip key={code} selected={foreign.currency === code} onClick={() => onChange({ foreign: { ...foreign, currency: code } })} testId={`splitentry-foreign-${code}`}>
                {code}
              </Chip>
            ))}
          </ScrollRow>
          <AmountInput
            testId="splitentry-foreign-amount"
            entry="decimal"
            currency={foreign.currency}
            label={t('splits.entry.amount')}
            invalid={invalid}
            placeholder={t('splits.entry.foreignAmount', { currency: foreign.currency })}
            value={foreign.amount}
            onValue={(text) => onChange({ foreign: { ...foreign, amount: text } })}
            className={`${INPUT} m-num`}
          />
          <p className="px-1 text-[11px] leading-snug text-ink-3">{t('splits.entry.rateNote')}</p>
        </div>
      )}
    </div>
  );
}

function ReceiptField({
  api,
  splitId,
  entry,
  receipt,
  editable,
  onChange,
}: Readonly<{ api: SplitsApi; splitId: string; entry: SplitEntry | undefined; receipt: string | undefined; editable: boolean; onChange: (receipt: string) => void }>) {
  const { t } = useLang();
  const fileRef = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState<string | null>(null);
  const present = receipt === undefined ? entry?.hasReceipt === true : receipt !== '';
  const view = async () => {
    const image = receipt || (entry ? await api.receipt(splitId, entry.id) : null);
    setShown(image ?? null);
  };
  const picked = async (file: File | undefined) => {
    if (file) onChange(await downscaleImage(file, 2048, 0.8));
  };
  return (
    <div className="flex flex-col gap-2" data-testid="splitentry-receipt">
      <input ref={fileRef} type="file" accept="image/*" className="hidden" data-testid="splitentry-receipt-file" onChange={(e) => void picked(e.target.files?.[0])} />
      {present ? (
        <div className="flex items-center gap-3 px-1 text-[13px]">
          <Icon name="receipt-text-outline" size={18} color="var(--m-ink-3)" />
          <button data-testid="splitentry-receipt-view" onClick={() => void view()} className="m-tap border-none bg-transparent p-0 font-medium text-accent-deep">
            {t('splits.entry.receiptView')}
          </button>
          {editable && (
            <button data-testid="splitentry-receipt-remove" onClick={() => onChange('')} className="m-tap ml-auto border-none bg-transparent p-0 text-ink-3">
              {t('splits.entry.receiptRemove')}
            </button>
          )}
        </div>
      ) : (
        editable && (
          <Button variant="outline" data-testid="splitentry-receipt-add" onClick={() => fileRef.current?.click()}>
            {t('splits.entry.receiptAdd')}
          </Button>
        )
      )}
      {shown && <img src={shown} alt={t('receipt.title')} className="w-full rounded-card" data-testid="splitentry-receipt-image" />}
    </div>
  );
}

// #538: the payer need not share; whoever may not change an entry (author, payer, owner;
// nobody once settled) reads it without Save
export function SplitEntrySheet({
  api,
  splitId,
  currency,
  members,
  open,
  onOpenChange,
  entry,
  seed,
  onSaved,
}: Readonly<{
  api: SplitsApi;
  splitId: string;
  currency: string;
  members: readonly SplitMember[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the expense looked at or changed; absent = a new one */
  entry?: SplitEntry;
  seed?: EntrySeed;
  onSaved: (draft: SplitEntryDraft, removed: boolean) => void;
}>) {
  const { t, lang } = useLang();
  const [draft, setDraft] = useState<Draft>(() => startDraft(entry, seed, members, currency, lang));
  const [attempted, setAttempted] = useState(false);
  const change = useServerChange();
  const [confirmDelete, setConfirmDelete] = useState(false);
  // one id per draft: the server knows an entry by it, so a save tried again after a lost answer is the same entry
  const newId = useRef(uuidv7());

  useEffect(() => {
    if (!open) return;
    newId.current = uuidv7();
    setDraft(startDraft(entry, seed, members, currency, lang));
    setAttempted(false);
    change.clear();
    setConfirmDelete(false);
    // deliberately only on open: the sheet owns its fields while open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.id, seed?.sourceTxId]);

  const editable = !entry || entry.canEdit;
  const patch = (change: Partial<Draft>) => setDraft((prev) => ({ ...prev, ...change }));
  const cents = fieldCents(draft.amount, currency, lang) ?? 0;
  const { shares, left, unit } = sharesOf(draft, cents, members, currency, lang);
  const blockers = {
    name: !draft.description.trim(),
    amount: cents <= 0,
    sharers: shares.length === 0,
    division: left !== 0,
    foreign: draft.foreign !== null && !(fieldCents(draft.foreign.amount, draft.foreign.currency, lang) ?? 0),
  };
  const blocked = Object.values(blockers).some(Boolean);

  const save = async () => {
    if (blocked) {
      setAttempted(true);
      return;
    }
    const body: SplitEntryDraft = {
      id: entry?.id ?? newId.current,
      kind: 'expense',
      paidByUserId: draft.paidBy,
      description: draft.description.trim(),
      amountCents: cents,
      date: draft.date,
      shareMode: draft.mode,
      shares,
      originalCurrency: draft.foreign?.currency ?? null,
      originalCents: draft.foreign ? fieldCents(draft.foreign.amount, draft.foreign.currency, lang) : null,
      ...(draft.receipt === undefined ? {} : { receipt: draft.receipt }),
      sourceTxId: seed?.sourceTxId ?? entry?.sourceTxId ?? null,
      sourceSpaceId: seed?.sourceSpaceId ?? entry?.sourceSpaceId ?? null,
    };
    await change.run({
      intent: `save:${body.id}`,
      send: () => (entry ? api.changeEntry(splitId, body) : api.addEntry(splitId, body)),
      // the server knows an entry by its id: a change of one is harmless to send twice
      stands: entry ? undefined : () => entryStands(api, splitId, body.id),
      landed: () => {
        onOpenChange(false);
        onSaved(body, false);
      },
    });
  };

  const remove = async () => {
    if (!entry) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    await change.run({
      intent: `delete:${entry.id}`,
      send: () => api.deleteEntry(splitId, entry.id),
      landed: () => {
        onOpenChange(false);
        onSaved({ id: entry.id, kind: 'expense', paidByUserId: entry.paidByUserId, description: entry.description, amountCents: entry.amountCents, date: entry.date, shareMode: entry.shareMode, shares: [], sourceTxId: entry.sourceTxId, sourceSpaceId: entry.sourceSpaceId }, true);
      },
    });
  };

  const day = new Date(`${draft.date}T12:00:00`).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'long', year: 'numeric' });
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t(entry ? 'splits.entry.edit' : 'splits.addEntry')} size="full">
      <fieldset disabled={!editable} className="m-0 flex min-w-0 flex-col gap-3 border-none p-0 pt-1" data-testid="splitentry-form" data-readonly={editable ? undefined : 'true'}>
        {!editable && (
          <p className="px-1 text-[12px] leading-snug text-ink-3" data-testid="splitentry-readonly">
            {t('splits.entry.readonly')}
          </p>
        )}
        {(seed ?? entry?.sourceTxId) && (
          <p className="flex items-center gap-1.5 px-1 text-[12px] text-ink-3" data-testid="splitentry-from-tx">
            <Icon name="link-variant" size={14} />
            {t('splits.entry.fromTx')}
          </p>
        )}
        <input data-testid="split-entry-desc" value={draft.description} maxLength={120} onChange={(e) => patch({ description: e.target.value })} placeholder={t('splits.descPlaceholder')} className={INPUT} />
        <FormBlockerNote show={attempted && blockers.name} text={t('form.needName')} testId="splitentry-name-blocker" />

        <ForeignAmount draft={draft} currency={currency} invalid={attempted && blockers.foreign} onChange={patch} />
        <FormBlockerNote
          show={attempted && blockers.foreign}
          text={amountSays(t, draft.foreign && amountProblem(draft.foreign.amount, { currency: draft.foreign.currency, lang }))}
          testId="splitentry-foreign-blocker" />

        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-[12px] text-ink-3">
            {t(draft.foreign ? 'splits.entry.counts' : 'splits.entry.amount')}
            <AmountInput
              testId="split-entry-amount"
              entry="decimal"
              currency={currency}
              label={t(draft.foreign ? 'splits.entry.counts' : 'splits.entry.amount')}
              invalid={attempted && blockers.amount}
              placeholder={amountPlaceholder(currency, lang)}
              value={draft.amount}
              onValue={(text) => patch({ amount: text })}
              wrapClassName="mt-1"
              className={`${INPUT} m-num`}
            />
          </label>
          <label className="min-w-0 flex-1 text-[12px] text-ink-3">
            {t('splits.entry.date')}
            <input data-testid="split-entry-date" type="date" value={draft.date} onChange={(e) => patch({ date: e.target.value || draft.date })} className={`${INPUT} mt-1 appearance-none`} />
          </label>
        </div>
        <FormBlockerNote show={attempted && blockers.amount} text={amountSays(t, amountProblem(draft.amount, { currency, lang }))} testId="splitentry-amount-blocker" />
        {!editable && <p className="px-1 text-[12px] text-ink-3">{day}</p>}

        <div>
          <div className="mb-1 px-1 text-[12px] text-ink-3">{t('splits.whoPaid')}</div>
          <ScrollRow testId="splitentry-payers">
            {members.map((member) => (
              <Chip key={member.userId} selected={draft.paidBy === member.userId} onClick={() => patch({ paidBy: member.userId })} testId={`split-payer-${member.userId}`}>
                {memberName(member, t)}
              </Chip>
            ))}
          </ScrollRow>
        </div>

        <SharesEditor draft={draft} cents={cents} members={members} currency={currency} left={left} unit={unit} onChange={patch} />
        <FormBlockerNote show={attempted && blockers.sharers} text={t('splits.entry.needSharers')} testId="splitentry-sharers-blocker" />

        <ReceiptField api={api} splitId={splitId} entry={entry} receipt={draft.receipt} editable={editable} onChange={(receipt) => patch({ receipt })} />

        <ChangeNote said={change.said} testId="splitentry-failed" />
        {editable && (
          <Button data-testid="split-entry-save" disabled={change.busy} onClick={() => void save()}>
            {t('action.save')}
          </Button>
        )}
        {editable && entry && (
          <Button variant="danger" data-testid="split-entry-delete" disabled={change.busy} onClick={() => void remove()}>
            {t(confirmDelete ? 'splits.entry.deleteConfirm' : 'splits.entry.delete')}
          </Button>
        )}
      </fieldset>
    </Sheet>
  );
}
