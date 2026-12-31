import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { backupPair } from '../modules/secrets.mjs';
import { canaryOpens, parseBackupStatus, parseRestoreStatus, restoreRequest, restoreRunMinutes } from '../modules/backup.mjs';
import { parseOperations } from '../modules/nasOps.mjs';

const BACKUP = new URL('../../deploy/nas/backup.sh', import.meta.url);
const RESTORE = new URL('../../deploy/nas/restore.sh', import.meta.url);
const APPLY = new URL('../../deploy/nas/apply.sh', import.meta.url);
const STACK = 'munni-nas-prod';
const COMPOSE = `docker-compose.${STACK}.yml`;
const posix = (p) => p.replaceAll('\\', '/');
const REAL_DATE = execFileSync('sh', ['-c', 'command -v date'], { encoding: 'utf8' }).trim();
const REAL_SLEEP = execFileSync('sh', ['-c', 'command -v sleep'], { encoding: 'utf8' }).trim();

// one real pair for the file: the scripts encrypt and open with the real openssl
const PAIR = backupPair(STACK);
const OTHER = backupPair('munni-nas-other');

// what pg_dumpall --globals-only writes for a server whose sign-in service keeps roles of its own (made-up hashes)
const ROLES = [
  'CREATE ROLE logto_tenant_logto;',
  'ALTER ROLE logto_tenant_logto WITH NOSUPERUSER INHERIT NOCREATEROLE NOCREATEDB NOLOGIN NOREPLICATION NOBYPASSRLS;',
  'CREATE ROLE logto_tenant_logto_admin;',
  'ALTER ROLE logto_tenant_logto_admin WITH NOSUPERUSER INHERIT NOCREATEROLE NOCREATEDB LOGIN NOREPLICATION NOBYPASSRLS PASSWORD \'SCRAM-SHA-256$4096:made-up\';',
  'CREATE ROLE munni;',
  'ALTER ROLE munni WITH SUPERUSER INHERIT CREATEROLE CREATEDB LOGIN REPLICATION BYPASSRLS PASSWORD \'SCRAM-SHA-256$4096:of-the-server-that-is-gone\';',
  'GRANT logto_tenant_logto TO logto_tenant_logto_admin WITH INHERIT TRUE GRANTED BY munni;',
  '',
].join('\n');

// docker as the scripts see it: a postgres service that lists its databases, dumps and counts them, a throwaway
// server that counts what was restored into it, and a vault that hands its data out as an archive.
// FAKE_FIRST_START: the throwaway server's first start lasts that many looks; it answers on its socket meanwhile,
// on its address only afterwards, and a restore begun during it is cut off as on the real image
const FAKE_DOCKER = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
D="$FAKE_DIR"
db=""; prev=""
for a in "$@"; do [ "$prev" = "-d" ] && db="$a"; prev="$a"; done
case "$*" in
  *"select datname from pg_database"*) cat "$D/databases" ;;
  *pg_dumpall*) cat "$D/roles.sql" ;;
  *query_to_xml*)
    f="$D/live.$db.counts"
    case "$*" in "exec munni-"*) [ -f "$D/drill.$db.counts" ] && f="$D/drill.$db.counts" ;; esac
    # a database restored beside the live one holds what its dump held
    [ -f "$f" ] || f="$D/drill.\${db%%__*}.counts"
    [ -f "$f" ] || f="$D/live.\${db%%__*}.counts"
    cat "$f" ;;
  *" pg_dump "*)
    printf 'PGDMP of %s\\n' "$db"
    [ -f "$D/live.$db.counts.next" ] && mv "$D/live.$db.counts.next" "$D/live.$db.counts"
    [ "$db" = "$FAKE_DUMP_FAILS" ] && exit 1 ;;
  *" pg_restore "*) cat > /dev/null; if [ -n "$FAKE_FIRST_START" ] && [ "$(cat "$D/address-asked" 2>/dev/null || echo 0)" -le "$FAKE_FIRST_START" ]; then exit 1; fi; if [ -n "$FAKE_RESTORE_HANGS" ]; then exec "$FAKE_REAL_SLEEP" 30; fi; if [ -n "$FAKE_RESTORE_TAKES" ]; then "$FAKE_REAL_SLEEP" "$FAKE_RESTORE_TAKES"; fi; [ -n "$FAKE_RESTORE_FAILS" ] && exit 1 ;;
  "exec -i munni-"*"-drill-"*" psql -U munni -d postgres -q") cat > "$D/drill.roles" ;;
  *"exec -T "*" psql -U munni -d postgres -q") cat > "$D/live.roles" ;;
  *"from pg_roles where rolname in"*) if [ -n "$FAKE_ROLES_THERE" ]; then echo "$FAKE_ROLES_THERE"; else echo 2; fi ;;
  *"from pg_database where datname ="*) case "$*" in *"'$FAKE_DB_ABSENT'"*) echo 0 ;; *) echo 1 ;; esac ;;
  *" ps -q "*|*" ps -a -q "*) echo c-1 ;;
  inspect*) echo postgres:18.6-alpine ;;
  *"tar -czf - -C /data"*) cat "$D/vault.tar.gz" ;;
  *"config --services") cat "$D/services" ;;
  *"alter database"*) if [ -n "$FAKE_RENAME_FAILS" ]; then case "$*" in *"$FAKE_RENAME_FAILS"*) exit 1 ;; esac; fi ;;
  *" -h 127.0.0.1 "*"select 1")
    if [ -n "$FAKE_FIRST_START" ]; then
      asked=$(( $(cat "$D/address-asked" 2>/dev/null || echo 0) + 1 )); echo "$asked" > "$D/address-asked"
      [ "$asked" -gt "$FAKE_FIRST_START" ] || exit 1
    fi
    echo 1 ;;
  *"select 1") echo 1 ;;
  *"to_regclass('public.provider_status')"*) case "$db" in connector*) echo t ;; *) echo f ;; esac ;;
  *to_regclass*) case "$db" in munni*) echo t ;; *) echo f ;; esac ;;
  *'insert into restores'*) if [ -n "$FAKE_MARK_FAILS" ]; then exit 1; fi ;;
  *'insert into "AppSettings"'*) if [ -n "$FAKE_MARK_FAILS" ]; then exit 1; fi ;;
  run*--volumes-from*) cat > "$D/vault-swapped.tar.gz" ;;
