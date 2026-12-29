import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { ReceiptRow } from '@/db/types';
import { minorOfMajor } from '@/domain/currency';
import { dueLines } from '@/domain/receiptLineCats';
import { logActivity } from './activity';
import { appendNotification } from './notifications';
import { CALL_LINES, askOne, dueNow, pauseUntil } from './receiptCategorise';
import type { AskLines, PassOptions } from './receiptCategorise';

// Every due receipt read in one go, at the person's word: what was agreed is kept on this device and worked off one
// receipt after the other while munni is open. It never asks for more than was agreed, and waits where the server says
// that the person's day or everybody's month is used up

/** what the person may still have read, as the server counts it; null: no limit */
export interface Allowance {
  dayLeft: number | null;
  dayBack: string;
  monthLeft: number | null;
  monthBack: string;
  /** what one read costs at most, in the currency the reader is paid in; null: nobody can tell */
  cost: { currency: string; perRead: number } | null;
}

/** the receipts with lines to ask, in the order they are asked, each with the reads it takes */
export interface RunPlan {
  receipts: { id: string; reads: number }[];
  /** at most: a receipt whose products munni knows costs none */
  reads: number;
}

export interface RunOutlook {
  receipts: number;
  reads: number;
  /** reads the person has left; null: no limit */
  left: number | null;
  /** whose limit it is */
  by: 'day' | 'month';
  /** receipts that can be read now, and those that wait for reading to be back */
  now: number;
  later: number;
  back: string;
  /** all of it, in minor units */
  cost: { currency: string; cents: number } | null;
}

export type RunWait = 'limited' | 'capped' | 'connection' | 'unavailable';

interface RunEntry {
  id: string;
  /** the last line asked of a receipt too long for one call; -1: none yet */
  after: number;
  /** times it could not be asked */
  tries: number;
  answered: boolean;
}

export interface ReceiptRun {
  id: string;
  /** the space whose history tells of it: the one it was started in */
  spaceId: string;
  total: number;
  /** reads the person agreed to that are not spent yet */
  reads: number;
  left: RunEntry[];
  /** receipts that got an answer */
  answered: number;
  wait: { why: RunWait; until: string | null } | null;
  /** times in a row the reader had nothing to give */
  misses: number;
}

const RUN_META = 'receiptCats.run';
/** how long the run leaves a reader that gave nothing; the last holds for every time after */
export const UNAVAILABLE_WAITS: readonly number[] = [10 * 60 * 1000, 60 * 60 * 1000];
/** a receipt that cannot be asked is let go after this many tries */
export const ENTRY_TRIES = 3;

export function planRun(repo: Repo, receipts: readonly ReceiptRow[], options: PassOptions): RunPlan {
  const due = dueNow(repo, receipts, options).map(({ receipt, lines }) => ({ id: receipt.id, reads: Math.ceil(lines.length / CALL_LINES) }));
  return { receipts: due, reads: due.reduce((sum, entry) => sum + entry.reads, 0) };
}

function costOf(reads: number, cost: Allowance['cost']): RunOutlook['cost'] {
  if (!cost) return null;
  // an estimate from above is never rounded down to nothing
  return { currency: cost.currency, cents: Math.max(1, minorOfMajor(cost.perRead * reads, cost.currency)) };
}

export function outlookOf(plan: RunPlan, allowance: Allowance): RunOutlook {
  const { dayLeft, monthLeft } = allowance;
  const by = monthLeft !== null && (dayLeft === null || monthLeft < dayLeft) ? 'month' : 'day';
  const left = by === 'month' ? monthLeft : dayLeft;
  let room = left ?? Number.POSITIVE_INFINITY;
  let now = 0;
  for (const { reads } of plan.receipts) {
    if (reads > room) break;
    room -= reads;
    now += 1;
  }
  return {
    receipts: plan.receipts.length,
    reads: plan.reads,
    left,
    by,
    now,
    later: plan.receipts.length - now,
    back: by === 'month' ? allowance.monthBack : allowance.dayBack,
    cost: costOf(plan.reads, allowance.cost),
  };
}

export async function readRun(store: Pick<StorageBackend, 'metaGet'>): Promise<ReceiptRun | null> {
  return ((await store.metaGet(RUN_META))?.value as ReceiptRun | undefined) ?? null;
}

/** false: one is running already, and it goes on as it was agreed */
export async function startRun(store: StorageBackend, plan: RunPlan, spaceId: string): Promise<boolean> {
  if (plan.receipts.length === 0) return false;
  let started = false;
  await store.transact(['meta'], async (tx) => {
    if (await readRun(tx)) return;
    const left = plan.receipts.map(({ id }) => ({ id, after: -1, tries: 0, answered: false }));
    const run: ReceiptRun = { id: crypto.randomUUID(), spaceId, total: left.length, reads: plan.reads, left, answered: 0, wait: null, misses: 0 };
    await tx.metaPut(RUN_META, run);
    started = true;
  });
  return started;
}

/** the run as this one step leaves it; null: it was stopped, or another one took its place */
async function change(store: StorageBackend, id: string, next: (run: ReceiptRun) => ReceiptRun | null): Promise<ReceiptRun | null> {
  let kept: ReceiptRun | null = null;
  await store.transact(['meta'], async (tx) => {
    const run = await readRun(tx);
    if (run?.id !== id) return;
    kept = next(run);
    if (kept) await tx.metaPut(RUN_META, kept);
  });
  return kept;
}

/** takes the run away; the one that took it tells of it, so it is told once */
async function take(store: StorageBackend, id: string): Promise<ReceiptRun | null> {
  let taken: ReceiptRun | null = null;
  await store.transact(['meta'], async (tx) => {
    const run = await readRun(tx);
    if (run?.id !== id) return;
    await tx.metaDelete(RUN_META);
    taken = run;
  });
  return taken;
}

