import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { identityStore } from '@/app/identityStore';
import { useSession } from '@/app/session';
import { logActivity } from '@/application/activity';
import { checkAfresh, startAfresh } from '@/application/deviceAfresh';
import type { AfreshCheck } from '@/application/deviceAfresh';
import { phoneStoreNote } from '@/db/openStore';
import { fmtTimeAgo } from '@/lib/text';
import { reportError } from '@/lib/report';
import { Button } from '@/ui/Button';
import { useArmDelay } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';

/** test seams. restart: the app starts again on the Devices screen itself — the sheet's own address would open it once more */
export const afreshSeams = {
  restart: () => {
    globalThis.location.replace(`${globalThis.location.pathname}#/devices`);
    globalThis.location.reload();
  },
};

type Phase = { at: 'checking' } | { at: 'checked'; check: AfreshCheck } | { at: 'working' } | { at: 'failed' };

function Note({ tone, icon, testId, children }: Readonly<{ tone: 'ok' | 'warn' | 'lose'; icon: string; testId: string; children: ReactNode }>) {
  const tones = { ok: 'bg-accent-soft text-ink-2', warn: 'bg-warning-soft text-ink-2', lose: 'bg-warning-soft text-negative' } as const;
  return (
    <output className={`flex items-start gap-2 rounded-input px-3 py-2.5 text-[13px] leading-snug ${tones[tone]}`} data-testid={testId}>
      <Icon name={icon} size={17} />
      <span className="min-w-0 flex-1">{children}</span>
    </output>
  );
}

function Checked({ check, onGo, onRetry }: Readonly<{ check: AfreshCheck; onGo: (accepted: boolean) => void; onRetry: () => void }>) {
  const { t } = useLang();
  // the losing button arms late: a second tap meant for "Start afresh" must not land on it
  const left = useArmDelay(check.state === 'unsent');
  if (check.state === 'unreachable') {
    return (
      <>
        <Note tone="warn" icon="cloud-alert-outline" testId="afresh-unreachable">
          {t('devices.afreshUnreachable')}
          {check.count > 0 && ` ${t('devices.afreshWaiting', { n: check.count })}`}
        </Note>
        <Button data-testid="afresh-retry" onClick={onRetry}>
          <Icon name="refresh" size={18} />
          {t('devices.afreshRetry')}
        </Button>
      </>
    );
  }
  if (check.state === 'unsent') {
    const label = t('devices.afreshGoLose');
    return (
      <>
        <Note tone="lose" icon="alert-outline" testId="afresh-unsent">
          {t('devices.afreshUnsent', { n: check.count })}
        </Note>
        <Button variant="danger" data-testid="afresh-go-lose" disabled={left > 0} onClick={() => onGo(true)}>
          {left > 0 ? `${label} (${left})` : label}
        </Button>
      </>
    );
  }
  return (
    <>
      <Note tone="ok" icon="check-circle-outline" testId="afresh-ready">
        {t('devices.afreshSent')}
      </Note>
      <Button data-testid="afresh-go" onClick={() => onGo(false)}>
        <Icon name="restart" size={18} />
        {t('devices.afreshGo')}
      </Button>
    </>
  );
}

/**
 * The fresh start of this device's copy: a row on the Devices screen and the sheet behind it. The sheet is a history
 * entry (?afresh=true), so back leaves it and the sync banner can lead straight to it.
 */
