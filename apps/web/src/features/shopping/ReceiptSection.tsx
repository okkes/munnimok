import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { useQuery } from '@/db/useQuery';
import { receiptImageIds, useReceiptFiles } from '@/application/receiptFiles';
import { isTwin, useReceiptOps } from '@/application/receipts';
import { useProposedMatches, useTxReceiptEntries } from '@/application/receiptLinks';
import type { ReceiptEntry } from '@/application/receiptLinks';
import { useAttachableReceipts } from '@/application/connections';
import { useReceiptConverter } from '@/application/receiptMatching';
import { useSpaceTransactions } from '@/application/transactions';
import { correctionsOf, preferredItems } from '@/domain/linePreferences';
import type { LineReading } from '@/domain/linePreferences';
import { leftoverCat, picksSpread, picksStandAll, receiptLines, suggestedPicks, txMoneyOf, unpricedLines } from '@/domain/receiptCats';
import type { TxMoney } from '@/domain/receiptCats';
import { foreignTotal, inOtherCurrency, knownTotal, receiptSetFor } from '@/domain/storeReceipts';
import { useCategories } from '@/features/categories/useCategories';
import { AUTO_DAYS } from '@/features/review/reviewReceipt';
import { partyName } from '@/features/connectors/logos';
import type { ReceiptRow, TxSplitCat } from '@/db/types';
import type { SpaceTx } from '@/db/joined';
import { getApiCapabilities } from '@/lib/api';
import { Icon } from '@/ui/Icon';
import { ReceiptAiRead } from './ReceiptAiRead';
import type { ReceiptReadOutcome } from './receiptAi';
import { ReceiptCatsSheet } from './ReceiptCatsSheet';
import type { CatsPicks, CatsReceipt } from './ReceiptCatsSheet';
import { ReceiptFigure } from './ReceiptFigure';
import { ReceiptState } from './ReceiptState';
import { ReceiptShotsStep, useKeepLabel, useReceiptShots } from './ReceiptShots';
import { ReceiptItems, filedLines } from './ReceiptItems';
import { DuplicateNote, OfferedTwinNote, useDuplicateKeeper } from './ReceiptDuplicate';
import { markFreshPhoto, receiptPhotoCleanup } from './receiptAi';
import { ReceiptPickSheet, ReceiptProposalCard } from './ReceiptPickSheet';
import { attachedElsewhere, candidatesFor, describeTxFor, itemCount, suggestionsFor } from './receiptPick';
import { useFileByReceipt } from './useFileByReceipt';
import { useReceiptCurrencyOf } from './useReceiptCurrency';
import { useLineReading } from './useLineReading';

// the ranking lives in receiptPick.ts so the review's helpers share it without importing this component
export { rankForTx } from './receiptPick';

/** more lines than this fold away: a long receipt must not bury the rest of the transaction */
const CARD_LINES = 8;
const NO_PICTURES: string[] = [];

