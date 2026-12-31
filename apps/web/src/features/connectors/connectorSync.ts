import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { ConnectorBackfill, ConnectorConnRow, ConnectorLastError, ConnectorSessionState, StoreConnRow } from '@/db/types';
import type { SyncEngine } from '@/sync/engine';
import { appendNotification, syncFailedKey } from '@/application/notifications';
import { includedSpaces, reevaluateSpace, rematchSpaces } from '@/application/receiptMatching';
import { myReceiptFeedId } from '@/application/storeFeed';
import { ConnectorError, connectorApi, relayAway } from './api';
import { pullConnections } from '@/application/connectionSync';
import { dropBundle, keepBundle, readBundle } from './bundles';
import { cachedManifest } from './catalogueCache';
import { fetchedByServer } from './connectionRules';
import { subscribeConnectorFrames } from './events';
import { isMunniSide } from './manifestForm';
import { sayStored } from './signInStored';
import { useSyncActivity } from './syncActivity';
import type { ErrorEnvelope, IngestedCounts, JobView } from './types';

// rows land through normal sync, then the matcher runs per included space;
// a fetch that outran its window is a job, followed to its end

export interface SyncReport {
  /** 'server': a party the relay's schedule alone fetches — nothing was asked; 'held': it waits for its owner's word */
  status: 'ok' | 'signin' | 'blocked' | 'wait' | 'error' | 'asking' | 'server' | 'held';
  /** receipts the relay filed this pass */
  added: number;
  accounts: number;
  transactions: number;
  linked: number;
  proposed: number;
  /** the party holds more than this pass fetched (it walks newest first and caps itself) and no older pass could follow */
  partial?: boolean;
  /** #460: older history is still to come — the next sync goes on with it */
  olderPending?: boolean;
  /** older history no sync fetches by itself any more (the party ends its session after one pass): the day it waits below */
  olderWaits?: string;
  error?: ErrorEnvelope;
  retryAfterSeconds?: number;
  /** a job stopped for a question nobody was there to answer */
  jobId?: string;
}

export interface SyncOptions {
  engine?: SyncEngine | null;
  onChallenge?: (job: JobView) => Promise<string | null>;
  onProgress?: (job: JobView) => void;
}

/** the follow's pace, a knob so a test can run a cut-off follow in milliseconds rather than half a minute */
export const syncTuning = { pollMs: 2_000, pollMisses: 15 };
// a first fetch of a long history (Amazon opens a page per order) runs for a quarter of an hour and more
const JOB_CEILING_MS = 45 * 60 * 1_000;
const SIGN_IN_CODES = new Set(['session_expired', 'invalid_credentials', 'mfa_failed', 'consent_expired', 'unsupported_resource']);
const FETCHED_BY_SERVER = 'fetched_by_server';
const CONNECTION_HELD = 'connection_held';
const TERMINAL_JOB = new Set(['succeeded', 'failed', 'expired']);
// #460: cap on older passes per sync; they run attended, and the cap spares the relay's hourly budget
// (the rest follows on the next sync)
export const MAX_OLDER_PASSES = 10;

const DAY_MS = 86_400_000;
const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const metaOf = async (storage: StorageBackend, connectionId: string): Promise<StoreConnRow | undefined> =>
  (await storage.allRows('storeConn')).find((c) => c.id === connectionId && c.deleted === 0);

// the connection's last fetch is synced: a device's own memory is missing on a new phone, a fresh row or a sibling's
// row, and without any the party's whole history is asked; the connector kit adds the settlement lag
const sinceFor = (row: ConnectorConnRow, meta: StoreConnRow | undefined): string | undefined => {
  const latest = [row.lastSyncAt?.slice(0, 10), meta?.fetchedOn].reduce<string>((a, b) => (b && b > a ? b : a), '');
  if (!latest) return undefined;
  return isoDate(Date.parse(latest) - DAY_MS);
};

