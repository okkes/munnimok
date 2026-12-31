import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { Span } from '@sentry/react';
import { LOCALES, useLang } from '@/i18n';
import { Icon } from '@/ui/Icon';
import type { StorageBackend } from '@/db/backend';
import { destroyStorage, openStorageBackend, storeProven } from '@/db/openStore';
import type { StoreUse } from '@/db/openStore';
import { StoreTrouble } from '@/db/storeFaults';
import { Repo } from '@/db/repo';
import { setPredictionCountry } from '@/domain/predictCategory';
import { forgetDeviceId, getClock, getDeviceId } from '@/db/device';
import { seedDemoIfNeeded } from '@/db/seed';
import { ApiSyncBackend } from '@/sync/backend';
import { SyncEngine } from '@/sync/engine';
import type { SyncStatus } from '@/sync/engine';
import { SpaceAccess } from '@/sync/spaceAccess';
import { config } from './config';
import { requestOutboxSync } from './pwa';
import { clearSwSession, jwtExpiryMs, mirrorSessionForSw } from '@/lib/swBridge';
import { measure, tagSpacePeriod } from '@/lib/perf';
import { loadCode } from '@/lib/codeLoad';
import { reportError } from '@/lib/report';
import { bundledWebBuild, ensurePersistentStorage } from '@/lib/platform';
import { disablePush } from '@/lib/push';
import { isAccountPaused, subscribeAccountPause } from './accountPause';
import { getAccessToken, oidcSignIn, waitForAuthReady } from './authToken';
import { BOOT_STEPS, bootMovement, useBootStep } from './bootStep';
import type { BootStep, BootWork } from './bootStep';
import { REHEAL_KEY, connectTuning, diagnoseText } from './diagnose';
import { identityStore } from './identityStore';
import { usePhoneFull } from './StoreNotices';
import { StoreTroubleScreen } from './StoreTroubleScreen';
import { clearStaleLogtoState } from '@/lib/authState';
import { clearQueryCache } from '@/db/useQuery';
import { forgetNavCache } from '@/features/navigation/navCache';
import { forgetReceiptSettings } from '@/features/shopping/receiptConsent';
import { adoptedStoreKeys } from '@/features/auth/offlineProfiles';
import { pendingConversion } from '@/features/auth/goOfflineProgress';
import { markDeviceDisconnected } from '@/features/auth/deviceDisconnected';
import { watchDeviceStanding } from './deviceStanding';
import { identityKey, signOutToLogin, useSession } from './session';
import type { Identity } from './session';
import { useEvicted } from './evicted';
import { followTrigger } from '@/application/followTrigger';
import type { FollowTrigger } from '@/application/followTrigger';

const ACTIVE_SPACE_KEY = 'activeSpaceId';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const liveSpaces = async (store: StorageBackend) => (await store.allRows('space')).filter((s) => s.deleted === 0);

/** fail closed: network/auth failures retry with backoff, never spawn an empty duplicate space;
 * local data loads without a server */
export async function bootstrapUserSpaces(
  store: StorageBackend,
  engine: SyncEngine,
  isCancelled: () => boolean,
  baseRetryMs = 2_000,
  onAttemptFailed?: (attempt: number) => void,
): Promise<void> {
  const hasLocalSpaces = async () => (await liveSpaces(store)).length > 0;

  for (let attempt = 0; ; attempt++) {
    await engine.syncAll().catch(() => undefined);
    // the round, not the status: a refused token leaves the status idle while the server confirmed nothing
    if (engine.lastRoundOk()) break; // server confirmed our spaces
    if (await hasLocalSpaces()) return; // offline but usable — local-first
    // brand-new device with nothing local: keep trying (capped backoff) and tell the UI, so a broken server is visible
    onAttemptFailed?.(attempt + 1);
    await sleep(Math.min(baseRetryMs * 2 ** attempt, baseRetryMs * 8));
    if (isCancelled()) return;
  }

  // a cancelled instance must never write: a StrictMode/HMR double-mount's stale bootstrap
  // re-set needsOnboarding after onboarding finished
  if (isCancelled()) return;

  if (!(await hasLocalSpaces())) {
    // a confirmed brand-new user gets no space (the Mina tutorial's create-step provides one); any Mina marker means the
    // first-run is owned, so this does not re-fire on every start (the ambush bug)
    if (!(await minaMarkerExists(store))) {
      await store.metaPut('needsOnboarding', true);
      await store.metaPut('minaTutorialPending', true);
    }
  }
}

async function minaMarkerExists(store: StorageBackend): Promise<boolean> {
  for (const key of ['minaTutorialPending', 'minaTutorialState', 'minaTutorialDone']) {
    if ((await store.metaGet(key))?.value) return true;
  }
  return false;
}

const minaTourRuns = async (store: StorageBackend): Promise<boolean> =>
  !!((await store.metaGet('minaTutorialState'))?.value as { active?: boolean } | undefined)?.active;

/** zero spaces is legal only while the Mina tutorial owns the first-run; anything else is a hard bug */
const minaOwnsFirstRun = async (store: StorageBackend): Promise<boolean> =>
  !!(await store.metaGet('minaTutorialPending'))?.value || minaTourRuns(store);

