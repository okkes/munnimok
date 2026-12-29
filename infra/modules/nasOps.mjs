// what the NAS says it is doing (operation.txt in the live dir, written by deploy/nas/apply.sh), and how a run that
// asked it for something follows that: waiting for its turn, being worked on, ended. One mechanism for a deploy,
// a backup and a restore, because the NAS does one of them at a time
export const OPERATIONS_FILE = 'operation.txt';

const text = (raw) => String(raw ?? '').split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean);
const named = (v) => (v === '-' ? null : v);

/** `NOW <kind> <stack> <ref> <since>` and the last `DONE <kind> <stack> <ref> <ok|failed> <from> <to>` lines; null for no file */
export function parseOperations(raw) {
  if (raw === null || raw === undefined) return null;
  let now = null;
  const done = [];
  for (const line of text(raw)) {
    const n = /^NOW (\S+) (\S+) (\S+) (\d+)$/.exec(line);
    const d = /^DONE (\S+) (\S+) (\S+) (ok|failed) (\d+) (\d+)$/.exec(line);
    if (n) now = { kind: n[1], stack: named(n[2]), ref: named(n[3]), at: Number(n[4]) };
    else if (d) done.push({ kind: d[1], stack: named(d[2]), ref: named(d[3]), verdict: d[4], from: Number(d[5]), to: Number(d[6]) });
  }
  return { now, done };
}

const WORDS = { deploy: 'deploy', remove: 'removal', seed: 'seed', backup: 'backup', restore: 'restore' };
export const busy = (ops) => Boolean(ops?.now && ops.now.kind !== 'idle');

/** why somebody still waits for their turn, as one sentence */
export function waitingBehind(ops) {
  if (!ops?.now) return 'the NAS does not say what it is doing; it looks for work every five minutes';
  if (!busy(ops)) return 'the NAS is free and takes this at its next look (it looks every five minutes)';
  return `the NAS is busy with the ${WORDS[ops.now.kind] ?? ops.now.kind} of ${ops.now.stack}: this waits its turn`;
}

export const minutes = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
};

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Follows one asked-for operation until the NAS has ended it, with a limit of its own for each part:
 *   waitMs    for its turn, while the NAS does something else or has not looked yet
 *   runMs     for the work itself, counted from the moment the NAS starts on it and never before
 *   silentMs  for a NAS that is free and still does not look: its poller is not running
 * `ended()` answers with the note the NAS leaves when it is done, `mine(now)` says whether the NAS is on it right now,
 * `failures(done)` counts the tries that ended badly (a deploy is tried again at every look).
 * `stage`: 'wait' returns as soon as the NAS starts, 'run' takes the waiting as over, 'both' does the two in a row.
 * Outcomes: ended | started (stage wait only) | wait-timeout | run-timeout | silent.
 */
export async function followOperation({ read, ended, mine, failures = () => 0, stage = 'both', waitMs, runMs, silentMs = 15 * 60000, pollMs = 30000, clock = Date.now, sleep = pause, say = () => {} }) {
  const started = clock();
  let runningSince = stage === 'run' ? started : null;
  let look = { at: null, seen: started };
  let said = '';
  const tell = (line) => { if (line !== said) { said = line; say(line); } };
  for (;;) {
    const result = await ended();
    const t = clock();
    const spent = { waitedMs: (runningSince ?? t) - started, ranMs: runningSince === null ? 0 : t - runningSince };
    if (result) return { outcome: 'ended', result, ...spent };
    const ops = await read();
    const onIt = Boolean(ops?.now && mine(ops.now));
    const failed = ops ? failures(ops.done) : 0;
    if (runningSince === null && (onIt || failed > 0)) runningSince = t;
    if (runningSince !== null) {
      if (stage === 'wait') return { outcome: 'started', waitedMs: t - started, ranMs: 0 };
      if (onIt) tell(failed > 0 ? `the NAS is working on it again (${failed} earlier ${failed === 1 ? 'try' : 'tries'} failed)` : 'the NAS is working on it');
      else if (failed > 0) tell(`the NAS tried ${failed === 1 ? 'once' : `${failed} times`} and it failed: it tries again at its next look`);
      else tell('the NAS has it and has not said that it ended');
      if (t - runningSince >= runMs) return { outcome: 'run-timeout', failed, waitedMs: runningSince - started, ranMs: t - runningSince };
    } else {
      tell(waitingBehind(ops));
      // a free NAS notes every look; no new note for this long means nothing looks any more
      const lookAt = busy(ops) ? `busy ${ops.now.at}` : `free ${ops?.now?.at ?? 'unknown'}`;
      if (lookAt !== look.at) look = { at: lookAt, seen: t };
      if (!busy(ops) && t - look.seen >= silentMs) return { outcome: 'silent', ...spent };
      if (t - started >= waitMs) return { outcome: 'wait-timeout', behind: busy(ops) ? ops.now : null, ...spent };
    }
    await sleep(pollMs);
  }
}

/** a deploy as the NAS names it: the stack and the stamp of its bundle */
export const deployWatch = (stack, stamp) => ({
  mine: (now) => now.kind === 'deploy' && now.stack === stack && now.ref === stamp,
  failures: (done) => done.filter((d) => d.kind === 'deploy' && d.stack === stack && d.ref === stamp && d.verdict === 'failed').length,
});

/** Is there anything to send? A run that is started again must not hand the NAS the same deploy twice */
export function alreadyThere({ applied, ops, stack, stamp, published = null }) {
  if (applied === stamp) return 'applied';
  if (ops?.now && deployWatch(stack, stamp).mine(ops.now)) return 'applying';
  // sent by an earlier attempt and still waiting its turn: a second upload could meet the poller unpacking the first
  if (published === stamp) return 'queued';
  return null;
}