esac
exit 0
`;

function nas({ vault = false, cert = PAIR.cert, keep = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'munni-backup-'));
  const dir = join(root, STACK);
  const bin = join(root, 'bin');
  const live = join(root, 'munni-nas');
  const target = join(root, 'share', 'munni');
  const fake = join(root, 'fake');
  for (const d of [dir, bin, live, target, fake]) mkdirSync(d, { recursive: true });
  copyFileSync(BACKUP, join(dir, 'backup.sh'));
  copyFileSync(RESTORE, join(dir, 'restore.sh'));
  writeFileSync(join(dir, COMPOSE), `services:\n  postgres-prod:\n    image: postgres:18.6-alpine\n  api-prod:\n    image: api\n${vault ? '  vaultwarden:\n    image: vaultwarden/server:1.38.0\n' : ''}`);
  writeFileSync(join(dir, '.env'), `POSTGRES_PASSWORD=pw\nBACKUP_CERT=${cert}\n${keep ? `BACKUP_KEEP=${keep}\n` : ''}`);
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER);
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  for (const f of ['docker', 'sleep']) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(fake, 'databases'), 'logto\nmunni\n');
  writeFileSync(join(fake, 'roles.sql'), ROLES);
  writeFileSync(join(fake, 'live.munni.counts'), 'public.accounts 3\npublic."Odd Name" 2\npublic.payments 5000\n');
  writeFileSync(join(fake, 'live.logto.counts'), 'public.users 2\n');
  writeFileSync(join(fake, 'services'), `postgres-prod\napi-prod\n${vault ? 'vaultwarden\n' : ''}`);
  if (vault) {
    const data = join(root, 'vaultdata');
    mkdirSync(data);
    writeFileSync(join(data, 'db_20261226_030000.sqlite3'), 'made-up vault database');
    writeFileSync(join(data, 'rsa_key.pem'), 'made-up key file');
    execFileSync('tar', ['-czf', '../fake/vault.tar.gz', '.'], { cwd: data, env: { ...process.env, TAR_OPTIONS: '--force-local' } });
  }
  const log = join(root, 'docker.log');
  writeFileSync(log, '');
  const env = (extra = {}) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_DIR: posix(fake), FAKE_DUMP_FAILS: '', FAKE_RESTORE_FAILS: '', FAKE_RESTORE_HANGS: '', FAKE_RESTORE_TAKES: '', FAKE_FIRST_START: '', FAKE_REAL_SLEEP: REAL_SLEEP, FAKE_RENAME_FAILS: '', FAKE_MARK_FAILS: '', FAKE_ROLES_THERE: '', FAKE_DB_ABSENT: '', MUNNI_BACKUP_DIR: posix(target), MUNNI_LIVE_DIR: posix(live), TAR_OPTIONS: '--force-local', ...extra });
  const run = (script, args, extra) => {
    try { execFileSync('sh', [script, ...args], { cwd: dir, env: env(extra), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return 0; } catch (e) { return e.status; }
  };
  const nights = () => (existsSync(join(target, STACK)) ? readdirSync(join(target, STACK)).sort() : []);
  return {
    root, dir, live, target, fake,
    backup: (extra) => run('./backup.sh', [COMPOSE], extra),
    status: () => parseBackupStatus(readFileSync(join(live, `backup-status_${STACK}.txt`), 'utf8')),
    nights,
    night: (name) => join(target, STACK, name),
    restore: ({ id = 'r1', night = 'latest', database = 'all', mode = 'check', key = PAIR.key, devices, limitMinutes, conf } = {}, extra) => {
      const request = join(root, `request-${id}`);
      mkdirSync(request, { recursive: true });
      writeFileSync(join(request, 'request.conf'), conf ?? restoreRequest({ id: `${id}00000`.slice(0, 6), night, database, mode, limitMinutes, ...(devices ? { devices } : {}) }));
      writeFileSync(join(request, 'key.pem'), key);
      return run('./restore.sh', [COMPOSE, posix(request)], extra);
    },
    // what the poller asks before it runs a request: how long may this take?
    needs: (conf) => {
      const request = join(root, 'request-needs');
      mkdirSync(request, { recursive: true });
      writeFileSync(join(request, 'request.conf'), conf);
      return Number(execFileSync('sh', ['./restore.sh', '--limit', posix(request)], { cwd: dir, env: env(), encoding: 'utf8' }).trim());
    },
    restored: () => parseRestoreStatus(readFileSync(join(live, `restore-status_${STACK}.txt`), 'utf8')),
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
    clear: () => writeFileSync(log, ''),
    open: (night, name) => {
      const out = join(root, `opened-${name}`);
      const key = join(root, 'key.pem');
      writeFileSync(key, PAIR.key);
      execFileSync('openssl', ['cms', '-decrypt', '-binary', '-inform', 'DER', '-inkey', key, '-in', join(target, STACK, night, `${name}.cms`), '-out', out], { stdio: 'ignore' });
      return readFileSync(out, 'utf8');
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
const said = (status, pattern) => status.lines.some((l) => pattern.test(l));
const DRILL_WAITS_FOR_NO_DISK = /^run -d --name munni-(backup|restore)-drill-.* postgres:18\.6-alpine -c fsync=off -c synchronous_commit=off -c full_page_writes=off$/;

test('backup.sh: every database is dumped, restored into a throwaway server without a network and counted against the live counts; the night holds encrypted files only, a manifest and nothing readable; the status carries the verdict and a file the key opens', () => {
  const n = nas({ vault: true });
  assert.equal(n.backup(), 0);
  const s = n.status();
  assert.equal(s.result.verdict, 'ok');
  assert.equal(s.result.stack, STACK);
  assert.match(s.result.night, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(n.nights(), [s.result.night]);
  assert.ok(said(s, /postgres-prod\/munni: RESTORED and counted, 3 tables, every count equal to the live one/));
  assert.ok(said(s, /postgres-prod\/logto: RESTORED and counted, 1 tables/));
  assert.ok(said(s, /vault: data written .* the database as its own online copy/));
  assert.ok(said(s, new RegExp(`BACKUP VERIFIED: ${STACK}/${s.result.night}`)));
  const files = readdirSync(n.night(s.result.night)).sort();
  assert.deepEqual(files, ['MANIFEST.txt', 'canary.txt.cms', 'postgres-prod.logto.counts.txt.cms', 'postgres-prod.logto.dump.cms', 'postgres-prod.munni.counts.txt.cms', 'postgres-prod.munni.dump.cms', 'postgres-prod.roles.sql.cms', 'vault.tar.gz.cms']);
  assert.equal(s.result.files, 7);
  for (const f of files.filter((x) => x.endsWith('.cms'))) assert.ok(!readFileSync(join(n.night(s.result.night), f)).includes('PGDMP'), `${f} is not readable as it lies there`);
  assert.equal(n.open(s.result.night, 'postgres-prod.munni.dump'), 'PGDMP of munni\n', 'the key opens the dump as it was written');
  assert.match(readFileSync(join(n.night(s.result.night), 'MANIFEST.txt'), 'utf8'), new RegExp(`^munni backup ${STACK} `));
  assert.equal(canaryOpens(s.canary, PAIR.key), true, 'the key of the pair opens the file in the status');
  assert.equal(canaryOpens(s.canary, OTHER.key), false, 'another key does not');
  const calls = n.calls();
  assert.ok(calls.some((c) => /^run -d --name munni-backup-drill-.* --network none /.test(c)), 'the throwaway server has no network');
  assert.ok(calls.some((c) => DRILL_WAITS_FOR_NO_DISK.test(c)), 'and waits for no disk, so very many tables fit the limit');
  assert.ok(calls.some((c) => /^rm -f -v munni-backup-drill-/.test(c)), 'and is removed with its volume');
  assert.ok(!calls.some((c) => / (stop|restart|down|up) /.test(` ${c} `)), 'the live services are only read');
  assert.ok(!existsSync(join(n.dir, '.backup-work')), 'nothing readable stays behind');
  n.cleanup();
});

test('backup.sh: a table written to while the dump ran may hold any count between the one before and the one after; a count outside that, a failed dump or a failed restore leaves the backup folder as it was and removes no older night', () => {
  const moved = nas();
  writeFileSync(join(moved.fake, 'live.munni.counts.next'), 'public.accounts 3\npublic."Odd Name" 2\npublic.payments 5004\n');
  writeFileSync(join(moved.fake, 'drill.munni.counts'), 'public.accounts 3\npublic."Odd Name" 2\npublic.payments 5002\n');
  assert.equal(moved.backup(), 0);
  assert.ok(said(moved.status(), /munni: RESTORED and counted, 3 tables; 1 were written to while the dump ran/));
  moved.cleanup();

  for (const [why, setup, extra, line] of [
    ['a count the live database never had', (n) => writeFileSync(join(n.fake, 'drill.munni.counts'), 'public.accounts 3\npublic."Odd Name" 2\npublic.payments 4999\n'), {}, /munni: RESTORED BUT 1 TABLE\(S\) HOLD ANOTHER NUMBER OF ROWS/],
    ['a table that did not come back', (n) => writeFileSync(join(n.fake, 'drill.munni.counts'), 'public.accounts 3\npublic.payments 5000\n'), {}, /munni: RESTORED BUT TABLES ARE MISSING \(2 of 3\)/],
    ['a dump that failed', () => {}, { FAKE_DUMP_FAILS: 'logto' }, /logto: THE DUMP FAILED/],
    ['a restore that failed', () => {}, { FAKE_RESTORE_FAILS: '1' }, /munni: THE RESTORE FAILED/],
  ]) {
    const n = nas({ keep: '1' });
    const old = n.night('2026-01-01');
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, 'MANIFEST.txt'), `munni backup ${STACK} 2026-01-01 03:00:00\n`);
    setup(n);
    assert.equal(n.backup(extra), 1, why);
    const s = n.status();
    assert.equal(s.result.verdict, 'failed', why);
    assert.equal(s.canary, null, why);
    assert.ok(said(s, line), `${why}: ${s.lines.join(' | ')}`);
    assert.ok(said(s, /BACKUP NOT VERIFIED: nothing was added to the backup folder and no older night was removed/), why);
    assert.deepEqual(n.nights(), ['2026-01-01'], `${why}: no new night, and the old one stays although only one day is kept`);
    n.cleanup();
  }
});

test('backup.sh: after a verified night the last days stay and older nights of this stack go — never a folder or file it did not make; a second run on one day gets the time in its name and counts as that day', () => {
  const n = nas({ keep: '3' });
  const mine = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-03_120000', '2026-01-04'];
  for (const name of mine) {
    mkdirSync(n.night(name), { recursive: true });
    writeFileSync(join(n.night(name), 'MANIFEST.txt'), `munni backup ${STACK} ${name.slice(0, 10)} 03:00:00\n`);
  }
  // a folder with a night's name that this script did not make, the dumps of an older scheme, another stack's nights
  mkdirSync(n.night('2025-12-31'), { recursive: true });
  writeFileSync(join(n.night('2025-12-31'), 'notes.txt'), 'somebody else\'s');
  writeFileSync(join(n.target, 'munni-2026-09-01.sql'), 'an older dump');
  writeFileSync(join(n.target, STACK, 'munni-2026-09-02.sql'), 'an older dump');
  mkdirSync(join(n.target, 'munni-nas-dev', '2026-01-01'), { recursive: true });
  assert.equal(n.backup(), 0);
  const today = n.status().result.night;
  assert.deepEqual(n.nights(), ['2025-12-31', '2026-01-03', '2026-01-03_120000', '2026-01-04', today, 'munni-2026-09-02.sql'].sort(), 'three days: today and the two before it, both nights of one day');
  assert.ok(said(n.status(), /2 older night\(s\) removed; the last 3 days are kept/));
  assert.ok(existsSync(join(n.target, 'munni-2026-09-01.sql')) && existsSync(join(n.target, 'munni-nas-dev', '2026-01-01')));
  assert.equal(n.backup(), 0);
  const second = n.status().result.night;
  assert.match(second, new RegExp(`^${today}_\\d{6}$`));
  assert.ok(n.nights().includes(today) && n.nights().includes(second) && n.nights().includes('2026-01-03'), 'two nights of today are one day');
  n.cleanup();
});

test('backup.sh: without a certificate, with one that is none, or without the shared folder it writes nothing and says why', () => {
  const none = nas({ cert: '' });
  assert.equal(none.backup(), 1);
  assert.ok(said(none.status(), /no backup certificate yet \(its Bootstrap mints it\): nothing written/));
  assert.deepEqual(none.nights(), []);
  assert.ok(!none.calls().some((c) => c.includes('pg_dump')), 'nothing is dumped that could not be encrypted');
  none.cleanup();
  const broken = nas({ cert: 'bm90IGEgY2VydGlmaWNhdGU=' });
  assert.equal(broken.backup(), 1);
  assert.ok(said(broken.status(), /the backup certificate cannot be read: nothing written/));
  broken.cleanup();
  const lost = nas();
  writeFileSync(join(lost.dir, '.env'), `BACKUP_CERT=${PAIR.cert}\nBACKUP_ROOT=/no-such-share-of-munni/munni\n`);
  assert.equal(lost.backup({ MUNNI_BACKUP_DIR: '' }), 1);
  assert.ok(said(lost.status(), /the shared folder no-such-share-of-munni was not found on this volume: nothing written/), 'it never makes a folder at the volume\'s root');
  lost.cleanup();
});

test('restore.sh check: the night is opened with the key, restored into a throwaway server and counted against the counts kept with it — nothing live is touched; a wrong key, a changed file and a night that is not there are named', () => {
  const n = nas({ vault: true });
  assert.equal(n.backup(), 0);
  const night = n.status().result.night;
  n.clear();
  rmSync(join(n.fake, 'drill.roles'));
  assert.equal(n.restore({ id: 'chk001' }), 0);
  const r = n.restored();
  assert.deepEqual({ verdict: r.result.verdict, id: r.result.id, mode: r.result.mode }, { verdict: 'ok', id: 'chk001', mode: 'check' });
  assert.ok(said(r, /postgres-prod\/munni: CAN BE RESTORED, 3 tables, every count as it was when the night was made/));
  assert.ok(said(r, /vault: CAN BE READ, \d+ entries with its database/));
  assert.ok(said(r, new RegExp(`RESTORE DONE \\(check\\): night ${night}`)));
  const calls = n.calls();
  assert.ok(calls.some((c) => /^run -d --name munni-restore-drill-.* --network none /.test(c)));
  assert.ok(calls.some((c) => DRILL_WAITS_FOR_NO_DISK.test(c)));
  assert.equal(readFileSync(join(n.fake, 'drill.roles'), 'utf8'), ROLES, 'the throwaway server gets the roles kept with the night');
  const rolesAt = calls.findIndex((c) => /^exec -i munni-restore-drill-\S+ psql -U munni -d postgres -q$/.test(c));
  assert.ok(rolesAt >= 0 && rolesAt < calls.findIndex((c) => / pg_restore /.test(c)), 'before a dump that names them is restored into it');
  assert.ok(!calls.some((c) => /alter database|drop database|create database "?munni__| stop | up -d/.test(c)), 'the live server is not written to');
  assert.ok(!existsSync(join(n.dir, '.restore-work')), 'what was opened does not stay behind');

  assert.equal(n.restore({ id: 'key001', key: OTHER.key }), 1);
  assert.ok(said(n.restored(), /munni: its file CANNOT BE OPENED WITH THIS KEY/));
  writeFileSync(join(n.night(night), 'postgres-prod.logto.dump.cms'), 'changed on the disk');
  assert.equal(n.restore({ id: 'chg001' }), 1);
  assert.ok(said(n.restored(), /logto: its file IS NOT THE FILE THAT WAS WRITTEN/));
  assert.equal(n.restore({ id: 'one001', database: 'munni' }), 0, 'one database of the night, the changed file left alone');
  assert.equal(n.restore({ id: 'non001', night: '2020-01-01' }), 1);
  assert.ok(said(n.restored(), /the night 2020-01-01 is not in the backup folder: nothing done/));
  assert.equal(n.restore({ id: 'cnt001', database: 'munni' }, undefined), 0);
  writeFileSync(join(n.fake, 'drill.munni.counts'), 'public.accounts 3\npublic."Odd Name" 2\npublic.payments 12\n');
  assert.equal(n.restore({ id: 'cnt002', database: 'munni' }), 1);
  assert.ok(said(n.restored(), /munni: RESTORED BUT ITS COUNTS ARE NOT THOSE KEPT WITH THE NIGHT/));
  writeFileSync(join(n.night(night), 'postgres-prod.roles.sql.cms'), 'changed on the disk');
  assert.equal(n.restore({ id: 'rol001', database: 'munni' }), 1);
  assert.ok(said(n.restored(), /postgres-prod: the file with its roles IS NOT THE FILE THAT WAS WRITTEN/));
  n.cleanup();
});

test('restore.sh swap: each dump is restored and counted BESIDE the live database first; then the other services stop, the live database is renamed aside and the restored one takes its name, the vault\'s data likewise, and the services start — nothing is dropped', () => {
  const n = nas({ vault: true });
  assert.equal(n.backup(), 0);
  n.clear();
  assert.equal(n.restore({ id: 'swp001', mode: 'swap' }), 0);
  const r = n.restored();
  assert.ok(said(r, /munni: restored beside the live database and counted, 3 tables/));
  assert.ok(said(r, /munni: SWAPPED; the database from before is kept as munni__before_swp001/));
  assert.ok(said(r, /vault: SWAPPED; what it held before is kept in before-swp001/));
  assert.ok(said(r, /the services were started again/));
  const calls = n.calls();
  const at = (pattern) => calls.findIndex((c) => pattern.test(c));
  const order = [
    at(/create database "munni__restored_swp001"/),
    at(/pg_restore -U munni -d munni__restored_swp001/),
    at(/-d munni__restored_swp001 .*insert into "AppSettings" .*'restore:' .*'-swp001', 'recover'\)/),
    at(/ stop api-prod vaultwarden$/),
    at(/alter database "munni" rename to "munni__before_swp001"/),
    at(/alter database "munni__restored_swp001" rename to "munni"/),
    at(/^run --rm -i --network none --volumes-from c-1 /),
    at(/ up -d$/),
  ];
  assert.ok(order.every((i) => i >= 0), `every step ran: ${order}`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'in this order');
  assert.ok(!calls.some((c) => / stop .*postgres-prod/.test(c)), 'the database server keeps running');
  assert.ok(!calls.some((c) => /drop database/.test(c)), 'nothing is dropped');
  assert.ok(readFileSync(join(n.fake, 'vault-swapped.tar.gz')).length > 0, 'the night\'s archive went into the vault\'s data');
  assert.ok(said(r, /munni: marked as put back, the apps will recover/));
  assert.ok(!calls.some((c) => /-d logto\S* .*insert into "AppSettings"/.test(c)), 'only the app\'s own database carries the mark');
  assert.ok(calls.some((c) => /-d munni__restored_swp001 .*insert into "AppSettings" .*'-swp001', 'recover'\), \('restore-before:' .*'-swp001', 'munni__before_swp001'\)/.test(c)),
    'the mark names the database that is set aside: who lost access since the night is read from it (#829)');
  assert.ok(calls.some((c) => /-d munni__restored_swp001 .*\('restore-before-sign-in:' .*'-swp001', 'logto__before_swp001'\)/.test(c)),
    'and the sign-in service\'s, set aside in the same request: who lost a role there is read from it (#878)');
  assert.ok(!calls.some((c) => /restore-hold:/.test(c)), 'a swap holds no connection: the database set aside says which were removed');
  n.cleanup();
});

test('restore.sh swap: the night is marked as put back before it goes live, with what the apps are to do — recover unless the request says rollback; a check marks nothing, an unknown word does nothing, and a night that cannot be marked never goes live', () => {
  const undo = nas();
  assert.equal(undo.backup(), 0);
  undo.clear();
  assert.equal(undo.restore({ id: 'rbk001', mode: 'swap', devices: 'rollback' }), 0);
  assert.ok(said(undo.restored(), /^.{19} the apps: rollback$/));
  assert.ok(said(undo.restored(), /munni: marked as put back, the apps will rollback/));
  assert.ok(undo.calls().some((c) => /-d munni__restored_rbk001 .*insert into "AppSettings" .*'-rbk001', 'rollback'\)/.test(c)));
  undo.clear();
  assert.equal(undo.restore({ id: 'one001', conf: 'ID=one001\nNIGHT=latest\nDATABASE=munni\nMODE=swap\n' }), 0);
  assert.ok(undo.calls().some((c) => /'restore-before:' /.test(c)) && !undo.calls().some((c) => /restore-before-sign-in:/.test(c)), 'the sign-in service was not put back: nothing of it is named');
  undo.clear();
  assert.equal(undo.restore({ id: 'chk001' }), 0);
  assert.ok(!undo.calls().some((c) => /AppSettings/.test(c)), 'a check writes nowhere');
  undo.clear();
  assert.equal(undo.restore({ id: 'odd001', conf: 'ID=odd001\nNIGHT=latest\nDATABASE=all\nMODE=swap\nDEVICES=everything\n' }), 1);
  assert.ok(said(undo.restored(), /no known word for the apps \(recover or rollback\): nothing done/));
  assert.ok(undo.calls().every((c) => /^rm -f -v munni-restore-drill-/.test(c)), 'nothing ran but the removal of its own throwaway server');
  undo.cleanup();

  const dumb = nas();
  assert.equal(dumb.backup(), 0);
  dumb.clear();
  assert.equal(dumb.restore({ id: 'nmk001', mode: 'swap' }, { FAKE_MARK_FAILS: '1' }), 1);
  assert.ok(said(dumb.restored(), /munni: THE NIGHT COULD NOT BE MARKED AS PUT BACK; the live database is untouched/));
  assert.ok(said(dumb.restored(), /nothing was swapped: every live database is as it was/));
  assert.ok(!dumb.calls().some((c) => /alter database| stop /.test(c)), 'no app meets a night that does not say it is one');
  dumb.cleanup();
});

test('restore.sh swap and fresh: the connector\'s database says that it was put back, with the app\'s or alone — before it goes live, and one that cannot be marked never does (#889, #877)', () => {
  const n = nas();
  writeFileSync(join(n.fake, 'databases'), 'connector\nlogto\nmunni\n');
  writeFileSync(join(n.fake, 'live.connector.counts'), 'public.sessions 4\n');
  assert.equal(n.backup(), 0);
  const markOf = (id) => n.calls().findIndex((c) => new RegExp(`-d connector__restored_${id} .*create table if not exists restores .*insert into restores .*'-${id}'`).test(c));
  const renameOf = (id) => n.calls().findIndex((c) => c.includes(`alter database "connector__restored_${id}" rename to "connector"`));

  n.clear();
  assert.equal(n.restore({ id: 'alone1', conf: 'ID=alone1\nNIGHT=latest\nDATABASE=connector\nMODE=swap\n' }), 0);
  assert.ok(said(n.restored(), /connector: marked as put back, nothing is fetched until the api has said which connections stand/));
  assert.ok(markOf('alone1') >= 0 && markOf('alone1') < renameOf('alone1'));
  assert.ok(!n.calls().some((c) => /insert into "AppSettings"/.test(c)), 'the app\'s own database was not put back: no app starts afresh');

  for (const [id, mode] of [['every1', 'swap'], ['fresh1', 'fresh']]) {
    n.clear();
    assert.equal(n.restore({ id, mode }), 0, mode);
    assert.ok(markOf(id) >= 0 && markOf(id) < renameOf(id), mode);
    assert.equal(n.calls().filter((c) => /insert into restores/.test(c)).length, 1, 'no other database is taken for it');
  }

  n.clear();
  assert.equal(n.restore({ id: 'nomark', conf: 'ID=nomark\nNIGHT=latest\nDATABASE=connector\nMODE=swap\n' }, { FAKE_MARK_FAILS: '1' }), 1);
  assert.ok(said(n.restored(), /connector: THE NIGHT COULD NOT BE MARKED AS PUT BACK; the live database is untouched/));
  assert.ok(!n.calls().some((c) => /alter database| stop /.test(c)));
  n.clear();
  assert.equal(n.restore({ id: 'chk001' }), 0);
  assert.ok(!n.calls().some((c) => /insert into restores/.test(c)), 'a check writes nowhere');
  n.cleanup();
});

test('restore.sh swap: a dump that does not restore or count leaves every live database as it was and removes only what this request made; a database that cannot be set aside puts the ones before it back, so the stack never runs on a mix of nights', () => {
  const bad = nas();
  assert.equal(bad.backup(), 0);
  bad.clear();
  assert.equal(bad.restore({ id: 'bad001', mode: 'swap' }, { FAKE_RESTORE_FAILS: '1' }), 1);
  assert.ok(said(bad.restored(), /THE RESTORE FAILED; the live database is untouched/));
  assert.ok(said(bad.restored(), /nothing was swapped: every live database is as it was/));
  const calls = bad.calls();
  assert.ok(!calls.some((c) => /alter database| stop /.test(c)));
  assert.deepEqual(calls.filter((c) => /drop database/.test(c)).map((c) => /drop database if exists "([^"]+)"/.exec(c)[1]), ['logto__restored_bad001'], 'only the copy this request made');
  bad.cleanup();

  const mix = nas();
  assert.equal(mix.backup(), 0);
  mix.clear();
  // logto swaps first; munni cannot be set aside
  assert.equal(mix.restore({ id: 'mix001', mode: 'swap' }, { FAKE_RENAME_FAILS: '"munni" rename to "munni__before_' }), 1);
  const r = mix.restored();
  assert.ok(said(r, /logto: SWAPPED/));
  assert.ok(said(r, /munni: THE LIVE DATABASE COULD NOT BE SET ASIDE; it is as it was/));
  assert.ok(said(r, /logto: put back as it was/));
  assert.equal(r.result.verdict, 'failed');
  const back = mix.calls();
  assert.ok(back.some((c) => /alter database "logto" rename to "logto__restored_mix001"/.test(c)) && back.some((c) => /alter database "logto__before_mix001" rename to "logto"/.test(c)));
  assert.ok(back.some((c) => / up -d$/.test(c)), 'the services start again on what they had');
  mix.cleanup();
});

test('restore.sh swap: all the restoring beside the live databases has one limit, the request\'s own or three hours; a restore that is not done by then is stopped, its copy removed with whoever still sits in it, and nothing live is touched; the script tells whoever runs it how long the whole request may take', () => {
  const n = nas();
  assert.equal(n.backup(), 0);
  n.clear();
  assert.equal(n.restore({ id: 'lim001', mode: 'swap', limitMinutes: 45 }), 0);
  assert.ok(said(n.restored(), /^.{19} the limit for all the restoring: 45 min$/));
  assert.ok(said(n.restored(), /munni: restored beside the live database and counted, 3 tables \(\d+ s\)/));
  assert.ok(said(n.restored(), /everything is restored and counted beside the live databases in \d+ s \(limit: 45 min\): now the services stop and the names change/));
  n.clear();
  assert.equal(n.restore({ id: 'lim002', mode: 'swap' }), 0);
  assert.ok(said(n.restored(), /the limit for all the restoring: 180 min$/), 'no limit named');
  // the stand-in sleep returns at once, so a limit counts looks, not seconds: twenty looks are over long before a
  // restore that takes a second is done, the looks of 45 minutes are not
  const slowDump = { MUNNI_BACKUP_DUMP_LIMIT: '20', FAKE_RESTORE_TAKES: '1' };
  n.clear();
  assert.equal(n.restore({ id: 'lim003', mode: 'swap', limitMinutes: 45 }, slowDump), 0, 'the limit of a swap\'s restoring is its own, not the one a single dump has elsewhere');
  assert.equal(n.restore({ id: 'lim004', mode: 'check', database: 'munni' }, slowDump), 1, 'a check keeps the limit each dump has');

  n.clear();
  assert.equal(n.restore({ id: 'slow01', conf: 'ID=slow01\nNIGHT=latest\nDATABASE=all\nMODE=swap\nDEVICES=recover\nLIMIT=1\n' }, { FAKE_RESTORE_HANGS: '1' }), 1);
  const r = n.restored();
  assert.ok(said(r, /logto: NOT RESTORED WITHIN THE LIMIT \(1 min for all the restoring, over after \d+ s on this one\); the live database is untouched\. A request can name a longer limit, and a rehearsal says how long this night needs/));
  assert.ok(said(r, /nothing was swapped: every live database is as it was/));
  const calls = n.calls();
  assert.ok(!calls.some((c) => /alter database| stop /.test(c)));
  assert.ok(calls.some((c) => /drop database if exists "logto__restored_slow01" with \(force\)/.test(c)), 'the half-restored copy goes, with a session that may still sit in it');

  // seconds: the restoring, then stopping the services, moving the vault's data and starting again (half an hour each at most) and ten minutes for the short calls
  const conf = (mode, limit) => `ID=need01\nNIGHT=latest\nDATABASE=all\nMODE=${mode}\n${limit ? `LIMIT=${limit}\n` : ''}`;
  assert.equal(n.needs(conf('swap')), 180 * 60 + 3 * 1800 + 600);
  assert.equal(n.needs(conf('swap', 45)), 45 * 60 + 3 * 1800 + 600);
  assert.equal(n.needs(conf('rehearse', 45)), 45 * 60 + 600);
  assert.equal(n.needs(conf('fresh', 45)), n.needs(conf('swap', 45)), 'a fresh recovery restores as a swap does');
  assert.equal(n.needs(conf('check')), 0, 'a check keeps the limit of whoever runs it');
  assert.equal(n.needs(conf('swap', '9; reboot')), 180 * 60 + 3 * 1800 + 600, 'anything but a plain number is the default');
  // the run that follows a request waits a little longer than the NAS allows itself, so the NAS\'s own verdict comes first
  for (const [mode, limit] of [['swap', undefined], ['swap', 45], ['rehearse', undefined], ['rehearse', 240]]) {
    assert.equal(restoreRunMinutes(mode, limit), n.needs(conf(mode, limit)) / 60 + 5, `${mode} ${limit ?? 'default'}`);
  }
  assert.equal(restoreRunMinutes('check'), 70);
  n.cleanup();
});

test('restore.sh fresh: for a server that was made anew the roles kept with the night go in first, without the server\'s own superuser; then the night is put back as a swap does, and a database the server does not have yet is put in its place; a swap never gives a server roles', () => {
  const n = nas({ vault: true });
  assert.equal(n.backup(), 0);
  n.clear();
  assert.equal(n.restore({ id: 'fre001', mode: 'fresh' }), 0);
  const r = n.restored();
  assert.deepEqual({ verdict: r.result.verdict, mode: r.result.mode }, { verdict: 'ok', mode: 'fresh' });
  assert.ok(said(r, /postgres-prod: the 2 roles kept with the night are on this server, with the passwords and rights they had; its own superuser is left as it is/));
  const fed = readFileSync(join(n.fake, 'live.roles'), 'utf8');
  assert.ok(!/ROLE munni/.test(fed), 'the new server keeps the superuser password its own stack gave it');
  assert.match(fed, /^CREATE ROLE logto_tenant_logto_admin;$/m);
  assert.match(fed, /^ALTER ROLE logto_tenant_logto_admin WITH .* PASSWORD 'SCRAM-SHA-256\$4096:made-up';$/m, 'a service signs in with the password its restored database remembers');
  assert.match(fed, /^GRANT logto_tenant_logto TO logto_tenant_logto_admin /m, 'who is a member of what');
  const calls = n.calls();
  const at = (pattern) => calls.findIndex((c) => pattern.test(c));
  const FEED = /exec -T postgres-prod psql -U munni -d postgres -q$/;
  const order = [
    at(FEED),
    at(/create database "logto__restored_fre001"/),
    at(/pg_restore -U munni -d munni__restored_fre001/),
    at(/ stop api-prod vaultwarden$/),
    at(/alter database "munni" rename to "munni__before_fre001"/),
    at(/alter database "munni__restored_fre001" rename to "munni"/),
    at(/ up -d$/),
  ];
  assert.ok(order.every((i) => i >= 0), `every step ran: ${order}`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the roles before any dump that names them, the rest as in a swap');
  assert.ok(said(r, /munni: SWAPPED; the database from before is kept as munni__before_fre001/), 'what the first deploy gave the new server is kept, not dropped');
  assert.ok(said(r, /munni: marked as put back, the apps will recover/));
  assert.ok(!calls.some((c) => /restore-before:/.test(c)), 'what a first deploy made says nothing about who lost access: fresh names no database to read that from (#829)');
  assert.ok(calls.some((c) => /-d munni__restored_fre001 .*insert into "AppSettings" .*'-fre001', 'recover'\), \('restore-hold:' .*'-fre001', 'connections'\)/.test(c)),
    'nobody can say which connections were removed since the night: the mark has the API hold them all (#877)');
  assert.ok(!calls.some((c) => /restore-before-sign-in:/.test(c)), 'nor who lost a role');
  assert.ok(said(r, /vault: SWAPPED/));
  assert.ok(!calls.some((c) => /drop database|DROP ROLE/.test(c)), 'nothing is dropped');

  n.clear();
  assert.equal(n.restore({ id: 'fre002', mode: 'fresh' }, { FAKE_DB_ABSENT: 'logto' }), 0);
  assert.ok(said(n.restored(), /logto: PUT IN PLACE; this server had no database of that name/));
  assert.ok(said(n.restored(), /munni: SWAPPED/));
  assert.ok(!n.calls().some((c) => /alter database "logto" rename to "logto__before_fre002"/.test(c)), 'nothing to set aside');
  assert.ok(n.calls().some((c) => /alter database "logto__restored_fre002" rename to "logto"/.test(c)));

  n.clear();
  assert.equal(n.restore({ id: 'fre003', mode: 'fresh' }, { FAKE_ROLES_THERE: '1' }), 1);
  assert.ok(said(n.restored(), /postgres-prod: THE ROLES OF THE NIGHT COULD NOT BE MADE ON THIS SERVER \(2 kept with the night, 1 there\)/));
  assert.ok(said(n.restored(), /nothing was restored: no database of this server was touched/));
  assert.ok(!n.calls().some((c) => /create database|alter database| stop |pg_restore/.test(c)));

  n.clear();
  assert.equal(n.restore({ id: 'swp002', mode: 'swap' }), 0);
  assert.ok(!n.calls().some((c) => FEED.test(c) || /pg_roles|ROLE /.test(c)), 'a swap leaves the roles of the server it finds alone');
  n.cleanup();
});

test('restore.sh rehearse: a check on a throwaway server that waits for the disk as the live one does, under the swap\'s limit — it says how long each database took and how long a swap would spend restoring, and touches nothing live', () => {
  const n = nas({ vault: true });
  assert.equal(n.backup(), 0);
  n.clear();
  assert.equal(n.restore({ id: 'reh001', mode: 'rehearse' }), 0);
  const r = n.restored();
  assert.deepEqual({ verdict: r.result.verdict, mode: r.result.mode }, { verdict: 'ok', mode: 'rehearse' });
  assert.ok(said(r, /munni: restored in \d+ s on a server that waits for the disk as the live one does, 3 tables, every count as it was when the night was made/));
  assert.ok(said(r, /REHEARSED: a swap of this night would spend about \d+ s restoring beside the live databases \(its limit: 180 min\)/));
  assert.ok(said(r, /vault: CAN BE READ/));
  const calls = n.calls();
  const server = calls.find((c) => /^run -d --name munni-restore-drill-/.test(c));
  assert.match(server, / --network none .* postgres:18\.6-alpine$/, 'the throwaway server runs with the settings of a live one');
  assert.ok(!DRILL_WAITS_FOR_NO_DISK.test(server));
  assert.ok(!calls.some((c) => /alter database|drop database|create database "?munni__| stop | up -d|AppSettings/.test(c)), 'the live server is not written to');

  n.clear();
  assert.equal(n.restore({ id: 'reh002', conf: 'ID=reh002\nNIGHT=latest\nDATABASE=munni\nMODE=rehearse\nLIMIT=1\n' }, { FAKE_RESTORE_HANGS: '1' }), 1);
  assert.ok(said(n.restored(), /munni: NOT RESTORED WITHIN THE LIMIT \(1 min for all the restoring, over after \d+ s on this one\)\. A swap would stop here too, with the live database untouched/));
  n.cleanup();
});

test('backup.sh and restore.sh: a throwaway server whose first start takes long is not taken for the one that stays — nothing is restored into it before it answers on its address', () => {
  const n = nas();
  assert.equal(n.backup({ FAKE_FIRST_START: '5' }), 0, 'the night\'s own drill waits the first start out');
  assert.equal(n.status().result.verdict, 'ok');
  for (const [id, mode] of [['slow01', 'rehearse'], ['slow02', 'check']]) {
    rmSync(join(n.fake, 'address-asked'));
    n.clear();
    assert.equal(n.restore({ id, mode }, { FAKE_FIRST_START: '5' }), 0, mode);
    assert.equal(n.restored().result.verdict, 'ok', mode);
    const calls = n.calls();
    const firstRestore = calls.findIndex((c) => / pg_restore /.test(c));
    const asked = calls.slice(0, firstRestore).filter((c) => / -h 127\.0\.0\.1 .*select 1$/.test(c));
    assert.equal(asked.length, 8, `${mode}: five looks during the first start, then three answers in a row`);
  }
  n.cleanup();
});

// ---- the poller: when a backup is due, and how a restore request is answered

const FAKE_DATE = `#!/bin/sh
case "$1" in
  +%H) [ -n "$FAKE_HOUR" ] && { echo "$FAKE_HOUR"; exit 0; } ;;
  +%M) [ -n "$FAKE_MIN" ] && { echo "$FAKE_MIN"; exit 0; } ;;
  +%Y-%m-%d) [ -n "$FAKE_DAY" ] && { echo "$FAKE_DAY"; exit 0; } ;;
  +%s) [ -n "$FAKE_NOW" ] && { echo "$FAKE_NOW"; exit 0; } ;;