async function restoreAndSync(
  store: StorageBackend,
  engine: SyncEngine,
  isCancelled: () => boolean,
  onAttempts: (n: number) => void,
): Promise<void> {
  const at = useBootStep.getState().set;
  at({ step: 'signin' });
  await waitForAuthReady();
  if (isCancelled()) return;
  // only the first round says where it stands: later ones have a whole app to show for themselves
  const off = engine.onProgress((p) => at(p.phase === 'server' ? { step: 'server' } : { step: 'spaces', done: p.done, total: p.total, changes: p.changes }));
  try {
    await bootstrapUserSpaces(store, engine, isCancelled, undefined, onAttempts);
  } finally {
    off();
  }
  if (isCancelled()) return;
  onAttempts(0);
  engine.start();
}

/** whether the first sync round of this boot reached its end; the heals wait for it:
 * a one-way fold on a copy older than the server's overwrites other devices */
export function firstRoundOf(engine: SyncEngine): { finished: Promise<boolean>; release: () => void } {
  let settle: (ok: boolean) => void = () => undefined;
  const finished = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const off = engine.onStatus((status) => {
    if (status === 'syncing') return;
    off();
    // idle alone proves nothing: a refused token ends idle as well
    settle(status === 'idle' && engine.lastRoundOk());
  });
  return {
    finished,
    release: () => {
      off();
      settle(false);
    },
  };
}

/** an identity that never syncs holds the only copy there is: confirmed at once */
/** a fully local profile gets the same Mina flow as an online one, no auto-created space; a tour that was left goes
 *  on by itself */
async function askFirstRun(store: StorageBackend): Promise<void> {
  if ((await liveSpaces(store)).length > 0 || (await minaTourRuns(store))) return;
  await store.metaPut('needsOnboarding', true);
  await store.metaPut('minaTutorialPending', true);
}

function copyConfirmedBy(engine: SyncEngine | null): { finished: Promise<boolean>; release: () => void } {
  return engine ? firstRoundOf(engine) : { finished: Promise.resolve(true), release: () => undefined };
}

function healOnceKnown(copyConfirmed: Promise<boolean>, cancelled: () => boolean, store: StorageBackend, upkeep: Repo, onConfirmed: () => void): Promise<unknown> {
  return copyConfirmed
    .then(async (confirmed) => {
      if (cancelled()) return;
      try {
        await measure('app.boot.heal', () => bootHeals(store, upkeep, confirmed), undefined, { parent: null });
      } finally {
        // a heal that failed leaves the copy as confirmed as it was
        if (confirmed) onConfirmed();
      }
    })
    .catch(() => undefined);
}

async function followNow(store: StorageBackend, upkeep: Repo): Promise<boolean> {
  const { followEventsNow } = await import('@/application/eventFollow');
  return followEventsNow(store, upkeep);
}

async function foldMinor(store: StorageBackend, repo: Repo): Promise<number> {
  const { foldMinorUnits } = await loadCode(() => import('@/application/minorUnitFold'), 'minorUnitFold');
  return foldMinorUnits(store, repo);
}

async function foldGraphs(store: StorageBackend, repo: Repo, confirmed: boolean): Promise<number> {
  const { foldGraphRows } = await loadCode(() => import('@/application/graphRowsFold'), 'graphRowsFold');
  return foldGraphRows(store, repo, { confirmed });
}

async function foldPicks(store: StorageBackend, repo: Repo, confirmed: boolean): Promise<number> {
  const { foldTickSets } = await loadCode(() => import('@/application/tickSetsFold'), 'tickSetsFold');
  return foldTickSets(store, repo, { confirmed });
}

async function foldLists(store: StorageBackend, repo: Repo, confirmed: boolean): Promise<number> {
  const { foldMemberLists } = await loadCode(() => import('@/application/memberListsFold'), 'memberListsFold');
  return foldMemberLists(store, repo, { confirmed });
}

async function moveOpenings(store: StorageBackend, repo: Repo, unseen: 'wait' | 'write'): Promise<number> {
  const { moveManualOpenings } = await loadCode(() => import('@/application/manualOpenings'), 'manualOpenings');
  return moveManualOpenings(store, repo, { unseen });
}

async function moveOldEvents(store: StorageBackend, repo: Repo): Promise<number> {
  const { moveEventScopes } = await loadCode(() => import('@/application/eventMove'), 'eventMove');
  return moveEventScopes(store, repo);
}

