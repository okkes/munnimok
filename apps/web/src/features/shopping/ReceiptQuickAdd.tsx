import { useCallback, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { isTwin, useReceiptOps } from '@/application/receipts';
import type { ReceiptPictures } from '@/application/receipts';
import type { ReceiptRow } from '@/db/types';
import { Sheet } from '@/ui/Sheet';
import { ReceiptShotsStep, useKeepLabel, useReceiptShots } from './ReceiptShots';
import { markFreshPhoto } from './receiptAi';
import { TwinNote } from './ReceiptDuplicate';

/** the pictures become one of the person's scans and its own screen opens; `refused` while their scans cannot be reached
 *  yet; `twin` the receipt that already holds this very picture (#726) — nothing new is kept then */
export function useScanKeeper({ replace = false, onKept, onTwin }: { replace?: boolean; onKept?: () => void; onTwin?: () => void } = {}) {
  const navigate = useNavigate();
  const receiptOps = useReceiptOps();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [twin, setTwin] = useState<ReceiptRow | null>(null);

  const keep = useCallback(
    async (pictures: ReceiptPictures) => {
      setBusy(true);
      setRefused(false);
      setTwin(null);
      try {
        const receiptId = await receiptOps.addOwnPhoto(pictures);
        if (isTwin(receiptId)) {
          setTwin(receiptId.twinOf);
          onTwin?.();
          return;
        }
        if (!receiptId) {
          setRefused(true);
          return;
        }
        markFreshPhoto(receiptId);
        onKept?.();
        // from the app icon's shortcut the scan screen is not a place to come back to
        void navigate({ to: '/receipts/$receiptId', params: { receiptId }, search: { scan: '1' }, replace });
      } finally {
        setBusy(false);
      }
    },
    [receiptOps, navigate, replace, onKept, onTwin],
  );
  const openTwin = (receipt: ReceiptRow) => void navigate({ to: '/receipts/$receiptId', params: { receiptId: receipt.id }, replace });
  const forgetTwin = useCallback(() => setTwin(null), []);
  return { busy, refused, twin, keep, openTwin, forgetTwin };
}

// #567: a receipt kept before its transaction exists joins the person's own scans (#648: the spaces they share their
// scans with list it); its amount is what the payment is recognised by when it arrives
export function ReceiptQuickAdd({ open, onOpenChange }: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void }>) {
  const { t } = useLang();
  const shots = useReceiptShots();
  const doneLabel = useKeepLabel();
  // pictures not kept are let go with the sheet, and what was said about them
  const close = (next: boolean) => {
    if (!next) {
      shots.clear();
      keeper.forgetTwin();
    }
    onOpenChange(next);
  };
  const keeper = useScanKeeper({ onKept: () => close(false), onTwin: shots.clear });
  const { busy, refused, twin, keep, openTwin } = keeper;

  return (
    <Sheet open={open} onOpenChange={close} title={t('receipt.quick.title')} size="form">
      <div className="flex flex-col gap-3 pt-1" data-testid="receipt-quick-sheet">
        <p className="px-1 text-[13px] leading-snug text-ink-3">{t('receipt.quick.body')}</p>
        <ReceiptShotsStep testIdPrefix="receipt-quick" shots={shots} busy={busy} doneLabel={doneLabel} onDone={(files) => void keep(files)} />
        {twin && (
          <TwinNote
            twin={twin}
            testIdPrefix="receipt-quick"
            onOpen={() => {
              close(false);
              openTwin(twin);
            }}
          />
        )}
        {refused && (
          <p className="px-1 text-[12px] leading-snug text-negative" data-testid="receipt-quick-refused">
            {t('receipt.quick.offline')}
          </p>
        )}
      </div>
    </Sheet>
  );
}
