import { useEffect, useState } from 'react';
import { useRouter } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useData } from '@/app/data';
import { OFFLINE_REASON_KEYS, useOfflineReason } from '@/app/OfflineBanner';
import { usePendingSync } from '@/app/pendingSync';
import { logActivity } from '@/application/activity';
import { useQuery } from '@/db/useQuery';
import { LAST_SYNC_KEY } from '@/sync/engine';
import type { SyncEngine, SyncStatus } from '@/sync/engine';
import { readAwaiting } from '@/sync/generation';
import type { AwaitingSpace } from '@/sync/generation';
import { dismissRefusedChange, readRefusedChanges } from '@/sync/refused';
import { SPACES_TOTAL } from '@/sync/backend';
import type { RefusedChange } from '@/sync/refused';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { SYNC_STATUS_KEYS } from './syncStatusKeys';


// a person knows their data by what it is, not by the store's tables: related tables share one name
const KIND_KEYS: Readonly<Record<string, TranslationKey>> = {
  space: 'sync.kind.space',
  graph: 'sync.kind.space',
  account: 'sync.kind.account',
  accountLink: 'sync.kind.account',
  category: 'sync.kind.category',
  transaction: 'sync.kind.transaction',
  txMeta: 'sync.kind.transaction',
  txSeen: 'sync.kind.transaction',
  recurring: 'sync.kind.recurring',
  recurringDismiss: 'sync.kind.recurring',
  budget: 'sync.kind.budget',
  plan: 'sync.kind.budget',
  planSubject: 'sync.kind.budget',
  event: 'sync.kind.event',
  eventInfo: 'sync.kind.event',
  eventSpace: 'sync.kind.event',
  eventTx: 'sync.kind.event',
  eventFile: 'sync.kind.event',
  eventSplit: 'sync.kind.event',
  goal: 'sync.kind.goal',
  goalContribution: 'sync.kind.goal',
  receipt: 'sync.kind.receipt',
  receiptLink: 'sync.kind.receipt',
  receiptFile: 'sync.kind.receipt',
  linePreference: 'sync.kind.receipt',
  storeConn: 'sync.kind.receipt',
  storeConnLink: 'sync.kind.receipt',
  holding: 'sync.kind.investment',
  lot: 'sync.kind.investment',
};
const refusedKindKey = (entity: string): TranslationKey => KIND_KEYS[entity] ?? 'sync.kind.other';

// the server's limit a change ran into, in the person's words; a refusal that names none says nothing more
const refusedWhyKey = (code: string | undefined): TranslationKey | null => {
  if (code === SPACES_TOTAL) return 'sync.page.refusedSpaces';
  return code?.startsWith('change-') ? 'sync.page.refusedTooLarge' : null;
};

function RefusedWhy({ code }: Readonly<{ code: string | undefined }>) {
  const { t } = useLang();
  const key = refusedWhyKey(code);
  if (!key) return null;
  return (
    <span className="block text-[12px] text-ink-2" data-testid="sync-page-refused-why">
      {t(key)}
    </span>
  );
}

/** a hold shorter than this is the server catching its breath, not worth a word */
const HELD_WORTH_SAYING_MS = 60_000;

type ResendOutcome = { kind: 'sending' } | { kind: 'sent' } | { kind: 'refused'; n: number } | { kind: 'unfinished' };

function useWhen(): (ms: number) => string {
  const { lang } = useLang();
  return (ms) => new Date(ms).toLocaleString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function Fact({ label, value, testId, warn }: Readonly<{ label: string; value: string; testId: string; warn?: boolean }>) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-line px-4 py-3 first:border-t-0">
      <span className="text-[14px] text-ink-2">{label}</span>
      <span className="shrink-0 text-right text-[14px] font-medium" style={{ color: warn ? 'var(--m-warning)' : 'var(--m-ink)' }} data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

function StatusCard({ engine }: Readonly<{ engine: SyncEngine }>) {
  const { t } = useLang();
  const { store } = useData();
  const when = useWhen();
  const [status, setStatus] = useState<SyncStatus>(engine.getStatus());
  useEffect(() => engine.onStatus(setStatus), [engine]);
  const lastSync = useQuery(store, async () => (await store.metaGet(LAST_SYNC_KEY))?.value as number | undefined, []);
  const offlineReason = useOfflineReason();
  const pending = usePendingSync();
  const healthy = status === 'idle' || status === 'syncing';
  const hold = engine.pushHold();
  const held = hold && hold.until - Date.now() > HELD_WORTH_SAYING_MS ? hold : null;
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      <div className="flex items-center gap-3 px-4 py-3.5">
        <Icon name={healthy ? 'cloud-check-outline' : 'cloud-alert-outline'} size={22} color={healthy ? 'var(--m-accent)' : 'var(--m-warning)'} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] text-ink" data-testid="sync-page-status">
            {t(SYNC_STATUS_KEYS[status])}
          </span>
          {offlineReason && (
            <span className="block text-[12px]" style={{ color: 'var(--m-warning)' }} data-testid="sync-page-reason">
              {t(OFFLINE_REASON_KEYS[offlineReason])}
            </span>
          )}
          {held && (
            <span className="block text-[12px]" style={{ color: 'var(--m-warning)' }} data-testid="sync-page-held">
              {t('sync.page.held', { when: when(held.until) })}
            </span>
          )}
        </span>
      </div>
      <Fact label={t('sync.page.lastInStep')} value={lastSync ? when(lastSync) : t('sync.never')} testId="sync-page-last" />
      <Fact label={t('sync.page.waiting')} value={String(pending)} testId="sync-page-waiting" />
    </div>
  );
}