/** the every-boot heals, in order; the one-way folds only on a copy the server confirmed in this boot */
async function bootHeals(store: StorageBackend, upkeep: Repo, confirmed: boolean): Promise<void> {
  // an account the boot held back gets its opening from the copy the server confirmed, where the server wrote none
  // #841: before the passes that rename what a graph ticks: a graph or a tick only an older list still had goes again
  if (confirmed) {
    await moveOpenings(store, upkeep, 'write').catch((err: unknown) => reportError('manualOpenings', err));
    await foldGraphs(store, upkeep, true).catch((err: unknown) => reportError('graphRowsFold', err));
    await foldPicks(store, upkeep, true).catch((err: unknown) => reportError('tickSetsFold', err));
    await foldLists(store, upkeep, true).catch((err: unknown) => reportError('memberListsFold', err));
  }
  // #820: a counter entry its payment no longer names ends, and an old one that lives on beside the entry that took
  // its place; a half-pulled copy would judge an entry by a word that is still on its way
  const { settleCounterEntries } = await import('@/application/mintUpkeep');
  if (confirmed) await settleCounterEntries(store, upkeep).catch((err: unknown) => reportError('mintUpkeep', err));
  // #804: an account another device gave its currency, or whose bank came to state one, has payments that still say none
  const { nameRowCurrencies } = await import('@/application/accountCurrency');
  if (confirmed) await nameRowCurrencies(store, upkeep).catch((err: unknown) => reportError('accountCurrency', err));
  // #228: reimbursement on a split transaction stays on the split
  const { normalizeReimbursements } = await import('@/application/catalogMaintenance');
  await normalizeReimbursements(store, upkeep);
  // #546: the retired family defaults leave their spaces; a default pulled later retires on the next boot
  const { retireDefaultAccounts } = await import('@/application/defaultAccounts');
  if (confirmed) await retireDefaultAccounts(store, upkeep);
  // #238: a link a merge left on the deleted import account goes back to the live account of the same IBAN — before #544
  // judges which accounts a space lost
  const { reattachMergedAccounts } = await import('@/application/accountAttach');
  if (confirmed) await reattachMergedAccounts(store, upkeep);
  // #544: rows still naming an account their space lost let go of it
  const { repairDanglingCounterparties } = await import('@/application/accountRelease');
  if (confirmed) await repairDanglingCounterparties(store, upkeep);
  // #133/#546: bare movement rows link the account their text names (the ATM pair: the cash wallet); every boot, as the server
  // keeps writing predicted movement categories. #574: a "Transfer out/in" to a cash wallet re-files as the ATM pair
  // #663: a pot's own row that an earlier link filed from the regular side takes the movement of its own side
  const { migrateBareSpecialRows, refileCashTransfers, refileStampedMovements } = await import('@/application/categoryModel');
  // its leg shares an id with the leg another device minted for the same row: on an old copy it moves a second balance
  if (confirmed) await migrateBareSpecialRows(store, upkeep);
  if (confirmed) await refileCashTransfers(store, upkeep);
  if (confirmed) await refileStampedMovements(store, upkeep);
  // #653: categories the catalog merged away, and a person's own Groceries tree, move to the catalog's ids
  const { applyCategoryMoves } = await import('@/application/categoryMoves');
  if (confirmed) await applyCategoryMoves(store, upkeep);
  // #509: a loan typed at its original amount counts every payment linked to it, its date's included
  const { settlePristineLoans } = await import('@/application/loanBalance');
  if (confirmed) await settlePristineLoans(store, upkeep);
  // the recurring owns the category: a linked row a fetch's overlay re-filed takes it back every boot
  const { realignRecurringCategories } = await import('@/application/recurring');
  // a pass that fails is reported, and the heals after it still run
  await realignRecurringCategories(store, upkeep).catch((err: unknown) => reportError('recurring-realign', err));
  // transfers are one event with two legs: paired within each space's books, never across (funding covers that)
  const { linkTransferPairs } = await import('@/application/transferMatch');
  await linkTransferPairs(store, upkeep);
  // #533: a reserved charge the bank booked hands its story to the booked row
  const { carryReservedOpinions } = await import('@/application/reservedCarry');
  await carryReservedOpinions(store, upkeep);
  // a row another source replaced hands each space's work to its successor; a pair taken apart takes it back
  const { settleReplacedRows } = await import('@/application/rowReplace');
  await settleReplacedRows(store, upkeep);
  // #578: the keys recurrings, loans and dismissals stored follow the merchant key's new spelling, once
  const { rekeyMerchantKeys } = await import('@/application/merchantKeyRekey');
  await rekeyMerchantKeys(store, upkeep);
  // #630: a photo or an invoice still inside its receipt moves out — on any copy: the change is stamped right behind
  // the value it replaces, and the server has written the same one
  const { splitReceiptFiles } = await import('@/application/receiptFiles');
  await splitReceiptFiles(store, upkeep);
  // #648: a receipt lives once and a link only names it — rows still in the old shape follow (after the split: a
  // receipt moves with files of its own). What depends on where a receipt went waits for a confirmed copy
  const { moveReceiptFeeds } = await import('@/application/receiptFeeds');
  await moveReceiptFeeds(store, upkeep, confirmed);
  // the reader's answers move off the lines and the line names, one answer per line; the server's fold writes the
  // same ops, so only a copy the server confirmed moves them (an identity that never syncs is confirmed at once)
  const { foldLineCats } = await import('@/application/receiptLineCatsMove');
  if (confirmed) await foldLineCats(store, upkeep);
  // #692: "catch up" kept on a recurring cost moves to the plan subjects of that cost — stamped behind the value it
  // replaces, so any copy may do it
  const { markRestartedPlans, movePlanPaces } = await import('@/application/planPaceMove');
  await movePlanPaces(store, upkeep);
  // #692: this period's plan, if it was started over before the reset rule existed, begins with nothing too
  await markRestartedPlans(store, upkeep);
  // an old event row a confirmed copy still holds moves as at boot; a half-pulled copy would move a row it holds in part
  if (confirmed) {
    await moveOldEvents(store, upkeep);
    // its Splitser link came along with the ignored payments still in one list
    await foldLists(store, upkeep, true).catch((err: unknown) => reportError('memberListsFold', err));
  }
  // a scope whose last held space is gone (left, deleted, dropped while going offline) leaves the device
  const { dropUnlinkedScopes } = await import('@/application/eventStore');
  if (confirmed) await dropUnlinkedScopes(store);
  // the spaces of a shared event take each other's attaches and detaches; only on a confirmed copy, where a stale one
  // would let go of what another space attached since
  // once a start it reads every picture a card names, so one a pass cut short never copied is copied after all
  const { followEvents } = await import('@/application/eventFollow');
  if (confirmed) await followEvents(store, upkeep, undefined, { checkFiles: true }).catch((err: unknown) => reportError('eventFollow', err));
  // what an ended claim or picture held leaves the device, on any copy: nothing is written, only emptied here
  const { stripGone } = await import('@/application/eventCard');
  await stripGone(store).catch((err: unknown) => reportError('eventStrip', err));
  // the device's own rate cache takes the per-day shape once; no sync change, so any copy may do it
  const { moveRatesCache } = await import('@/lib/rates');
  await moveRatesCache(store).catch((err: unknown) => reportError('ratesMove', err));
}

