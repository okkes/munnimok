import { useEffect, useState } from 'react';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { identityStore } from '@/app/identityStore';
import { useSession } from '@/app/session';
import { BACKUP_AT_KEY, backupFileName, writeBackup } from '@/application/backupFile';
import { localToday } from '@/application/recurring';
import { phoneStoreNote } from '@/db/openStore';
import { useQuery } from '@/db/useQuery';
import { leaveStep, useBackStep } from '@/lib/backStep';
import { getOfflineProfile } from '@/features/auth/offlineProfiles';
import { bundledWebBuild, downloadFile, nativeFile } from '@/lib/platform';
import type { NativeShare } from '@/lib/platform';
import { reportError } from '@/lib/report';
import { fmtTimeAgo } from '@/lib/text';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Row } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';

const SHORTEST = 8;

type Phase = { at: 'form' } | { at: 'working'; percent: number } | { at: 'saved' } | { at: 'failed' };

/** writes the whole file and hands it over; `false`: the person closed the phone's own sheet, and nothing was kept */
async function saveBackup(write: (sink: (bytes: Uint8Array) => Promise<void>) => Promise<void>): Promise<boolean> {
  const name = backupFileName(localToday());
  const file = nativeFile(name);
  if (!file) {
    const pieces: BlobPart[] = [];
    await write(async (bytes) => void pieces.push(bytes as BlobPart));
    downloadFile(name, new Blob(pieces, { type: 'application/octet-stream' }));
    return true;
  }
  let outcome: NativeShare;
  try {
    await write(file.write);
    outcome = await file.deliver();
  } finally {
    await file.drop();
  }
  if (outcome === 'failed') throw new Error('the phone did not take the backup file');
  return outcome === 'shared';
}

function BackupForm({ onBusy, onDone }: Readonly<{ onBusy: (busy: boolean) => void; onDone: () => void }>) {
  const { t, lang } = useLang();
  const { store } = useData();
  const identity = useSession((s) => s.identity);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [phase, setPhase] = useState<Phase>({ at: 'form' });
  if (identity?.kind !== 'offline') return null;

  const short = password.length < SHORTEST;
  const differs = again !== password;
  const blocked = short ? t('backup.needLong', { n: SHORTEST }) : t('backup.needSame');
  const copyAt = phoneStoreNote(identityStore(identity).name)?.copyAt;
  const working = phase.at === 'working';

  const run = async () => {
    setAttempted(true);
    if (short || differs) return;
    setPhase({ at: 'working', percent: 0 });
    onBusy(true);
    try {
      const profile = getOfflineProfile(identity.profileId);
      const saved = await saveBackup((sink) =>
        writeBackup(store, { name: profile?.name ?? 'munni', picture: profile?.picture }, password, bundledWebBuild(), sink, (done, total) =>
          setPhase({ at: 'working', percent: total > 0 ? Math.round((done / total) * 100) : 0 }),
        ),
      );
      if (!saved) {
        setPhase({ at: 'form' });
        return;
      }
      await store.metaPut(BACKUP_AT_KEY, new Date().toISOString());
      setPhase({ at: 'saved' });
    } catch (err) {
      reportError('backup-file', err);
      setPhase({ at: 'failed' });
    } finally {
      onBusy(false);
    }
  };

  if (phase.at === 'saved') {
    return (
      <div className="flex flex-col gap-4 pt-1" data-testid="backup-saved">
        <p className="flex items-start gap-2 rounded-input bg-accent-soft px-3 py-2.5 text-[14px] leading-snug text-ink-2">
          <Icon name="check-circle-outline" size={18} />
          <span className="min-w-0 flex-1">{t('backup.saved')}</span>
        </p>
        <Button data-testid="backup-done" onClick={onDone}>
          {t('action.done')}
        </Button>
      </div>
    );
  }

  const field = (testId: string, value: string, set: (text: string) => void, label: string, bad: boolean) => (
    <input
      data-testid={testId}
      type="password"
      autoComplete="new-password"
      value={value}
      disabled={working}
      onChange={(e) => set(e.target.value)}
      placeholder={label}
      aria-label={label}
      aria-invalid={bad}
      className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-4${blockerRing(bad)}`}
    />
  );
  return (
    <div className="flex flex-col gap-3 pt-1" data-testid="backup-sheet">
      <p className="text-[14px] leading-relaxed text-ink-2">{t('backup.body')}</p>
      {field('backup-password', password, setPassword, t('backup.password'), attempted && short)}
      {field('backup-password2', again, setAgain, t('backup.password2'), attempted && !short && differs)}
      <FormBlockerNote show={attempted && (short || differs)} text={blocked} testId="backup-blocker" />
      <p className="flex items-start gap-2 rounded-input bg-warning-soft px-3 py-2.5 text-[13px] leading-snug text-ink-2">
        <Icon name="alert-outline" size={17} />
        <span className="min-w-0 flex-1">{t('backup.noRecovery')}</span>
      </p>
      {phase.at === 'failed' && (
        <p className="text-[13px] leading-snug text-negative" role="alert" data-testid="backup-failed">
          {t('backup.failed')}
        </p>
      )}
      <Button data-testid="backup-run" disabled={working} onClick={() => void run()}>
        {working ? `${t('backup.working')} ${phase.percent}%` : t('backup.save')}
      </Button>
      {copyAt !== undefined && (
        <p className="px-1 text-[12px] leading-snug text-ink-4" data-testid="backup-copy">
          {t('backup.phoneCopy', { when: new Date(copyAt).toLocaleString(LOCALES[lang], { dateStyle: 'medium', timeStyle: 'short' }) })}
        </p>
      )}
    </div>
  );
}

/** a profile on this device alone has no server behind it: the file is its one way to another device */
export function BackupRow() {
  const { t, lang } = useLang();
  const { store } = useData();
  const offline = useSession((s) => s.identity?.kind === 'offline');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useBackStep(open, () => setOpen(false), busy);
  // a sheet that was closed starts over: a password stays nowhere
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    if (open) setVisit((n) => n + 1);
  }, [open]);
  const savedAt = useQuery(store, async () => ((await store.metaGet(BACKUP_AT_KEY))?.value as string | undefined) ?? null, [store]);
  if (!offline) return null;
  return (
    <>
      <Row
        testId="settings-backup-row"
        icon="file-lock-outline"
        title={t('backup.title')}
        sub={savedAt ? t('backup.lastSaved', { when: fmtTimeAgo(savedAt, lang) }) : t('backup.never')}
        onClick={() => setOpen(true)}
      />
      <Sheet historyEntry={false} open={open} onOpenChange={(next) => !next && leaveStep()} title={t('backup.title')} size="form" busyNote={busy ? t('backup.working') : null}>
        <BackupForm key={visit} onBusy={setBusy} onDone={leaveStep} />
      </Sheet>
    </>
  );
}
