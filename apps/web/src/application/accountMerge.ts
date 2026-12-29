import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { isShownRow, partyTypeOf } from '@/db/joined';
import type { AccountLinkRow, AccountRow, SpaceRow, TransactionRow } from '@/db/types';
import { accountLinkId } from '@/domain/feedIds';
import { BAND_ACCOUNTS_SET } from '@/domain/balanceBand';
import { GOAL_POOL_SET } from '@/domain/goals';
import { ACCOUNTS_SET, ALL_EXPENSES_SET } from '@/domain/graphs';
import { PLAN_POOL_SET } from '@/domain/planning';
import { CARD_MATCH_DAYS, isIngCardRow, matchRows } from '@/domain/rowMatch';
import type { RowPair } from '@/domain/rowMatch';
import { SPEND_ACCOUNTS_SET } from '@/domain/safeToSpend';
import { movedTicks, movedWords } from '@/domain/tickSet';
import { AttachRefused, attachAccount } from '@/features/accounts/feedGateway';
import { cursorKey } from '@/sync/drain';
import { moveServerAttachment, reconcileSpaceLinks } from './accountAttach';
import { repointAccountReferences } from './accountRelease';
import { logActivity } from './activity';
import { moveUnmatchedRows, sendAfterMerge } from './mergedRows';
import { moveGraphTicks } from './graphs';
import { deleteReplacedRows, replacePairs, takeApart } from './rowReplace';
import type { OldDataRemoved } from './rowReplace';

// "Merge into…": two accounts that are one real account become one. The account going away is folded into the one that
// stays (its rows read as the staying account's wherever a space shows that one); from the cut-over day its rows the
// staying source also has are replaced by them, each space's work carried over. Nothing is deleted until a person asks

/** q1: what feeds an account, strongest first — a live open-banking consent, munni's connector, a connection that
 *  ended, a statement file, a hand-kept account */
export const SOURCE_ORDER = ['openBanking', 'connector', 'ended', 'file', 'manual'] as const;
export type SourceKind = (typeof SOURCE_ORDER)[number];

export interface MergeSide {
  account: AccountRow;
  kind: SourceKind;
  /** the spaces that show the account */
  spaces: number;
}

/** q1 ranks the sources; between two alike, the account the spaces already use stays */
export function stayingSide(a: MergeSide, b: MergeSide): MergeSide {
  const byKind = SOURCE_ORDER.indexOf(a.kind) - SOURCE_ORDER.indexOf(b.kind);
  if (byKind !== 0) return byKind < 0 ? a : b;
  if (a.spaces !== b.spaces) return a.spaces > b.spaces ? a : b;
  return a.account.id.localeCompare(b.account.id) <= 0 ? a : b;
}

const DAY_MS = 86_400_000;
const shiftDate = (date: string, days: number): string => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const byDate = (a: TransactionRow, b: TransactionRow): number => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

/** the rows an account shows, oldest first */
export async function accountRows(store: StorageBackend, account: Pick<AccountRow, 'id' | 'spaceId'>): Promise<TransactionRow[]> {
  return (await store.bySpace('transaction', account.spaceId)).filter((row) => isShownRow(row) && row.accountId === account.id).sort(byDate);
}

export interface DateRange {
  from: string;
  to: string;
}

const rangeOf = (rows: readonly TransactionRow[]): DateRange | null => (rows.length > 0 ? { from: rows[0].date, to: rows.at(-1)!.date } : null);

function overlapOf(a: DateRange | null, b: DateRange | null): DateRange | null {
  if (!a || !b) return null;
  const from = a.from > b.from ? a.from : b.from;
  const to = a.to < b.to ? a.to : b.to;
  return from <= to ? { from, to } : null;
}

export type MergePair = RowPair<TransactionRow, TransactionRow>;

export interface MergePlan {
  old: AccountRow;
  stay: AccountRow;
  /** the days both accounts have rows */
  overlap: DateRange | null;
  /** the cut-over offered: the staying account's first row */
  proposed: string | null;
  /** the cut-over this plan uses */
  from: string | null;
  replaceOverlap: boolean;
  /** the old account's row, then the staying account's record of the same payment: the first is replaced */
  pairs: MergePair[];
  /** the old account's rows inside the overlap the staying source does not have: they stay */
  onlyOld: TransactionRow[];
  /** the staying account's rows inside the overlap the old one does not have */
  onlyStay: TransactionRow[];
  /** payments both accounts hold before the cut-over: left as they are, they show twice */
  twiceBefore: number;
}

