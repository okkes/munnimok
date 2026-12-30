import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { config } from '@/app/config';
import { isNativeApp } from '@/lib/platform';
import { nativeSignedOutUri } from '@/features/auth/nativeAuth';
import { LOCALES, useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import { destroyIdentityData, useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import { applyHistoryMove, historyMoveImpact } from '@/application/historyStart';
import type { HistoryMoveImpact } from '@/application/historyStart';
import { OFFLINE_REASON_KEYS, useOfflineReason } from '@/app/OfflineBanner';
import { usePendingSync } from '@/app/pendingSync';
import { oidcSignOut } from '@/app/authToken';
import { useSession } from '@/app/session';
import { AppBar } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Row } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { WriteFailedNote, useFormSave, useWriteFailure } from '@/ui/WriteFailedNote';
import { useQuery } from '@/db/useQuery';
import type { StorageBackend } from '@/db/backend';
import { SpacePicture } from '@/features/spaces/SpacePicture';
import { useMyRole } from '@/features/spaces/SpaceSharing';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { SharedSpaceBadge } from '@/features/spaces/SpaceSwitcher';
import { PERIOD_KEYS } from '@/features/spaces/PeriodSettingsScreen';
import { DEFAULT_HISTORY_MONTHS, isoMonthsAgo } from '@/features/spaces/spaceDefaults';
import { LedgerCurrencySheet } from '@/features/spaces/LedgerCurrencySheet';
import { LAST_SYNC_KEY } from '@/sync/engine';
import type { SyncStatus } from '@/sync/engine';
import { countHeld } from '@/sync/heldChoice';
import { readRefusedChanges } from '@/sync/refused';
import type { SpaceRow } from '@/db/types';
import { SpaceNotificationsCard } from './SpaceNotificationsCard';
import { SYNC_STATUS_KEYS } from './syncStatusKeys';
import { disablePush } from '@/lib/push';

interface SyncFacts {
  lastSyncLabel: string;
  offlineReason: ReturnType<typeof useOfflineReason>;
  pending: number;
  refused: number;
  held: number;
}

// exactly two lines always: a row that grew and shrank made the settings list jump
function syncSubLine(t: TFunc, { lastSyncLabel, offlineReason, pending, refused, held }: SyncFacts): { text: string; id: string } {
  if (held > 0) return { text: t('sync.heldShort', { n: held }), id: 'settings-sync-held' };
  // a refused change needs the person; what merely waits goes out by itself
  if (refused > 0) return { text: t('sync.refusedShort', { n: refused }), id: 'settings-sync-refused' };
  if (pending > 0) return { text: t('sync.savedWaiting'), id: 'settings-sync-pending' };
  if (offlineReason) return { text: t(OFFLINE_REASON_KEYS[offlineReason]), id: 'settings-sync-reason' };
  return { text: `${t('sync.lastSync')}: ${lastSyncLabel}`, id: 'settings-sync-last' };
}

function SyncStatusRow({ onOpen }: Readonly<{ onOpen: () => void }>) {
  const { t, lang } = useLang();
  const { store, engine } = useData();
  const [status, setStatus] = useState<SyncStatus>(engine?.getStatus() ?? 'idle');
  useEffect(() => engine?.onStatus(setStatus), [engine]);
  const lastSync = useQuery(store, async () => (await store.metaGet(LAST_SYNC_KEY))?.value as number | undefined, []);
  const refused = useQuery(store, async () => (engine ? (await readRefusedChanges(store)).length : 0), [engine], 0);
  const held = useQuery(store, async () => (engine ? countHeld(store) : 0), [engine], 0);
  const offlineReason = useOfflineReason();
  const pending = usePendingSync();

  if (!engine) {
    // offline and demo profiles have no server: the page says so, no fault is shown
    return <Row testId="settings-sync-row" icon="cellphone" title={t('sync.status')} sub={t('sync.localOnlyShort')} onClick={onOpen} />;
  }
  const healthy = (status === 'idle' || status === 'syncing') && refused === 0 && held === 0;
  const lastSyncLabel = lastSync
    ? new Date(lastSync).toLocaleString(LOCALES[lang], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : t('sync.never');
  const { text: subLine, id: subId } = syncSubLine(t, { lastSyncLabel, offlineReason, pending, refused, held });
  return (
    <button
      type="button"
      onClick={onOpen}
      className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3.5 text-left text-[15px] text-ink"
      data-testid="settings-sync-row"
    >
      <Icon
        name={healthy ? 'cloud-check-outline' : 'cloud-alert-outline'}
        size={20}
        color={healthy ? 'var(--m-accent)' : 'var(--m-warning)'}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate" data-testid="settings-sync-status">
          {t(SYNC_STATUS_KEYS[status])}
        </span>
        <span
          className="block truncate text-[11px]"
          style={{ color: offlineReason || refused > 0 ? 'var(--m-warning)' : 'var(--m-ink-3)' }}
          data-testid={subId}
        >
          {subLine}
        </span>
      </span>
      <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
    </button>
  );
}

function SpaceHeaderRow({ space, onClick }: Readonly<{ space: SpaceRow | undefined; onClick: () => void }>) {
  const { t } = useLang();
  return (
    <button
      data-testid="settings-space-row"
      onClick={onClick}
      className="m-tap mb-4 flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3.5 text-left"
    >
      {space?.picture ? (
        <SpacePicture space={space} className="h-11 w-11" />
      ) : (
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
          style={{
            background: `color-mix(in srgb, ${space?.color ?? 'var(--m-accent)'} 16%, transparent)`,
            color: space?.color ?? 'var(--m-accent-deep)',
          }}
        >
          <Icon name={space?.icon ?? (space?.kind === 'shared' ? 'account-group-outline' : 'leaf')} size={22} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 truncate text-[15px] font-semibold text-ink">{space?.name ?? ''}</span>
          {space?.kind === 'shared' && <SharedSpaceBadge testId="settings-space-shared-badge" />}
        </span>
        <span className="block truncate text-[12px] text-ink-3">
          {t('settings.spaceCardSub')}
          {space?.kind === 'shared' && space.createdByName && <> · {t('space.createdBy', { name: space.createdByName })}</>}
        </span>
      </span>
      <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
    </button>
  );
}

/** budgets, goals, recurring costs and plans hold amounts in the space's currency and name none of their own: once the
 *  space keeps any, a new currency would read every one of them in another money, so it stays as it is */
async function spaceKeepsAmounts(store: StorageBackend, spaceId: string): Promise<boolean> {
  for (const entity of ['budget', 'goal', 'goalContribution', 'recurring', 'plan', 'planSubject'] as const) {
    if ((await store.bySpace(entity, spaceId)).some((row) => row.deleted === 0)) return true;
  }
  return false;
}

export function SettingsScreen() {
  const { t, lang } = useLang();
  const { store, repo, spaceId } = useData();
  const activeSpace = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const { identity, logout } = useSession();
  const navigate = useNavigate();
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // moving the history start is impactful: the date stays a draft, consequences counted, until Apply
  const [historyDraft, setHistoryDraft] = useState<string | null>(null);
  const [historyImpact, setHistoryImpact] = useState<HistoryMoveImpact | null>(null);
  const myRole = useMyRole(spaceId, identity?.kind === 'user');
  const readOnly = myRole === 'reader';

  const currencyFixed = useQuery(store, async () => spaceKeepsAmounts(store, spaceId), [spaceId]);

  const updateSpace = async (changes: Partial<Pick<SpaceRow, 'currency' | 'historyStartDate'>>) => {
    if (!activeSpace || readOnly) return;
    await repo.upsert('space', activeSpace.id, activeSpace.id, changes);
    void logActivity(store, repo, activeSpace.id, 'spaceEdit', activeSpace.name);
  };

  const stageHistoryDate = (value: string) => {
    setHistoryDraft(value);
    setHistoryImpact(null);
    void historyMoveImpact(store, spaceId, value).then(setHistoryImpact);
  };
  const closeHistory = (open: boolean) => {
    setHistoryOpen(open);
    if (!open) {
      setHistoryDraft(null);
      setHistoryImpact(null);
    }
  };
  const currencyFailure = useWriteFailure('space-currency');
  const historySave = useFormSave('space-history', historyOpen);
  const applyHistory = () => {
    if (historyDraft && !readOnly) void historySave.save(() => applyHistoryMove(store, repo, spaceId, historyDraft), () => closeHistory(false));
  };
  // a jump further than ~a month back deserves the step-slowly hint
  const bigOlderJump =
    historyImpact?.direction === 'older' &&
    !!historyDraft &&
    (new Date(activeSpace?.historyStartDate ?? historyDraft).getTime() - new Date(historyDraft).getTime()) / 86_400_000 > 31;

  const settingValue = (testId: string) => {
    if (!activeSpace) return undefined;
    if (testId === 'settings-period-row') {
      return <span className="text-[12px] text-ink-3">{t(PERIOD_KEYS[activeSpace.periodType])}</span>;
    }
    if (testId === 'settings-currency-row') {
      return (
        <span className="rounded-md bg-bg-2 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink-3" data-testid="settings-currency-value">
          {activeSpace.currency}
        </span>
      );
    }
    if (testId === 'settings-history-row') {
      const iso = activeSpace.historyStartDate ?? isoMonthsAgo(DEFAULT_HISTORY_MONTHS);
      return (
        <span className="text-[12px] text-ink-3">
          {new Date(`${iso}T00:00:00`).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' })}
        </span>
      );
    }
    return undefined;
  };
  const signOut = async () => {
    const current = identity;
    // #549: signed out, this device stops receiving the person's notifications
    // (capped: an unreachable server never holds up the sign-out)
    if (current?.kind === 'user') {
      await Promise.race([disablePush().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2000))]);
    }
    logout();
    // user and offline identities keep their local data; only the demo resets to pristine on sign-out
    if (current?.kind === 'user') {
      // native: the end-session round-trip runs in the auth session that signed in (Logto's cookie lives there) and
      // lands on munni-<env>-<platform>://signed-out, the registered post sign-out redirect URI
      const postLogout = isNativeApp() ? nativeSignedOutUri() : window.location.origin;
      if (!current.testAuth && (await oidcSignOut(postLogout))) return; // full OIDC logout redirects
      await navigate({ to: '/login' });
      return;
    }
    await navigate({ to: '/login' });
    if (current?.kind === 'demo') await destroyIdentityData(current);
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-settings">
      <AppBar large title={t('screen.settings')} />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {/* the space card is the scope label: everything below until the
            "Everywhere" caption belongs to THIS space (user request — the
            old "This space · x" text + Settings row collapsed into it) */}
        <SpaceHeaderRow space={activeSpace} onClick={() => void navigate({ to: '/spaces/$spaceId', params: { spaceId } })} />
        <div className="mb-4 overflow-hidden rounded-card border border-line bg-surface">
          <SyncStatusRow onOpen={() => void navigate({ to: '/settings/sync' })} />
        </div>
        {/* the feature doors group by intent (redesign ruling):
            Plan / Track / Learn / Setup. */}
        {(
          [
            {
              capKey: 'settings.groupPlan',
              rows: [
                { testId: 'settings-budgets-row', icon: 'wallet-outline', labelKey: 'budgets.title', to: '/budgets' },
                { testId: 'settings-planning-row', icon: 'clipboard-text-outline', labelKey: 'plan.title', to: '/planning' },
              ],
            },
            {
              capKey: 'settings.groupTrack',
              rows: [
                // #577: the bar can drop transactions and portfolio — Home and these rows keep their doors
                { testId: 'settings-transactions-row', icon: 'format-list-bulleted', labelKey: 'tab.transactions', to: '/transactions' },
                // receipts are a space view: what shows depends on which connections this space includes
                { testId: 'settings-receipts-row', icon: 'receipt-text-outline', labelKey: 'receipts.title', to: '/receipts' },
                // #128: the recurring manager left the tab bar — Home and this row are its doors
                { testId: 'settings-recurring-row', icon: 'autorenew', labelKey: 'screen.recurring', to: '/recurring' },
                { testId: 'settings-events-row', icon: 'party-popper', labelKey: 'events.title', to: '/events' },
                // splits live here, not in Global: attachment and the transactions picked from belong to the current space
                { testId: 'settings-splits-row', icon: 'account-cash-outline', labelKey: 'splits.title', to: '/splits', userOnly: true },
                { testId: 'settings-goals-row', icon: 'flag-outline', labelKey: 'goals.title', to: '/goals' },
                { testId: 'settings-debts-row', icon: 'hand-coin-outline', labelKey: 'debts.title', to: '/debts' },
                { testId: 'settings-portfolio-row', icon: 'chart-timeline-variant', labelKey: 'pf.title', to: '/portfolio' },
              ],
            },
            {
              capKey: 'settings.groupLearn',
              rows: [
                { testId: 'settings-insights-row', icon: 'lightbulb-outline', labelKey: 'ins.title', to: '/insights' },
                { testId: 'settings-trends-row', icon: 'chart-bar', labelKey: 'trends.title', to: '/trends' },
              ],
            },
            {
              capKey: 'settings.groupSetup',
              rows: [
                { testId: 'settings-space-accounts-row', icon: 'wallet-outline', labelKey: 'space.financialAccounts', to: '/spaces/$spaceId/accounts' },
                { testId: 'settings-space-members-row', icon: 'account-multiple-outline', labelKey: 'space.members', to: '/spaces/$spaceId/members', userOnly: true },
                { testId: 'settings-categories-row', icon: 'shape-outline', labelKey: 'screen.categories', to: '/categories' },
                { testId: 'settings-period-row', icon: 'calendar-month-outline', labelKey: 'space.periodTitle', to: '/spaces/$spaceId/period' },
                { testId: 'settings-currency-row', icon: 'cash-100', labelKey: 'space.ledgerCurrency', sheet: 'currency' },
                { testId: 'settings-history-row', icon: 'history', labelKey: 'space.historyStart', sheet: 'history' },
                { testId: 'settings-navigation-row', icon: 'dock-bottom', labelKey: 'nav.title', to: '/spaces/$spaceId/navigation' },
              ],
            },
          ] as const
        ).map((group, groupIndex) => (
          <div key={group.capKey}>
            <p className={`px-1 pb-1 text-[10px] font-semibold tracking-wide text-ink-3 uppercase ${groupIndex === 0 ? '' : 'pt-3'}`}>
              {t(group.capKey)}
            </p>
            <div className="overflow-hidden rounded-card border border-line bg-surface">
              {group.rows
                .filter((row) => !('userOnly' in row) || identity?.kind === 'user')
                .map((row) => (
                  <Row
                    key={row.testId}
                    testId={row.testId}
                    icon={row.icon}
                    title={t(row.labelKey)}
                    trailing={settingValue(row.testId)}
                    onClick={() => {
                      if (!('sheet' in row)) {
                        void navigate({ to: row.to, params: { spaceId } });
                      } else if (row.sheet === 'currency') {
                        setCurrencyOpen(true);
                      } else {
                        setHistoryOpen(true);
                      }
                    }}
                  />
                ))}
            </div>
          </div>
        ))}

        <WriteFailedNote show={currencyFailure.failed} testId="space-currency-failed" className="pt-1" />

        {/* #549: notifications are chosen per space — keyed, so a switch of space starts the card fresh */}
        <SpaceNotificationsCard key={spaceId} />

        <p className="m-cap mt-4 mb-1 px-1" data-testid="settings-scope-global">
          {t('settings.scopeGlobal')}
        </p>
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          <Row
            testId="settings-global-row"
            icon="earth"
            title={t('settings.global')}
            sub={t('settings.globalSub')}
            onClick={() => void navigate({ to: '/settings/global' })}
          />
        </div>

        <div className="mt-4 overflow-hidden rounded-card border border-line bg-surface">
          <button
            data-testid="settings-signout"
            onClick={() => void signOut()}
            className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3.5 text-left text-[15px] text-negative"
          >
            <Icon name="logout" size={20} />
            <span className="flex-1">{t('settings.signOut')}</span>
          </button>
        </div>

        <div className="pt-6 pb-6 text-center text-[11px] text-ink-3">
          munni · v{__APP_VERSION__} · build {String(__BUILD_NUMBER__)}
          {config.channel !== 'production' && ` · ${config.channel || 'local'}`}
        </div>
      </div>

      {/* picking a value applies immediately (LWW makes it safe) */}
      <LedgerCurrencySheet
        open={currencyOpen}
        onOpenChange={setCurrencyOpen}
        value={activeSpace?.currency}
        onPick={(c) => void currencyFailure.run(() => updateSpace({ currency: c }))}
        testIdPrefix="space-currency"
        disabled={readOnly || currencyFixed !== false}
        note={
          <>
            <ReadOnlyNote testId="space-currency-readonly-note" />
            {currencyFixed && (
              <p className="px-1 pb-2 text-[12px] leading-snug text-ink-3" data-testid="space-currency-fixed">
                {t('space.currencyFixed')}
              </p>
            )}
          </>
        }
      />

      <Sheet open={historyOpen} onOpenChange={closeHistory} title={t('space.historyStart')} size="form">
        <div className="flex flex-col gap-3 pt-1">
          <p className="text-[12px] text-ink-3">{t('space.historyStartSub')}</p>
          <ReadOnlyNote testId="space-history-readonly-note" />
          <input
            data-testid="space-history-start"
            type="date"
            value={historyDraft ?? activeSpace?.historyStartDate ?? isoMonthsAgo(DEFAULT_HISTORY_MONTHS)}
            disabled={readOnly}
            onChange={(e) => {
              if (e.target.value) stageHistoryDate(e.target.value);
            }}
            className="h-12 w-full appearance-none rounded-input border border-line bg-surface px-4 text-left text-[15px] text-ink outline-none"
          />
          {historyDraft && historyImpact && historyImpact.direction !== 'none' && (
            <div className="flex flex-col gap-2 rounded-card border border-line bg-bg-2 px-4 py-3" data-testid="space-history-impact">
              {historyImpact.direction === 'newer' ? (
                <>
                  {historyImpact.feedHiddenCount > 0 && (
                    <p className="text-[12px] text-ink-2">{t('space.historyHideCount', { n: historyImpact.feedHiddenCount })}</p>
                  )}
                  {historyImpact.manualDeleteCount > 0 && (
                    <p className="text-[12px] font-medium text-negative" data-testid="space-history-delete-warn">
                      {t('space.historyDeleteCount', { n: historyImpact.manualDeleteCount })}
                    </p>
                  )}
                  {historyImpact.feedHiddenCount === 0 && historyImpact.manualDeleteCount === 0 && (
                    <p className="text-[12px] text-ink-3">{t('space.historyNoImpact')}</p>
                  )}
                </>
              ) : (
                <>
                  <p className="text-[12px] text-ink-2" data-testid="space-history-surface-note">
                    {t('space.historySurfaceCount', { n: historyImpact.surfacedCount })}
                  </p>
                  {bigOlderJump && <p className="text-[12px] text-ink-3">{t('space.historyStepHint')}</p>}
                </>
              )}
              <WriteFailedNote show={historySave.failed} testId="space-history-failed" />
              <Button size="sm" data-testid="space-history-apply" onClick={applyHistory}>
                {t('space.historyApply')}
              </Button>
            </div>
          )}
        </div>
      </Sheet>
    </div>
  );
}
