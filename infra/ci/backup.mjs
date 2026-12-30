#!/usr/bin/env node
// run: node infra/ci/backup.mjs check   --stack munni-nas-prod [--max-age-hours 30]   (the NIGHT's own verdict)
//      node infra/ci/backup.mjs request --stack munni-nas-prod [--wait-minutes 75] [--run-minutes 70]
//      node infra/ci/backup.mjs pair    --stack munni-nas-prod
//      node infra/ci/backup.mjs restore --stack munni-nas-prod --mode check|rehearse|swap|fresh [--night latest] [--database all] [--confirm munni-nas-prod] [--devices recover|rollback] [--limit-minutes 180]
// The NAS makes and reads the backups (deploy/nas/backup.sh, restore.sh); this only asks through the published
// folder and reads the verdict the scripts leave in the live dir. Red when the verdict is not a good one.
// A request is followed like a deploy (modules/nasOps.mjs): --wait-minutes for its turn, --run-minutes for the work
// itself, counted from the moment the NAS starts on it. --limit-minutes travels with a swap or its rehearsal: how long
// the restoring beside the live databases may take on the NAS (restore.sh); the run then waits that long and a little.
import { appendFileSync } from 'node:fs';
import { publishFiles, readLiveFile, readLiveFiles } from '../modules/dsm.mjs';
import { OPERATIONS_FILE, followOperation, minutes, parseOperations, waitingBehind } from '../modules/nasOps.mjs';
import { backupInWork, backupProblems, backupStamp, backupStatusFile, canaryOpens, ontoLive, pairVerdict, parseBackupStatus, parseRestoreStatus, requestId, restoreId, restoreRequest, restoreRunMinutes, restoreStatusFile, stampKey } from '../modules/backup.mjs';

const [command, ...args] = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const stack = arg('stack', '');
const pollMs = Number(arg('poll-seconds', '30')) * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const summary = (line) => { console.log(line); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`); };
const fail = (title, detail) => { console.log(`::error title=${title}::${detail}`); process.exitCode = 1; };

const { SYNOLOGY_URL, SYNOLOGY_USER, SYNOLOGY_PASS, SYNOLOGY_PATH, BACKUP_KEY } = process.env;
const creds = { url: SYNOLOGY_URL, user: SYNOLOGY_USER, pass: SYNOLOGY_PASS };
const live = async (file) => {
  try { return (await readLiveFile(creds, { publishedPath: SYNOLOGY_PATH, file })).text; } catch { return null; }
};
// the poller notes the stamp it answered: the wait ends on that note, never on a clock two machines must agree on.
// Until then the NAS says what it is doing, so a request behind a deploy or another backup waits its turn and says so
async function answered(note, stamp, mine, { waitMinutes, runMinutes }) {
  let held = {};
  const r = await followOperation({
    read: async () => parseOperations(held[OPERATIONS_FILE] ?? null),
    ended: async () => {
      try { held = await readLiveFiles(creds, { publishedPath: SYNOLOGY_PATH, files: [note, OPERATIONS_FILE] }); } catch { held = {}; }
      return (held[note] ?? '').trim() === stamp;
    },
    mine,
    waitMs: waitMinutes * 60000,
    runMs: runMinutes * 60000,
    pollMs,
    sleep,
    say: (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`),
  });
  if (r.outcome === 'ended') {
    console.log(`waited ${minutes(r.waitedMs)} for its turn, then the NAS worked on it for ${minutes(r.ranMs)}`);
    return null;
  }
  if (r.outcome === 'run-timeout') return `the NAS started on it and had not ended it after ${minutes(r.ranMs)} (the limit, --run-minutes); it may still be running.`;
  if (r.outcome === 'silent') return `nothing on the NAS looked at the published folder for ${minutes(r.waitedMs)}: is the poller running?`;
  return `after ${minutes(r.waitedMs)} (the limit, --wait-minutes) its turn had not come: ${waitingBehind(parseOperations(held[OPERATIONS_FILE] ?? null))}.`;
}
// a limit that was reached is no verdict: the NAS did not say the work failed, this job only could not wait for its end
const unconfirmed = (what, late, then) => fail(`${what} of ${stack} could not be confirmed`, `${late} This is no verdict on the ${what.toLowerCase()}: nothing is known to have failed on the NAS. Start this job again to keep following it: nothing is asked for twice. ${then}`);

