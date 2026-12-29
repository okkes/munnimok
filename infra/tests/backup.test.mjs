import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { scratchPlatforms, fakeGh, nasStub, PLATFORMS } from './fixture.mjs';

const fx = scratchPlatforms();
const gh = fakeGh();
const { MANIFEST, BACKUP_PAIR, backupPair, backupKeyItem, generateValue, ensureSecrets, entriesFor, verifySecrets } = await import('../modules/secrets.mjs');
const { renderStack, templatePlaceholders } = await import('../modules/render.mjs');
const { loadStack, BACKUP_DEFAULTS, backupChange, backupWords, nasClockWords, parseNasClock } = await import('../modules/stack.mjs');
const { stampKey, parseBackupStatus, parseRestoreStatus, backupProblems, pairVerdict, restoreRequest, requestId, restoreId, SWAP_RESTORE_MINUTES } = await import('../modules/backup.mjs');
test.after(() => { gh.cleanup(); fx.cleanup(); });

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const envOf = (name) => { renderStack(loadStack(name)); return fx.readRendered(name, `.env.${name}`); };

test('the backup pair: a private key and its certificate as one line, minted together for every nas stack and for no local one; one missing or one rotated re-mints both, and nothing else is touched', () => {
  const calls = [];
  const fake = (stack) => { calls.push(stack); return { key: `KEY ${calls.length}`, cert: `CERT${calls.length}` }; };
  assert.deepEqual(MANIFEST.secrets.filter((s) => BACKUP_PAIR.includes(s.name)).map((s) => [s.name, s.owner, s.scope, s.platforms.join()]), [['BACKUP_KEY', 'generated', 'stack', 'nas'], ['BACKUP_CERT', 'generated', 'stack', 'nas']]);
  assert.throws(() => generateValue('BACKUP_KEY'), /pair/);
  assert.ok(!entriesFor(loadStack('munni-lcl-dev')).some((e) => BACKUP_PAIR.includes(e.name)), 'a computer\'s own stacks are not backed up');

  const prod = loadStack('munni-nas-prod');
  gh.seed('nas-prod', { secrets: { POSTGRES_PASSWORD: 'from before the backups' } });
  assert.ok(!verifySecrets(prod).missing.some((n) => BACKUP_PAIR.includes(n)), 'a stack whose Bootstrap has not run since verifies and deploys as before: it has no backup yet, and the Backup workflow is what says so');
  const first = ensureSecrets(prod, { mintBackupPair: fake });
  assert.ok(BACKUP_PAIR.every((n) => first.minted.includes(n)));
  assert.deepEqual([first.values.BACKUP_KEY, first.values.BACKUP_CERT], ['KEY 1', 'CERT1'], 'both come back, so the same run files the key in the vault');
  assert.deepEqual([gh.secrets('nas-prod').BACKUP_KEY, gh.secrets('nas-prod').BACKUP_CERT], ['KEY 1', 'CERT1']);
  assert.deepEqual(calls, ['munni-nas-prod']);
  assert.deepEqual(ensureSecrets(prod, { mintBackupPair: fake }).minted, [], 'a pair that is there stays');
  const rotated = ensureSecrets(prod, { rotate: ['BACKUP_CERT'], mintBackupPair: fake });
  assert.deepEqual(rotated.minted, ['BACKUP_KEY', 'BACKUP_CERT'], 'never one without the other');
  assert.deepEqual([gh.secrets('nas-prod').BACKUP_KEY, gh.secrets('nas-prod').BACKUP_CERT], ['KEY 2', 'CERT2']);

  const shared = ensureSecrets(loadStack('munni-nas-shared'), { mintBackupPair: fake });
  assert.ok(shared.minted.includes('BACKUP_KEY'), 'the shared stack (the vault, GlitchTip) has a pair of its own');
  assert.equal(gh.secrets('nas-shared').BACKUP_KEY, 'KEY 3');
  assert.equal(gh.secrets('nas-prod').BACKUP_KEY, 'KEY 2', 'one stack\'s pair is not another\'s');
  const local = ensureSecrets(loadStack('munni-lcl-dev'), { mintBackupPair: fake });
  assert.ok(!local.minted.some((n) => BACKUP_PAIR.includes(n)));
  assert.equal(calls.length, 3);
});