function RefusedCard({ engine }: Readonly<{ engine: SyncEngine }>) {
  const { t } = useLang();
  const { store, repo, spaceId } = useData();
  const when = useWhen();
  const refused = useQuery(store, () => readRefusedChanges(store), [], [] as RefusedChange[]);
  const [outcome, setOutcome] = useState<ResendOutcome | null>(null);

  const sendAgain = async () => {
    setOutcome({ kind: 'sending' });
    const finished = await engine.retryRefused();
    // written after the round: the line itself must not be among what is offered again
    void logActivity(store, repo, spaceId, 'syncResend');
    const left = await readRefusedChanges(store);
    // a round that did not finish may not have offered them: saying "still refused" then would blame the server
    if (left.length === 0) setOutcome({ kind: 'sent' });
    else if (!finished) setOutcome({ kind: 'unfinished' });
    else setOutcome({ kind: 'refused', n: left.length });
  };

  const dismiss = async (change: RefusedChange) => {
    await dismissRefusedChange(store, change.spaceId, change.opId);
    // the line belongs where the change was made; a feed or an event's scope has no history of its own
    const home = (await store.get('space', change.spaceId)) ? change.spaceId : spaceId;
    void logActivity(store, repo, home, 'syncDismiss');
  };

  const outcomeText = (): string | null => {
    if (!outcome || outcome.kind === 'sending') return null;
    if (outcome.kind === 'sent') return t('sync.page.sentAll');
    if (outcome.kind === 'unfinished') return t('sync.page.unfinished');
    return t('sync.page.stillRefused', { n: outcome.n });
  };
  const said = outcomeText();

  return (
    <>
      <p className="m-cap mt-4 mb-1 px-1">{t('sync.page.refusedTitle')}</p>
      <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="sync-page-refused">
        {refused.length === 0 ? (
          <p className="px-4 py-3.5 text-[14px] text-ink-3" data-testid="sync-page-refused-none">
            {t('sync.page.refusedNone')}
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-2 px-4 py-3.5">
              <p className="text-[13px] leading-relaxed text-ink-2">{t('sync.page.refusedInfo')}</p>
              <p className="text-[13px] leading-relaxed text-ink-3">{t('sync.page.refusedHint')}</p>
            </div>
            {refused.map((change) => (
              <div key={`${change.spaceId}:${change.opId}`} className="flex items-center gap-3 border-t border-line px-4 py-3" data-testid="sync-page-refused-item">
                <Icon name="cloud-alert-outline" size={20} color="var(--m-warning)" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] text-ink">{t(refusedKindKey(change.entity))}</span>
                  {change.at > 0 && <span className="block text-[12px] text-ink-3">{when(change.at)}</span>}
                  <RefusedWhy code={change.refusedFor} />
                </span>
                <Button size="sm" variant="outline" data-testid="sync-page-dismiss" onClick={() => void dismiss(change)}>
                  {t('sync.page.dismiss')}
                </Button>
              </div>
            ))}
            <div className="border-t border-line px-4 py-3">
              <Button size="sm" data-testid="sync-page-send-again" disabled={outcome?.kind === 'sending'} onClick={() => void sendAgain()}>
                {outcome?.kind === 'sending' ? t('sync.page.sending') : t('sync.page.sendAgain')}
              </Button>
            </div>
          </>
        )}
      </div>
      {said && (
        <output className="block px-1 pt-2 text-[13px] text-ink-2" data-testid="sync-page-outcome">
          {said}
        </output>
      )}
    </>
  );
}

// #829: the notice after a restore is said once; what the device goes on keeping for the server stays readable here
function KeptCard() {
  const { t } = useLang();
  const { store } = useData();
  const kept = useQuery(store, () => readAwaiting(store), [], [] as AwaitingSpace[]);
  if (kept.length === 0) return null;
  return (
    <>
      <p className="m-cap mt-4 mb-1 px-1">{t('sync.page.keptTitle')}</p>
      <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="sync-page-kept">
        <p className="px-4 py-3.5 text-[13px] leading-relaxed text-ink-2">{t('sync.page.keptInfo')}</p>
        {kept.map((space) => (
          <div key={space.spaceId} className="flex items-center gap-3 border-t border-line px-4 py-3" data-testid="sync-page-kept-item">
            <Icon name="cellphone" size={20} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{space.name || t('sync.page.keptUnnamed')}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** how this device stands with the server: in step or not, what waits, what the server refused */
export function SyncScreen() {
  const { t } = useLang();
  const { engine } = useData();
  const router = useRouter();
  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-settings-sync">
      <AppBar
        title={t('sync.status')}
        leading={
          <IconButton label={t('action.back')} testId="settingssync-back" onClick={() => router.history.back()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {engine ? (
          <>
            <StatusCard engine={engine} />
            <KeptCard />
            <RefusedCard engine={engine} />
          </>
        ) : (
          // offline and demo profiles have no server: nothing here is a fault
          <div className="flex items-start gap-3 rounded-card border border-line bg-surface px-4 py-3.5" data-testid="sync-page-local-only">
            <Icon name="cellphone" size={22} color="var(--m-ink-3)" />
            <p className="text-[14px] leading-relaxed text-ink-2">{t('sync.page.localOnly')}</p>
          </div>
        )}
      </div>
    </div>
  );
}