// one write a day at most, and never back: a device whose clock lags must not pull every other device's since down
async function noteFetched(storage: StorageBackend, repo: Repo, connectionId: string, at: string): Promise<void> {
  const meta = await metaOf(storage, connectionId);
  const day = at.slice(0, 10);
  if (!meta || (meta.fetchedOn && meta.fetchedOn >= day)) return;
  await repo.upkeep().upsert('storeConn', meta.spaceId, connectionId, { fetchedOn: day });
}

async function patchRow(storage: StorageBackend, id: string, patch: Partial<ConnectorConnRow>): Promise<void> {
  const row = await storage.connectorConnGet(id);
  if (row) await storage.connectorConnPut({ ...row, ...patch });
}

const lastErrorOf = (envelope: ErrorEnvelope, artifactsJobId?: string): ConnectorLastError => ({
  code: envelope.code,
  messageKey: envelope.messageKey,
  userAction: envelope.userAction,
  retryAfterSeconds: envelope.retryAfterSeconds ?? undefined,
  at: new Date().toISOString(),
  ...(artifactsJobId ? { artifactsJobId } : {}),
});

// #441 L1: a failed run's picture waits on the person's word, or goes at once where they said "always";
// returns the job id still open, or nothing once shared
async function shareOrLeave(row: ConnectorConnRow | undefined, artifactsJobId: string | undefined): Promise<string | undefined> {
  if (!artifactsJobId || !row?.reportFailures) return artifactsJobId;
  await connectorApi.shareArtifacts(row.provider, artifactsJobId).catch(() => undefined);
  return undefined;
}

/** shared by the standing answer, left open for the hub's card, or nothing to ask */
export type FailureNoted = 'shared' | 'asked' | 'none';

// a sign-in that failed in the sheet also writes to the device row, so the question survives the sheet;
// a connection with no row yet (first sign-in) keeps it in the sheet alone
export async function noteSignInFailure(storage: StorageBackend, connectionId: string, envelope: ErrorEnvelope, artifactsJobId?: string): Promise<FailureNoted> {
  const row = await storage.connectorConnGet(connectionId);
  if (!row) return 'none';
  const open = await shareOrLeave(row, artifactsJobId);
  await storage.connectorConnPut({ ...row, lastError: lastErrorOf(envelope, open) });
  if (open) return 'asked';
  return artifactsJobId ? 'shared' : 'none';
}

export async function settleQuestion(storage: StorageBackend, connectionId: string, jobId: string): Promise<void> {
  const row = await storage.connectorConnGet(connectionId);
  if (row?.lastError?.artifactsJobId !== jobId) return;
  const { artifactsJobId: _answered, ...rest } = row.lastError;
  await storage.connectorConnPut({ ...row, lastError: rest });
}

const empty = (): SyncReport => ({ status: 'error', added: 0, accounts: 0, transactions: 0, linked: 0, proposed: 0 });

