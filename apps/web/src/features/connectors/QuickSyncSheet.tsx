import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { connectorsAvailable, useConnectionOps, useConnections, useConnectorAccounts, useHeldConnections } from '@/application/connections';
import type { ConnectionView } from '@/application/connections';
import { fetchingConnectionIds } from '@/domain/accountCoverage';
import { fmtTimeAgo } from '@/lib/text';
import { IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Sheet } from '@/ui/Sheet';
import { readBundle } from './bundles';
import { ChallengeCard } from './ChallengeCard';
import { ConnectSteps } from './ConnectSteps';
import type { FlowRequest } from './ConnectSteps';
import { latestOf, manageRouteFor, personNeed, sessionOver } from './connectionRules';
import type { PersonNeed } from './connectionRules';
import { kindIcon, partyLogo, partyName } from './logos';
import { useQuickSyncAsk } from './quickSyncAsk';
import { resultStillFresh, useSyncActivity } from './syncActivity';
import { SyncLog } from './SyncLog';
import { busyLine, resultLine } from './syncText';
import type { JobView } from './types';
import { CATALOGUE_META_KEY } from './catalogueCache';
import type { Cached } from './catalogueCache';
import { refreshCatalogueCache, useCatalogue, useRelayAccountLinks, useRelayBindingsRead } from './useCatalogue';

export function QuickSyncButton() {
  const { t } = useLang();
  const { store } = useData();
  const [open, setOpen] = useState(false);
  const signedIn = connectorsAvailable();
  const held = useHeldConnections();
  // the cached catalogue and this device's rows answer without a call — Home is opened far more often than this sheet
  const state = useQuery(
    store,
    async () => {
      if (!signedIn) return null;
      const cached = (await store.metaGet(CATALOGUE_META_KEY))?.value as Cached | undefined;
      const manifests = new Map((cached?.catalogue.providers ?? []).map((p) => [p.id, p]));
      const parties = (await store.allRows('storeConn')).filter((meta) => meta.deleted === 0);
      const devices = new Map((await store.connectorConnAll()).map((row) => [row.id, row]));
      let due = false;
      for (const meta of parties) {
        const view = { meta, device: devices.get(meta.id), hasBundle: !!(await readBundle(store, meta.id)) };
        due ||= personNeed(view, manifests.get(meta.store)) !== null;
      }
      return {
        due,
        unknown: [...new Set(parties.filter((meta) => !manifests.has(meta.store)).map((meta) => meta.store))].sort((a, b) => a.localeCompare(b)).join(','),
      };
    },
    [signedIn],
  );
  // A connection made on another device arrives without this device's cache knowing its party:
  // the relay is asked once per set of unknown parties, so one it retired is not asked for again.
  const unknown = state?.unknown ?? '';
  const asked = useRef('');
  useEffect(() => {
    if (!unknown || asked.current === unknown) return;
    asked.current = unknown;
    void (async () => {
      const cached = (await store.metaGet(CATALOGUE_META_KEY))?.value as Cached | undefined;
      await refreshCatalogueCache(store, cached);
    })().catch(() => undefined);
  }, [store, unknown]);
  const { asked: askedFor, taken } = useQuickSyncAsk();
  useEffect(() => {
    if (!askedFor) return;
    taken();
    setOpen(true);
  }, [askedFor, taken]);
  // an open sheet outlives the last need: it is the sheet that says nothing needs the person any more
  if (!state?.due && held.size === 0 && !open) return null;
  return (
    <>
      <IconButton label={t('quicksync.open')} testId="home-quick-sync" onClick={() => setOpen(true)}>
        <Icon name="sync" size={20} />
      </IconButton>
      {open && <QuickSyncSheet onClose={() => setOpen(false)} />}
    </>
  );
}

interface JobAsk {
  job: JobView;
  provider: string;
  resolve: (value: string | null) => void;
}

const NEED_KEYS: Record<PersonNeed, TranslationKey> = {
  asking: 'quicksync.need.asking',
  renew: 'quicksync.need.renew',
  every: 'quicksync.need.every',
};