function AttachedReceiptCard({
  receipt,
  currency,
  chosen,
  onOpen,
  doors,
  onRead,
  freshId,
}: Readonly<{
  receipt: ReceiptRow;
  /** the receipt's own, by `receiptCurrency` */
  currency: string;
  /** what the space filed the lines under on this payment */
  chosen?: ReadonlyMap<number, string>;
  onOpen: () => void;
  /** #806: the payment's doors for all its receipts, under the last card */
  doors?: ReactNode;
  /** #648: a photo can be read where it was taken — absent where there is no reader or the receipt is not the person's to change */
  onRead?: (outcome: ReceiptReadOutcome) => Promise<void>;
  freshId?: string;
}>) {
  const { t } = useLang();
  const photo = receipt.source === 'photo';
  const who = receiptWho(receipt, t);
  const items = receipt.items?.length ? ` · ${itemCount(receipt.items.length, t)}` : '';
  const pictures = useReceiptFiles(receiptImageIds(receipt)) ?? NO_PICTURES;
  const picture = pictures[0];
  const shownItems = preferredItems(receipt, useLineReading(useCategories()));
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      <button data-testid="receipt-card" data-receipt={receipt.id} onClick={onOpen} className="m-tap block w-full border-none bg-transparent p-0 text-left">
        {picture && (
          <span className="relative block">
            <img src={picture} alt={t('receipt.title')} className="max-h-40 w-full object-cover" data-testid="receipt-card-picture" />
            {pictures.length > 1 && (
              <span className="absolute right-2 bottom-2 flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[11px] font-semibold text-ink shadow-sm" data-testid="receipt-card-pictures">
                <Icon name="image-multiple-outline" size={13} />
                {pictures.length}
              </span>
            )}
          </span>
        )}
        <span className="flex items-center gap-2 px-4 py-2.5">
          <Icon name={photo ? 'camera-outline' : 'storefront-outline'} size={15} color="var(--m-ink-3)" />
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">{`${who}${items}`}</span>
          <span className="shrink-0 text-right">
            <ReceiptFigure cents={knownTotal(receipt)} sure={receipt.totalSure} currency={currency} total testId="receipt-card-total" className="m-num text-[12px] font-semibold text-ink" />
            <ReceiptState state={receipt.orderState} testId="receipt-card-state" />
          </span>
        </span>
      </button>
      {!!shownItems?.length && (
        <div className="border-t border-line-2 px-4" data-testid="receipt-card-items">
          <ReceiptItems items={shownItems} currency={currency} lineCats={receipt.lineCats} chosen={chosen} testIdPrefix="receipt-card" limit={CARD_LINES} />
        </div>
      )}
      {doors}
      {photo && picture && onRead && <ReceiptAiRead variant="row" testIdPrefix="receipt-card-ai" receiptId={receipt.id} images={pictures} hasItems={!!receipt.items?.length} freshId={freshId} onRead={onRead} />}
    </div>
  );
}

const DOOR = 'm-tap flex w-full items-center justify-center gap-1.5 border-0 border-t border-line-2 bg-transparent py-2 text-[12px] font-medium text-accent-deep';

/** one door for all the payment's receipts: categorise by their lines, and add or change them */
function ReceiptDoors({ onCategorise, onChange }: Readonly<{ onCategorise?: () => void; onChange: () => void }>) {
  const { t } = useLang();
  return (
    <>
      {onCategorise && (
        <button data-testid="receipt-categorise" onClick={onCategorise} className={DOOR}>
          <Icon name="shape-outline" size={14} />
          {t('receiptcats.door')}
        </button>
      )}
      <button data-testid="receipt-change" onClick={onChange} className={DOOR}>
        <Icon name="swap-horizontal" size={14} />
        {t('receipt.addOrChange')}
      </button>
    </>
  );
}

/** a receipt the payment holds, with what reading it may turn up (a second copy of one kept before) */
function HeldReceipt({
  entry,
  tx,
  currency,
  readable,
  doors,
  onOpen,
}: Readonly<{ entry: ReceiptEntry; tx: SpaceTx; currency: string; readable: boolean; doors?: ReactNode; onOpen: () => void }>) {
  const [dupNote, setDupNote] = useState<'same' | 'updated' | null>(null);
  const dup = useDuplicateKeeper(entry, (_kept, updated) => setDupNote(updated ? 'updated' : 'same'), 'receipt-card-dup');
  const storedPicks = entry.picks?.[tx.id];
  const chosen = useMemo(() => filedLines(storedPicks, entry.data.items, tx), [storedPicks, entry.data.items, tx]);
  return (
    <div className="flex flex-col gap-2">
      <AttachedReceiptCard
        receipt={entry.data}
        currency={currency}
        chosen={chosen}
        onOpen={onOpen}
        doors={doors}
        onRead={readable ? dup.keep : undefined}
        freshId={entry.linkId}
      />
      {dup.panel}
      {dupNote && <DuplicateNote updated={dupNote === 'updated'} testId="receipt-card-dup-note" onClose={() => setDupNote(null)} />}
    </div>
  );
}