esac
exec "$FAKE_REAL_DATE" "$@"
`;
// each run leaves the status a real one would, numbered, so a test can tell whose status a file holds
const FAKE_BACKUP = '#!/bin/sh\ncd "$(dirname "$0")"\nprintf "backup %s %s\\n" "$(basename "$(pwd)")" "$*" >> "$FAKE_LOG"\nn=$(( $(cat .runs 2>/dev/null || echo 0) + 1 ))\necho "$n" > .runs\nverdict=ok\n[ -f .fails ] && verdict=failed\necho "RESULT $verdict $(date +%s) $(basename "$(pwd)") run-$n 1 1" > "$MUNNI_LIVE_DIR/backup-status_$(basename "$(pwd)").txt"\n[ "$verdict" = ok ]\n';
const FAKE_RESTORE = '#!/bin/sh\ncd "$(dirname "$0")"\nif [ "$1" = --limit ]; then cat .needs 2>/dev/null; exit 0; fi\nprintf "restore %s %s key=%s conf=%s\\n" "$(basename "$(pwd)")" "$1" "$(cat "$2/key.pem")" "$(tr "\\n" " " < "$2/request.conf")" >> "$FAKE_LOG"\nexit 0\n';

function poller(stacks = ['munni-nas-dev', 'munni-nas-prod']) {
  const root = mkdtempSync(join(tmpdir(), 'munni-poller-'));
  const live = join(root, 'munni-nas');
  const published = join(live, 'published');
  const bin = join(root, 'bin');
  mkdirSync(published, { recursive: true });
  mkdirSync(bin);
  copyFileSync(APPLY, join(live, 'apply.sh'));
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(bin, 'flock'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(bin, 'date'), FAKE_DATE);
  for (const f of ['docker', 'sleep', 'flock', 'date']) chmodSync(join(bin, f), 0o755);
  const log = join(root, 'calls.log');
  writeFileSync(log, '');
  for (const s of stacks) {
    mkdirSync(join(root, s));
    writeFileSync(join(root, s, `docker-compose.${s}.yml`), 'services: {}\n');
    writeFileSync(join(root, s, '.env'), 'BACKUP_CERT=abc\n');
    writeFileSync(join(root, s, 'backup.sh'), FAKE_BACKUP);
    writeFileSync(join(root, s, 'restore.sh'), FAKE_RESTORE);
  }
  const clock = { FAKE_DAY: '2026-12-26', FAKE_HOUR: '03', FAKE_MIN: '00', FAKE_NOW: '1798254000' };
  // what a test adds to the script's surroundings; a look leaves no sampler behind unless a test asks for one
  const more = { MUNNI_SAMPLE_SECONDS: '0' };
  return {
    root, live, published, clock, bin,
    set: (extra) => Object.assign(more, extra),
    // one moment for every question the script asks its clock
    at: (day, hour, minute = 0) => {
      const two = (n) => String(n).padStart(2, '0');
      Object.assign(clock, { FAKE_DAY: day, FAKE_HOUR: two(hour), FAKE_MIN: two(minute), FAKE_NOW: String(Date.parse(`${day}T${two(hour)}:${two(minute)}:00Z`) / 1000) });
    },
    held: (name) => { try { return readFileSync(join(live, name), 'utf8').trim(); } catch { return null; } },
    dir: (s) => join(root, s),
    cycle: () => {
      const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_REAL_DATE: REAL_DATE, MUNNI_LIVE_DIR: posix(live), MUNNI_PUBLISHED_DIR: posix(published), TAR_OPTIONS: '--force-local', ...clock, ...more };
      const before = readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
      let rc = 0;
      try { execFileSync('sh', ['./apply.sh'], { cwd: live, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { rc = e.status; }
      return { rc, ran: readFileSync(log, 'utf8').split('\n').filter(Boolean).slice(before) };
    },
    publish: (name, content) => writeFileSync(join(published, name), content),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('apply.sh: from the hour its env file names each stack is backed up once a night, one stack a cycle; before that hour, without a certificate or without the script nothing runs', () => {
  const p = poller(['munni-nas-dev', 'munni-nas-prod', 'munni-nas-shared']);
  writeFileSync(join(p.dir('munni-nas-shared'), '.env'), 'BACKUP_CERT=\n');
  p.clock.FAKE_HOUR = '02';
  assert.deepEqual(p.cycle().ran, [], 'before three nothing is due');
  p.clock.FAKE_HOUR = '03';
  assert.deepEqual(p.cycle().ran, ['backup munni-nas-dev docker-compose.munni-nas-dev.yml']);
  assert.deepEqual(p.cycle().ran, ['backup munni-nas-prod docker-compose.munni-nas-prod.yml']);
  assert.deepEqual(p.cycle().ran, [], 'the stack without a certificate is left alone, the others are done for today');
  p.at('2026-12-26', 23);
  assert.deepEqual(p.cycle().ran, []);
  p.at('2026-12-27', 0);
  assert.deepEqual(p.cycle().ran, [], 'a new day waits for its hour');
  writeFileSync(join(p.dir('munni-nas-prod'), '.env'), 'BACKUP_CERT=abc\nBACKUP_HOUR=0\n');
  assert.deepEqual(p.cycle().ran, ['backup munni-nas-prod docker-compose.munni-nas-prod.yml'], 'the hour is each stack\'s own');
  p.cleanup();
});

test('apply.sh: a night that was not verified is tried again an hour later, three times in all, and fails the cycle; a BACKUP_<STACK> stamp runs one at once, whatever the hour, once', () => {
  const p = poller(['munni-nas-prod']);
  writeFileSync(join(p.dir('munni-nas-prod'), '.fails'), '');
  const first = p.cycle();
  assert.deepEqual([first.rc, first.ran.length], [1, 1]);
  assert.deepEqual(p.cycle().ran, [], 'not again within the hour');
  p.at('2026-12-26', 4);
  assert.equal(p.cycle().ran.length, 1);
  p.at('2026-12-26', 5);
  assert.equal(p.cycle().ran.length, 1);
  p.at('2026-12-26', 6);
  assert.deepEqual(p.cycle().ran, [], 'three tries a night');
  const night = p.held('.backup_munni-nas-prod');
  rmSync(join(p.dir('munni-nas-prod'), '.fails'));
  p.publish('BACKUP_NAS_PROD', '20261226120000.77\n');
  const asked = p.cycle();
  assert.deepEqual([asked.rc, asked.ran], [0, ['backup munni-nas-prod docker-compose.munni-nas-prod.yml']]);
  assert.equal(p.held('.backup_munni-nas-prod'), night, 'a backup somebody asked for is no try of the night');
  assert.equal(readFileSync(join(p.live, '.backup-asked_munni-nas-prod'), 'utf8').trim(), '20261226120000.77', 'what CI waits for');
  assert.deepEqual(p.cycle().ran, [], 'the same stamp is answered once');
  p.cleanup();

  const early = poller(['munni-nas-prod']);
  early.clock.FAKE_HOUR = '01';
  early.publish('BACKUP_NAS_PROD', 'now.1\n');
  assert.equal(early.cycle().ran.length, 1, 'asked for before the hour of the night');
  early.cleanup();
});

test('#860 apply.sh: every look says which clock the nights run on — the moment, the distance from UTC and the zone\'s name, one line', () => {
  const p = poller(['munni-nas-prod']);
  p.at('2026-12-26', 1);
  p.cycle();
  assert.match(p.held('clock.txt'), /^1798246800 [+-]\d{4} [A-Za-z0-9+-]{1,10}$/);
  p.cleanup();
});

test('apply.sh: a cycle that deploys leaves backups to the next one', () => {
  const p = poller(['munni-nas-prod']);
  const stage = join(p.root, 'stage');
  mkdirSync(stage);
  writeFileSync(join(stage, 'update.sh'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(stage, 'docker-compose.munni-nas-prod.yml'), 'services: {}\n');
  execFileSync('tar', ['-czf', '../munni-nas/published/munni-nas-prod.tgz', '.'], { cwd: stage, env: { ...process.env, TAR_OPTIONS: '--force-local' } });
  p.publish('VERSION_NAS_PROD', 'abc.1\n');
  assert.deepEqual(p.cycle().ran, [], 'the deploy had the cycle');
  assert.equal(readFileSync(join(p.live, '.applied_munni-nas-prod'), 'utf8').trim(), 'abc.1');
  assert.equal(p.cycle().ran.length, 1, 'the backup follows in the next one');
  p.cleanup();
});

test('apply.sh: a backup somebody asked for and the night\'s are two backups — asked for before the hour, the night still comes at its hour; asked for at the hour, both are made, one a cycle; each leaves its own status and neither counts for the other', () => {
  const BACKUP = ['backup munni-nas-prod docker-compose.munni-nas-prod.yml'];
  const before = poller(['munni-nas-prod']);
  before.at('2026-12-26', 1);
  before.publish('BACKUP_NAS_PROD', 'ask.1\n');
  assert.deepEqual(before.cycle().ran, BACKUP, 'asked for at one: made at once');
  assert.equal(before.held('.backup_munni-nas-prod'), null, 'no night is noted as made');
  assert.match(before.held('backup-status-asked_munni-nas-prod.txt'), / run-1 /);
  before.at('2026-12-26', 2, 55);
  assert.deepEqual(before.cycle().ran, [], 'the night waits for its hour');
  before.at('2026-12-26', 3);
  assert.deepEqual(before.cycle().ran, BACKUP, 'the night comes at its hour all the same');
  assert.match(before.held('backup-status-night_munni-nas-prod.txt'), / run-2 /);
  assert.match(before.held('backup-status-asked_munni-nas-prod.txt'), / run-1 /, 'what was asked for keeps its own status');
  assert.deepEqual(before.cycle().ran, [], 'and once');
  before.at('2026-12-26', 14);
  writeFileSync(join(before.dir('munni-nas-prod'), '.fails'), '');
  before.publish('BACKUP_NAS_PROD', 'ask.2\n');
  assert.equal(before.cycle().rc, 1, 'one asked for in the afternoon fails');
  assert.match(before.held('backup-status-night_munni-nas-prod.txt'), /^RESULT ok .* run-2 /, 'the night\'s verdict stands');
  assert.match(before.held('backup-status-asked_munni-nas-prod.txt'), /^RESULT failed .* run-3 /);
  before.at('2026-12-26', 15, 30);
  assert.deepEqual(before.cycle().ran, [], 'a failed one that was asked for is not tried again as if it were the night');
  before.cleanup();

  const during = poller(['munni-nas-prod']);
  during.at('2026-12-26', 3);
  during.publish('BACKUP_NAS_PROD', 'ask.9\n');
  assert.deepEqual(during.cycle().ran, BACKUP, 'the one somebody waits for goes first');
  assert.equal(during.held('.backup-asked_munni-nas-prod'), 'ask.9');
  assert.equal(during.held('.backup_munni-nas-prod'), null, 'the night is still owed');
  during.at('2026-12-26', 3, 5);
  assert.deepEqual(during.cycle().ran, BACKUP, 'the night follows in the next cycle');
  assert.match(during.held('.backup_munni-nas-prod'), /^2026-12-26 1 ok /);
  during.at('2026-12-26', 3, 10);
  during.publish('BACKUP_NAS_PROD', 'ask.10\n');
  assert.deepEqual(during.cycle().ran, BACKUP, 'asked for again after the night: made again');
  during.at('2026-12-26', 3, 15);
  assert.deepEqual(during.cycle().ran, [], 'nothing is owed');
  during.cleanup();
});

test('apply.sh: a night that finds the NAS busy is owed until it is made — after a deploy, after another stack\'s backup, and after midnight; the next night still comes at its own hour', () => {
  const p = poller(['munni-nas-prod']);
  const stage = join(p.root, 'stage');
  mkdirSync(stage);
  writeFileSync(join(stage, 'update.sh'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(stage, 'docker-compose.munni-nas-prod.yml'), 'services: {}\n');
  execFileSync('tar', ['-czf', '../munni-nas/published/munni-nas-prod.tgz', '.'], { cwd: stage, env: { ...process.env, TAR_OPTIONS: '--force-local' } });
  // a first night, so the stack has one behind it
  assert.equal(p.cycle().ran.length, 1);
  // the next night's hour comes while a deploy has the cycle, and then the day turns
  p.at('2026-12-27', 3);
  p.publish('VERSION_NAS_PROD', 'abc.1\n');
  assert.deepEqual(p.cycle().ran, [], 'the deploy had the cycle');
  p.at('2026-12-28', 0, 30);
  assert.equal(p.cycle().ran.length, 1, 'the night of the 27th is made after midnight: it was owed, not skipped');
  assert.deepEqual(p.cycle().ran, [], 'once');
  p.at('2026-12-28', 2, 55);
  assert.deepEqual(p.cycle().ran, []);
  p.at('2026-12-28', 3);
  assert.equal(p.cycle().ran.length, 1, 'the night of the 28th comes at its hour');
  p.at('2026-12-28', 23, 55);
  assert.deepEqual(p.cycle().ran, []);
  p.cleanup();

  // a stack that never had a night waits for its first hour: nothing is owed from before it existed
  const fresh = poller(['munni-nas-prod']);
  fresh.at('2026-12-26', 0, 30);
  assert.deepEqual(fresh.cycle().ran, []);
  fresh.cleanup();
});

test('apply.sh: a restore request is taken out of the shared folder with its key before anything runs, handed to the stack\'s restore.sh once, and noted as answered; a request without its key does nothing', () => {
  const p = poller(['munni-nas-prod']);
  p.publish('restore-munni-nas-prod.key', 'KEY-PEM');
  p.publish('RESTORE_NAS_PROD', restoreRequest({ id: '20261226120000', night: '2026-12-25', database: 'munni', mode: 'check' }));
  const c = p.cycle();
  assert.equal(c.ran.length, 1, 'the restore has the cycle: no backup beside it');
  assert.match(c.ran[0], /^restore munni-nas-prod docker-compose\.munni-nas-prod\.yml key=KEY-PEM conf=ID=20261226120000 NIGHT=2026-12-25 DATABASE=munni MODE=check $/);
  assert.ok(!existsSync(join(p.published, 'restore-munni-nas-prod.key')) && !existsSync(join(p.published, 'RESTORE_NAS_PROD')), 'neither the key nor the request stays in the shared folder');
  assert.ok(!existsSync(join(p.dir('munni-nas-prod'), '.restore-request')), 'nor on the NAS once it ran');
  assert.equal(readFileSync(join(p.live, '.restore-done_munni-nas-prod'), 'utf8').trim(), '20261226120000', 'what CI waits for');
  assert.deepEqual(p.cycle().ran, ['backup munni-nas-prod docker-compose.munni-nas-prod.yml'], 'the night\'s backup follows');

  p.publish('RESTORE_NAS_PROD', restoreRequest({ id: '20261226130000' }));
  const keyless = p.cycle();
  assert.deepEqual(keyless.ran, []);
  assert.match(readFileSync(join(p.live, 'restore-status_munni-nas-prod.txt'), 'utf8'), /^RESULT failed \d+ munni-nas-prod 20261226130000 -$/m);
  assert.equal(readFileSync(join(p.live, '.restore-done_munni-nas-prod'), 'utf8').trim(), '20261226130000');
  p.cleanup();
});

test('apply.sh: a restore gets the time its script says it needs, never less than the cycle\'s own limit; a key that lies in the shared folder without a request is removed after ten minutes', () => {
  const p = poller(['munni-nas-prod']);
  const deadline = () => Number(readFileSync(join(p.live, '.apply.deadline'), 'utf8').trim()) - Number(p.clock.FAKE_NOW);
  const send = (id) => { p.publish('restore-munni-nas-prod.key', 'KEY-PEM'); p.publish('RESTORE_NAS_PROD', restoreRequest({ id, mode: 'swap' })); };
  writeFileSync(join(p.dir('munni-nas-prod'), '.needs'), '16800\n');
  send('20261227100000');
  assert.equal(p.cycle().ran.length, 1);
  assert.equal(deadline(), 16800 + 300, 'a later cycle takes this one for hung only after the restore\'s own time');
  writeFileSync(join(p.dir('munni-nas-prod'), '.needs'), '0\n');
  send('20261227110000');
  assert.equal(p.cycle().ran.length, 1);
  assert.equal(deadline(), 3600 + 300, 'a check, or a script that says nothing: the cycle\'s hour');
  assert.equal(p.cycle().ran.length, 1, 'the backup that follows');
  assert.equal(deadline(), 3600 + 300, 'the longer limit was the restore\'s alone');

  const key = join(p.published, 'restore-munni-nas-prod.key');
  p.publish('restore-munni-nas-prod.key', 'KEY-PEM');
  p.cycle();
  assert.ok(existsSync(key), 'a key that just arrived may be a request whose stamp is still on its way');
  const before = new Date(Date.now() - 11 * 60000);
  utimesSync(key, before, before);
  p.cycle();
  assert.ok(!existsSync(key), 'the key that opens the nights does not stay behind');
  assert.match(readFileSync(join(p.live, 'deploy.log'), 'utf8'), /a restore key for munni-nas-prod lay in the shared folder without a request — removed/);
  p.cleanup();
});

test('apply.sh: a cycle that finds the lock held leaves its holder alone while the holder\'s step may still run, however long the cycle is old; past that time a holder older than ninety minutes is hung and is ended', { skip: process.platform === 'win32' && 'the holder is ended by its process id, which a Windows shell numbers differently' }, async () => {
  const p = poller(['munni-nas-prod']);
  writeFileSync(join(p.root, 'bin', 'flock'), '#!/bin/sh\nexit 1\n');
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', 'apply-holder'], { stdio: 'ignore' });
  const gone = new Promise((resolve) => { holder.on('exit', () => resolve(true)); });
  const now = Number(p.clock.FAKE_NOW);
  writeFileSync(join(p.live, '.apply.pid'), `${holder.pid}\n`);
  writeFileSync(join(p.live, '.apply.started'), `${now - 3 * 3600}\n`);
  writeFileSync(join(p.live, '.apply.deadline'), `${now + 1000}\n`);
  try {
    assert.equal(p.cycle().rc, 0);
    assert.equal(holder.exitCode ?? holder.signalCode, null, 'three hours into a restore that may take four: left alone');
    assert.ok(!existsSync(join(p.live, 'deploy.log')) || !/killing the stale holder/.test(readFileSync(join(p.live, 'deploy.log'), 'utf8')));
    assert.ok(!existsSync(join(p.live, 'operation.txt')), 'a cycle that is kept out says nothing about the NAS: the holder does');

    writeFileSync(join(p.live, '.apply.deadline'), `${now - 10}\n`);
    assert.equal(p.cycle().rc, 0);
    assert.match(readFileSync(join(p.live, 'deploy.log'), 'utf8'), /apply held by PID \d+ for 10800s — killing the stale holder/);
    assert.equal(await Promise.race([gone, new Promise((resolve) => { setTimeout(() => resolve(false), 5000); })]), true, 'the hung holder is ended');
  } finally {
    holder.kill('SIGKILL');
    p.cleanup();
  }
});

test('apply.sh: every look notes what the NAS had to carry at that moment and what it was doing, one line each, a week of them', () => {
  const p = poller(['munni-nas-prod']);
  p.clock.FAKE_HOUR = '01';
  p.cycle();
  const file = join(p.live, 'host-sample.txt');
  const lines = () => readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const LINE = /^1798254000 load=[\d.]+,[\d.]+,[\d.]+ mem_available_kb=\d+ swap_used_kb=\d+ swapped_in=\d+ swapped_out=\d+ waited cpu=\S+ io=\S+ memory=\S+ doing=idle:- top=([^\s,:]+:\d+\+\d+)(,[^\s,:]+:\d+\+\d+){0,4} span=(-|\d+) cpu_top=\S+ io_top=\S+ fault_top=\S+ p10=cpu:[\d.-]+,io:[\d.-]+,memory:[\d.-]+ stalled10=io:[\d.-]+,memory:[\d.-]+ cpu_ticks=\d+:\d+:\d+ disk=(\d+:\d+:\d+:\d+|-) containers=\S+$/;
  assert.equal(lines().length, 1);
  assert.match(lines()[0], LINE, 'numbers, the name of a stack and the names of programs only: nothing of anybody\'s data');
  const largest = / top=(\S+)/.exec(lines()[0])[1].split(',').map((entry) => { const [, mb, swapped] = /:(\d+)\+(\d+)$/.exec(entry); return Number(mb) + Number(swapped); });
  assert.deepEqual(largest, [...largest].sort((a, b) => b - a), 'the largest first, each a program\'s memory and what of it is swapped out, in MB');
  writeFileSync(file, 'an older look\n'.repeat(21000));
  p.cycle();
  assert.equal(lines().length, 20160, 'a week of samples, half a minute apart');
  assert.match(lines().at(-1), LINE);
  p.cleanup();
});

// a made-up /proc: what a sample reads, with numbers a test can move
function fakeHost(root) {
  const proc = join(root, 'proc');
  const put = (base, rel, content) => { const file = join(base, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); };
  put(proc, 'loadavg', '0.50 0.40 0.30 1/200 999\n');
  put(proc, 'meminfo', 'MemTotal:        8000000 kB\nMemAvailable:    2048000 kB\nSwapTotal:          1000 kB\nSwapFree:            400 kB\n');
  put(proc, 'vmstat', 'nr_free_pages 1\npswpin 5\npswpout 9\n');
  put(proc, 'pressure/cpu', 'some avg10=1.50 avg60=1.00 avg300=0.50 total=1\n');
  put(proc, 'pressure/io', 'some avg10=0.20 avg60=0.10 avg300=0.05 total=1\nfull avg10=0.10 avg60=0.00 avg300=0.00 total=1\n');
  put(proc, 'pressure/memory', 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n');
  put(proc, 'stat', 'cpu  100 0 50 800 30 0 20 0 0 0\ncpu0 100 0 50 800 30 0 20 0 0 0\n');
  // two whole disks, their parts and an array over them: only the disks count, or everything would count twice
  put(proc, 'diskstats', [
    '   8       0 sda 10 0 2000 5 20 0 4000 7 0 300 12',
    '   8       1 sda1 10 0 1900 5 20 0 3900 7 0 290 12',
    '   9       0 md0 5 0 999 0 5 0 999 0 0 0 0',
    ' 135       0 sata1 1 0 1000 0 1 0 2000 0 0 100 0',
    ' 135       1 sata1p1 1 0 1000 0 1 0 2000 0 0 100 0',
    '',
  ].join('\n'));
  return {
    proc,
    // title: what the kernel shows between the brackets, spaces and all; box: the group of the container it runs in
    program: (pid, name, { rssKb = 0, swapKb = 0, user = 0, system = 0, faults = 0, read = 0, written = 0, title = name, box = null } = {}) => {
      put(proc, `${pid}/cgroup`, box ? `12:pids:${box}\n11:cpuacct,cpu:${box}\n1:name=systemd:${box}\n` : '1:name=systemd:/\n');
      put(proc, `${pid}/status`, `Name:\t${name}\nUmask:\t0022\nState:\tS (sleeping)\n${rssKb ? `VmRSS:\t${String(rssKb).padStart(8)} kB\nVmSwap:\t${String(swapKb).padStart(8)} kB\n` : ''}`);
      put(proc, `${pid}/stat`, `${pid} (${title}) S 1 ${pid} ${pid} 0 -1 4194560 500 0 ${faults} 0 ${user} ${system} 0 0 20 0 1 0 100 0 0\n`);
      put(proc, `${pid}/io`, `rchar: 9\nwchar: 9\nsyscr: 1\nsyscw: 1\nread_bytes: ${read}\nwrite_bytes: ${written}\ncancelled_write_bytes: 77\n`);
    },
    gone: (pid) => rmSync(join(proc, String(pid)), { recursive: true, force: true }),
  };
}

test('apply.sh: a sample also names who was busy since the sample before — programs and containers by processor, by disk and by memory fetched back from disk — and counts what the processor and the whole disks did (#847)', async () => {
  const p = poller(['munni-nas-prod']);
  p.at('2026-12-26', 1);
  const host = fakeHost(p.root);
  // the two ways a kernel names a container's group; docker knows the names of two of the three
  const [DB, API, OTHER_BOX] = ['a', 'b', 'c'].map((c) => c.repeat(64));
  const asked = join(p.root, 'asked.txt');
  writeFileSync(join(p.bin, 'docker'), `#!/bin/sh\necho "$*" >> "${posix(asked)}"\ncase "$*" in "ps --no-trunc --format {{.ID}} {{.Names}}") printf "%s\\n" "${DB} munni-nas-dev-db-1" "${API} munni-nas-dev-api-1" ;; esac\nexit 0\n`);
  p.set({ MUNNI_PROC_DIR: posix(host.proc) });
  host.program(2, 'kthreadd', { system: 50 });
  host.program(101, 'postgres', { rssKb: 102400, user: 1000, system: 200, faults: 3, read: 1048576, written: 2097152, box: `/docker/${DB}` });
  host.program(102, 'postgres', { rssKb: 102400, user: 100, title: 'postgres: wal writer', box: `/docker/${DB}` });
  host.program(103, 'dotnet', { rssKb: 307200, swapKb: 10240, user: 500, system: 100, faults: 10, box: `/system.slice/docker-${API}.scope` });
  host.program(104, 'cron', { rssKb: 2048, user: 10 });
  host.program(105, 'odd:na,me', { rssKb: 51200, box: `/docker/${OTHER_BOX}` });
  const lines = () => readFileSync(join(p.live, 'host-sample.txt'), 'utf8').split('\n').filter(Boolean);
  const named = () => { try { return readFileSync(join(p.live, '.sample-containers'), 'utf8'); } catch { return ''; } };
  const until = async (done, what) => {
    for (let i = 0; i < 600 && !done(); i += 1) await new Promise((r) => { setTimeout(r, 25); });
    assert.ok(done(), what);
  };
  const HOST = 'load=0.50,0.40,0.30 mem_available_kb=2048000 swap_used_kb=600 swapped_in=5 swapped_out=9 waited cpu=0.50 io=0.05 memory=0.00 doing=idle:-';
  const COUNTED = 'p10=cpu:1.50,io:0.20,memory:0.00 stalled10=io:0.10,memory:0.00 cpu_ticks=1000:800:30 disk=1500:3000:400:2';
  const now = Number(p.clock.FAKE_NOW);

  p.cycle();
  assert.equal(lines()[0], `${now} ${HOST} top=dotnet:300+10,postgres:200+0,odd_na_me:50+0,cron:2+0 span=- cpu_top=- io_top=- fault_top=- ${COUNTED} containers=-`,
    'the first sample has nothing to compare with: what is held, and the counters as they stand');
  await until(() => named().includes(API), 'the look met containers it had no name for: docker is asked, beside the cycle');
  assert.deepEqual(readFileSync(asked, 'utf8').trim().split('\n'), ['ps --no-trunc --format {{.ID}} {{.Names}}'], 'asked once');

  // half a minute later: one program worked and wrote, one was made to wait for its memory, one ended, one is new
  p.clock.FAKE_NOW = String(now + 30);
  host.program(2, 'kthreadd', { system: 80 });
  host.program(101, 'postgres', { rssKb: 102400, user: 1250, system: 200, faults: 3, read: 1048576, written: 5242880, box: `/docker/${DB}` });
  host.program(103, 'dotnet', { rssKb: 307200, swapKb: 10240, user: 540, system: 100, faults: 17, box: `/system.slice/docker-${API}.scope` });
  host.gone(104);
  host.program(105, 'odd:na,me', { rssKb: 51200, written: 1048576, box: `/docker/${OTHER_BOX}` });
  host.program(106, 'backup', { rssKb: 10240, user: 900, written: 99999999 });
  p.cycle();
  assert.equal(lines()[1], `${now + 30} ${HOST} top=dotnet:300+10,postgres:200+0,odd_na_me:50+0,backup:10+0 span=30 cpu_top=postgres:2.5,dotnet:0.4,kthreadd:0.3 io_top=postgres:3.0,odd_na_me:1.0 fault_top=dotnet:7 ${COUNTED} containers=munni-nas-dev-db-1:2.5:3.0:0:200,munni-nas-dev-api-1:0.4:0.0:7:300,cccccccccccc:0.0:1.0:0:50`,
    'seconds of processor, MB of disk and times memory came back from disk in those thirty seconds, per program and per container over all its processes; a program that ended or only just began is not guessed at, and a container docker has no name for goes by the start of its id');
  assert.deepEqual(readdirSync(p.live).filter((f) => /^\.sample-state\./.test(f)), [], 'what a sample compares with is moved into place, nothing is left beside it');
  p.cleanup();
});