async function noteHistory(store: StorageBackend, repo: Repo, run: ReceiptRun): Promise<void> {
  if (run.answered > 0 && repo.canWrite(run.spaceId)) await logActivity(store, repo, run.spaceId, 'receiptsRead', String(run.answered));
}

/** ends the run where it stands: what has an answer keeps it, and a read that is under way still lands on its receipt */
export async function stopRun(store: StorageBackend, repo: Repo): Promise<void> {
  const run = await readRun(store);
  const taken = run && (await take(store, run.id));
  if (taken) await noteHistory(store, repo, taken);
}

async function finish(store: StorageBackend, repo: Repo, id: string): Promise<void> {
  const run = await take(store, id);
  if (!run) return;
  await appendNotification(store, 'receiptsRead', { n: String(run.answered), total: String(run.total) }, run.id);
  await noteHistory(store, repo, run);
}

export interface RunEnv {
  store: StorageBackend;
  repo: Repo;
  ask: AskLines;
  options: PassOptions;
  /** false once whoever drives the run is gone: it ends after the read under way */
  live: () => boolean;
}

/** what asking one receipt came to; \`gone\`: it is done with */
interface Step {
  gone: boolean;
  entry: RunEntry;
  spent: boolean;
  wait: ReceiptRun['wait'];
  missed?: boolean;
}

const again = (entry: RunEntry): Pick<Step, 'entry' | 'gone'> => ({ entry: { ...entry, tries: entry.tries + 1 }, gone: entry.tries + 1 >= ENTRY_TRIES });

function pauseAfter(misses: number): ReceiptRun['wait'] {
  const wait = UNAVAILABLE_WAITS[Math.min(misses, UNAVAILABLE_WAITS.length - 1)];
  return { why: 'unavailable', until: new Date(Date.now() + wait).toISOString() };
}

async function askEntry({ store, repo, ask, options }: RunEnv, entry: RunEntry, misses: number): Promise<Step> {
  const receipt = await store.get('receipt', entry.id);
  const none: Step = { gone: true, entry, spent: false, wait: null };
  if (receipt?.deleted !== 0 || !repo.canWrite(receipt.spaceId)) return none;
  // each line is asked once in a run: one that failed is due again, and would be asked until its tries are up
  const lines = dueLines(receipt, { version: options.version, now: Date.now(), auto: false, offered: options.offered }).filter((line) => line > entry.after);
  if (lines.length === 0) return none;

  const { reply, answered } = await askOne(store, repo, ask, { receipt, lines, ai: true }, options.version);
  if (!reply) return { gone: false, entry, spent: false, wait: { why: 'connection', until: null } };
  if (reply === 'missing') return { ...again(entry), spent: false, wait: null };
  const told = { ...entry, answered: entry.answered || answered };
  if (reply.state === 'limited' || reply.state === 'capped') {
    if (reply.until) await pauseUntil(store, reply.until);
    return { gone: false, entry: told, spent: false, wait: { why: reply.state, until: reply.until } };
  }
  if (reply.state === 'unavailable') {
    // a read that was paid for is not asked twice; one that was not is, a few times
    return { ...(reply.spent ? { entry: told, gone: true } : again(told)), spent: reply.spent, wait: pauseAfter(misses), missed: true };
  }
  return { gone: lines.length <= CALL_LINES, entry: { ...told, after: lines[Math.min(lines.length, CALL_LINES) - 1] }, spent: reply.spent, wait: null };
}

function withStep(run: ReceiptRun, step: Step): ReceiptRun {
  const others = run.left.filter((entry) => entry.id !== step.entry.id);
  // one the reader had nothing for goes behind the others
  const left = step.missed ? [...others, step.entry] : run.left.map((entry) => (entry.id === step.entry.id ? step.entry : entry));
  return {
    ...run,
    left: step.gone ? others : left,
    answered: run.answered + Number(step.gone && step.entry.answered),
    reads: run.reads - Number(step.spent),
    wait: step.wait,
    misses: step.missed ? run.misses + 1 : 0,
  };
}

/** goes on with the run until it is done, has to wait, or is stopped */
async function workOff(env: RunEnv): Promise<void> {
  const { store, repo } = env;
  const missing = new Set<string>();
  const started = await readRun(store);
  let run = started && (await change(store, started.id, (now) => ({ ...now, wait: null })));
  while (run && env.live()) {
    if (run.left.length === 0 || run.reads <= 0) return finish(store, repo, run.id);
    const entry = run.left.find(({ id }) => !missing.has(id));
    if (!entry) {
      // what is left is not on the server: the round that ends next may have brought it there
      await change(store, run.id, (now) => ({ ...now, wait: { why: 'connection', until: null } }));
      return;
    }
    const step = await askEntry(env, entry, run.misses);
    if (step.entry.tries > entry.tries) missing.add(entry.id);
    run = await change(store, run.id, (now) => withStep(now, step));
    if (run?.wait && run.left.length > 0 && run.reads > 0) return;
  }
}

const mayGoOn = (run: ReceiptRun): boolean => !run.wait?.until || Date.parse(run.wait.until) <= Date.now();

let working = false;

/** called where the server was just reached: works the run off, unless it still waits or another tab is at it */
export async function goOnWithRun(env: RunEnv): Promise<void> {
  const run = await readRun(env.store);
  if (!run || !mayGoOn(run) || working) return;
  working = true;
  try {
    const locks = (globalThis.navigator as Partial<Navigator> | undefined)?.locks;
    if (locks) await locks.request('munni-receipt-run', { ifAvailable: true }, (lock) => (lock ? workOff(env) : undefined));
    else await workOff(env);
  } finally {
    working = false;
  }
}
