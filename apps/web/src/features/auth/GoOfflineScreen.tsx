import { useEffect, useRef, useState } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useSession } from '@/app/session';
import { useQuery } from '@/db/useQuery';
import { reportError } from '@/lib/report';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Chip } from '@/ui/primitives';
import { NoConnectionError, NotCaughtUpError, ServerKeptError, ServerUnconfirmedError, convertToOffline } from './goOffline';
import { pendingConversion } from './goOfflineProgress';
import type { GoOfflineStep } from './goOfflineProgress';

const KEEP_ROWS = [
  ['database-check-outline', 'goOffline.keep1'],
  ['file-document-outline', 'goOffline.keep2'],
  ['shield-lock-outline', 'goOffline.keep3'],
] as const;

const END_ROWS = [
  ['bank-off', 'goOffline.end1'],
  ['account-group-outline', 'goOffline.end2'],
  ['cloud-off-outline', 'goOffline.end3'],
] as const;

// `behind` and `noConnection` are states of the connection, not faults; `unconfirmed` keeps the step for a second ask
type Failure = 'noConnection' | 'behind' | 'refused' | 'unconfirmed' | 'fault';

const FAILURE_TEXT = {
  noConnection: 'goOffline.noConnection',
  behind: 'goOffline.behind',
  refused: 'goOffline.refused',
  unconfirmed: 'goOffline.unconfirmed',
  fault: 'goOffline.failed',
} as const;

const FAILURE_TESTID = {
  noConnection: 'gooffline-no-connection',
  behind: 'gooffline-behind',
  refused: 'gooffline-refused',
  unconfirmed: 'gooffline-unconfirmed',
  fault: 'gooffline-failed',
} as const;

function failureOf(err: unknown): Failure {
  if (err instanceof NoConnectionError) return 'noConnection';
  if (err instanceof NotCaughtUpError) return 'behind';
  if (err instanceof ServerKeptError) return 'refused';
  if (err instanceof ServerUnconfirmedError) return 'unconfirmed';
  return 'fault';
}

const STEPS = [
  ['server', 'goOffline.stepServer'],
  ['device', 'goOffline.stepDevice'],
] as const;

