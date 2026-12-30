import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRATCH = mkdtempSync(join(tmpdir(), 'munni-serve-test-'));
const RENDER = join(SCRATCH, 'rendered');
const PLATFORMS = join(SCRATCH, 'platforms');
process.env.MUNNI_RENDER_DIR = RENDER;
process.env.MUNNI_PLATFORMS_DIR = PLATFORMS;
delete process.env.PLATFORM_DOMAIN;
// the repository holds no platform config (#416), so the platforms are inline
const PLATFORM_FILES = {
  lcl: { platform: 'lcl', label: 'This computer', delivery: 'docker', registry: 'ghcr.io/okkes', sharedChannel: 'dev' },
  nas: { platform: 'nas', label: 'Synology NAS', delivery: 'synology', domain: '${PLATFORM_DOMAIN}', registry: 'ghcr.io/okkes', publishedPath: '/docker/munni-nas/published', sharedChannel: 'latest' },
};
for (const [p, cfg] of Object.entries(PLATFORM_FILES)) {
  mkdirSync(join(PLATFORMS, p, 'envs'), { recursive: true });
  writeFileSync(join(PLATFORMS, p, 'platform.json'), `${JSON.stringify(cfg, null, 2)}\n`);
}
writeFileSync(join(PLATFORMS, 'lcl', 'envs', 'prod.json'), JSON.stringify({ env: 'prod', slot: 0, channel: 'dev', features: { android: true, banking: ['gocardless'], signin: ['google'] } }));

const { createApp, OPERATOR_NAMES, toolFor, LCL_STACKS, lanCandidates, caListingHasFingerprint, staleCaddyRoots, allRequisitions } = await import('../setup/serve.mjs');
const { loadLocalValues, saveLocalValues, loadWizardStore, forgetWizardValues } = await import('../modules/localstore.mjs');
const { loadStack, loadEnv, platformEnvs, removeEnv, saveEnv, loadPlatform } = await import('../modules/stack.mjs');
const { fakeGh } = await import('./fixture.mjs');
const { writeApplied } = await import('../modules/config.mjs');

test.after(() => { if (process.env.MUNNI_KEEP_SCRATCH) console.log(`scratch kept at ${SCRATCH}`); else rmSync(SCRATCH, { recursive: true, force: true }); });

function fakeRes() {
  const res = { statusCode: 0, headers: null, chunks: [], ended: false };
  res.writeHead = (code, headers) => { res.statusCode = code; res.headers = headers; };
  res.write = (c) => res.chunks.push(String(c));
  res.end = (c) => { if (c) res.chunks.push(String(c)); res.ended = true; };
  res.text = () => res.chunks.join('');
  res.json = () => JSON.parse(res.chunks.join(''));
  return res;
}
const fakeReq = ({ method = 'GET', url = '/', host = '127.0.0.1:8377', token = 'tok', body } = {}) => {
  const listeners = {};
  return {
    method,
    url,
    headers: { host, ...(token ? { 'x-setup-token': token } : {}) },
    on(event, cb) {
      listeners[event] = cb;
      if (event === 'end') { if (body !== undefined) listeners.data?.(JSON.stringify(body)); cb(); }
      return this;
    },
  };
};
const settle = async (res) => { for (let i = 0; i < 200 && !res.ended; i++) await new Promise((r) => setTimeout(r, 10)); };
const scriptedSpawn = (spawned, outputFor = () => 'ok\n', codeFor = () => 0) => (cmd, args, opts) => {
  const record = { cmd, args, opts, input: undefined };
  spawned.push(record);
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end: (data) => { record.input = data; } };
  queueMicrotask(() => {
    child.stdout.emit('data', outputFor(spawned.length, args, cmd));
    child.emit('close', codeFor(spawned.length, args, cmd));
  });
  return child;
};
const jsonRes = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const runs = [];
const validations = [];
const spawnedByApp = [];
// the shared app never touches the machine: no real process, no network
const app = createApp({
  token: 'tok',
  probeImpl: async () => false,
  runImpl: (res, cmd, args, opts) => { runs.push({ cmd, args, opts }); res.writeHead(200, {}); res.end('[exit 0]\n'); },
  spawnImpl: scriptedSpawn(spawnedByApp, () => 'dev\n'),
  validateImpl: async (provider, values, opts) => { validations.push({ provider, values, opts }); return { ok: true, detail: 'fake' }; },
  netFetchImpl: async () => { throw new Error('no network in tests'); },
});
const call = async (a, opts) => { const res = fakeRes(); await a(fakeReq(opts), res); await settle(res); return res; };
const post = (a, url, body) => call(a, { method: 'POST', url, body });

test('guards: no token 401, bad host 403, the served page carries the token, non-api paths and unknown routes 404', async () => {
  assert.equal((await call(app, { url: '/api/status', token: null })).statusCode, 401);
  assert.equal((await call(app, { url: '/api/status', host: 'evil.example' })).statusCode, 403);
  const page = await call(app, { url: '/', token: null });
  assert.equal(page.statusCode, 200);
  assert.match(page.text(), /__SETUP_HELPER__=\{token:"tok"\}/);
  assert.equal(page.headers['content-security-policy'], "frame-ancestors 'none'", 'the page is shown only as a page of its own');
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.equal((await call(app, { url: '/etc/passwd', token: null })).statusCode, 404);
  assert.equal((await call(app, { url: '/api/nope' })).statusCode, 404);
});

test('wizard values: every value lands in the named platform and nowhere else; no platform, no store; non-operator names are dropped; an empty value forgets', async () => {
  assert.equal((await post(app, '/api/wizard/values', { values: { GOCARDLESS_SECRET_ID: 'nowhere' } })).statusCode, 400, 'a value without a platform is refused');
  const r = await post(app, '/api/wizard/values', { values: { GOCARDLESS_SECRET_ID: 'gc-id-value', SYNOLOGY_URL: 'https://nas:5001', PLATFORM_DOMAIN: 'nas.example', PATH: 'evil', POSTGRES_PASSWORD: 'not-yours' }, platform: 'nas' });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json().stored.sort(), ['GOCARDLESS_SECRET_ID', 'PLATFORM_DOMAIN', 'SYNOLOGY_URL']);
  const store = loadWizardStore();
  assert.equal(store.platforms.nas.GOCARDLESS_SECRET_ID, 'gc-id-value', 'the bank provider is the nas platform\'s alone');
  assert.equal(store.platforms.nas.SYNOLOGY_URL, 'https://nas:5001');
  assert.equal(store.platforms.nas.PLATFORM_DOMAIN, 'nas.example');
  assert.equal(store.platforms.lcl?.GOCARDLESS_SECRET_ID, undefined, 'nothing of it reaches another platform');
  assert.deepEqual(store.machine, {}, 'nothing of it is this computer\'s');
  assert.equal(store.platforms.nas.PATH, undefined);
  assert.equal(store.platforms.nas.POSTGRES_PASSWORD, undefined, 'generated names are not operator input');
  const get = await call(app, { url: '/api/wizard/values?platform=nas' });
  assert.equal(get.json().platform.GOCARDLESS_SECRET_ID, 'gc-id-value');
  assert.deepEqual((await call(app, { url: '/api/wizard/values?platform=lcl' })).json().platform, {}, 'the lcl view is empty');
  assert.equal(get.json().platform.SYNOLOGY_URL, 'https://nas:5001');
  assert.deepEqual((await call(app, { url: '/api/wizard/values' })).json().platform, {});
  const forget = await post(app, '/api/wizard/values', { values: { SYNOLOGY_URL: '' }, platform: 'nas' });
  assert.deepEqual(forget.json().forgotten, ['SYNOLOGY_URL']);
  assert.equal(loadWizardStore().platforms.nas.SYNOLOGY_URL, undefined);
});