async function landAndMatch(storage: StorageBackend, repo: Repo, engine: SyncEngine | null | undefined, connectionId: string): Promise<Pick<SyncReport, 'linked' | 'proposed'>> {
  useSyncActivity.getState().saving(connectionId);
  await engine?.syncAll().catch(() => undefined);
  // a bank's or registry's rows reach a space through its accounts, so every space with a shop re-reads its
  // transactions against the shop's receipts: proposals stand before the review opens
  const meta = await metaOf(storage, connectionId);
  if (meta?.kind === 'bank' || meta?.kind === 'registry') return rematchSpaces(storage, repo);
  let linked = 0;
  let proposed = 0;
  for (const spaceId of await includedSpaces(storage, connectionId)) {
    const outcome = await reevaluateSpace(storage, repo, spaceId, myReceiptFeedId(connectionId) ?? undefined);
    linked += outcome.linked;
    proposed += outcome.proposed;
  }
  return { linked, proposed };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function nextView(provider: string, job: JobView, waitMs: number): Promise<JobView | null> {
  let unsubscribe = () => {};
  const fromStream = new Promise<JobView | null>((resolve) => {
    unsubscribe = subscribeConnectorFrames(job.sessionId, () => resolve(null), job.jobId);
  });
  // a frame only says "something moved": the view is read afresh, as frames never carry a rotated bundle
  await Promise.race([fromStream, sleep(waitMs)]);
  unsubscribe();
  // a poll that dies on the network (a phone that slept, a tunnel) is a miss, not the end of the follow
  // (prod 2026-10-06)
  return connectorApi.job(provider, job.jobId).catch((err: unknown) => {
    if (relayAway(err)) return null;
    throw err;
  });
}

/** a renewed sign-in is stored before anything goes on with it; an answer that was overtaken brings none newer than what is held */
async function keepRotated(storage: StorageBackend, connectionId: string, job: JobView, current: string): Promise<string> {
  if (!job.session?.bundle) return current;
  await keepBundle(storage, connectionId, job.session);
  return (await readBundle(storage, connectionId)) ?? current;
}

type Followed = { job: JobView; bundle: string } | { asked: JobView };

async function followJob(storage: StorageBackend, connectionId: string, provider: string, first: JobView, bundle: string, options: SyncOptions): Promise<Followed> {
  let job = first;
  let current = bundle;
  let misses = 0;
  const deadline = Date.now() + JOB_CEILING_MS;
  for (;;) {
    current = await keepRotated(storage, connectionId, job, current);
    options.onProgress?.(job);
    if (TERMINAL_JOB.has(job.state)) return { job, bundle: current };
    if (job.state === 'awaiting_input' && job.challenge) {
      const answered = await answerIfPresent(provider, job, options);
      if (!answered) return { asked: job };
      job = answered;
      continue;
    }
    if (Date.now() > deadline) return { asked: job };
    ({ job, misses } = await pollWithPatience(provider, job, misses));
  }
}

async function answerIfPresent(provider: string, job: JobView, options: SyncOptions): Promise<JobView | null> {
  const value = options.onChallenge ? await options.onChallenge(job) : null;
  if (value === null || !job.challenge) return null;
  return connectorApi.answerJob(provider, job.jobId, job.challenge.id, value);
}

async function pollWithPatience(provider: string, job: JobView, misses: number): Promise<{ job: JobView; misses: number }> {
  const next = await nextView(provider, job, syncTuning.pollMs);
  if (next) return { job: next, misses: 0 };
  if (misses + 1 >= syncTuning.pollMisses) throw new Error(`job ${job.jobId} could not be followed: the relay stopped answering`);
  return { job, misses: misses + 1 };
}

function jobFailure(job: JobView): ConnectorError {
  const expired = job.state === 'expired';
  const envelope: ErrorEnvelope = job.error ?? {
    code: expired ? 'challenge_expired' : 'internal',
    retriable: true,
    userAction: 'retry',
    messageKey: `connect.error.${expired ? 'challenge_expired' : 'internal'}`,
  };
  return new ConnectorError(expired ? 410 : 500, envelope, job.artifactsJobId ?? undefined);
}

/** since absent: the party's floor; until only on a pass over older history (#460) */
interface PassWindow {
  since?: string;
  until?: string;
}

type Landed = { ingested: IngestedCounts | undefined; partial: boolean; oldest?: string; window: PassWindow } | { asked: JobView };

// a collect can answer 202 again: the next resource's pass became a job of its own (prod 2026-10-04: a bank's
// accounts pass outran its window and the transactions were never asked for); follow it, collect until the walk is done
async function collectJob(
  storage: StorageBackend,
  row: ConnectorConnRow,
  first: JobView,
  bundle: string,
  options: SyncOptions,
  window: PassWindow,
): Promise<Landed> {
  let job = first;
  let current = bundle;
  for (;;) {
    // remembered on the row: a device closed on it resumes it next sync instead of asking the party again (prod 2026-10-06)
    await patchRow(storage, row.id, { pendingJob: { jobId: job.jobId, ...window, startedAt: new Date().toISOString() } });
    const followed = await followJob(storage, row.id, row.provider, job, current, options);
    if ('asked' in followed) return followed;
    if (followed.job.state !== 'succeeded') throw jobFailure(followed.job);
    const collected = await connectorApi.collect(row.provider, followed.job.jobId, followed.bundle, window.since, window.until);
    current = await keepRotated(storage, row.id, collected.job, followed.bundle);
    if (!collected.running) {
      await patchRow(storage, row.id, { pendingJob: undefined });
      return { ingested: collected.job.ingested, partial: collected.job.complete === false, oldest: collected.job.oldest, window };
    }
    job = collected.job;
  }
}

async function refused(storage: StorageBackend, connectionId: string, err: ConnectorError): Promise<SyncReport> {
  const envelope = err.envelope;
  // a device that never read the catalogue asked the relay anyway: its word on who fetches, not a failure
  if (envelope.code === FETCHED_BY_SERVER) return { ...empty(), status: 'server' };
  // no failure either, and nothing of the sign-in changed: the card asks for the owner's word
  if (envelope.code === CONNECTION_HELD) return { ...empty(), status: 'held' };
  const report: SyncReport = { ...empty(), error: envelope, retryAfterSeconds: envelope.retryAfterSeconds ?? undefined };
  let state: ConnectorSessionState | undefined;
  if (SIGN_IN_CODES.has(envelope.code)) {
    // the bundle is dead: nothing this device holds can revive the session
    await dropBundle(storage, connectionId);
    state = 'needs_reauth';
    report.status = 'signin';
  } else if (envelope.code === 'blocked_by_provider') {
    state = 'blocked';
    report.status = 'blocked';
  } else if (envelope.code === 'rate_limited') {
    report.status = 'wait';
  }
  const row = await storage.connectorConnGet(connectionId);
  const artifactsJobId = await shareOrLeave(row, err.artifactsJobId);
  await patchRow(storage, connectionId, { ...(state ? { state } : {}), pendingJob: undefined, lastError: lastErrorOf(envelope, artifactsJobId) });
  await tellFailed(storage, connectionId, envelope.code);
  return report;
}

// #640: most syncs run with nobody watching (after a sign-in, after a bank sync, on the keep-alive), so a failure
// goes to the bell. Not a pause the party asked for (the card says until when), and not a session that ended: for a
// party that wants a sign-in for every sync that is how each sync ends, and the card asks for the sign-in
async function tellFailed(storage: StorageBackend, connectionId: string, code: string): Promise<void> {
  // and nothing munni itself broke off: the next sync tries it again, and the person can do nothing about it
  if (code === 'rate_limited' || SIGN_IN_CODES.has(code) || isMunniSide(code)) return;
  const meta = await metaOf(storage, connectionId);
  if (!meta) return;
  const hub = meta.kind === 'bank' ? 'accounts' : 'connections';
  await appendNotification(storage, 'syncFailed', { name: meta.displayName, code, hub, connectionId }, syncFailedKey(connectionId, code, new Date().toISOString().slice(0, 10)));
}

// a job accepted earlier and never collected is resumed before any new fetch; one the relay forgot (a day) is let go
// prod 2026-10-06: a phone that kept reopening the app started a fresh half-hour Amazon fetch each time, collected none
async function resumePending(storage: StorageBackend, row: ConnectorConnRow, bundle: string, options: SyncOptions): Promise<Landed | null> {
  const pending = row.pendingJob;
  if (!pending) return null;
  let first: JobView | null;
  try {
    first = await connectorApi.job(row.provider, pending.jobId);
  } catch (err) {
    if (!(err instanceof ConnectorError) || err.envelope.code !== 'unsupported_resource') throw err;
    first = null;
  }
  if (!first) {
    await patchRow(storage, row.id, { pendingJob: undefined });
    return null;
  }
  return collectJob(storage, row, first, bundle, options, { since: pending.since, until: pending.until });
}

async function passOnce(storage: StorageBackend, row: ConnectorConnRow, bundle: string, window: PassWindow, options: SyncOptions): Promise<Landed> {
  const answer = await connectorApi.sync(row.provider, { connectionId: row.id, bundle, ...window });
  if (answer.accepted) return collectJob(storage, row, answer.job, bundle, options, window);
  if (answer.outcome.session?.bundle) await keepBundle(storage, row.id, answer.outcome.session);
  return { ingested: answer.outcome.ingested, partial: answer.outcome.complete === false, oldest: answer.outcome.oldest, window };
}

interface Arrived {
  landed: Landed;
  /** what a resumed pass over older history brought before the regular pass */
  carried: IngestedCounts[];
  backfill: ConnectorBackfill | undefined;
}

// a resumed job over older history is no regular pass: stamped as one, it moved the last fetch past days never asked for
async function land(storage: StorageBackend, row: ConnectorConnRow, bundle: string, options: SyncOptions, since: string | undefined): Promise<Arrived> {
  const resumed = await resumePending(storage, row, bundle, options);
  if (resumed && ('asked' in resumed || resumed.window.until === undefined)) return { landed: resumed, carried: [], backfill: row.backfill };
  let backfill = row.backfill;
  if (resumed) {
    backfill = nextBackfill(backfill, resumed.window, resumed);
    await patchRow(storage, row.id, { backfill });
  }
  const current = (await readBundle(storage, row.id)) ?? bundle;
  const landed = await passOnce(storage, row, current, { since }, options);
  return { landed, carried: resumed?.ingested ? [resumed.ingested] : [], backfill };
}

const lowest = (a: string, b: string): string => (a < b ? a : b);

const withSince = (since: string | undefined, until: string): ConnectorBackfill => (since ? { since, until } : { until });

/** what a regular pass leaves of the older history's state: the misses are the party's sessions', the choice the person's */
const standing = (current: ConnectorBackfill | undefined): Pick<ConnectorBackfill, 'misses' | 'first'> => ({
  ...(current?.misses ? { misses: current.misses } : {}),
  ...(current?.first ? { first: true } : {}),
});

// #460: a partial regular pass leaves the days below its oldest day as backfill; a pass over older history moves
// the frontier down or ends it; the frontier day is asked again (a cap can cut a day in half, the ingest absorbs the
// overlap); ConnectorScheduleService keeps the same frontier rule
export function nextBackfill(
  current: ConnectorBackfill | undefined,
  window: PassWindow,
  landed: { partial: boolean; oldest?: string },
): ConnectorBackfill | undefined {
  const { oldest } = landed;
  if (!landed.partial || !oldest) return window.until === undefined ? current : undefined;
  // the party widens a since by its settlement lag, so a pass can bring days below it: never ask from above them
  const since = window.since ? lowest(window.since, oldest) : undefined;
  if (window.until !== undefined) return oldest < window.until ? withSince(since, oldest) : undefined;
  if (!current) return withSince(since, oldest);
  // either bound absent means the party's floor, the earliest of all
  const joined = withSince(since && current.since ? lowest(since, current.since) : undefined, current.until > oldest ? current.until : oldest);
  return { ...joined, ...standing(current) };
}

// two in a row: once could be a session that timed out during a long regular pass, twice is how the party's sessions are
export const MAX_MISSES = 2;

/** older history no sync fetches by itself any more: it waits for the person to spend a sync on it */
export const olderHistoryWaits = (backfill: ConnectorBackfill | undefined): boolean => (backfill?.misses ?? 0) >= MAX_MISSES;

/** the accounts the relay lists for this connection; null when it cannot say (offline, a relay away) */
async function reachedAccounts(connectionId: string): Promise<Set<string> | null> {
  try {
    return new Set((await connectorApi.accounts()).filter((l) => l.connectionId === connectionId).map((l) => l.accountId));
  } catch {
    return null;
  }
}

// a regular pass asks one since for every account, so an account it reached for the first time has nothing from before
// it: the older history then goes down to the party's floor, for all of them (the ingest absorbs what is held already)
async function newAccountReached(before: Set<string> | null, connectionId: string): Promise<boolean> {
  if (!before) return false;
  const after = await reachedAccounts(connectionId);
  return !!after && [...after].some((id) => !before.has(id));
}

const downToFloor = (current: ConnectorBackfill | undefined, since: string): ConnectorBackfill => ({
  until: current && current.until > since ? current.until : since,
  ...standing(current),
});

interface Older {
  ingested: IngestedCounts[];
  remaining?: ConnectorBackfill;
  asked?: JobView;
  /** the party ended the session the regular pass had just used: a miss, not the sync's failure. The sign-in it refused */
  ended?: string;
}

type OlderLanded = Landed | { ended: ConnectorError; bundle: string } | null;

/** one older pass; null when a refusal or a fault ends the walk for now — a party that stops the session is thrown on */
async function olderPass(storage: StorageBackend, row: ConnectorConnRow, bundle: string, backfill: ConnectorBackfill, options: SyncOptions): Promise<OlderLanded> {
  try {
    return await passOnce(storage, row, bundle, { since: backfill.since, until: backfill.until }, options);
  } catch (err) {
    if (!(err instanceof ConnectorError)) return null;
    if (err.envelope.code === 'blocked_by_provider') throw err;
    // a refusal ended that job: left as pending, the next sync would resume it and report its failure as its own
    await patchRow(storage, row.id, { pendingJob: undefined });
    return SIGN_IN_CODES.has(err.envelope.code) ? { ended: err, bundle } : null;
  }
}

interface OlderMode {
  /** the regular pass already used the session this sync */
  afterRegular: boolean;
}

/** a sync the person spent on older history goes on with it, waiting or not; the waiting count is the regular syncs' */
const goesOn = (backfill: ConnectorBackfill | undefined, mode: OlderMode): backfill is ConnectorBackfill =>
  !!backfill && (!mode.afterRegular || !olderHistoryWaits(backfill));

const counted = (backfill: ConnectorBackfill | undefined, misses: number | undefined): ConnectorBackfill | undefined =>
  backfill && misses ? { ...backfill, misses } : backfill;

async function missed(storage: StorageBackend, connectionId: string, backfill: ConnectorBackfill, mode: OlderMode): Promise<ConnectorBackfill> {
  const next = mode.afterRegular ? { ...backfill, misses: (backfill.misses ?? 0) + 1 } : backfill;
  await patchRow(storage, connectionId, { backfill: next });
  return next;
}

// a sync spent on older history keeps the misses it started with; after a regular pass they start anew
const carriedMisses = (start: ConnectorBackfill | undefined, mode: OlderMode): number | undefined => (mode.afterRegular ? undefined : start?.misses);

// #460: fetches the older history a partial pass left while the person is here; a budget refusal or passing fault
// leaves the rest on the row. A party whose session ends after one pass ends it here: counted, not spoken — unless no
// pass had used the session yet, when the sign-in itself is gone
async function fetchOlder(storage: StorageBackend, row: ConnectorConnRow, start: ConnectorBackfill | undefined, options: SyncOptions, mode: OlderMode): Promise<Older> {
  const ingested: IngestedCounts[] = [];
  let backfill = start;
  let used = mode.afterRegular;
  for (let passes = 0; goesOn(backfill, mode) && passes < MAX_OLDER_PASSES; passes++) {
    useSyncActivity.getState().older(row.id, backfill.until);
    const bundle = await readBundle(storage, row.id);
    if (!bundle) break;
    const landed = await olderPass(storage, row, bundle, backfill, options);
    if (!landed) break;
    if ('ended' in landed) {
      if (!used) throw landed.ended;
      return { ingested, remaining: await missed(storage, row.id, backfill, mode), ended: landed.bundle };
    }
    if ('asked' in landed) return { ingested, remaining: backfill, asked: landed.asked };
    used = true;
    if (landed.ingested) ingested.push(landed.ingested);
    backfill = counted(nextBackfill(backfill, landed.window, landed), carriedMisses(start, mode));
    await patchRow(storage, row.id, { backfill });
  }
  return { ingested, remaining: backfill };
}

// a refusal is about the sign-in that was shown. This device can have stored a newer one meanwhile, and so can another of
// the person's, which leaves it where they all look
async function newerThan(storage: StorageBackend, connectionId: string, refusedBundle: string): Promise<string | undefined> {
  await pullConnections(storage).catch(() => undefined);
  const held = await readBundle(storage, connectionId);
  return held === refusedBundle ? undefined : held;
}

// the session did end: the next sync needs a sign-in, which the card asks for; no failure line, no question, no bell
async function sessionEnded(storage: StorageBackend, connectionId: string, refusedBundle: string): Promise<void> {
  if (await newerThan(storage, connectionId, refusedBundle)) return;
  await dropBundle(storage, connectionId);
  await patchRow(storage, connectionId, { state: 'needs_reauth' });
}

const sum = (counts: IngestedCounts[], key: 'receipts' | 'accounts' | 'transactions'): number =>
  counts.reduce((total, c) => total + c[key], 0);

const totals = (counts: IngestedCounts[]): Pick<SyncReport, 'added' | 'accounts' | 'transactions'> => ({
  added: sum(counts, 'receipts'),
  accounts: sum(counts, 'accounts'),
  transactions: sum(counts, 'transactions'),
});

// "follows on the next sync" only where a sync will go on with it
const olderReport = (remaining: ConnectorBackfill | undefined): Pick<SyncReport, 'olderPending' | 'olderWaits'> =>
  remaining && olderHistoryWaits(remaining) ? { olderPending: false, olderWaits: remaining.until } : { olderPending: !!remaining };

// the person spent this sync on older history: no regular pass, so the last fetch stays where it was and a party that
// ends the session after one pass ends no more than this sync
async function olderOnly(storage: StorageBackend, repo: Repo, row: ConnectorConnRow, options: SyncOptions): Promise<SyncReport> {
  const older = await fetchOlder(storage, row, row.backfill, options, { afterRegular: false });
  if (older.asked) return { ...empty(), status: 'asking', jobId: older.asked.jobId };
  if (older.ended) await sessionEnded(storage, row.id, older.ended);
  else await patchRow(storage, row.id, { state: 'active', lastError: undefined });
  const matched = await landAndMatch(storage, repo, options.engine, row.id);
  return { ...empty(), status: 'ok', ...totals(older.ingested), ...olderReport(older.remaining), ...matched };
}

/** before a regular pass with a since: what the relay lists for a bank connection, to tell a newly reached account */
async function reachedBefore(meta: StoreConnRow | undefined, since: string | undefined, connectionId: string): Promise<Set<string> | null> {
  // only a bank's accounts come and go under one connection; a first sync asks the floor for all of them anyway
  return meta?.kind === 'bank' && since ? reachedAccounts(connectionId) : null;
}

type Passed = Extract<Landed, { window: PassWindow }>;

/** the older history a landed regular pass leaves: what its cap cut off, and all below it once it reached a new account */
async function backfillAfter(before: ConnectorBackfill | undefined, landed: Passed, reached: Set<string> | null, connectionId: string): Promise<ConnectorBackfill | undefined> {
  const next = nextBackfill(before, landed.window, landed);
  const { since, until } = landed.window;
  if (since === undefined || until !== undefined || !(await newAccountReached(reached, connectionId))) return next;
  return downToFloor(next, since);
}

/** once more with a newer sign-in, where the refused one had been replaced; undefined when this device can find none */
async function runOnNewer(storage: StorageBackend, repo: Repo, refusedBundle: string, connectionId: string, options: SyncOptions): Promise<SyncReport | undefined> {
  const newer = await newerThan(storage, connectionId, refusedBundle);
  // the job that was refused would be resumed and refuse again
  await patchRow(storage, connectionId, { pendingJob: undefined });
  const row = await storage.connectorConnGet(connectionId);
  return newer && row ? run(storage, repo, row, newer, options, true) : undefined;
}

async function run(storage: StorageBackend, repo: Repo, row: ConnectorConnRow, bundle: string, options: SyncOptions, again = false): Promise<SyncReport> {
  try {
    if (row.backfill?.first && !row.pendingJob) return await olderOnly(storage, repo, row, options);
    const meta = await metaOf(storage, row.id);
    const since = sinceFor(row, meta);
    const reached = await reachedBefore(meta, since, row.id);
    const { landed, carried, backfill: before } = await land(storage, row, bundle, options, since);
    if ('asked' in landed) {
      await patchRow(storage, row.id, { lastError: undefined });
      return { ...empty(), status: 'asking', jobId: landed.asked.jobId };
    }
    const backfill = await backfillAfter(before, landed, reached, row.id);
    const at = new Date().toISOString();
    // already here, not only at the end: an app closed during the older passes must not ask these days again
    await patchRow(storage, row.id, { state: 'active', lastSyncAt: at, lastError: undefined, backfill });
    await noteFetched(storage, repo, row.id, at);
    const older = await fetchOlder(storage, row, backfill, options, { afterRegular: true });
    if (older.asked) return { ...empty(), status: 'asking', jobId: older.asked.jobId };
    if (older.ended) await sessionEnded(storage, row.id, older.ended);
    const counts = [...carried, ...(landed.ingested ? [landed.ingested] : []), ...older.ingested];
    const matched = await landAndMatch(storage, repo, options.engine, row.id);
    // the person reads this stamp: written when the regular pass landed, it said "synced" minutes before the sync was over
    await patchRow(storage, row.id, { lastSyncAt: new Date().toISOString() });
    return {
      ...empty(),
      status: 'ok',
      ...totals(counts),
      // a partial pass no older pass could follow (it brought nothing dated) still says so
      partial: landed.partial && !backfill,
      ...olderReport(older.remaining),
      ...matched,
    };
  } catch (err) {
    if (!(err instanceof ConnectorError)) throw err;
    const retried = !again && SIGN_IN_CODES.has(err.envelope.code) ? await runOnNewer(storage, repo, bundle, row.id, options) : undefined;
    return retried ?? refused(storage, row.id, err);
  }
}

// one sync per connection: a second ask joins it (prod 2026-10-06: the keep-alive, the auto-sync after a bank cycle
// and Sync now each queued their own half-hour Amazon fetch)
const inFlight = new Map<string, Promise<SyncReport>>();

export function syncConnection(storage: StorageBackend, repo: Repo, connectionId: string, options: SyncOptions = {}): Promise<SyncReport> {
  const running = inFlight.get(connectionId);
  if (running) return running;
  const task = syncOnce(storage, repo, connectionId, options)
    // the hold ends with the fetch, as the row's busy state does: an ask while "stored" is said is a sync of its own
    .finally(() => inFlight.delete(connectionId))
    // also after a failure: a pass before it may have renewed the sign-in
    .finally(() => sayStored(storage, connectionId));
  inFlight.set(connectionId, task);
  return task;
}

// reported to the activity store from start to end whoever started it, so the rows show it running and what it brought
async function syncOnce(storage: StorageBackend, repo: Repo, connectionId: string, options: SyncOptions): Promise<SyncReport> {
  const row = await storage.connectorConnGet(connectionId);
  if (!row) return empty();
  // nothing on a device fetches such a party — not Sync now, the keep-alive, an app open or older history
  if (fetchedByServer(await cachedManifest(storage, row.provider))) return { ...empty(), status: 'server' };
  const bundle = await readBundle(storage, connectionId);
  if (!bundle) return { ...empty(), status: 'signin' };

  useSyncActivity.getState().begin(connectionId);
  const followed: SyncOptions = {
    ...options,
    onProgress: (job) => {
      useSyncActivity.getState().seen(connectionId, job);
      options.onProgress?.(job);
    },
  };
  try {
    const report = await run(storage, repo, row, bundle, followed);
    if (report.status === 'server') useSyncActivity.getState().forget(connectionId);
    else useSyncActivity.getState().end(connectionId, report);
    return report;
  } catch (err) {
    useSyncActivity.getState().forget(connectionId);
    throw err;
  }
}

// a consent only this device holds goes to the relay once, so the night has it; nothing is fetched, and a device that
// holds no such consent asks nothing
export async function handOverCustody(storage: StorageBackend): Promise<void> {
  const held: { row: ConnectorConnRow; bundle: string }[] = [];
  for (const row of await storage.connectorConnAll()) {
    if (row.state !== 'active' || !fetchedByServer(await cachedManifest(storage, row.provider))) continue;
    const bundle = await readBundle(storage, row.id);
    if (bundle) held.push({ row, bundle });
  }
  if (held.length === 0) return;
  const kept = new Set((await connectorApi.sessions()).filter((binding) => binding.scheduled).map((binding) => binding.connectionId));
  for (const { row, bundle } of held) {
    if (!kept.has(row.id)) await connectorApi.custody(row.provider, row.id, bundle).catch(() => undefined);
  }
}
