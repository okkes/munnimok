import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const UPDATE = new URL('../../deploy/update.sh', import.meta.url);
const APPLY = new URL('../../deploy/nas/apply.sh', import.meta.url);

// the sleep on the PATH below is a stub, so what has to hang waits on the real one
const REAL_SLEEP = execFileSync('sh', ['-c', 'command -v sleep'], { encoding: 'utf8' }).trim();
const alive = (pid) => {
  try { execFileSync('sh', ['-c', `kill -0 ${pid}`], { stdio: 'ignore' }); return true; } catch { return false; }
};

// ticking: the stub sleep takes a moment, so a limit counted in sleeps leaves a hanging fake the time to start
function fakeBin(dir, { ticking = false } = {}) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
if [ -n "$FAKE_HANG" ]; then
  case "$*" in *"$FAKE_HANG"*) echo $$ >> "$FAKE_PIDS"; exec "$FAKE_REAL_SLEEP" 300 ;; esac
fi
case "$*" in
  *"select count(*) from roles"*) echo $FAKE_READY ;;
  *" ps -aq") [ -f "$FAKE_STATES" ] && awk '{ print $1 }' "$FAKE_STATES" ;;
  inspect*) [ -f "$FAKE_STATES" ] && for last in "$@"; do :; done && awk -v id="$last" '$1 == id { print $2 " " $3 " " $4 }' "$FAKE_STATES" ;;
