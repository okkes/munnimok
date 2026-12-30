import { useEffect, useRef, useState } from 'react';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { holdPhotoRead, isPending, notePhotoReadLost, openPhotoRead, pendingPhotoReads, settlePhotoRead } from '@/application/photoReads';
import { useQuery } from '@/db/useQuery';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { outcomeOf, photoReadTaken, readReceiptPhotos, receiptAiChoice, setReceiptAiChoice, takeFreshPhoto, useFreshPhoto } from './receiptAi';
import type { ReceiptReadOutcome, ReceiptReadReply, ReceiptReadState } from './receiptAi';

/** #567: the one-time notice naming what goes to the reader; "no" is remembered. One answer covers photos and lines,
 *  so the notice names what the place it is asked from would send: `lines` where no photo is involved */
export function ReceiptAiConsentSheet({
  open,
  onOpenChange,
  onAnswer,
  what = 'photo',
}: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; onAnswer: (agreed: boolean) => void; what?: 'photo' | 'lines' }>) {
  const { t } = useLang();
  const answer = (agreed: boolean) => {
    setReceiptAiChoice(agreed ? 'yes' : 'no');
    onOpenChange(false);
    onAnswer(agreed);
  };
  const lines = what === 'lines';
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('receipt.ai.askTitle')} size="form">
      <div className="flex flex-col gap-3 pt-1" data-testid="receipt-ai-ask">
        <p className="text-[13px] leading-snug text-ink-2">{t(lines ? 'receipt.ai.askBodyLines' : 'receipt.ai.askBody')}</p>
        <p className="text-[12px] leading-snug text-ink-3">{t(lines ? 'receipt.ai.askKeepLines' : 'receipt.ai.askKeep')}</p>
        <Button data-testid="receipt-ai-yes" onClick={() => answer(true)}>
          {t('receipt.ai.askYes')}
        </Button>
        <Button variant="outline" data-testid="receipt-ai-no" onClick={() => answer(false)}>
          {t(lines ? 'receipt.ai.askNoLines' : 'receipt.ai.askNo')}
        </Button>
      </div>
    </Sheet>
  );
}

/** what a reading that came to nothing says; nothing for one that worked */
function useReadFailure(reply: ReceiptReadReply | null): string | undefined {
  const { t, lang } = useLang();
  if (!reply || reply.state === 'ok') return undefined;
  const when = reply.until ? new Date(reply.until).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'long' }) : '';
  const note: Partial<Record<ReceiptReadReply['state'], string>> = {
    limited: t('receipt.ai.limited', { when }),
    capped: t('receipt.ai.capped', { when }),
    unreadable: t('receipt.ai.unreadable'),
    unavailable: t('receipt.ai.unavailable'),
  };
  return note[reply.state];
}

export interface ReceiptReading {
  busy: boolean;
  /** what the last reading came to, where that is something to tell */
  state: ReceiptReadState | undefined;
  failure: string | undefined;
  read: (images: readonly string[]) => Promise<void>;
}

/** shared with the retake (#721), which reads the pictures it has just stored rather than the ones on screen. Every try
 *  goes out under the id kept for these pictures, so a read whose answer was lost is never paid twice */
export function useReceiptReading(receiptId: string, onRead: (outcome: ReceiptReadOutcome) => Promise<void>): ReceiptReading {
  const { t } = useLang();
  const { store, spaceId } = useData();
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ReceiptReadReply | null>(null);
  const reading = useRef(false);
  const failure = useReadFailure(reply);
  // read from the device, not from this visit: it stands after a restart, and goes when the answer arrives by itself
  const lost = useQuery(store, async () => (await pendingPhotoReads(store))[receiptId]?.lost === 1, [receiptId]) === true;
  const ask = async (images: readonly string[]) => {
    const pending = await openPhotoRead(store, receiptId, spaceId);
    await holdPhotoRead(receiptId, async () => {
      // its answer arrived by itself while this one waited its turn
      if (!(await isPending(store, pending))) return;
      const answer = await readReceiptPhotos(images, pending.id);
      try {
        if (answer.state === 'lost') return await notePhotoReadLost(store, pending);
        if (answer.state === 'ok' && answer.receipt) await onRead(outcomeOf(answer.receipt));
        await settlePhotoRead(store, pending);
      } catch {
        // a reading that could not be written is one that did not arrive: the read stands, and is asked for again
        return await notePhotoReadLost(store, pending).catch(() => undefined);
      }
      setReply(answer);
      if (answer.state === 'ok' || answer.state === 'unreadable') photoReadTaken(pending.id);
    });
  };
  const read = async (images: readonly string[]) => {
    if (reading.current) return;
    reading.current = true;
    setBusy(true);
    setReply(null);
    try {
      await ask(images);
    } finally {
      reading.current = false;
      setBusy(false);
    }
  };
  if (lost && !busy) return { busy, state: 'lost', failure: t('receipt.ai.lost'), read };
  return { busy, state: reply?.state, failure, read };
}