interface Sides {
  old: AccountRow;
  stay: AccountRow;
  oldRows: TransactionRow[];
  stayRows: TransactionRow[];
}

function pairUp(sides: Sides, oldRows: readonly TransactionRow[], stayRows: readonly TransactionRow[]) {
  const accounts = new Map([[sides.old.id, sides.old], [sides.stay.id, sides.stay]]);
  return matchRows(oldRows, stayRows, { wide: (row) => isIngCardRow(row, accounts.get(row.accountId)) });
}

// a statement's first and last day may be partial: only the days strictly inside the overlap tell a row is missing
const inside = (overlap: DateRange | null) => (row: TransactionRow) => !!overlap && row.date > overlap.from && row.date < overlap.to;

function twiceBeforeOf(sides: Sides, overlap: DateRange | null, from: string): number {
  if (!overlap || from <= overlap.from) return 0;
  const before = (row: TransactionRow) => row.date >= overlap.from && row.date < from;
  return pairUp(sides, sides.oldRows.filter(before), sides.stayRows.filter(before)).pairs.length;
}

function planOf(sides: Sides, cut: string | null, replaceOverlap: boolean): MergePlan {
  const overlap = overlapOf(rangeOf(sides.oldRows), rangeOf(sides.stayRows));
  const proposed = sides.stayRows[0]?.date ?? null;
  const from = cut ?? proposed;
  const base: MergePlan = { old: sides.old, stay: sides.stay, overlap, proposed, from, replaceOverlap, pairs: [], onlyOld: [], onlyStay: [], twiceBefore: 0 };
  if (!from) return base;
  const start = replaceOverlap && overlap && overlap.from < from ? overlap.from : from;
  // a payment dated on either side of the day still pairs: the staying source's rows a little earlier are looked at too
  const reach = shiftDate(start, -CARD_MATCH_DAYS);
  const { pairs, leftOnly, rightOnly } = pairUp(
    sides,
    sides.oldRows.filter((row) => row.date >= start),
    sides.stayRows.filter((row) => row.date >= reach),
  );
  const within = inside(overlap);
  return {
    ...base,
    pairs,
    onlyOld: leftOnly.filter(within),
    onlyStay: rightOnly.filter((row) => row.date >= start && within(row)),
    twiceBefore: replaceOverlap ? 0 : twiceBeforeOf(sides, overlap, from),
  };
}

async function sidesOf(store: StorageBackend, oldId: string, stayId: string): Promise<Sides | null> {
  const old = await store.get('account', oldId);
  const stay = await store.get('account', stayId);
  if (old?.deleted !== 0 || stay?.deleted !== 0 || old.id === stay.id) return null;
  return { old, stay, oldRows: await accountRows(store, old), stayRows: await accountRows(store, stay) };
}

/** what a merge of `oldId` into `stayId` would do; `from` absent takes the proposed cut-over */
export async function planMerge(
  store: StorageBackend,
  oldId: string,
  stayId: string,
  { from, replaceOverlap = false }: { from?: string | null; replaceOverlap?: boolean } = {},
): Promise<MergePlan | null> {
  const sides = await sidesOf(store, oldId, stayId);
  return sides ? planOf(sides, from ?? null, replaceOverlap) : null;
}

export interface Overlap {
  pairs: number;
  onlyHere: number;
  onlyThere: number;
  overlap: DateRange | null;
}

/** how well two accounts overlap, over every day both have rows: the figure the pick shows before anything is chosen */
export async function overlapOfAccounts(store: StorageBackend, hereId: string, thereId: string): Promise<Overlap | null> {
  const sides = await sidesOf(store, hereId, thereId);
  if (!sides) return null;
  const overlap = overlapOf(rangeOf(sides.oldRows), rangeOf(sides.stayRows));
  if (!overlap) return { pairs: 0, onlyHere: 0, onlyThere: 0, overlap: null };
  const plan = planOf(sides, overlap.from, true);
  return { pairs: plan.pairs.length, onlyHere: plan.onlyOld.length, onlyThere: plan.onlyStay.length, overlap };
}