esac
[ -n "$GT_ADMIN_EMAIL" ] && [ -n "$GT_ADMIN_PASSWORD" ] && [ -n "$GT_TOKEN" ] && printf 'its environment holds the GlitchTip values\\n' >> "$FAKE_LOG"
exit 0
`);
  // a sleep is where time passes: what the containers say next is swapped in there
  writeFileSync(join(bin, 'sleep'), ticking ? '#!/bin/sh\nexec "$FAKE_REAL_SLEEP" 0.05\n' : '#!/bin/sh\n[ -f "$FAKE_STATES.next" ] && mv "$FAKE_STATES.next" "$FAKE_STATES"\nexit 0\n');
  writeFileSync(join(bin, 'flock'), '#!/bin/sh\nexit 0\n');
  for (const f of ['docker', 'sleep', 'flock']) chmodSync(join(bin, f), 0o755);
  const log = join(dir, 'docker.log');
  const pids = join(dir, 'pids.log');
  writeFileSync(log, '');
  writeFileSync(pids, '');
  return {
    log,
    env: (extra = {}) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_READY: '1', FAKE_HANG: '', FAKE_PIDS: pids, FAKE_REAL_SLEEP: REAL_SLEEP, FAKE_STATES: join(dir, 'states'), ...extra }),
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
    pids: () => readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number),
    clear: () => writeFileSync(log, ''),
  };
}

const ENV_COMPOSE = 'services:\n  postgres-prod:\n    image: postgres\n  web-prod:\n    image: web\n  logto-prod:\n    image: svhd/logto\n';
const SHARED_COMPOSE = 'services:\n  glitchtip-db:\n    image: postgres\n  glitchtip:\n    image: glitchtip/glitchtip\n';

function apply({ token = '', hang = '', shared = false, user = 'okkes' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'munni-apply-'));
  copyFileSync(UPDATE, join(dir, 'update.sh'));
  const compose = shared ? 'docker-compose.munni-nas-shared.yml' : 'docker-compose.munni-nas-prod.yml';
  writeFileSync(join(dir, compose), shared ? SHARED_COMPOSE : ENV_COMPOSE);
  writeFileSync(join(dir, '.env'), [
    `GHCR_USER=${user}`, `GHCR_PAT=${token}`, 'LOGTO_SEED_INFRA_ID=infra0123456789abcdef', 'LOGTO_SEED_INFRA_SECRET=s3cr3t',
    'GLITCHTIP_SEED_EMAIL=admin@munni.nas', 'GLITCHTIP_SEED_PASSWORD=gt-pw', 'GLITCHTIP_SEED_TOKEN=0123456789abcdef0123456789abcdef01234567', '',
  ].join('\n'));
  const fake = fakeBin(dir, { ticking: hang !== '' });
  const out = execFileSync('sh', ['./update.sh', compose], { cwd: dir, env: fake.env({ FAKE_HANG: hang, ...(hang ? { MUNNI_CALL_LIMIT: '8' } : {}) }), encoding: 'utf8' });
  return { dir, out, calls: fake.calls(), pids: fake.pids() };
}

function seed({ ready = true, admin = true, shared = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'munni-seed-'));
  copyFileSync(UPDATE, join(dir, 'update.sh'));
  const compose = shared ? 'docker-compose.munni-nas-shared.yml' : 'docker-compose.munni-nas-prod.yml';
  writeFileSync(join(dir, compose), shared ? SHARED_COMPOSE : ENV_COMPOSE);
  writeFileSync(join(dir, '.env'), [
    'GHCR_USER=okkes', 'GHCR_PAT=',
    'LOGTO_SEED_INFRA_ID=infra0123456789abcdef', 'LOGTO_SEED_INFRA_SECRET=s3cr3t',
    admin ? 'LOGTO_SEED_ADMIN_ID=admin0123456789abcdef' : '', admin ? 'LOGTO_SEED_ADMIN_SECRET=adm1n' : '',
    'GLITCHTIP_SEED_EMAIL=admin@munni.nas', 'GLITCHTIP_SEED_PASSWORD=gt-pw', 'GLITCHTIP_SEED_TOKEN=0123456789abcdef0123456789abcdef01234567', '',
  ].join('\n'));
  const fake = fakeBin(dir);
  const out = execFileSync('sh', ['./update.sh', '--seed', compose], { cwd: dir, env: fake.env({ FAKE_READY: ready ? '1' : '0' }), encoding: 'utf8' });
  return { dir, out, calls: fake.calls(), raw: readFileSync(fake.log, 'utf8') };
}

test('update.sh apply: without a registry token the stored ghcr login is DROPPED before the pull (a revoked one made every public pull answer "denied", #365); with a token it logs in fresh', () => {
  const anonymous = apply();
  const pullAt = anonymous.calls.findIndex((c) => c.startsWith('compose ') && c.includes(' pull'));
  assert.ok(pullAt > 0, 'the pull happens');
  assert.ok(anonymous.calls.slice(0, pullAt).some((c) => c === 'logout ghcr.io'), 'the daemon forgets the old credential first');
  assert.ok(!anonymous.calls.some((c) => c.startsWith('login ')), 'nothing to log in with');
  const withToken = apply({ token: 'ghp_fresh' });
  assert.ok(withToken.calls.some((c) => c === 'login ghcr.io -u okkes --password-stdin'), 'a token logs in');
  assert.ok(!withToken.calls.some((c) => c === 'logout ghcr.io'), 'a working login is kept');
  assert.ok(withToken.calls.some((c) => c.endsWith(' up -d --remove-orphans')), 'then the stack comes up, and what left it goes');
});

test('update.sh apply: a token without a registry user pulls anonymously instead of logging in under a name the stack never gave', () => {
  const run = apply({ token: 'ghp_fresh', user: '' });
  assert.ok(!run.calls.some((c) => c.startsWith('login ')), 'no login without a user');
  assert.ok(run.calls.some((c) => c === 'logout ghcr.io'), 'the stored credential is dropped as without a token');
  assert.ok(run.calls.some((c) => c.endsWith(' up -d --remove-orphans')), 'the stack still comes up');
});

const CHECKED_COMPOSE = [
  'services:', '  postgres-prod:', '    image: postgres', '    healthcheck:', '      test: ["CMD-SHELL", "pg_isready"]',
  '  api-prod:', '    image: api', '    healthcheck:', '      test: ["CMD-SHELL", "wget"]',
  '  logto-prod:', '    image: svhd/logto', '',
].join('\n');

// states: one "id service state health" line per container, as docker inspect is asked for them
function applyChecked({ states, next, limit = '15' }) {
  const dir = mkdtempSync(join(tmpdir(), 'munni-well-'));
  copyFileSync(UPDATE, join(dir, 'update.sh'));
  const compose = 'docker-compose.munni-nas-prod.yml';
  writeFileSync(join(dir, compose), CHECKED_COMPOSE);
  writeFileSync(join(dir, '.env'), 'GHCR_USER=okkes\nGHCR_PAT=\n');
  writeFileSync(join(dir, 'states'), states.join('\n') + '\n');
  if (next) writeFileSync(join(dir, 'states.next'), next.join('\n') + '\n');
  const fake = fakeBin(dir);
  let code = 0;
  let out = '';
  try {
    out = execFileSync('sh', ['./update.sh', compose], { cwd: dir, env: fake.env({ MUNNI_HEALTH_LIMIT: limit }), encoding: 'utf8' });
  } catch (e) {
    code = e.status;
    out = String(e.stdout);
  }
  return { dir, code, out, status: readFileSync(join(dir, 'status-docker-compose.munni-nas-prod.log'), 'utf8'), calls: fake.calls() };
}

test('update.sh apply: a deploy counts as applied only once the services with a check of their own are well — an api that never turns healthy fails it and its log lines are kept', () => {
  const crashing = applyChecked({ states: ['c1 postgres-prod running healthy', 'c2 api-prod restarting starting', 'c3 logto-prod running -'] });
  assert.equal(crashing.code, 1, 'the poller writes no marker for this stamp');
  assert.match(crashing.out, /not well 15s after the start: api-prod\(restarting\/starting\) — this deploy does not count as applied/);
  assert.match(crashing.status, /--- api-prod\(restarting\/starting\) is not well, last 60 log lines ---/);
  assert.ok(crashing.calls.some((c) => c.endsWith(' logs --tail=60 api-prod')), 'what the api said is in the status file');
});

test('update.sh apply: a service still starting is waited for, one without a check of its own is not asked, and a missing container of a checked service is named', () => {
  const slow = applyChecked({
    states: ['c1 postgres-prod running healthy', 'c2 api-prod running starting', 'c3 logto-prod restarting -'],
    next: ['c1 postgres-prod running healthy', 'c2 api-prod running healthy', 'c3 logto-prod restarting -'],
  });
  assert.equal(slow.code, 0, 'well after the wait');
  assert.doesNotMatch(slow.out, /not well/);
  const absent = applyChecked({ states: ['c1 postgres-prod running healthy'] });
  assert.equal(absent.code, 1);
  assert.match(absent.out, /api-prod\(absent\)/);
});

test('logto seed (an environment): waits for Logto\'s roles in the environment\'s OWN postgres service, then upserts the infra app + its Management API role and the admin-tenant app with m-admin\'s roles — idempotent statements only', () => {
  const { dir, out, calls } = seed();
  assert.match(out, /machine credentials in place \(infra \+ admin tenant\)/);
  assert.ok(calls.every((c) => c.includes('postgres-prod psql')), 'an environment stack seeds Logto only — GlitchTip is the shared stack\'s');
  const psql = calls.find((c) => c.includes('ON_ERROR_STOP=1'));
  assert.ok(psql, 'one psql call carries every statement');
  assert.match(psql, /^compose --env-file \.env -f docker-compose\.munni-nas-prod\.yml exec -T postgres-prod psql -U munni -d logto -v ON_ERROR_STOP=1 -q/, 'the postgres service carries the environment\'s name');
  assert.match(psql, /insert into applications \(tenant_id, id, name, secret, description, type, oidc_client_metadata, custom_client_metadata\) values \('default', 'infra0123456789abcdef', 'infra \(munni setup\)', 's3cr3t'/);
  assert.match(psql, /on conflict \(id\) do update set secret = excluded.secret/);
  assert.match(psql, /delete from applications where tenant_id='default' and name='infra \(munni setup\)' and id <> 'infra0123456789abcdef'/, 'a re-minted credential replaces the old one by name');
  assert.match(psql, /r.name = 'Logto Management API access'/);
  assert.match(psql, /values \('admin', 'admin0123456789abcdef', 'infra admin \(munni setup\)', 'adm1n'/);
  assert.match(psql, /ar.application_id = 'm-admin'/, 'the admin-tenant app inherits the console credential\'s roles');
  assert.equal(existsSync(join(dir, '.logto-seed-pending')), false, 'no retry marker after a seed that ran');
  assert.equal(calls.filter((c) => c.includes('select count(*) from roles')).length, 1, 'ready at the first look');
});

test('logto seed: without the admin credential only the default tenant is seeded; while Logto has no roles yet the seed leaves the pending marker for the poller and the wait is bounded', () => {
  const noAdmin = seed({ admin: false });
  const psql = noAdmin.calls.find((c) => c.includes('ON_ERROR_STOP=1'));
  assert.ok(psql.includes("'default'") && !psql.includes("'admin',"), 'default-tenant statements only');
  const notReady = seed({ ready: false });
  assert.match(notReady.out, /has not created its roles yet — retried next cycle/);
  assert.ok(existsSync(join(notReady.dir, '.logto-seed-pending')));
  assert.equal(notReady.calls.filter((c) => c.includes('select count(*) from roles')).length, 60, 'the wait is bounded');
  assert.ok(notReady.calls.every((c) => c.includes('select count(*) from roles')), 'no insert before the roles exist');
});

test('glitchtip seed (the shared stack): once the migrations are applied, the admin and the minted API token are created inside the container by a Django shell — idempotent, values by env, never on the command line', () => {
  const { dir, out, raw, calls } = seed({ shared: true });
  assert.match(out, /glitchtip seed: admin \+ API token in place/);
  const started = calls.filter((c) => c.startsWith('compose '));
  assert.ok(started.length >= 2 && started.every((c) => c.includes(' glitchtip ')), 'the shared stack seeds GlitchTip only — it runs no Logto');
  assert.match(raw, /exec -T glitchtip \.\/manage\.py migrate --check/, 'readiness = migrations applied');
  assert.match(raw, /exec -T -e GT_ADMIN_EMAIL -e GT_ADMIN_PASSWORD -e GT_TOKEN glitchtip \.\/manage\.py shell -c/, 'the values ride the environment');
  assert.match(raw, /create_superuser\(email, password\)/);
  assert.match(raw, /APIToken\.objects\.filter\(token=token\)\.exists\(\)/, 'an existing token is left alone');
  assert.match(raw, /APIToken\.objects\.create\(user=u, token=token/, 'the MINTED token value is created — the bootstrap already knows it');
  assert.ok(!raw.includes('gt-pw') && !raw.includes('0123456789abcdef0123456789abcdef01234567'), 'no secret on a docker command line');
  assert.equal(calls.filter((c) => c === 'its environment holds the GlitchTip values').length, 1, 'the one call that needs them finds them in its environment');
  assert.equal(existsSync(join(dir, '.glitchtip-seed-pending')), false);
});

test('update.sh: a seed call that never returns is stopped at its limit and the seed is left for the next cycle — the apply itself runs to its end (#751)', () => {
  for (const [hang, said, marker, shared] of [
    ['select count(*) from roles', /logto seed: the database did not answer within 8s — retried next cycle/, '.logto-seed-pending', false],
    ['ON_ERROR_STOP=1', /logto seed FAILED — retried next cycle/, '.logto-seed-pending', false],
    ['migrate --check', /glitchtip seed: GlitchTip did not answer within 16s — retried next cycle/, '.glitchtip-seed-pending', true],
    ['manage.py shell', /glitchtip seed FAILED — retried next cycle/, '.glitchtip-seed-pending', true],
  ]) {
    const run = apply({ hang, shared });
    assert.match(run.out, said);
    assert.ok(existsSync(join(run.dir, marker)), `${hang}: the seed waits for the next cycle`);
    assert.ok(run.calls.includes('image prune -f'), `${hang}: the apply went on after the seed`);
    assert.equal(run.pids.length, 1, `${hang}: one call hung, and none was tried after it`);
    assert.equal(alive(run.pids[0]), false, `${hang}: the hung call is gone`);
  }
});

test('logto seed: its statements give up on a lock another session holds, instead of waiting for ever (#751)', () => {
  const psql = seed().calls.find((c) => c.includes('ON_ERROR_STOP=1'));
  const at = (text) => psql.indexOf(text);
  assert.ok(at("set lock_timeout = '20s'") > 0 && at("set statement_timeout = '60s'") > 0);
  assert.ok(at("set lock_timeout = '20s'") < at('delete from applications'), 'set before the first statement that writes');
});

const stampOf = (stack) => `VERSION_${stack.replace(/^munni-/, '').replace(/-/g, '_').toUpperCase()}`;
// like the real update.sh, the fake works from its own folder (apply.sh runs it by path) and logs that folder + its arguments
const OK_UPDATE = '#!/bin/sh\ncd "$(dirname "$0")"\nprintf "update %s %s\\n" "$(basename "$(pwd)")" "$*" >> "$FAKE_LOG"\nexit 0\n';
const FAILING_UPDATE = '#!/bin/sh\ncd "$(dirname "$0")"\nprintf "update %s %s\\n" "$(basename "$(pwd)")" "$*" >> "$FAKE_LOG"\necho boom\nexit 1\n';

function liveDir({ ticking = false, extra = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'munni-apply-'));
  const live = join(root, 'munni-nas');
  const published = join(live, 'published');
  mkdirSync(published, { recursive: true });
  copyFileSync(APPLY, join(live, 'apply.sh'));
  const fake = fakeBin(root, { ticking });
  // forward slashes + --force-local: GNU tar under MSYS (Windows) would read "C:\…" as a remote host; both are no-ops on Linux
  const posix = (p) => p.replaceAll('\\', '/');
  // these cycles are about deploys: nothing of the machine they run on is sampled, so no stand-in is asked about it
  const env = fake.env({ MUNNI_LIVE_DIR: posix(live), MUNNI_PUBLISHED_DIR: posix(published), TAR_OPTIONS: '--force-local', MUNNI_PROC_DIR: posix(join(root, 'no-proc')), ...extra });
  return {
    root, live, published, fake,
    run: () => {
      try { return { out: execFileSync('sh', ['./apply.sh'], { cwd: live, env, encoding: 'utf8' }).trim(), rc: 0 }; } catch (e) { return { out: String(e.stdout).trim(), rc: e.status }; }
    },
    bundle: (stack, updateScript = OK_UPDATE) => {
      const stage = join(root, `stage-${stack}-${Date.now()}`);
      mkdirSync(stage, { recursive: true });
      writeFileSync(join(stage, 'update.sh'), updateScript);
      writeFileSync(join(stage, `docker-compose.${stack}.yml`), 'services: {}\n');
      writeFileSync(join(stage, '.env'), 'X=1\n');
      // relative paths from inside the staging dir: every tar (GNU, bsd) takes them
      execFileSync('tar', ['-czf', `../munni-nas/published/${stack}.tgz`, '.'], { cwd: stage, env });
    },
    stamp: (stack, value) => writeFileSync(join(published, stampOf(stack)), `${value}\n`),
    marker: (stack) => (existsSync(join(live, `.applied_${stack}`)) ? readFileSync(join(live, `.applied_${stack}`), 'utf8').trim() : null),
    target: (stack) => join(root, stack),
    log: () => readFileSync(join(live, 'deploy.log'), 'utf8'),
  };
}

test('apply.sh: a new stamp unpacks its bundle next to the live dir and runs its update.sh — the shared stack first, then every environment; the marker records the stamp; nothing new means nothing run; a failed update keeps its marker for the next cycle', () => {
  const nas = liveDir();
  for (const s of ['munni-nas-shared', 'munni-nas-prod']) nas.bundle(s);
  nas.bundle('munni-nas-staging', FAILING_UPDATE);
  for (const s of ['munni-nas-prod', 'munni-nas-shared', 'munni-nas-staging']) nas.stamp(s, 'abc123.7');
  const first = nas.run();
  assert.equal(first.rc, 1, 'one stack failed');
  assert.deepEqual(nas.fake.calls(), ['update munni-nas-shared docker-compose.munni-nas-shared.yml', 'update munni-nas-prod docker-compose.munni-nas-prod.yml', 'update munni-nas-staging docker-compose.munni-nas-staging.yml'], 'the shared stack first (the environments join its network), each update.sh in its own folder with its compose file');
  assert.equal(nas.marker('munni-nas-shared'), 'abc123.7');
  assert.equal(nas.marker('munni-nas-prod'), 'abc123.7');
  assert.equal(nas.marker('munni-nas-staging'), null, 'a failed update leaves no marker — retried next cycle');
  assert.equal(first.out, 'cycle done rc=1 munni-nas-prod=abc123.7 munni-nas-shared=abc123.7');
  assert.ok(existsSync(join(nas.target('munni-nas-prod'), 'docker-compose.munni-nas-prod.yml')), 'unpacked into <parent of live>/<stack>');
  assert.match(nas.log(), /munni-nas-staging FAILED/);
  assert.match(nas.log(), /munni-nas-shared ok/);

  nas.fake.clear();
  nas.bundle('munni-nas-staging');
  const second = nas.run();
  assert.equal(second.rc, 0);
  assert.deepEqual(nas.fake.calls(), ['update munni-nas-staging docker-compose.munni-nas-staging.yml'], 'only the stack whose marker does not match its stamp');
  assert.equal(second.out, 'cycle done rc=0 munni-nas-prod=abc123.7 munni-nas-shared=abc123.7 munni-nas-staging=abc123.7');
  nas.fake.clear();
  assert.equal(nas.run().rc, 0);
  assert.deepEqual(nas.fake.calls(), [], 'a quiet cycle runs nothing');

  nas.stamp('munni-nas-prod', 'def456.8');
  assert.equal(nas.run().rc, 0);
  assert.deepEqual(nas.fake.calls(), ['update munni-nas-prod docker-compose.munni-nas-prod.yml']);
  assert.equal(nas.marker('munni-nas-prod'), 'def456.8');
  assert.equal(nas.marker('munni-nas-shared'), 'abc123.7');
});

test('apply.sh: a stamp reading "remove" stops the stack\'s containers with its env file, deletes its folder, bundle and stamp, and marks it removed — even when an older script had copied the stamp into the marker', () => {
  const nas = liveDir();
  const stack = 'munni-nas-staging';
  const target = nas.target(stack);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, `docker-compose.${stack}.yml`), 'services: {}\n');
  writeFileSync(join(target, '.env'), 'X=1\n');
  writeFileSync(join(nas.published, `${stack}.tgz`), 'not really a tarball');
  nas.stamp(stack, 'remove');
  writeFileSync(join(nas.live, `.applied_${stack}`), 'remove\n');
  assert.equal(nas.run().rc, 0);
  assert.deepEqual(nas.fake.calls(), [`compose --env-file .env -f docker-compose.${stack}.yml down -v --remove-orphans`], 'containers and volumes go through compose with the stack\'s own env file');
  assert.equal(existsSync(target), false, 'the stack folder is gone');
  assert.equal(existsSync(join(nas.published, `${stack}.tgz`)), false);
  assert.equal(existsSync(join(nas.published, stampOf(stack))), false);
  assert.equal(nas.marker(stack), 'removed');
  assert.match(nas.log(), /munni-nas-staging removed/);
  nas.fake.clear();
  assert.equal(nas.run().out, 'cycle done rc=0 munni-nas-staging=removed');
  assert.deepEqual(nas.fake.calls(), []);
});

test('apply.sh: a seed that could not run yet (.logto-seed-pending / .glitchtip-seed-pending) is retried every cycle through update.sh --seed', () => {
  const nas = liveDir();
  for (const [stack, marker] of [['munni-nas-prod', '.logto-seed-pending'], ['munni-nas-shared', '.glitchtip-seed-pending']]) {
    const target = nas.target(stack);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'update.sh'), OK_UPDATE);
    writeFileSync(join(target, `docker-compose.${stack}.yml`), 'services: {}\n');
    writeFileSync(join(target, marker), '');
  }
  assert.equal(nas.run().rc, 0);
  assert.deepEqual(nas.fake.calls().sort(), ['update munni-nas-prod --seed docker-compose.munni-nas-prod.yml', 'update munni-nas-shared --seed docker-compose.munni-nas-shared.yml']);
  assert.match(nas.log(), /seed pending in munni-nas-prod — retrying/);
});

// an update that hangs with a child of its own: both name themselves first
const HUNG_UPDATE = '#!/bin/sh\ncd "$(dirname "$0")"\nprintf "update %s %s\\n" "$(basename "$(pwd)")" "$*" >> "$FAKE_LOG"\nsh -c \'echo $$ >> "$FAKE_PIDS"; exec "$FAKE_REAL_SLEEP" 300\' &\necho $$ >> "$FAKE_PIDS"\nwait\n';

test('apply.sh: an update that never returns is stopped at the limit with everything it started — the stacks after it are applied in the same cycle, and the next cycle finds nothing in its way (#751)', () => {
  const nas = liveDir({ ticking: true, extra: { MUNNI_STEP_LIMIT: '20' } });
  nas.bundle('munni-nas-prod', HUNG_UPDATE);
  nas.bundle('munni-nas-staging');
  for (const s of ['munni-nas-prod', 'munni-nas-staging']) nas.stamp(s, 'abc123.7');
  const first = nas.run();
  assert.equal(first.rc, 1);
  assert.equal(nas.marker('munni-nas-prod'), null, 'no marker: retried next cycle');
  assert.equal(nas.marker('munni-nas-staging'), 'abc123.7', 'the stack after it is not kept waiting');
  assert.match(nas.log(), /munni-nas-prod: its update was still running after 20s and was stopped/);
  assert.match(nas.log(), /munni-nas-prod FAILED/);
  const pids = nas.fake.pids();
  assert.equal(pids.length, 2, 'the update and its own child');
  assert.deepEqual(pids.map(alive), [false, false], 'both are gone');

  nas.bundle('munni-nas-prod');
  assert.equal(nas.run().rc, 0);
  assert.equal(nas.marker('munni-nas-prod'), 'abc123.7');
});