/** #721: a reading takes the place of lines a person may have corrected by hand — said before it happens */
export function ReplaceReadingAsk({
  testIdPrefix,
  body,
  yesLabel,
  inCard = false,
  busy = false,
  onYes,
  onNo,
}: Readonly<{ testIdPrefix: string; body: string; yesLabel: string; inCard?: boolean; busy?: boolean; onYes: () => void; onNo: () => void }>) {
  const { t } = useLang();
  return (
    <div
      className={`flex flex-col gap-2 text-left ${inCard ? 'border-t border-line-2 px-4 py-3' : 'rounded-card border border-line bg-surface p-3'}`}
      data-testid={`${testIdPrefix}-ask`}
    >
      <p className="text-[13px] font-semibold text-ink">{t('receipt.replace.title')}</p>
      <p className="text-[12px] leading-snug text-ink-3">{body}</p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" className="flex-1" data-testid={`${testIdPrefix}-no`} disabled={busy} onClick={onNo}>
          {t('action.cancel')}
        </Button>
        <Button size="sm" className="flex-1" data-testid={`${testIdPrefix}-yes`} disabled={busy} onClick={onYes}>
          {yesLabel}
        </Button>
      </div>
    </div>
  );
}

// #648: `freshId` names a photo taken a moment ago — with the standing order on, it is read without the button
export function ReceiptAiRead({
  receiptId,
  images,
  hasItems,
  onRead,
  freshId,
  variant = 'button',
  testIdPrefix = 'receipt-ai',
}: Readonly<{
  receiptId: string;
  images: readonly string[];
  hasItems: boolean;
  onRead: (outcome: ReceiptReadOutcome) => Promise<void>;
  freshId?: string;
  /** 'row' sits inside a card, under its other doors */
  variant?: 'button' | 'row';
  /** the card's door stands beside the receipt screen's in a desktop window: each keeps its own ids */
  testIdPrefix?: string;
}>) {
  const { t } = useLang();
  const [asking, setAsking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // the person's say, mirrored so the off-switch shows and hides without a reload
  const [agreed, setAgreed] = useState(() => receiptAiChoice() === 'yes');
  const { busy, state, failure: failed, read: readImages } = useReceiptReading(receiptId, onRead);
  const fresh = useFreshPhoto(freshId);
  const read = () => readImages(images);

  // the mark is taken once, so a second look at the same receipt reads nothing by itself
  useEffect(() => {
    if (fresh && freshId && images.length > 0 && takeFreshPhoto(freshId)) void read();
    // deliberately on the mark and the photo's arrival only: `read` is a fresh function every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, freshId, images.length]);

  const go = () => {
    setConfirming(false);
    if (receiptAiChoice() === 'yes') void read();
    else setAsking(true);
  };
  // #721: reading again replaces lines a person may have corrected: asked first
  const start = () => {
    if (hasItems) setConfirming(true);
    else go();
  };

  const doorLabel = t(hasItems ? 'receipt.ai.readAgain' : 'receipt.ai.read');

  return (
    <>
      {variant === 'row' ? (
        <button
          data-testid={`${testIdPrefix}-read`}
          disabled={busy}
          onClick={start}
          className="m-tap flex w-full items-center justify-center gap-1.5 border-0 border-t border-line-2 bg-transparent py-2 text-[12px] font-medium text-accent-deep disabled:text-ink-4"
        >
          <Icon name={busy ? 'progress-clock' : 'text-recognition'} size={14} />
          {busy ? t('receipt.ai.busy') : doorLabel}
        </button>
      ) : (
        <Button variant="outline" className="w-full" data-testid={`${testIdPrefix}-read`} disabled={busy} onClick={start}>
          {busy ? t('receipt.ai.busy') : doorLabel}
        </Button>
      )}
      {confirming && !busy && (
        <ReplaceReadingAsk
          testIdPrefix={`${testIdPrefix}-again`}
          body={t('receipt.replace.again')}
          yesLabel={t('receipt.ai.readAgain')}
          inCard={variant === 'row'}
          onYes={go}
          onNo={() => setConfirming(false)}
        />
      )}
      {failed && (
        <p
          className={`text-center text-[12px] leading-snug text-ink-3 ${variant === 'row' ? 'border-t border-line-2 px-4 py-2' : ''}`}
          data-testid={`${testIdPrefix}-note`}
          data-state={state}
        >
          {failed}
        </p>
      )}
      {agreed && variant === 'button' && (
        <p className="text-center text-[11px] leading-snug text-ink-3" data-testid="receipt-ai-on">
          {t('receipt.ai.onNote')}{' '}
          <button
            data-testid="receipt-ai-off"
            onClick={() => {
              setReceiptAiChoice('no');
              setAgreed(false);
            }}
            className="m-tap border-none bg-transparent p-0 text-[11px] font-medium text-accent-deep underline"
          >
            {t('receipt.ai.turnOff')}
          </button>
        </p>
      )}
      <ReceiptAiConsentSheet
        open={asking}
        onOpenChange={setAsking}
        onAnswer={(yes) => {
          setAgreed(yes);
          if (yes) void read();
        }}
      />
    </>
  );
}
