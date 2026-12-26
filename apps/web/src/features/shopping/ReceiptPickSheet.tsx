import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { localDate } from '@/domain/periods';
import { LOCALES, useLang } from '@/i18n';
import { linkAsEntry } from '@/application/receiptLinks';
import { useReceiptConverter } from '@/application/receiptMatching';
import { catName, useCategories } from '@/features/categories/useCategories';
import type { LinkedReceipt, ReceiptRow } from '@/db/types';
import type { SpaceTx } from '@/db/joined';
import { fmtCents } from '@/lib/money';
import { txTitle } from '@/lib/text';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { JumpToDateButton } from '@/ui/JumpToDate';
import { Chip } from '@/ui/primitives';
import { ScrollRow } from '@/ui/ScrollRow';
import { SearchField } from '@/ui/SearchField';
import { Sheet } from '@/ui/Sheet';
import { knownTotal } from '@/domain/storeReceipts';
import { ReceiptFigure } from './ReceiptFigure';
import { ReceiptState } from './ReceiptState';
import { ReceiptPeekSheet } from './ReceiptPeekSheet';
import { useReceiptCurrencyOf } from './useReceiptCurrency';
import { filterReceipts, itemCount, markedGap, markedSum, receiptFilter, receiptName, receiptParties } from './receiptPick';

/** the sheet only reports picks: the review stages one for its confirm, the detail and the bulk walk link or swap at once.
 *  #806: with `several` each row is a tick and a pick is the whole set the payment is to hold (empty = none) */
export interface ReceiptPickSheetProps {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  title: string;
  testIdPrefix: string;
  /** the suggestion rows' own prefix when it is not `<testIdPrefix>-pick` (the detail's rows stay `receipt-pick-<id>`) */
  pickTestIdPrefix?: string;
  proposal?: LinkedReceipt;
  /** behind a full-height sheet the transaction is out of sight, so the card shows both rows to compare */
  proposalTx?: SpaceTx;
  candidates: readonly ReceiptRow[];
  all: readonly ReceiptRow[];
  /** what is marked when the sheet opens */
  selectedIds: readonly string[];
  /** the receipts already attached to the transaction — their look offers no second attach */
  attachedIds: readonly string[];
  several: boolean;
  /** #806: the receipts munni suggests together, because only together they are the payment; empty: none */
  together: readonly string[];
  /** what the payment cost, in `currency`: the marked receipts are summed against it */
  paymentCents: number;
  noneSelected?: boolean;
  /** the None option is on offer at all (the detail hides it until a receipt is attached) */
  showNone?: boolean;
  /** what None says: going on without one in a review, taking the attached one off elsewhere */
  noneLabel?: string;
  /** what the main button says while the marks are exactly what the payment holds; without it there is nothing to attach and it is off */
  keepLabel?: string;
  /** #542: the payment's day — one tap brings the list to the receipts of around then */
  jumpDate?: string;
  currency: string;
  // the OTHER transactions a receipt is attached to, by receipt id: the row says so and stays pickable
  // (several payments, one receipt)
  attachedTo?: ReadonlyMap<string, readonly string[]>;
  describeTx?: (txId: string) => string | undefined;
  onAccept: (link: LinkedReceipt) => void;
  onReject: (link: LinkedReceipt) => void;
  onPick: (rows: ReceiptRow[]) => void;
  /** which payment the sheet is for, where the screen behind does not say; stays above the list */
  context?: ReactNode;
  /** the way to a new receipt (a photo, an upload); opens under "New receipt" */
  children?: ReactNode;
}

type Lang = ReturnType<typeof useLang>['lang'];

/** a receipt's day as the picker shows it — with the year, since the whole history is listed */
const fmtReceiptDay = (iso: string, lang: Lang): string =>
  localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

const sourceIcon = (receipt: Pick<ReceiptRow, 'source'>): string => (receipt.source === 'photo' ? 'camera-outline' : 'storefront-outline');

