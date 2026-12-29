import { useMemo, useRef, useState } from 'react';
import { localDate } from '@/domain/periods';
import { LOCALES, useLang } from '@/i18n';
import { useAttachableReceipts } from '@/application/connections';
import { useProposedMatches, useTxReceiptEntries } from '@/application/receiptLinks';
import { isTwin, useReceiptOps } from '@/application/receipts';
import { useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/db/joined';
import type { ReceiptRow } from '@/db/types';
import { receiptSetFor } from '@/domain/storeReceipts';
import { AUTO_DAYS, autoReceiptFor } from '@/features/review/reviewReceipt';
import { fmtCents } from '@/lib/money';
import { txTitle } from '@/lib/text';
import { InfoHint } from '@/ui/InfoHint';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { TwinNote } from './ReceiptDuplicate';
import { ReceiptPickSheet } from './ReceiptPickSheet';
import { ReceiptShotsStep, useKeepLabel, useReceiptShots } from './ReceiptShots';
import { attachedElsewhere, candidatesFor, describeTxFor, suggestionsFor } from './receiptPick';

function ReceiptQueueStep({
  tx,
  step,
  onAnswered,
  onSkip,
  onStop,
}: Readonly<{ tx: SpaceTx; step: string; onAnswered: () => void; onSkip: () => void; onStop: () => void }>) {
  const { t, lang } = useLang();
  const attachable = useAttachableReceipts();
  const proposals = useProposedMatches();
  const entries = useTxReceiptEntries(tx.id);
  const txs = useSpaceTransactions();
  const ops = useReceiptOps();
  const [busy, setBusy] = useState(false);
  const shots = useReceiptShots();
  const doneLabel = useKeepLabel();
  // #726: a picture kept before stores nothing; this turn stays open with the receipt that holds it on offer
  const [twin, setTwin] = useState<ReceiptRow | null>(null);
  const working = useRef(false);
  const turnedDown = useWriteFailure('receipt-queue-reject');
  const proposal = (proposals ?? []).find((link) => link.proposedTxId === tx.id && !link.txId);
  const candidates = useMemo(() => candidatesFor(tx, attachable, proposal?.receiptId), [tx, attachable, proposal?.receiptId]);
  const elsewhere = useMemo(() => attachedElsewhere(attachable?.attachedTo, tx.id), [attachable, tx.id]);
  const describeTx = useMemo(() => describeTxFor(txs, lang, tx.currency), [txs, lang, tx.currency]);
  const held = useMemo(() => (entries ?? []).map((one) => one.data), [entries]);
  const heldIds = held.map((row) => row.id);
  const auto = proposal || held.length > 0 ? null : autoReceiptFor(tx, candidates);
  // #806: suggested together only where nothing else is: none held, nothing asked, no one receipt that fits
  const together = proposal || held.length > 0 || auto ? [] : (receiptSetFor(tx, candidates, AUTO_DAYS) ?? []);
  const leading = held.length > 0 ? held : candidates.filter((row) => together.includes(row.id));
  let marked = together;
  if (held.length > 0) marked = heldIds;
  else if (auto) marked = [auto.id];
  // the sheet reads its marks once, as it opens: opened before these have landed, a receipt the payment holds stood unmarked
  const ready = entries !== undefined && attachable !== undefined && proposals !== undefined;

  /** `work` answers false when this turn is not over after all */
  const answer = async (work: () => Promise<boolean | void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    let done: boolean | void = true;
    try {
      done = await work();
    } finally {
      working.current = false;
      setBusy(false);
    }
    if (done !== false) onAnswered();
  };
  const keepPictures = (files: File[]) =>
    answer(async () => {
      const kept = await ops.attachPhoto(tx, files);
      if (!isTwin(kept)) return true;
      shots.clear();
      setTwin(kept.twinOf);
      return false;
    });
  /** #806: the payment holds exactly the receipts marked; what munni asked about and the person passed over is turned down */
  const pick = (rows: ReceiptRow[]) =>
    answer(async () => {
      if (rows.length === 1 && proposal?.receiptId === rows[0].id) {
        await ops.acceptMatch(proposal);
        return;
      }
      if (proposal && !rows.some((row) => row.id === proposal.receiptId)) await ops.rejectMatch(proposal);
      await ops.holdReceipts(tx.id, (entries ?? []).flatMap((one) => (one.linkId ? [one.linkId] : [])), rows);
    });

  const context = (
    <>
    <div className="rounded-card border border-accent/40 bg-accent-soft/30 px-3 py-2" data-testid="receipt-queue-context">
      <div className="m-cap flex items-center gap-1 pb-0.5 text-accent-deep">
        <span className="min-w-0 flex-1">
          {t('receipt.queueFor')} · {step}
        </span>
        <InfoHint text={t('receipt.queueWhy')} testId="receipt-queue-why" />
        <button
          data-testid="receipt-queue-skip"
          disabled={busy}
          onClick={onSkip}
          className="m-tap ml-2 border-none bg-transparent p-0 text-[12px] font-semibold tracking-normal text-accent-deep normal-case disabled:opacity-40"
        >
          {t('receipt.queueSkip')}
        </button>
      </div>
      <p className="truncate text-[13px] font-medium text-ink">{txTitle(tx)}</p>
      <p className="text-[12px] text-ink-3">
        {localDate(tx.date).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' })}
        {' · '}
        {fmtCents(tx.amountCents, tx.currency, lang, { sign: true })}
      </p>
    </div>
    {/* the sheet shows its children only while a picture is added: a "no" that was not stored is said here */}
    <WriteFailedNote show={turnedDown.failed} testId="receipt-queue-reject-failed" className="pt-1" />
    </>
  );

  return (
    <ReceiptPickSheet
      open={ready}
      onOpenChange={(next) => {
        if (!next) onStop();
      }}
      title={t('receipt.attach')}
      testIdPrefix="receipt-queue"
      // with a receipt on the payment None takes it off, and says so; leaving it as it is has a button of its own
      noneLabel={held.length > 0 ? t('review.receiptNoneOption') : undefined}
      keepLabel={held.length > 1 ? t('receipt.keepN', { n: held.length }) : t('receipt.keepPick')}
      jumpDate={tx.date}
      proposal={proposal}
      proposalTx={proposal ? tx : undefined}
      candidates={suggestionsFor(leading, candidates)}
      all={attachable?.rows ?? []}
      selectedIds={marked}
      attachedIds={heldIds}
      several
      together={together}
      paymentCents={Math.abs(tx.amountCents)}
      currency={tx.currency}
      attachedTo={elsewhere}
      describeTx={describeTx}
      onAccept={(link) => void answer(() => ops.acceptMatch(link))}
      // a "no" to the proposal keeps this turn open: another pick, No receipt or Skip follows
      onReject={(link) => void turnedDown.run(() => ops.rejectMatch(link))}
      onPick={(rows) => void pick(rows)}
      context={context}
    >
      {twin && (
        <TwinNote
          twin={twin}
          testIdPrefix="receipt-queue"
          onUse={!heldIds.includes(twin.id) && (attachable?.rows ?? []).some((row) => row.id === twin.id) ? () => void pick([...held, twin]) : undefined}
        />
      )}
      <ReceiptShotsStep testIdPrefix="receipt-queue" shots={shots} busy={busy} doneLabel={doneLabel} onDone={(files) => void keepPictures(files)} />
    </ReceiptPickSheet>
  );
}

// #495: a bulk update settles siblings without their own review card, so those whose receipt wants a look
// (receiptsToVerify) get the picker in turn; dismissing the sheet stops the walk
export function BulkReceiptQueue({
  queue,
  onDone,
}: Readonly<{
  queue: readonly SpaceTx[];
  onDone: () => void;
}>) {
  const [index, setIndex] = useState(0);
  const current = queue[index];
  if (!current) return null;
  const next = () => {
    if (index + 1 >= queue.length) onDone();
    else setIndex(index + 1);
  };
  return <ReceiptQueueStep key={current.id} tx={current} step={`${index + 1}/${queue.length}`} onAnswered={next} onSkip={next} onStop={onDone} />;
}