function ConversionSteps({ step }: { step: GoOfflineStep }) {
  const { t } = useLang();
  return (
    <>
      <p className="pb-1 text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{t('goOffline.progressTitle')}</p>
      <p className="pb-2 text-[12px] text-ink-4">{t('goOffline.progressSub')}</p>
      <ol className="mb-4 overflow-hidden rounded-card border border-line bg-surface" data-testid={`gooffline-step-${step}`}>
        {STEPS.map(([id, key], i) => {
          const current = id === step;
          const done = id === 'server' && step === 'device';
          let icon = 'circle-outline';
          if (done) icon = 'check-circle-outline';
          else if (current) icon = 'progress-clock';
          return (
            <li key={id} className="flex items-center gap-3 border-b border-line-2 px-4 py-3 last:border-0" aria-current={current ? 'step' : undefined}>
              <Icon name={icon} size={18} color={done ? 'var(--m-accent-deep)' : 'var(--m-ink-3)'} />
              <span className={`min-w-0 flex-1 text-[13px] leading-snug ${current ? 'font-semibold text-ink' : 'text-ink-2'}`}>
                {i + 1}. {t(key)}
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

export function GoOfflineScreen() {
  const { t } = useLang();
  const { store, engine, spaceId, setActiveSpace } = useData();
  const { identity, logout, login } = useSession();
  const navigate = useNavigate();
  const router = useRouter();

  const spaces = useQuery(store, async () => (await store.allRows('space')).filter((s) => s.deleted === 0), []);
  const profile = useQuery(
    store,
    async () => (await store.metaGet('profile'))?.value as { name?: string; picture?: string } | undefined,
    [],
  );
  const sharedSpaces = (spaces ?? []).filter((s) => s.kind === 'shared');
  const [dropIds, setDropIds] = useState<ReadonlySet<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failure | null>(null);
  // a started conversion shows where it stands, also after the app was closed half-way
  const [step, setStep] = useState<GoOfflineStep | null>(() => pendingConversion(identity)?.step ?? null);
  const resumed = useRef(false);

  const toggleDrop = (id: string, drop: boolean) => {
    const next = new Set(dropIds);
    if (drop) next.add(id);
    else next.delete(id);
    setDropIds(next);
  };

  const run = async () => {
    if (identity?.kind !== 'user' || busy) return;
    // a run the person started is not repeated by itself
    resumed.current = true;
    setBusy(true);
    setFailed(null);
    const drops = new Set(pendingConversion(identity)?.dropSpaceIds ?? dropIds);
    let profileId: string | null = null;
    try {
      // the active space must survive the purge — move to a kept one first
      if (drops.has(spaceId)) {
        const survivor = (spaces ?? []).find((s) => !drops.has(s.id));
        if (survivor) await setActiveSpace(survivor.id);
      }
      profileId = await convertToOffline(
        { store, engine, identity },
        {
          dropSpaceIds: [...drops],
          profileName: profile?.name ?? 'munni',
          profilePicture: profile?.picture,
        },
        setStep,
      );
    } catch (err) {
      const failure = failureOf(err);
      if (failure === 'fault') reportError('goOffline', err);
      setFailed(failure);
      setStep(pendingConversion(identity)?.step ?? null);
    } finally {
      if (!profileId) setBusy(false);
    }
    if (!profileId) return;
    logout();
    login({ kind: 'offline', profileId });
    await navigate({ to: '/home' });
  };

  useEffect(() => {
    if (resumed.current || spaces === undefined || !pendingConversion(identity)) return;
    resumed.current = true;
    void run();
    // once, when the screen has what a resumed run reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, spaces]);

  const failureKey = failed === 'fault' && step === 'device' ? 'goOffline.deviceFailed' : FAILURE_TEXT[failed ?? 'fault'];

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-go-offline">
      <AppBar
        title={t('goOffline.title')}
        leading={
          <IconButton label={t('action.back')} testId="gooffline-back" onClick={() => router.history.back()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        <p className="pt-1 pb-4 text-[13px] leading-relaxed text-ink-2">{t('goOffline.intro')}</p>

        <p className="pb-2 text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{t('offline.keepTitle')}</p>
        <div className="mb-4 overflow-hidden rounded-card border border-line bg-surface" data-testid="gooffline-keep-card">
          {KEEP_ROWS.map(([icon, key]) => (
            <div key={key} className="flex items-start gap-3 border-b border-line-2 px-4 py-3 last:border-0">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft">
                <Icon name={icon} size={17} color="var(--m-accent-deep)" />
              </span>
              <span className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">{t(key)}</span>
            </div>
          ))}
        </div>

        <p className="pb-2 text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{t('goOffline.endTitle')}</p>
        <div className="mb-4 overflow-hidden rounded-card border border-line bg-surface" data-testid="gooffline-end-card">
          {END_ROWS.map(([icon, key]) => (
            <div key={key} className="flex items-start gap-3 border-b border-line-2 px-4 py-3 last:border-0">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bg-2">
                <Icon name={icon} size={17} color="var(--m-ink-3)" />
              </span>
              <span className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">{t(key)}</span>
            </div>
          ))}
        </div>

        {step && <ConversionSteps step={step} />}

        {!step && sharedSpaces.length > 0 && (
          <>
            <p className="pb-1 text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{t('goOffline.sharedTitle')}</p>
            <p className="pb-2 text-[12px] text-ink-4">{t('goOffline.sharedSub')}</p>
            <div className="mb-4 overflow-hidden rounded-card border border-line bg-surface">
              {sharedSpaces.map((space) => (
                <div key={space.id} className="flex items-center gap-3 border-b border-line-2 px-4 py-3 last:border-0" data-testid={`gooffline-space-${space.id}`}>
                  <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{space.name}</span>
                  <Chip testId={`gooffline-keep-${space.id}`} selected={!dropIds.has(space.id)} onClick={() => toggleDrop(space.id, false)}>
                    {t('goOffline.keepSnapshot')}
                  </Chip>
                  <Chip testId={`gooffline-drop-${space.id}`} selected={dropIds.has(space.id)} onClick={() => toggleDrop(space.id, true)}>
                    {t('goOffline.remove')}
                  </Chip>
                </div>
              ))}
            </div>
          </>
        )}

        <p className="mb-3 px-1 text-[12px] leading-snug text-ink-3">{t('goOffline.noWayBack')}</p>
        {failed && (
          <p className="mb-3 px-1 text-[13px] leading-snug text-negative" data-testid={FAILURE_TESTID[failed]} role="alert">
            {t(failureKey)}
          </p>
        )}
        {failed || step ? (
          <Button variant="danger" data-testid="gooffline-retry" disabled={busy} onClick={() => void run()}>
            {t(step && !failed ? 'goOffline.continue' : 'goOffline.retry')}
          </Button>
        ) : (
          <Button variant="danger" data-testid="gooffline-open-confirm" disabled={busy} onClick={() => setConfirmOpen(true)}>
            {t('goOffline.confirm')}
          </Button>
        )}
      </div>

      <DangerConfirmSheet
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t('goOffline.confirmTitle')}
        body={t('goOffline.confirmBody')}
        onConfirm={() => void run()}
        testId="gooffline"
      />
    </div>
  );
}