// the night's verdict is the night's, and a request's is its own: a poller from before the two were told apart
// leaves one status for both, and that one is read then
async function check(kind = 'night') {
  const raw = (await live(backupStatusFile(stack, kind))) ?? (await live(backupStatusFile(stack)));
  const status = parseBackupStatus(raw);
  const problems = raw === null ? ['the NAS holds no backup status of this stack: no backup has run yet'] : backupProblems(status, { stack, maxAgeHours: Number(arg('max-age-hours', '30')) });
  if (status.result?.verdict === 'ok' && status.canary) {
    if (!BACKUP_KEY) problems.push('this GitHub environment holds no BACKUP_KEY: the nights cannot be opened from here (the stack\'s Bootstrap mints the pair)');
    else if (!canaryOpens(status.canary, BACKUP_KEY)) problems.push('THE KEY GITHUB HOLDS DOES NOT OPEN WHAT THE NAS ENCRYPTS: the certificate on the NAS and the key are not a pair (deploy the stack after its Bootstrap)');
  }
  summary(`### Backup of ${stack} (${kind === 'asked' ? 'the one asked for' : 'the night'})`);
  summary('```');
  for (const l of status.lines) summary(l);
  summary('```');
  if (status.result) summary(`${status.result.verdict === 'ok' ? 'verified' : 'NOT verified'}: ${status.result.night ?? 'no night'}, ${status.result.files} files, ${status.result.bytes} bytes, finished ${new Date(status.result.at * 1000).toISOString()}`);
  if (!problems.length) summary('The key GitHub holds opens what the NAS encrypted.');
  for (const p of problems) { summary(`- ${p}`); fail(`Backup of ${stack}`, p); }
}

// said by a stack's verify, which is not the alarm: a warning and never a red run, because a pair minted a moment ago
// is not the one the last night was made with
async function pair() {
  try {
    const verdict = pairVerdict(parseBackupStatus(await live(backupStatusFile(stack))), BACKUP_KEY, { stack });
    summary(verdict.text);
    if (!verdict.ok) console.log(`::warning title=Backup of ${stack}::${verdict.text}`);
  } catch {
    console.log('::notice::the stack\'s backup was not looked at: the key could not be tried on this machine');
  }
}

async function request() {
  const stamp = backupStamp(process.env.GITHUB_RUN_ID);
  const sent = `published/BACKUP_${stampKey(stack)}`;
  // a job that is started again: what an earlier attempt asked for is followed, never asked for a second time
  let before = {};
  try { before = await readLiveFiles(creds, { publishedPath: SYNOLOGY_PATH, files: [`.backup-asked_${stack}`, sent] }); } catch { /* a NAS that does not answer now is asked again below */ }
  const there = (before[`.backup-asked_${stack}`] ?? '').trim() === stamp ? 'has answered' : (before[sent] ?? '').trim() === stamp ? 'holds' : null;
  if (there) {
    console.log(`::notice title=Backup of ${stack}: nothing sent::the NAS ${there} request ${stamp} already (an earlier attempt of this run sent it); a new backup needs a new run`);
  } else {
    await publishFiles(creds, { publishedPath: SYNOLOGY_PATH, files: [{ name: `BACKUP_${stampKey(stack)}`, content: `${stamp}\n` }] });
    console.log(`asked the NAS for a backup of ${stack} (${stamp}); the poller runs every five minutes, one backup a cycle`);
  }
  const late = await answered(`.backup-asked_${stack}`, stamp, (now) => backupInWork(now, stack, 'asked'), { waitMinutes: Number(arg('wait-minutes', '75')), runMinutes: Number(arg('run-minutes', '70')) });
  if (late) {
    unconfirmed('Backup', late, 'A free NAS that never takes the request has no certificate for this stack: is it deployed with BACKUP_CERT?');
    return;
  }
  await check('asked');
}