test('backupPair: openssl makes the key and a certificate that never needs renewing; the certificate travels as one line of base64 with nothing around it', () => {
  const ran = [];
  const pair = backupPair('munni-nas-prod', (cmd, args) => {
    ran.push([cmd, ...args]);
    const out = (flag) => args[args.indexOf(flag) + 1];
    // what openssl would write, in its shapes
    writeFileSync(out('-keyout'), '-----BEGIN PRIVATE KEY-----\nAAAA\nBBBB\n-----END PRIVATE KEY-----\n');
    writeFileSync(out('-out'), '-----BEGIN CERTIFICATE-----\nMIIB\nCCCC\n-----END CERTIFICATE-----\n');
  });
  assert.equal(pair.cert, 'MIIBCCCC');
  assert.match(pair.key, /^-----BEGIN PRIVATE KEY-----\nAAAA\nBBBB\n-----END PRIVATE KEY-----\n$/);
  assert.deepEqual(ran[0].slice(0, 9), ['openssl', 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '36500', '-subj']);
  assert.equal(ran[0][9], '/CN=munni backup munni-nas-prod');
  const note = backupKeyItem('munni-nas-prod', pair.key);
  assert.deepEqual([note.name, note.kind], ['Backup key (munni-nas-prod)', 'note']);
  assert.ok(note.notes.includes(pair.key) && note.notes.includes('openssl cms -decrypt'), 'the note says how the key opens a file, and holds it');
});

test('the env template of a nas stack names the certificate, the folder, the hour and the days the backup script reads; the platform config can move them; a computer\'s own stack has none', () => {
  for (const name of ['munni-nas-prod', 'munni-nas-shared']) {
    const env = envOf(name);
    assert.match(env, /^BACKUP_CERT=\$\{BACKUP_CERT\}$/m, `${name}: CI fills the certificate in`);
    assert.match(env, /^BACKUP_ROOT=\/backups\/munni$/m);
    assert.match(env, /^BACKUP_HOUR=3$/m);
    assert.match(env, /^BACKUP_KEEP=7$/m);
    assert.ok(templatePlaceholders(loadStack(name)).includes('BACKUP_CERT'));
    assert.ok(!env.includes('BACKUP_KEY'), 'the key that opens the nights never reaches the NAS');
  }
  assert.deepEqual(BACKUP_DEFAULTS, { folder: '/backups/munni', hour: 3, keep: 7 });
  assert.ok(!envOf('munni-lcl-dev').includes('BACKUP_'));

  const nas = PLATFORMS.nas.platform;
  fx.writePlatform({ ...nas, backup: { folder: '/vault/nights', hour: 23, keep: 14 } });
  const moved = envOf('munni-nas-prod');
  assert.match(moved, /^BACKUP_ROOT=\/vault\/nights$/m);
  assert.match(moved, /^BACKUP_HOUR=23$/m);
  assert.match(moved, /^BACKUP_KEEP=14$/m);
  fx.writePlatform({ ...nas, backup: { keep: 30 } });
  assert.match(envOf('munni-nas-prod'), /^BACKUP_ROOT=\/backups\/munni$/m, 'what is not named keeps its default');
  for (const [bad, why] of [[{ folder: '/backups/$(reboot)' }, /backup\.folder/], [{ folder: 'backups' }, /backup\.folder/], [{ folder: '/backups/../etc' }, /backup\.folder/], [{ hour: 24 }, /backup\.hour/], [{ hour: '3' }, /backup\.hour/], [{ keep: 0 }, /backup\.keep/]]) {
    fx.writePlatform({ ...nas, backup: bad });
    assert.throws(() => loadStack('munni-nas-prod'), why, `${JSON.stringify(bad)} never reaches a file a root script reads`);
  }
  fx.writePlatform(nas);
});

test('#860: the plan in words a person reads — once a night from an hour on the NAS\'s clock, so many days kept, and where', () => {
  assert.equal(backupWords(BACKUP_DEFAULTS), 'Backups: every stack once a night, from 03:00 on the NAS\'s clock; the last 7 days are kept, under /backups/munni on the NAS.');
  assert.equal(backupWords({ folder: '/vault/nights', hour: 23, keep: 1 }), 'Backups: every stack once a night, from 23:00 on the NAS\'s clock; only the last day is kept, under /vault/nights on the NAS.');
});