async function writableSpaces(store: StorageBackend, repo: Repo): Promise<SpaceRow[]> {
  return (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind && repo.canWrite(s.id));
}

async function liveLinks(store: StorageBackend, spaceId: string): Promise<AccountLinkRow[]> {
  return (await store.bySpace('accountLink', spaceId)).filter((link) => link.deleted === 0);
}

interface Move {
  link: AccountLinkRow;
  /** the staying account lives in the same feed: the space's one link of that feed changes account */
  sameFeed: boolean;
  /** the space shows the staying account already */
  shows: boolean;
}

async function movesOf(store: StorageBackend, spaces: readonly SpaceRow[], old: AccountRow, stay: AccountRow): Promise<Move[]> {
  const moves: Move[] = [];
  for (const space of spaces) {
    const links = await liveLinks(store, space.id);
    const link = links.find((one) => one.accountId === old.id);
    if (link) moves.push({ link, sameFeed: link.feedSpaceId === stay.spaceId, shows: links.some((one) => one.accountId === stay.id) });
  }
  return moves;
}

const historyFromOf = (link: AccountLinkRow, space: SpaceRow | undefined): string | undefined => link.historyFrom || space?.historyStartDate;

// the server's half of the merges this device made, kept on the device until the server took each space's attachment:
// a connection lost half-way leaves a record of what is still to move; a step done leaves the record
const SERVER_STEPS_KEY = 'mergeServerSteps';

/** waiting: asked again after a gap; failed: the server's answer will not change by asking, or it stayed out of reach
 *  too long — never asked again until a person says so */
export type MergeStepState = 'waiting' | 'failed';
export type MergeFailure = 'refused' | 'tooLong';

interface ServerStep extends Move {
  stayId: string;
  /** absent on a step recorded before steps had a state: waiting */
  state?: MergeStepState;
  why?: MergeFailure;
  tries?: number;
  firstTryAt?: number;
  lastTryAt?: number;
}

export const RETRY_FIRST_GAP_MS = 60_000;
const RETRY_MAX_GAP_MS = 12 * 3_600_000;
/** out of reach on this many tries AND for this many days since the first: the step stops and the person is told */
export const GIVE_UP_TRIES = 12;
export const GIVE_UP_DAYS = 14;

const retryGapMs = (tries: number): number => Math.min(RETRY_FIRST_GAP_MS * 2 ** Math.max(0, tries - 1), RETRY_MAX_GAP_MS);

const isDue = (step: ServerStep, now: number): boolean => !step.lastTryAt || now - step.lastTryAt >= retryGapMs(step.tries ?? 0);

// an answer about the request itself (not allowed, gone, moved otherwise) stays the same however often it is asked;
// a 401 is a session being renewed, a 426 an app about to update, a 408/429/5xx a server that will answer later
const LASTING_REFUSALS: ReadonlySet<number> = new Set([400, 403, 404, 409, 410, 422]);

const NOT_ALLOWED = 403;

// a space made on this device is nobody's on the server until its first round there: "not allowed" then means "not yet"
const isLastingRefusal = (error: unknown, spaceKnown: boolean): boolean =>
  error instanceof AttachRefused && LASTING_REFUSALS.has(error.status) && (spaceKnown || error.status !== NOT_ALLOWED);

/** the server answered a pull of the space before: it holds the space, and this person in it */
const serverKnows = async (store: StorageBackend, spaceId: string): Promise<boolean> =>
  (((await store.metaGet(cursorKey(spaceId)))?.value as number | undefined) ?? 0) > 0;

const sameStep = (a: ServerStep, b: ServerStep): boolean => a.link.id === b.link.id && a.stayId === b.stayId;

async function serverSteps(store: StorageBackend): Promise<ServerStep[]> {
  return ((await store.metaGet(SERVER_STEPS_KEY))?.value as ServerStep[] | undefined) ?? [];
}

async function writeSteps(store: StorageBackend, steps: readonly ServerStep[]): Promise<void> {
  if (steps.length > 0) await store.metaPut(SERVER_STEPS_KEY, steps);
  else await store.metaDelete(SERVER_STEPS_KEY);
}