test('status: the platforms, the lcl stacks, and the stores by NAME — never a value', async () => {
  const res = await call(app, { url: '/api/status' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(body.platforms.map((p) => p.platform), ['lcl', 'nas']);
  const lcl = body.platforms[0];
  assert.equal(lcl.sharedStack, 'munni-lcl-shared');
  assert.equal(lcl.sharedEnvironment, 'lcl-shared');
  const sharedStack = body.stacks['munni-lcl-shared'];
  assert.deepEqual(Object.keys(sharedStack.urls).sort(), ['control', 'glitchtip', 'pgadmin', 'vault']);
  assert.deepEqual(Object.keys(sharedStack.services).sort(), ['control', 'glitchtip', 'pgadmin', 'vault']);
  assert.equal(sharedStack.urls.vault, 'https://localhost:8384');
  assert.deepEqual(lcl.envs.map((e) => [e.env, e.stack, e.environment, e.slot]), [['prod', 'munni-lcl-prod', 'lcl-prod', 0]]);
  assert.equal(lcl.envs[0].store.androidPackage, 'app.munni.lcl.prod');
  const nas = body.platforms[1];
  assert.equal(nas.delivery, 'synology');
  // #860: the page says the nightly plan in words; a computer's own stacks make no nights
  assert.match(nas.backupSays, /once a night, from 03:00 on the NAS's clock; the last 7 days are kept/);
  assert.equal(lcl.backupSays, null);
  assert.equal(nas.domainStored, true);
  assert.deepEqual(nas.envs, []);
  assert.deepEqual(Object.keys(body.stacks), ['munni-lcl-shared', 'munni-lcl-prod']);
  assert.equal(body.stacks['munni-lcl-prod'].env, 'prod');
  assert.equal(body.stacks['munni-lcl-prod'].urls.web, 'http://localhost:8380');
  assert.ok(body.wizardStored.platforms.nas.includes('GOCARDLESS_SECRET_ID'));
  assert.deepEqual(body.wizardStored.machine, []);
  assert.ok(body.wizardStored.platforms.nas.includes('PLATFORM_DOMAIN'));
  assert.deepEqual(body.googleProjects, { lcl: null, nas: null }, 'one Google project per platform, none stored here');
  const text = res.text();
  assert.ok(!text.includes('gc-id-value') && !text.includes('nas.example'), 'status must carry names only');
  assert.equal(body.lan, null);
  assert.equal(typeof body.autonomy.enabled, 'boolean');
});

test('services (#560): every service of a platform with the address to open — the shared stack, then each environment; a nas platform without its domain says so', async () => {
  assert.equal((await call(app, { url: '/api/services?platform=moon' })).statusCode, 400);
  const lcl = (await call(app, { url: '/api/services?platform=lcl' })).json();
  assert.equal(lcl.domainMissing, false);
  assert.equal(lcl.controlEnv, 'prod', 'the cockpit signs in through the lowest slot');
  assert.deepEqual(lcl.shared.services.map((s) => [s.key, s.url]), [
    ['glitchtip', 'http://localhost:8383'],
    ['vault', 'https://localhost:8384'],
    ['control', 'http://localhost:8385'],
    ['pgadmin', 'http://localhost:8386'],
  ]);
  const prod = lcl.envs.find((e) => e.env === 'prod');
  assert.equal(prod.stack, 'munni-lcl-prod');
  const byKey = Object.fromEntries(prod.services.map((s) => [s.key, s]));
  assert.equal(byKey.web.url, 'http://localhost:8380');
  assert.equal(byKey.admin.url, 'http://localhost:8381');
  assert.equal(byKey.lab.url, 'http://localhost:8388');
  assert.equal(byKey.api.url, 'http://localhost:8382/health');
  assert.equal(byKey.apiDocs, undefined, 'no API reference link: this computer\'s environments run the api as Production too');
  assert.equal(byKey.logtoAdmin.name, 'Logto console');
  assert.equal(byKey.connector, undefined, 'no control plane host where the environment runs no connectors');

  assert.equal((await post(app, '/api/wizard/values', { values: { PLATFORM_DOMAIN: 'nas.example' }, platform: 'nas' })).statusCode, 200);
  const nas = (await call(app, { url: '/api/services?platform=nas' })).json();
  assert.equal(nas.shared.services.find((s) => s.key === 'vault').url, 'https://vault-nas.nas.example');
  assert.equal(process.env.PLATFORM_DOMAIN, undefined, 'the borrowed domain is given back');
  forgetWizardValues(['PLATFORM_DOMAIN'], 'nas');
  const bare = (await call(app, { url: '/api/services?platform=nas' })).json();
  assert.deepEqual([bare.domainMissing, bare.shared, bare.envs], [true, null, []]);
  assert.equal((await post(app, '/api/wizard/values', { values: { PLATFORM_DOMAIN: 'nas.example' }, platform: 'nas' })).statusCode, 200);
});

test('vault account: generated once into the platform section, the same on a second call; an unknown platform is refused', async () => {
  assert.equal((await post(app, '/api/platforms/vault-account', { platform: 'moon' })).statusCode, 400);
  const first = (await post(app, '/api/platforms/vault-account', { platform: 'lcl' })).json();
  assert.equal(first.generated, true);
  assert.equal(first.email, 'vault@munni.lcl');
  const stored = loadWizardStore().platforms.lcl;
  assert.equal(stored.VAULT_ADMIN_EMAIL, 'vault@munni.lcl');
  assert.ok(stored.VAULT_MASTER_PASSWORD.length >= 16);
  const second = (await post(app, '/api/platforms/vault-account', { platform: 'lcl' })).json();
  assert.equal(second.generated, false);
  assert.equal(loadWizardStore().platforms.lcl.VAULT_MASTER_PASSWORD, stored.VAULT_MASTER_PASSWORD, 'idempotent — never re-minted');
});

test('envs: an unknown platform, a bad or reserved name and a duplicate are refused before anything is written', async () => {
  assert.equal((await post(app, '/api/envs', { platform: 'moon', env: 'x1' })).statusCode, 400);
  for (const env of ['P', 'a', 'has-dash', 'toolongname123', 'shared', 'all']) assert.equal((await post(app, '/api/envs', { platform: 'lcl', env })).statusCode, 400, env);
  const dup = await post(app, '/api/envs', { platform: 'lcl', env: 'prod' });
  assert.equal(dup.statusCode, 400);
  assert.match(dup.json().error, /already exists/);
  assert.deepEqual(platformEnvs('lcl').map((e) => e.env), ['prod']);
});

test('envs: an lcl environment takes the next slot, normalized features, and is rendered right away (bootstrap --stack)', async () => {
  runs.length = 0;
  const res = await post(app, '/api/envs', { platform: 'lcl', env: 'test', channel: 'latest', appChannel: 'staging', label: ' Test ', features: { android: true, telemetry: false, connectors: true, inviteOnly: true, banking: ['gocardless', 'bogus'], signin: ['apple'], nope: true }, androidPackage: 'app.munni.lcl.testing' });
  assert.equal(res.statusCode, 200);
  assert.equal(runs.length, 1, 'the render runs at once');
  assert.equal(runs[0].cmd, process.execPath);
  assert.deepEqual(runs[0].args.slice(-2), ['--stack', 'munni-lcl-test']);
  const env = loadEnv('lcl', 'test');
  assert.equal(env.slot, 1);
  assert.equal(env.channel, 'latest');
  assert.equal(env.appChannel, 'staging');
  assert.equal(env.label, 'Test');
  assert.equal(env.features.android, true);
  assert.equal(env.features.telemetry, false);
  assert.deepEqual(env.features.banking, ['gocardless']);
  assert.deepEqual(env.features.signin, ['apple']);
  assert.equal(env.features.inviteOnly, true, 'invitation-only sign-up is a feature the helper knows (user 2026-10-07)');
  assert.equal(env.features.nope, undefined);
  assert.equal(env.store.androidPackage, 'app.munni.lcl.testing');
  assert.equal(env.store.iosBundleId, 'app.munni.lcl.testing', 'the iOS id follows the Android package until named');
  assert.equal(loadStack('munni-lcl-test').urls.web, 'http://localhost:8480', 'ports come from the slot');
});

test('envs: a nas environment answers with its stack + GitHub environment names — the pipeline renders it, not the helper', async () => {
  runs.length = 0;
  const res = await post(app, '/api/envs', { platform: 'nas', env: 'prod', channel: 'latest', features: { android: true, ios: true, connectors: true, banking: ['gocardless'], signin: ['google'] } });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.stack, 'munni-nas-prod');
  assert.equal(body.environment, 'nas-prod');
  assert.equal(body.file, 'infra/platforms/nas/envs/prod.json');
  assert.equal(body.env.appChannel, 'production', 'prod defaults to production');
  assert.equal(body.env.features.inviteOnly, false, 'registration stays open until an environment switches invitation-only sign-up on');
  assert.equal(runs.length, 0, 'nothing rendered locally');
  assert.ok(existsSync(join(PLATFORMS, 'nas', 'envs', 'prod.json')));
});

test('envs/update: nas merges the change into the file (JSON); lcl re-renders the stack (stream)', async () => {
  const nas = await post(app, '/api/envs/update', { platform: 'nas', env: 'prod', channel: 'dev', label: 'munni NAS', features: { ios: false, signin: ['google', 'apple'] } });
  assert.equal(nas.statusCode, 200);
  const e = nas.json().env;
  assert.equal(e.channel, 'dev');
  assert.equal(e.label, 'munni NAS');
  assert.equal(e.features.ios, false);
  assert.equal(e.features.android, true, 'untouched flags stay');
  assert.deepEqual(e.features.banking, ['gocardless'], 'untouched lists stay');
  assert.deepEqual(e.features.signin, ['google', 'apple']);
  assert.equal((await post(app, '/api/envs/update', { platform: 'nas', env: 'ghost' })).statusCode, 400);
  const spawned = [];
  const app2 = createApp({ token: 'tok', probeImpl: async () => false, spawnImpl: scriptedSpawn(spawned) });
  const lcl = await post(app2, '/api/envs/update', { platform: 'lcl', env: 'test', label: 'Testing' });
  assert.equal(lcl.statusCode, 200);
  assert.match(lcl.text(), /\[exit 0\]/);
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args.slice(-2), ['--stack', 'munni-lcl-test']);
  assert.equal(loadEnv('lcl', 'test').label, 'Testing');
});

test('envs/delete: refuses nas (the pipeline cleans up) and unknown names; an lcl environment is torn down, its file removed', async () => {
  const nas = await post(app, '/api/envs/delete', { platform: 'nas', env: 'prod' });
  assert.equal(nas.statusCode, 400);
  assert.match(nas.json().error, /pipeline/);
  assert.equal((await post(app, '/api/envs/delete', { platform: 'lcl', env: 'ghost' })).statusCode, 400);
  saveEnv('lcl', { env: 'gone', slot: 2, channel: 'dev', features: {} });
  mkdirSync(join(RENDER, 'munni-lcl-gone'), { recursive: true });
  const spawned = [];
  const app2 = createApp({ token: 'tok', probeImpl: async () => false, spawnImpl: scriptedSpawn(spawned), netFetchImpl: async () => { throw new Error('offline'); } });
  const res = await post(app2, '/api/envs/delete', { platform: 'lcl', env: 'gone' });
  assert.equal(res.statusCode, 200);
  const out = res.text();
  assert.match(out, /\[exit 0\]/);
  assert.match(out, /no GoCardless credentials/);
  const destroy = spawned.find((s) => s.cmd === 'docker');
  assert.ok(destroy, 'the containers go');
  assert.deepEqual(destroy.args.slice(-3), ['down', '-v', '--remove-orphans']);
  assert.ok(destroy.args.join(' ').includes('docker-compose.munni-lcl-gone.yml'));
  assert.ok(!existsSync(join(PLATFORMS, 'lcl', 'envs', 'gone.json')), 'the environment file is gone');
  assert.ok(!existsSync(join(RENDER, 'munni-lcl-gone')), 'the rendered folder is gone');
  assert.deepEqual(platformEnvs('lcl').map((e) => e.env), ['prod', 'test']);
});

test('store ids: only app.munni.* ids of the right shape; lcl re-renders, nas asks for a commit', async () => {
  for (const id of ['com.example.app', 'app.munni', 'app.munni.lcl.pr-od', 'app.munni.lcl.1prod']) assert.equal((await post(app, '/api/envs/store-id', { platform: 'lcl', env: 'prod', kind: 'ios', id })).statusCode, 400, id);
  assert.equal((await post(app, '/api/envs/store-id', { platform: 'lcl', env: 'ghost', id: 'app.munni.lcl.x' })).statusCode, 400);
  const spawned = [];
  const app2 = createApp({ token: 'tok', probeImpl: async () => false, spawnImpl: scriptedSpawn(spawned) });
  const lcl = await post(app2, '/api/envs/store-id', { platform: 'lcl', env: 'prod', kind: 'ios', id: 'App.Munni.LCL.Prod2' });
  assert.equal(lcl.statusCode, 200);
  assert.match(lcl.text(), /iOS bundle id set → app\.munni\.lcl\.prod2/);
  assert.equal(loadEnv('lcl', 'prod').store.iosBundleId, 'app.munni.lcl.prod2');
  assert.equal(loadEnv('lcl', 'prod').store.androidPackage, 'app.munni.lcl.prod', 'the Android package is untouched');
  assert.equal(spawned.length, 1, 'lcl re-renders');
  const nas = await post(app2, '/api/envs/store-id', { platform: 'nas', env: 'prod', kind: 'android', id: 'app.munni.nas.prod2' });
  assert.match(nas.text(), /commit the platform config/);
  assert.equal(spawned.length, 1, 'nas renders nothing locally');
  assert.equal(loadEnv('nas', 'prod').store.androidPackage, 'app.munni.nas.prod2');
});

test('platforms/save: the published path must be a folder inside a share; the control environment must exist; saved fields come back', async () => {
  const bad = await post(app, '/api/platforms/save', { platform: 'nas', publishedPath: 'docker/munni' });
  assert.equal(bad.statusCode, 400);
  assert.equal((await post(app, '/api/platforms/save', { platform: 'nas', publishedPath: '/docker' })).statusCode, 400, 'a bare share has no parent inside the share');
  assert.equal((await post(app, '/api/platforms/save', { platform: 'nas', controlEnv: 'ghost' })).statusCode, 400);
  assert.equal((await post(app, '/api/platforms/save', { platform: 'moon' })).statusCode, 400);
  const ok = await post(app, '/api/platforms/save', { platform: 'nas', publishedPath: '/docker/munni-two/published', controlEnv: 'prod', sharedChannel: 'dev' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().platform.publishedPath, '/docker/munni-two/published');
  assert.equal(ok.json().platform.controlEnv, 'prod');
  assert.equal(ok.json().platform.sharedChannel, 'dev');
  assert.equal((await post(app, '/api/platforms/save', { platform: 'nas', controlEnv: '' })).json().platform.controlEnv, undefined, 'an empty control env means the lowest slot again');
});

test('#860 platforms/save: the night\'s hour and the days kept are saved into the platform file and come back in words; a bad one is refused with the reason and saves nothing; the folder is not moved this way', async () => {
  const view = async () => (await get(app, '/api/status')).json().platforms.find((p) => p.platform === 'nas');
  const file = join(PLATFORMS, 'nas', 'platform.json');
  const kept = readFileSync(file, 'utf8');
  const before = (await view()).backup;
  assert.deepEqual(Object.keys(before).sort(), ['folder', 'hour', 'keep']);
  const ok = await post(app, '/api/platforms/save', { platform: 'nas', backupHour: 1, backupKeep: '21' });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json().platform.backup, { ...before, hour: 1, keep: 21 });
  assert.match((await view()).backupSays, /from 01:00 on the NAS's clock; the last 21 days are kept/);
  assert.equal(loadPlatform('nas').backup.keep, 21, 'what a stack is rendered from');
  for (const [body, why] of [[{ backupHour: 24 }, /is not an hour \(0-23\)/], [{ backupKeep: 0 }, /is not a number of days \(1-365\)/], [{ backupKeep: 'a week' }, /is not a number of days/]]) {
    const bad = await post(app, '/api/platforms/save', { platform: 'nas', ...body });
    assert.equal(bad.statusCode, 400);
    assert.match(bad.json().error, why);
  }
  assert.deepEqual((await view()).backup, { ...before, hour: 1, keep: 21 }, 'a refused save changed nothing');
  await post(app, '/api/platforms/save', { platform: 'nas', backupFolder: '/elsewhere', backupHour: before.hour, backupKeep: before.keep });
  assert.deepEqual((await view()).backup, before, 'back as it was, the folder untouched');
  assert.equal((await view()).backup.folder, before.folder);
  assert.equal((await get(app, '/api/status')).json().platforms.find((p) => p.platform === 'lcl').backup, null, 'a computer\'s own stacks have no nights');
  writeFileSync(file, kept);
});

test('#860 platforms/clock: without the DSM account the wizard says why it cannot name the NAS\'s time zone; a platform without a NAS is refused', async () => {
  const nas = await get(app, '/api/platforms/clock?platform=nas');
  assert.equal(nas.statusCode, 200);
  assert.deepEqual([nas.json().clock, nas.json().says], [null, null]);
  assert.match(nas.json().why, /DSM account is not stored yet/);
  assert.equal((await get(app, '/api/platforms/clock?platform=lcl')).statusCode, 400);
  assert.equal((await get(app, '/api/platforms/clock?platform=moon')).statusCode, 400);
});

const PROD = () => loadStack('munni-lcl-prod');
function fakeLogto({ users = [], admins = [] } = {}) {
  const calls = [];
  const members = new Set(admins);
  const f = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    calls.push(`${method} ${u.pathname}${u.search}`);
    if (u.pathname === '/oidc/token') return jsonRes(200, { access_token: 'mgmt-token' });
    assert.equal(init.headers?.authorization, 'Bearer mgmt-token', 'every call carries the token');
    if (u.pathname === '/api/users') return jsonRes(200, users);
    if (u.pathname === '/api/roles') return jsonRes(200, [{ id: 'r1', name: 'munni admin' }]);
    if (u.pathname === '/api/resources') return jsonRes(200, [{ id: 'res1', indicator: 'http://localhost:8382' }]);
    if (u.pathname === '/api/resources/res1/scopes') return jsonRes(200, [{ id: 's1', name: 'admin' }]);
    if (u.pathname === '/api/roles/r1/scopes') return jsonRes(200, [{ id: 's1' }]);
    if (u.pathname === '/api/roles/r1/users' && method === 'GET') return jsonRes(200, [...members].map((id) => ({ id })));
    if (u.pathname === '/api/roles/r1/users' && method === 'POST') { JSON.parse(init.body).userIds.forEach((id) => members.add(id)); return jsonRes(201, {}); }
    const del = /^\/api\/roles\/r1\/users\/(.+)$/.exec(u.pathname);
    if (del && method === 'DELETE') { members.delete(del[1]); return jsonRes(204, null); }
    return jsonRes(404, { message: `unexpected ${method} ${u.pathname}` });
  };
  return { fetch: f, calls, members };
}
const appWith = (fetchImpl) => createApp({ token: 'tok', probeImpl: async () => false, netFetchImpl: fetchImpl });

test('access/users: an environment stack only; no machine credential → 502 naming the sign-in setup; with it, every user with the admin flag', async () => {
  assert.equal((await call(app, { url: '/api/access/users?stack=munni-lcl-shared' })).statusCode, 400);
  assert.equal((await call(app, { url: '/api/access/users?stack=bogus' })).statusCode, 400);
  const none = await call(app, { url: '/api/access/users?stack=munni-lcl-prod' });
  assert.equal(none.statusCode, 502);
  assert.match(none.json().error, /sign-in setup/);
  const nasNoVault = await call(app, { url: '/api/access/users?stack=munni-nas-prod' });
  assert.equal(nasNoVault.statusCode, 502);
  assert.match(nasNoVault.json().error, /vault account/);
  // the nas vault path resolves the shared stack with the domain the wizard holds, not PLATFORM_DOMAIN
  await post(app, '/api/wizard/values', { values: { VAULT_ADMIN_EMAIL: 'vault@munni.nas', VAULT_MASTER_PASSWORD: 'nas-master' }, platform: 'nas' });
  const vaultDown = createApp({ token: 'tok', probeImpl: async () => false, netFetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => '' }) });
  const nasVault = await call(vaultDown, { url: '/api/access/users?stack=munni-nas-prod' });
  assert.equal(nasVault.statusCode, 502, nasVault.text());
  assert.match(nasVault.json().error, /vault: the sign-in with the platform's vault account failed/);
  assert.ok(!/PLATFORM_DOMAIN/.test(nasVault.json().error), 'the platform domain comes from the wizard\'s store');
  await post(app, '/api/wizard/values', { values: { VAULT_ADMIN_EMAIL: '', VAULT_MASTER_PASSWORD: '' }, platform: 'nas' });
  saveLocalValues(PROD(), { ...loadLocalValues(PROD()), LOGTO_INFRA_M2M_ID: 'infra0123456789abcdef', LOGTO_INFRA_M2M_SECRET: 'f'.repeat(48) });
  const logto = fakeLogto({ users: [{ id: 'usr_ann', name: 'Ann', primaryEmail: 'ann@example.com', avatar: null, lastSignInAt: 1700000000000 }, { id: 'usr_bob', username: 'bob' }], admins: ['usr_ann'] });
  const res = await call(appWith(logto.fetch), { url: '/api/access/users?stack=munni-lcl-prod' });
  assert.equal(res.statusCode, 200, res.text());
  const body = res.json();
  assert.equal(body.stack, 'munni-lcl-prod');
  assert.deepEqual(body.users, [
    { id: 'usr_ann', username: null, name: 'Ann', email: 'ann@example.com', avatar: null, admin: true, lastSignInAt: new Date(1700000000000).toISOString() },
    { id: 'usr_bob', username: 'bob', name: null, email: null, avatar: null, admin: false, lastSignInAt: null },
  ]);
  assert.match(logto.calls[0], /^POST \/oidc\/token/);
  assert.ok(logto.calls.some((c) => c.startsWith('GET /api/roles/r1/users')), 'the role members decide the flag');
});