/** who a receipt is from, as its card and the categorise sheet name it */
export const receiptWho = (receipt: ReceiptRow, t: TFunc): string => (receipt.source === 'photo' ? t('receipt.sourcePhoto') : (receipt.merchant ?? partyName(receipt.source)));

/** using a photo's lines says its reading is right: with that standing order the photo goes */
export const photoGoes = (receipt: ReceiptRow, ops: { canEdit: (receipt: ReceiptRow) => boolean }): boolean =>
  receipt.source === 'photo' && receiptPhotoCleanup() !== 'off' && ops.canEdit(receipt);

/** the receipts are attached, one has lines (a line without its price takes a typed amount), and the payment has money
 *  of the person's own to file by them. #806: several receipts are read together only in the payment's own currency */
function filesByLines(mayFile: boolean, entries: readonly ReceiptEntry[], currency: string, netCents: number): boolean {
  if (!mayFile || netCents <= 0 || entries.length === 0 || entries.some((one) => !one.linkId)) return false;
  if (entries.length > 1 && entries.some((one) => inOtherCurrency(one.data, currency))) return false;
  return entries.some((one) => receiptLines(one.data.items).length + unpricedLines(one.data.items).length > 0);
}

/** the receipts as the categorise sheet reads them: what was filed stands for all of them or for none */
function catsReceipts(entries: readonly ReceiptEntry[], tx: SpaceTx, money: TxMoney, reading: LineReading, t: TFunc): CatsReceipt[] {
  const stand = picksStandAll(entries.map((one) => ({ picks: one.picks?.[tx.id], items: one.data.items })), money.held);
  return entries.map((one) => ({
    key: one.linkId ?? one.data.id,
    header: { who: receiptWho(one.data, t), date: one.data.date, totalCents: knownTotal(one.data), totalSure: one.data.totalSure },
    items: one.data.items,
    lineCats: one.data.lineCats,
    receiptCents: foreignTotal(one.data, tx.currency),
    initial: stand ? (one.picks?.[tx.id] ?? []) : [],
    suggestions: new Map(suggestedPicks(one.data, reading).map((pick) => [pick.line, pick.catId])),
  }));
}