async function addServerSteps(store: StorageBackend, steps: readonly ServerStep[]): Promise<void> {
  if (steps.length === 0) return;
  const kept = (await serverSteps(store)).filter((step) => !steps.some((one) => sameStep(one, step)));
  await writeSteps(store, [...kept, ...steps]);
}

/** one step's record replaced (or dropped with `null`); a merge made meanwhile keeps its own steps */
async function rewriteStep(store: StorageBackend, step: ServerStep, next: ServerStep | null): Promise<void> {
  await store.transact(['meta'], async (tx) => {
    const others = (await serverSteps(tx)).filter((one) => !sameStep(one, step));
    await writeSteps(tx, next ? [...others, next] : others);
  });
}

async function moveOnServer(store: StorageBackend, { link, sameFeed, stayId }: ServerStep): Promise<void> {
  const stay = await store.get('account', stayId);
  if (!stay) return;
  if (sameFeed) await moveServerAttachment(store, link, stay.id);
  else await attachAccount(link.spaceId, stay.spaceId, stay.id, historyFromOf(link, await store.get('space', link.spaceId)), partyTypeOf(stay) ?? link.type);
}

function afterFailedTry(step: ServerStep, error: unknown, now: number, spaceKnown: boolean): ServerStep {
  const tries = (step.tries ?? 0) + 1;
  const firstTryAt = step.firstTryAt ?? now;
  const tried = { ...step, tries, firstTryAt, lastTryAt: now };
  if (isLastingRefusal(error, spaceKnown)) return { ...tried, state: 'failed', why: 'refused' };
  if (tries >= GIVE_UP_TRIES && now - firstTryAt >= GIVE_UP_DAYS * DAY_MS) return { ...tried, state: 'failed', why: 'tooLong' };
  return { ...tried, state: 'waiting' };
}

async function tellStep(store: StorageBackend, repo: Repo, step: ServerStep, kind: 'accountMergeUnfinished' | 'accountMergeLeft'): Promise<void> {
  const old = await store.get('account', step.link.accountId);
  const stay = await store.get('account', step.stayId);
  await logActivity(store, repo, step.link.spaceId, kind, old?.name, { detail2: stay?.name });
}

/** one try of one step: done leaves the record, anything else is written back with its tries and state */
async function tryStep(store: StorageBackend, repo: Repo, step: ServerStep, now: number): Promise<ServerStep | null> {
  try {
    await moveOnServer(store, step);
  } catch (error) {
    const next = afterFailedTry(step, error, now, await serverKnows(store, step.link.spaceId));
    await rewriteStep(store, step, next);
    if (next.state === 'failed') void tellStep(store, repo, next, 'accountMergeUnfinished');
    return next;
  }
  await rewriteStep(store, step, null);
  return null;
}

interface RunOptions {
  now: number;
  /** a person asked: a failed step and one inside its gap are tried too, its count of tries starting over */
  only?: (step: ServerStep) => boolean;
}

const pickedUp = (step: ServerStep, { now, only }: RunOptions): boolean => (only ? only(step) : step.state !== 'failed' && isDue(step, now));

/** the server takes the attachments merges left it, each space on its own; the steps still unfinished come back */
async function runServerStepsNow(store: StorageBackend, repo: Repo, options: RunOptions): Promise<ServerStep[]> {
  const open: ServerStep[] = [];
  for (const recorded of await serverSteps(store)) {
    if (!pickedUp(recorded, options)) {
      open.push(recorded);
      continue;
    }
    const step = options.only ? { ...recorded, state: 'waiting' as const, why: undefined, tries: 0, firstTryAt: undefined, lastTryAt: undefined } : recorded;
    const left = await tryStep(store, repo, step, options.now);
    if (left) open.push(left);
  }
  return open;
}

// a start, a returning connection and a merge can each ask at once: one run at a time per store, never two tries side by side
const runs = new WeakMap<StorageBackend, Promise<unknown>>();

function runServerSteps(store: StorageBackend, repo: Repo, options: RunOptions): Promise<ServerStep[]> {
  const run = (runs.get(store) ?? Promise.resolve()).catch(() => undefined).then(() => runServerStepsNow(store, repo, options));
  runs.set(store, run);
  return run;
}