test('access/users (nas): a vault folder without the machine credential says what it holds and points at the Bootstrap log\'s vault line — the vault is the only readable copy (user 2026-10-09)', async () => {
  const { encString, masterKey, splitSymKey, stretchKey } = await import('../modules/vault.mjs');
  const { randomBytes } = await import('node:crypto');
  await post(app, '/api/wizard/values', { values: { VAULT_ADMIN_EMAIL: 'vault@munni.nas', VAULT_MASTER_PASSWORD: 'nas-master', PLATFORM_DOMAIN: 'nas.example' }, platform: 'nas' });
  const sym = randomBytes(64);
  const keys = splitSymKey(sym);
  const profileKey = encString(stretchKey(masterKey('vault@munni.nas', 'nas-master')), sym);
  const folder = (ciphers) => async (url) => {
    if (url.endsWith('/identity/connect/token')) return jsonRes(200, { access_token: 'T' });
    if (url.includes('/api/sync')) return jsonRes(200, { profile: { id: 'u1', key: profileKey }, folders: [{ id: 'f-prod', name: encString(keys, 'munni-nas-prod') }], ciphers });
    return jsonRes(404, {});
  };
  try {
    const oneOther = await call(appWith(folder([{ id: 'c1', folderId: 'f-prod', name: encString(keys, 'Postgres (munni-nas-prod)'), login: { username: encString(keys, 'munni'), password: encString(keys, 'pw') } }])), { url: '/api/access/users?stack=munni-nas-prod' });
    assert.equal(oneOther.statusCode, 502);
    assert.match(oneOther.json().error, /folder munni-nas-prod holds 1 other item but no "Logto infra M2M" item/);
    assert.match(oneOther.json().error, /"vault:" line/);
    const empty = await call(appWith(folder([])), { url: '/api/access/users?stack=munni-nas-prod' });
    assert.match(empty.json().error, /folder munni-nas-prod is empty — no "Logto infra M2M" item/);
  } finally {
    await post(app, '/api/wizard/values', { values: { VAULT_ADMIN_EMAIL: '', VAULT_MASTER_PASSWORD: '' }, platform: 'nas' });
  }
});

test('access/toggle: a bad user id or a shared stack is refused; on adds the user to the role, off removes it', async () => {
  assert.equal((await post(app, '/api/access/toggle', { stack: 'munni-lcl-prod', userId: 'x', admin: true })).statusCode, 400);
  assert.equal((await post(app, '/api/access/toggle', { stack: 'munni-lcl-shared', userId: 'usr_bob', admin: true })).statusCode, 400);
  const logto = fakeLogto({ admins: ['usr_ann'] });
  const on = await post(appWith(logto.fetch), '/api/access/toggle', { stack: 'munni-lcl-prod', userId: 'usr_bob', admin: true });
  assert.equal(on.statusCode, 200, on.text());
  assert.deepEqual(on.json(), { userId: 'usr_bob', admin: true });
  assert.ok(logto.calls.includes('POST /api/roles/r1/users'));
  assert.ok(logto.members.has('usr_bob'));
  const off = await post(appWith(logto.fetch), '/api/access/toggle', { stack: 'munni-lcl-prod', userId: 'usr_ann', admin: false });
  assert.deepEqual(off.json(), { userId: 'usr_ann', admin: false });
  assert.ok(logto.calls.includes('DELETE /api/roles/r1/users/usr_ann'));
  assert.ok(!logto.members.has('usr_ann'));
  const again = await post(appWith(logto.fetch), '/api/access/toggle', { stack: 'munni-lcl-prod', userId: 'usr_bob', admin: true });
  assert.equal(again.statusCode, 200);
  assert.equal(logto.calls.filter((c) => c === 'POST /api/roles/r1/users').length, 1, 'a member is not added twice');
});