async function startFirstSync(
  store: StorageBackend,
  engine: SyncEngine,
  isCancelled: () => boolean,
  onAttempts: (n: number) => void,
  boot: Span,
): Promise<void> {
  const finishSync = () => restoreAndSync(store, engine, isCancelled, onAttempts);
  if ((await liveSpaces(store)).length > 0) {
    // returning device: render from what is stored now, auth restore and first sync catch up;
    // a hanging server must never block the UI
    void finishSync().catch(() => undefined);
  } else {
    boot.setAttribute('boot.waited_for_server', true);
    await finishSync();
  }
}

function buildSyncEngine(identity: Extract<Identity, { kind: 'user' }>, store: StorageBackend, repo: Repo, access: SpaceAccess): SyncEngine {
  const key = identityKey(identity);
  const backend = new ApiSyncBackend({
    baseUrl: config.apiUrl,
    getAuth: async () => {
      if (identity.testAuth) {
        mirrorSessionForSw({ apiUrl: config.apiUrl, identityKey: key, testSub: identity.sub });
        return { testSub: identity.sub };
      }
      const bearer = await getAccessToken();
      // mirrored for the worker's background sync (push-triggered pull, Android outbox flush with the app killed)
      if (bearer) {
        mirrorSessionForSw({
          apiUrl: config.apiUrl,
          identityKey: key,
          bearer,
          expiresAt: jwtExpiryMs(bearer) ?? Date.now() + 10 * 60_000,
        });
      }
      return { bearer };
    },
  });
  // "Go offline" in another tab hands this store to a profile: from then on it is not this account's to sync or purge
  return new SyncEngine(store, repo, backend, getDeviceId(), { access, frozen: () => adoptedStoreKeys().has(key) });
}

function onEngineStatus(status: SyncStatus, store: StorageBackend, upkeep: Repo): void {
  // failing pushes arm the background flush, so the outbox drains even if the app is killed
  if (status === 'offline' || status === 'error') requestOutboxSync();
  // #533: a cycle that pulled a booking hands the reserved row's story on
  if (status === 'idle') {
    void import('@/application/reservedCarry')
      .then(({ carryReservedOpinionsWhenDue }) => carryReservedOpinionsWhenDue(store, upkeep))
      // a new primary connection's rows of the overlap pair with the old one's, and the switch is told once
      .then(() => import('@/application/sourceSwitch'))
      .then(({ settleSourceSwitches }) => settleSourceSwitches(store, upkeep))
      // a replacement or a pair taken apart on another device reaches this one's spaces
      .then(() => import('@/application/rowReplace'))
      .then(({ settleReplacedRowsAfterSync }) => settleReplacedRowsAfterSync(store, upkeep))
      // #547: then the bank's version of what was typed by hand — after the carry, which moves a link from a reserved row to its booking
      .then(() => import('@/application/entryLink'))
      .then(({ linkEntriesAfterSync }) => linkEntriesAfterSync(store, upkeep))
      // then the spaces of a shared event take what another space attached or let go of
      .then(() => import('@/application/eventFollow'))
      .then(({ followEventsAfterSync }) => followEventsAfterSync(store, upkeep))
      // and a claim another space ended takes what it showed off this device
      .then(() => import('@/application/eventCard'))
      .then(({ stripGone }) => stripGone(store))
      .catch(() => undefined);
  }
}

interface DataContextValue {
  store: StorageBackend;
  repo: Repo;
  spaceId: string;
  setActiveSpace: (spaceId: string) => Promise<void>;
  /** present only for syncing (user) identities */
  engine: SyncEngine | null;
  /** #505: this identity's role per space — read through useCanEdit */
  access: SpaceAccess;
}

const DataContext = createContext<DataContextValue | null>(null);