/** one attach sheet serves the empty state and Change; the attached receipts lead it, marked */
export function ReceiptSection({
  tx,
  onCategorise,
}: Readonly<{
  tx: SpaceTx;
  /** #567: the transaction can be categorised by its receipt's lines — absent where its categories are not the person's to edit */
  onCategorise?: (entries: TxSplitCat[]) => void;
}>) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store } = useData();
  const canEdit = useCanEdit();
  const aiReader = useQuery(store, async () => (await getApiCapabilities()).receiptAi === true, []) === true;
  const entries = useTxReceiptEntries(tx.id);
  const attachable = useAttachableReceipts();
  const txs = useSpaceTransactions();
  const proposals = useProposedMatches();
  const receiptOps = useReceiptOps();
  const [attachOpen, setAttachOpen] = useState(false);
  const shots = useReceiptShots();
  const doneLabel = useKeepLabel();
  // pictures not kept are let go with the sheet
  const [twin, setTwin] = useState<ReceiptRow | null>(null);
  const openAttach = (open: boolean) => {
    if (!open) {
      shots.clear();
      setTwin(null);
    }
    setAttachOpen(open);
  };
  const [busy, setBusy] = useState(false);
  const [catsOpen, setCatsOpen] = useState(false);
  const cats = useCategories();
  const fileByReceipt = useFileByReceipt();
  /** #567: a receipt that lands on the payment files it by its lines where both say the same amount */
  const attached = (write: Promise<unknown>) => void write.then(() => fileByReceipt(tx.id));

  const money = useMemo(() => txMoneyOf(tx), [tx]);
  const reading = useLineReading(cats);
  const sheetReceipts = useMemo(() => (reading ? catsReceipts(entries ?? [], tx, money, reading, t) : []), [entries, tx, money, reading, t]);
  const categorisable = !!reading && filesByLines(!!onCategorise, entries ?? [], tx.currency, money.netCents);

  const applyPicks = (groups: CatsPicks[]) => {
    if (!onCategorise) return;
    const picks = groups.flatMap((group) => group.picks);
    void receiptOps.setPicksOn(tx.id, groups.map((group) => ({ linkId: group.key, picks: group.picks })));
    const corrections = (entries ?? []).flatMap((one, at) =>
      correctionsOf(one.data, groups.find((group) => group.key === one.linkId)?.picks ?? [], sheetReceipts[at]?.initial ?? [], sheetReceipts[at]?.suggestions ?? new Map()),
    );
    if (corrections.length > 0) void receiptOps.rememberCorrections(corrections);
    onCategorise(picksSpread(picks, money.netCents, leftoverCat(picks, cats)));
    // #648: using a photo's lines is the person saying the reading is right — with that standing order the photo goes
    for (const one of entries ?? []) {
      const used = entries?.length === 1 || groups.some((group) => group.key === one.linkId && group.picks.length > 0);
      if (used && photoGoes(one.data, receiptOps)) void receiptOps.removePhoto(one.data);
    }
  };
  const held = useMemo(() => (entries ?? []).map((one) => one.data), [entries]);
  // #367 §5.7: a fetched receipt that fits this reviewed transaction asks first, while the payment holds none
  const proposal = held.length === 0 ? (proposals ?? []).find((l) => l.proposedTxId === tx.id) : undefined;
  // the attached receipts lead the lists, marked, so none is offered twice; one attached elsewhere stays on offer
  const others = useMemo(() => {
    const ids = new Set(held.map((row) => row.id));
    return (attachable?.rows ?? []).filter((r) => !ids.has(r.id));
  }, [attachable, held]);
  // suggestions: unmatched receipts that fit; the proposal's receipt asks on its own card, not among them (review's rule)
  const convert = useReceiptConverter();
  const candidates = useMemo(() => candidatesFor(tx, attachable, proposal?.receiptId, convert), [tx, attachable, proposal?.receiptId, convert]);
  const elsewhere = useMemo(() => attachedElsewhere(attachable?.attachedTo, tx.id), [attachable, tx.id]);
  // #806: suggested together only while the payment holds none; nothing is attached before the person says so
  const together = useMemo(
    () => (held.length === 0 && !proposal ? (receiptSetFor(tx, candidates, AUTO_DAYS) ?? []) : []),
    [held.length, proposal, tx, candidates],
  );
  const describeTx = useMemo(() => describeTxFor(txs, lang, tx.currency), [txs, lang, tx.currency]);
  const currencyOf = useReceiptCurrencyOf(held, tx.currency);

  const openReceipt = (receiptId: string) => void navigate({ to: '/receipts/$receiptId', params: { receiptId }, search: { from: tx.id } });

  const onFiles = async (files: File[]) => {
    setBusy(true);
    try {
      const kept = await receiptOps.attachPhoto(tx, files);
      // #726: a picture kept before stores nothing; the sheet says which receipt holds it
      if (isTwin(kept)) {
        shots.clear();
        setTwin(kept.twinOf);
        return;
      }
      // #806: a payment holds several receipts, so a new photo joins the ones it holds
      markFreshPhoto(kept);
      openAttach(false);
    } finally {
      setBusy(false);
    }
  };

  /** #806: the payment holds exactly the receipts marked; a new one may file it by its lines */
  const pick = (rows: ReceiptRow[]) => {
    openAttach(false);
    const ids = new Set(held.map((row) => row.id));
    const write = receiptOps.holdReceipts(tx.id, (entries ?? []).flatMap((one) => (one.linkId ? [one.linkId] : [])), rows);
    if (rows.some((row) => !ids.has(row.id))) attached(write);
    else void write;
  };

  if (entries === undefined) return null;
  // #496: the attached receipts lead with one more beside them, as a set suggested together does; nothing attached
  // shows the best three (#542)
  const leading = held.length > 0 ? held : candidates.filter((row) => together.includes(row.id));
  const suggested = suggestionsFor(leading, candidates);
  const all = [...held, ...others];
  const heldIds = held.map((row) => row.id);

  return (
    <>
      <div className="m-cap mt-5 mb-1 px-1">{t('receipt.title')}</div>
      {proposal && (
        <ReceiptProposalCard
          className="mb-2"
          link={proposal}
          currency={tx.currency}
          ids={{ card: 'receipt-proposal', accept: 'receipt-proposal-accept', reject: 'receipt-proposal-reject' }}
          onAccept={(link) => attached(receiptOps.acceptMatch(link))}
          onReject={(link) => void receiptOps.rejectMatch(link)}
        />
      )}
      {held.length === 0 ? (
        <button
          data-testid="receipt-empty"
          onClick={() => setAttachOpen(true)}
          className="m-tap flex w-full items-center gap-3 rounded-card border border-dashed border-line bg-surface px-4 py-3 text-left"
        >
          <Icon name="receipt-text-plus-outline" size={18} color="var(--m-accent-deep)" />
          <span className="min-w-0 flex-1 text-[13px] font-medium text-accent-deep">{t('receipt.attach')}</span>
          {suggested.length > 0 && (
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-accent-deep" data-testid="receipt-candidate-count">
              {suggested.length}
            </span>
          )}
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          {entries.map((one, at) => {
            const shownIn = currencyOf(one.data);
            return (
              shownIn && (
                <HeldReceipt
                  key={one.data.id}
                  entry={one}
                  tx={tx}
                  currency={shownIn}
                  readable={aiReader && canEdit && receiptOps.canEdit(one.data)}
                  onOpen={() => openReceipt(one.data.id)}
                  doors={at === entries.length - 1 ? <ReceiptDoors onCategorise={categorisable ? () => setCatsOpen(true) : undefined} onChange={() => setAttachOpen(true)} /> : undefined}
                />
              )
            );
          })}
        </div>
      )}
      <ReceiptCatsSheet
        open={catsOpen}
        onOpenChange={setCatsOpen}
        receipts={sheetReceipts}
        currency={tx.currency}
        netCents={money.netCents}
        settledCents={money.settledCents}
        onApply={applyPicks}
      />

      <ReceiptPickSheet
        open={attachOpen}
        onOpenChange={openAttach}
        title={t('receipt.attach')}
        testIdPrefix="receipt-pick"
        pickTestIdPrefix="receipt-pick"
        proposal={proposal}
        proposalTx={proposal ? tx : undefined}
        candidates={suggested}
        all={all}
        selectedIds={held.length > 0 ? heldIds : together}
        attachedIds={heldIds}
        several
        together={together}
        paymentCents={Math.abs(tx.amountCents)}
        showNone={held.length > 0}
        noneLabel={t('review.receiptNoneOption')}
        jumpDate={tx.date}
        currency={tx.currency}
        attachedTo={elsewhere}
        describeTx={describeTx}
        onAccept={(link) => {
          attached(receiptOps.acceptMatch(link));
          openAttach(false);
        }}
        onReject={(link) => {
          void receiptOps.rejectMatch(link);
          openAttach(false);
        }}
        onPick={pick}
      >
        {twin && (
          <OfferedTwinNote
            twin={twin}
            testIdPrefix="receipt"
            attachedIds={heldIds}
            offered={all}
            onUse={() => pick([...held, twin])}
          />
        )}
        <ReceiptShotsStep
          testIdPrefix="receipt"
          shots={shots}
          busy={busy}
          doneLabel={doneLabel}
          onDone={(files) => void onFiles(files)}
          onConnections={() => void navigate({ to: '/connections' })}
        />
      </ReceiptPickSheet>
    </>
  );
}