test('nas-probe: refuses a bad domain and a docker platform; every host names the one-time step it misses; the environment it borrowed is restored', async () => {
  const tlsErr = (code) => { const e = new Error('fetch failed'); e.cause = { code }; return e; };
  const netFetchImpl = async (url) => {
    const host = new URL(url).hostname;
    if (host === 'munni-prod-nas.nas.example') return jsonRes(200, '<html><title>Hello! Welcome to Synology Web Station!</title></html>');
    if (host === 'munni-prod-nas-api.nas.example') throw tlsErr('ERR_TLS_CERT_ALTNAME_INVALID');
    if (host === 'munni-prod-nas-admin.nas.example') return jsonRes(502, '');
    if (host === 'munni-prod-nas-logto.nas.example') return jsonRes(302, '', { location: 'https://munni-prod-nas-logto.nas.example/sign-in' });
    if (host === 'glitchtip-nas.nas.example') return jsonRes(302, '', { location: 'https://glitchtip-nas.nas.example:5001/' });
    if (host === 'vault-nas.nas.example') throw tlsErr('ENOTFOUND');
    if (host === 'pgadmin-nas.nas.example') return jsonRes(302, '', { location: '/webman/index.cgi' });
    return jsonRes(200, '<html><title>munni</title></html>');
  };
  const vaultFetchImpl = async () => jsonRes(200, '<title>Hello! Welcome to Synology Web Station!</title>');
  const app2 = createApp({ token: 'tok', probeImpl: async () => false, netFetchImpl, vaultFetchImpl });
  assert.equal((await call(app2, { url: '/api/local/nas-probe?domain=not%20a%20host' })).statusCode, 400);
  assert.equal((await call(app2, { url: '/api/local/nas-probe?platform=lcl&domain=nas.example' })).statusCode, 400);
  const res = await call(app2, { url: '/api/local/nas-probe?platform=nas&domain=nas.example&force=1' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(body.stacks.map((s) => s.stack), ['munni-nas-shared', 'munni-nas-prod']);
  const shared = Object.fromEntries(body.stacks[0].hosts.map((h) => [h.key, h]));
  const prod = Object.fromEntries(body.stacks[1].hosts.map((h) => [h.key, h]));
  assert.deepEqual(Object.keys(shared).sort(), ['control', 'glitchtip', 'pgadmin', 'vault']);
  assert.deepEqual(['glitchtip', 'vault', 'control', 'pgadmin'].map((k) => shared[k].host), ['glitchtip-nas.nas.example', 'vault-nas.nas.example', 'control-nas.nas.example', 'pgadmin-nas.nas.example']);
  assert.equal(shared.control.state, 'up', 'a host that answers with munni is up — the chip\'s dot');
  assert.equal(prod.web.host, 'munni-prod-nas.nas.example');
  assert.equal(prod.web.state, 'no-rule');
  assert.match(prod.web.detail, /Web Station/);
  assert.equal(prod.api.state, 'no-cert');
  assert.equal(prod.api.behind, 'no-rule', 'the certificate hides nothing: the rule state is read unverified');
  assert.equal(prod.admin.state, 'no-container');
  assert.equal(prod.logto.state, 'up', 'an app redirect is a live host');
  assert.equal(prod.logtoAdmin.state, 'up');
  assert.equal(shared.glitchtip.state, 'no-rule', 'a redirect to DSM\'s own port is no rule');
  assert.equal(shared.pgadmin.state, 'no-rule', 'DSM\'s /webman/ path is its portal');
  assert.equal(shared.vault.state, 'no-dns');
  assert.equal(shared.control.state, 'up');
  assert.equal(prod.connector.state, 'up', 'the control plane host joins the probe when the environment runs connectors (#414: a bank party needs it)');
  assert.equal(body.summary.hosts, 11);
  assert.equal(body.summary.dns, false);
  assert.equal(body.summary.certificate, false);
  assert.ok(body.summary.rulesMissing >= 3);
  assert.equal(body.summary.containersMissing, 1);
  assert.equal(process.env.PLATFORM_DOMAIN, undefined, 'the probe restores the environment it borrowed');
  const memo = await call(app2, { url: '/api/local/nas-probe?platform=nas' });
  assert.equal(memo.json().domain, 'nas.example');
});

test('validate: pasted values win over the wizard store (the platform picks its section); non-validatable names and bad callbacks are dropped; the store ids ride along', async () => {
  validations.length = 0;
  const res = await post(app, '/api/validate', { provider: 'gocardless', platform: 'nas', values: { GOCARDLESS_SECRET_ID: 'pasted', GOCARDLESS_SECRET_KEY: 'k', PATH: 'evil', POSTGRES_PASSWORD: 'x' }, redirectUris: ['https://munni-prod-nas-logto.nas.example/callback/google-universal', 'javascript:alert(1)', 42, 'http://localhost:3201/callback/google-universal'] });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, detail: 'fake' });
  const v = validations[0];
  assert.equal(v.provider, 'gocardless');
  assert.equal(v.values.GOCARDLESS_SECRET_ID, 'pasted', 'the pasted value wins');
  assert.equal(v.values.GOCARDLESS_SECRET_KEY, 'k');
  assert.equal(v.values.PLATFORM_DOMAIN, 'nas.example', 'the nas section fills the gaps');
  assert.equal(v.values.PATH, undefined);
  assert.equal(v.values.POSTGRES_PASSWORD, undefined);
  assert.deepEqual(v.opts.redirectUris, ['https://munni-prod-nas-logto.nas.example/callback/google-universal', 'http://localhost:3201/callback/google-universal']);
  assert.deepEqual(v.opts.iosAppIds.sort(), ['app.munni.lcl.prod2', 'app.munni.lcl.testing', 'app.munni.nas.prod'].sort());
  await post(app, '/api/validate', { provider: 'synology', values: {} });
  assert.equal(validations[1].values.PLATFORM_DOMAIN, undefined, 'without a platform the lcl section is read — no nas value');
  assert.ok(OPERATOR_NAMES.has('SYNOLOGY_URL') && OPERATOR_NAMES.has('GH_PAT') && !OPERATOR_NAMES.has('POSTGRES_PASSWORD'));
});

test('config/publish: the platform\'s files become its repository variable through gh with the platform\'s own token; no token says so; an unknown platform is refused', async () => {
  const gh = fakeGh();
  try {
    const noToken = await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    assert.match(noToken.text(), /no GitHub token for platform nas/);
    assert.match(noToken.text(), /\[exit 1\]/);
    assert.equal(gh.calls().length, 0);
    await post(app, '/api/local/gh-pat', { pat: 'github_pat_nas', platform: 'nas' });
    const r = await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    assert.match(r.text(), /published MUNNI_PLATFORM_NAS \(\d+ bytes, environments prod\)/);
    assert.match(r.text(), /\[exit 0\]/);
    const stored = JSON.parse(gh.state().repoVariables.MUNNI_PLATFORM_NAS);
    assert.equal(stored.platform.platform, 'nas');
    assert.deepEqual(Object.keys(stored.envs), ['prod']);
    assert.equal(typeof stored.publishedAt, 'string');
    assert.ok(gh.calls().at(-1).includes('okkes/munnimok'), 'the repository the page names');
    const unknown = await post(app, '/api/config/publish', { platform: 'moon' });
    assert.match(unknown.text(), /unknown platform/);
    assert.match(unknown.text(), /\[exit 1\]/);
    // a hostile repo string never reaches gh
    await post(app, '/api/config/publish', { platform: 'nas', repo: 'x; rm -rf /' });
    assert.ok(!gh.calls().at(-1).includes('--repo'));
  } finally {
    forgetWizardValues(['GH_PAT'], 'nas');
    gh.cleanup();
  }
});

test('config/pull: nothing published is 404; a published document writes the files back (a second computer, a cleanup that dropped an environment)', async () => {
  const gh = fakeGh();
  try {
    await post(app, '/api/local/gh-pat', { pat: 'github_pat_nas', platform: 'nas' });
    const none = await post(app, '/api/config/pull', { platform: 'nas' });
    assert.equal(none.statusCode, 404);
    assert.equal((await post(app, '/api/config/pull', { platform: 'lcl' })).statusCode, 400, 'this computer keeps its own');
    await post(app, '/api/config/publish', { platform: 'nas' });
    rmSync(join(PLATFORMS, 'nas', 'envs', 'prod.json'));
    assert.deepEqual(platformEnvs('nas'), []);
    const pulled = await post(app, '/api/config/pull', { platform: 'nas' });
    assert.equal(pulled.statusCode, 200);
    assert.deepEqual(pulled.json().envs, ['prod']);
    assert.equal(loadEnv('nas', 'prod').env, 'prod', 'the environment is back');
  } finally {
    forgetWizardValues(['GH_PAT'], 'nas');
    gh.cleanup();
  }
});

test('config/diff (user 2026-10-09): what Publish would change — nothing published = everything new; after a publish nothing; an edit saved here = that key with its old and new value; lcl and an unknown platform are refused; no token is 502', async () => {
  const gh = fakeGh();
  const current = loadEnv('nas', 'prod');
  try {
    assert.equal((await call(app, { url: '/api/config/diff?platform=lcl' })).statusCode, 400);
    assert.equal((await call(app, { url: '/api/config/diff?platform=moon' })).statusCode, 400);
    const noToken = await call(app, { url: '/api/config/diff?platform=nas&repo=okkes/munnimok' });
    assert.equal(noToken.statusCode, 502);
    assert.match(noToken.json().error, /no GitHub token for platform nas/);
    await post(app, '/api/local/gh-pat', { pat: 'github_pat_nas', platform: 'nas' });
    const fresh = (await call(app, { url: '/api/config/diff?platform=nas&repo=okkes/munnimok' })).json();
    assert.equal(fresh.published, false);
    assert.deepEqual(fresh.envs.map((e) => [e.id, e.stack, e.state]), [['shared', 'munni-nas-shared', 'new'], ['prod', 'munni-nas-prod', 'new']]);
    assert.ok(fresh.envs[1].added.some((a) => a.key === 'slot' && a.to === 0));
    await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    const same = (await call(app, { url: '/api/config/diff?platform=nas&repo=okkes/munnimok' })).json();
    assert.equal(same.published, true);
    assert.equal(typeof same.publishedAt, 'string');
    assert.deepEqual(same.envs.map((e) => e.state), ['same', 'same']);
    const otherChannel = current.channel === 'dev' ? 'latest' : 'dev';
    saveEnv('nas', { ...current, channel: otherChannel, features: { ...current.features, connectors: !current.features.connectors } });
    const edited = (await call(app, { url: '/api/config/diff?platform=nas&repo=okkes/munnimok' })).json();
    assert.deepEqual(edited.envs.map((e) => e.state), ['same', 'changed']);
    assert.deepEqual(edited.envs[1].changed, [
      { key: 'channel', from: current.channel, to: otherChannel, secret: false },
      { key: 'features.connectors', from: current.features.connectors, to: !current.features.connectors, secret: false },
    ]);
    assert.deepEqual(edited.envs[1].added, []);
  } finally {
    saveEnv('nas', current);
    forgetWizardValues(['GH_PAT'], 'nas');
    gh.cleanup();
  }
});

