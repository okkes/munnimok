import { useEffect, useRef, useState } from 'react';
import { useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { centsToInput, decimalToInput, fieldCents, fmtCents, parsePct } from '@/lib/money';
import { REIMBURSED_ID, UNCATEGORIZED_ID, isMovementCat, specialCatType } from '@/domain/categories';
import { defaultFamilyFor } from '@/domain/defaultAccounts';
import { counterGoesWith, counterTypesFor, movementCatsForCounter, pickedCounterCat } from '@/domain/txType';
import { kindOf } from '@/domain/txKind';
import { pctLeft, resolveSplitsFor } from '@/domain/splits';
import { centsAsPcts } from '@/domain/txSlices';
import { useCounterAccounts } from '@/application/accounts';
import type { DefaultFamily } from '@/application/defaultAccounts';
import { catParts, useCategories } from '@/features/categories/useCategories';
import { CategoryPicker } from '@/features/categories/CategoryPicker';
import { CounterConflict } from './CounterConflict';
import { CounterpartySheet } from './TxKindSheet';
import type { AccountType, TxSplit, TxSplitCat, TxType } from '@/db/types';
import { Button } from '@/ui/Button';
import { FormBlockerNote } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { InfoHint } from '@/ui/InfoHint';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { SplitAmountField, amountsChoice } from '@/ui/SplitAmountField';

/** link fields are SINGLE-entry only (#228): the lone entry's counterparty goes out to the caller */
interface CatEntry {
  key: string;
  catId: string;
  amount: string; // user-facing text in the mode's units, EU decimals
  linkedAccountId?: string;
  transferPeerId?: string;
}

export interface CatsApplyEntry extends TxSplitCat {
  linkedAccountId?: string;
  transferPeerId?: string;
}

// the ATM pair's ask pins the cash wallet (#546); every ask lists only the account types its category can mean
// Transfer's ask is mandatory: dismissing rolls back, a bare transfer is unrepresentable
function counterAskFor(
  catId: string,
  ledger: AccountType | undefined,
  direction: 'debit' | 'credit',
): { defaultFamily?: DefaultFamily; counterTypes?: readonly AccountType[]; mandatory: boolean } | null {
  const family = specialCatType(catId);
  const counterTypes = counterTypesFor(catId, ledger, direction);
  // a card's own interest and fees have no other side to ask for
  if (!family || counterTypes?.length === 0) return null;
  return {
    defaultFamily: defaultFamilyFor(catId) ?? undefined,
    counterTypes,
    mandatory: family === 'transfer',
  };
}

const entryLink = (entry: Pick<CatEntry, 'linkedAccountId' | 'transferPeerId'>): Partial<CatsApplyEntry> => ({
  ...(entry.linkedAccountId ? { linkedAccountId: entry.linkedAccountId } : {}),
  ...(entry.transferPeerId ? { transferPeerId: entry.transferPeerId } : {}),
});

// a pick the linked counter can also mean keeps the link (credit card: transfer or debt payment);
// the peer rides (#218, #228)
function keepLinkPatch(catId: string, counterMeans: readonly string[] | undefined): Partial<CatEntry> | null {
  return counterMeans?.includes(catId) ? { catId } : null;
}

function counterNarrowFor(
  accounts: readonly { id: string; type: AccountType }[] | undefined,
  entry: CatEntry | undefined,
  direction: 'debit' | 'credit',
  ledger: AccountType | undefined,
): string[] | undefined {
  const type = accounts?.find((a) => a.id === entry?.linkedAccountId)?.type;
  return type ? [...movementCatsForCounter(type, direction, ledger)] : undefined;
}

// an unstamped subject's derived transfer type must not gate the picker;
// stamps and adjustments keep their narrow lists (#218)
const pickerTxTypeFor = (askDisabled: boolean, txType: TxType | undefined): TxType | undefined =>
  !askDisabled && txType && kindOf(txType) === 'transfer' ? undefined : txType;

// detaching the counterparty resets the category: a special category and its counter are one story (#218, #228)
const detachPatch = (catId: string | undefined): Partial<CatEntry> => ({
  linkedAccountId: undefined,
  transferPeerId: undefined,
  ...(specialCatType(catId ?? '') ? { catId: UNCATEGORIZED_ID } : {}),
});

// a movement the answered account can stand for stays; else its kind names the category (#133, #218)
const answeredCatFor = (current: CatEntry | undefined, ledger: AccountType | undefined, accountType: AccountType, sign: 1 | -1): string | undefined =>
  current && (current.catId === UNCATEGORIZED_ID || specialCatType(current.catId)) ? pickedCounterCat(current.catId, ledger, accountType, sign) : undefined;

const remainderPill = (remainder: number) =>
  remainder > 0
    ? ({ tone: 'bg-warning-soft text-warning', key: 'split.remaining' } as const)
    : ({ tone: 'bg-negative-soft text-negative', key: 'split.over' } as const);

let entryCounter = 0;
const newKey = () => `pc${entryCounter++}`;

// one entry collapses to a plain category; several keep the spread, largest entry as compat shadow; a spread clears the
// part-level link (#228); settled `reimbursed` entries always re-attach, only the reimbursement link removes them
export function catsPatch(entries: CatsApplyEntry[], settled: readonly TxSplitCat[] = []): Partial<TxSplit> {
  if (entries.length <= 1) {
    const catId = entries[0]?.catId ?? UNCATEGORIZED_ID;
    return {
      catId,
      cats: settled.length ? [{ catId, amountCents: entries[0]?.amountCents ?? 0 }, ...settled] : undefined,
    };
  }
  const primary = entries.reduce((best, entry) => (entry.amountCents > best.amountCents ? entry : best), entries[0]);
  return {
    catId: primary.catId,
    cats: [
      ...entries.map((entry) => ({ catId: entry.catId, amountCents: entry.amountCents, ...(entry.pct !== undefined ? { pct: entry.pct } : {}) })),
      ...settled,
    ],
    linkedAccountId: undefined,
    transferPeerId: undefined,
  };
}

export const settledEntriesOf = (cats: readonly TxSplitCat[] | undefined): TxSplitCat[] =>
  (cats ?? []).filter((c) => c.catId === REIMBURSED_ID).map((c) => ({ catId: c.catId, amountCents: c.amountCents }));

// the reimbursement's slice is never the counterparty doors' to drop (#228)
export const catsAroundSingle = (
  subject: { amountCents: number; cats?: TxSplitCat[] },
  catId: string,
): TxSplitCat[] | undefined => {
  const settled = settledEntriesOf(subject.cats);
  return settled.length ? [{ catId, amountCents: subjectNetCents(subject) }, ...settled] : undefined;
};

// a single special pick pulls the part's own type, an ordinary single pick clears a stale pulled one, spreads never pull;
// the single entry's counterparty is the part's own link (#228)
export function partCatsApplyPatch(slice: TxSplit | undefined, entries: CatsApplyEntry[]): Partial<TxSplit> {
  const patch = catsPatch(entries, settledEntriesOf(slice?.cats));
  if (entries.length !== 1) return patch;
  const entry = entries[0];
  const link = { linkedAccountId: entry.linkedAccountId, transferPeerId: entry.transferPeerId };
  const pulled = specialCatType(entry.catId);
  if (pulled) return { ...patch, ...link, txType: pulled };
  return slice?.txType && !slice.linkedAccountId ? { ...patch, ...link, txType: undefined } : { ...patch, ...link };
}

export interface CatsSubject {
  /** stable identity for the reseed effect (part id / tx id) */
  id?: string;
  label?: string;
  catId?: string;
  /** the FULL partition: settled `reimbursed` entries are pinned read-only, only the real ones are edited */
  cats?: TxSplitCat[];
  /** the subject's GROSS money; the sheet nets settled value before balancing */
  amountCents: number;
  /** the subject's ONE counterparty seeds the lone entry; a spread never carries it (#228) */
  linkedAccountId?: string;
  transferPeerId?: string;
}

const seedEntries = (subject: CatsSubject, pctMode: boolean, currency: string, lang: Lang): CatEntry[] => {
  const real = (subject.cats ?? []).filter((c) => c.catId !== REIMBURSED_ID);
  const base: TxSplitCat[] = real.length
    ? real
    : [{ catId: subject.catId ?? UNCATEGORIZED_ID, amountCents: subjectNetCents(subject) }];
  const single = base.length === 1;
  return base.map((entry) => ({
    key: newKey(),
    catId: entry.catId,
    amount: pctMode && entry.pct !== undefined ? decimalToInput(entry.pct, lang) : centsToInput(entry.amountCents, currency, lang),
    ...(single ? { linkedAccountId: subject.linkedAccountId, transferPeerId: subject.transferPeerId } : {}),
  }));
};

/** the gross minus settled bookkeeping, which belongs to the reimbursement link alone */
const subjectNetCents = (subject: Pick<CatsSubject, 'amountCents' | 'cats'>): number =>
  Math.max(
    0,
    Math.abs(subject.amountCents) - settledEntriesOf(subject.cats).reduce((sum, c) => sum + c.amountCents, 0),
  );

// a %-typed spread reopens in %; the settled `reimbursed` entry has no pct and must not flip it to amounts (#216)
const seedsAsPct = (subject: CatsSubject): boolean => {
  const real = (subject.cats ?? []).filter((entry) => entry.catId !== REIMBURSED_ID);
  return real.length > 0 && real.every((entry) => entry.pct != null);
};

type LinkEntry = Pick<CatEntry, 'catId' | 'linkedAccountId'>;

/** #834: what became of the counterparty since the sheet opened, for a person who gave no answer of their own about it.
 *  null = nothing to settle; `kept` goes with the category (null: it was taken off); `held` does not */
function counterElsewhere(
  entries: readonly LinkEntry[],
  link: { opened: string | null; now: string | null },
  goesWith: (catId: string, accountId: string) => boolean,
): { kept: string | null } | { held: string } | null {
  const answer = entries.length === 1 ? (entries[0].linkedAccountId ?? null) : null;
  if (link.now === link.opened || (answer && answer !== link.opened)) return null;
  if (!link.now) return answer ? { kept: null } : null;
  return entries.length === 1 && goesWith(entries[0].catId, link.now) ? { kept: link.now } : { held: link.now };
}

// the one split-categories editor (#211); a split TRANSACTION uses a different editor. Only ONE special category per
// transaction, spanning the whole: a lone special pick asks its counterparty, a spread offers regular and
// reimbursement categories only (#228)
export function CatsSheet({
  open,
  onOpenChange,
  subject,
  currency,
  direction,
  txType,
  allowedCatIds,
  title,
  reason,
  includePct = false,
  excludeAccountId,
  askDisabled = false,
  anchor,
  onCreateCustomNav,
  counterPickAccounts,
  counterSettledByHost = false,
  onApply,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subject?: CatsSubject;
  currency: string;
  direction: 'debit' | 'credit';
  /** gates the picker; undefined = direction-only (the add form) */
  txType?: TxType;
  allowedCatIds?: readonly string[];
  /** row-level callers say "Split categories"; parts keep their title */
  title?: string;
  reason?: string | null;
  /** row-level spreads keep their % shape for the #141 sibling offer */
  includePct?: boolean;
  excludeAccountId: string;
  /** R1: a stamped account's rows never ask (the stamp owns the story) */
  askDisabled?: boolean;
  /** the row being spread — enables the pick-existing fork on manual
   *  counterparties (row-level editors only; the lone entry anchors) */
  anchor?: { id: string; date: string };
  onCreateCustomNav?: () => void;
  /** #339 (user): pick-by-counter chips in the category picker — for
   *  "I know where the money went, not what to call it" (review) */
  counterPickAccounts?: readonly { id: string; name: string; type: AccountType }[];
  /** the host holds its own save when another device's counterparty does not go with the category */
  counterSettledByHost?: boolean;
  /** a caller that writes hands back its write: the sheet then stays until that is through. `beside` is the counterparty
   *  the sheet opened with */
  onApply: (entries: CatsApplyEntry[], beside: string | null) => void | Promise<unknown>;
}>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  // #815: with the person's accounts outside the space, so a link to one of them is kept and narrowed like any other
  const accounts = useCounterAccounts();
  const sourceType = accounts?.find((a) => a.id === excludeAccountId)?.type;
  const [entries, setEntries] = useState<CatEntry[]>([]);
  const [mode, setMode] = useState<'amount' | 'pct'>('amount');
  const [pickerFor, setPickerFor] = useState<number | null>(null);
  // a Transfer pick's ask is mandatory: dismissing it rolls back to the previous category
  // (an unlinked transfer is unrepresentable)
  const [counterFor, setCounterFor] = useState<number | null>(null);
  const rollbackRef = useRef<{ index: number; catId: string; linkedAccountId?: string; transferPeerId?: string } | null>(null);
  const [focusStash, setFocusStash] = useState<{ index: number; amount: string } | null>(null);
  // the pill's pointerdown runs before the focused field blurs: capture which field was meant (#130)
  const pendingTarget = useRef<number | null>(null);

  const openedBeside = useRef<string | null>(null);
  const [heldLink, setHeldLink] = useState<string | null>(null);
  const settled = settledEntriesOf(subject?.cats);
  const refCents = subject ? subjectNetCents(subject) : 0;
  const [attempted, setAttempted] = useState(false);
  const { failed, save } = useFormSave('tx-categories', open);
  useEffect(() => {
    if (!open || !subject) return;
    const pctMode = includePct && seedsAsPct(subject);
    setMode(pctMode ? 'pct' : 'amount');
    setEntries(seedEntries(subject, pctMode, currency, lang));
    setCounterFor(null);
    setAttempted(false);
    rollbackRef.current = null;
    openedBeside.current = subject.linkedAccountId ?? null;
    setHeldLink(null);
    // deliberately only on open: the sheet owns its rows while open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, subject?.id]);

  const applyPick = (catId: string) => {
    if (pickerFor === null) return;
    const prev = entries[pickerFor];
    if (prev?.catId === catId) return;
    const kept = keepLinkPatch(catId, counterNarrowFor(accounts, prev, direction, sourceType));
    if (kept) {
      patchEntry(pickerFor, kept);
      return;
    }
    // a NEW category starts a fresh story: the old entry's link never rides along
    patchEntry(pickerFor, { catId, linkedAccountId: undefined, transferPeerId: undefined });
    const ask = askDisabled || entries.length > 1 ? null : counterAskFor(catId, sourceType, direction);
    if (ask) {
      // dismissing a Transfer ask rolls the pick back; families and funding may stay bare
      rollbackRef.current = ask.mandatory
        ? { index: pickerFor, catId: prev?.catId ?? UNCATEGORIZED_ID, linkedAccountId: prev?.linkedAccountId, transferPeerId: prev?.transferPeerId }
        : null;
      setCounterFor(pickerFor);
    }
  };
  // a pick through a counter chip already names the counterparty and links at once (#339)
  const applyPickWithCounter = (catId: string, accountId: string) => {
    if (pickerFor === null) return;
    patchEntry(pickerFor, { catId, linkedAccountId: accountId, transferPeerId: undefined });
  };
  const valueOf = (entry: CatEntry) => (mode === 'pct' ? parsePct(entry.amount) : (fieldCents(entry.amount, currency, lang) ?? 0));
  const centsOf = (entry: CatEntry) => {
    if (entries.length === 1) return refCents;
    if (mode === 'pct') return Math.round((parsePct(entry.amount) / 100) * refCents);
    return fieldCents(entry.amount, currency, lang) ?? 0;
  };
  const remainder = mode === 'pct' ? pctLeft(entries.map(valueOf)) : refCents - entries.reduce((sum, entry) => sum + valueOf(entry), 0);
  const unpicked = entries.some((entry) => entry.catId === UNCATEGORIZED_ID);
  const duplicate = new Set(entries.map((entry) => entry.catId)).size !== entries.length;
  // a Transfer without its counterparty is unrepresentable; the mandatory ask normally prevents it (#133)
  const transferUnlinked = entries.some(
    (entry) => specialCatType(entry.catId) === 'transfer' && !entry.linkedAccountId && !askDisabled,
  );
  // ONE entry means "just this category" and spans the whole: the add form has no amount yet
  const ready =
    (entries.length === 1
      ? !unpicked
      : entries.length > 0 && remainder === 0 && !unpicked && !duplicate && entries.every((entry) => valueOf(entry) > 0)) &&
    !transferUnlinked;
  // a special category spans the whole transaction: no rows join it, split the TRANSACTION to combine (#228)
  const specialClaims = entries.length === 1 && !!specialCatType(entries[0].catId);
  // no new row while one is uncategorized or worth nothing
  const addBlocked = specialClaims || entries.some((entry) => entry.catId === UNCATEGORIZED_ID || valueOf(entry) <= 0);

  const patchEntry = (index: number, patch: Partial<CatEntry>) =>
    setEntries((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  // the amounts as they stood when percent took over: switching back without a change returns them to the cent
  const asAmounts = useRef<{ entries: CatEntry[]; shown: CatEntry[] } | null>(null);

  const switchMode = (next: 'amount' | 'pct') => {
    if (next === mode) return;
    setMode(next);
    if (next === 'pct') {
      const pcts = centsAsPcts(entries.map((row) => fieldCents(row.amount, currency, lang) ?? 0), refCents);
      const shown = entries.map((row, i) => ({ ...row, amount: decimalToInput(pcts[i], lang) }));
      asAmounts.current = { entries, shown };
      setEntries(shown);
      return;
    }
    const kept = asAmounts.current;
    asAmounts.current = null;
    if (kept?.shown === entries) {
      setEntries(kept.entries);
      return;
    }
    const resolved = resolveSplitsFor(refCents, entries.map((row) => ({ catId: row.catId, amountCents: 0, pct: parsePct(row.amount) })));
    setEntries(entries.map((row, i) => ({ ...row, amount: centsToInput(Math.abs(resolved[i]?.amountCents ?? 0), currency, lang) })));
  };

  const onFocus = (index: number, el?: HTMLInputElement) => {
    // iOS WebKit stalls the caret when the value swaps in the same beat as focus: the field empties one frame later (#134)
    const amount = entries[index]?.amount ?? '';
    requestAnimationFrame(() => {
      // another editable already took focus: stand down (a synthetic test focus leaves activeElement on body)
      const active = document.activeElement;
      if (el && active !== el && active instanceof HTMLElement && active.matches('input, textarea')) return;
      // typing already replaced the value inside this frame: keep it
      if (el && el.value !== amount) return;
      setFocusStash({ index, amount });
      patchEntry(index, { amount: '' });
    });
  };
  const onBlur = (index: number) => {
    if (focusStash?.index === index && (entries[index]?.amount ?? '').trim() === '') {
      patchEntry(index, { amount: focusStash.amount });
    }
    setFocusStash(null);
  };

  const balance = () => {
    const forced = pendingTarget.current;
    pendingTarget.current = null;
    setEntries((rows) => {
      const values = rows.map((row) => (mode === 'pct' ? parsePct(row.amount) : (fieldCents(row.amount, currency, lang) ?? 0)));
      const firstEmpty = values.indexOf(0);
      const target = forced ?? (firstEmpty === -1 ? rows.length - 1 : firstEmpty);
      const others = values.reduce((sum, v, i) => (i === target ? sum : sum + v), 0);
      const open = Math.max(0, (mode === 'pct' ? 100 : refCents) - others);
      return rows.map((row, i) =>
        i === target ? { ...row, amount: mode === 'pct' ? decimalToInput(open, lang) : centsToInput(open, currency, lang) } : row,
      );
    });
  };

  const addEntry = () =>
    setEntries((rows) => [
      ...rows,
      {
        key: newKey(),
        catId: UNCATEGORIZED_ID,
        amount: mode === 'pct' ? decimalToInput(Math.max(remainder, 0), lang) : centsToInput(Math.max(remainder, 0), currency, lang),
      },
    ]);
  const removeEntry = (index: number) => setEntries((rows) => rows.filter((_, i) => i !== index));

  const linkNow = subject?.linkedAccountId ?? null;
  const typeOfLink = (accountId: string) => accounts?.find((a) => a.id === accountId)?.type;
  const goesWith = (catId: string, accountId: string): boolean => {
    const type = typeOfLink(accountId);
    return type ? counterGoesWith(catId, sourceType, type, direction) : isMovementCat(catId);
  };
  /** the entries as they are saved, or null while the person has to decide about a counterparty set elsewhere */
  const settledRows = (): CatEntry[] | null => {
    const since = counterSettledByHost ? null : counterElsewhere(entries, { opened: openedBeside.current, now: linkNow }, goesWith);
    if (!since) return entries;
    if ('held' in since) {
      setHeldLink(since.held);
      return null;
    }
    const kept = { linkedAccountId: since.kept ?? undefined, transferPeerId: since.kept ? subject?.transferPeerId : undefined };
    openedBeside.current = since.kept;
    const rows = entries.map((entry) => ({ ...entry, ...kept }));
    setEntries(rows);
    // a transfer whose account was taken off elsewhere needs another one first
    return !since.kept && !askDisabled && specialCatType(rows[0].catId) === 'transfer' ? null : rows;
  };
  const decideLink = (keep: boolean) => {
    if (!heldLink) return;
    openedBeside.current = heldLink;
    if (keep) {
      const catId = pickedCounterCat(undefined, sourceType, typeOfLink(heldLink) ?? 'checking', direction === 'debit' ? -1 : 1);
      setMode('amount');
      setEntries([{ key: newKey(), catId, amount: centsToInput(refCents, currency, lang), linkedAccountId: heldLink, transferPeerId: subject?.transferPeerId }]);
    }
    setHeldLink(null);
  };

  const apply = () => {
    const rows = ready ? settledRows() : null;
    if (!rows) return;
    // Done closes the sheet: in a real browser a lingering open sheet shields everything underneath
    const emit = (out: CatsApplyEntry[]) => {
      const writing = onApply(out, openedBeside.current);
      if (writing) void save<unknown>(() => writing, () => onOpenChange(false));
      else onOpenChange(false);
    };
    if (rows.length === 1) {
      emit([{ catId: rows[0].catId, amountCents: refCents, ...entryLink(rows[0]) }]);
      return;
    }
    if (mode === 'pct') {
      const resolved = resolveSplitsFor(
        refCents,
        entries.map((entry) => ({ catId: entry.catId, amountCents: 0, pct: parsePct(entry.amount) })),
      );
      emit(
        resolved.map((slice) => ({
          catId: slice.catId,
          amountCents: Math.abs(slice.amountCents),
          // the % shape survives on row spreads: pct scales to any sibling, exact euros only to exact twins (#141)
          ...(includePct && slice.pct !== undefined ? { pct: slice.pct } : {}),
        })),
      );
      return;
    }
    emit(entries.map((entry) => ({ catId: entry.catId, amountCents: fieldCents(entry.amount, currency, lang) ?? 0 })));
  };

  const shownRemainder = mode === 'pct' ? `${remainder}%` : fmtCents(Math.abs(remainder), currency, lang);
  const pill = remainderPill(remainder);
  const pickerEntry = pickerFor === null ? undefined : entries[pickerFor];
  const pickedCatId = pickerEntry?.catId;
  // with a counterparty on the entry the picker narrows to what that counter can mean;
  // anything else needs the detach door (#218)
  const counterNarrowedIds = counterNarrowFor(accounts, pickerEntry, direction, sourceType);
  const pickerTxType = pickerTxTypeFor(askDisabled, txType);
  const excluded = entries
    .filter((_, i) => i !== pickerFor)
    .map((entry) => entry.catId)
    .filter((catId) => catId !== UNCATEGORIZED_ID);

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange} title={title ?? t('split.partCatsTitle')} size="tall">
        {/* data-counter: a deterministic test signal that the lone entry's counterparty answer landed (#228) */}
        <div
          className="flex flex-col gap-2 pt-1"
          data-testid="part-cats-editor"
          data-counter={(entries.length === 1 ? entries[0].linkedAccountId : undefined) ?? ''}
        >
          {reason && (
            <div className="flex items-center gap-1.5 rounded-xl bg-bg-2 px-3 py-2 text-[12px] text-ink-3" data-testid="split-reason">
              <Icon name="lightbulb-outline" size={14} color="var(--m-ink-4)" />
              {reason}
            </div>
          )}
          <div className="flex items-center justify-between gap-2 rounded-xl bg-bg-2 px-3 py-2 text-[12px] text-ink-3">
            <span className="min-w-0 truncate">{subject?.label ?? t('split.catsTitle')}</span>
            <span className="m-num shrink-0 font-semibold text-ink">{fmtCents(refCents, currency, lang)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip className="flex-1" testId="part-cat-mode-amount" selected={mode === 'amount'} onClick={() => switchMode('amount')}>
              {amountsChoice(t, currency)}
            </Chip>
            <Chip className="flex-1" testId="part-cat-mode-pct" selected={mode === 'pct'} onClick={() => switchMode('pct')}>
              {t('split.modePct')}
            </Chip>
            <InfoHint text={t('split.modeHint')} testId="part-cat-mode-hint" />
          </div>
          {settled.map((entry, i) => (
            <div
              key={`settled-${entry.catId}-${entry.amountCents}`}
              data-testid={`part-cat-settled-${i}`}
              className="flex items-center gap-2 opacity-60"
            >
              <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-input border border-line bg-bg-2 px-3 text-[14px] text-ink-2">
                <Icon name={cats.byId(entry.catId).icon} size={17} color="var(--m-ink-4)" />
                <span className="min-w-0 flex-1 truncate">{catParts(cats.byId(entry.catId), cats, t).name}</span>
                <Icon name="lock-outline" size={13} color="var(--m-ink-4)" />
              </div>
              <div className="m-num flex h-11 w-24 items-center justify-end rounded-input border border-line bg-bg-2 px-3 text-right text-[14px] text-ink-3">
                {centsToInput(entry.amountCents, currency, lang)}
              </div>
            </div>
          ))}
          {entries.map((entry, i) => (
            <div key={entry.key} className="flex items-center gap-2">
              <button
                data-testid={`part-cat-${i}`}
                onClick={() => setPickerFor(i)}
                className="m-tap flex h-11 min-w-0 flex-1 items-center gap-2 rounded-input border border-line bg-surface px-3 text-left text-[14px] text-ink"
              >
                <Icon
                  name={cats.byId(entry.catId).icon}
                  size={17}
                  color={cats.byId(cats.byId(entry.catId).parentId ?? '').color ?? cats.byId(entry.catId).color}
                />
                <span className="truncate">{catParts(cats.byId(entry.catId), cats, t).name}</span>
              </button>
              <SplitAmountField
                testId={`part-cat-amount-${i}`}
                pct={mode === 'pct'}
                currency={currency}
                showCode={false}
                label={catParts(cats.byId(entry.catId), cats, t).name}
                value={entry.amount}
                onValue={(amount) => patchEntry(i, { amount })}
                onFocus={(e) => onFocus(i, e.currentTarget)}
                onBlur={() => onBlur(i)}
              />
              {entries.length > 1 && (
                <button
                  aria-label={t('action.delete')}
                  data-testid={`part-cat-remove-${i}`}
                  onClick={() => removeEntry(i)}
                  className="m-tap border-none bg-transparent text-ink-3"
                >
                  <Icon name="close" size={16} />
                </button>
              )}
            </div>
          ))}
          <button
            data-testid="part-cat-add"
            onClick={addEntry}
            disabled={addBlocked}
            className="m-tap flex items-center gap-1.5 border-none bg-transparent px-1 py-1 text-[13px] font-medium text-accent-deep disabled:opacity-40"
          >
            <Icon name="plus" size={16} />
            {t('split.addRow')}
          </button>
          {specialClaims && (
            <p className="px-1 text-[12px] leading-snug text-ink-3" data-testid="part-cat-one-special">
              {t('split.oneSpecialHint')}
            </p>
          )}
          {remainder !== 0 && (
            <button
              data-testid="part-cat-remainder"
              onPointerDown={() => {
                pendingTarget.current = focusStash?.index ?? null;
              }}
              onClick={balance}
              className={`m-tap rounded-card border-none px-3 py-2 text-left text-[13px] ${pill.tone}`}
            >
              {t(pill.key, { amount: shownRemainder })}
            </button>
          )}
          {/* the remainder pill explains an unbalanced partition; the note covers the pill-less blocks */}
          <FormBlockerNote show={attempted && !ready && remainder === 0} text={t('form.fixErrors')} testId="part-cat-save-blocker" />
          {heldLink && (
            <CounterConflict
              testId="part-cat-counter"
              name={accounts?.find((a) => a.id === heldLink)?.name ?? t('tx.counterOutsideUnknown')}
              category={catParts(cats.byId(entries[0]?.catId), cats, t).name}
              shownName={accounts?.find((a) => a.id === entries[0]?.linkedAccountId)?.name}
              onKeep={() => decideLink(true)}
              onOther={() => decideLink(false)}
            />
          )}
          <WriteFailedNote show={failed} testId="part-cat-save-failed" />
          <Button
            data-testid="part-cat-save"
            aria-invalid={attempted && !ready}
            onClick={() => {
              if (!ready) {
                setAttempted(true);
                return;
              }
              apply();
            }}
          >
            {t('split.done')}
          </Button>
        </div>
      </Sheet>
      <CategoryPicker
        open={pickerFor !== null}
        onOpenChange={(next) => {
          if (!next) setPickerFor(null);
        }}
        direction={direction}
        txType={pickerTxType}
        sourceAccountType={sourceType}
        selectedId={pickedCatId}
        excludeIds={excluded}
        onlyIds={allowedCatIds ?? counterNarrowedIds}
          onCreateCustomNav={onCreateCustomNav}
        noSpecials={entries.length > 1}
        // when the counter narrows the list, the picker offers the detach door in place (#322)
        onClearCounter={
          !allowedCatIds && counterNarrowedIds && pickerFor !== null
            ? () => {
                patchEntry(pickerFor, detachPatch(entries[pickerFor]?.catId));
                rollbackRef.current = null;
              }
            : undefined
        }
        // chips only where ONE story is told: a spread holds regular categories alone (#339)
        counterAccounts={entries.length > 1 ? undefined : counterPickAccounts}
        onPickWithCounter={applyPickWithCounter}
        onPick={applyPick}
        counterLinked={!!pickerEntry?.linkedAccountId}
      />
      <EntryCounterAsk
        counterFor={counterFor}
        setCounterFor={setCounterFor}
        entries={entries}
        patchEntry={patchEntry}
        rollbackRef={rollbackRef}
        askDisabled={askDisabled}
        excludeAccountId={excludeAccountId}
        sourceType={sourceType}
        direction={direction}
        anchor={anchor}
        centsOf={centsOf}
      />
    </>
  );
}

const signedCents = (direction: 'debit' | 'credit', cents: number): number => (direction === 'debit' ? -cents : cents);

function EntryCounterAsk({
  counterFor,
  setCounterFor,
  entries,
  patchEntry,
  rollbackRef,
  askDisabled,
  excludeAccountId,
  sourceType,
  direction,
  anchor,
  centsOf,
}: Readonly<{
  counterFor: number | null;
  setCounterFor: (next: number | null) => void;
  entries: CatEntry[];
  patchEntry: (index: number, patch: Partial<CatEntry>) => void;
  rollbackRef: { current: { index: number; catId: string; linkedAccountId?: string; transferPeerId?: string } | null };
  askDisabled: boolean;
  excludeAccountId: string;
  sourceType: AccountType | undefined;
  direction: 'debit' | 'credit';
  anchor?: { id: string; date: string };
  centsOf: (entry: CatEntry) => number;
}>) {
  const counterEntry = counterFor === null ? undefined : entries[counterFor];
  const counterAsk = counterEntry && !askDisabled ? counterAskFor(counterEntry.catId, sourceType, direction) : null;
  return (
    <CounterpartySheet
      open={counterFor !== null}
      onOpenChange={(next) => {
        if (next) return;
        const rollback = rollbackRef.current;
        if (rollback) {
          patchEntry(rollback.index, {
            catId: rollback.catId,
            linkedAccountId: rollback.linkedAccountId,
            transferPeerId: rollback.transferPeerId,
          });
          rollbackRef.current = null;
        }
        setCounterFor(null);
      }}
      excludeAccountId={excludeAccountId}
      currentLinkedId={counterEntry?.linkedAccountId}
      amountCents={counterEntry ? signedCents(direction, centsOf(counterEntry)) : undefined}
      defaultFamily={counterAsk?.defaultFamily}
      counterTypes={counterAsk?.counterTypes}
      onDetach={
        counterEntry?.linkedAccountId
          ? () => {
              if (counterFor === null) return;
              patchEntry(counterFor, detachPatch(entries[counterFor]?.catId));
              rollbackRef.current = null;
            }
          : undefined
      }
      anchor={
        anchor && counterEntry
          ? {
              id: anchor.id,
              amountCents: signedCents(direction, centsOf(counterEntry)),
              date: anchor.date,
            }
          : undefined
      }
      onChoose={(account, peer) => {
        if (counterFor === null) return;
        const derived = answeredCatFor(entries[counterFor], sourceType, account.type, direction === 'debit' ? -1 : 1);
        patchEntry(counterFor, {
          ...(derived ? { catId: derived } : {}),
          linkedAccountId: account.id,
          transferPeerId: peer?.txId,
        });
        rollbackRef.current = null;
      }}
    />
  );
}
