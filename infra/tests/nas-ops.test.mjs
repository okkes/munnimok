import test from 'node:test';
import assert from 'node:assert/strict';
import { alreadyThere, deployWatch, followOperation, minutes, parseOperations, waitingBehind } from '../modules/nasOps.mjs';

const STACK = 'munni-nas-prod';
const STAMP = 'abc123.7';
const MIN = 60000;

// a NAS that is asked every 30 seconds: `at(minute)` says what it holds then
function nas(at) {
  let t = 0;
  const said = [];
  const state = () => at(t / MIN);
  return {
    said,
    follow: (opts = {}) => followOperation({
      read: async () => parseOperations(state().ops ?? null),
      ended: async () => state().applied === STAMP,
      ...deployWatch(STACK, STAMP),
      waitMs: 75 * MIN, runMs: 25 * MIN,
      clock: () => t,
      sleep: async (ms) => { t += ms; },
      say: (line) => said.push(`${t / MIN} ${line}`),
      ...opts,
    }),
  };
}
const idle = (since = 0) => `NOW idle - - ${since}\n`;
const doing = (kind, stack, ref = '-') => `NOW ${kind} ${stack} ${ref} 100\n`;

test('operation.txt: what the NAS is doing now and the last operations that ended; no file is no answer', () => {
  const ops = parseOperations('NOW backup munni-nas-dev - 1798254000\r\nDONE deploy munni-nas-prod abc123.7 failed 1798250000 1798250300\nDONE restore munni-nas-prod 20261227081340 ok 1798253000 1798253180\nsomething else\n');
  assert.deepEqual(ops.now, { kind: 'backup', stack: 'munni-nas-dev', ref: null, at: 1798254000 });
  assert.deepEqual(ops.done, [
    { kind: 'deploy', stack: 'munni-nas-prod', ref: 'abc123.7', verdict: 'failed', from: 1798250000, to: 1798250300 },
    { kind: 'restore', stack: 'munni-nas-prod', ref: '20261227081340', verdict: 'ok', from: 1798253000, to: 1798253180 },
  ]);
  assert.equal(parseOperations(null), null);
  assert.deepEqual(parseOperations(''), { now: null, done: [] });
  assert.match(waitingBehind(ops), /busy with the backup of munni-nas-dev: this waits its turn/);
  assert.match(waitingBehind(parseOperations(idle())), /is free and takes this at its next look/);
  assert.match(waitingBehind(null), /does not say what it is doing/);
  assert.equal(minutes(42000), '42 s');
  assert.equal(minutes(190000), '3 min 10 s');
});

test('a deploy behind a backup stays queued and says so; its own limit starts only when the NAS starts on it', async () => {
  // the backup of another stack runs for 40 minutes, then the NAS applies this deploy for 20 more
  const n = nas((m) => {
    if (m < 40) return { ops: doing('backup', 'munni-nas-dev') };
    if (m < 60) return { ops: doing('deploy', STACK, STAMP) };
    return { ops: idle(3600), applied: STAMP };
  });
  const r = await n.follow();
  assert.equal(r.outcome, 'ended');
  assert.deepEqual([r.waitedMs / MIN, r.ranMs / MIN], [40, 20], 'forty minutes of waiting cost the deploy none of its twenty-five');
  assert.deepEqual(n.said, [
    '0 the NAS is busy with the backup of munni-nas-dev: this waits its turn',
    '40 the NAS is working on it',
  ]);
});

test('each part has its own limit: the turn that never comes, the work that never ends, and a free NAS that does not look', async () => {
  const queued = nas(() => ({ ops: doing('restore', 'munni-nas-shared', '20261227081340') }));
  const q = await queued.follow({ waitMs: 10 * MIN });
  assert.deepEqual([q.outcome, q.waitedMs / MIN, q.ranMs], ['wait-timeout', 10, 0]);
  assert.equal(q.behind.kind, 'restore', 'the run says what it waited behind');

  const stuck = nas((m) => ({ ops: m < 5 ? idle(m * 60) : doing('deploy', STACK, STAMP) }));
  const s = await stuck.follow({ runMs: 25 * MIN });
  assert.deepEqual([s.outcome, s.waitedMs / MIN, s.ranMs / MIN], ['run-timeout', 5, 25]);

  // the note of its last look never changes: nothing looks any more
  const dead = nas(() => ({ ops: idle(500) }));
  const d = await dead.follow();
  assert.deepEqual([d.outcome, d.waitedMs / MIN], ['silent', 15]);
  // a NAS that looks every five minutes and has nothing for us yet is not silent
  const looking = nas((m) => ({ ops: idle(Math.floor(m / 5) * 300) }));
  assert.equal((await looking.follow({ waitMs: 30 * MIN })).outcome, 'wait-timeout');
  // an older poller writes no file: the old patience of a quarter of an hour
  const mute = nas(() => ({}));
  assert.equal((await mute.follow()).outcome, 'silent');
});

