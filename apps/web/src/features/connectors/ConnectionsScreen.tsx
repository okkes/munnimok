import { useEffect, useMemo, useReducer, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import type { ConnectorConnRow } from '@/db/types';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { useSession } from '@/app/session';
import {
  connectorsAvailable,
  mergedRange,
  useConnectionOps,
  useConnections,
  useEndedConnections,
  useConnectorAccounts,
  useFetchedRanges,
  useLiveConnectionIds,
  useMyFeedIds,
} from '@/application/connections';
import { fetchingConnectionIds, ownsFeed, serverWordOf, uncoveredSince } from '@/domain/accountCoverage';
import { readFeedAttention } from '@/sync/feedAttention';
import { uncoveredDateText } from '@/features/accounts/coverage';
import type { ConnectionView, ConnectorAccountView } from '@/application/connections';
import { setSpaceAttachIntent } from '@/features/accounts/openHandoff';
import { fmtTimeAgo } from '@/lib/text';
import { HelpButton } from '@/features/help/HelpButton';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Sheet } from '@/ui/Sheet';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { BankPickerSheet } from './BankPickerSheet';
import { ConnectionRole } from './ConnectionRole';
import { CatalogueSheet } from './CatalogueSheet';
import { takeCatalogueIntent } from './catalogueIntent';
import { ChallengeCard } from './ChallengeCard';
import { ConnectSteps } from './ConnectSteps';
import type { FlowRequest } from './ConnectSteps';
import { connectorApi } from './api';
import { usePendingLogins } from './pendingLogins';
import type { PendingLogin } from './pendingLogins';
import { ConnectionSheet } from './ConnectionSheet';
import { EndedConnections } from './EndedConnections';
import { JoinAccountSheet } from './JoinAccountSheet';
import { rangeLine } from './ConnectionReceiptsScreen';
import { RESULT_TTL_MS, resultStillFresh, useSyncActivity } from './syncActivity';
import type { SyncActivity } from './syncActivity';
import { SyncLog } from './SyncLog';
import { busyLine, fmtDay, historyLine, resultLine } from './syncText';
import type { Translate } from './syncText';
import { ReportAsk } from './ReportAsk';
import { ConnectionSyncCard } from './ConnectionSyncCard';
import { olderHistoryWaits } from './connectorSync';
import { kindIcon, partyLogo, partyName } from './logos';
import { errorKey, isMunniSide } from './manifestForm';
import type { BindingView, JobView, ProviderKind, ProviderManifest } from './types';
import { useCatalogue, useRelayAccountLinks, useRelayBindingsRead, useShopHistories } from './useCatalogue';
import { fetchedByServer, manageRouteFor, renewalOf } from './connectionRules';

const SECTIONS: { kind: ProviderKind; captionKey: 'conn.banks' | 'conn.shops' | 'conn.registries' }[] = [
  { kind: 'bank', captionKey: 'conn.banks' },
  { kind: 'store', captionKey: 'conn.shops' },
  { kind: 'registry', captionKey: 'conn.registries' },
];

/** #527: Connected services holds the shops and registries; the banks are managed with the accounts */
export const SERVICE_KINDS: readonly ProviderKind[] = ['store', 'registry'];
export const BANK_KINDS: readonly ProviderKind[] = ['bank'];

interface HubSearch {
  connect?: string;
  reconnect?: string;
  connection?: string;
  uncovered?: string;
  join?: string;
}

/** an account no connection fetches any more, since when; join: the viewer holds none of it and would reconnect as a newcomer */
interface Uncovered {
  since: string;
  join: boolean;
}

// #528: brings a card into view and flashes it once the smooth scroll settles
function flashIntoView(elementId: string): boolean {
  const target = document.getElementById(elementId);
  if (!target) return false;
  target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  delete target.dataset.flash;
  globalThis.setTimeout(() => {
    target.dataset.flash = '1';
    globalThis.setTimeout(() => delete target.dataset.flash, 1600);
  }, 450);
  return true;
}

function SyncResultLine({ id, activity, kind }: Readonly<{ id: string; activity: SyncActivity; kind: ProviderKind }>) {
  const { t, lang } = useLang();
  if (activity.phase === 'fetching' || !activity.report) {
    return (
      <span className="block text-[11px] text-accent-deep" data-testid={`conn-syncing-${id}`}>
        {busyLine(activity, t, lang, kind)}
      </span>
    );
  }
  return (
    <span className={`block text-[11px] ${activity.report.status === 'ok' ? 'text-accent-deep' : 'text-negative'}`} data-testid={`conn-result-${id}`}>
      {resultLine(activity.report, t, lang)}
    </span>
  );
}

interface StateLine {
  text: string;
  warn: boolean;
}

function attentionLine(binding: BindingView | undefined, t: Translate): StateLine | null {
  if (binding?.state === 'awaiting_input') return { text: t('conn.state.asking'), warn: true };
  if (binding?.state === 'needs_reauth') return { text: t('conn.state.reconnect'), warn: true };
  if (binding?.state === 'blocked') return { text: t('conn.state.blocked'), warn: true };
  return null;
}

