// what CI reads and sends about a stack's nightly backup (deploy/nas/backup.sh, restore.sh); the NAS does the work
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** munni-nas-prod → NAS_PROD: the suffix of the stamps the poller reads (VERSION_, BACKUP_, RESTORE_) */
export const stampKey = (stack) => stack.replace(/^munni-/, '').toUpperCase().replaceAll('-', '_');

/** the last backup's status; with a kind, the last one of that kind: the night's and one somebody asked for never stand in for each other */
export const BACKUP_KINDS = ['night', 'asked'];
export const backupStatusFile = (stack, kind) => (BACKUP_KINDS.includes(kind) ? `backup-status-${kind}_${stack}.txt` : `backup-status_${stack}.txt`);
/** is the NAS busy with a backup of this kind for this stack? A poller from before the kinds names none: that one counts */
export const backupInWork = (now, stack, kind) => now.kind === 'backup' && now.stack === stack && (now.ref === kind || now.ref === null);
export const restoreStatusFile = (stack) => `restore-status_${stack}.txt`;

const text = (raw) => String(raw ?? '').split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean);

/** the status a backup leaves in the live dir: the script's own lines, its verdict, and the file CI opens with its key */
export function parseBackupStatus(raw) {
  const lines = [];
  let result = null;
  let canary = null;
  for (const line of text(raw)) {
    const r = /^RESULT (ok|failed) (\d+) (\S+) (\S+) (\d+) (\d+)$/.exec(line);
    const c = /^CANARY ([0-9a-f]{64}) ([A-Za-z0-9+/=]+)$/.exec(line);
    if (r) result = { verdict: r[1], at: Number(r[2]), stack: r[3], night: r[4] === '-' ? null : r[4], bytes: Number(r[5]), files: Number(r[6]) };
    else if (c) canary = { sha: c[1], cms: c[2] };
    else if (!line.startsWith('CANARY ') && !line.startsWith('RESULT ')) lines.push(line);
  }
  return { lines, result, canary };
}

export function parseRestoreStatus(raw) {
  const lines = [];
  let result = null;
  for (const line of text(raw)) {
    const r = /^RESULT (ok|failed) (\d+) (\S+) (\S+) (\S+)$/.exec(line);
    if (r) result = { verdict: r[1], at: Number(r[2]), stack: r[3], id: r[4], mode: r[5] === '-' ? null : r[5] };
    else if (!line.startsWith('RESULT ')) lines.push(line);
  }
  return { lines, result };
}

/** what is wrong with a stack's last backup, as sentences; none = a verified night that is recent enough */
export function backupProblems(status, { stack, now = Date.now(), maxAgeHours = 30 } = {}) {
  const r = status?.result;
  if (!r) return ['the NAS wrote no verdict: no backup of this stack has finished yet'];
  const problems = [];
  if (r.stack !== stack) problems.push(`the status is of ${r.stack}, not of ${stack}`);
  if (r.verdict !== 'ok') problems.push('the last backup was NOT verified: nothing was added to the backup folder');
  const ageHours = (now / 1000 - r.at) / 3600;
  if (ageHours > maxAgeHours) problems.push(`the last backup finished ${Math.round(ageHours)} hours ago (more than ${maxAgeHours}): the poller made none since`);
  if (r.verdict === 'ok' && !status.canary) problems.push('the status holds no file to open: the key GitHub holds could not be tried');
  return problems;
}