test('#860: the hour and the days kept can be changed, each checked like the platform file is; the folder stays; what is not an hour or a number of days is refused in words', () => {
  assert.deepEqual(backupChange(BACKUP_DEFAULTS, { hour: 1, keep: 14 }), { folder: '/backups/munni', hour: 1, keep: 14 });
  assert.deepEqual(backupChange(BACKUP_DEFAULTS, { hour: '23', keep: ' 30 ' }), { folder: '/backups/munni', hour: 23, keep: 30 }, 'a form sends text');
  assert.deepEqual(backupChange({ folder: '/vault/nights', hour: 2, keep: 9 }, { keep: 3 }), { folder: '/vault/nights', hour: 2, keep: 3 }, 'what is not named stays');
  assert.deepEqual(backupChange(BACKUP_DEFAULTS, {}), BACKUP_DEFAULTS);
  for (const hour of [24, -1, '3.5', 'three', '', null]) assert.throws(() => backupChange(BACKUP_DEFAULTS, { hour }), /is not an hour \(0-23\)/, String(hour));
  for (const keep of [0, 366, '7 days', '1e2', '', null, 2.5]) assert.throws(() => backupChange(BACKUP_DEFAULTS, { keep }), /is not a number of days \(1-365\)/, String(keep));
});

test('#860: the NAS says which clock its nights run on — one line with the zone and its distance from UTC; anything else is no clock', () => {
  assert.deepEqual(parseNasClock('1798254000 +0100 CET\n'), { at: 1798254000, offset: '+01:00', zone: 'CET' });
  assert.equal(nasClockWords(parseNasClock('1798254000 +0100 CET')), 'CET, UTC+01:00');
  assert.equal(nasClockWords(parseNasClock('1798254000 -0330 NST')), 'NST, UTC-03:30');
  assert.equal(nasClockWords(parseNasClock('1798254000 +0200 +02')), 'UTC+02:00', 'a clock that names its zone by the offset says it once');
  for (const raw of ['', null, 'CET', '1798254000 CET', '1798254000 +01 CET', '<html>no such file</html>']) assert.equal(parseNasClock(raw), null, String(raw));
  assert.equal(nasClockWords(null), null);
});

test('the status a backup leaves: its lines, its verdict and the file CI opens; what is wrong with it is said in sentences', () => {
  const raw = [
    '2026-12-26 03:00:01 backup of munni-nas-prod started',
    '2026-12-26 03:00:09 postgres-prod/munni: RESTORED and counted, 64 tables, every count equal to the live one',
    '2026-12-26 03:00:12 BACKUP VERIFIED: munni-nas-prod/2026-12-26',
    `CANARY ${'ab'.repeat(32)} TUlJQg==`,
    'RESULT ok 1798254012 munni-nas-prod 2026-12-26 73400320 9',
    '',
  ].join('\r\n');
  const s = parseBackupStatus(raw);
  assert.equal(s.lines.length, 3, 'the script\'s own lines, without the two a program reads');
  assert.deepEqual(s.result, { verdict: 'ok', at: 1798254012, stack: 'munni-nas-prod', night: '2026-12-26', bytes: 73400320, files: 9 });
  assert.deepEqual(s.canary, { sha: 'ab'.repeat(32), cms: 'TUlJQg==' });
  const now = 1798254012 * 1000;
  assert.deepEqual(backupProblems(s, { stack: 'munni-nas-prod', now: now + 3 * 3600e3 }), []);
  assert.match(backupProblems(s, { stack: 'munni-nas-prod', now: now + 31 * 3600e3 })[0], /finished 31 hours ago \(more than 30\)/);
  assert.match(backupProblems(s, { stack: 'munni-nas-dev', now })[0], /is of munni-nas-prod, not of munni-nas-dev/);
  assert.match(backupProblems({ ...s, canary: null }, { stack: 'munni-nas-prod', now })[0], /no file to open/);
  const failed = parseBackupStatus('2026-12-26 03:00:09 postgres-prod/munni: THE DUMP FAILED\nRESULT failed 1798254012 munni-nas-prod - 0 0\n');
  assert.equal(failed.result.night, null);
  assert.match(backupProblems(failed, { stack: 'munni-nas-prod', now })[0], /NOT verified/);
  assert.match(backupProblems(parseBackupStatus(''), { stack: 'munni-nas-prod', now })[0], /no verdict/);
  assert.match(backupProblems(parseBackupStatus('RESULT ok nonsense'), { stack: 'munni-nas-prod', now })[0], /no verdict/, 'a line that is no verdict is none');
  // a verify's one sentence: only a key that does not open the file is a warning
  const tried = [];
  const opens = (answer) => (canary, key) => { tried.push([canary.cms, key]); return answer; };
  assert.deepEqual(pairVerdict(s, 'KEY', { stack: 'munni-nas-prod', opens: opens(true) }), { ok: true, text: 'Backup of munni-nas-prod: the key held here opens what the NAS encrypted (last night: 2026-12-26).' });
  assert.deepEqual(tried, [['TUlJQg==', 'KEY']]);
  const wrong = pairVerdict(s, 'KEY', { stack: 'munni-nas-prod', opens: opens(false) });
  assert.equal(wrong.ok, false);
  assert.match(wrong.text, /DOES NOT OPEN/);
  for (const [status, key, says] of [[parseBackupStatus(''), 'KEY', /no verified night yet/], [failed, 'KEY', /no verified night yet/], [s, '', /holds no BACKUP_KEY/]]) {
    const quiet = pairVerdict(status, key, { stack: 'munni-nas-prod', opens: () => { throw new Error('nothing to try'); } });
    assert.equal(quiet.ok, true);
    assert.match(quiet.text, says);
  }
  assert.deepEqual(parseRestoreStatus('2026-12-26 12:00:00 RESTORE DONE (check): night 2026-12-25\nRESULT ok 1798286400 munni-nas-prod 20261226120000 check\n').result, { verdict: 'ok', at: 1798286400, stack: 'munni-nas-prod', id: '20261226120000', mode: 'check' });
  assert.equal(parseRestoreStatus('RESULT failed 1798286400 munni-nas-prod 20261226120000 -\n').result.mode, null);
});

