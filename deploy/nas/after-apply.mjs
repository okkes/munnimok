#!/usr/bin/env node
// run: node deploy/nas/after-apply.mjs --stack munni-nas-prod --stamp <sha>.<run>
// waits until the poller applied THIS bundle, then asks the api through its public host; red when either fails.
// Logto and GlitchTip answering with the seeded credentials is reported only: a first deploy has no seed yet
// outputs: applied=true|false, api=answers|silent|n/a, logto=answers|silent|no-credential|n/a, glitchtip=answers|silent|no-credential
import { appendFileSync } from 'node:fs';
import { readLiveFile, readPollerLog } from '../../infra/modules/dsm.mjs';
import { loadStack, sharedOf } from '../../infra/modules/stack.mjs';
import { logtoAnswers } from '../../infra/modules/logto.mjs';
import { glitchtipAnswers } from '../../infra/modules/glitchtip.mjs';
import { apiAnswers } from '../../infra/modules/apiHealth.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const stackName = arg('stack', '');
const stamp = arg('stamp', '');
const waitMs = Number(arg('wait-minutes', '15')) * 60000;
const seedWaitMs = Number(arg('seed-wait-minutes', '10')) * 60000;
const apiWaitMs = Number(arg('api-wait-minutes', '5')) * 60000;
const pollMs = Number(arg('poll-seconds', '30')) * 1000;
const out = (name, value) => { console.log(`${name}=${value}`); if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { SYNOLOGY_URL, SYNOLOGY_USER, SYNOLOGY_PASS, SYNOLOGY_PATH } = process.env;
if (!SYNOLOGY_URL || !SYNOLOGY_USER || !SYNOLOGY_PASS || !SYNOLOGY_PATH || !stamp || !stackName) {
  console.log('::error::SYNOLOGY_URL/USER/PASS/PATH, --stack and --stamp are needed');
  process.exitCode = 2;
} else {
  const creds = { url: SYNOLOGY_URL, user: SYNOLOGY_USER, pass: SYNOLOGY_PASS };
  const stack = loadStack(stackName);
  const shared = sharedOf(stack);
  const marker = `.applied_${stackName}`;
  const started = Date.now();
  let applied = false;
  let lastSeen = null;
  while (Date.now() - started < waitMs) {
    try {
      lastSeen = (await readLiveFile(creds, { publishedPath: SYNOLOGY_PATH, file: marker })).text.trim();
      if (lastSeen === stamp) { applied = true; break; }
    } catch (e) {
      lastSeen = `(unreadable: ${e.message})`;
    }
    await sleep(pollMs);
  }
  console.log(applied ? `poller applied ${stamp.slice(0, 8)} for ${stackName} (${Math.round((Date.now() - started) / 1000)} s)` : `the poller has not applied ${stamp.slice(0, 8)} for ${stackName} within ${waitMs / 60000} minutes (marker ${marker} holds ${lastSeen ?? 'nothing'}) — its log below says what it is doing`);
  out('applied', String(applied));
  let logLines = [];
  try {
    const log = await readPollerLog(creds, { publishedPath: SYNOLOGY_PATH, lines: 40 });
    logLines = log.lines;
    console.log(`poller log ${log.path} (last ${log.lines.length} lines):`);
    for (const l of log.lines) console.log(`    ${l}`);
  } catch (e) {
    console.log(`poller log not readable (${e.message})`);
  }
  if (!applied) {
    // a deploy the NAS never applied is a failed deploy — name what the poller saw instead of a green run that
    // changed nothing (#365: "denied: denied" on every pull went unnoticed for ten days)
    const why = logLines.filter((l) => /Error response from daemon|denied|pull access|pull failed|update\.sh|not well|failed/i.test(l)).slice(-3).map((l) => l.trim());
    console.log(`::error title=The NAS did not apply ${stackName}::${why.length ? why.join(' | ') : 'the poller wrote no marker for this stamp'} — a stale registry login makes public pulls answer "denied" (the bundle's update.sh drops it when no GHCR_PAT is set; store a token on the Registry tile only if the images are private); the poller retries every cycle, so a fixed cause applies by itself`);
    process.exitCode = 1;
  }
  const answersWithin = async (patienceMs, check) => {
    const until = Date.now() + (applied ? patienceMs : 0);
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
  if (stack.role === 'env' && applied) {
    api = await answersWithin(apiWaitMs, () => apiAnswers(stack));
    if (api === 'answers') console.log('the api answers through its public host');
    else {
      console.log(`::error title=The api of ${stackName} does not answer::the NAS applied this deploy, yet the api's readiness question got no good answer through the public host within ${apiWaitMs / 60000} minutes — the apps cannot sync until it does`);
      process.exitCode = 1;
    }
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