const get = (a, url) => call(a, { method: 'GET', url });
test('agents/sizing (#420): this computer answers from its own memory with the arithmetic; a NAS platform without its DSM account says so; an unknown platform is refused', async () => {
  const lcl = await get(app, '/api/agents/sizing?platform=lcl');
  assert.equal(lcl.statusCode, 200);
  const r = lcl.json();
  assert.equal(r.source, 'this computer');
  assert.ok(r.totalMb > 0 && r.headroomMb === Math.round(r.totalMb * 0.25));
  assert.ok(r.pooled >= 1 && r.concurrency === 2 && typeof r.fits === 'boolean');
  assert.equal(r.environments, platformEnvs('lcl').length);
  assert.equal((await get(app, '/api/agents/sizing?platform=lcl&adding=1&concurrency=3')).json().environments, platformEnvs('lcl').length + 1);
  assert.equal((await get(app, '/api/agents/sizing?platform=lcl&concurrency=3')).json().concurrency, 3);
  assert.equal((await get(app, '/api/agents/sizing?platform=lcl&privateSlots=2')).json().privateSlots, 2, 'the slots are part of the arithmetic (#420 A2)');
  assert.equal((await get(app, '/api/agents/sizing?platform=nas')).statusCode, 400, 'no DSM account stored');
  assert.equal((await get(app, '/api/agents/sizing?platform=moon')).statusCode, 400);
});

test('envs/update + envs/create carry the agents block (#420): counts inside their bounds stick, nonsense falls back, the file holds them', async () => {
  const before = loadEnv('nas', 'prod');
  try {
    const r = await post(app, '/api/envs/update', { platform: 'nas', env: 'prod', agents: { pooled: 3, concurrency: 1 } });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(loadEnv('nas', 'prod').agents, { pooled: 3, concurrency: 1, privateSlots: 0 });
    await post(app, '/api/envs/update', { platform: 'nas', env: 'prod', agents: { pooled: 'lots' } });
    assert.deepEqual(loadEnv('nas', 'prod').agents, { pooled: 1, concurrency: 2, privateSlots: 0 }, 'nonsense is the default, not an error');
    const created = await post(app, '/api/envs', { platform: 'nas', env: 'agenty', channel: 'dev', features: { connectors: true }, agents: { pooled: 0 } });
    assert.equal(created.statusCode, 200);
    assert.deepEqual(loadEnv('nas', 'agenty').agents, { pooled: 0, concurrency: 2, privateSlots: 0 }, 'zero replicas is a choice');
  } finally {
    saveEnv('nas', before);
    removeEnv('nas', 'agenty');
  }
});

test('gh-pat: a token lands in the named platform\'s store; an empty one or no platform is refused', async () => {
  assert.equal((await post(app, '/api/local/gh-pat', { pat: '  ', platform: 'lcl' })).statusCode, 400);
  assert.equal((await post(app, '/api/local/gh-pat', { pat: 'github_pat_x' })).statusCode, 400, 'a platform is named or nothing is stored');
  assert.equal((await post(app, '/api/local/gh-pat', { pat: 'github_pat_x', platform: 'lcl' })).statusCode, 200);
  assert.equal(loadWizardStore().platforms.lcl.GH_PAT, 'github_pat_x');
  assert.equal(loadWizardStore().platforms.nas?.GH_PAT, undefined, 'the other platform connects on its own');
});

test('run + tool: run targets a KNOWN lcl stack (unknown → the first environment) and passes only operator names as env; tools come from the fixed allowlist', async () => {
  runs.length = 0;
  await post(app, '/api/local/run', { stack: 'munni-lcl-test', values: { GOCARDLESS_SECRET_ID: 'x', PATH: 'evil', LD_PRELOAD: 'evil', PLATFORM_DOMAIN: 'd' } });
  assert.deepEqual(runs[0].args.slice(-2), ['--stack', 'munni-lcl-test']);
  assert.equal(runs[0].opts.env.GOCARDLESS_SECRET_ID, 'x');
  assert.notEqual(runs[0].opts.env.PATH, 'evil');
  assert.equal(runs[0].opts.env.LD_PRELOAD, undefined);
  assert.equal(runs[0].opts.env.PLATFORM_DOMAIN, 'd', 'operator names pass, whatever their platform');
  await post(app, '/api/local/run', { stack: '../evil', verify: true });
  assert.deepEqual(runs[1].args.slice(-3), ['--stack', 'munni-lcl-prod', '--verify']);
  await post(app, '/api/local/run', { stack: 'munni-lcl-shared' });
  assert.deepEqual(runs[2].args.slice(-2), ['--stack', 'munni-lcl-shared']);
  runs.length = 0;
  assert.equal((await post(app, '/api/local/tool', { tool: 'rm -rf /' })).statusCode, 400);
  assert.equal((await post(app, '/api/local/tool', { tool: 'munni-nas-prod:up' })).statusCode, 400, 'nas stacks are not run here');
  assert.equal(runs.length, 0);
  await post(app, '/api/local/tool', { tool: 'munni-lcl-shared:up' });
  assert.deepEqual(runs[0].args.slice(-3), ['up', '-d', '--remove-orphans']);
  assert.ok(runs[0].args.join(' ').includes('docker-compose.munni-lcl-shared.yml'));
  assert.deepEqual(LCL_STACKS(), ['munni-lcl-shared', 'munni-lcl-prod', 'munni-lcl-test']);
  for (const name of LCL_STACKS()) for (const verb of ['up', 'down', 'destroy']) assert.equal(toolFor(`${name}:${verb}`)?.cmd, 'docker', `${name}:${verb}`);
  assert.deepEqual(toolFor('devsource:destroy').args.slice(-3), ['down', '-v', '--remove-orphans']);
  assert.ok(toolFor('devsource:up').args.join(' ').includes('deploy/docker-compose.local.yml'));
  assert.equal(toolFor('munni-lcl-ghost:up'), null);
  assert.equal(toolFor('munni-lcl-prod:exec'), null);
});

test('logto-setup: no environment → 400; the seed goes into the environment\'s OWN postgres, then bootstrap must report the upsert; the secret never reaches the stream', async () => {
  const spawned = [];
  const outputs = (n, args) => (args.includes('psql') ? 'INSERT 0 1\n' : (args.includes('--stack') ? '  logto: apps upserted (web w1, admin a1, native n1)\n' : 'ok\n'));
  const app2 = createApp({ token: 'tok', probeImpl: async () => false, spawnImpl: scriptedSpawn(spawned, outputs) });
  const res = await post(app2, '/api/local/logto-setup', { stack: 'munni-lcl-test' });
  assert.equal(res.statusCode, 200);
  const psql = spawned[0];
  assert.equal(psql.cmd, 'docker');
  assert.ok(psql.args.includes('postgres-test'), 'exec targets the environment\'s own pg service');
  assert.ok(psql.args.join(' ').includes('docker-compose.munni-lcl-test.yml'));
  assert.deepEqual(psql.args.slice(psql.args.indexOf('-d'), psql.args.indexOf('-d') + 2), ['-d', 'logto']);
  const sql = String(psql.input ?? '');
  const test = loadStack('munni-lcl-test');
  const v = loadLocalValues(test);
  assert.ok(sql.includes(v.LOGTO_INFRA_M2M_SECRET) && sql.includes(v.LOGTO_ADMIN_M2M_SECRET), 'the statements travel on psql\'s standard input');
  assert.ok(!psql.args.some((a) => a.includes(v.LOGTO_INFRA_M2M_SECRET) || a.includes(v.LOGTO_ADMIN_M2M_SECRET)), 'no secret on the command line');
  assert.match(v.LOGTO_INFRA_M2M_ID, /^infra[a-f0-9]{16}$/, 'the credential is minted into the stack store');
  assert.ok(sql.includes(v.LOGTO_INFRA_M2M_ID) && sql.includes(v.LOGTO_ADMIN_M2M_ID));
  assert.match(sql, /Logto Management API access/);
  assert.deepEqual(spawned[1].args.slice(-2), ['--stack', 'munni-lcl-test']);
  const stream = res.text();
  assert.ok(!stream.includes(v.LOGTO_INFRA_M2M_SECRET), 'the M2M secret leaked into the page stream');
  assert.match(stream, /\[exit 0\]/);
  assert.deepEqual(spawned.at(-1).args.slice(-3), ['up', '-d', '--remove-orphans']);
  assert.equal(spawned.length, 3, 'test is not the control environment: insert → bootstrap → up');
  const spawned2 = [];
  const app3 = createApp({ token: 'tok', probeImpl: async () => false, spawnImpl: scriptedSpawn(spawned2, () => 'nothing here\n') });
  const bad = await post(app3, '/api/local/logto-setup', { stack: 'munni-lcl-test' });
  assert.match(bad.text(), /\[exit 1\]/);
  assert.match(bad.text(), /did not accept the credential yet/);
});

test('glitchtip-setup: the admin + token are created inside the SHARED stack, then the environment is wired and restarted', async () => {
  const spawned = [];
  const app2 = createApp({ token: 'tok', probeImpl: async () => false, spawnImpl: scriptedSpawn(spawned, (n) => (n === 1 ? 'USER:created\nTOKEN:created\n' : 'ok\n')) });
  const res = await post(app2, '/api/local/glitchtip-setup', { stack: 'munni-lcl-test' });
  assert.match(res.text(), /\[exit 0\]/);
  assert.equal(spawned.length, 3);
  const seed = spawned[0];
  assert.ok(seed.args.join(' ').includes('docker-compose.munni-lcl-shared.yml'));
  assert.ok(seed.args.includes('glitchtip') && seed.args.includes('./manage.py'));
  assert.equal(seed.opts.env.GT_ADMIN_EMAIL, 'admin@munni.lcl');
  assert.equal(seed.opts.env.GT_TOKEN, loadLocalValues(loadStack('munni-lcl-shared')).GLITCHTIP_API_TOKEN, 'the token minted into the shared store is the one seeded');
  assert.ok(!seed.args.join(' ').includes(seed.opts.env.GT_TOKEN), 'the token rides the environment, never argv');
  assert.deepEqual(spawned[1].args.slice(-2), ['--stack', 'munni-lcl-test']);
  assert.ok(spawned[2].args.join(' ').includes('docker-compose.munni-lcl-test.yml'));
});