test('a restore request holds a few plain values and nothing else: what a root script reads is never free text', () => {
  assert.equal(restoreRequest({ id: '20261226120000' }), 'ID=20261226120000\nNIGHT=latest\nDATABASE=all\nMODE=check\n');
  assert.equal(restoreRequest({ id: '20261226120000', night: '2026-12-25_031500', database: 'postgres-prod/munni', mode: 'swap' }), 'ID=20261226120000\nNIGHT=2026-12-25_031500\nDATABASE=postgres-prod/munni\nMODE=swap\nDEVICES=recover\n');
  assert.match(restoreRequest({ id: 'abc123', mode: 'swap' }), /^DEVICES=recover$/m, 'a swap says what the apps do: send back what they hold, unless told otherwise');
  assert.match(restoreRequest({ id: 'abc123', mode: 'swap', devices: 'rollback' }), /^DEVICES=rollback$/m);
  assert.throws(() => restoreRequest({ id: 'abc123', mode: 'swap', devices: 'recover\nMODE=check' }), /no word for the apps/);
  for (const database of ['vault', 'munni', 'logto']) assert.match(restoreRequest({ id: 'abc123', database }), new RegExp(`^DATABASE=${database}$`, 'm'));
  for (const bad of [{ id: '' }, { id: 'a b' }, { id: 'abc123', night: '../etc' }, { id: 'abc123', night: '2026-12-25\nMODE=swap' }, { id: 'abc123', database: 'munni; drop' }, { id: 'abc123', database: 'Munni' }, { id: 'abc123', mode: 'wipe' }]) {
    assert.throws(() => restoreRequest(bad), /restore request|is not a night|names nothing|is not a mode/, JSON.stringify(bad));
  }
  assert.equal(stampKey('munni-nas-prod'), 'NAS_PROD');
  assert.equal(stampKey('munni-nas-shared'), 'NAS_SHARED');
  assert.equal(requestId(new Date('2026-12-26T03:15:09.123Z')), '20261226031509');
  // a run's request is named after the run, the same in every attempt; by hand the moment names it
  assert.equal(restoreId('20549876543'), 'run20549876543');
  assert.equal(restoreId(undefined, new Date('2026-12-26T03:15:09.123Z')), '20261226031509');
  assert.equal(restoreId('7; reboot', new Date('2026-12-26T03:15:09.123Z')), '20261226031509');
  assert.match(restoreRequest({ id: restoreId('20549876543'), mode: 'swap' }), /^ID=run20549876543$/m);
});