export function DataProvider({ children }: { children: ReactNode }) {
  const identity = useSession((s) => s.identity);
  const [state, setState] = useState<{
    store: StorageBackend;
    repo: Repo;
    spaceId: string;
    engine: SyncEngine | null;
    access: SpaceAccess;
  } | null>(null);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [connectError, setConnectError] = useState<string | null>(null);
  // #739: a phone's database that would not open, and the start that comes after it
  const [trouble, setTrouble] = useState<StoreTrouble | null>(null);
  const [starts, setStarts] = useState(0);
  const beforeStart = useRef<(() => Promise<void>) | undefined>(undefined);
  const startAgain = useCallback((first?: () => Promise<void>) => {
    beforeStart.current = first;
    // a locked phone is asked every few seconds: its screen stays up until there is an answer
    setTrouble((was) => (was?.reason === 'locked' ? was : null));
    setStarts((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!identity) {
      setState(null);
      setTrouble(null);
      clearSwSession();
      return;
    }
    // an identity that never syncs leaves the worker nothing to do: the mirror of the account before it must go
    if (identity.kind !== 'user') clearSwSession();
    let cancelled = false;
    const isCancelled = () => cancelled;
    const onAttempts = (n: number) => {
      if (!cancelled) {
        setFailedAttempts(n);
        setConnectError(engine?.lastError ?? null);
      }
    };
    let engine: SyncEngine | null = null;
    let openedStore: StorageBackend | null = null;
    let releaseHeals: () => void = () => undefined;
    let stopStanding: () => void = () => undefined;
    let stopMergeRetries: () => void = () => undefined;
    // a write that changes what a shared event holds reaches its other spaces at once, not at the next start or round
    let follow: FollowTrigger | null = null;
    // #363: the remount cache is per identity; a sign-in after a wipe must never seed a screen with the last user's rows
    clearQueryCache();
    useBootStep.getState().set({ step: 'opening' });

    // boot span (docs/observability.md): store open to first screen; identity kind and space count ride along, never an id
    void measure('app.boot', async (boot) => {
      boot.setAttribute('boot.identity', identity.kind);
      const { name: dbName, use } = identityStore(identity);
      const onWork = (work: BootWork) => {
        if (cancelled) return;
        // there is something to see for a while: the reason the last start gave makes way for it
        setTrouble(null);
        useBootStep.getState().set({ step: 'opening', work });
      };
      // the screens read a database that gives nothing more: they go, and the next open puts it right
      const onDamage = () => {
        if (cancelled) return;
        setState(null);
        startAgain();
      };
      const onFull = () => usePhoneFull.getState().set(true);
      const first = beforeStart.current;
      beforeStart.current = undefined;
      await first?.();
      const store = await measure('app.boot.open', () => openStorageBackend(dbName, { use, build: bundledWebBuild(), onWork, onDamage, onFull }), undefined, { parent: boot });
      if (cancelled) {
        store.close();
        boot.setAttribute('boot.cancelled', true);
        return;
      }
      setTrouble(null);
      openedStore = store;
      liveStore = store;
      const syncing = identity.kind === 'user';
      // #505: the roles the server named last, known before the first write, so a reader's space refuses writes offline too
      const access = new SpaceAccess(syncing ? store : null);
      await access.hydrate();
      const repo = new Repo(store, getClock(), {
        trackOutbox: syncing, // demo/offline never sync — no outbox
        onWrite: (entities) => {
          engine?.nudge();
          follow?.wrote(entities);
        },
        readOnly: (spaceId) => access.isReadOnly(spaceId),
      });
      // the app's own upkeep leaves the spaces this identity only reads alone
      const upkeep = repo.upkeep();
      // closed until the copy is confirmed, as the boot's own pass: a half-pulled copy would let go of what another space attached
      follow = followTrigger(() => followNow(store, upkeep));
      // events live in scopes of their own: a store still in the old shape moves before the first screen, offline too
      await measure('app.boot.events', () => moveOldEvents(store, repo), undefined, { parent: boot }).catch((err: unknown) => reportError('eventMove', err));
      // before the first round and every pass that reads an amount: a change an older build queued in hundredths must
      // leave with the one that outranks it
      await measure('app.boot.minorUnits', () => foldMinor(store, upkeep), undefined, { parent: boot }).catch((err: unknown) => reportError('minorUnitFold', err));
      // #841: before the first screen, which reads graphs as rows, and the first round: a list an older build queued
      // leaves with the rows it stands for
      await measure('app.boot.graphs', () => foldGraphs(store, upkeep, false), undefined, { parent: boot }).catch((err: unknown) => reportError('graphRowsFold', err));
      // #865: the space's other picks, for the same reasons
      await measure('app.boot.picks', () => foldPicks(store, upkeep, false), undefined, { parent: boot }).catch((err: unknown) => reportError('tickSetsFold', err));
      // #874: the other lists of independent answers, on whatever row they sit, for the same reasons
      await measure('app.boot.lists', () => foldLists(store, upkeep, false), undefined, { parent: boot }).catch((err: unknown) => reportError('memberListsFold', err));
      // before the first round, the first screen and every heal, on any copy: a row added to a hand-kept account before
      // its opening is written would vanish into the old total
      // where a server writes the openings too, an account with an entry this copy does not hold waits for the server's
      await measure('app.boot.openings', () => moveOpenings(store, upkeep, syncing ? 'wait' : 'write'), undefined, { parent: boot }).catch((err: unknown) => reportError('manualOpenings', err));
      // a conversion to an offline profile left half-way: no round and no account check may run before it is finished
      if (syncing && !pendingConversion(identity)) {
        // neither holds the first screen
        void refreshOperatorCatalog(store, upkeep).catch(() => undefined);
        void hydrateProfile(store).catch(() => undefined);
        const syncEngine = buildSyncEngine(identity, store, repo, access);
        engine = syncEngine;
        syncEngine.onStatus((status) => {
          if (status === 'idle' && syncEngine.lastRoundOk()) {
            follow?.open();
            // #739: a whole round ended on this store — only now is the one it took the place of no longer needed
            proven(dbName, use);
          }
          onEngineStatus(status, store, upkeep);
        });
        // remote wipe: an account deleted or taken offline on another device wipes this copy (the /me binding mismatch)
        void enforceAccountBinding(store, identity).catch(() => undefined);
        // remote disconnect = wipe: a 410 device-revoked at the api choke point erases this copy like the binding wipe
        revokedWipeIdentity = identity;
        globalThis.removeEventListener('munni:device-revoked', onDeviceRevoked);
        globalThis.addEventListener('munni:device-revoked', onDeviceRevoked);
        // #685: a disconnected device whose session has run out hears no 410 — it asks whether it was disconnected
        stopStanding = watchDeviceStanding(identity);
      }

      // ask the browser not to evict our data (iOS 7-day ITP wipe etc.);
      // best-effort — installed PWAs are exempt, native storage is app-scoped
      if (identity.kind !== 'demo') void ensurePersistentStorage();
      if (identity.kind === 'demo') await measure('app.boot.seed', () => seedDemoIfNeeded(repo), undefined, { parent: boot });
      // the every-boot heals run for all identities, through the upkeep view (#505: a read-only space is healed by its writers)
      // they wait for the first round: a one-way fold on an unconfirmed copy undoes another device's work
      // a non-syncing identity holds the only copy
      const firstRound = copyConfirmedBy(engine);
      releaseHeals = firstRound.release;
      const bootChain = healOnceKnown(firstRound.finished, () => cancelled, store, upkeep, () => follow?.open());
      // test seam: tests drain this before deleting the database, else a previous boot's chain
      // boots the next app on a dying handle
      if (import.meta.env.VITEST) (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain = bootChain;
      void bootChain;
      // bank-connect completions attach server-side from an anonymous page: mirror any link no device saw being made
      if (identity.kind === 'user') {
        const watching = (stop: () => void) => {
          if (cancelled) stop();
          else stopMergeRetries = stop;
        };
        void mirrorSpaceLinks(store, upkeep, watching).catch(() => undefined);
      }
      if (identity.kind === 'offline') await askFirstRun(store);
      {
        const profile = (await store.metaGet('profile'))?.value as { country?: string } | undefined;
        setPredictionCountry(profile?.country);
      }
      if (engine) await startFirstSync(store, engine, isCancelled, onAttempts, boot);
      const stored = (await store.metaGet(ACTIVE_SPACE_KEY))?.value as string | undefined;
      const spaces = await liveSpaces(store);
      const spaceId = spaces.find((s) => s.id === stored)?.id ?? spaces[0]?.id;
      boot.setAttribute('boot.spaces', spaces.length);
      tagSpacePeriod(spaces.find((s) => s.id === spaceId)?.periodType);
      if (!spaceId && !(await minaOwnsFirstRun(store))) throw new Error('no space available after seed');
      if (!cancelled) setState({ store, repo, spaceId: spaceId ?? '', engine, access });
      // an identity that never syncs has no round to wait for: its store has proven itself by starting the app
      if (!cancelled && !engine) proven(dbName, use);
    }).catch((err) => {
      // StrictMode double-mount closes the first db mid-seed — expected
      if (cancelled) return;
      if (!(err instanceof StoreTrouble)) throw err;
      setTrouble(err);
    });
    return () => {
      cancelled = true;
      follow?.close();
      releaseHeals();
      stopStanding();
      stopMergeRetries();
      engine?.stop();
      openedStore?.close();
      if (liveStore === openedStore) liveStore = null;
    };
  }, [identity, starts, startAgain]);

  const setActiveSpace = useCallback(
    async (spaceId: string) => {
      if (!state) return;
      await state.store.metaPut(ACTIVE_SPACE_KEY, spaceId);
      tagSpacePeriod((await state.store.get('space', spaceId))?.periodType);
      setState((prev) => (prev ? { ...prev, spaceId } : prev));
    },
    [state],
  );

  // #173: an eviction of the active space hops to a surviving one at once; before, screens read undefined until the next boot
  const evicted = useEvicted((s) => s.evicted);
  useEffect(() => {
    if (!evicted || !state || evicted.spaceId !== state.spaceId) return;
    void (async () => {
      const next = (await liveSpaces(state.store)).find((s) => s.id !== evicted.spaceId);
      if (next) {
        useEvicted.getState().markSwitched(next.name);
        await setActiveSpace(next.id);
      }
    })();
  }, [evicted, state, setActiveSpace]);

  const value = useMemo(() => (state ? { ...state, setActiveSpace } : null), [state, setActiveSpace]);

  if (!identity) return null;
  if (trouble && !value) return <StoreTroubleScreen trouble={trouble} identity={identity} again={startAgain} />;
  if (!value) return <ConnectingScreen failedAttempts={failedAttempts} errorDetail={connectError} />;
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

// operator catalog: ETag revalidation, tombstones applied once per version
async function refreshOperatorCatalog(store: StorageBackend, upkeep: Repo): Promise<void> {
  const { cachedCatalog, refreshCatalog } = await loadCode(() => import('@/sync/catalogSync'), 'catalogSync');
  await refreshCatalog(store);
  const { applyCatalogTombstones } = await import('@/application/catalogMaintenance');
  await applyCatalogTombstones(store, upkeep);
  // R9: operator-curated store fingerprints feed the receipt matcher
  const { setCatalogStorePatterns } = await import('@/domain/storeReceipts');
  setCatalogStorePatterns((await cachedCatalog(store))?.stores ?? []);
}

// reinstall gap: the Settings avatar reads the local profile copy, filled from /me when it is missing
async function hydrateProfile(store: StorageBackend): Promise<void> {
  const { hydrateProfileMeta } = await loadCode(() => import('@/application/profileHydrate'), 'profileHydrate');
  await hydrateProfileMeta(store);
}

async function mirrorSpaceLinks(store: StorageBackend, repo: Repo, watching: (stop: () => void) => void): Promise<void> {
  const { finishMergesThenMirror, watchMergeRetries } = await loadCode(() => import('@/application/accountMerge'), 'accountMerge');
  watching(watchMergeRetries(store, repo));
  await finishMergesThenMirror(store, repo, (await liveSpaces(store)).map((space) => space.id));
}

// the connecting screen names a broken API/proxy after repeated failed rounds
// (a config error, not a loading state) and offers a way out
const STEP_LABEL = {
  opening: 'sync.step.opening',
  signin: 'sync.step.signin',
  server: 'sync.step.server',
  spaces: 'sync.step.spaces',
} as const;

const NOW_LABEL = {
  opening: 'sync.now.opening',
  signin: 'sync.now.signin',
  server: 'sync.now.server',
  spaces: 'sync.now.spaces',
} as const;

function nowLabel(at: BootStep) {
  if (at.step !== 'opening' || !at.work) return NOW_LABEL[at.step];
  return at.work.work === 'move' ? 'sync.now.moving' : 'sync.now.repairing';
}

/** one plain line and how far it is; the steps stand beside a warning only, where they say what it waits for (#741) */
function BootNow() {
  const { t, lang } = useLang();
  const at = useBootStep((s) => s.at);
  const counts: string[] = [];
  if (at.step === 'spaces' && at.total > 0) counts.push(t('sync.now.ofSpaces', { done: at.done, total: at.total }));
  if (at.step === 'spaces' && at.changes > 0) counts.push(t('sync.now.items', { count: at.changes.toLocaleString(LOCALES[lang]) }));
  if (at.step === 'opening' && at.work && at.work.total > 0) counts.push(t('sync.step.count', { done: at.work.done, total: at.work.total }));
  return (
    <div className="max-w-[280px] text-center" data-testid="connect-now" data-step={at.step}>
      <p className="text-[15px] font-medium text-ink-2">{t(nowLabel(at))}</p>
      {counts.length > 0 && <p className="m-num mt-1 text-[12px] text-ink-3">{counts.join(' · ')}</p>}
    </div>
  );
}

function BootSteps() {
  const { t } = useLang();
  const at = useBootStep((s) => s.at);
  const now = BOOT_STEPS.indexOf(at.step);
  return (
    <ol className="flex w-[260px] max-w-[80vw] list-none flex-col gap-1.5 p-0 text-left text-[12px]" data-testid="connect-steps">
      {BOOT_STEPS.map((step, index) => {
        let state: 'done' | 'now' | 'ahead' = 'ahead';
        if (index < now) state = 'done';
        else if (index === now) state = 'now';
        const icons = { done: 'check-circle', now: 'progress-clock', ahead: 'circle-outline' } as const;
        return (
          <li key={step} data-step={step} data-state={state} className={`flex items-center gap-2 ${state === 'ahead' ? 'text-ink-3' : 'text-ink-2'}`}>
            <Icon name={icons[state]} size={15} color={state === 'done' ? 'var(--m-accent-deep)' : 'var(--m-ink-4)'} />
            <span className={state === 'now' ? 'font-semibold' : ''}>
              {t(STEP_LABEL[step])}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function ConnectingScreen({ failedAttempts = 0, errorDetail }: { failedAttempts?: number; errorDetail?: string | null }) {
  const { t } = useLang();
  const identity = useSession((s) => s.identity);
  const signOut = () => {
    // this screen means the server is out of reach or refuses: only the device can let go of its notifications
    if (identity?.kind === 'user') void disablePush({ server: false }).catch(() => undefined);
    signOutToLogin();
  };
  // self-heal (iOS 401): a signed-in user with 401s and no mintable token lost the client Logto keys
  // while the IdP cookie lives; a silent re-sign-in re-mints them. Capped per tab so a dead IdP session cannot loop
  useEffect(() => {
    if (identity?.kind !== 'user' || identity.testAuth) return;
    if (!(errorDetail ?? '').includes('401')) return;
    void (async () => {
      if (await getAccessToken()) {
        sessionStorage.removeItem(REHEAL_KEY); // tokens mint — the 401 is not evicted state
        return;
      }
      const attempts = Number(sessionStorage.getItem(REHEAL_KEY) ?? '0');
      if (attempts >= 2) return;
      sessionStorage.setItem(REHEAL_KEY, String(attempts + 1));
      const { callbackUri } = await import('@/features/auth/logto');
      if (!(await oidcSignIn(callbackUri()))) sessionStorage.removeItem(REHEAL_KEY);
    })();
  }, [identity, errorDetail]);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 1_500);
    return () => clearTimeout(timer);
  }, []);
  // 401s during a fresh sign-in settle on their own, and "can't reach the server" at a new user got Sign out clicked;
  // but patience ends: on iOS the 401s never settled and the screen sat forever, so past 20 s the truth wins
  const [patienceOver, setPatienceOver] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setPatienceOver(true), connectTuning.patienceMs);
    return () => clearTimeout(timer);
  }, []);
  const authSettling = (errorDetail ?? '').includes('401') && !patienceOver;
  const unreachable = (failedAttempts >= 2 && !authSettling) || (patienceOver && failedAttempts >= 1);
  // #741: a start that still counts forward is slow, not stuck — the warning waits for a stretch in which nothing moved
  const moved = useBootStep((s) => bootMovement(s.at));
  const [stalledAt, setStalledAt] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setStalledAt(moved), connectTuning.patienceMs);
    return () => clearTimeout(timer);
  }, [moved]);
  // #594: nothing failed because nothing ever answered — the exits are owed all the same
  const waiting = stalledAt === moved && failedAttempts === 0;
  const exits = unreachable || waiting;
  const accountPaused = useSyncExternalStore(subscribeAccountPause, isAccountPaused);
  // the stuck platform is iOS-only, where DevTools are out of reach: a built-in probe produces a copyable report
  const [report, setReport] = useState<string | null>(null);
  const diagnose = async () => setReport(await diagnoseText(identity, errorDetail));
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-ink-3" data-testid="data-loading">
      {slow && (
        <>
          <Icon name={unreachable ? 'cloud-alert' : 'cloud-sync-outline'} size={32} color="var(--m-ink-4)" />
          {unreachable ? (
            <p className="max-w-[280px] text-center text-[13px]" data-testid="connect-error">
              {t(accountPaused ? 'sync.reasonAccountPaused' : 'sync.serverUnreachable')}
            </p>
          ) : (
            <BootNow />
          )}
          {exits && <BootSteps />}
          {waiting && (
            <p className="max-w-[280px] text-center text-[12px] text-warning" data-testid="connect-waiting">
              {t('sync.stillWaiting')}
            </p>
          )}
          {unreachable && errorDetail && (
            <p className="max-w-[280px] text-center font-mono text-[10px] break-words text-ink-3" data-testid="connect-error-detail">
              {errorDetail}
            </p>
          )}
          {exits && (
            <div className="flex items-center gap-2">
              <button
                onClick={signOut}
                data-testid="connect-signout"
                className="m-tap mt-2 rounded-full border border-line bg-surface px-5 py-2 text-[13px] font-semibold text-ink"
              >
                {t('settings.signOut')}
              </button>
              <button
                onClick={() => void diagnose()}
                data-testid="connect-diagnose"
                className="m-tap mt-2 rounded-full border border-line bg-surface px-5 py-2 text-[13px] font-semibold text-ink"
              >
                {t('sync.diagnose')}
              </button>
            </div>
          )}
          {report && (
            <textarea
              readOnly
              data-testid="connect-diagnose-report"
              value={report}
              rows={8}
              className="mt-2 w-[300px] max-w-[86vw] rounded-input border border-line bg-surface p-2 font-mono text-[10px] text-ink-2"
              onFocus={(e) => e.currentTarget.select()}
            />
          )}
        </>
      )}
    </div>
  );
}