function ProposalRow({
  icon,
  color,
  title,
  sub,
  amount,
  under,
  testId,
  onOpen,
}: Readonly<{ icon: string; color: string; title: string; sub: string; amount: ReactNode; under?: ReactNode; testId: string; onOpen?: () => void }>) {
  const inner = (
    <>
      <Icon name={icon} size={18} color={color} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink">{title}</span>
        {/* wraps: beside an order's state the line lost its date on a phone */}
        <span className="block text-[11px] leading-snug text-ink-4">{sub}</span>
      </span>
      <span className="shrink-0 text-right">
        <span className="m-num text-[13px] font-semibold text-ink">{amount}</span>
        {under}
      </span>
      {onOpen && <Icon name="chevron-right" size={14} color="var(--m-ink-4)" />}
    </>
  );
  const shape = 'flex w-full items-center gap-3 px-4 py-3 text-left';
  if (!onOpen) {
    return (
      <div className={shape} data-testid={testId}>
        {inner}
      </div>
    );
  }
  return (
    <button data-testid={testId} onClick={onOpen} className={`m-tap ${shape} border-none bg-transparent`}>
      {inner}
    </button>
  );
}

function TxProposalRow({ tx, currency, testId, onOpen }: Readonly<{ tx: SpaceTx; currency: string; testId: string; onOpen?: (txId: string) => void }>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  const cat = cats.byId(tx.catId);
  const parent = cat.parentId ? cats.byId(cat.parentId) : undefined;
  return (
    <ProposalRow
      icon={cat.icon}
      color={cat.color ?? parent?.color ?? 'var(--m-ink-3)'}
      title={txTitle(tx)}
      sub={`${fmtReceiptDay(tx.date, lang)} · ${catName(cat, t)}`}
      amount={fmtCents(tx.amountCents, tx.currency || currency, lang)}
      testId={testId}
      onOpen={onOpen && (() => onOpen(tx.id))}
    />
  );
}

export function ReceiptProposalCard({
  link,
  tx,
  currency,
  ids,
  onAccept,
  onReject,
  onOpenReceipt,
  onOpenTx,
  busy = false,
  className = '',
}: Readonly<{
  link: LinkedReceipt;
  tx?: SpaceTx;
  currency: string;
  /** the card's testids; `open` and `tx` default to `<card>-open` / `<card>-tx` */
  ids: { card: string; accept: string; reject: string; open?: string; tx?: string };
  onAccept: (link: LinkedReceipt) => void;
  onReject: (link: LinkedReceipt) => void;
  onOpenReceipt?: () => void;
  onOpenTx?: (txId: string) => void;
  busy?: boolean;
  className?: string;
}>) {
  const { t, lang } = useLang();
  const items = link.items?.length ? ` · ${itemCount(link.items.length, t)}` : '';
  const shown = { id: link.receiptId, currency: link.currency };
  const currencyOf = useReceiptCurrencyOf([shown], currency);
  const shownIn = currencyOf(shown);
  return (
    <div className={`overflow-hidden rounded-card border border-line bg-surface ${className}`} data-testid={ids.card}>
      <ProposalRow
        icon="storefront-outline"
        color="var(--m-accent-deep)"
        title={receiptName(link, t('receipt.sourcePhoto'))}
        sub={`${t('receipts.proposedBadge')} · ${fmtReceiptDay(link.date, lang)}${items}`}
        amount={shownIn && <ReceiptFigure cents={knownTotal(link)} sure={link.totalSure} currency={shownIn} total />}
        under={<ReceiptState state={link.receipt.orderState} testId={`${ids.card}-state`} />}
        testId={ids.open ?? `${ids.card}-open`}
        onOpen={onOpenReceipt}
      />
      {tx && (
        <>
          <div className="mx-4 border-t border-line-2" />
          <TxProposalRow tx={tx} currency={currency} testId={ids.tx ?? `${ids.card}-tx`} onOpen={onOpenTx} />
        </>
      )}
      <div className="flex gap-2 px-4 pb-3 pl-[46px]">
        <Button size="sm" data-testid={ids.accept} disabled={busy} onClick={() => onAccept(link)}>
          {t('receipts.accept')}
        </Button>
        <Button size="sm" variant="outline" data-testid={ids.reject} disabled={busy} onClick={() => onReject(link)}>
          {t('receipts.reject')}
        </Button>
      </div>
    </div>
  );
}

function markIcon(selected: boolean, several: boolean): string {
  if (several) return selected ? 'checkbox-marked' : 'checkbox-blank-outline';
  return selected ? 'radiobox-marked' : 'radiobox-blank';
}