test('store-status: an environment stack only; without store credentials every store answers no-creds', async () => {
  assert.equal((await call(app, { url: '/api/local/store-status?stack=munni-lcl-shared' })).statusCode, 400);
  assert.equal((await call(app, { url: '/api/local/store-status?stack=nope' })).statusCode, 400);
  const res = await call(app, { url: '/api/local/store-status?stack=munni-lcl-prod' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.appId, 'app.munni.lcl.prod');
  assert.equal(body.iosAppId, 'app.munni.lcl.prod2');
  assert.deepEqual([body.play.state, body.ios.state, body.firebase.state], ['no-creds', 'no-creds', 'no-creds']);
});

test('native-config: LAN off is not ready (and says so); the variables carry the environment\'s urls and GitHub environment', async () => {
  assert.equal((await call(app, { url: '/api/local/native-config?stack=munni-lcl-shared' })).statusCode, 400);
  const res = await call(app, { url: '/api/local/native-config?stack=munni-lcl-test' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ready, false);
  assert.ok(body.missing.some((m) => /LAN mode is off/.test(m)));
  assert.equal(body.environment, 'lcl-test');
  assert.equal(body.scheme, 'munni-test-lcl');
  assert.equal(body.variables.NATIVE_API_URL, 'http://localhost:8482');
  assert.equal(body.variables.NATIVE_LOGTO_ENDPOINT, 'http://localhost:3301');
  assert.equal(body.variables.NATIVE_FAMILY_CA_PEM, undefined, 'no CA without LAN mode');
  assert.equal(body.variables.NATIVE_LOGTO_APP_ID, undefined, 'a value the helper does not hold is not sent — GitHub refuses empty variables');
  const nas = (await call(app, { url: '/api/local/native-config?stack=munni-nas-prod' })).json();
  assert.equal(nas.ready, true, 'a NAS environment needs no LAN mode');
  assert.equal(nas.environment, 'nas-prod');
  assert.ok(Object.keys(nas.variables).length >= 4 && Object.values(nas.variables).every((v) => v), 'urls only, never an empty value: the NAS write-backs (app id, DSNs) live in the GitHub environment and must not be erased');
  assert.equal(nas.variables.NATIVE_LOGTO_APP_ID, undefined);
});

test('lan: candidates rank private IPv4 first; a host this machine does not have is refused', async () => {
  const ranked = lanCandidates(() => ({ eth: [{ family: 'IPv4', internal: false, address: '10.1.2.3' }, { family: 'IPv4', internal: false, address: '192.168.2.5' }], lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }], v6: [{ family: 'IPv6', internal: false, address: 'fe80::1' }] }));
  assert.deepEqual(ranked, ['192.168.2.5', '10.1.2.3']);
  const get = await call(app, { url: '/api/local/lan' });
  assert.equal(get.json().current, null);
  assert.ok(Array.isArray(get.json().candidates));
  const set = await post(app, '/api/local/lan', { host: '203.0.113.9' });
  assert.equal(set.statusCode, 400);
  const trust = await post(app, '/api/local/trust-ca', {});
  assert.match(trust.text(), /LAN mode is off/);
  assert.match(trust.text(), /\[exit 1\]/);
});

test('secrets + vault-export: the wizard store and every lcl stack come back on request; the lcl vault carries lcl values only; the export skips VAPID and shapes real logins', async () => {
  saveLocalValues(PROD(), { ...loadLocalValues(PROD()), POSTGRES_PASSWORD: 'pg-prod', PUSH_VAPID_PRIVATE_KEY: 'vapid-private', PUSH_VAPID_PUBLIC_KEY: 'vapid-public' });
  await post(app, '/api/wizard/values', { values: { GOCARDLESS_SECRET_KEY: 'gc-key-lcl' }, platform: 'lcl' });
  const res = await call(app, { url: '/api/local/secrets' });
  const body = res.json();
  assert.equal(body.wizard.platforms.nas.GOCARDLESS_SECRET_ID, 'gc-id-value');
  assert.equal(body.wizard.platforms.lcl.GOCARDLESS_SECRET_ID, undefined, 'the lcl platform never saw the nas credential');
  assert.equal(body.wizard.platforms.lcl.GOCARDLESS_SECRET_KEY, 'gc-key-lcl');
  assert.equal(body.wizard.platforms.lcl.VAULT_ADMIN_EMAIL, 'vault@munni.lcl');
  assert.deepEqual(Object.keys(body.values), ['munni-lcl-shared', 'munni-lcl-prod', 'munni-lcl-test']);
  assert.equal(body.values['munni-lcl-prod'].POSTGRES_PASSWORD, 'pg-prod');
  const exp = (await call(app, { url: '/api/local/vault-export' })).json();
  const names = exp.items.map((i) => i.name);
  assert.ok(names.includes('Postgres') && names.includes('GOCARDLESS_SECRET_KEY') && names.includes('Logto infra M2M'));
  assert.ok(!names.includes('GOCARDLESS_SECRET_ID'), 'the nas platform\'s bank credential never enters the lcl vault');
  assert.ok(!JSON.stringify(exp).includes('vapid-private'), 'VAPID never goes to a human vault');
  assert.ok(!names.includes('VAULT_MASTER_PASSWORD'));
  const pg = exp.items.find((i) => i.name === 'Postgres' && i.login.password === 'pg-prod');
  assert.equal(pg.login.username, 'munni');
  assert.equal(exp.folders.find((f) => f.id === pg.folderId).name, 'munni-lcl-prod');
});

test('autonomy: settings persist and the status reports them; the interval floor holds', async () => {
  const set = await post(app, '/api/local/autonomy', { enabled: true, intervalMinutes: 1 });
  assert.equal(set.json().enabled, true);
  assert.equal(set.json().intervalMinutes, 10, 'below the floor the interval stays');
  await post(app, '/api/local/autonomy', { intervalMinutes: 30 });
  const st = (await call(app, { url: '/api/local/autonomy' })).json();
  assert.equal(st.enabled, true);
  assert.equal(st.intervalMinutes, 30);
  assert.equal(st.running, false);
  assert.equal(st.armed, false, 'no timer without the arming deps (tests never arm)');
  assert.equal(st.branch, 'dev', 'the checkout\'s branch comes from git (scripted here)');
  assert.ok(spawnedByApp.some((s) => s.cmd === 'git' && s.args[0] === 'rev-parse'));
  await post(app, '/api/local/autonomy', { enabled: false });
});

test('apple cert + keystore: the p12 password is minted once and is this computer\'s; forget drops the certificate; a platform\'s stored keystore is reused without docker', async () => {
  assert.equal((await call(app, { url: '/api/local/apple-cert' })).json().present, false);
  await post(app, '/api/local/apple-cert/password', {});
  const pw = loadWizardStore().machine.APPLE_DEV_CERT_PASSWORD;
  assert.match(pw, /^[a-f0-9]{48}$/);
  await post(app, '/api/local/apple-cert/password', {});
  assert.equal(loadWizardStore().machine.APPLE_DEV_CERT_PASSWORD, pw, 'never re-minted');
  await post(app, '/api/wizard/values', { values: { APPLE_DEV_CERT_P12: 'p12-b64' }, platform: 'lcl' });
  assert.equal(loadWizardStore().platforms.lcl?.APPLE_DEV_CERT_P12, undefined, 'the certificate is the machine\'s whichever platform stored it');
  assert.equal((await call(app, { url: '/api/local/apple-cert' })).json().present, true);
  await post(app, '/api/local/apple-cert/forget', {});
  assert.equal(loadWizardStore().machine.APPLE_DEV_CERT_P12, undefined);
  assert.equal(loadWizardStore().machine.APPLE_DEV_CERT_PASSWORD, pw, 'the password survives a forget');
  const spawned = [];
  const app2 = createApp({ token: 'tok', spawnImpl: scriptedSpawn(spawned) });
  await post(app, '/api/wizard/values', { values: { ANDROID_KEYSTORE_BASE64: 'ks', ANDROID_KEYSTORE_PASSWORD: 'p', ANDROID_KEY_ALIAS: 'munni-upload', ANDROID_KEY_PASSWORD: 'p' }, platform: 'lcl' });
  assert.equal((await post(app2, '/api/local/mint-keystore', {})).statusCode, 400, 'no platform, no keystore');
  const mint = await post(app2, '/api/local/mint-keystore', { platform: 'lcl' });
  assert.match(mint.text(), /already holds its upload keystore/);
  assert.equal(spawned.length, 0);
});

test('registry + ca-trust: anonymous pulls decide the registry verdict (memoized, forced by ?force=1); ca-trust answers null without LAN; fingerprints compare hex-only', async () => {
  let hits = 0;
  const netFetchImpl = async (url, init = {}) => {
    hits++;
    if (/^https:\/\/ghcr\.io\/token(\?|$)/.test(url)) return jsonRes(200, { token: 'anon' });
    if (init.method === 'HEAD') return jsonRes(200, '');
    throw new Error('unexpected');
  };
  const app2 = createApp({ token: 'tok', netFetchImpl });
  const r1 = (await call(app2, { url: '/api/local/registry' })).json();
  assert.equal(r1.public, true);
  assert.equal(r1.image, 'ghcr.io/okkes/munni-web');
  await call(app2, { url: '/api/local/registry' });
  assert.equal(hits, 2, 'memoized');
  await call(app2, { url: '/api/local/registry?force=1' });
  assert.equal(hits, 4);
  const down = createApp({ token: 'tok', netFetchImpl: async () => { throw new Error('offline'); } });
  assert.equal((await call(down, { url: '/api/local/registry?force=1' })).json().public, null);
  const trust = (await call(app2, { url: '/api/local/ca-trust' })).json();
  assert.equal(trust.trusted, null);
  assert.match(trust.reason, /LAN mode is off/);
  assert.equal(caListingHasFingerprint('Cert Hash(sha1): AB CD EF 01 23 45 67 89 AB CD EF 01 23 45 67 89 AB CD EF 01\n', 'ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67:89:ab:cd:ef:01'), true);
  assert.equal(caListingHasFingerprint('Cert Hash(sha1): 00\n', 'ab:cd'), false);
});

