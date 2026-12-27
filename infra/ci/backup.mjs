#!/usr/bin/env node
// run: node infra/ci/backup.mjs check   --stack munni-nas-prod [--max-age-hours 30]
//      node infra/ci/backup.mjs request --stack munni-nas-prod [--wait-minutes 60]
//      node infra/ci/backup.mjs pair    --stack munni-nas-prod
//      node infra/ci/backup.mjs restore --stack munni-nas-prod --mode check|swap [--night latest] [--database all] [--confirm munni-nas-prod] [--devices recover|rollback]
// The NAS makes and reads the backups (deploy/nas/backup.sh, restore.sh); this only asks through the published
// folder and reads the verdict the scripts leave in the live dir. Red when the verdict is not a good one.
import { appendFileSync } from 'node:fs';
import { publishFiles, readLiveFile } from '../modules/dsm.mjs';
import { backupProblems, backupStatusFile, canaryOpens, pairVerdict, parseBackupStatus, parseRestoreStatus, requestId, restoreRequest, restoreStatusFile, stampKey } from '../modules/backup.mjs';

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
// the poller notes the stamp it answered: the wait ends on that note, never on a clock two machines must agree on
const answered = async (file, stamp, minutes) => {
  const until = Date.now() + minutes * 60000;
  do {
    if ((await live(file))?.trim() === stamp) return true;
    await sleep(pollMs);
  } while (Date.now() < until);
  return false;
};

async function check() {
  const raw = await live(backupStatusFile(stack));
  const status = parseBackupStatus(raw);
  const problems = raw === null ? ['the NAS holds no backup status of this stack: no backup has run yet'] : backupProblems(status, { stack, maxAgeHours: Number(arg('max-age-hours', '30')) });
  if (status.result?.verdict === 'ok' && status.canary) {
    if (!BACKUP_KEY) problems.push('this GitHub environment holds no BACKUP_KEY: the nights cannot be opened from here (the stack\'s Bootstrap mints the pair)');
    else if (!canaryOpens(status.canary, BACKUP_KEY)) problems.push('THE KEY GITHUB HOLDS DOES NOT OPEN WHAT THE NAS ENCRYPTS: the certificate on the NAS and the key are not a pair (deploy the stack after its Bootstrap)');
  }
  summary(`### Backup of ${stack}`);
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
  const stamp = `${requestId()}.${process.env.GITHUB_RUN_ID ?? 'hand'}`;
  await publishFiles(creds, { publishedPath: SYNOLOGY_PATH, files: [{ name: `BACKUP_${stampKey(stack)}`, content: `${stamp}\n` }] });
  console.log(`asked the NAS for a backup of ${stack} (${stamp}); the poller runs every five minutes, one backup a cycle`);
  if (!(await answered(`.backup-asked_${stack}`, stamp, Number(arg('wait-minutes', '60'))))) {
    fail(`Backup of ${stack}`, 'the poller did not answer the request in time — is the stack deployed with its certificate (BACKUP_CERT), and is the poller running?');
    return;
  }
  await check();
}

async function restore() {
  const mode = arg('mode', 'check');
  if (mode === 'swap' && arg('confirm', '') !== stack) {
    fail(`Restore of ${stack}`, `a swap replaces live data: type the stack's name (${stack}) in "confirm" to mean it`);
    return;
  }
  if (!BACKUP_KEY) {
    fail(`Restore of ${stack}`, 'this GitHub environment holds no BACKUP_KEY');
    return;
  }
  const id = requestId();
  const devices = arg('devices', 'recover') || 'recover';
  const conf = restoreRequest({ id, night: arg('night', 'latest') || 'latest', database: arg('database', 'all') || 'all', mode, devices });
  // the key first, the stamp last: the poller never sees a request before its key
  await publishFiles(creds, { publishedPath: SYNOLOGY_PATH, files: [
    { name: `restore-${stack}.key`, content: BACKUP_KEY.endsWith('\n') ? BACKUP_KEY : `${BACKUP_KEY}\n` },
    { name: `RESTORE_${stampKey(stack)}`, content: conf },
  ] });
  if (mode === 'swap') console.log(`the apps will ${devices} once the stack runs on the night`);
  console.log(`sent restore request ${id} (${mode}) for ${stack}; the poller takes it within five minutes and removes the key from the shared folder first`);
  if (!(await answered(`.restore-done_${stack}`, id, Number(arg('wait-minutes', '90'))))) {
    fail(`Restore of ${stack}`, 'the poller did not answer the request in time — it may still be running; read restore-status and the poller log before sending another');
    return;
  }
  const status = parseRestoreStatus(await live(restoreStatusFile(stack)));
  summary(`### Restore ${id} of ${stack} (${mode})`);
  summary('```');
  for (const l of status.lines) summary(l);
  summary('```');
  if (status.result?.id === id && status.result.verdict === 'ok') summary(mode === 'swap' ? 'Done: the stack runs on the night. What it held before is kept beside it (see the lines above).' : 'Done: the night can be restored. Nothing live was touched.');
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