/** what is marked against the payment, said where it is applied */
function MarkedLine({ rows, currency, paymentCents, testId }: Readonly<{ rows: readonly ReceiptRow[]; currency: string; paymentCents: number; testId: string }>) {
  const { t, lang } = useLang();
  const convert = useReceiptConverter();
  const sum = markedSum(rows, currency, convert);
  if (rows.length === 0 || (rows.length === 1 && sum === paymentCents)) return null;
  const count = rows.length === 1 ? t('receipt.markedOne') : t('receipt.markedN', { n: rows.length });
  const fmt = (cents: number) => fmtCents(cents, currency, lang);
  let said = t(markedGap(rows, currency, convert) === 'rate' ? 'receipt.markedNoRate' : 'receipt.markedUnknown', { count });
  if (sum !== null) said = sum === paymentCents ? t('receipt.markedFits', { count, sum: fmt(sum) }) : t('receipt.markedSum', { count, sum: fmt(sum), paid: fmt(paymentCents) });
  return (
    <p className="text-[12px] leading-snug text-ink-3" data-testid={testId}>
      {said}
    </p>
  );
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));

function ReceiptPickRow({
  receipt,
  selected,
  several,
  lit,
  tinted = false,
  currency,
  note,
  pickTestId,
  onSelect,
  onLook,
}: Readonly<{
  receipt: ReceiptRow;
  selected: boolean;
  /** a tick of several, not a choice of one */
  several: boolean;
  /** lit while its look is open or the list just jumped to it; the light fades out over 600 ms after (user 2026-10-09) */
  lit: boolean;
  /** a suggestion: its group carries the tint, the row's own marks stand out against it */
  tinted?: boolean;
  /** the receipt's own, by `receiptCurrency`; undefined while it is read */
  currency: string | undefined;
  note?: string;
  pickTestId: string;
  onSelect: () => void;
  onLook: () => void;
}>) {
  const { t, lang } = useLang();
  const items = receipt.items?.length ? ` · ${itemCount(receipt.items.length, t)}` : '';
  const light = tinted ? 'bg-surface/70' : 'bg-accent-soft';
  const glow = lit ? `${light} duration-0` : 'duration-[600ms]';
  return (
    <div
      data-testid={`${pickTestId}-row`}
      data-receipt={receipt.id}
      data-peeked={lit ? '1' : undefined}
      className={`border-b transition-colors last:border-0 ${tinted ? 'border-accent/15' : 'border-line-2'} ${glow}`}
    >
      <button
        data-testid={pickTestId}
        aria-pressed={selected}
        onClick={onSelect}
        className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-3 py-3 text-left"
      >
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${tinted ? 'bg-surface' : 'bg-bg-2'}`}>
          <Icon name={sourceIcon(receipt)} size={18} color="var(--m-ink-3)" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-ink">{receiptName(receipt, t('receipt.sourcePhoto'))}</span>
          <span className="block text-[12px] text-ink-4">{`${fmtReceiptDay(receipt.date, lang)}${items}`}</span>
          {note && (
            <span className="mt-0.5 flex items-center gap-1 text-[11px] text-warning" data-testid={`${pickTestId}-attached`}>
              <Icon name="link-variant" size={11} />
              <span className="min-w-0 truncate">{note}</span>
            </span>
          )}
        </span>
        <span className="shrink-0 text-right">
          {currency && (
            <ReceiptFigure
              cents={knownTotal(receipt)}
              sure={receipt.totalSure}
              currency={currency}
              total
              testId={`${pickTestId}-total`}
              className="m-num text-[14px] font-semibold text-ink"
            />
          )}
          <ReceiptState state={receipt.orderState} testId={`${pickTestId}-state`} />
        </span>
        <Icon name={markIcon(selected, several)} size={20} color={selected ? 'var(--m-accent)' : 'var(--m-ink-4)'} />
      </button>
      {/* the look is offered on the chosen row only: one target a row, and the receipt is a tap away before it is attached */}
      {selected && (
        <button
          data-testid={`${pickTestId}-view`}
          onClick={onLook}
          className="m-tap mb-2.5 ml-[60px] flex items-center gap-0.5 border-none bg-transparent p-0 text-[12px] font-semibold text-accent-deep"
        >
          {t('review.receiptView')}
          <Icon name="chevron-right" size={14} color="var(--m-accent-deep)" />
        </button>
      )}
    </div>
  );
}

/** how many of the other receipts are laid out at once; the list grows by as many either way */
const WINDOW = 100;
/** receipts shown above the one a jump lands on, so the person sees it is not the list's start */
const JUMP_LEAD = 2;
const FLASH_MS = 1600;

const dayOf = (iso: string): string => iso.slice(0, 10);

/** the main button: where a keep label is given, marks that are exactly what the payment holds are an answer too */
function ConfirmPick({ testId, count, unchanged, keepLabel, onPick }: Readonly<{ testId: string; count: number; unchanged: boolean; keepLabel?: string; onPick: () => void }>) {
  const { t } = useLang();
  const keeps = unchanged && count > 0 && keepLabel !== undefined;
  const attachLabel = count > 1 ? t('receipt.attachN', { n: count }) : t('receipt.attachPick');
  return (
    <Button className="ml-auto shrink-0" data-testid={testId} disabled={count === 0 || (unchanged && !keeps)} onClick={onPick}>
      {keeps ? keepLabel : attachLabel}
    </Button>
  );
}

export function ReceiptPickSheet({
  open,
  onOpenChange,
  title,
  testIdPrefix,
  pickTestIdPrefix,
  proposal,
  proposalTx,
  candidates,
  all,
  selectedIds,
  attachedIds,
  several,
  together,
  paymentCents,
  noneSelected = false,
  showNone = true,
  noneLabel,
  keepLabel,
  jumpDate,
  currency,
  attachedTo,
  describeTx,
  onAccept,
  onReject,
  onPick,
  context,
  children,
}: Readonly<ReceiptPickSheetProps>) {
  const { t } = useLang();
  const [query, setQuery] = useState('');
  const [party, setParty] = useState<string | null>(null);
  // #496: a look opens the receipt over the list; the receipt outlives the close flag so the peek never empties mid-slide
  const [peeked, setPeeked] = useState<ReceiptRow | null>(null);
  const [peekOpen, setPeekOpen] = useState(false);
  const [chosenIds, setChosenIds] = useState<readonly string[]>(selectedIds);
  const [adding, setAdding] = useState(false);
  const [span, setSpan] = useState({ from: 0, count: WINDOW });
  const [flashId, setFlashId] = useState<string | null>(null);
  const others = useRef<HTMLDivElement>(null);
  const currencyOf = useReceiptCurrencyOf([...candidates, ...all], currency);
  const fresh = useRef<HTMLDivElement>(null);
  // the way to a new receipt opens at the top of a list that may be scrolled far down
  useEffect(() => {
    if (adding) fresh.current?.scrollIntoView?.({ block: 'start' });
  }, [adding]);
  // each opening starts from what the payment holds: a mark or a search left from the card before is not this one's (#733)
  useEffect(() => {
    if (!open) setPeekOpen(false);
    else {
      setChosenIds(selectedIds);
      setAdding(false);
      setFlashId(null);
    }
    // selectedIds is read as it stands when the sheet opens; a host that stages a pick closes the sheet with it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => setSpan({ from: 0, count: WINDOW }), [query, party]);
  useEffect(() => {
    if (!flashId) return undefined;
    others.current?.querySelector(`[data-receipt="${CSS.escape(flashId)}"]`)?.scrollIntoView?.({ block: 'center' });
    const fade = globalThis.setTimeout(() => setFlashId(null), FLASH_MS);
    return () => globalThis.clearTimeout(fade);
  }, [flashId]);

  const parties = useMemo(() => receiptParties(all, t('receipt.sourcePhoto')), [all, t]);
  const suggested = useMemo(() => candidates.filter(receiptFilter(query, party)), [candidates, query, party]);
  // a suggestion is not listed a second time below: "other" is every receipt the group above does not hold
  const rest = useMemo(() => {
    const above = new Set(suggested.map((row) => row.id));
    return filterReceipts(all, query, party).filter((row) => !above.has(row.id));
  }, [all, query, party, suggested]);
  const listed = rest.slice(span.from, span.from + span.count);
  const chosen = useMemo(() => {
    const offered = [...candidates, ...all];
    return chosenIds.flatMap((id) => offered.find((row) => row.id === id) ?? []);
  }, [chosenIds, candidates, all]);
  const filtering = query.trim() !== '' || party !== null;
  const nothingToPick = all.length === 0 && candidates.length === 0 && !proposal;

  const id = (suffix: string): string => `${testIdPrefix}-${suffix}`;
  const pickPrefix = pickTestIdPrefix ?? id('pick');
  const attachedNote = (receiptId: string): string | undefined => {
    const elsewhere = attachedTo?.get(receiptId);
    if (!elsewhere?.length) return undefined;
    const face = elsewhere.length === 1 ? describeTx?.(elsewhere[0]) : undefined;
    return face ? t('receipt.attachedTo', { tx: face }) : t('receipt.attachedToN', { n: elsewhere.length });
  };
  const look = (row: ReceiptRow) => {
    setPeeked(row);
    setPeekOpen(true);
  };
  /** "Attach this one" in the look: the pick lands like the footer's button does — the host closes the picker; of
   *  several it joins what is marked */
  const attach = (row: ReceiptRow) => {
    setPeekOpen(false);
    onPick(several ? [...chosen.filter((other) => other.id !== row.id), row] : [row]);
  };
  const select = (receiptId: string) => {
    if (!several) setChosenIds([receiptId]);
    else setChosenIds(chosenIds.includes(receiptId) ? chosenIds.filter((id) => id !== receiptId) : [...chosenIds, receiptId]);
  };
  // the list runs newest first: the first receipt of that day or before is where the payment's own would stand
  const jump = () => {
    if (!jumpDate || rest.length === 0) return;
    const found = rest.findIndex((row) => dayOf(row.date) <= dayOf(jumpDate));
    const at = found === -1 ? rest.length - 1 : found;
    setSpan({ from: Math.max(0, at - JUMP_LEAD), count: WINDOW });
    setFlashId(rest[at].id);
  };
  const rows = (list: readonly ReceiptRow[], rowPrefix: string, tinted: boolean) =>
    list.map((r) => (
      <ReceiptPickRow
        key={r.id}
        receipt={r}
        selected={chosenIds.includes(r.id)}
        several={several}
        lit={(peekOpen && peeked?.id === r.id) || flashId === r.id}
        tinted={tinted}
        currency={currencyOf(r)}
        note={attachedNote(r.id)}
        pickTestId={`${rowPrefix}-${r.id}`}
        onSelect={() => select(r.id)}
        onLook={() => look(r)}
      />
    ));
  const more = (testId: string, label: string, onMore: () => void) => (
    <button data-testid={testId} onClick={onMore} className="m-tap w-full border-none bg-transparent py-2.5 text-center text-[12px] font-semibold text-accent-deep">
      {label}
    </button>
  );

  const header = (context || all.length > 0) && (
    <div className="flex flex-col gap-2.5">
      {context}
      {/* nothing fetched yet (a photo-only person): no search over an empty list */}
      {all.length > 0 && (
        <>
          {/* #810: the jump acts on the list as the search does, so it stands with it and not among the shop filters */}
          <div className="flex items-center gap-3">
            <SearchField className="min-w-0 flex-1" testId={id('search')} value={query} onChange={setQuery} placeholder={t('review.receiptSearch')} />
            {jumpDate && <JumpToDateButton date={jumpDate} onJump={jump} testId={id('jump')} year className="self-stretch" />}
          </div>
          {parties.length > 1 && (
            <ScrollRow testId={id('parties')} scrollerClassName="gap-2 pb-0.5" pressedFirst>
              <Chip testId={id('party-all')} selected={party === null} onClick={() => setParty(null)}>
                {t('review.receiptEvery')}
              </Chip>
              {parties.map((p) => (
                <Chip key={p.source} testId={id(`party-${p.source}`)} selected={party === p.source} onClick={() => setParty((v) => (v === p.source ? null : p.source))}>
                  {p.label}
                </Chip>
              ))}
            </ScrollRow>
          )}
        </>
      )}
    </div>
  );

  const footer = (
    <div className="flex flex-col gap-2">
      {several && <MarkedLine rows={chosen} currency={currency} paymentCents={paymentCents} testId={id('marked')} />}
      <div className="flex items-center gap-3">
        {showNone && (
          <button
            data-testid={id('none')}
            aria-pressed={noneSelected}
            onClick={() => onPick([])}
            className="m-tap flex min-w-0 items-center gap-1.5 border-none bg-transparent p-0 text-left text-[13px] font-semibold text-ink-3"
          >
            {noneSelected && <Icon name="check-circle" size={15} color="var(--m-accent)" />}
            <span className="min-w-0">{noneLabel ?? t('receipt.without')}</span>
          </button>
        )}
        <ConfirmPick
          testId={id('confirm')}
          count={chosen.length}
          unchanged={sameIds(chosen.map((row) => row.id), attachedIds)}
          keepLabel={keepLabel}
          onPick={() => onPick(chosen)}
        />
      </div>
    </div>
  );

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        titleAction={
          children && !nothingToPick ? (
            <Button size="sm" variant="outline" data-testid={id('new')} aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
              <Icon name="plus" size={15} />
              {t('receipt.new')}
            </Button>
          ) : undefined
        }
        header={header || undefined}
        footer={footer}
        size="full"
      >
        <div className="flex flex-col gap-3 pt-1" data-testid={id('sheet')}>
          {children && (adding || nothingToPick) && (
            <div ref={fresh} className="flex flex-col gap-3" data-testid={id('new-panel')}>
              {children}
            </div>
          )}
          {proposal && (
            <ReceiptProposalCard
              link={proposal}
              tx={proposalTx}
              currency={currency}
              ids={{ card: id('proposal'), accept: id('accept'), reject: id('reject') }}
              onAccept={onAccept}
              onReject={onReject}
              onOpenReceipt={() => look(linkAsEntry(proposal).data)}
            />
          )}
          {suggested.length > 0 && (
            <>
              <div className="flex items-center gap-1.5 px-1 text-[12px] font-semibold text-accent-deep">
                <Icon name="creation-outline" size={15} color="var(--m-accent-deep)" />
                {proposal ? t('review.receiptPick') : t('receipt.suggested')}
              </div>
              {together.length > 1 && (
                <p className="px-1 text-[12px] leading-snug text-ink-3" data-testid={id('together')}>
                  {t('receipt.together', { n: together.length })}
                </p>
              )}
              <div className="overflow-hidden rounded-card border border-accent/15 bg-accent-soft" data-testid={`${pickPrefix}-list`}>
                {rows(suggested, pickPrefix, true)}
              </div>
            </>
          )}
          {all.length > 0 && (
            <>
              <div className="flex items-baseline justify-between gap-3 px-1 pt-1 text-[12px]">
                <span className="font-semibold text-ink-3">{t(suggested.length > 0 ? 'receipt.others' : 'review.receiptAll')}</span>
                <span className="text-ink-4" data-testid={id('count')}>
                  {filtering ? t('receipt.countOf', { n: rest.length + suggested.length, total: all.length }) : t('receipt.inLibrary', { n: all.length })}
                </span>
              </div>
              {listed.length > 0 ? (
                <div ref={others} data-testid={id('all-list')}>
                  {span.from > 0 &&
                    more(id('newer'), t('receipt.showNewer'), () =>
                      setSpan((s) => ({ from: Math.max(0, s.from - WINDOW), count: s.count + Math.min(WINDOW, s.from) })),
                    )}
                  {rows(listed, id('all'), false)}
                  {span.from + span.count < rest.length && more(id('older'), t('receipt.showOlder'), () => setSpan((s) => ({ ...s, count: s.count + WINDOW })))}
                </div>
              ) : (
                <p className="px-1 py-4 text-center text-[12px] text-ink-4" data-testid={id('all-empty')}>
                  {t(filtering || suggested.length === 0 ? 'review.receiptNoneFound' : 'receipt.noOthers')}
                </p>
              )}
            </>
          )}
        </div>
      </Sheet>
      <ReceiptPeekSheet
        open={open && peekOpen}
        onOpenChange={setPeekOpen}
        receipt={peeked}
        currency={currency}
        onPick={peeked && !attachedIds.includes(peeked.id) ? attach : undefined}
        testIdPrefix={id('peek')}
      />
    </>
  );
}