test('a deploy the NAS could not apply is tried again at its next look: the run says how often and keeps the same clock', async () => {
  const failed = `DONE deploy ${STACK} ${STAMP} failed 300 480\n`;
  const n = nas((m) => {
    if (m < 5) return { ops: idle(0) };
    if (m < 8) return { ops: doing('deploy', STACK, STAMP) };
    if (m < 10) return { ops: idle(480) + failed };
    if (m < 13) return { ops: doing('deploy', STACK, STAMP) + failed };
    return { ops: idle(780) + failed, applied: STAMP };
  });
  const r = await n.follow();
  assert.deepEqual([r.outcome, r.waitedMs / MIN, r.ranMs / MIN], ['ended', 5, 8]);
  assert.deepEqual(n.said.slice(1), [
    '5 the NAS is working on it',
    '8 the NAS tried once and it failed: it tries again at its next look',
    '10 the NAS is working on it again (1 earlier try failed)',
  ]);
  // a try that ended between two looks still starts the clock of the work
  const missed = nas(() => ({ ops: idle(480) + failed }));
  const m = await missed.follow({ runMs: 6 * MIN });
  assert.deepEqual([m.outcome, m.failed, m.waitedMs], ['run-timeout', 1, 0]);
});

test('the parts can be followed one after the other, as steps of their own: waiting ends when the NAS starts, the work is then followed from that moment', async () => {
  const n = nas((m) => {
    if (m < 12) return { ops: doing('backup', STACK) };
    if (m < 15) return { ops: doing('deploy', STACK, STAMP) };
    return { ops: idle(900), applied: STAMP };
  });
  const waited = await n.follow({ stage: 'wait' });
  assert.deepEqual([waited.outcome, waited.waitedMs / MIN], ['started', 12]);
  const ran = await n.follow({ stage: 'run' });
  assert.deepEqual([ran.outcome, ran.ranMs / MIN], ['ended', 3]);
  // a deploy applied before anybody looked: nothing to wait for
  const quick = nas(() => ({ ops: idle(0), applied: STAMP }));
  assert.deepEqual(await quick.follow({ stage: 'wait' }), { outcome: 'ended', result: true, waitedMs: 0, ranMs: 0 });
});

test('a run that is started again sends nothing the NAS already has: not a deploy that is applied, not one it is applying right now', () => {
  const ops = (raw) => parseOperations(raw);
  assert.equal(alreadyThere({ applied: STAMP, ops: ops(idle()), stack: STACK, stamp: STAMP }), 'applied');
  assert.equal(alreadyThere({ applied: 'older.6', ops: ops(doing('deploy', STACK, STAMP)), stack: STACK, stamp: STAMP }), 'applying');
  assert.equal(alreadyThere({ applied: 'older.6', ops: ops(doing('deploy', STACK, 'other.8')), stack: STACK, stamp: STAMP }), null, 'another deploy of the stack is not this one');
  assert.equal(alreadyThere({ applied: 'older.6', ops: ops(doing('deploy', 'munni-nas-dev', STAMP)), stack: STACK, stamp: STAMP }), null);
  assert.equal(alreadyThere({ applied: null, ops: null, stack: STACK, stamp: STAMP }), null, 'a NAS that says nothing gets the deploy');
  assert.equal(alreadyThere({ applied: 'older.6', ops: ops(doing('backup', 'munni-nas-dev', 'night')), stack: STACK, stamp: STAMP, published: STAMP }), 'queued', 'sent by an earlier attempt and still waiting its turn');
  assert.equal(alreadyThere({ applied: 'older.6', ops: ops(idle()), stack: STACK, stamp: STAMP, published: 'older.6' }), null, 'the stamp of an older deploy lies there: this one is new');
  assert.equal(alreadyThere({ applied: STAMP, ops: ops(idle()), stack: STACK, stamp: STAMP, published: STAMP }), 'applied');
  // one that failed and waits for its next try is sent again: the bundle may be the corrected one
  assert.equal(alreadyThere({ applied: 'older.6', ops: ops(`${idle()}DONE deploy ${STACK} ${STAMP} failed 1 2\n`), stack: STACK, stamp: STAMP }), null);
});
