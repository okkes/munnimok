import { useCallback, useRef, useState } from 'react';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { MAX_RECEIPT_PICTURES } from '@/application/receiptFiles';
import { useQuery } from '@/db/useQuery';
import { getApiCapabilities } from '@/lib/api';
import { downscaleImage } from '@/lib/image';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { ReceiptCaptureRungs } from './ReceiptCapture';
import { receiptAutoRead } from './receiptAi';

interface Shot {
  key: number;
  file: File;
  /** a small copy to show; null until made (or when the picture cannot be drawn here) */
  thumb: string | null;
}

export interface ReceiptShots {
  shots: readonly Shot[];
  add: (file: File) => void;
  remove: (key: number) => void;
  clear: () => void;
}

const withThumb =
  (key: number, thumb: string) =>
  (shots: Shot[]): Shot[] =>
    shots.map((shot) => (shot.key === key ? { ...shot, thumb } : shot));

/** #722: the pictures of ONE receipt, gathered before it is kept — a long receipt in parts, in the order taken */
export function useReceiptShots(): ReceiptShots {
  const [shots, setShots] = useState<Shot[]>([]);
  const next = useRef(0);
  const add = useCallback((file: File) => {
    next.current += 1;
    const key = next.current;
    setShots((current) => (current.length >= MAX_RECEIPT_PICTURES ? current : [...current, { key, file, thumb: null }]));
    void downscaleImage(file, 320, 0.7)
      .then((thumb) => setShots(withThumb(key, thumb)))
      .catch(() => undefined);
  }, []);
  const remove = useCallback((key: number) => setShots((current) => current.filter((shot) => shot.key !== key)), []);
  const clear = useCallback(() => setShots([]), []);
  return { shots, add, remove, clear };
}

/** "Read receipt" where the pictures are read the moment they are kept, else "Keep receipt" */
export function useKeepLabel(): string {
  const { t } = useLang();
  const { store } = useData();
  const reader = useQuery(store, async () => (await getApiCapabilities()).receiptAi === true, []) === true;
  return t(reader && receiptAutoRead() ? 'receipt.shots.read' : 'receipt.shots.keep');
}

function ShotTile({ shot, index, testIdPrefix, busy, onRemove }: Readonly<{ shot: Shot; index: number; testIdPrefix: string; busy: boolean; onRemove: () => void }>) {
  const { t } = useLang();
  return (
    <div className="relative h-28 w-20 shrink-0 overflow-hidden rounded-input border border-line bg-bg-2" data-testid={`${testIdPrefix}-shot-${index}`}>
      {shot.thumb ? (
        <img src={shot.thumb} alt={t('receipt.shots.part', { n: index + 1 })} className="h-full w-full object-cover" />
      ) : (
        <span className="flex h-full w-full items-center justify-center text-ink-4">
          <Icon name="image-outline" size={22} />
        </span>
      )}
      <span className="absolute top-1 left-1 rounded-full bg-surface px-1.5 text-[10px] leading-4 font-semibold text-ink">{index + 1}</span>
      <button
        data-testid={`${testIdPrefix}-shot-remove-${index}`}
        aria-label={t('receipt.shots.remove', { n: index + 1 })}
        disabled={busy}
        onClick={onRemove}
        className="m-tap absolute top-0.5 right-0.5 flex h-7 w-7 items-center justify-center rounded-full border-none bg-transparent p-0 text-ink"
      >
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-surface shadow-sm">
          <Icon name="close" size={13} />
        </span>
      </button>
    </div>
  );
}

// #722: no picture yet: the capture rungs as ever. With pictures: them in order (each can go again), the rungs to add
// another, and the one button that keeps them — together, as one receipt, read once
export function ReceiptShotsStep({
  testIdPrefix,
  shots,
  busy,
  doneLabel,
  onDone,
  onConnections,
}: Readonly<{
  testIdPrefix: string;
  shots: ReceiptShots;
  busy: boolean;
  doneLabel: string;
  onDone: (files: File[]) => void;
  onConnections?: () => void;
}>) {
  const { t } = useLang();
  const taken = shots.shots;
  const full = taken.length >= MAX_RECEIPT_PICTURES;
  return (
    <>
      {taken.length > 0 && (
        <div className="flex flex-col gap-2" data-testid={`${testIdPrefix}-shots`}>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {taken.map((shot, index) => (
              <ShotTile key={shot.key} shot={shot} index={index} testIdPrefix={testIdPrefix} busy={busy} onRemove={() => shots.remove(shot.key)} />
            ))}
          </div>
          <p className="px-1 text-left text-[12px] leading-snug text-ink-4" data-testid={`${testIdPrefix}-shots-hint`}>
            {t(full ? 'receipt.shots.full' : 'receipt.shots.hint', { n: MAX_RECEIPT_PICTURES })}
          </p>
        </div>
      )}
      {!full && (
        <ReceiptCaptureRungs
          testIdPrefix={testIdPrefix}
          busy={busy}
          multiple
          more={taken.length > 0}
          onFile={shots.add}
          onConnections={taken.length === 0 ? onConnections : undefined}
        />
      )}
      {taken.length > 0 && (
        <Button className="w-full" data-testid={`${testIdPrefix}-shots-done`} disabled={busy} onClick={() => onDone(taken.map((shot) => shot.file))}>
          {doneLabel}
        </Button>
      )}
    </>
  );
}