test('apply.sh: a look that meets no container it cannot name asks docker nothing, and one that does never waits for the answer (#847)', async () => {
  const p = poller(['munni-nas-prod']);
  p.at('2026-12-26', 1);
  const host = fakeHost(p.root);
  const asked = join(p.root, 'asked.txt');
  const answer = join(p.root, 'answer');
  // a docker that does not answer until this test lets it
  writeFileSync(join(p.bin, 'docker'), `#!/bin/sh\necho "$*" >> "${posix(asked)}"\nwhile [ ! -f "${posix(answer)}" ]; do "${REAL_SLEEP}" 0.05; done\necho "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa munni-nas-dev-db-1"\n`);
  p.set({ MUNNI_PROC_DIR: posix(host.proc) });
  host.program(104, 'cron', { rssKb: 2048, user: 10 });
  p.cycle();
  assert.equal(existsSync(asked), false, 'nothing runs in a container: a quiet look runs no docker at all');
  host.program(101, 'postgres', { rssKb: 102400, user: 1000, box: '/docker/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  p.cycle();
  p.cycle();
  const lines = readFileSync(join(p.live, 'host-sample.txt'), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 3, 'both looks ended and noted their line while docker kept silent');
  assert.deepEqual(readFileSync(asked, 'utf8').trim().split('\n'), ['ps --no-trunc --format {{.ID}} {{.Names}}'], 'one question at a time: the second look does not ask beside the first');
  writeFileSync(answer, '');
  for (let i = 0; i < 600 && !existsSync(join(p.live, '.sample-containers')); i += 1) await new Promise((r) => { setTimeout(r, 25); });
  assert.match(readFileSync(join(p.live, '.sample-containers'), 'utf8'), /^a{64} munni-nas-dev-db-1$/m);
  p.cleanup();
});

test('apply.sh: until the day named, each look leaves a sampler behind that notes the same line every half minute until the next look is due; a newer look takes over from it; after that day it is one line a look again (#847)', async () => {
  const p = poller(['munni-nas-prod']);
  const file = join(p.live, 'host-sample.txt');
  const lines = () => { try { return readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const until = async (done, what) => {
    for (let i = 0; i < 600 && !done(); i += 1) await new Promise((r) => { setTimeout(r, 25); });
    assert.ok(done(), what);
  };
  // the half minute lasts until this test lets it pass
  writeFileSync(join(p.bin, 'sleep'), `#!/bin/sh\nif [ "$1" = 30 ]; then while [ ! -f "${posix(p.root)}/go" ]; do "${REAL_SLEEP}" 0.05; done; fi\nexit 0\n`);
  p.set({ MUNNI_SAMPLE_SECONDS: '30' });
  p.at('2026-12-26', 1, 0);
  p.cycle();
  p.at('2026-12-26', 1, 5);
  const second = p.clock.FAKE_NOW;
  p.cycle();
  assert.equal(lines().length, 2, 'a look notes its own line at once and waits for no sampler');
  writeFileSync(join(p.root, 'go'), '');
  await until(() => lines().filter((l) => l.startsWith(`${second} `)).length >= 10, 'the look and nine samples after it: five minutes, half a minute apart');
  assert.equal(lines().filter((l) => l.startsWith(`${second} `)).length, 10, 'it ends before the next look is due');
  assert.equal(lines().length, 11, 'the sampler the look before left behind gave way to the newer one: nothing is noted twice');

  rmSync(join(p.live, '.sampler'));
  p.set({ MUNNI_SAMPLE_DENSE_UNTIL: '20200101' });
  p.cycle();
  assert.equal(lines().length, 12);
  assert.equal(existsSync(join(p.live, '.sampler')), false, 'after the day named a look leaves no sampler behind');
  p.cleanup();
});

// ---- the poller says what it is doing (#851): operation.txt, read by whoever waits for the NAS

// each stand-in notes the line the poller shows while it runs
const NOTES_NOW = 'head -n 1 "$MUNNI_LIVE_DIR/operation.txt" >> "$MUNNI_LIVE_DIR/../seen.txt"\n';
const bundle = (p, stack, { fails = false } = {}) => {
  const stage = join(p.root, `stage-${stack}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage);
  writeFileSync(join(stage, 'update.sh'), `#!/bin/sh\n${NOTES_NOW}exit ${fails ? 1 : 0}\n`);
  writeFileSync(join(stage, `docker-compose.${stack}.yml`), 'services: {}\n');
  execFileSync('tar', ['-czf', `../munni-nas/published/${stack}.tgz`, '.'], { cwd: stage, env: { ...process.env, TAR_OPTIONS: '--force-local' } });
};

test('apply.sh: every look leaves what the NAS is doing — free with the time of the look, the deploy while it is applied, and how it ended; a deploy that fails is tried again and both tries stay listed', () => {
  const p = poller(['munni-nas-prod']);
  const ops = () => parseOperations(readFileSync(join(p.live, 'operation.txt'), 'utf8'));
  const seen = () => readFileSync(join(p.root, 'seen.txt'), 'utf8').trim().split('\n');
  p.clock.FAKE_HOUR = '01';
  assert.equal(p.cycle().rc, 0);
  assert.deepEqual(ops(), { now: { kind: 'idle', stack: null, ref: null, at: 1798254000 }, done: [] }, 'nothing to do: the time of this look');

  bundle(p, 'munni-nas-prod', { fails: true });
  p.publish('VERSION_NAS_PROD', 'abc123.7\n');
  assert.equal(p.cycle().rc, 1);
  assert.deepEqual(seen(), ['NOW deploy munni-nas-prod abc123.7 1798254000'], 'while its update runs the NAS names the deploy by its stamp');
  assert.deepEqual(ops().done.map((d) => `${d.kind} ${d.stack} ${d.ref} ${d.verdict}`), ['deploy munni-nas-prod abc123.7 failed']);
  assert.equal(ops().now.kind, 'idle');
  assert.ok(!existsSync(join(p.live, '.applied_munni-nas-prod')), 'a failed deploy is not applied');

  bundle(p, 'munni-nas-prod');
  p.clock.FAKE_NOW = '1798254300';
  assert.equal(p.cycle().rc, 0);
  assert.deepEqual(ops().done.map((d) => `${d.ref} ${d.verdict} ${d.from}`), ['abc123.7 failed 1798254000', 'abc123.7 ok 1798254300']);
  assert.equal(readFileSync(join(p.live, '.applied_munni-nas-prod'), 'utf8').trim(), 'abc123.7');
  assert.equal(p.cycle().rc, 0);
  assert.equal(ops().done.length, 2, 'a look that finds the deploy applied does not apply it again');
  p.cleanup();
});

test('apply.sh: a backup and a restore are named the same way while they run, and the list of what ended keeps the last twenty', () => {
  const p = poller(['munni-nas-prod']);
  const ops = () => parseOperations(readFileSync(join(p.live, 'operation.txt'), 'utf8'));
  const seen = () => readFileSync(join(p.root, 'seen.txt'), 'utf8').trim().split('\n');
  writeFileSync(join(p.dir('munni-nas-prod'), 'backup.sh'), `#!/bin/sh\n${NOTES_NOW}[ -f "$(dirname "$0")/.fails" ] && exit 1\nexit 0\n`);
  writeFileSync(join(p.dir('munni-nas-prod'), 'restore.sh'), `#!/bin/sh\n${NOTES_NOW}exit 0\n`);
  assert.equal(p.cycle().rc, 0);
  assert.deepEqual(seen(), ['NOW backup munni-nas-prod night 1798254000']);
  assert.deepEqual(ops().done.map((d) => `${d.kind} ${d.stack} ${d.ref} ${d.verdict}`), ['backup munni-nas-prod night ok']);

  p.publish('restore-munni-nas-prod.key', 'KEY-PEM');
  p.publish('RESTORE_NAS_PROD', restoreRequest({ id: '20261226120000' }));
  assert.equal(p.cycle().rc, 0);
  assert.equal(seen()[1], 'NOW restore munni-nas-prod 20261226120000 1798254000', 'a restore carries the id of its request');
  assert.equal(ops().done.at(-1).verdict, 'ok');
  p.publish('RESTORE_NAS_PROD', restoreRequest({ id: '20261226130000' }));
  p.cycle();
  assert.deepEqual([ops().done.at(-1).ref, ops().done.at(-1).verdict], ['20261226130000', 'failed'], 'a request without its key ended badly');

  writeFileSync(join(p.live, 'operation.txt'), `NOW idle - - 1\n${Array.from({ length: 25 }, (_, i) => `DONE seed munni-nas-prod - ok ${i} ${i}`).join('\n')}\n`);
  writeFileSync(join(p.dir('munni-nas-prod'), '.fails'), '');
  p.publish('BACKUP_NAS_PROD', 'ask.1\n');
  assert.equal(p.cycle().rc, 1);
  assert.equal(ops().done.length, 20);
  assert.deepEqual([ops().done[0].from, ops().done.at(-1).kind, ops().done.at(-1).ref, ops().done.at(-1).verdict], [6, 'backup', 'asked', 'failed'], 'the oldest lines made room for the newest');
  p.cleanup();
});