export function useData(): DataContextValue {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error('useData must be used within DataProvider');
  return ctx;
}

/** counts the rounds that brought rows: an effect that reads synced rows names it, so it looks again after each */
export function usePulledRounds(engine: Pick<SyncEngine, 'onPulled'> | null): number {
  const [rounds, counted] = useReducer((n: number) => n + 1, 0);
  useEffect(() => engine?.onPulled(counted), [engine]);
  return rounds;
}

/** a part of a screen that lists another of the person's spaces reads it as that space does: its categories, events and
 *  account names; the active space itself does not change */
export function SpaceLens({ spaceId, children }: Readonly<{ spaceId: string; children: ReactNode }>) {
  const ctx = useData();
  const value = useMemo(() => ({ ...ctx, spaceId }), [ctx, spaceId]);
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

/** what will not go is reported and tried again after the next round: the app runs on either way */
function proven(dbName: string, use: StoreUse): void {
  void storeProven(dbName, use).catch((err: unknown) => reportError('store-return', err));
}

// one module-level listener; the identity it wipes follows the active DataProvider
let revokedWipeIdentity: Identity | null = null;

async function wipeRevokedDevice(identity: Identity): Promise<void> {
  const { useSession } = await import('./session');
  // the server refuses this device already: asking it again would raise the disconnect once more
  void disablePush({ server: false }).catch(() => undefined);
  useSession.getState().logout();
  await destroyIdentityData(identity);
  // the next sign-in here is a new device to the server: the old id stays refused
  forgetDeviceId();
  // only once the erase held: the sign-in screen tells the person their data here is gone
  markDeviceDisconnected();
  globalThis.location.assign('/#/login');
}

function onDeviceRevoked(): void {
  if (revokedWipeIdentity) void wipeRevokedDevice(revokedWipeIdentity).catch(() => undefined);
}

async function enforceAccountBinding(store: StorageBackend, identity: Identity): Promise<void> {
  const { verifyAccountBinding } = await loadCode(() => import('@/features/auth/accountBinding'), 'accountBinding');
  await verifyAccountBinding(store, identity, async () => {
    const { useSession } = await import('./session');
    // the account is gone from the server: its notifications end on the device alone
    void disablePush({ server: false }).catch(() => undefined);
    useSession.getState().logout();
    await destroyIdentityData(identity);
    globalThis.location.assign('/#/login');
  });
}

/** the store the provider currently holds open — the wipe closes it first */
let liveStore: StorageBackend | null = null;

export async function destroyIdentityData(identity: Identity): Promise<void> {
  // #363: an open connection blocks the database delete, and wiped accounts greeted the next sign-up: close the live handle,
  // forget cached rows, verify the delete (destroyStorage throws when the database survived)
  liveStore?.close();
  liveStore = null;
  clearQueryCache();
  await destroyStorage(identityStore(identity).name);
  // the Logto client state of a dead account is dead too
  clearStaleLogtoState('identity wiped');
  // #298: the identity's lock config dies with it — a later signup on
  // this device must never inherit a dead user's PIN
  try {
    localStorage.removeItem(`munni_lock_${identityKey(identity)}`);
  } catch {
    // storage may be unavailable mid-wipe; the stale key is harmless
  }
  forgetNavCache(identityKey(identity));
  forgetReceiptSettings(identity);
}