async function restore() {
  const mode = arg('mode', 'check');
  if (ontoLive(mode) && arg('confirm', '') !== stack) {
    fail(`Restore of ${stack}`, `a ${mode === 'fresh' ? 'fresh recovery' : 'swap'} replaces live data: type the stack's name (${stack}) in "confirm" to mean it`);
    return;
  }
  if (!BACKUP_KEY) {
    fail(`Restore of ${stack}`, 'this GitHub environment holds no BACKUP_KEY');
    return;
  }
  const id = restoreId(process.env.GITHUB_RUN_ID);
  const devices = arg('devices', 'recover') || 'recover';
  const limitMinutes = arg('limit-minutes', '') || undefined;
  const conf = restoreRequest({ id, night: arg('night', 'latest') || 'latest', database: arg('database', 'all') || 'all', mode, devices, limitMinutes });
  const mine = (now) => now.kind === 'restore' && now.stack === stack && now.ref === id;
  // a job that is started again: what an earlier attempt asked for is followed, never asked for a second time
  let before = {};
  try { before = await readLiveFiles(creds, { publishedPath: SYNOLOGY_PATH, files: [`.restore-done_${stack}`, OPERATIONS_FILE] }); } catch { /* a NAS that does not answer now is asked again below */ }
  const ops = parseOperations(before[OPERATIONS_FILE] ?? null);
  const there = (before[`.restore-done_${stack}`] ?? '').trim() === id ? 'has answered' : ops?.now && mine(ops.now) ? 'is working on' : null;
  if (there) {
    console.log(`::notice title=Restore of ${stack}: nothing sent::the NAS ${there} request ${id} already (an earlier attempt of this run sent it); a new request needs a new run`);
  } else {
    // the key first, the stamp last: the poller never sees a request before its key
    await publishFiles(creds, { publishedPath: SYNOLOGY_PATH, files: [
      { name: `restore-${stack}.key`, content: BACKUP_KEY.endsWith('\n') ? BACKUP_KEY : `${BACKUP_KEY}\n` },
      { name: `RESTORE_${stampKey(stack)}`, content: conf },
    ] });
    if (ontoLive(mode)) console.log(`the apps will ${devices} once the stack runs on the night`);
    console.log(`sent restore request ${id} (${mode}) for ${stack}; the poller takes it within five minutes and removes the key from the shared folder first`);
  }
  const runMinutes = Number(arg('run-minutes', '')) || restoreRunMinutes(mode, limitMinutes);
  const late = await answered(`.restore-done_${stack}`, id, mine, { waitMinutes: Number(arg('wait-minutes', '75')), runMinutes });
  if (late) {
    unconfirmed('Restore', late, 'Read restore-status and the poller log before sending another request.');
    return;
  }
  const status = parseRestoreStatus(await live(restoreStatusFile(stack)));
  summary(`### Restore ${id} of ${stack} (${mode})`);
  summary('```');
  for (const l of status.lines) summary(l);
  summary('```');
  const DONE = {
    swap: 'Done: the stack runs on the night. What it held before is kept beside it (see the lines above).',
    fresh: 'Done: the new server holds the night\'s roles and runs on the night. What the first deploy gave it is kept beside it (see the lines above).',
    rehearse: 'Done: the lines above say how long a swap of this night would spend restoring. Nothing live was touched.',
    check: 'Done: the night can be restored. Nothing live was touched.',
  };
  if (status.result?.id === id && status.result.verdict === 'ok') summary(DONE[mode]);
  else fail(`Restore of ${stack}`, 'the NAS did not finish this request well — the lines above say where it stopped');
}

const reachable = SYNOLOGY_URL && SYNOLOGY_USER && SYNOLOGY_PASS && SYNOLOGY_PATH && /^munni-[a-z]+-[a-z0-9]+$/.test(stack);
if (command === 'pair' && !reachable) {
  // a verify's remark never turns its run red
  console.log('::notice::the stack\'s backup was not looked at: this run holds no address or account of the NAS');
} else if (!reachable || !['check', 'request', 'pair', 'restore'].includes(command)) {
  console.log('::error::usage: backup.mjs check|request|pair|restore --stack munni-<platform>-<env|shared>, with SYNOLOGY_URL/USER/PASS/PATH');
  process.exitCode = 2;
} else {
  await { check, request, pair, restore }[command]();
}