test('wipe: every rendered lcl stack is destroyed, the rendered folders, the LAN marker and the environment files go; the wizard store only on request', async () => {
  for (const name of ['munni-lcl-shared', 'munni-lcl-prod']) { mkdirSync(join(RENDER, name), { recursive: true }); writeFileSync(join(RENDER, name, `docker-compose.${name}.yml`), 'services: {}\n'); }
  writeFileSync(join(RENDER, 'lan-host'), '192.168.2.5\n');
  const spawned = [];
  const app2 = createApp({ token: 'tok', spawnImpl: scriptedSpawn(spawned) });
  const res = await post(app2, '/api/local/wipe', {});
  assert.match(res.text(), /\[exit 0\]/);
  const destroyed = spawned.map((s) => /docker-compose\.(munni-lcl-[a-z]+)\.yml/.exec(s.args.join(' '))?.[1]);
  assert.deepEqual(destroyed.sort(), ['munni-lcl-prod', 'munni-lcl-shared'], 'only stacks with a compose file are torn down (test was never rendered)');
  assert.ok(spawned.every((s) => s.args.includes('down') && s.args.includes('-v')));
  assert.deepEqual(platformEnvs('lcl'), [], 'the environment files are gone');
  assert.ok(!existsSync(join(RENDER, 'lan-host')));
  assert.ok(!existsSync(join(RENDER, 'munni-lcl-prod')));
  assert.ok(existsSync(join(RENDER, 'wizard', '.secrets.json')), 'the wizard store stays');
  const chk = (await call(app2, { url: '/api/local/cleanup-check' })).json();
  assert.equal(chk.clean, true, JSON.stringify(chk));
  assert.deepEqual(chk.kept, ['the wizard\'s credential store']);
  const leftovers = createApp({ token: 'tok', spawnImpl: scriptedSpawn([], (n, args) => (args[0] === 'ps' ? 'munni-lcl-prod-web-1\tmunni-lcl-prod\nsonar\tmunni-sonar\n' : (args[0] === 'volume' ? 'munni-lcl-shared_pg\n' : ''))) });
  const dirty = (await call(leftovers, { url: '/api/local/cleanup-check' })).json();
  assert.equal(dirty.clean, false);
  assert.deepEqual(dirty.leftovers, ['container munni-lcl-prod-web-1', 'volume munni-lcl-shared_pg']);
  const everything = await post(app2, '/api/local/wipe', { everything: true });
  assert.match(everything.text(), /wizard's own store is gone/);
  assert.ok(!existsSync(join(RENDER, 'wizard')));
});

test('cleanup check: roots of earlier https families still trusted on this PC are named as by-hand work — the helper cannot untrust them', async () => {
  const listing = [
    'Root "Trusted Root Certification Authorities"',
    '================ Certificate 0 ================',
    'Issuer: CN=Caddy Local Authority - 2026 ECC Root',
    'Subject: CN=Caddy Local Authority - 2026 ECC Root',
    'Cert Hash(sha1): aa',
    '================ Certificate 1 ================',
    'Issuer: CN=DigiCert Global Root G2',
    'Subject: CN=DigiCert Global Root G2',
    'Cert Hash(sha1): bb',
    '================ Certificate 2 ================',
    'Issuer: CN=Caddy Local Authority - 2026 ECC Root',
    'Subject: CN=Caddy Local Authority - 2026 ECC Root',
    'Cert Hash(sha1): cc',
    '',
  ].join('\r\n');
  assert.equal(staleCaddyRoots(listing), 2, 'issuer and subject of one certificate count once');
  const app2 = createApp({ token: 'tok', spawnImpl: scriptedSpawn([], (n, args, cmd) => (cmd === 'certutil' ? listing : '')) });
  const chk = (await call(app2, { url: '/api/local/cleanup-check' })).json();
  assert.ok(!chk.leftovers.some((l) => /Caddy/.test(l)), 'the roots never block the verdict');
  assert.equal(chk.byHand.length, 1);
  assert.match(chk.byHand[0], /^2 trusted "Caddy Local Authority" roots of earlier .* certmgr\.msc/);
  const none = createApp({ token: 'tok', spawnImpl: scriptedSpawn([]) });
  assert.deepEqual((await call(none, { url: '/api/local/cleanup-check' })).json().byHand, []);
});

test('app links: the Play app-signing fingerprint is validated and saved into the environment config (cleared on empty); the check compares the served files with the config and asks Google', async () => {
  const { loadEnv } = await import('../modules/stack.mjs');
  await post(app, '/api/wizard/values', { values: { PLATFORM_DOMAIN: 'nas.example', APPLE_TEAM_ID: 'TEAM123456' }, platform: 'nas' });
  const bad = await post(app, '/api/envs/app-links', { platform: 'nas', env: 'prod', androidCertSha256: 'not-a-fingerprint' });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /32 hex pairs/);
  const fp = '10:11:12:13:14:15:16:17:18:19:1A:1B:1C:1D:1E:1F:20:21:22:23:24:25:26:27:28:29:2A:2B:2C:2D:2E:2F';
  const saved = await post(app, '/api/envs/app-links', { platform: 'nas', env: 'prod', androidCertSha256: fp.toLowerCase() });
  assert.equal(saved.statusCode, 200, saved.text());
  assert.match(saved.text(), /fingerprint saved for prod/);
  assert.equal(loadEnv('nas', 'prod').store.androidCertSha256, fp, 'upper-cased, as the file is served');
  const { androidPackage: pkg, iosBundleId: bundle } = loadEnv('nas', 'prod').store;
  const files = {
    assetlinks: [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: [fp] } }],
    aasa: { applinks: { details: [{ appIDs: [`TEAM123456.${bundle}`], components: [] }] } },
    dal: { statements: [{ target: { androidApp: { packageName: pkg } } }] },
  };
  const seen = [];
  const serving = async (target) => { seen.push(String(target)); return { ok: true, status: 200, json: async () => (String(target).includes('/.well-known/assetlinks.json') ? files.assetlinks : String(target).includes('apple-app-site') ? files.aasa : files.dal) }; };
  const live = createApp({ token: 'tok', probeImpl: async () => false, netFetchImpl: serving });
  const r = await call(live, { url: '/api/local/app-links?stack=munni-nas-prod' });
  assert.equal(r.statusCode, 200, r.text());
  const body = r.json();
  assert.equal(body.verifiable, true);
  assert.equal(body.android.state, 'ok', JSON.stringify(body.android));
  assert.equal(body.android.google, true, 'Google lists the statement');
  assert.equal(body.ios.state, 'ok');
  assert.equal(body.ios.appId, `TEAM123456.${bundle}`, 'the team id comes from the App Store Connect tile, the bundle id from the config');
  assert.ok(seen.some((u) => u.startsWith('https://munni-prod-nas.nas.example/.well-known/assetlinks.json')), 'fetched from the environment\'s own web host');
  const dark = createApp({ token: 'tok', probeImpl: async () => false, netFetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  const miss = (await call(dark, { url: '/api/local/app-links?stack=munni-nas-prod' })).json();
  assert.equal(miss.android.state, 'missing');
  assert.equal(miss.ios.state, 'missing');
  assert.equal(miss.android.google, null);
  await post(app, '/api/envs/app-links', { platform: 'nas', env: 'prod', androidCertSha256: '' });
  assert.equal(loadEnv('nas', 'prod').store.androidCertSha256, null);
  const none = (await call(live, { url: '/api/local/app-links?stack=munni-nas-prod' })).json();
  assert.equal(none.android.state, 'no-fingerprint');
  await post(app, '/api/wizard/values', { values: { APPLE_TEAM_ID: '' }, platform: 'nas' });
});

test('app links: the Digital Asset Links JSON snippet is accepted whole — its fingerprints are the app signing key\'s; JSON without them or broken JSON is refused with the reason', async () => {
  const fp = 'D4:78:00:15:57:04:9A:98:65:B2:F2:BA:68:1D:AD:C6:D0:2E:26:1E:40:E5:A7:01:53:59:68:61:0A:66:6C:00';
  const snippet = JSON.stringify([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'app.munni.nas.prod', sha256_cert_fingerprints: [fp.toLowerCase()] } }], null, 2);
  const saved = await post(app, '/api/envs/app-links', { platform: 'nas', env: 'prod', androidCertSha256: snippet });
  assert.match(saved.text(), /fingerprint saved for prod/);
  assert.equal(loadEnv('nas', 'prod').store.androidCertSha256, fp);
  const noFp = await post(app, '/api/envs/app-links', { platform: 'nas', env: 'prod', androidCertSha256: '[{"target":{"package_name":"x"}}]' });
  assert.equal(noFp.statusCode, 400);
  assert.match(noFp.json().error, /sha256_cert_fingerprints/);
  const broken = await post(app, '/api/envs/app-links', { platform: 'nas', env: 'prod', androidCertSha256: '[{"target": ' });
  assert.equal(broken.statusCode, 400);
  assert.match(broken.json().error, /not valid JSON/);
  await post(app, '/api/envs/app-links', { platform: 'nas', env: 'prod', androidCertSha256: '' });
});

test('envs/pending (nas): what the last run recorded on GitHub vs what is configured — nothing, a feature switched on (Bootstrap), the fingerprint alone (Deploy), a save GitHub does not hold yet (Publish first), no run yet, no token', async () => {
  const fp = 'D4:78:00:15:57:04:9A:98:65:B2:F2:BA:68:1D:AD:C6:D0:2E:26:1E:40:E5:A7:01:53:59:68:61:0A:66:6C:00';
  const current = loadEnv('nas', 'prod');
  const now = { ...current, features: { ...current.features, connectors: false }, store: { ...current.store, androidCertSha256: null } };
  saveEnv('nas', now);
  const gh = fakeGh();
  try {
    const ask = async () => (await post(app, '/api/envs/pending', { platform: 'nas', repo: 'okkes/munnimok', stacks: { 'munni-nas-prod': {}, 'munni-nas-shared': {}, 'munni-lcl-prod': {} } })).json().stacks;
    const noToken = await ask();
    assert.deepEqual(Object.keys(noToken).sort(), ['munni-nas-prod', 'munni-nas-shared'], 'a stack of another platform is ignored');
    assert.match(noToken['munni-nas-prod'].error, /no GitHub token for platform nas/);
    await post(app, '/api/local/gh-pat', { pat: 'github_pat_nas', platform: 'nas' });
    gh.seed('nas-prod');
    gh.seed('nas-shared');
    const fresh = await ask();
    assert.equal(fresh['munni-nas-prod'].unpublished, true);
    assert.equal(fresh['munni-nas-prod'].needs, 'publish');
    assert.equal(fresh['munni-nas-prod'].then, 'bootstrap');
    assert.equal(fresh['munni-nas-prod'].applied, null);
    // published, no run yet: nothing to say (the checklist's Bootstrap item covers it)
    await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    const published = await ask();
    assert.equal(published['munni-nas-prod'].needs, null);
    assert.equal(published['munni-nas-prod'].unpublished, false);
    assert.equal(typeof published['munni-nas-prod'].publishedAt, 'string');
    assert.equal(published['munni-nas-shared'].needs, null);
    writeApplied({ stack: 'munni-nas-prod', githubEnvironment: 'nas-prod' }, { by: 'bootstrap', run: '7', now: new Date('2026-10-01T08:00:00Z') });
    writeApplied({ stack: 'munni-nas-shared', githubEnvironment: 'nas-shared' }, { by: 'deploy', now: new Date('2026-10-01T08:00:00Z') });
    saveEnv('nas', { ...now, features: { ...now.features, connectors: true } });
    await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    const on = (await ask())['munni-nas-prod'];
    assert.deepEqual(on.changes, ['features.connectors: off → on']);
    assert.equal(on.needs, 'bootstrap');
    assert.equal(on.then, null);
    assert.deepEqual(on.applied, { at: '2026-10-01T08:00:00.000Z', by: 'bootstrap', run: '7' });
    assert.equal((await ask())['munni-nas-shared'].needs, null, 'the platform did not change');
    saveEnv('nas', { ...now, store: { ...now.store, androidCertSha256: fp } });
    await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    const fpOnly = (await ask())['munni-nas-prod'];
    assert.deepEqual(fpOnly.changes, ['store.androidCertSha256: none → D4:78:00:15…']);
    assert.equal(fpOnly.needs, 'deploy');
    saveEnv('nas', { ...now, features: { ...now.features, connectors: true }, store: { ...now.store, androidCertSha256: fp } });
    const unsaved = (await ask())['munni-nas-prod'];
    assert.equal(unsaved.unpublished, true);
    assert.equal(unsaved.needs, 'publish');
    assert.equal(unsaved.then, 'bootstrap');
    const p = loadPlatform('nas');
    const { file: _f, ...rest } = p;
    writeFileSync(join(PLATFORMS, 'nas', 'platform.json'), `${JSON.stringify({ ...rest, controlEnv: 'prod' }, null, 2)}\n`);
    saveEnv('nas', now);
    await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    const shared = (await ask())['munni-nas-shared'];
    assert.deepEqual(shared.changes, ['platform.controlEnv: none → prod']);
    assert.equal(shared.needs, 'bootstrap');
    writeFileSync(join(PLATFORMS, 'nas', 'platform.json'), `${JSON.stringify(rest, null, 2)}\n`);
  } finally {
    saveEnv('nas', current);
    forgetWizardValues(['GH_PAT'], 'nas');
    gh.cleanup();
  }
});