/** finishes what merges left the server to do, the steps whose gap has passed; the number still unfinished */
export async function finishMergesOnServer(store: StorageBackend, repo: Repo, { now = Date.now() }: { now?: number } = {}): Promise<number> {
  return (await runServerSteps(store, repo, { now })).length;
}

/** "Try again now": every unfinished step of the merged account asked at once; the number still unfinished */
export async function retryMergesNow(store: StorageBackend, repo: Repo, oldAccountId: string): Promise<number> {
  const open = await runServerSteps(store, repo, { now: Date.now(), only: (step) => step.link.accountId === oldAccountId });
  return open.filter((step) => step.link.accountId === oldAccountId).length;
}

/** the spaces whose attachment the server still has on the account merged away: mirroring it back would undo the merge */
export async function spacesAwaitingMerge(store: StorageBackend): Promise<string[]> {
  return [...new Set((await serverSteps(store)).map((step) => step.link.spaceId))];
}

export interface UnfinishedMerge {
  spaceId: string;
  oldId: string;
  stayId: string;
  state: MergeStepState;
  why?: MergeFailure;
  tries: number;
  firstTryAt?: number;
  lastTryAt?: number;
}

/** what the person is shown: each space a merge is not finished in yet, and whether munni still tries */
export async function unfinishedMerges(store: StorageBackend): Promise<UnfinishedMerge[]> {
  return (await serverSteps(store)).map((step) => ({
    spaceId: step.link.spaceId,
    oldId: step.link.accountId,
    stayId: step.stayId,
    state: step.state ?? 'waiting',
    ...(step.why ? { why: step.why } : {}),
    tries: step.tries ?? 0,
    ...(step.firstTryAt ? { firstTryAt: step.firstTryAt } : {}),
    ...(step.lastTryAt ? { lastTryAt: step.lastTryAt } : {}),
  }));
}

/** the start's mirror of the server's links, after the merges' steps: a space a merge is unfinished in keeps the merge */
export async function finishMergesThenMirror(store: StorageBackend, repo: Repo, spaceIds: readonly string[]): Promise<void> {
  await finishMergesOnServer(store, repo);
  const unfinished = new Set(await spacesAwaitingMerge(store));
  for (const spaceId of spaceIds) {
    if (!unfinished.has(spaceId)) await reconcileSpaceLinks(store, repo, spaceId).catch(() => undefined);
  }
}

// the mirror never takes a space back from the account a merge folded into, so the space's link goes back by hand; once
// it shows the old account again, every device's mirror leaves it there
async function showOldAgain(store: StorageBackend, repo: Repo, step: ServerStep): Promise<void> {
  const link = await store.get('accountLink', step.link.id);
  if (link?.deleted === 0 && link.accountId === step.stayId) await repo.upsert('accountLink', link.spaceId, link.id, { accountId: step.link.accountId });
}

/** "Leave it as it is elsewhere": the merged account's unfinished spaces stop waiting and show what the server holds */
export async function leaveMergeAsOthersHaveIt(store: StorageBackend, repo: Repo, oldAccountId: string): Promise<void> {
  const mine = (await serverSteps(store)).filter((step) => step.link.accountId === oldAccountId);
  for (const step of mine) {
    await rewriteStep(store, step, null);
    if (step.sameFeed) await showOldAgain(store, repo, step);
    void tellStep(store, repo, step, 'accountMergeLeft');
  }
  for (const spaceId of new Set(mine.map((step) => step.link.spaceId))) await reconcileSpaceLinks(store, repo, spaceId).catch(() => undefined);
}

/** a connection that returns asks the waiting steps again (each still inside its gap stays waiting) */
export function watchMergeRetries(store: StorageBackend, repo: Repo): () => void {
  const online = () => void finishMergesOnServer(store, repo).catch(() => undefined);
  globalThis.addEventListener('online', online);
  return () => globalThis.removeEventListener('online', online);
}

