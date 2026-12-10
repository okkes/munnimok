import { useEffect, useRef } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { isNativeApp, takeNativePhoto } from '@/lib/platform';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Icon } from '@/ui/Icon';
import { useScanKeeper } from './ReceiptQuickAdd';
import { TwinNote } from './ReceiptDuplicate';
import { ReceiptShotsStep, useKeepLabel, useReceiptShots } from './ReceiptShots';

// #648: where the app icon's "Scan a receipt" lands (munni://scan, the installed web app's shortcut): the camera at
// once where the shell can open it; a browser opens no camera without a tap, so there it is one tap away
export function ReceiptScanScreen() {
  const { t } = useLang();
  const navigate = useNavigate();
  const shots = useReceiptShots();
  const doneLabel = useKeepLabel();
  const { busy, refused, twin, keep, openTwin } = useScanKeeper({ replace: true, onTwin: shots.clear });
  // #723: each use of the shortcut is an arrival of its own, also onto this screen while it is open
  const { at = '' } = useSearch({ strict: false }) as { at?: string };
  const opened = useRef<string | null>(null);
  const { add } = shots;

  useEffect(() => {
    if (opened.current === at || !isNativeApp()) return;
    opened.current = at;
    void takeNativePhoto('CAMERA').then((file) => file && add(file));
  }, [add, at]);

  // opened from the icon there is nothing to go back to
  const back = () => (window.history.length > 1 ? window.history.back() : void navigate({ to: '/' }));

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-receipt-scan">
      <AppBar
        title={t('receipt.scan.title')}
        leading={
          <IconButton label={t('action.back')} testId="receipt-scan-back" onClick={back}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto px-6 pb-16 text-center">
        {shots.shots.length === 0 && <Icon name="receipt-text-outline" size={44} color="var(--m-ink-4)" />}
        <p className="max-w-sm text-[13px] leading-snug text-ink-3">{t('receipt.scan.body')}</p>
        <div className="flex w-full max-w-sm flex-col gap-3">
          <ReceiptShotsStep testIdPrefix="receipt-scan" shots={shots} busy={busy} doneLabel={doneLabel} onDone={(files) => void keep(files)} />
        </div>
        {twin && (
          <div className="w-full max-w-sm">
            <TwinNote twin={twin} testIdPrefix="receipt-scan" onOpen={() => openTwin(twin)} />
          </div>
        )}
        {refused && (
          <p className="max-w-sm text-[12px] leading-snug text-negative" data-testid="receipt-scan-refused">
            {t('receipt.quick.offline')}
          </p>
        )}
      </div>
    </div>
  );
}
