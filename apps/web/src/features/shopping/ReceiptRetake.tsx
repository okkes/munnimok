import { useEffect, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useReceiptOps } from '@/application/receipts';
import type { ReceiptEntry } from '@/application/receiptLinks';
import { Button } from '@/ui/Button';
import { Sheet } from '@/ui/Sheet';
import { ReplaceReadingAsk, useReceiptReading } from './ReceiptAiRead';
import { ReceiptShotsStep, useReceiptShots } from './ReceiptShots';
import { keepRead } from './keepRead';
import { receiptAiChoice } from './receiptAi';
import { useFileByReceipt } from './useFileByReceipt';

// #721: the receipt keeps its id, so its transactions and what the space decided stay; a reading replaces lines a person
// may have corrected, so that is asked before anything is written
export function ReceiptRetake({ entry, aiReader }: Readonly<{ entry: ReceiptEntry; aiReader: boolean }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const router = useRouter();
  const { retake } = useSearch({ strict: false }) as { retake?: string };
  const open = retake === '1';
  const receiptOps = useReceiptOps();
  const fileByReceipt = useFileByReceipt();
  const shots = useReceiptShots();
  const { clear } = shots;
  const [waiting, setWaiting] = useState<File[] | null>(null);
  const [saving, setSaving] = useState(false);
  const reading = useReceiptReading(entry.data.id, (outcome) => keepRead(receiptOps, fileByReceipt, entry, outcome));
  const receipt = entry.data;
  const readsNow = aiReader && receiptAiChoice() === 'yes';

  // pictures not used are let go with the sheet, however it closed
  useEffect(() => {
    if (open) return;
    clear();
    setWaiting(null);
  }, [open, clear]);

  const openSheet = () => void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, retake: '1' })) as never });
  const close = () => router.history.back();

  const replace = async (files: File[]) => {
    setSaving(true);
    try {
      const images = await receiptOps.replacePhotos(receipt, files);
      close();
      if (readsNow && images.length > 0) await reading.read(images);
    } finally {
      setSaving(false);
    }
  };
  const done = (files: File[]) => {
    if (readsNow && receipt.items?.length) setWaiting(files);
    else void replace(files);
  };

  const busy = saving || reading.busy;
  return (
    <>
      <Button variant="outline" className="w-full" data-testid="receipt-retake" disabled={busy} onClick={openSheet}>
        {reading.busy ? t('receipt.ai.busy') : t('receipt.retake.door')}
      </Button>
      {reading.failure && (
        <p className="text-center text-[12px] leading-snug text-ink-3" data-testid="receipt-retake-note" data-state={reading.state}>
          {reading.failure}
        </p>
      )}
      <Sheet historyEntry={false}
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={t('receipt.retake.title')}
        size="form"
      >
        <div className="flex flex-col gap-3 pt-1" data-testid="receipt-retake-sheet">
          {waiting ? (
            <ReplaceReadingAsk
              testIdPrefix="receipt-retake-replace"
              body={t('receipt.replace.retake')}
              yesLabel={t('receipt.replace.yes')}
              busy={saving}
              onYes={() => void replace(waiting)}
              onNo={close}
            />
          ) : (
            <>
              <p className="px-1 text-[13px] leading-snug text-ink-3">{t('receipt.retake.body')}</p>
              <ReceiptShotsStep
                testIdPrefix="receipt-retake"
                shots={shots}
                busy={saving}
                doneLabel={t(readsNow ? 'receipt.shots.read' : 'receipt.retake.keep')}
                onDone={done}
              />
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}