// the old account's own link from another feed stays: it is what lets the space's members read the history
async function moveMirrors(store: StorageBackend, repo: Repo, moves: readonly Move[], stay: AccountRow): Promise<void> {
  for (const { link, sameFeed, shows } of moves) {
    if (sameFeed) {
      await repo.upsert('accountLink', link.spaceId, link.id, { accountId: stay.id });
      continue;
    }
    if (shows) continue;
    const type = partyTypeOf(stay) ?? link.type;
    const historyFrom = historyFromOf(link, await store.get('space', link.spaceId));
    await repo.upsert('accountLink', link.spaceId, accountLinkId(link.spaceId, stay.spaceId), {
      feedSpaceId: stay.spaceId,
      accountId: stay.id,
      archived: 0,
      ...(historyFrom ? { historyFrom } : {}),
      ...(type ? { type } : {}),
    });
  }
}

/** the space's picks that follow a rule until a person picks */
const RULED_PICKS: readonly string[] = [GOAL_POOL_SET, PLAN_POOL_SET, SPEND_ACCOUNTS_SET];

/** the space's own picks of accounts (the balance band, the pools, safe to spend, "All expenses") name the staying account */
function settingsNaming(space: SpaceRow, from: string, to: string): Partial<SpaceRow> {
  const moves = new Map([[from, to]]);
  const fields: Record<string, unknown> = { ...movedTicks(space, ALL_EXPENSES_SET, moves), ...movedTicks(space, BAND_ACCOUNTS_SET, moves) };
  for (const set of RULED_PICKS) Object.assign(fields, movedWords(space, set, moves));
  return fields as Partial<SpaceRow>;
}

/** everything in a space that named the old account names the staying one */
async function repointSpace(store: StorageBackend, repo: Repo, space: SpaceRow, from: string, to: string): Promise<void> {
  await repointAccountReferences(store, repo, space.id, from, to);
  const settings = settingsNaming(space, from, to);
  if (Object.keys(settings).length > 0) await repo.upsert('space', space.id, space.id, settings);
  await moveGraphTicks(store, repo, space.id, ACCOUNTS_SET, new Map([[from, to]]));
  for (const holding of await store.bySpace('holding', space.id)) {
    if (holding.deleted === 0 && holding.accountId === from) await repo.upsert('holding', space.id, holding.id, { accountId: to });
  }
}

export interface MergeRequest {
  oldAccountId: string;
  stayAccountId: string;
  /** the cut-over day; absent takes the proposed one */
  from?: string | null;
  replaceOverlap?: boolean;
}

export interface MergeOutcome {
  /** the old account's rows now hidden behind the staying account's record of them */
  replaced: number;
  /** old rows inside the overlap without a twin: they stay */
  kept: number;
  /** of those, marked "not confirmed by the bank" */
  unconfirmed: number;
  /** spaces that now show the staying account in the old one's place */
  spaces: number;
  /** of those, the spaces whose attachment the server has not taken yet: munni asks again by itself */
  serverWaiting: number;
  /** of those, the spaces the server will not take it for: the person is told and decides */
  serverFailed: number;
}

/** the spaces the merge shows in: those that showed the old account, and those that read it in the staying one's feed */
async function spacesShowing(store: StorageBackend, spaces: readonly SpaceRow[], old: AccountRow, stay: AccountRow): Promise<string[]> {
  const out: string[] = [];
  for (const space of spaces) {
    const links = await liveLinks(store, space.id);
    if (links.some((link) => link.accountId === old.id || (link.accountId === stay.id && link.feedSpaceId === old.spaceId))) out.push(space.id);
  }
  return out;
}

async function markUnconfirmed(repo: Repo, rows: readonly TransactionRow[]): Promise<number> {
  let marked = 0;
  for (const row of rows) {
    if (!repo.canWrite(row.spaceId) || row.unconfirmed === 1) continue;
    await repo.upsert('transaction', row.spaceId, row.id, { unconfirmed: 1 });
    marked += 1;
  }
  return marked;
}