test('a restore request can name how long the restoring may take: for a swap and its rehearsal, in whole minutes a run can still follow; a check has none', () => {
  assert.equal(restoreRequest({ id: 'abc123', mode: 'rehearse' }), 'ID=abc123\nNIGHT=latest\nDATABASE=all\nMODE=rehearse\n', 'a rehearsal swaps nothing, so it says nothing to the apps');
  assert.equal(restoreRequest({ id: 'abc123', mode: 'rehearse', limitMinutes: '45' }), 'ID=abc123\nNIGHT=latest\nDATABASE=all\nMODE=rehearse\nLIMIT=45\n');
  assert.equal(restoreRequest({ id: 'abc123', mode: 'swap', limitMinutes: 240 }), 'ID=abc123\nNIGHT=latest\nDATABASE=all\nMODE=swap\nDEVICES=recover\nLIMIT=240\n');
  assert.ok(!restoreRequest({ id: 'abc123', mode: 'swap' }).includes('LIMIT'), 'none named: the script\'s own');
  assert.ok(!restoreRequest({ id: 'abc123', mode: 'swap', limitMinutes: '' }).includes('LIMIT'), 'an input left empty');
  assert.ok(!restoreRequest({ id: 'abc123', mode: 'check', limitMinutes: 45 }).includes('LIMIT'), 'a variable that holds a limit for every run does not reach a check');
  for (const bad of [9, 301, '45.5', '1e2', '45\nMODE=swap', '045x', -30]) assert.throws(() => restoreRequest({ id: 'abc123', mode: 'swap', limitMinutes: bad }), /is no limit for the restoring/, String(bad));
  assert.equal(SWAP_RESTORE_MINUTES, 180);
  // a fresh recovery ends with the stack on the night, as a swap does: the same word for the apps, the same limit
  assert.equal(restoreRequest({ id: 'abc123', mode: 'fresh', limitMinutes: 60 }), 'ID=abc123\nNIGHT=latest\nDATABASE=all\nMODE=fresh\nDEVICES=recover\nLIMIT=60\n');
});

