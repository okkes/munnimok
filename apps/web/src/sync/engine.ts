import type { Span } from '@sentry/react';
import { getProtocolIssue, refreshApiCapabilities } from '@/lib/api';
import { measure } from '@/lib/perf';
import { reportError } from '@/lib/report';
import { isUnreachable } from '@/lib/unreachable';
import { reportEviction } from '@/app/evicted';
import type { StorageBackend } from '@/db/backend';
import { ENTITY_NAMES } from '@/db/types';
import type { EntityName, OutboxRow } from '@/db/types';
import type { Repo } from '@/db/repo';
import type { SyncBackend } from './backend';
import { DAILY_PUSH_LIMITS, GenerationMovedError, SPACES_TOTAL, SPACE_DELETED, SPACE_UNBORN, SyncHttpError } from './backend';
import { cursorKey, drainPull, snapshotKey } from './drain';
import { evictedKey, pushChunks } from './push';
import { DELETED_FIELD, dropUnstamped, unstampWrites } from './merge';
import type { SyncEnvelope } from './merge';
import { followReadableFrom } from './readableFrom';
import { followFeedAttention } from './feedAttention';
import { noteUnsavedUndone, readSpaceRoles } from './spaceAccess';
import type { SpaceAccess, SpaceRole } from './spaceAccess';
import { absentHeldIds, holdQueued, markHeldAbsent, queuedToSend, readHeld, releaseHeld } from './held';
import { parkedKey, purgeSpaceData, undoKey } from './purge';
import { sendable } from './refused';
import type { ParkedRow } from './refused';
import { isScopeShaped } from '@/domain/eventIds';
import { followHeldConnections, listenForHeld } from '@/application/heldConnections';
import { heldScopeIds, scopeReach, scopesLast, unsettledScopes, wholeHere, wordsWait } from './scopes';
import { pulledOnce, settleScope } from './marks';
import { reopenSkippedSpaces, retakeScopesOnce } from './skippedKinds';
import {
  GENERATION_KEY,
  NO_GENERATION,
  accessAsOfBackup,
  awaitServer,
  beginRecovery,
  heldGeneration,
  leaveAwaiting,
  modeFor,
  noteDeletedHere,
  readAwaiting,
  readDeletedHere,
  readRecovery,
  spaceSettled,
} from './generation';
import type { Recovery, RestoreMode } from './generation';
import { holdsRows, nameOf, reconcileSpace, resentOpId } from './recovery';
import type { Reconciled } from './recovery';

/** answers that mean "not now", never "broken": the server's pause and the gateway's own errors */
export const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);
import { publishConnectorFrame } from '@/features/connectors/events';

const KNOWN_ENTITIES: ReadonlySet<string> = new Set(ENTITY_NAMES);
/** "entity:id" — entity names carry no colon, ids may */
const splitRowKey = (key: string): [EntityName, string] => {
  const at = key.indexOf(':');
  return [key.slice(0, at) as EntityName, key.slice(at + 1)];
};
const entitiesOf = (keys: readonly string[]): EntityName[] => [...new Set(keys.map((key) => splitRowKey(key)[0]))];

export const LAST_SYNC_KEY = 'lastSyncAt';
/** #569: how long a pause lasts when the server asked for one without saying how long (its limiter says ten seconds) */
export const DEFAULT_PAUSE_MS = 10_000;
/** how long `halt` waits for the round in flight: a request that hangs must not hold its caller */
export const HALT_WAIT_MS = 5_000;

const HANDLED_ELSEWHERE = new Set([401, 403, 410]);
const isTransient = (err: unknown): err is SyncHttpError => err instanceof SyncHttpError && TRANSIENT_STATUSES.has(err.status);

export interface SyncEngineOptions {
  now?: () => number;
  /** #505: this identity's role per space — each round's heads update it, a read-only space takes no push */
  access?: SpaceAccess;
  /** true once the store belongs to another identity (a profile adopted it): nothing syncs or is purged from here on */
  frozen?: () => boolean;
}

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'offline';

/** `changes`: what the round has fetched so far — one large space holds a first sync at `done: 0` for a long time */
export type RoundProgress = { phase: 'server' } | { phase: 'spaces'; done: number; total: number; changes: number };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// a stream that stayed open this long ended on purpose, not on a fault
const STREAM_LIVED_MS = 60_000;

