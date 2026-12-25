import { useEffect, useRef, useState } from 'react';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { openBackup } from '@/application/backupFile';
import type { OpenedBackup, Progress } from '@/application/backupFile';
import { StoreTrouble } from '@/db/storeFaults';
import { leaveStep, useBackStep } from '@/lib/backStep';
import { reportError } from '@/lib/report';
import { SealedFileError } from '@/lib/sealedFile';
import type { SealedFault } from '@/lib/sealedFile';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';

const FAULT: Record<SealedFault, TranslationKey> = {
  foreign: 'backup.foreign',
  newer: 'backup.newer',
  password: 'backup.wrongPassword', // NOSONAR(S2068) the name of a fault and of its sentence
  damaged: 'backup.fileDamaged',
  unsupported: 'backup.unsupported',
};

function faultKey(err: unknown): TranslationKey {
  if (err instanceof SealedFileError) return FAULT[err.fault];
  if (err instanceof StoreTrouble && err.reason === 'full') return 'store.fullBody';
  return 'backup.restoreFailed';
}

/**
 * A profile out of a backup file. Stands outside the app's data on purpose: it is used where there is none yet. The
 * caller decides where the file goes. It is a step in the history, and still one when `onRestored` is called.
 */
export function RestoreSheet({
  open,
  onClose,
  restore,
  onRestored,
  warning,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  restore: (backup: OpenedBackup, onProgress: Progress) => Promise<void>;
  onRestored: () => void;
  /** what else it costs */
  warning?: string;
}>) {
  const { t } = useLang();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [working, setWorking] = useState<{ done: number; total: number } | null>(null);
  const [fault, setFault] = useState<TranslationKey | null>(null);

  useBackStep(open, onClose, working !== null);
  useEffect(() => {
    if (open) return;
    setFile(null);
    setPassword('');
    setAttempted(false);
    setFault(null);
  }, [open]);

  const run = async () => {
    setAttempted(true);
    if (!file || !password) return;
    setFault(null);
    setWorking({ done: 0, total: 0 });
    try {
      const backup = await openBackup(file, password);
      await restore(backup, (done, total) => setWorking({ done, total }));
    } catch (err) {
      // a wrong password or a wrong file is the person's to see, not a fault of the app
      if (!(err instanceof SealedFileError)) reportError('backup-restore', err);
      setFault(faultKey(err));
      setWorking(null);
      return;
    }
    setWorking(null);
    onRestored();
  };

  const needsFile = attempted && !file;
  const needsPassword = attempted && !password;
  const percent = working && working.total > 0 ? Math.round((working.done / working.total) * 100) : 0;
  return (
    <Sheet historyEntry={false} open={open} onOpenChange={(next) => !next && leaveStep()} title={t('backup.restoreTitle')} size="form" busyNote={working ? t('backup.restoring') : null}>
      <div className="flex flex-col gap-3 pt-1" data-testid="restore-sheet">
        <p className="text-[14px] leading-relaxed text-ink-2">{t('backup.restoreBody')}</p>
        {warning && <p className="text-[13px] leading-snug text-warning">{warning}</p>}
        {/* no `accept`: a phone greys out the file whose ending it does not know */}
        <input
          ref={picker}
          type="file"
          className="hidden"
          data-testid="restore-file"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setFault(null);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          data-testid="restore-pick"
          disabled={working !== null}
          onClick={() => picker.current?.click()}
          className={`m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-4 py-3 text-left text-[14px] text-ink${blockerRing(needsFile)}`}
        >
          <Icon name="file-lock-outline" size={20} color="var(--m-ink-3)" />
          <span className="min-w-0 flex-1 truncate">{file ? file.name : t('backup.pickFile')}</span>
          <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
        </button>
        <input
          data-testid="restore-password"
          type="password"
          autoComplete="off"
          value={password}
          disabled={working !== null}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('backup.password')}
          aria-label={t('backup.password')}
          aria-invalid={needsPassword}
          className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-4${blockerRing(needsPassword)}`}
        />
        <FormBlockerNote show={needsFile || needsPassword} text={t('form.needFields')} testId="restore-blocker" />
        {fault && (
          <p className="text-[13px] leading-snug text-negative" role="alert" data-testid="restore-fault">
            {t(fault)}
          </p>
        )}
        <Button data-testid="restore-run" disabled={working !== null} onClick={() => void run()}>
          {working ? `${t('backup.restoring')} ${percent}%` : t('backup.restore')}
        </Button>
      </div>
    </Sheet>
  );
}