test('the workflows: every deploy carries both scripts and the certificate, the Bootstrap carries the key into the vault; the check runs every morning and by hand, the restore by hand only and never beside a deploy of its stack', () => {
  const deploy = read('.github/workflows/deploy-nas.yml');
  assert.match(deploy, /cp "\$SRC\/docker-compose\.\$STACK\.yml" deploy\/update\.sh deploy\/nas\/backup\.sh deploy\/nas\/restore\.sh "\$STAGE\/"/);
  assert.match(deploy, /^ {10}BACKUP_CERT: \$\{\{ secrets\.BACKUP_CERT \}\}$/m);
  assert.ok(!deploy.includes('BACKUP_KEY'), 'a deploy never holds the key');
  const iac = read('.github/workflows/iac.yml');
  assert.match(iac, /^ {10}BACKUP_KEY: \$\{\{ secrets\.BACKUP_KEY \}\}$/m);
  assert.match(iac, /^ {8}if: \$\{\{ github\.event_name == 'push' \|\| inputs\.verify_only == true \}\}\n {8}run: node infra\/ci\/backup\.mjs pair --stack "\$STACK"$/m, 'a verify says whether the key opens the last night; an apply, which may just have minted a pair, does not');

  const backup = read('.github/workflows/backup.yml');
  assert.match(backup, /^ {2}schedule:\n(?: {4}#.*\n)* {4}- cron: '\d+ \d+ \* \* \*'$/m);
  assert.match(backup, /^ {2}workflow_dispatch:$/m);
  assert.match(backup, /^ {4}environment: \$\{\{ matrix\.environment \}\}$/m, 'each stack is read with its own key');
  assert.match(backup, /node infra\/ci\/backup\.mjs "\$COMMAND" --stack "\$STACK"/);
  const restore = read('.github/workflows/restore.yml');
  assert.match(restore, /^on:\n {2}workflow_dispatch:$/m);
  assert.ok(!/^ {2}(schedule|push|workflow_run|pull_request):/m.test(restore), 'somebody starts it');
  assert.match(restore, /^ {6}group: deploy-\$\{\{ matrix\.stack \}\}$/m);
  assert.match(restore, /^ {8}options: \[check, rehearse, swap, fresh\]\n {8}default: check$/m, 'the careful mode unless somebody picks another');
  assert.match(restore, /^ {10}LIMIT: \$\{\{ inputs\.limit \|\| vars\.RESTORE_LIMIT_MINUTES \}\}$/m, 'the limit of this run, else the repository\'s, else the script\'s own');
  assert.match(restore, /node infra\/ci\/backup\.mjs restore .* --limit-minutes "\$LIMIT"$/m);
  for (const wf of [backup, restore]) {
    assert.ok(!wf.includes('toJSON(secrets)'), 'secrets are named one by one');
    assert.deepEqual([...new Set([...wf.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]))].sort(), ['BACKUP_KEY', 'SYNOLOGY_PASS', 'SYNOLOGY_PATH', 'SYNOLOGY_URL', 'SYNOLOGY_USER']);
    assert.match(wf, /^permissions:\n {2}contents: read$/m);
  }
});

// ---- a request is followed like a deploy (#851): the NAS says what it is doing, and each part has its own limit

async function ask(command, files, flags = [], run = '77') {
  const nas = await nasStub(files);
  try {
    const done = await promisify(execFile)('node', [fileURLToPath(new URL('../ci/backup.mjs', import.meta.url)), command, '--stack', 'munni-nas-prod', '--poll-seconds', '0.05', ...flags], {
      encoding: 'utf8',
      env: { ...process.env, SYNOLOGY_URL: nas.url, SYNOLOGY_USER: 'deploy', SYNOLOGY_PASS: 'pw', SYNOLOGY_PATH: '/docker/munni-nas/published', GITHUB_RUN_ID: run, GITHUB_STEP_SUMMARY: '', BACKUP_KEY: 'KEY' },
    });
    return { status: 0, log: `${done.stdout}\n${done.stderr}`, sent: nas.sent };
  } catch (e) {
    return { status: e.code, log: `${e.stdout}\n${e.stderr}`, sent: nas.sent };
  } finally {
    await nas.close();
  }
}

test('a backup asked for while the NAS deploys waits its turn and says so, is followed while the NAS works on it, and ends on the note the NAS leaves; then the verdict is read', async () => {
  let looks = 0;
  const r = await ask('request', (sent) => {
    looks += 1;
    const stamp = (sent.BACKUP_NAS_PROD ?? '').trim();
    if (looks < 6) return { 'operation.txt': 'NOW deploy munni-nas-dev abc.1 1798254000\n' };
    if (looks < 12) return { 'operation.txt': 'NOW backup munni-nas-prod - 1798254300\n' };
    return { 'operation.txt': 'NOW idle - - 1798254500\n', '.backup-asked_munni-nas-prod': `${stamp}\n`, 'backup-status_munni-nas-prod.txt': 'RESULT failed 1798254500 munni-nas-prod - 0 0\n' };
  });
  assert.match(r.sent.BACKUP_NAS_PROD, /^\d{14}\.77\n$/, 'the request is a stamp of its own');
  assert.match(r.log, /the NAS is busy with the deploy of munni-nas-dev: this waits its turn/);
  assert.match(r.log, /the NAS is working on it/);
  assert.match(r.log, /waited \d+ s for its turn, then the NAS worked on it for \d+ s/);
  assert.match(r.log, /::error title=Backup of munni-nas-prod::the last backup was NOT verified/, 'the verdict the NAS left is what counts');
  assert.equal(r.status, 1);
});

test('#870: the morning check reads the night\'s own verdict, whatever was asked for since; a request reads its own; a NAS from before the two were told apart is read as it was', async () => {
  const at = Math.floor(Date.now() / 1000) - 600;
  const line = (verdict, night) => `RESULT ${verdict} ${at} munni-nas-prod ${night} ${verdict === 'ok' ? '10 2' : '0 0'}\n`;
  const hidden = await ask('check', () => ({ 'backup-status-night_munni-nas-prod.txt': line('failed', '-'), 'backup-status_munni-nas-prod.txt': line('ok', '2026-12-29_140000'), 'backup-status-asked_munni-nas-prod.txt': line('ok', '2026-12-29_140000') }));
  assert.equal(hidden.status, 1, 'a good backup somebody asked for after it does not hide a night that failed');
  assert.match(hidden.log, /### Backup of munni-nas-prod \(the night\)/);
  assert.match(hidden.log, /the last backup was NOT verified/);

  const blamed = await ask('check', () => ({ 'backup-status-night_munni-nas-prod.txt': line('ok', '2026-12-29'), 'backup-status_munni-nas-prod.txt': line('failed', '-'), 'backup-status-asked_munni-nas-prod.txt': line('failed', '-') }));
  assert.ok(!/NOT verified/.test(blamed.log), 'a failed one somebody asked for is not laid at the night\'s door');
  assert.match(blamed.log, /verified: 2026-12-29,/);

  const older = await ask('check', () => ({ 'backup-status_munni-nas-prod.txt': line('failed', '-') }));
  assert.match(older.log, /the last backup was NOT verified/, 'one status for both: that one is read');

  let looks = 0;
  const own = await ask('request', (sent) => {
    looks += 1;
    const stamp = (sent.BACKUP_NAS_PROD ?? '').trim();
    if (looks < 6) return { 'operation.txt': 'NOW backup munni-nas-prod night 1798254300\n' };
    if (looks < 10) return { 'operation.txt': 'NOW backup munni-nas-prod asked 1798254600\n' };
    return { 'operation.txt': 'NOW idle - - 1798254900\n', '.backup-asked_munni-nas-prod': `${stamp}\n`, 'backup-status-night_munni-nas-prod.txt': line('ok', '2026-12-29'), 'backup-status-asked_munni-nas-prod.txt': line('failed', '-'), 'backup-status_munni-nas-prod.txt': line('ok', '2026-12-29') };
  });
  assert.match(own.log, /the NAS is busy with the backup of munni-nas-prod: this waits its turn/, 'the night of the same stack is not the request\'s own work');
  assert.match(own.log, /### Backup of munni-nas-prod \(the one asked for\)/);
  assert.equal(own.status, 1, 'its own verdict counts, not the night\'s');
});

test('a request whose turn does not come is red with what the NAS was doing; one the NAS never ends is red after the limit of the work, which starts when the NAS does', async () => {
  const queued = await ask('request', () => ({ 'operation.txt': 'NOW restore munni-nas-shared 20261227081340 1798254000\n' }), ['--wait-minutes', '0.005']);
  assert.equal(queued.status, 1);
  assert.match(queued.log, /::error title=Backup of munni-nas-prod could not be confirmed::after \d+ s \(the limit, --wait-minutes\) its turn had not come: the NAS is busy with the restore of munni-nas-shared.*This is no verdict on the backup.*Start this job again to keep following it: nothing is asked for twice/);

  let looks = 0;
  const stuck = await ask('restore', (sent) => {
    looks += 1;
    const id = /^ID=(\w+)$/m.exec(sent.RESTORE_NAS_PROD ?? '')?.[1];
    return { 'operation.txt': looks < 5 ? 'NOW idle - - 1798254000\n' : `NOW restore munni-nas-prod ${id} 1798254300\n` };
  }, ['--mode', 'check', '--run-minutes', '0.005']);
  assert.equal(stuck.status, 1);
  assert.match(stuck.sent['restore-munni-nas-prod.key'], /^KEY\n$/);
  assert.match(stuck.log, /::error title=Restore of munni-nas-prod could not be confirmed::the NAS started on it and had not ended it after \d+ s \(the limit, --run-minutes\); it may still be running\. This is no verdict on the restore.*Start this job again to keep following it: nothing is asked for twice/);
});

test('#851: a backup job that is started again follows the request of its first attempt — answered, in work or still waiting its turn — and asks for no second backup', async () => {
  const RUN = '20549876543';
  const at = Math.floor(Date.now() / 1000) - 60;
  const GOOD = `RESULT ok ${at} munni-nas-prod 2026-12-29_140000 10 2\n`;
  const first = await ask('request', (sent) => (sent.BACKUP_NAS_PROD ? { 'operation.txt': 'NOW idle - - 1798254500\n', '.backup-asked_munni-nas-prod': sent.BACKUP_NAS_PROD, 'backup-status-asked_munni-nas-prod.txt': GOOD } : { 'operation.txt': 'NOW idle - - 1798254500\n' }), [], RUN);
  assert.equal(first.sent.BACKUP_NAS_PROD, `run${RUN}\n`, 'the request carries the run, the same in every attempt');

  const answered = await ask('request', () => ({ 'operation.txt': 'NOW idle - - 1798254500\n', '.backup-asked_munni-nas-prod': `run${RUN}\n`, 'backup-status-asked_munni-nas-prod.txt': GOOD }), [], RUN);
  assert.deepEqual(Object.keys(answered.sent), [], 'nothing is asked for a second time');
  assert.match(answered.log, /::notice title=Backup of munni-nas-prod: nothing sent::the NAS has answered request run20549876543 already/);
  assert.match(answered.log, /verified: 2026-12-29_140000,/);

  let looks = 0;
  const waiting = await ask('request', () => {
    looks += 1;
    if (looks < 5) return { 'operation.txt': 'NOW deploy munni-nas-dev abc.1 1798254000\n', 'published/BACKUP_NAS_PROD': `run${RUN}\n` };
    return { 'operation.txt': 'NOW idle - - 1798254500\n', '.backup-asked_munni-nas-prod': `run${RUN}\n`, 'backup-status-asked_munni-nas-prod.txt': GOOD };
  }, [], RUN);
  assert.deepEqual(Object.keys(waiting.sent), [], 'a request that still waits its turn is not sent again');
  assert.match(waiting.log, /the NAS holds request run20549876543 already/);
  assert.match(waiting.log, /the NAS is busy with the deploy of munni-nas-dev: this waits its turn/);

  const working = await ask('request', () => ({ 'operation.txt': 'NOW backup munni-nas-prod asked 1798254300\n', 'published/BACKUP_NAS_PROD': `run${RUN}\n` }), ['--run-minutes', '0.005'], RUN);
  assert.deepEqual(Object.keys(working.sent), []);
  assert.match(working.log, /::error title=Backup of munni-nas-prod could not be confirmed::the NAS started on it and had not ended it/);
});

test('a restore job that is started again follows the request of its first attempt and sends nothing; a rehearsal carries its limit to the NAS and the run waits that long and a little', async () => {
  const RUN = '20549876543';
  const answered = { '.restore-done_munni-nas-prod': `run${RUN}\n`, 'operation.txt': 'NOW idle - - 1798254500\n', 'restore-status_munni-nas-prod.txt': `2026-12-27 12:00:00 RESTORE DONE (swap): night 2026-12-27\nRESULT ok 1798254400 munni-nas-prod run${RUN} swap\n` };
  const again = await ask('restore', () => answered, ['--mode', 'swap', '--confirm', 'munni-nas-prod'], RUN);
  assert.equal(again.status, 0, again.log);
  assert.deepEqual(Object.keys(again.sent), [], 'neither the request nor the key travels a second time');
  assert.match(again.log, /::notice title=Restore of munni-nas-prod: nothing sent::the NAS has answered request run20549876543 already/);
  assert.match(again.log, /Done: the stack runs on the night/);

  const running = await ask('restore', () => ({ 'operation.txt': `NOW restore munni-nas-prod run${RUN} 1798254300\n` }), ['--mode', 'swap', '--confirm', 'munni-nas-prod', '--run-minutes', '0.005'], RUN);
  assert.deepEqual(Object.keys(running.sent), [], 'a swap the NAS is in the middle of is not asked for again');
  assert.match(running.log, /the NAS is working on request run20549876543 already/);

  const rehearsal = await ask('restore', (sent) => {
    const id = /^ID=(\w+)$/m.exec(sent.RESTORE_NAS_PROD ?? '')?.[1];
    return id ? { '.restore-done_munni-nas-prod': `${id}\n`, 'operation.txt': 'NOW idle - - 1798254500\n', 'restore-status_munni-nas-prod.txt': `2026-12-27 12:40:00 REHEARSED: a swap of this night would spend about 37 min 12 s restoring beside the live databases (its limit: 45 min)\nRESULT ok 1798254400 munni-nas-prod ${id} rehearse\n` } : {};
  }, ['--mode', 'rehearse', '--limit-minutes', '45'], RUN);
  assert.equal(rehearsal.status, 0, rehearsal.log);
  assert.equal(rehearsal.sent.RESTORE_NAS_PROD, `ID=run${RUN}\nNIGHT=latest\nDATABASE=all\nMODE=rehearse\nLIMIT=45\n`);
  assert.match(rehearsal.log, /would spend about 37 min 12 s restoring/);
  assert.match(rehearsal.log, /Done: the lines above say how long a swap of this night would spend restoring\. Nothing live was touched\./);

  const unsure = await ask('restore', () => ({}), ['--mode', 'fresh'], RUN);
  assert.equal(unsure.status, 1);
  assert.match(unsure.log, /::error title=Restore of munni-nas-prod::a fresh recovery replaces live data: type the stack's name \(munni-nas-prod\) in "confirm" to mean it/);
  assert.deepEqual(Object.keys(unsure.sent), []);

  const odd = await ask('restore', () => ({}), ['--mode', 'swap', '--confirm', 'munni-nas-prod', '--limit-minutes', '5'], RUN);
  assert.notEqual(odd.status, 0);
  assert.deepEqual(Object.keys(odd.sent), [], 'a limit that is none sends nothing');
});
