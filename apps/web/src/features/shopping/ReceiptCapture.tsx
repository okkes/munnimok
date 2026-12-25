import { useRef, useState } from 'react';
import { useLang } from '@/i18n';
import { isNativeApp, takeNativePhoto } from '@/lib/platform';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { WebcamCaptureSheet, useWebcamDoor } from '@/ui/WebcamCaptureSheet';

/** a phone (or the native shell) opens its own camera for "take a photo"; a desktop has the webcam rung instead */
const touchFirst = (): boolean => isNativeApp() || (typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)')?.matches);

// #496: a phone offers take photo + upload, a desktop upload + webcam (#160)
// the connections door only where leaving is affordable
export function ReceiptCaptureRungs({
  testIdPrefix,
  busy,
  onFile,
  onConnections,
  multiple = false,
  more = false,
}: Readonly<{
  testIdPrefix: string;
  busy: boolean;
  /** once per picture, in the order picked */
  onFile: (file: File) => void;
  /** the stores door — absent where leaving would drop a flow (the review, the bulk walk) */
  onConnections?: () => void;
  /** #722: the upload takes several files at once (the parts of a long receipt) */
  multiple?: boolean;
  /** #722: pictures are already taken — the rungs add another */
  more?: boolean;
}>) {
  const { t } = useLang();
  const webcam = useWebcamDoor();
  const [webcamOpen, setWebcamOpen] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const id = (suffix: string): string => `${testIdPrefix}-${suffix}`;
  const phone = touchFirst();
  // the shells use the Camera plugin: the webview <input capture> path crashed on iOS and offered gallery-only on Android
  const viaNative = (source: 'CAMERA' | 'PHOTOS') => void takeNativePhoto(source).then((file) => file && onFile(file));
  const take = () => (isNativeApp() ? viaNative('CAMERA') : cameraRef.current?.click());
  const upload = () => (isNativeApp() ? viaNative('PHOTOS') : uploadRef.current?.click());
  const picked = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = ''; // the same picture twice still reports a change
    for (const file of multiple ? files : files.slice(0, 1)) onFile(file);
  };
  return (
    <>
      <input ref={cameraRef} data-testid={id('file')} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => picked(e.currentTarget)} />
      <input ref={uploadRef} data-testid={id('upload-file')} type="file" accept="image/*" multiple={multiple} className="hidden" onChange={(e) => picked(e.currentTarget)} />
      {/* the "another" labels are too long for half a phone's width in every language: one rung per line */}
      <div className={more ? 'flex flex-col gap-2' : 'flex gap-2'} data-testid={id('rungs')}>
        {phone && (
          <Button variant="outline" className="min-w-0 flex-1" data-testid={id('take-photo')} disabled={busy} onClick={take}>
            <Icon name={more ? 'camera-plus-outline' : 'camera-outline'} size={16} />
            {t(more ? 'receipt.shots.takeMore' : 'receipt.takePhoto')}
          </Button>
        )}
        <Button variant="outline" className="min-w-0 flex-1" data-testid={id('upload')} disabled={busy} onClick={upload}>
          <Icon name="upload-outline" size={16} />
          {t(more ? 'receipt.shots.uploadMore' : 'receipt.upload')}
        </Button>
        {!phone && webcam && (
          <Button variant="outline" className="min-w-0 flex-1" data-testid={id('webcam')} disabled={busy} onClick={() => setWebcamOpen(true)}>
            <Icon name="camera-outline" size={16} />
            {t('webcam.use')}
          </Button>
        )}
      </div>
      {onConnections && (
        <button
          data-testid={id('connections')}
          onClick={onConnections}
          className="m-tap border-none bg-transparent py-1 text-center text-[12px] font-medium text-accent-deep"
        >
          {t('conn.title')}
        </button>
      )}
      <WebcamCaptureSheet open={webcamOpen} onOpenChange={setWebcamOpen} onCapture={onFile} />
    </>
  );
}