// #548: a session the party already ended is signed in again first (the login kept on this device where the party
// offers it, #543); a question mid-fetch is asked right here
export function QuickSyncSheet({ onClose }: Readonly<{ onClose: () => void }>) {
  const { t, lang } = useLang();
  const catalogue = useCatalogue();
  const connections = useConnections();
  const accounts = useConnectorAccounts();
  const ops = useConnectionOps();
  const activity = useSyncActivity((s) => s.activity);
  const [stepsOf, setStepsOf] = useState<string | null>(null);
  const bindings = useRelayBindingsRead();
  const reachedBy = useRelayAccountLinks();
  const [flow, setFlow] = useState<FlowRequest | null>(null);
  const [ask, setAsk] = useState<JobAsk | null>(null);
  const navigate = useNavigate();
  // what the device remembers, which the list read above has just told it: the row stands offline too, and goes with the hold
  const held = useHeldConnections();
  const isHeld = (view: ConnectionView) => held.has(view.meta.id);
  // on hold after a restore: no sync and no sign-in is asked for before its owner said it is still wanted
  const needOf = (view: ConnectionView) => (isHeld(view) ? null : personNeed(view, catalogue.byId.get(view.meta.store), bindings?.get(view.meta.id)));
  const kindOf = (view: ConnectionView) => view.meta.kind ?? catalogue.byId.get(view.meta.store)?.kind;
  // a row being synced stays until its outcome was read, even when the sync took its need away
  const rows = (connections ?? []).filter((view) => isHeld(view) || needOf(view) !== null || activity[view.meta.id]?.phase === 'fetching' || resultStillFresh(activity[view.meta.id]));

  const signIn = (view: ConnectionView) => {
    const manifest = catalogue.byId.get(view.meta.store);
    if (manifest) setFlow({ manifest, reconnectId: view.meta.id });
  };

  const sync = async (view: ConnectionView) => {
    if (sessionOver(view, catalogue.byId.get(view.meta.store))) {
      signIn(view);
      return;
    }
    const report = await ops.syncNow(view.meta.id, {
      onChallenge: (job) => new Promise<string | null>((resolve) => setAsk({ job, provider: view.meta.store, resolve })),
    });
    setAsk(null);
    // the party ended the session after all: the sign-in follows at once rather than a second tap
    if (report.status === 'signin') signIn(view);
  };

  const line = (view: ConnectionView, need: PersonNeed | null): { text: string; warn: boolean } => {
    if (isHeld(view)) return { text: t('conn.state.held'), warn: true };
    const running = activity[view.meta.id];
    if (running?.phase === 'fetching') return { text: busyLine(running, t, lang, kindOf(view)), warn: false };
    if (resultStillFresh(running)) return { text: resultLine(running.report, t, lang), warn: running.report.status !== 'ok' };
    if (!need) return { text: '', warn: false };
    return { text: t(NEED_KEYS[need], { party: catalogue.byId.get(view.meta.store)?.name ?? partyName(view.meta.store) }), warn: need !== 'every' };
  };

  // the server's stamps count too: a sync another device or the relay ran is a sync all the same
  const lastSynced = (view: ConnectionView): string | undefined =>
    latestOf([
      view.device?.lastSyncAt,
      bindings?.get(view.meta.id)?.lastScheduledSyncAt,
      ...(accounts ?? []).filter((entry) => fetchingConnectionIds(entry.account, reachedBy).includes(view.meta.id)).map((entry) => entry.account.lastSyncedAt),
    ]);

  const renderRow = (view: ConnectionView) => {
    const manifest = catalogue.byId.get(view.meta.store);
    const logo = view.meta.icon ?? partyLogo(manifest?.logoRef);
    const need = needOf(view);
    const state = line(view, need);
    const busy = activity[view.meta.id]?.phase === 'fetching';
    // the stamps move while a sync runs (the server's per account, this device's per pass): the time is told when it is over
    const last = busy ? undefined : lastSynced(view);
    const running = activity[view.meta.id];
    const steps = stepsOf === view.meta.id;
    const showSteps = (open: boolean) => setStepsOf(open ? view.meta.id : null);
    const told = (
      <>
        <span className="block truncate text-[15px] text-ink">{view.meta.displayName}</span>
        {state.text && (
          <span className={`block text-[11px] ${state.warn ? 'text-warning' : 'text-ink-3'}`} data-testid={`quick-sync-state-${view.meta.id}`}>
            {state.text}
          </span>
        )}
        {last && (
          <span className="block text-[11px] text-ink-3" data-testid={`quick-sync-last-${view.meta.id}`}>
            {t('conn.state.synced', { when: fmtTimeAgo(last, lang) })}
          </span>
        )}
      </>
    );
    return (
      <div key={view.meta.id} className="border-b border-line-2 px-4 py-3.5 last:border-0" data-testid={`quick-sync-${view.meta.id}`}>
        <div className="flex items-center gap-3">
          {logo ? <Picture src={logo} className="h-6 w-6 rounded object-contain" /> : <Icon name={kindIcon(view.meta.kind ?? manifest?.kind)} size={20} color="var(--m-ink-3)" />}
          {running ? (
            <button
              type="button"
              aria-expanded={steps}
              data-testid={`quick-sync-steps-${view.meta.id}`}
              onClick={() => showSteps(!steps)}
              className="m-tap min-w-0 flex-1 border-none bg-transparent p-0 text-left"
            >
              {told}
            </button>
          ) : (
            <span className="min-w-0 flex-1">{told}</span>
          )}
          {isHeld(view) ? (
            <Button
              size="sm"
              variant="outline"
              data-testid={`quick-sync-held-${view.meta.id}`}
              onClick={() => void navigate({ to: manageRouteFor(kindOf(view)), search: { connection: view.meta.id } })}
            >
              {t('conn.held.check')}
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy || !manifest} data-testid={`quick-sync-go-${view.meta.id}`} onClick={() => void sync(view)}>
              {t(need === 'renew' ? 'conn.signIn' : 'quicksync.sync')}
            </Button>
          )}
        </div>
        <SyncLog activity={running} name={view.meta.displayName} kind={kindOf(view)} open={steps} onOpenChange={showSteps} className="mt-1.5 pl-9" />
      </div>
    );
  };

  return (
    <>
      <Sheet open onOpenChange={(next) => !next && onClose()} title={t('quicksync.title')} size="tall">
        <div className="flex flex-col gap-3 pt-1" data-testid="quick-sync">
          {rows.length > 0 ? (
            <>
              <p className="px-1 text-[13px] leading-relaxed text-ink-2">{t(rows.every(isHeld) ? 'quicksync.introHeld' : 'quicksync.intro')}</p>
              <div className="overflow-hidden rounded-card border border-line bg-surface">{rows.map(renderRow)}</div>
              <p className="px-1 text-[12px] leading-relaxed text-ink-3" data-testid="quick-sync-others">
                {t('quicksync.others')}
              </p>
            </>
          ) : (
            <div className="flex items-start gap-3 rounded-card border border-line bg-surface px-4 py-3.5" data-testid="quick-sync-none">
              <Icon name="check-circle" size={18} color="var(--m-accent-deep)" />
              <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-ink-2">{t('quicksync.none')}</span>
            </div>
          )}
        </div>
      </Sheet>

      <ConnectSteps flow={flow} onFlowChange={setFlow} catalogue={catalogue} />

      <Sheet
        open={ask !== null}
        onOpenChange={(next) => {
          if (next || !ask) return;
          ask.resolve(null);
          setAsk(null);
        }}
        title={t('conn.askTitle')}
        size="tall"
      >
        {ask?.job.challenge && (
          <div className="pt-1">
            <ChallengeCard provider={ask.provider} sessionId={ask.job.sessionId} challenge={ask.job.challenge} busy={false} onAnswer={(value) => ask.resolve(value)} />
          </div>
        )}
      </Sheet>
    </>
  );
}