// any interleaving is safe: pushes are idempotent (op ids), pulls cursor-based, the merge commutative
// freshness: SSE stream, a 10s visible poll as fallback, wake-ups on focus/online; web push covers a closed app
export class SyncEngine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private roundOk = false;
  private readonly listeners = new Set<(status: SyncStatus) => void>();
  private readonly progressListeners = new Set<(progress: RoundProgress) => void>();
  private readonly pulledListeners = new Set<(rows: number) => void>();
  private status: SyncStatus = 'idle';
  private eventsAbort: AbortController | null = null;
  private eventDebounce: ReturnType<typeof setTimeout> | null = null;
  /** #569: a trigger that met a round in flight or a pause — one more round follows */
  private rerun = false;
  /** #569: until when the server asked for quiet (Retry-After); no request leaves before it */
  private pausedUntil = 0;
  /** a limit of the server that means later: no push leaves until then, for every space ('*') or for one */
  private readonly pushHolds = new Map<string, { until: number; code: string }>();
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  /** the identity is leaving sync: a round now would read its ended memberships as evictions and purge */
  private halted = false;
  private readonly frozen: () => boolean;
  private inFlight: Promise<void> | null = null;
  private finishedOk = false;
  private readonly now: () => number;
  private readonly access: SpaceAccess | null;

  constructor(
    private readonly store: StorageBackend,
    private readonly repo: Repo,
    private readonly backend: SyncBackend,
    private readonly clientId: string,
    options: SyncEngineOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.access = options.access ?? null;
    this.frozen = options.frozen ?? (() => false);
  }

  private get stopped(): boolean {
    return this.halted || this.frozen();
  }

  onStatus(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** where a round stands — a first start has nothing else to show (#594) */
  onProgress(listener: (progress: RoundProgress) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  /** a round that brought rows has ended: what reads them (the budget check after a push) looks again, once per round */
  onPulled(listener: (rows: number) => void): () => void {
    this.pulledListeners.add(listener);
    return () => this.pulledListeners.delete(listener);
  }

  private tell(progress: RoundProgress): void {
    for (const listener of this.progressListeners) listener(progress);
  }

  private setStatus(status: SyncStatus) {
    this.status = status;
    for (const l of this.listeners) l(status);
  }

  lastError: string | null = null;

  getStatus(): SyncStatus {
    return this.status;
  }

  start(): void {
    void this.syncAll();
    window.addEventListener('online', this.handleWake);
    document.addEventListener('visibilitychange', this.handleWake);
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.syncAll();
    }, 10_000);
    void this.listenEvents();
  }

  stop(): void {
    // a nudge from a write just before sign-out would otherwise run one more round against the closed store
    this.halted = true;
    window.removeEventListener('online', this.handleWake);
    document.removeEventListener('visibilitychange', this.handleWake);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = null;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    if (this.eventDebounce) clearTimeout(this.eventDebounce);
    this.eventDebounce = null;
    this.eventsAbort?.abort();
    this.eventsAbort = null;
  }

  /**
   * No round begins until `resume`, whatever asks. Resolves once the round in flight is over
   * (waited for HALT_WAIT_MS at most) — it evicts and purges nothing meanwhile.
   */
  async halt(): Promise<void> {
    this.halted = true;
    const round = this.inFlight;
    if (round) await Promise.race([round, sleep(HALT_WAIT_MS)]);
  }

  resume(): void {
    this.halted = false;
    void this.syncAll();
  }

  /**
   * One whole round that begins now, after any in flight (those may have asked the server before
   * the latest change). True when it reached its end: everything the server holds is on the device.
   */
  async catchUp(): Promise<boolean> {
    while (this.inFlight) await this.inFlight;
    if (this.stopped || this.now() < this.pausedUntil) return false;
    await this.syncAll();
    return this.finishedOk;
  }

  private async listenEvents(): Promise<void> {
    if (!this.backend.events) return;
    this.eventsAbort = new AbortController();
    const { signal } = this.eventsAbort;
    let retryMs = 1_000;
    while (!signal.aborted) {
      const opened = this.now();
      try {
        await this.backend.events(signal, (frame) => {
          if (frame.kind === 'connector') {
            publishConnectorFrame(frame);
            return;
          }
          if (this.eventDebounce) clearTimeout(this.eventDebounce);
          this.eventDebounce = setTimeout(() => void this.syncAll(), 300);
        });
        retryMs = 1_000;
        // the server ends a stream by itself so its device proves itself again: nothing went wrong, come straight back
        if (!signal.aborted && this.now() - opened >= STREAM_LIVED_MS) continue;
      } catch {
        // connection lost/refused — the poll keeps us fresh meanwhile
      }
      if (signal.aborted) return;
      await sleep(retryMs);
      retryMs = Math.min(retryMs * 2, 30_000);
    }
  }

  private readonly handleWake = () => {
    if (document.visibilityState === 'visible') void this.syncAll();
  };

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  nudge(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => void this.syncAll(), 2_000);
  }

  /** counts for the round's span: how much moved, never what */
  private pushed = 0;
  private pulled = 0;

  async syncAll(): Promise<void> {
    // #569: a trigger that meets a round in flight or a pause folds into ONE more round after it
    // (a burst of writes used to stack rounds until the rate limiter answered 429)
    if (this.stopped) return;
    if (this.running || this.now() < this.pausedUntil) {
      this.rerun = true;
      return;
    }
    this.running = true;
    this.rerun = false;
    this.roundOk = false;
    this.pushed = 0;
    this.pulled = 0;
    this.setStatus('syncing');
    // one span per round, always a root of its own: the first round starts inside the boot span and usually outlives it
    // an idle round under budget never leaves the device (lib/perf)
    this.inFlight = measure('sync.round', (round) => this.runRound(round), undefined, { parent: null });
    await this.inFlight;
    // kept apart from roundOk: the follow-up round below resets that flag before a waiting caller reads it
    this.finishedOk = this.roundOk;
    this.inFlight = null;
    // read before a follow-up round resets the count
    const pulled = this.pulled;
    if (pulled > 0) for (const listener of this.pulledListeners) listener(pulled);
    if (this.rerun && this.now() >= this.pausedUntil) void this.syncAll();
  }

  // every space in turn: one space's failure must not starve the rest (a poisoned outbox once stopped all sync);
  // returns the first failure
  private async syncEach(spaceIds: string[], serverSet: ReadonlySet<string>, headOf: ReadonlyMap<string, number>, round: Span): Promise<unknown> {
    let firstError: unknown = null;
    this.spacesDone = 0;
    this.spacesTotal = spaceIds.length;
    this.tellSpaces();
    for (const spaceId of spaceIds) {
      if (this.stopped) return firstError;
      try {
        // #306: a space we KNOW evicted us stays untouched until the server re-grants it: no request may leave for it
        if (!(await this.settleRestored(spaceId, serverSet)) && !(await this.skipKnownEvicted(spaceId, serverSet))) {
          await this.syncSpace(spaceId, round, headOf.get(spaceId));
        }
      } catch (err) {
        // #569: the server's pause (or its gateway's) holds for every space alike: stop asking
        // #829: and so does an answer from another database: nothing more of this round is this device's to act on
        if (isTransient(err) || err instanceof GenerationMovedError) throw err;
        firstError ??= err;
      }
      this.spacesDone += 1;
      this.tellSpaces();
    }
    return firstError;
  }

  // #883: rows were laid into an event's scope since the spaces it links were last read to their end: they are read
  // again (one more look at the heads, and a pull only where a space moved), so that the pass which follows the round
  // holds no claim without the word it was made from. Twice: another tab or the worker may lay rows down meanwhile
  private async settleScopes(round: Span): Promise<unknown> {
    for (let look = 0; look < 2; look++) {
      // while the device is being settled against a put-back server its rows are not yet what the server holds
      if (this.stopped || (await readRecovery(this.store))) return null;
      const open = await unsettledScopes(this.store);
      if (open.length === 0) return null;
      const heads = new Map((await this.backend.heads()).map((h) => [h.spaceId, h.latestSeq]));
      const listed = new Set(heads.keys());
      this.listedLater = listed;
      const { again, error } = await this.settleEach(open, heads, listed, round);
      if (!again) return error;
    }
    return null;
  }

  /** each scope read whole and settled; `again`: rows were laid into one of them meanwhile */
  private async settleEach(
    open: readonly { scopeId: string; brought: string }[],
    heads: ReadonlyMap<string, number>,
    listed: ReadonlySet<string>,
    round: Span,
  ): Promise<{ again: boolean; error: unknown }> {
    let again = false;
    for (const { scopeId, brought } of open) {
      if (this.stopped) return { again: false, error: null };
      try {
        const whole = await this.readWhole(scopeId, heads, listed, round);
        if (whole && !(await settleScope(this.store, scopeId, brought))) again = true;
      } catch (err) {
        if (isTransient(err) || err instanceof GenerationMovedError) throw err;
        return { again: false, error: err };
      }
    }
    return { again, error: null };
  }

  /** what the heads named when the round looked at them once more, after its own pushes; null: it did not */
  private listedLater: ReadonlySet<string> | null = null;

  /** every space a scope links, and the feeds they show, read to the end the heads name; false while one is not whole */
  private async readWhole(scopeId: string, heads: ReadonlyMap<string, number>, listed: ReadonlySet<string>, round: Span): Promise<boolean> {
    // the scope's own first pull is still to finish: the round that finishes it settles it
    if (listed.has(scopeId) && !(await wholeHere(this.store, scopeId, listed))) return false;
    for (const spaceId of await scopeReach(this.store, scopeId)) {
      // one the server lists no more has nothing on the way
      if (!listed.has(spaceId) || this.awaiting.has(spaceId) || this.absent.has(spaceId)) continue;
      if (!(await this.skipKnownEvicted(spaceId, listed))) await this.syncSpace(spaceId, round, heads.get(spaceId));
      if (!(await wholeHere(this.store, spaceId, listed))) return false;
    }
    return true;
  }

  private spacesDone = 0;
  private spacesTotal = 0;

  private tellSpaces(): void {
    this.tell({ phase: 'spaces', done: this.spacesDone, total: this.spacesTotal, changes: this.pulled });
  }

  private async runRound(round: Span): Promise<void> {
    try {
      try {
        await this.roundBody(round);
      } catch (err) {
        if (!(err instanceof GenerationMovedError) || this.stopped) throw err;
        // #829: the server answers from a database that was put back. Nothing of that answer was acted on: the device
        // gives up its place in the old one and the round starts over in step with the new
        await this.moveGeneration();
        await this.roundBody(round);
      }
    } catch (err) {
      this.settleFailure(err);
    } finally {
      this.running = false;
      round.setAttributes({ 'sync.ops_pushed': this.pushed, 'sync.rows_pulled': this.pulled, 'sync.ok': this.roundOk });
    }
  }

  private async roundBody(round: Span): Promise<void> {
    this.tell({ phase: 'server' });
    // version handshake FIRST (lib/protocol.ts): native apps and the API deploy separately; a mismatch must refuse to sync
    // checked fresh each cycle: an updated server lifts the block by itself
    const answered = await measure('sync.handshake', () => refreshApiCapabilities(), undefined, { parent: round });
    if (getProtocolIssue()) {
      this.lastError = `protocol mismatch: ${getProtocolIssue()}`;
      this.faultHere = false;
      this.setStatus('error');
      return;
    }
    // #752: no answer is no verdict. A build that synced on it while outdated skipped rows of kinds it did not know
    // and moved its cursor past them: the round waits for the next one, as it does without a connection
    if (!answered) {
      this.lastError = 'version check got no answer';
      this.faultHere = false;
      this.setStatus('offline');
      return;
    }
    await reopenSkippedSpaces(this.store);
    // #829: every request of the round names the database this device is in step with
    if (this.backend.expect) this.backend.expect(await heldGeneration(this.store));
    const spaces = (await this.store.allRows('space')).filter((s) => s.deleted === 0);
    // also flush outbox ops for spaces we no longer have rows for
    const outboxSpaces = await this.store.outboxSpaceIds();
    // pull spaces the server knows us in (fresh device / new invite), with each head: an unmoved space costs no request (#569)
    const heardHeld = listenForHeld();
    const heads = await measure('sync.spaces', () => this.backend.heads(), undefined, { parent: round });
    await this.keepGeneration();
    // #505: the heads name this identity's role per space: writes into a read-only space are refused from here on
    await this.access?.record(heads);
    // before the pulls: a feed whose date moved earlier is fetched again from its start in this very round
    await followReadableFrom(this.store, heads);
    await followFeedAttention(this.store, heads);
    // before a restore is settled below: its notice names the connections that wait
    await followHeldConnections(this.store, heads, heardHeld);
    const serverSpaces = heads.map((h) => h.spaceId);
    const headOf = new Map(heads.map((h) => [h.spaceId, h.latestSeq]));
    const spaceRows = new Set((await this.store.allRows('space')).map((s) => s.id));
    await retakeScopesOnce(this.store, serverSpaces.filter((id) => isScopeShaped(id) && !spaceRows.has(id)));
    this.recovery = await readRecovery(this.store);
    this.awaiting = new Set((await readAwaiting(this.store)).map((held) => held.spaceId));
    this.absent = new Set(await absentHeldIds(this.store));
    this.listedLater = null;
    await this.deleteAgain(heads);
    // a space that waits to be settled is in the round even when nothing else names it: unsettled, the recovery never ends
    const named = [...spaces.map((s) => s.id), ...outboxSpaces, ...serverSpaces, ...(this.recovery?.pending ?? [])];
    const spaceIds = scopesLast([...new Set(named)], spaceRows);
    round.setAttribute('sync.spaces', spaceIds.length);
    const firstError = (await this.syncEach(spaceIds, new Set(serverSpaces), headOf, round)) ?? (await this.settleScopes(round));
    if (this.stopped) return;
    // #829: while a space still waits to be settled against a put-back server, "the server does not list it" is no
    // reason to erase anything; and what the device keeps for the server to list again counts as listed
    if (!(await readRecovery(this.store))) {
      const kept = [...serverSpaces, ...this.awaiting, ...this.absent];
      await this.purgeDeletedSpaces(new Set(kept));
      await this.purgeOrphanFeeds(kept);
      await this.purgeOrphanScopes(kept);
    }
    if (firstError) throw firstError;
    await this.store.metaPut(LAST_SYNC_KEY, Date.now());
    this.roundOk = true;
    this.faultHere = false;
    this.setStatus('idle');
  }

  /** the recovery this round found open, and what the device keeps until the server lists it again */
  private recovery: Recovery | null = null;
  private awaiting = new Set<string>();
  /** the spaces a rolled-back server does not have, kept while changes of them wait for the person's word */
  private absent = new Set<string>();

  // the first answer a device gets names the database it is in step with from then on
  private async keepGeneration(): Promise<void> {
    const named = this.backend.generation?.();
    if (!named || (await this.store.metaGet(GENERATION_KEY))?.value === named) return;
    await this.store.metaPut(GENERATION_KEY, named);
    this.backend.expect?.(named);
  }

  private async moveGeneration(): Promise<void> {
    const restores = (await this.backend.restores?.()) ?? [];
    const generation = restores.at(-1)?.id ?? NO_GENERATION;
    const held = await heldGeneration(this.store);
    // another tab moved already: its recovery is this one's too
    if (held !== generation) {
      const roles = await readSpaceRoles(this.store);
      const known = held ?? NO_GENERATION;
      const checkAccess = accessAsOfBackup(known, restores) && (await this.ownsShared(roles));
      await beginRecovery(this.store, { generation, mode: modeFor(known, restores), roles, checkAccess });
    }
    this.backend.expect?.(generation);
  }

  private async ownsShared(roles: Readonly<Record<string, SpaceRole>>): Promise<boolean> {
    return (await this.store.allRows('space')).some((space) => space.deleted === 0 && space.kind === 'shared' && roles[space.id] === 'owner');
  }

  // one tab settles a space at a time: two would queue the same changes twice over
  private async reconcile(spaceId: string, mode: RestoreMode, listed: boolean): Promise<Reconciled | null> {
    const run = () => reconcileSpace({ store: this.store, repo: this.repo, backend: this.backend }, spaceId, { mode, listed, writable: !this.access?.isReadOnly(spaceId) });
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (!locks) return run();
    return locks.request('munni-restore', { ifAvailable: true }, (lock) => (lock ? run() : null));
  }

  /** #829: true when nothing more is asked for the space in this round */
  private async settleRestored(spaceId: string, serverSpaces: ReadonlySet<string>): Promise<boolean> {
    const listed = serverSpaces.has(spaceId);
    if (this.awaiting.has(spaceId)) return this.settleAwaited(spaceId, listed);
    const recovery = this.recovery;
    if (!recovery?.pending.includes(spaceId)) return this.absent.has(spaceId) && this.keepAbsent(spaceId, listed);
    if (listed) return this.settleBy(spaceId, recovery.mode, true);
    if (await this.settleErased(spaceId)) return true;
    if (recovery.mode === 'rollback') {
      if (await this.holdAbsent(spaceId, recovery.owned.includes(spaceId))) return true;
      // it was in step with the server, and the state the server was set back to has no such space
      const removed = (await holdsRows(this.store, spaceId)) ? [await nameOf(this.store, spaceId)] : [];
      await this.purgeSpace(spaceId);
      await spaceSettled(this.store, spaceId, { removed });
      return true;
    }
    const space = await this.store.get('space', spaceId);
    // this identity's own space, which the put-back server never saw: the push that follows makes it again, theirs
    if (space?.deleted === 0 && recovery.owned.includes(spaceId)) return this.settleBy(spaceId, 'recover', false);
    // anyone else's, or an account's or an event's rows: a push would make this identity the owner of a space of that
    // name, so nothing is sent and nothing erased until the server lists it again
    if (await holdsRows(this.store, spaceId)) {
      const name = await nameOf(this.store, spaceId);
      await awaitServer(this.store, { spaceId, name });
      this.awaiting.add(spaceId);
      await spaceSettled(this.store, spaceId, { kept: [name] });
    } else {
      await spaceSettled(this.store, spaceId);
    }
    return true;
  }

  // deleted before the backup, while this device was away: kept, or held for a decision, it would stand on here as if it
  // still were. Asked with a pull: unlike a push it can make nothing
  private async settleErased(spaceId: string): Promise<boolean> {
    if (!(await holdsRows(this.store, spaceId))) return false;
    try {
      await this.backend.pull(spaceId, 0);
      return false;
    } catch (err) {
      if (!(err instanceof SyncHttpError) || err.status !== 403) throw err;
      if (err.reason !== SPACE_DELETED) return false;
    }
    await this.evictSpace(spaceId, true);
    await spaceSettled(this.store, spaceId);
    return true;
  }

  // the state the server was set back to has no such space, and changes made in it were never sent: what they belong to
  // stays for the person to decide. A space deleted here has nothing left to decide
  private async holdAbsent(spaceId: string, owned: boolean): Promise<boolean> {
    const space = await this.store.get('space', spaceId);
    if (space?.deleted === 1) return false;
    await holdQueued(this.store, spaceId, owned && !!space);
    if (!(await readHeld(this.store, spaceId))) return false;
    const done = await this.reconcile(spaceId, 'rollback', false);
    if (!done) return true;
    await markHeldAbsent(this.store, spaceId, true);
    this.absent.add(spaceId);
    await spaceSettled(this.store, spaceId, done);
    return true;
  }

  private async keepAbsent(spaceId: string, listed: boolean): Promise<boolean> {
    if (listed) {
      await markHeldAbsent(this.store, spaceId, false);
      this.absent.delete(spaceId);
      return false;
    }
    if ((await this.store.get('space', spaceId))?.deleted === 1) await this.purgeSpace(spaceId);
    return true;
  }

  private async settleBy(spaceId: string, mode: RestoreMode, listed: boolean): Promise<boolean> {
    if (mode === 'rollback' && listed && this.access?.isReadOnly(spaceId)) {
      // nothing of a space this identity only reads can ever be sent: undone and said, as ever, with no choice to offer
      await releaseHeld(this.store, spaceId);
      await this.undoUnsaved(spaceId);
    }
    const done = await this.reconcile(spaceId, mode, listed);
    if (!done) return true;
    if (listed) await this.keepAbsent(spaceId, true);
    await spaceSettled(this.store, spaceId, done);
    return false;
  }

  private async settleAwaited(spaceId: string, listed: boolean): Promise<boolean> {
    if (!listed) {
      // kept as it is; deleted here by the person, it goes: nobody else has it
      if ((await this.store.get('space', spaceId))?.deleted !== 1) return true;
      await this.purgeSpace(spaceId);
    } else {
      const done = await this.reconcile(spaceId, 'recover', true);
      if (!done) return true;
      await this.keepAbsent(spaceId, true);
      await spaceSettled(this.store, spaceId, done);
    }
    await leaveAwaiting(this.store, spaceId);
    this.awaiting.delete(spaceId);
    return !listed;
  }

  // a space this identity deleted is erased on the server; one that is listed again came back with a backup from before
  // the delete, and is deleted again with the stamp it was deleted with. The mark stays: the same night can be put back twice
  private async deleteAgain(heads: readonly { spaceId: string; role?: string }[]): Promise<void> {
    const marks = await readDeletedHere(this.store);
    for (const head of heads) {
      const hlc = marks[head.spaceId];
      if (!hlc || head.role !== 'owner') continue;
      const opId = resentOpId(head.spaceId, 'space', head.spaceId, hlc, [DELETED_FIELD]);
      const queued = (await this.store.outboxBySpace(head.spaceId)).some((op) => op.opId === opId);
      if (!queued) await this.store.outboxAdd({ opId, spaceId: head.spaceId, entity: 'space', entityId: head.spaceId, fields: {}, hlc, deleted: true });
    }
  }

  // whether the LAST round reached the end: the bootstrap fails closed on this, as a refused token leaves the status idle
  lastRoundOk(): boolean {
    return this.roundOk;
  }

  private faultHere = false;

  /** the last round ended on this device's own code or store: neither the network nor an answer of the server stopped it */
  failedOnDevice(): boolean {
    return this.faultHere;
  }

  // offline (a fetch TypeError) is the next tick's business; a 429 or a gateway 502/503/504 is waited out (#569)
  // a breadcrumb, never an event; 401/403 are identity states the auth path reports itself, and a 410 is a device that
  // was disconnected elsewhere, which the app erases on its own path; only a real fault reports
  private settleFailure(err: unknown): void {
    this.lastError = String(err);
    // #829: the database moved again under the round that had just moved to it: the next round starts from there
    if (err instanceof GenerationMovedError) {
      this.faultHere = false;
      this.rerun = true;
      this.setStatus('idle');
      return;
    }
    const offline = isUnreachable(err);
    const authState = err instanceof SyncHttpError && HANDLED_ELSEWHERE.has(err.status);
    const transient = isTransient(err);
    // 426: the server refused this build as too old — the update screen says so, and there is nothing to report
    const outdated = err instanceof SyncHttpError && err.status === 426;
    // set before the status goes out: the banner reads it there
    this.faultHere = !offline && !(err instanceof SyncHttpError);
    if (transient) this.pause(err.retryAfterMs ?? DEFAULT_PAUSE_MS);
    else if (!offline && !authState && !outdated) reportError('sync', err);
    // a 401 is the session's business: the banner names an expired session, and a request sent before the post-sign-in token
    // exists is tried again on the next tick without a word
    if (authState) {
      this.setStatus('idle');
      return;
    }
    this.setStatus(offline || transient ? 'offline' : 'error');
  }

  // #569: the server asked for quiet (429 Retry-After, default ten seconds) or its gateway is away: no request leaves until
  // then, and a running engine syncs by itself once it is over; every trigger meanwhile folds into that one round
  private pause(ms: number): void {
    console.warn(`sync paused for ${Math.ceil(ms / 1000)} s: the server asked for a pause`);
    this.pausedUntil = this.now() + ms;
    if (!this.timer) return;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      void this.syncAll();
    }, ms);
  }

  /** the longest hold a limit of the server put on pushes and that still lasts; the Sync page names it */
  pushHold(): { until: number; code: string } | null {
    let longest: { until: number; code: string } | null = null;
    for (const [key, hold] of this.pushHolds) {
      if (hold.until <= this.now()) this.pushHolds.delete(key);
      else if (!longest || hold.until > longest.until) longest = hold;
    }
    return longest;
  }

  private heldFor(spaceId: string): boolean {
    this.pushHold();
    return this.pushHolds.has('*') || this.pushHolds.has(spaceId);
  }

  // a day's share of the person's holds every space; a new space past the day's count holds only that space
  private hold(spaceId: string, err: SyncHttpError & { limit: { code: string } }): void {
    const key = DAILY_PUSH_LIMITS.has(err.limit.code) ? '*' : spaceId;
    this.pushHolds.set(key, { until: this.now() + (err.retryAfterMs ?? DEFAULT_PAUSE_MS), code: err.limit.code });
  }

  // a 400 means the server REJECTS an op in the chunk, and endless retries wedge the space as "offline" until reinstall
  // bisect to the guilty op(s) and QUARANTINE them in meta (kept: a later server fix can rescue them), so the rest syncs
  // false: the space takes nothing more in this round
  private async pushChunk(spaceId: string, chunk: OutboxRow[]): Promise<boolean> {
    try {
      await this.backend.push(spaceId, this.clientId, chunk);
      await this.store.outboxDelete(chunk.map((o) => o.opId));
      this.pushed += chunk.length;
      return true;
    } catch (err) {
      // 413: the request outgrew what the server or a proxy before it takes — the same ops fit in smaller pushes
      if (!(err instanceof SyncHttpError) || (err.status !== 400 && err.status !== 413)) throw err;
      if (err.limit?.code === SPACES_TOTAL) {
        await this.parkSpace(spaceId, err.limit.code);
        return false;
      }
      if (chunk.length === 1) {
        await this.park(spaceId, chunk[0], err);
        return true;
      }
      const mid = Math.ceil(chunk.length / 2);
      return (await this.pushChunk(spaceId, chunk.slice(0, mid))) && this.pushChunk(spaceId, chunk.slice(mid));
    }
  }

  private async park(spaceId: string, op: OutboxRow, err: SyncHttpError): Promise<void> {
    await this.store.transact(['outbox', 'meta'], async (tx) => {
      // another tab may have taken it out of the queue since it was sent: held for the person's word, or undone
      if (!(await tx.outboxBySpace(spaceId)).some((queued) => queued.opId === op.opId)) return;
      const parked = ((await tx.metaGet(parkedKey(spaceId)))?.value as ParkedRow[] | undefined) ?? [];
      // no cut-off: a refused change is the person's data, and the Sync page counts and lists every one
      await tx.metaPut(parkedKey(spaceId), [...parked, err.limit ? { ...op, refusedFor: err.limit.code } : op]);
      await tx.outboxDelete([op.opId]);
    });
    // a limit is the server's rule working, and its log says so; anything else may be a rule that is wrong
    // the kind and the answer are enough to find the server rule: a row's or space's id is the person's
    if (!err.limit) reportError('sync', new Error(`server rejected op (${err.status}), parked: entity=${op.entity}`));
  }

  private async refusedAtBirth(spaceId: string): Promise<boolean> {
    const parked = ((await this.store.metaGet(parkedKey(spaceId)))?.value as ParkedRow[] | undefined) ?? [];
    return parked.some((op) => op.refusedFor === SPACES_TOTAL);
  }

  // nothing of a space past the person's count is taken: its whole queue is kept aside at once, not change by change
  private async parkSpace(spaceId: string, code: string): Promise<void> {
    await this.store.transact(['outbox', 'meta'], async (tx) => {
      const queued = await tx.outboxBySpace(spaceId);
      if (queued.length === 0) return;
      const parked = ((await tx.metaGet(parkedKey(spaceId)))?.value as ParkedRow[] | undefined) ?? [];
      await tx.metaPut(parkedKey(spaceId), [...parked, ...queued.map((op) => ({ ...op, refusedFor: code }))]);
      await tx.outboxDelete(queued.map((op) => op.opId));
    });
  }

  /** once per app session, parked ops are offered back to the server: a fixed validator accepts them */
  private readonly parkedRetried = new Set<string>();
  private async retryParked(spaceId: string): Promise<void> {
    if (this.parkedRetried.has(spaceId)) return;
    this.parkedRetried.add(spaceId);
    const parked = ((await this.store.metaGet(parkedKey(spaceId)))?.value as ParkedRow[] | undefined) ?? [];
    if (!parked.length) return;
    const landed = new Set<string>();
    let moved: GenerationMovedError | null = null;
    for (const op of parked) {
      try {
        await this.backend.push(spaceId, this.clientId, [sendable(op)]);
        landed.add(op.opId);
      } catch (err) {
        // nothing more is this server's to answer, and what landed before it did not land in the one that answers now
        if (err instanceof GenerationMovedError) {
          moved = err;
          break;
        }
        // #306: 403 = the space denies us as a whole (read-only role or lost membership): the rest would fail identically
        // a 429 = later, and a space past the count = not at all, for the rest as much as for this one
        if (err instanceof SyncHttpError && (err.status === 403 || err.status === 429 || err.limit?.code === SPACES_TOTAL)) break;
      }
    }
    if (moved) throw moved;
    if (landed.size === 0) return;
    await this.store.transact(['meta'], async (tx) => {
      // only what landed goes from the list as it stands now: another tab may have moved the rest elsewhere meanwhile
      const now = (await tx.metaGet(parkedKey(spaceId)))?.value as ParkedRow[] | undefined;
      if (now) await tx.metaPut(parkedKey(spaceId), now.filter((op) => !landed.has(op.opId)));
    });
  }

  /** asked for on the Sync page: every space offers its refused changes again in a round of their own; true when it reached its end */
  async retryRefused(): Promise<boolean> {
    // cleared only once the round in flight is over: it may already have passed a space
    while (this.inFlight) await this.inFlight;
    this.parkedRetried.clear();
    return this.catchUp();
  }

  /** what leaves for a space before its pull; a 403 on the push means write access is gone */
  private async pushPhase(spaceId: string, round?: Span): Promise<{ queued: number; writeDenied: boolean; unborn?: boolean; waits?: boolean }> {
    if (this.access?.isReadOnly(spaceId)) {
      // #505: no push leaves for a space this identity only reads; what is still queued can never land: undone here, said once
      await this.undoUnsaved(spaceId);
      return { queued: 0, writeDenied: false };
    }
    // the queue waits for the time the server named; the pull goes on
    if (this.heldFor(spaceId)) return { queued: 0, writeDenied: false };
    await this.retryParked(spaceId);
    try {
      const queued = await this.pushOutbox(spaceId, round);
      return queued === null ? { queued: 0, writeDenied: false, waits: true } : { queued, writeDenied: false };
    } catch (err) {
      if (err instanceof SyncHttpError && err.status === 429 && err.limit) {
        this.hold(spaceId, err as SyncHttpError & { limit: { code: string } });
        return { queued: 0, writeDenied: false };
      }
      // a scope's link names a space the server has not seen yet: the queue waits for the round that brings it
      if (err instanceof SyncHttpError && err.status === 409 && err.reason === SPACE_UNBORN) return { queued: 0, writeDenied: false, unborn: true };
      if (!(err instanceof SyncHttpError) || err.status !== 403) throw err;
      return { queued: 0, writeDenied: true };
    }
  }

  // `round`: the sync.round span the push/pull spans nest under; `head`: the space's head as the round read it (#569):
  // at or below the cursor with nothing pushed, the space did not move and needs no pull
  async syncSpace(spaceId: string, round?: Span, head?: number): Promise<void> {
    try {
      // #306: a push-403 alone is AMBIGUOUS (a reader may pull but never push): the pull judges, success = read-only member,
      // a denied pull = true eviction; treating every push-403 as one looped: purge, then the pull resurrected the space
      const { queued, writeDenied, unborn, waits } = await this.pushPhase(spaceId, round);
      // a scope the server may not hold yet refuses its pull, and a refused pull would purge the queue that births it
      if (unborn || (waits && head === undefined)) return;
      // the same for a space the server would not create, or not yet: a refused pull would purge it and its changes
      if (head === undefined && (this.heldFor(spaceId) || (await this.refusedAtBirth(spaceId)))) return;

      // an undo waits for the server's values from the START, never the cursor: another tab or the worker may stamp it past them
      const undoing = !!(await this.store.metaGet(undoKey(spaceId)));
      const since = undoing ? 0 : (((await this.store.metaGet(cursorKey(spaceId)))?.value as number | undefined) ?? 0);
      // #883: a space the server lists and this device never read to its end is read once, empty or not
      const unread = head !== undefined && !(await pulledOnce(this.store, spaceId));
      if (undoing || head === undefined || head > since || queued > 0 || writeDenied || unread) await this.pullSpace(spaceId, since, round);
      if (writeDenied) {
        // #505: the pull answered: still a member without write access (role changed after the heads, or a server naming no roles)
        await this.access?.note(spaceId, 'reader');
        if (await this.undoUnsaved(spaceId)) await this.pullSpace(spaceId, 0, round);
      }
      await this.settleUndo(spaceId);
    } catch (err) {
      if (err instanceof SyncHttpError && err.status === 403 && !this.stopped) {
        // #173: a 403 on a MEMBER space is an eviction (feed sweeps stay silent: they go through purgeOrphanFeeds)
        await this.evictSpace(spaceId, err.reason === SPACE_DELETED);
        return;
      }
      throw err;
    }
  }

  // ordered by HLC and CHUNKED: the server caps a push at 1000 ops and proxies cap body size; each chunk that lands is
  // deleted at once so progress survives a failure. null: a scope's changes wait for the words of a space it links (#883)
  private async pushOutbox(spaceId: string, round?: Span): Promise<number | null> {
    return measure(
      'sync.push',
      async (push) => {
        const outbox = await queuedToSend(this.store, spaceId);
        if (outbox.length > 0 && (await wordsWait(this.store, spaceId))) return null;
        push.setAttribute('sync.ops', outbox.length);
        for (const chunk of pushChunks(outbox)) {
          if (!(await this.pushChunk(spaceId, chunk))) break;
        }
        return outbox.length;
      },
      undefined,
      { parent: round },
    );
  }

  private async pullSpace(spaceId: string, since: number, round?: Span): Promise<void> {
    await measure(
      'sync.pull',
      async (pull) => {
        const onPage = (applied: number) => {
          this.pulled += applied;
          this.tellSpaces();
        };
        const rows = await drainPull(this.store, this.repo, this.backend, spaceId, { since, onPage });
        pull.setAttribute('sync.rows', rows);
      },
      undefined,
      { parent: round },
    );
  }

  // #505: changes queued for a read-only space never land; parking them left edits no other member saw, so they are undone:
  // written fields lose their stamp, the cursor restarts so the pull lays the server's values back (settleUndo drops
  // what only this device wrote), and a notice says so once
  private async undoUnsaved(spaceId: string): Promise<boolean> {
    const parked = ((await this.store.metaGet(parkedKey(spaceId)))?.value as OutboxRow[] | undefined) ?? [];
    const queued = await this.store.outboxBySpace(spaceId);
    const ops = [...parked, ...queued];
    if (ops.length === 0) return false;
    const own = new Set(ops.map((o) => o.hlc));
    const rows = [...new Set(ops.filter((o) => KNOWN_ENTITIES.has(o.entity)).map((o) => `${o.entity}:${o.entityId}`))];
    const pending = ((await this.store.metaGet(undoKey(spaceId)))?.value as string[] | undefined) ?? [];
    const space = await this.store.get('space', spaceId);
    // a feed has no space row: the notice names the account another member shares through it
    const accountName = space ? undefined : (await this.store.bySpace('account', spaceId)).find((a) => a.deleted === 0)?.name;
    await this.store.transact([...entitiesOf(rows), 'outbox', 'meta'], async (tx) => {
      for (const key of rows) {
        const [entity, entityId] = splitRowKey(key);
        const row = (await tx.get(entity, entityId)) as (Record<string, unknown> & SyncEnvelope & { id: string }) | undefined;
        if (row) await tx.put(entity, unstampWrites(row, own));
      }
      await tx.outboxDelete(queued.map((o) => o.opId));
      await tx.metaDelete(parkedKey(spaceId));
      await tx.metaDelete(cursorKey(spaceId));
      // a snapshot cut short would go on at the page it stopped: the rows before it would keep their unstamped fields
      await tx.metaDelete(snapshotKey(spaceId));
      await tx.metaPut(undoKey(spaceId), [...new Set([...pending, ...rows])]);
      // counted by row: one change of the person is several ops, and the app's own passes queued ops too
      if (rows.length > 0) {
        await noteUnsavedUndone(tx, { spaceId, spaceName: space?.name ?? '', ...(accountName ? { accountName } : {}), count: rows.length });
      }
    });
    return true;
  }

  /** #505: the pull from the start is through — what no server op wrote back only ever lived here */
  private async settleUndo(spaceId: string): Promise<void> {
    const rows = (await this.store.metaGet(undoKey(spaceId)))?.value as string[] | undefined;
    if (!rows) return;
    await this.store.transact([...entitiesOf(rows), 'meta'], async (tx) => {
      for (const key of rows) {
        const [entity, entityId] = splitRowKey(key);
        const row = (await tx.get(entity, entityId)) as (Record<string, unknown> & SyncEnvelope & { id: string }) | undefined;
        if (!row) continue;
        const kept = dropUnstamped(row);
        if (kept) await tx.put(entity, kept);
        else await tx.deleteRow(entity, entityId);
      }
      await tx.metaDelete(undoKey(spaceId));
    });
  }

  /** #173/#306: membership revoked: ONE durable notice, then purge. The tombstone survives boots so stragglers or a half-done
  purge never re-raise the sheet; syncAll clears it when the server lists the space again (re-invite) */
  private async evictSpace(spaceId: string, deleted = false): Promise<void> {
    const seen = await this.store.metaGet(evictedKey(spaceId));
    await this.store.metaPut(evictedKey(spaceId), Date.now());
    const space = await this.store.get('space', spaceId);
    // tell the app before the purge erases the name — unless this person deleted the space (#615): they know
    if (!seen && space?.name && space.deleted === 0) reportEviction({ spaceId, spaceName: space.name, ...(deleted ? { deleted } : {}) });
    if (deleted && space) await this.rememberDelete(space);
    await this.purgeSpace(spaceId);
  }

  // #829: kept past the purge, so a backup from before the delete cannot bring the space back for good
  private async rememberDelete(space: { id: string; deleted: 0 | 1; fieldVersions?: Record<string, string> }): Promise<void> {
    const stamp = space.deleted === 1 ? space.fieldVersions?.[DELETED_FIELD] : undefined;
    if (stamp) await noteDeletedHere(this.store, space.id, stamp);
  }

  // #615: a space held as deleted that the server no longer lists and has nothing left to send was erased there: purge it
  // while its delete is still queued it stays: the queue is what tells the server
  private async purgeDeletedSpaces(serverSpaces: ReadonlySet<string>): Promise<void> {
    const queued = new Set(await this.store.outboxSpaceIds());
    for (const space of await this.store.allRows('space')) {
      if (space.deleted !== 1 || serverSpaces.has(space.id) || queued.has(space.id)) continue;
      await this.rememberDelete(space);
      await this.purgeSpace(space.id);
    }
  }

  /** #306: tombstone gate: while the server does not grant the space no request leaves for it and stray ops are swept;
  a re-grant clears it */
  private async skipKnownEvicted(spaceId: string, serverSpaces: ReadonlySet<string>): Promise<boolean> {
    if (!(await this.store.metaGet(evictedKey(spaceId)))) return false;
    if (serverSpaces.has(spaceId)) {
      await this.store.metaDelete(evictedKey(spaceId)); // re-invited — sync (and a future eviction) proceed
      return false;
    }
    await this.purgeSpace(spaceId);
    return true;
  }

  // feed spaces have no space row, so they skip the 403 purge and their accounts linger as ghosts: local data of any space
  // the server no longer grants is purged here (owned feeds stay). DATA-LOSS trap: re-read everything at sweep time
  // (an import finishing mid-cycle was purged with its un-pushed ops) and protect feeds a live accountLink points at
  // #648: a receipt feed is read only while the server grants it (a space stopped including it, its owner removed it) —
  // its rows are not a member's to keep, so the row a space holds for the feed protects nothing
  private async purgeOrphanFeeds(serverSpaces: string[]): Promise<void> {
    const [spaces, queued, links] = await Promise.all([
      this.store.allRows('space'),
      this.store.outboxSpaceIds(),
      this.store.allRows('accountLink'),
    ]);
    const held = new Set([...spaces.filter((s) => s.deleted === 0).map((s) => s.id), ...queued, ...serverSpaces]);
    const known = new Set([...held, ...links.filter((l) => l.deleted === 0).map((l) => l.feedSpaceId)]);
    const orphans = new Set(
      (await this.store.allRows('account'))
        .map((a) => a.spaceId)
        .filter((id) => !known.has(id)),
    );
    for (const receipt of await this.store.allRows('receipt')) {
      if (!held.has(receipt.spaceId)) orphans.add(receipt.spaceId);
    }
    for (const id of orphans) await this.purgeSpace(id);
  }

  // an event's scope is read while a space that links it is this identity's: once the heads stop naming it, its rows go.
  // A scope this round's own push gave birth to is not in the heads read at its start, so absence is asked twice
  private async purgeOrphanScopes(serverSpaces: readonly string[]): Promise<void> {
    const named = new Set(serverSpaces);
    const queued = new Set(await this.store.outboxSpaceIds());
    const candidates = (await heldScopeIds(this.store)).filter((id) => !named.has(id) && !queued.has(id));
    if (candidates.length === 0) return;
    let again: ReadonlySet<string>;
    try {
      again = this.listedLater ?? new Set((await this.backend.heads()).map((h) => h.spaceId));
    } catch {
      return; // the next round asks again
    }
    const stillQueued = new Set(await this.store.outboxSpaceIds());
    for (const id of candidates) if (!again.has(id) && !stillQueued.has(id)) await this.purgeSpace(id);
  }

  /** membership revoked (403) or explicitly left: remove all local data of the space */
  async purgeSpace(spaceId: string): Promise<void> {
    await purgeSpaceData(this.store, spaceId);
  }
}