test('#860: a copy GitHub holds from before the code gained a value of its own is no "saved here, not on GitHub yet" — no strip, and "What changed?" says nothing did; a value somebody saved still asks for Publish and names itself in words', async () => {
  const gh = fakeGh();
  const kept = readFileSync(join(PLATFORMS, 'nas', 'platform.json'), 'utf8');
  try {
    await post(app, '/api/local/gh-pat', { pat: 'github_pat_nas', platform: 'nas' });
    gh.seed('nas-prod');
    gh.seed('nas-shared');
    await post(app, '/api/config/publish', { platform: 'nas', repo: 'okkes/munnimok' });
    writeApplied({ stack: 'munni-nas-shared', githubEnvironment: 'nas-shared' }, { by: 'deploy', now: new Date('2026-10-01T08:00:00Z') });
    // the copy as a build from before the nightly backups published it
    const stored = JSON.parse(gh.state().repoVariables.MUNNI_PLATFORM_NAS);
    delete stored.platform.backup;
    execFileSync('gh', ['variable', 'set', 'MUNNI_PLATFORM_NAS', '--repo', 'okkes/munnimok', '--body', JSON.stringify(stored)], { stdio: 'ignore' });
    assert.equal(JSON.parse(gh.state().repoVariables.MUNNI_PLATFORM_NAS).platform.backup, undefined);

    const ask = async () => (await post(app, '/api/envs/pending', { platform: 'nas', repo: 'okkes/munnimok', stacks: { 'munni-nas-prod': {}, 'munni-nas-shared': {} } })).json().stacks;
    const diff = async () => (await call(app, { url: '/api/config/diff?platform=nas&repo=okkes/munnimok' })).json();
    const quiet = await ask();
    for (const stack of ['munni-nas-prod', 'munni-nas-shared']) {
      assert.equal(quiet[stack].unpublished, false, stack);
      assert.equal(quiet[stack].needs, null, stack);
    }
    assert.deepEqual((await diff()).envs.map((e) => e.state), ['same', 'same']);

    const { file: _f, ...rest } = loadPlatform('nas');
    writeFileSync(join(PLATFORMS, 'nas', 'platform.json'), `${JSON.stringify({ ...rest, backup: { ...rest.backup, hour: 4 } }, null, 2)}\n`);
    const saved = await ask();
    assert.equal(saved['munni-nas-shared'].unpublished, true);
    assert.equal(saved['munni-nas-shared'].needs, 'publish');
    const shared = (await diff()).envs[0];
    assert.deepEqual(shared.changed.map((c) => [c.key, c.from, c.to]), [['platform.backup.hour', 3, 4]]);
    assert.match(shared.changed[0].says, /once a night/);
    assert.deepEqual(shared.added, []);
  } finally {
    writeFileSync(join(PLATFORMS, 'nas', 'platform.json'), kept);
    forgetWizardValues(['GH_PAT'], 'nas');
    gh.cleanup();
  }
});

test('envs/pending (lcl): the config a stack was last started with is stamped when it comes up, and only then; a later edit says Re-run setup', async () => {
  // its own environment: the wipe test above has taken the earlier ones down
  saveEnv('lcl', { env: 'pend', slot: 7, channel: 'dev', features: { android: true, banking: ['gocardless'], signin: ['google'] } });
  const stack = 'munni-lcl-pend';
  const stamped = join(RENDER, stack, 'applied.json');
  rmSync(stamped, { force: true });
  const ask = async (a) => (await post(a, '/api/envs/pending', { platform: 'lcl', stacks: { [stack]: {}, 'munni-lcl-shared': {} } })).json().stacks;
  const never = await ask(app);
  assert.equal(never[stack].never, true);
  assert.equal(never[stack].needs, null);
  const failing = createApp({ token: 'tok', runImpl: (res) => { res.writeHead(200, {}); res.end('[exit 1]\n'); return { code: 1 }; } });
  await post(failing, '/api/local/tool', { tool: `${stack}:up` });
  assert.equal(existsSync(stamped), false);
  const up = createApp({ token: 'tok', runImpl: (res) => { res.writeHead(200, {}); res.end('[exit 0]\n'); return { code: 0 }; } });
  const started = await post(up, '/api/local/tool', { tool: `${stack}:up` });
  assert.equal(started.statusCode, 200, started.text());
  assert.equal(existsSync(stamped), true);
  const applied = JSON.parse(readFileSync(stamped, 'utf8'));
  assert.equal(applied.config.env, 'pend');
  assert.equal(applied.config.platform.platform, 'lcl');
  assert.equal(applied.config.platform.file, undefined, 'the file path is not config');
  const same = await ask(up);
  assert.equal(same[stack].needs, null);
  assert.deepEqual(same[stack].changes, []);
  const before = loadEnv('lcl', 'pend');
  saveEnv('lcl', { ...before, features: { ...before.features, logos: true, banking: ['gocardless', 'enablebanking'] } });
  const edited = await ask(up);
  assert.equal(edited[stack].needs, 'setup');
  assert.deepEqual(edited[stack].changes, ['features.banking: gocardless → gocardless, enablebanking', 'features.logos: off → on']);
  assert.equal(typeof edited[stack].applied.at, 'string');
  removeEnv('lcl', 'pend');
  rmSync(stamped, { force: true });
});
test('envs: a bank party without the control plane is refused — on creation and on a settings change — and the refusal says why (#414)', async () => {
  const created = await post(app, '/api/envs', { platform: 'nas', env: 'acc', channel: 'latest', features: { banking: ['gocardless'], connectors: false } });
  assert.equal(created.statusCode, 400);
  assert.match(created.json().error, /gocardless is a party of the connector platform/);
  assert.equal(platformEnvs('nas').some((e) => e.env === 'acc'), false, 'nothing written');
  const ok = await post(app, '/api/envs', { platform: 'nas', env: 'acc', channel: 'latest', features: { banking: ['gocardless', 'enablebanking'], connectors: true } });
  assert.equal(ok.statusCode, 200);
  // the control plane check of a nas stack borrows the platform's domain from the wizard's store
  const probe = await call(app, { url: '/api/connector-probe?stack=munni-nas-acc' });
  assert.equal(probe.statusCode, 200, probe.body);
  assert.match(probe.json().url, /^https:\/\/munni-acc-nas-connector\.[^/]+\/v1\/health$/);
  assert.equal(probe.json().ok, false, 'no network in tests: the probe answers honestly instead of throwing');
  const changed = await post(app, '/api/envs/update', { platform: 'nas', env: 'acc', features: { connectors: false } });
  assert.equal(changed.statusCode, 400);
  assert.match(changed.json().error, /gocardless and enablebanking are parties/);
  assert.equal(loadEnv('nas', 'acc').features.connectors, true);
  const dropped = await post(app, '/api/envs/update', { platform: 'nas', env: 'acc', features: { banking: [], connectors: false } });
  assert.equal(dropped.statusCode, 200);
  removeEnv('nas', 'acc');
});
test('helper state: /api/status says when the helper’s code moved on disk; the restart route calls the restart hook (#414 follow-up, 2026-10-01)', async () => {
  const { utimesSync, statSync: stat } = await import('node:fs');
  const serveFile = fileURLToPath(new URL('../setup/serve.mjs', import.meta.url));
  const before = stat(serveFile);
  let restarted = 0;
  const app2 = createApp({ token: 'tok', probeImpl: async () => false, restartImpl: () => { restarted += 1; } });
  const fresh = (await call(app2, { url: '/api/status' })).json();
  assert.equal(fresh.helper.codeChanged, false, 'the running code is the code on disk');
  assert.ok(fresh.helper.startedAt);
  try {
    utimesSync(serveFile, before.atime, new Date(before.mtimeMs + 5000));
    const moved = (await call(app2, { url: '/api/status' })).json();
    assert.equal(moved.helper.codeChanged, true, 'a pull moved the file: the page can say so');
  } finally {
    utimesSync(serveFile, before.atime, before.mtime);
  }
  const res = await post(app2, '/api/helper/restart', {});
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().restarting, true);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(restarted, 1, 'the hook ran once, after the answer went out');
  const bare = await post(createApp({ token: 'tok', probeImpl: async () => false }), '/api/helper/restart', {});
  assert.equal(bare.json().restarting, false);
});

test('allRequisitions: the clean-up reads every page of the bank consents GoCardless holds, not only the first', async () => {
  const held = Array.from({ length: 230 }, (_, i) => ({ id: `r${i}` }));
  const asked = [];
  const gc = async (path) => {
    asked.push(path);
    const q = new URL(path, 'https://gc.test').searchParams;
    const limit = Number(q.get('limit') ?? 100);
    const offset = Number(q.get('offset') ?? 0);
    const results = held.slice(offset, offset + limit);
    const next = offset + limit < held.length ? `https://gc.test/api/v2/requisitions/?limit=${limit}&offset=${offset + limit}` : null;
    return { json: async () => ({ count: held.length, next, previous: null, results }) };
  };
  const rows = await allRequisitions(gc);
  assert.equal(rows.length, 230);
  assert.deepEqual(rows.map((r) => r.id), held.map((r) => r.id));
  assert.equal(asked.length, 3);
});

test('mint-keystore: the new keystore password reaches the container through its environment, never its command line', async () => {
  const spawned = [];
  const app2 = createApp({ token: 'tok', spawnImpl: scriptedSpawn(spawned, () => 'KEYSTORE_B64:a2V5c3RvcmU=\n') });
  const mint = await post(app2, '/api/local/mint-keystore', { platform: 'nas' });
  assert.match(mint.text(), /\[exit 0\]/);
  const pass = loadWizardStore().platforms.nas.ANDROID_KEYSTORE_PASSWORD;
  assert.match(pass, /^[a-f0-9]{48}$/);
  assert.equal(spawned.length, 1);
  assert.ok(!spawned[0].args.some((a) => a.includes(pass)), 'the password is not an argument');
  assert.equal(spawned[0].opts.env.KS_PASS, pass);
});