/** before anything else that is known of it: nothing is fetched until its owner has spoken */
const heldLine = (binding: BindingView | undefined, t: Translate): StateLine | null => (binding?.held ? { text: t('conn.state.held'), warn: true } : null);

/** what the relay heard last, where it knows more than this device; null where it does not */
function relayLine(binding: BindingView | undefined, t: Translate, lang: Lang): StateLine | null {
  const attention = attentionLine(binding, t);
  if (attention || !binding?.scheduled) return attention;
  if (binding.lastScheduleError) return { text: t('conn.state.scheduledError', { what: t(errorKey(binding.lastScheduleError)) }), warn: !isMunniSide(binding.lastScheduleError) };
  const text = binding.lastScheduledSyncAt ? t('conn.state.scheduled', { when: fmtTimeAgo(binding.lastScheduledSyncAt, lang) }) : t('conn.state.scheduledSoon');
  return { text, warn: false };
}

// no device fetches such a bank, so its own clock and sign-in say nothing about it
function nightlyLine(binding: BindingView | undefined, last: string | undefined, t: Translate, lang: Lang): StateLine {
  if (binding?.lastScheduleError) return { text: t('conn.state.nightlyError', { what: t(errorKey(binding.lastScheduleError)) }), warn: !isMunniSide(binding.lastScheduleError) };
  return { text: last ? t('conn.state.nightly', { when: fmtTimeAgo(last, lang) }) : t('conn.state.nightlySoon'), warn: false };
}

const latest = (moments: readonly (string | null | undefined)[]): string | undefined =>
  moments.filter((at): at is string => !!at).reduce<string | undefined>((best, at) => (!best || Date.parse(at) > Date.parse(best) ? at : best), undefined);

function pauseLine(error: NonNullable<ConnectorConnRow['lastError']>, t: Translate, lang: Lang): string {
  if (!error.at || !error.retryAfterSeconds) return t('conn.state.wait');
  const until = new Date(Date.parse(error.at) + error.retryAfterSeconds * 1000);
  if (until.getTime() <= Date.now()) return t('conn.state.wait');
  return t('conn.state.waitUntil', { time: until.toLocaleString(LOCALES[lang], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) });
}

function pendingLine(login: PendingLogin, t: Translate): StateLine {
  if (login.error) return { text: t('conn.pending.failed'), warn: true };
  if (login.asking) return { text: t('conn.pending.asking'), warn: true };
  return { text: t('conn.pending.signingIn'), warn: false };
}

function deviceLine(view: ConnectionView, t: Translate, lang: Lang): StateLine {
  const { device, meta, hasBundle } = view;
  if (!device) return meta.status === 'expired' ? { text: t('conn.state.reconnect'), warn: true } : { text: t('conn.state.elsewhere'), warn: false };
  if (device.state === 'blocked') return { text: t('conn.state.blocked'), warn: true };
  if (device.state === 'awaiting_input') return { text: t('conn.state.asking'), warn: true };
  if (device.state !== 'active' || meta.status === 'expired') return { text: t('conn.state.reconnect'), warn: true };
  if (!hasBundle) return { text: t('conn.state.signIn'), warn: true };
  if (device.lastError?.code === 'rate_limited') return { text: pauseLine(device.lastError, t, lang), warn: false };
  // #640: a sync nobody watched (the one after a sign-in) failed and the row read "not synced yet"
  if (device.lastError) return { text: t('conn.state.failed', { what: t(errorKey(device.lastError.code)) }), warn: !isMunniSide(device.lastError.code) };
  const text = device.lastSyncAt ? t('conn.state.synced', { when: fmtTimeAgo(device.lastSyncAt, lang) }) : t('conn.state.neverSynced');
  return { text, warn: false };
}

interface JobAsk {
  job: JobView;
  provider: string;
  resolve: (value: string | null) => void;
}

const accountTail = (account: ConnectorAccountView['account']): string =>
  account.iban ? `…${account.iban.slice(-4)}` : (account.maskedNumber ?? '');

/** #441 L1: the failed job whose picture still waits on the person's word — this device's, else the relay's */
const pendingQuestionOf = (view: ConnectionView, binding: BindingView | undefined): string | undefined =>
  view.device?.lastError?.artifactsJobId ?? binding?.artifactsJobId ?? undefined;

/** answered this page load, once per job: the relay's copy stays a while, so a row must never share twice */
const autoAnswered = new Set<string>();