/** everything on this device that names the old account names the staying one: run inside one atomic set */
async function foldLocally(store: StorageBackend, repo: Repo, plan: MergePlan, moves: readonly Move[]): Promise<{ replaced: number; unconfirmed: number }> {
  const { old, stay } = plan;
  await moveMirrors(store, repo, moves, stay);
  await repo.upsert('account', old.spaceId, old.id, { mergedInto: stay.id, mergedFrom: plan.from ?? (null as never) });
  const replaced = await replacePairs(store, repo, plan.pairs.map(({ left, right }) => ({ left, right })));
  const unconfirmed = plan.replaceOverlap ? await markUnconfirmed(repo, plan.onlyOld) : 0;
  // before the references: an entry that already waits on the staying account is found there by its payment
  await moveUnmatchedRows(store, repo, old, stay);
  for (const space of await writableSpaces(store, repo)) await repointSpace(store, repo, space, old.id, stay.id);
  return { replaced: replaced.replaced.length, unconfirmed };
}

/** "Merge into…": the old account folds into the staying one, everywhere this identity may write, as one set that
 *  lands whole or not at all. `syncing`: an identity whose spaces the server attaches accounts to — the server's part
 *  is recorded with the set and follows it; what the server could not take yet waits for the next start */
export async function applyAccountMerge(store: StorageBackend, repo: Repo, request: MergeRequest, { syncing = false }: { syncing?: boolean } = {}): Promise<MergeOutcome> {
  const plan = await planMerge(store, request.oldAccountId, request.stayAccountId, { from: request.from, replaceOverlap: request.replaceOverlap });
  if (!plan) throw new Error('nothing to merge');
  const { old, stay } = plan;
  const spaces = await writableSpaces(store, repo);
  const moves = await movesOf(store, spaces, old, stay);
  const showing = await spacesShowing(store, spaces, old, stay);
  const steps = moves.filter((move) => move.sameFeed || !move.shows).map((move) => ({ ...move, stayId: stay.id }));
  const { replaced, unconfirmed } = await repo.atomic(async (tx) => {
    const folded = await foldLocally(tx.store, tx, plan, moves);
    if (syncing) await addServerSteps(tx.store, steps);
    return folded;
  });
  for (const spaceId of showing) void logActivity(store, repo, spaceId, 'accountMerge', old.name, { detail2: stay.name });
  const open = syncing ? await runServerSteps(store, repo, { now: Date.now() }) : [];
  const ours = open.filter((step) => steps.some((one) => sameStep(one, step)));
  const serverFailed = ours.filter((step) => step.state === 'failed').length;
  return { replaced, kept: plan.onlyOld.length, unconfirmed, spaces: moves.length, serverWaiting: ours.length - serverFailed, serverFailed };
}

export interface ReplacedPair {
  old: TransactionRow;
  stay: TransactionRow | undefined;
}

/** the merge's pairs as they stand: each old row hidden behind the staying account's record of it */
export async function replacedPairs(store: StorageBackend, oldAccount: Pick<AccountRow, 'id' | 'spaceId'>): Promise<ReplacedPair[]> {
  const rows = (await store.bySpace('transaction', oldAccount.spaceId)).filter((row) => row.deleted === 0 && row.accountId === oldAccount.id && !!row.replacedBy);
  rows.sort(byDate);
  const out: ReplacedPair[] = [];
  for (const old of rows) out.push({ old, stay: await store.get('transaction', old.replacedBy!) });
  return out;
}

/** one pair apart: the old row shows again and each space's work on it goes back */
export async function takePairApart(store: StorageBackend, repo: Repo, oldRowId: string): Promise<boolean> {
  const twin = (await store.get('transaction', oldRowId))?.replacedBy;
  return repo.together(async (set) => {
    if (!twin || !(await takeApart(set.store, set, oldRowId))) return false;
    await sendAfterMerge(set.store, set, oldRowId, twin);
    return true;
  });
}

/** "Delete the old data": the old account's hidden copies go for good (never one another space still holds work on) */
export async function deleteOldData(store: StorageBackend, repo: Repo, oldAccount: AccountRow): Promise<OldDataRemoved> {
  const result = await deleteReplacedRows(store, repo, oldAccount.id);
  if (result.removed > 0) {
    const stay = oldAccount.mergedInto ? await store.get('account', oldAccount.mergedInto) : undefined;
    const spaces = stay ? await spacesShowing(store, await writableSpaces(store, repo), oldAccount, stay) : [];
    for (const spaceId of spaces) void logActivity(store, repo, spaceId, 'oldDataDeleted', oldAccount.name, { detail2: String(result.removed) });
  }
  return result;
}