export function DeviceAfresh({ deviceName }: Readonly<{ deviceName: string }>) {
  const { t, lang } = useLang();
  const { store, repo, spaceId, engine } = useData();
  const identity = useSession((s) => s.identity);
  const { afresh } = useSearch({ strict: false }) as { afresh?: boolean };
  const navigate = useNavigate();
  const router = useRouter();
  const open = afresh === true;
  const [phase, setPhase] = useState<Phase>({ at: 'checking' });
  // an answer that arrives after the sheet was left, or after a newer question, is nobody's
  const asked = useRef(0);

  const check = useCallback(async () => {
    if (!engine) return;
    const mine = ++asked.current;
    setPhase({ at: 'checking' });
    const answer = await checkAfresh(store, engine).catch((): AfreshCheck => ({ state: 'unreachable', count: 0 }));
    if (asked.current === mine) setPhase({ at: 'checked', check: answer });
  }, [store, engine]);

  useEffect(() => {
    if (open) void check();
    else asked.current += 1;
  }, [open, check]);

  // an identity that never syncs holds the only copy there is: nothing could fill it again
  if (!engine || !identity) return null;

  const go = async (accepted: boolean) => {
    const mine = ++asked.current;
    setPhase({ at: 'working' });
    try {
      const now = await checkAfresh(store, engine);
      // what was shown is what was agreed to: a start that is no longer safe is shown again, not carried out
      if (now.state === 'unreachable' || (now.state === 'unsent' && !accepted)) {
        if (asked.current === mine) setPhase({ at: 'checked', check: now });
        return;
      }
      await logActivity(store, repo, spaceId, 'deviceAfresh', deviceName);
      // the line leaves with one last round; on a device whose sync is broken it goes with the rest
      await engine.catchUp().catch(() => false);
      await startAfresh(store, engine);
    } catch (err) {
      reportError('device-afresh', err);
      setPhase({ at: 'failed' });
      return;
    }
    afreshSeams.restart();
  };

  const close = () => router.history.back();
  const working = phase.at === 'working';
  // a browser looks after its own database; munni checks a phone's, and puts it right (#739)
  const note = phoneStoreNote(identityStore(identity).name);
  const ago = (at: number) => fmtTimeAgo(new Date(at).toISOString(), lang);
  const rebuiltAt = note?.repairs?.[0]?.at;

  return (
    <>
      <button
        type="button"
        data-testid="devices-afresh-open"
        onClick={() => void navigate({ to: '/devices', search: { afresh: true } })}
        className="m-tap mt-5 flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
      >
        <Icon name="restart" size={20} color="var(--m-ink-3)" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] text-ink">{t('devices.afresh')}</span>
          <span className="block text-[11px] leading-snug text-ink-4">{t('devices.afreshSub')}</span>
        </span>
        <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
      </button>
      {note && (
        <p className="mt-2 px-1 text-[11px] leading-snug text-ink-4" data-testid="devices-store">
          {note.checkedAt === undefined ? t('devices.store') : t('devices.storeChecked', { when: ago(note.checkedAt) })}
          {rebuiltAt !== undefined && ` ${t('devices.storeRebuilt', { when: ago(rebuiltAt) })}`}
        </p>
      )}

      <Sheet historyEntry={false} open={open} onOpenChange={(next) => !next && close()} title={t('devices.afresh')} size="form" busyNote={working ? t('devices.afreshBusy') : null}>
        <div className="flex flex-col gap-3 pt-1" data-testid="afresh-sheet">
          <p className="text-[14px] leading-relaxed text-ink-2">{t('devices.afreshBody')}</p>
          <p className="text-[13px] leading-relaxed text-ink-3">{t('devices.afreshKeeps')}</p>
          {(phase.at === 'checking' || working) && (
            <output className="flex items-center gap-2 px-1 py-2.5 text-[13px] text-ink-3" data-testid={working ? 'afresh-working' : 'afresh-checking'}>
              <span className="inline-flex animate-spin">
                <Icon name="loading" size={17} />
              </span>
              {working ? t('devices.afreshBusy') : t('devices.afreshChecking')}
            </output>
          )}
          {phase.at === 'checked' && <Checked check={phase.check} onGo={(accepted) => void go(accepted)} onRetry={() => void check()} />}
          {phase.at === 'failed' && (
            <Note tone="lose" icon="alert-outline" testId="afresh-failed">
              {t('devices.afreshFailed')}
            </Note>
          )}
          <Button variant="outline" data-testid="afresh-cancel" disabled={working} onClick={close}>
            {t('action.cancel')}
          </Button>
        </div>
      </Sheet>
    </>
  );
}