// #527: Connected services renders shops and registries, All accounts the banks (bank-only picker), on one machinery
export function ConnectionHub({
  kinds,
  route,
  picker,
}: Readonly<{
  kinds: readonly ProviderKind[];
  /** the screen the hub sits on: a deep link's params are cleared back to it */
  route: '/connections' | '/accounts';
  picker?: { open: boolean; onOpenChange: (open: boolean) => void };
}>) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const router = useRouter();
  const { store, spaceId } = useData();
  const connections = useConnections();
  const endedShops = useEndedConnections();
  const bankAccounts = useConnectorAccounts();
  const ops = useConnectionOps();
  const catalogue = useCatalogue();
  // asked again once the set of connections changes: a fresh one is never read as dropped by the relay
  const connectionKey = (connections ?? []).map((view) => view.meta.id).join(',');
  // a hold that was lifted is only known to the relay
  const [kept, noteKept] = useReducer((n: number) => n + 1, 0);
  const bindingsRead = useRelayBindingsRead(`${connectionKey}#${kept}`);
  const bindings = useMemo(() => bindingsRead ?? new Map<string, BindingView>(), [bindingsRead]);
  /** #528: the session ended and only a new sign-in or consent revives it — the relay's word first (this device cannot see a consent end) */
  const ended = (view: ConnectionView): boolean =>
    renewalOf(view.meta, view.device, bindings.get(view.meta.id), bindingsRead !== undefined, catalogue.byId.get(view.meta.store)).ended;
  const banks = kinds.includes('bank');
  // #445: an account stamped with a gone connection is not fetched any more; the feed set says whose accounts are the viewer's
  // (a friend's ids are not in this device's set), the attacher's name only while that set is out of reach
  const liveIds = useLiveConnectionIds();
  const myFeeds = useMyFeedIds();
  const identity = useSession((s) => s.identity);
  const mySub = identity?.kind === 'user' ? identity.sub : undefined;
  const activity = useSyncActivity((s) => s.activity);
  const [stepsOf, setStepsOf] = useState<string | null>(null);
  const finishedSyncs = Object.values(activity).filter((a) => a.phase === 'done').length;
  const reachedBy = useRelayAccountLinks(finishedSyncs);
  const histories = useShopHistories(bindingsRead, finishedSyncs);
  const attention = useQuery(store, () => readFeedAttention(store), []);
  // q8: another holder's sign-in that still fetches it leaves nothing to do; one who holds none of it hears it from the server
  const uncoveredOf = (view: ConnectorAccountView): Uncovered | null => {
    const heard = serverWordOf(attention, view.account.spaceId, view.account.id);
    if (!liveIds || heard?.fetched) return null;
    if (ownsFeed(view.account.spaceId, myFeeds, view.attachedTo, mySub) === true) {
      const since = uncoveredSince(view.account, liveIds, true, Date.now(), reachedBy);
      return since === null ? null : { since, join: false };
    }
    if (heard?.fetched !== false || view.account.source !== 'connector') return null;
    return { since: heard.since || (view.account.lastSyncedAt ?? ''), join: true };
  };
  const search = useSearch({ strict: false }) as HubSearch;
  const { connect: connectParam, reconnect: reconnectParam } = search;
  const allSpaces = useQuery(store, async () => (await store.allRows('space')).filter((s) => s.deleted === 0), []);
  const links = useQuery(store, async () => (await store.allRows('storeConnLink')).filter((l) => l.deleted === 0), []);
  const partyKindOf = (provider: string | undefined): ProviderKind =>
    (provider ? (catalogue.byId.get(provider)?.kind ?? connections?.find((c) => c.meta.store === provider)?.meta.kind) : undefined) ?? 'bank';

  const [ownPicker, setOwnPicker] = useState(() => !picker && banks && takeCatalogueIntent());
  const catalogueOpen = picker?.open ?? ownPicker;
  const setCatalogueOpen = picker?.onOpenChange ?? setOwnPicker;
  const [flow, setFlow] = useState<FlowRequest | null>(null);
  const pendingLogins = usePendingLogins((s) => s.logins);
  const forgetPending = usePendingLogins((s) => s.remove);
  const [manageId, setManageId] = useState<string | null>(null);
  const [ask, setAsk] = useState<JobAsk | null>(null);
  const [reportAnswers, setReportAnswers] = useState<Record<string, 'yes' | 'no'>>({});
  const cardWrite = useWriteFailure('connection-card');
  const [cardFailed, setCardFailed] = useState<string | null>(null);
  const ranges = useFetchedRanges();

  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const waits = Object.values(activity)
      .filter((a) => a.phase === 'done')
      .map((a) => (a.finishedAt ?? 0) + RESULT_TTL_MS - Date.now())
      .filter((ms) => ms > 0);
    if (waits.length === 0) return undefined;
    const handle = setTimeout(tick, Math.min(...waits) + 50);
    return () => clearTimeout(handle);
  }, [activity]);

  const signedIn = connectorsAvailable();

  // "Always report" means never asked: a question under a card with the standing answer is answered yes on landing
  useEffect(() => {
    if (!signedIn) return;
    for (const view of connections ?? []) {
      const jobId = pendingQuestionOf(view, bindings.get(view.meta.id));
      if (!jobId || !view.device?.reportFailures || autoAnswered.has(jobId)) continue;
      autoAnswered.add(jobId);
      setReportAnswers((s) => ({ ...s, [jobId]: 'yes' }));
      void ops.answerReport(view.meta.id, jobId, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rows and the relay's word are the inputs; ops is rebuilt every render
  }, [connections, bindings, signedIn]);

  // #445/#524: party-fed accounts no live connection fetches any more sit under no card, so they are listed here
  const orphaned = (bankAccounts ?? [])
    .filter((view) => kinds.includes(partyKindOf(view.account.provider ?? view.account.source)))
    .map((view) => ({ account: view.account, uncovered: uncoveredOf(view) }))
    .filter((entry): entry is { account: typeof entry.account; uncovered: Uncovered } => entry.uncovered !== null);
  const managed = connections?.find((c) => c.meta.id === manageId) ?? null;
  const spaceNames = new Map((allSpaces ?? []).map((s) => [s.id, s.name]));
  const kindOf = (view: ConnectionView): ProviderKind => view.meta.kind ?? catalogue.byId.get(view.meta.store)?.kind ?? 'store';

  const runSync = async (view: ConnectionView) => {
    await ops.syncNow(view.meta.id, {
      onChallenge: (job) => new Promise<string | null>((resolve) => setAsk({ job, provider: view.meta.store, resolve })),
    });
    setAsk(null);
  };

  const openFlow = (manifest: ProviderManifest, reconnectId: string | null) => {
    setCatalogueOpen(false);
    setFlow({ manifest, reconnectId });
  };

  const signInAgainFor = (view: ConnectionView): (() => void) | undefined => {
    const manifest = catalogue.byId.get(view.meta.store);
    if (!signedIn || !manifest || pendingLogins[view.meta.id]) return undefined;
    return () => openFlow(manifest, view.meta.id);
  };

  // #445: a reconnect door names the connection that fetched the account; while it exists the sign-in runs AS it,
  // so the server replaces its session: two sessions on one consent shared the bank's daily budget
  useEffect(() => {
    if (!connectParam || !signedIn) return;
    const manifest = catalogue.byId.get(connectParam);
    if (!manifest) return;
    // #527: a party another screen manages is connected there
    if (!kinds.includes(manifest.kind)) {
      void navigate({ to: manageRouteFor(manifest.kind), search: { connect: connectParam, reconnect: reconnectParam }, replace: true });
      return;
    }
    // the ids load a beat after the screen: a named connection waits for them rather than opening a fresh connect
    if (reconnectParam && liveIds === undefined) return;
    openFlow(manifest, reconnectParam && liveIds?.has(reconnectParam) ? reconnectParam : null);
    void navigate({ to: route, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the manifest map and the live ids are the inputs that change
  }, [connectParam, reconnectParam, catalogue.byId, liveIds]);

  const focusId = search.connection ? `conn-row-${search.connection}` : search.uncovered && `conn-uncovered-row-${search.uncovered}`;
  const rendered = (connections?.length ?? 0) + orphaned.length;
  useEffect(() => {
    if (!focusId || !flashIntoView(focusId)) return;
    void navigate({ to: route, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rows rendering is what the effect waits for
  }, [focusId, rendered]);

  const continueLogin = (login: PendingLogin) => {
    const manifest = catalogue.byId.get(login.provider);
    if (!manifest) return;
    setFlow({ manifest, reconnectId: login.reconnect ? login.connectionId : null, resume: { connectionId: login.connectionId, sessionId: login.sessionId, reconnect: login.reconnect } });
  };

  const cancelLogin = (login: PendingLogin) => {
    if (!login.error) void connectorApi.cancel(login.provider, login.sessionId).catch(() => undefined);
    forgetPending(login.connectionId);
  };

  const attach = (accountId: string) => {
    setSpaceAttachIntent(accountId);
    void navigate({ to: '/spaces/$spaceId/accounts', params: { spaceId } });
  };

  /** #524: only the accounts this connection itself fetches, never every account its party fed */
  const fetchedBy = (view: ConnectionView) =>
    (bankAccounts ?? []).filter((entry) => fetchingConnectionIds(entry.account, reachedBy).includes(view.meta.id));

  const nightly = (view: ConnectionView): boolean => fetchedByServer(catalogue.byId.get(view.meta.store));
  const reconnectLine = (): StateLine => ({ text: t('conn.state.reconnect'), warn: true });
  // a consent the relay no longer keeps reads as one to renew, whatever this device last saw
  const goneLine = (view: ConnectionView, binding: BindingView | undefined): StateLine | null => (!binding && ended(view) ? reconnectLine() : null);
  const serverLine = (view: ConnectionView, binding: BindingView | undefined): StateLine => {
    const attention = attentionLine(binding, t);
    if (attention) return attention;
    if (view.meta.status === 'expired' || ended(view)) return reconnectLine();
    const fetched = fetchedBy(view).map((entry) => entry.account.lastSyncedAt);
    return nightlyLine(binding, latest([binding?.lastScheduledSyncAt, view.device?.lastSyncAt, ...fetched]), t, lang);
  };

  const stateLine = (view: ConnectionView) => {
    const running = activity[view.meta.id];
    if (running?.phase === 'fetching' || resultStillFresh(running)) return <SyncResultLine id={view.meta.id} activity={running} kind={kindOf(view)} />;
    const inFlight = pendingLogins[view.meta.id];
    if (inFlight) {
      const line = pendingLine(inFlight, t);
      return (
        <span className={`block text-[11px] ${line.warn ? 'text-warning' : 'text-ink-3'}`} data-testid={`conn-state-${view.meta.id}`}>
          {line.text}
        </span>
      );
    }
    // what the relay heard last wins where it knows more than this device (a question the scheduler left, a dead session)
    const binding = bindings.get(view.meta.id);
    const line = heldLine(binding, t) ?? (nightly(view) ? serverLine(view, binding) : (relayLine(binding, t, lang) ?? goneLine(view, binding) ?? deviceLine(view, t, lang)));
    return (
      <span className={`block text-[11px] ${line.warn ? 'text-warning' : 'text-ink-3'}`} data-testid={`conn-state-${view.meta.id}`}>
        {line.text}
      </span>
    );
  };

  const rangeOf = (view: ConnectionView) => {
    const kind = kindOf(view);
    if (kind === 'registry') return null;
    const range = kind === 'bank' ? mergedRange(ranges, fetchedBy(view).map((entry) => entry.account.id)) : ranges?.[view.meta.id];
    // the server tells of its run over the older receipts before this device has pulled its first: "nothing fetched" beside it contradicts it
    const running = histories.get(view.meta.id);
    if (!range?.count && running && running.state !== 'done') return null;
    return (
      <span className="block text-[11px] text-ink-3" data-testid={`conn-range-${view.meta.id}`}>
        {rangeLine(range, t, lang)}
      </span>
    );
  };

  const historyOf = (view: ConnectionView) => {
    const history = histories.get(view.meta.id);
    if (!history || bindings.get(view.meta.id)?.held) return null;
    return (
      <span className="block text-[11px] text-ink-3" data-testid={`conn-history-${view.meta.id}`}>
        {historyLine(history, t, lang)}
      </span>
    );
  };

  const primaryAction = (view: ConnectionView) => {
    if (!signedIn) return null;
    const manifest = catalogue.byId.get(view.meta.store);
    const reconnect = (label: string) =>
      manifest ? (
        <Button size="sm" variant="outline" data-testid={`conn-signin-${view.meta.id}`} onClick={() => openFlow(manifest, view.meta.id)}>
          {label}
        </Button>
      ) : null;
    const inFlight = pendingLogins[view.meta.id];
    if (inFlight) {
      return (
        <Button size="sm" variant="outline" data-testid={`conn-continue-${view.meta.id}`} onClick={() => continueLogin(inFlight)}>
          {t('conn.pending.continue')}
        </Button>
      );
    }
    if (bindings.get(view.meta.id)?.held) {
      return (
        <Button size="sm" variant="outline" data-testid={`conn-held-check-${view.meta.id}`} onClick={() => setManageId(view.meta.id)}>
          {t('conn.held.check')}
        </Button>
      );
    }
    if (view.device?.state === 'blocked') return null;
    // the server fetches it; a device without the consent has nothing to renew while the consent lives
    if (nightly(view)) return view.meta.status === 'expired' || ended(view) ? reconnect(t('conn.reconnect')) : null;
    if (view.device?.state !== 'active' || view.meta.status === 'expired' || ended(view)) return reconnect(t('conn.reconnect'));
    if (!view.hasBundle) return reconnect(t('conn.signIn'));
    return (
      <button
        data-testid={`conn-sync-${view.meta.id}`}
        onClick={() => void runSync(view)}
        className="m-tap border-none bg-transparent text-[12px] font-medium text-accent-deep"
      >
        {t('conn.syncNow')}
      </button>
    );
  };

  const usedIn = (view: ConnectionView) => {
    const names = (links ?? []).filter((l) => l.instanceId === view.meta.id).map((l) => spaceNames.get(l.spaceId) ?? '').filter(Boolean);
    if (names.length === 0) return null;
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1 pl-9" data-testid={`conn-usedin-${view.meta.id}`}>
        <span className="text-[10px] text-ink-3">{t('conn.usedIn')}</span>
        {names.map((name) => (
          <span key={name} className="rounded-full bg-bg-2 px-2 py-0.5 text-[10px] font-medium text-ink-3">
            {name}
          </span>
        ))}
      </div>
    );
  };

  const connectionNames = new Map((connections ?? []).map((view) => [view.meta.id, view.meta.displayName]));
  const accountsOf = (view: ConnectionView) => {
    const mine = fetchedBy(view);
    return (
      <div className="mt-1.5 pl-9" data-testid={`conn-accounts-${view.meta.id}`}>
        {mine.length === 0 ? (
          <span className="block text-[11px] text-ink-3">{t('conn.noAccountsYet')}</span>
        ) : (
          mine.map((entry) => {
            const { account, attachedTo } = entry;
            const here = attachedTo.some((s) => s.spaceId === spaceId);
            return (
              <div key={account.id} className="flex items-center gap-2 py-1" data-testid={`conn-account-${account.id}`}>
                <Icon name="bank-outline" size={14} color="var(--m-ink-4)" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] text-ink">
                    {account.name} <span className="text-ink-3">{accountTail(account)}</span>
                  </span>
                  <ConnectionRole account={account} connectionId={view.meta.id} names={connectionNames} />
                  {attachedTo.length > 0 && (
                    <span className="flex flex-wrap gap-1" data-testid={`conn-account-usedin-${account.id}`}>
                      {attachedTo.map((s) => (
                        <span key={s.spaceId} className="rounded-full bg-bg-2 px-2 py-0.5 text-[10px] font-medium text-ink-3">
                          {s.name}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
                {signedIn && !here && (
                  <Button size="sm" variant="outline" data-testid={`conn-attach-${account.id}`} onClick={() => attach(account.id)}>
                    {t('conn.attachTo', { space: spaceNames.get(spaceId) ?? '' })}
                  </Button>
                )}
              </div>
            );
          })
        )}
      </div>
    );
  };

  const renderPending = (login: PendingLogin) => {
    const manifest = catalogue.byId.get(login.provider);
    const line = pendingLine(login, t);
    const logo = partyLogo(manifest?.logoRef);
    return (
      <div key={login.connectionId} className="border-b border-line-2 px-4 py-3.5 last:border-0" data-testid={`conn-pending-${login.connectionId}`}>
        <div className="flex items-center gap-3">
          {logo ? <Picture src={logo} className="h-6 w-6 rounded object-contain" /> : <Icon name="progress-clock" size={20} color="var(--m-ink-3)" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] text-ink">{manifest?.name ?? login.provider}</span>
            <span className={`block text-[11px] ${line.warn ? 'text-warning' : 'text-ink-3'}`} data-testid={`conn-pending-state-${login.connectionId}`}>
              {line.text}
            </span>
          </span>
          {!login.error && (
            <Button size="sm" variant="outline" data-testid={`conn-pending-continue-${login.connectionId}`} onClick={() => continueLogin(login)}>
              {t('conn.pending.continue')}
            </Button>
          )}
          <button
            data-testid={`conn-pending-cancel-${login.connectionId}`}
            aria-label={login.error ? t('conn.pending.dismiss') : t('conn.pending.cancel')}
            onClick={() => cancelLogin(login)}
            className="m-tap border-none bg-transparent text-ink-3"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>
    );
  };

  const writeOnCard = async (id: string, write: () => Promise<unknown>) => {
    setCardFailed(null);
    if (!(await cardWrite.run(write))) setCardFailed(id);
  };

  const reportAsk = (view: ConnectionView) => {
    const jobId = pendingQuestionOf(view, bindings.get(view.meta.id));
    if (!jobId || !signedIn) return null;
    const answered = reportAnswers[jobId] ?? (view.device?.reportFailures ? 'yes' : null);
    return (
      <div className="mt-2 pl-9">
        <ReportAsk
          testId={`conn-report-${view.meta.id}`}
          answered={answered}
          busy={false}
          onAnswer={(share) => {
            setReportAnswers((s) => ({ ...s, [jobId]: share ? 'yes' : 'no' }));
            void ops.answerReport(view.meta.id, jobId, share);
          }}
        />
      </div>
    );
  };

  // the days stay on this device's row, said here rather than kept quiet: the person may spend a sync on them
  const olderWaiting = (view: ConnectionView) => {
    const backfill = view.device?.backfill;
    if (!signedIn || !backfill || !olderHistoryWaits(backfill)) return null;
    const date = fmtDay(backfill.until, lang);
    return (
      <div className="mt-2 pl-9" data-testid={`conn-older-${view.meta.id}`}>
        <span className="block text-[11px] text-ink-3">{backfill.first ? t('conn.olderNextChosen', { date }) : t('conn.olderWaits', { date })}</span>
        <button
          data-testid={`conn-older-next-${view.meta.id}`}
          onClick={() => void writeOnCard(view.meta.id, () => ops.setOlderFirst(view.meta.id, !backfill.first))}
          className="m-tap mt-1 border-none bg-transparent p-0 text-left text-[12px] font-medium text-accent-deep"
        >
          {backfill.first ? t('conn.olderNextUndo') : t('conn.olderNext')}
        </button>
        <WriteFailedNote show={cardFailed === view.meta.id} testId={`conn-older-failed-${view.meta.id}`} className="px-0" />
      </div>
    );
  };

  const renderCard = (view: ConnectionView) => {
    const manifest = catalogue.byId.get(view.meta.store);
    const kind = kindOf(view);
    const logo = view.meta.icon ?? partyLogo(manifest?.logoRef);
    const healthy = view.device?.state === 'active' && view.hasBundle && !bindings.get(view.meta.id)?.held;
    return (
      <div key={view.meta.id} id={`conn-row-${view.meta.id}`} className="border-b border-line-2 px-4 py-3.5 last:border-0" data-testid={`conn-card-${view.meta.id}`}>
        <div className="flex items-center gap-3">
          {logo ? (
            <Picture src={logo} className="h-6 w-6 rounded object-contain" />
          ) : (
            <Icon name={kindIcon(kind)} size={20} color={healthy ? 'var(--m-accent-deep)' : 'var(--m-ink-3)'} />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-[15px] text-ink">{view.meta.displayName}</span>
              {healthy && <Icon name="check-circle" size={14} color="var(--m-accent-deep)" />}
              {manifest?.status.state === 'degraded' && (
                <span className="rounded-full bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold text-warning" data-testid={`conn-party-state-${view.meta.id}`}>
                  {t('conn.partyDegraded')}
                </span>
              )}
              {manifest?.status.state === 'paused' && (
                <span className="rounded-full bg-bg-2 px-1.5 py-0.5 text-[10px] font-semibold text-ink-3" data-testid={`conn-party-state-${view.meta.id}`}>
                  {t('conn.partyPaused')}
                </span>
              )}
            </span>
            {stateLine(view)}
            {rangeOf(view)}
            {historyOf(view)}
          </span>
          {primaryAction(view)}
          <button
            data-testid={`conn-manage-${view.meta.id}`}
            aria-label={t('conn.manage')}
            onClick={() => setManageId(view.meta.id)}
            className="m-tap border-none bg-transparent text-ink-3"
          >
            <Icon name="dots-horizontal" size={18} />
          </button>
        </div>
        <SyncLog
          activity={activity[view.meta.id]}
          name={view.meta.displayName}
          kind={kind}
          open={stepsOf === view.meta.id}
          onOpenChange={(open) => setStepsOf(open ? view.meta.id : null)}
          className="mt-1.5 pl-9"
        />
        {kind === 'store' ? usedIn(view) : accountsOf(view)}
        {olderWaiting(view)}
        {reportAsk(view)}
      </div>
    );
  };

  // All accounts stays quiet for an identity that can connect no bank and has none to show (demo, offline)
  const quiet = banks && !signedIn && (connections ?? []).length === 0 && orphaned.length === 0;

  return (
    <>
      <div data-testid={banks ? 'bank-connections' : 'service-connections'} hidden={quiet}>
        {!banks && (
          <div className="flex items-start gap-3 rounded-card border border-line bg-surface px-4 py-3" data-testid="conn-privacy">
            <Icon name="shield-lock-outline" size={18} color="var(--m-accent-deep)" />
            <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-ink-2">{t('conn.privacy')}</p>
          </div>
        )}

        {!signedIn && (
          <p className="mt-2 px-1 text-[12px] text-ink-3" data-testid="conn-signin-note">
            {t(banks ? 'conn.bankSignInNote' : 'conn.signInNote')}
          </p>
        )}

        {SECTIONS.filter(({ kind }) => kinds.includes(kind)).map(({ kind, captionKey }) => {
          const rows = (connections ?? []).filter((c) => kindOf(c) === kind);
          const known = new Set(rows.map((c) => c.meta.id));
          const starting = Object.values(pendingLogins).filter(
            (l) => !known.has(l.connectionId) && (catalogue.byId.get(l.provider)?.kind ?? 'store') === kind,
          );
          const endedRows = kind === 'store' ? (endedShops ?? []) : [];
          if (rows.length === 0 && starting.length === 0 && endedRows.length === 0) return null;
          return (
            <div key={kind}>
              <div className="m-cap mt-4 mb-1 px-1">{t(banks ? 'conn.bankConnections' : captionKey)}</div>
              <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid={`conn-list-${kind}`}>
                {starting.map(renderPending)}
                {rows.map(renderCard)}
                <EndedConnections rows={endedRows} reconnectFor={(row) => signInAgainFor({ meta: row, hasBundle: false })} />
              </div>
            </div>
          );
        })}

        {orphaned.length > 0 && (
          <div className="mt-4 overflow-hidden rounded-card border border-line bg-surface" data-testid="conn-uncovered">
            <div className="px-4 pt-3.5 pb-1">
              <span className="block text-[15px] text-ink">{t('conn.uncoveredTitle')}</span>
              <span className="block text-[12px] text-ink-3">{t('conn.uncoveredBody')}</span>
            </div>
            {orphaned.map(({ account, uncovered }) => {
              const party = account.provider ?? account.source;
              const manifest = catalogue.byId.get(party);
              const text = { date: uncoveredDateText(uncovered.since, lang), party: partyName(party) };
              // an account without an IBAN cannot be joined: a newcomer's sign-in would bring a second one
              const joinable = !uncovered.join || !!account.iban;
              let line = t('acct.uncovered', text);
              if (uncovered.join) line = t(joinable ? 'acct.sharedUncovered' : 'acct.sharedUncoveredNoJoin', text);
              return (
                <div
                  key={account.id}
                  id={`conn-uncovered-row-${account.id}`}
                  className="flex items-center gap-3 border-t border-line-2 px-4 py-3"
                  data-testid={`conn-uncovered-${account.id}`}
                >
                  <Icon name="bank-off-outline" size={18} color="var(--m-ink-4)" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-ink">
                      {account.name} <span className="text-ink-3">{accountTail(account)}</span>
                    </span>
                    <span className="block text-[11px] text-ink-3">{line}</span>
                  </span>
                  {manifest && signedIn && joinable && (
                    <Button
                      size="sm"
                      data-testid={`conn-uncovered-reconnect-${account.id}`}
                      onClick={() => (uncovered.join ? void navigate({ to: route, search: { join: account.id } }) : openFlow(manifest, null))}
                    >
                      {t('conn.reconnect')}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-4 overflow-hidden rounded-card border border-line bg-surface">
          <div className="flex items-center gap-3 px-4 py-3.5" data-testid="conn-add">
            <Icon name={banks ? 'bank-plus' : 'plus-circle-outline'} size={20} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] text-ink">{t(banks ? 'conn.addBank' : 'conn.add')}</span>
              <span className="block text-[12px] text-ink-3">{t(banks ? 'conn.addBankSub' : 'conn.addSub')}</span>
            </span>
            {signedIn ? (
              <Button size="sm" data-testid="conn-add-open" onClick={() => setCatalogueOpen(true)}>
                {t('conn.connect')}
              </Button>
            ) : (
              <span className="rounded-full bg-bg-2 px-2 py-0.5 text-[11px] font-medium text-ink-3">{t('conn.signInShort')}</span>
            )}
          </div>
        </div>

        {signedIn && !banks && (
          <button
            data-testid="conn-agents"
            onClick={() => void navigate({ to: '/connections/agents' })}
            className="m-tap mt-3 flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3.5 text-left"
          >
            <Icon name="desktop-classic" size={20} color="var(--m-ink-2)" />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] text-ink">{t('conn.agents')}</span>
              <span className="block text-[12px] text-ink-3">{t('conn.agentsSub')}</span>
            </span>
            <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
          </button>
        )}

        {!banks && (
          <>
            <p className="mt-3 px-1 text-[12px] text-ink-3" data-testid="conn-photo-note">
              {t('conn.photoNote')}
            </p>
            {signedIn && <ConnectionSyncCard />}
          </>
        )}
      </div>

      {banks ? (
        <BankPickerSheet
          open={catalogueOpen}
          onOpenChange={setCatalogueOpen}
          providers={catalogue.providers}
          loading={catalogue.loading}
          error={catalogue.error}
          onRetry={catalogue.reload}
          onPick={(manifest) => openFlow(manifest, null)}
        />
      ) : (
        <CatalogueSheet
          open={catalogueOpen}
          onOpenChange={setCatalogueOpen}
          providers={catalogue.providers.filter((p) => kinds.includes(p.kind))}
          loading={catalogue.loading}
          error={catalogue.error}
          onRetry={catalogue.reload}
          onPick={(manifest) => openFlow(manifest, null)}
        />
      )}

      <ConnectSteps flow={flow} onFlowChange={setFlow} catalogue={catalogue} />

      {banks && (
        <JoinAccountSheet
          accountId={search.join}
          manifestOf={(party) => catalogue.byId.get(party)}
          signedIn={signedIn}
          onSignIn={(manifest) => {
            void navigate({ to: route, replace: true });
            openFlow(manifest, null);
          }}
          onClose={() => router.history.back()}
        />
      )}

      <Sheet
        open={ask !== null}
        onOpenChange={(open) => {
          if (open || !ask) return;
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

      {managed && (
        <ConnectionSheet
          view={managed}
          held={bindings.get(managed.meta.id)?.held ? bindings.get(managed.meta.id) : undefined}
          onKept={noteKept}
          kind={kindOf(managed)}
          allSpaces={allSpaces ?? []}
          includedSpaceIds={(links ?? []).filter((l) => l.instanceId === managed.meta.id).map((l) => l.spaceId)}
          onSignInAgain={signInAgainFor(managed)}
          onClose={() => setManageId(null)}
        />
      )}
    </>
  );
}

export function ConnectionsScreen() {
  const { t } = useLang();
  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-connections">
      <AppBar
        title={t('conn.title')}
        leading={
          <IconButton label={t('action.back')} testId="connections-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={<HelpButton tourId="connections" />}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ConnectionHub kinds={SERVICE_KINDS} route="/connections" />
      </div>
    </div>
  );
}
