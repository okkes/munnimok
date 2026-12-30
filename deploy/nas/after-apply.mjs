#!/usr/bin/env node
// run: node deploy/nas/after-apply.mjs --stack munni-nas-prod --stamp <sha>.<run> [--stage ask|wait|apply|verify]
// Follows one deploy on the NAS through the parts it has, each with a limit of its own (minutes, from the variable
// named or its flag):
//   wait    for its turn: the NAS does one thing at a time and may be inside a backup (DEPLOY_WAIT_MINUTES, 75)
//   apply   the NAS unpacks the bundle and starts the services, counted from the moment it starts and never
//           before (DEPLOY_APPLY_MINUTES, 25)
//   verify  the api answers through its public host (DEPLOY_VERIFY_MINUTES, 5). Logto and GlitchTip answering with
//           the seeded credentials is reported only: a first deploy has no seed yet
// `ask` comes before the upload: a run that is started again hands the NAS nothing it already has.
// Without --stage the three parts run in a row: a workflow file older than the parts calls it so.
// A limit that is reached says which of two things it is: the NAS tried and it FAILED there, or this job could not
// CONFIRM how it ended (the NAS is still on it, or has not said). The second is no failure of the deploy.
// outputs: send=true|false (ask) · applied=true|false · outcome=applied|failed|unconfirmed · api=answers|silent|n/a · logto, glitchtip=answers|silent|no-credential|n/a
import { appendFileSync } from 'node:fs';
import { readLiveFiles, readPollerLog } from '../../infra/modules/dsm.mjs';
import { loadStack, platformEnvStacks, sharedOf } from '../../infra/modules/stack.mjs';
import { stampKey } from '../../infra/modules/backup.mjs';
import { logtoAnswers } from '../../infra/modules/logto.mjs';
import { glitchtipAnswers } from '../../infra/modules/glitchtip.mjs';
import { apiAnswers } from '../../infra/modules/apiHealth.mjs';
import { OPERATIONS_FILE, alreadyThere, deployWatch, followOperation, minutes, parseOperations, waitingBehind } from '../../infra/modules/nasOps.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const stackName = arg('stack', '');
const stamp = arg('stamp', '');
const stage = arg('stage', 'all');
// a variable that is not set reaches a step as an empty string: the default then
const limit = (flag, variable, fallback) => {
  const value = Number(arg(flag, process.env[variable] || ''));
  return (Number.isFinite(value) && value > 0 ? value : fallback) * 60000;
};
const waitMs = limit('wait-minutes', 'DEPLOY_WAIT_MINUTES', 75);
const applyMs = limit('apply-minutes', 'DEPLOY_APPLY_MINUTES', 25);
const verifyMs = limit('verify-minutes', 'DEPLOY_VERIFY_MINUTES', 5);
const seedWaitMs = Number(arg('seed-wait-minutes', '10')) * 60000;
const pollMs = Number(arg('poll-seconds', '30')) * 1000;
const out = (name, value) => { console.log(`${name}=${value}`); if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`); };
const summary = (line) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (title, detail) => { console.log(`::error title=${title}::${detail}`); process.exitCode = 1; };
const clock = () => new Date().toISOString().slice(11, 19);
// the parts are steps of one job and their lines make one list: the part that comes first gives it its title
let titled = false;
const title = () => { if (!titled) summary(`### Deploy of ${stackName} (${stamp.slice(0, 8)})`); titled = true; };

const { SYNOLOGY_URL, SYNOLOGY_USER, SYNOLOGY_PASS, SYNOLOGY_PATH } = process.env;
const creds = { url: SYNOLOGY_URL, user: SYNOLOGY_USER, pass: SYNOLOGY_PASS };
const marker = `.applied_${stackName}`;
// the stamp as it lies in the published folder until the poller takes it
const sentStamp = `published/VERSION_${stampKey(stackName)}`;
const short = stamp.slice(0, 8);

// the marker and what the NAS says it is doing, in one session; a NAS that does not answer is asked again at the next look
let held = {};
const look = async () => {
  try {
    held = await readLiveFiles(creds, { publishedPath: SYNOLOGY_PATH, files: stage === 'ask' ? [marker, OPERATIONS_FILE, sentStamp] : [marker, OPERATIONS_FILE] });
  } catch (e) {
    held = { unreadable: e.message };
  }
  return held;
};
const applied = () => (held[marker] ?? '').trim() === stamp;
const operations = () => parseOperations(held[OPERATIONS_FILE] ?? null);
// a look made just before the following begins counts as its first
let fresh = false;
const follow = (part, extra = {}) => followOperation({
  read: async () => operations(),
  ended: async () => { if (!fresh) await look(); fresh = false; return applied(); },
  ...deployWatch(stackName, stamp),
  stage: part,
  waitMs,
  runMs: applyMs,
  pollMs,
  say: (line) => console.log(`${clock()} ${line}`),
  ...extra,
});

async function pollerLog() {
  try {
    const log = await readPollerLog(creds, { publishedPath: SYNOLOGY_PATH, lines: 40 });
    console.log(`poller log ${log.path} (last ${log.lines.length} lines):`);
    for (const l of log.lines) console.log(`    ${l}`);
    return log.lines;
  } catch (e) {
    console.log(`poller log not readable (${e.message})`);
    return [];
  }
}

async function ask() {
  await look();
  const there = alreadyThere({ applied: (held[marker] ?? '').trim() || null, ops: operations(), stack: stackName, stamp, published: (held[sentStamp] ?? '').trim() || null });
  if (there === 'applied') console.log(`::notice title=${stackName}: nothing sent::the NAS has applied ${short} already (an earlier attempt of this run sent it)`);
  if (there === 'applying') console.log(`::notice title=${stackName}: nothing sent::the NAS is applying ${short} right now (an earlier attempt of this run sent it)`);
  if (there === 'queued') console.log(`::notice title=${stackName}: nothing sent::the NAS holds ${short} already and has not started on it (an earlier attempt of this run sent it); this run follows it`);
  out('send', String(!there));
}

/** red with what the NAS said; `true` when the deploy went on */
function turnCame(r) {
  if (r.outcome === 'wait-timeout') {
    title();
    summary(`- **Waiting for its turn**: NOT in ${minutes(r.waitedMs)} — ${waitingBehind(operations())}`);
    fail(`${stackName} still waits for its turn on the NAS`, `${waitingBehind(operations())}, and after ${minutes(r.waitedMs)} that has not changed. This is no failure of the deploy: nothing went wrong on the NAS, this job only stopped waiting. The deploy stays with the NAS and is applied once it is free. Start this job again to keep following it: nothing is sent twice. The limit is DEPLOY_WAIT_MINUTES (now ${waitMs / 60000}).`);
    return false;
  }
  if (r.outcome === 'silent') {
    title();
    summary(`- **Waiting for its turn**: the NAS did not look for work in ${minutes(r.waitedMs)}`);
    // a poller from before operation.txt says nothing while it works: the same quarter of an hour, another cause
    const quiet = operations() === null ? 'the NAS has not said what it is doing' : 'nothing on the NAS has looked at the published folder';
    const cause = operations() === null ? 'its poller is from before it said so and is inside a long piece of work (the next deploy brings the new one), or its poller task is not running' : 'its poller task is not running';
    fail('The NAS does not look for work', `${quiet} for ${minutes(r.waitedMs)}: ${cause} (DSM, Control Panel, Task Scheduler: "munni deploy poller"), or the NAS is off. ${stackName} ${short} lies there and is applied at the poller's first look.`);
    return false;
  }
  return true;
}

async function waitForTurn() {
  await look();
  if (applied()) {
    console.log(`the NAS has applied ${short} already: nothing to wait for`);
    title();
    summary('- **Waiting for its turn**: none, the NAS had applied it already');
    return true;
  }
  fresh = true;
  const r = await follow('wait');
  if (!turnCame(r)) return false;
  console.log(`its turn came after ${minutes(r.waitedMs)}`);
  title();
  summary(`- **Waiting for its turn**: ${minutes(r.waitedMs)} (limit ${waitMs / 60000} min)`);
  return true;
}

// how the api of every environment answers while the NAS works: a deploy of one must not take another's database away (#847)
function siblings() {
  let stacks = [];
  try { stacks = platformEnvStacks(loadStack(stackName).platform); } catch { /* no platform config here: nothing to ask */ }
  const tally = new Map(stacks.map((s) => [s.stack, { stack: s, asked: 0, answered: 0 }]));
  return {
    ask: async () => { await Promise.all([...tally.values()].map(async (t) => { t.asked += 1; if (await apiAnswers(t.stack)) t.answered += 1; })); },
    report: () => {
      for (const [name, t] of tally) {
        if (!t.asked) continue;
        const line = `the api of ${name} answered ${t.answered} of ${t.asked} times while the NAS applied ${stackName}`;
        console.log(line);
        summary(`  - ${line}`);
        if (name !== stackName && t.answered < t.asked) console.log(`::warning title=${name} was out of reach during this deploy::${line}: a deploy of one stack should leave the others alone`);
      }
    },
  };
}

async function applyIt(part) {
  const others = siblings();
  const r = await follow(part, { sleep: async (ms) => { await others.ask(); await sleep(ms); } });
  if (part === 'both' && !turnCame(r)) { out('applied', 'false'); return false; }
  const done = r.outcome === 'ended';
  if (part === 'both') {
    title();
    summary(`- **Waiting for its turn**: ${minutes(r.waitedMs)} (limit ${waitMs / 60000} min)`);
  }
  // the NAS lists every try that ended badly: with one, the limit ends a deploy that FAILED there; with none it
  // ends only this job's waiting, and how the deploy went is not known here
  const outcome = done ? 'applied' : r.failed > 0 ? 'failed' : 'unconfirmed';
  console.log(done ? `the NAS applied ${short} for ${stackName} (${minutes(r.ranMs)})` : `the NAS has not applied ${short} for ${stackName} within ${minutes(r.ranMs)} of starting on it (marker ${marker} holds ${(held[marker] ?? '').trim() || held.unreadable || 'nothing'}); its log below says what it is doing`);
  const tries = `${r.failed} ${r.failed === 1 ? 'try' : 'tries'}`;
  const SAID = { applied: minutes(r.ranMs), failed: `FAILED on the NAS (${tries} in ${minutes(r.ranMs)})`, unconfirmed: `not confirmed in ${minutes(r.ranMs)}` };
  summary(`- **Applying**: ${SAID[outcome]} (limit ${applyMs / 60000} min)`);
  others.report();
  out('applied', String(done));
  out('outcome', outcome);
  const logLines = await pollerLog();
  if (outcome === 'failed') {
    // a deploy the NAS could not apply is a failed deploy: name what the poller saw instead of a green run that
    // changed nothing (#365: "denied: denied" on every pull went unnoticed for ten days)
    const why = logLines.filter((l) => /Error response from daemon|denied|pull access|pull failed|update\.sh|not well|failed/i.test(l)).slice(-3).map((l) => l.trim());
    fail(`The deploy of ${stackName} FAILED on the NAS`, `${why.length ? why.join(' | ') : 'the poller wrote no marker for this stamp'} — it tried ${r.failed === 1 ? 'once' : `${r.failed} times`} and the poller tries again at every look, so a fixed cause applies by itself. A stale registry login makes public pulls answer "denied" (the bundle's update.sh drops it when no GHCR_PAT is set; store a token on the Registry tile only if the images are private). The limit is DEPLOY_APPLY_MINUTES (now ${applyMs / 60000}), counted from the moment the NAS started.`);
  }
  if (outcome === 'unconfirmed') {
    const state = operations()?.now && deployWatch(stackName, stamp).mine(operations().now) ? 'the NAS is still applying it' : 'the NAS has not said that it ended, and lists no try that failed';
    fail(`The deploy of ${stackName} could not be confirmed`, `${state} after ${minutes(r.ranMs)}. This is no failure of the deploy: this job stopped waiting, and the NAS may still apply it or already has. Start this job again to keep following it: nothing is sent twice. The limit is DEPLOY_APPLY_MINUTES (now ${applyMs / 60000}), counted from the moment the NAS started.`);
  }
  return done;
}

async function verify() {
  const stack = loadStack(stackName);
  const shared = sharedOf(stack);
  const answersWithin = async (patienceMs, check) => {
    const until = Date.now() + patienceMs;
    do {
      if (await check()) return 'answers';
      if (Date.now() >= until) return 'silent';
      await sleep(pollMs);
    } while (true);
  };
  const waitFor = async (label, check) => {
    const state = await answersWithin(seedWaitMs, check);
    console.log(state === 'answers' ? `${label} answers with the seeded credential` : `${label} does not answer with the seeded credential yet — the poller seeds it once the service has booted; a later bootstrap picks it up`);
    return state;
  };
  // the marker says the containers turned well on the NAS; a phone also needs the public route to them
  let api = 'n/a';
  if (stack.role === 'env') {
    const from = Date.now();
    api = await answersWithin(verifyMs, () => apiAnswers(stack));
    if (api === 'answers') {
      console.log('the api answers through its public host');
      summary(`- **Verifying**: the api answers through its public host (${minutes(Date.now() - from)}, limit ${verifyMs / 60000} min)`);
    } else {
      summary(`- **Verifying**: the api does NOT answer through its public host (limit ${verifyMs / 60000} min)`);
      fail(`The api of ${stackName} does not answer`, `the NAS applied this deploy, yet the api's readiness question got no good answer through the public host within ${verifyMs / 60000} minutes — the apps cannot sync until it does. The limit is DEPLOY_VERIFY_MINUTES.`);
    }
  } else {
    summary('- **Verifying**: no api in this stack; its services turned well on the NAS');
  }
  out('api', api);
  let logto = 'n/a';
  if (stack.role === 'env') {
    const m2m = { m2mId: process.env.LOGTO_INFRA_M2M_ID, m2mSecret: process.env.LOGTO_INFRA_M2M_SECRET };
    logto = m2m.m2mId && m2m.m2mSecret ? await waitFor('logto', () => logtoAnswers(stack, m2m)) : 'no-credential';
  }
  out('logto', logto);
  const gtToken = process.env.GLITCHTIP_API_TOKEN;
  const glitchtip = gtToken ? await waitFor('glitchtip', () => glitchtipAnswers(shared, gtToken)) : 'no-credential';
  out('glitchtip', glitchtip);
}

if (!SYNOLOGY_URL || !SYNOLOGY_USER || !SYNOLOGY_PASS || !SYNOLOGY_PATH || !stamp || !stackName || !['all', 'ask', 'wait', 'apply', 'verify'].includes(stage)) {
  console.log('::error::SYNOLOGY_URL/USER/PASS/PATH, --stack and --stamp are needed; --stage is ask, wait, apply or verify');
  process.exitCode = 2;
} else if (stage === 'ask') {
  await ask();
} else if (stage === 'wait') {
  await waitForTurn();
} else if (stage === 'apply') {
  await applyIt('run');
} else if (stage === 'verify') {
  await verify();
} else if (await applyIt('both')) {
  await verify();
} else {
  // the steps after this one read these whatever happened
  out('api', 'n/a');
  out('logto', 'n/a');
  out('glitchtip', 'n/a');
}
