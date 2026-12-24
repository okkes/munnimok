import { useMemo, useRef, useState } from 'react';
import { localDate } from '@/domain/periods';
import { LOCALES, useLang } from '@/i18n';
import { useAttachableReceipts } from '@/application/connections';
import { useProposedMatches, useTxReceiptEntry } from '@/application/receiptLinks';
import { isTwin, useReceiptOps } from '@/application/receipts';
import { useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/db/joined';
import type { ReceiptRow } from '@/db/types';
import { autoReceiptFor } from '@/features/review/reviewReceipt';
import { fmtCents } from '@/lib/money';
import { txTitle } from '@/lib/text';
import { InfoHint } from '@/ui/InfoHint';
import { TwinNote } from './ReceiptDuplicate';
import { ReceiptPickSheet } from './ReceiptPickSheet';
import { ReceiptShotsStep, useKeepLabel, useReceiptShots } from './ReceiptShots';
import { applyPick, attachedElsewhere, candidatesFor, describeTxFor, idsOf, suggestionsFor } from './receiptPick';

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
  const entry = useTxReceiptEntry(tx.id);
  const txs = useSpaceTransactions();
  const ops = useReceiptOps();
  const [busy, setBusy] = useState(false);
  const shots = useReceiptShots();
  const doneLabel = useKeepLabel();
  // #726: a picture kept before stores nothing; this turn stays open with the receipt that holds it on offer
  const [twin, setTwin] = useState<ReceiptRow | null>(null);
  const working = useRef(false);
  const proposal = (proposals ?? []).find((link) => link.proposedTxId === tx.id && !link.txId);
  const candidates = useMemo(() => candidatesFor(tx, attachable, proposal?.receiptId), [tx, attachable, proposal?.receiptId]);
  const elsewhere = useMemo(() => attachedElsewhere(attachable?.attachedTo, tx.id), [attachable, tx.id]);
  const describeTx = useMemo(() => describeTxFor(txs, lang, tx.currency), [txs, lang, tx.currency]);
  const attached = entry?.data ?? null;
  const auto = proposal || attached ? null : autoReceiptFor(tx, candidates);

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
  const pick = (row: ReceiptRow | null) =>
    answer(async () => {
      if (row && proposal?.receiptId === row.id) {
        await ops.acceptMatch(proposal);
        return;
      }
      if (proposal) await ops.rejectMatch(proposal);
      await applyPick(ops, tx.id, entry ?? null, row);
    });

  const context = (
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
  );

  return (
    <ReceiptPickSheet
      open
      onOpenChange={(next) => {
        if (!next) onStop();
      }}
      title={t('receipt.attach')}
      testIdPrefix="receipt-queue"
      jumpDate={tx.date}
      proposal={proposal}
      proposalTx={proposal ? tx : undefined}
      candidates={suggestionsFor(attached ? [attached] : [], candidates)}
      all={attachable?.rows ?? []}
      selectedIds={idsOf(attached?.id ?? auto?.id)}
      attachedIds={idsOf(attached?.id)}
      several={false}
      together={[]}
      paymentCents={Math.abs(tx.amountCents)}
      currency={tx.currency}
      attachedTo={elsewhere}
      describeTx={describeTx}
      onAccept={(link) => void answer(() => ops.acceptMatch(link))}
      // a "no" to the proposal keeps this turn open: another pick, No receipt or Skip follows
      onReject={(link) => void ops.rejectMatch(link)}
      onPick={([row]) => void pick(row ?? null)}
      context={context}
    >
      {twin && (
        <TwinNote
          twin={twin}
          testIdPrefix="receipt-queue"
          onUse={twin.id !== attached?.id && (attachable?.rows ?? []).some((row) => row.id === twin.id) ? () => void pick(twin) : undefined}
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