/** does the key open what the NAS encrypted? The stack's certificate and this key belong together only then */
export function canaryOpens(canary, keyPem, run = execFileSync) {
  const dir = mkdtempSync(join(tmpdir(), 'munni-backup-canary-'));
  try {
    const key = join(dir, 'key.pem');
    const sealed = join(dir, 'canary.cms');
    const plain = join(dir, 'canary.txt');
    writeFileSync(key, keyPem.endsWith('\n') ? keyPem : `${keyPem}\n`, { mode: 0o600 });
    writeFileSync(sealed, Buffer.from(canary.cms, 'base64'));
    try {
      run('openssl', ['cms', '-decrypt', '-binary', '-inform', 'DER', '-inkey', key, '-in', sealed, '-out', plain], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return false;
    }
    return createHash('sha256').update(readFileSync(plain)).digest('hex') === canary.sha;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** for a run that is not the alarm: one sentence on whether the key held here opens what the NAS encrypted */
export function pairVerdict(status, keyPem, { stack, opens = canaryOpens } = {}) {
  if (!status?.canary) return { ok: true, text: `Backup of ${stack}: the NAS holds no verified night yet, so there is nothing to open.` };
  if (!keyPem) return { ok: true, text: `Backup of ${stack}: this environment holds no BACKUP_KEY (the stack's Bootstrap mints the pair).` };
  if (opens(status.canary, keyPem)) return { ok: true, text: `Backup of ${stack}: the key held here opens what the NAS encrypted (last night: ${status.result?.night ?? 'none'}).` };
  return { ok: false, text: `Backup of ${stack}: THE KEY HELD HERE DOES NOT OPEN WHAT THE NAS ENCRYPTED. Right after a new pair that is so until the stack is deployed and has made its next night; otherwise deploy the stack after its Bootstrap.` };
}

const NIGHT = /^(latest|\d{4}-\d{2}-\d{2}(_\d{6})?)$/;
// all, vault, a database, or service/database: these land in a file a root script reads
const WHAT = /^(all|vault|[a-z_][a-z0-9_]*|[a-z][a-z0-9-]*\/[a-z_][a-z0-9_]*)$/;

export const RESTORE_MODES = ['check', 'rehearse', 'swap', 'fresh'];
/** the modes that end with the stack running on the night */
export const ontoLive = (mode) => mode === 'swap' || mode === 'fresh';
/** minutes all the restoring of a swap (or its rehearsal) may take when the request names none; restore.sh holds the same number */
export const SWAP_RESTORE_MINUTES = 180;
const limitOf = (limitMinutes) => {
  if (limitMinutes === undefined || limitMinutes === null || limitMinutes === '') return null;
  const n = Number(limitMinutes);
  // a GitHub job ends after six hours: a restore that needs longer is run on the NAS by hand
  if (!/^\d{2,3}$/.test(String(limitMinutes)) || n < 10 || n > 300) throw new Error(`"${limitMinutes}" is no limit for the restoring: whole minutes, 10 to 300`);
  return n;
};

/** the request the poller hands to restore.sh; throws on anything but the plain values. `devices`: what the apps do
 *  once the stack runs on the night, so it is only part of a swap or a fresh recovery. `limitMinutes`: how long the
 *  restoring beside the live databases may take, so it is part of those two and of a rehearsal; a check has limits
 *  of its own */
export function restoreRequest({ id, night = 'latest', database = 'all', mode = 'check', devices = 'recover', limitMinutes } = {}) {
  if (!/^[0-9a-z]{6,20}$/.test(String(id ?? ''))) throw new Error('a restore request needs an id of digits and small letters');
  if (!NIGHT.test(night)) throw new Error(`"${night}" is not a night: latest, or a folder name like 2026-12-26`);
  if (!WHAT.test(database)) throw new Error(`"${database}" names nothing to restore: all, vault, a database, or service/database`);
  if (!RESTORE_MODES.includes(mode)) throw new Error(`"${mode}" is not a mode: check, rehearse, swap or fresh`);
  if (devices !== 'recover' && devices !== 'rollback') throw new Error(`"${devices}" is no word for the apps: recover or rollback`);
  const limit = limitOf(limitMinutes);
  return `ID=${id}\nNIGHT=${night}\nDATABASE=${database}\nMODE=${mode}\n${ontoLive(mode) ? `DEVICES=${devices}\n` : ''}${mode !== 'check' && limit ? `LIMIT=${limit}\n` : ''}`;
}

/** minutes a run gives the NAS for the work of a request, a little over what the NAS allows itself
 *  (`restore.sh --limit`, the poller's hour for a check), so the NAS's own verdict comes first */
export function restoreRunMinutes(mode, limitMinutes) {
  const limit = limitOf(limitMinutes) ?? SWAP_RESTORE_MINUTES;
  if (ontoLive(mode)) return limit + 105;
  if (mode === 'rehearse') return limit + 15;
  return 70;
}

/** 20261226031500: readable in the names a swap leaves behind (<database>__before_<id>) */
export const requestId = (now = new Date()) => now.toISOString().replace(/\D/g, '').slice(0, 14);
/** the stamp a backup is asked for with: the run's own, the same in every attempt, so a job started again follows its first request */
export const backupStamp = (runId, now = new Date()) => (/^\d{4,18}$/.test(String(runId ?? '')) ? `run${runId}` : `${requestId(now)}.${runId ?? 'hand'}`);
/** a run's request carries the run's own id, the same in every attempt: a job that is started again asks for
 *  nothing new. By hand there is no run, and the moment names it */
export const restoreId = (runId, now = new Date()) => (/^\d{4,18}$/.test(String(runId ?? '')) ? `run${runId}` : requestId(now));
