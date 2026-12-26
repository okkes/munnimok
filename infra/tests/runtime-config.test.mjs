// the app-link files claim THIS deployment's own app, rendered from env, never per channel
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'deploy', 'nginx', '40-runtime-config.sh');

function run(env) {
  const root = mkdtempSync(join(tmpdir(), 'munni-web-root-'));
  const out = execFileSync('sh', [SCRIPT], { env: { PATH: process.env.PATH, MUNNI_HTML_ROOT: root, MUNNI_CSP_SNIPPET: join(root, 'no-snippet'), ...env }, encoding: 'utf8' });
  const read = (f) => readFileSync(join(root, f), 'utf8');
  return { out, config: read('runtime-config.js'), assetlinks: JSON.parse(read('.well-known/assetlinks.json')), aasa: JSON.parse(read('.well-known/apple-app-site-association')) };
}

test('40-runtime-config: the overlay carries the MUNNI_* values; the app-link files claim exactly this deployment\'s app (fingerprints upper-cased, several allowed)', () => {
  const r = run({
    MUNNI_API_URL: 'https://munni-prod-nas-api.example', MUNNI_NATIVE_SCHEME: 'munni-prod-nas',
    MUNNI_ANDROID_PACKAGE: 'app.munni.nas.prod', MUNNI_ANDROID_CERT_SHA256: 'aa:bb:cc, DD:EE:FF',
    MUNNI_APPLE_TEAM_ID: 'TEAM123456', MUNNI_IOS_BUNDLE_ID: 'app.munni.nas.prod',
  });
  assert.match(r.config, /"API_URL":"https:\/\/munni-prod-nas-api\.example"/);
  assert.match(r.config, /"NATIVE_SCHEME":"munni-prod-nas"/);
  assert.deepEqual(r.assetlinks, [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'app.munni.nas.prod', sha256_cert_fingerprints: ['AA:BB:CC', 'DD:EE:FF'] } }]);
  assert.deepEqual(r.aasa.applinks.details[0].appIDs, ['TEAM123456.app.munni.nas.prod']);
  assert.deepEqual(r.aasa.applinks.details[0].components.map((c) => c['/']), ['/gc-callback*', '/splits/join/*', '/invite*']);
  assert.match(r.out, /assetlinks\.json claims app\.munni\.nas\.prod/);
});

test('40-runtime-config: without a fingerprint or a team id the files claim nothing — never a stale or a foreign app', () => {
  const r = run({ MUNNI_ANDROID_PACKAGE: 'app.munni.nas.dev', MUNNI_IOS_BUNDLE_ID: 'app.munni.nas.dev' });
  assert.deepEqual(r.assetlinks, []);
  assert.deepEqual(r.aasa, { applinks: { details: [] } });
  assert.match(r.config, /^window\.__MUNNI_CONFIG__=\{\};$/m, 'no MUNNI_* app values → the baked config applies');
});

// ── #742: the shell rescue rides the overlay, and only acts on a shell that is stuck ────────────────────────────────
const RESCUE = join(dirname(SCRIPT), 'shell-rescue.js');
const ENTRY = 'assets/index-AbC_12-x.js';

function rendered(shell, rescue = RESCUE) {
  const root = mkdtempSync(join(tmpdir(), 'munni-web-root-'));
  if (shell !== null) writeFileSync(join(root, 'index.html'), shell);
  execFileSync('sh', [SCRIPT], { env: { PATH: process.env.PATH, MUNNI_HTML_ROOT: root, MUNNI_CSP_SNIPPET: join(root, 'no-snippet'), MUNNI_SHELL_RESCUE: rescue }, encoding: 'utf8' });
  return readFileSync(join(root, 'runtime-config.js'), 'utf8');
}

test('40-runtime-config: the rescue is appended with this image\'s entry bundle — and left out where there is no bundle or no script to name', () => {
  const config = rendered(`<script type="module" crossorigin src="/${ENTRY}"></script>`);
  assert.match(config, /^window\.__MUNNI_CONFIG__=\{\};$/m);
  assert.ok(config.includes(`var current = '${ENTRY}';`));
  assert.ok(!config.includes('__MUNNI_ENTRY__'));
  assert.equal(rendered('<p>a page with no bundle</p>').trim(), 'window.__MUNNI_CONFIG__={};');
  assert.equal(rendered(null).trim(), 'window.__MUNNI_CONFIG__={};');
  assert.equal(rendered(`<script type="module" src="/${ENTRY}"></script>`, join(tmpdir(), 'no-such-rescue.js')).trim(), 'window.__MUNNI_CONFIG__={};');
});

/** the rescue inside a made-up page: which shell it holds, whether the gate is up, what the tab remembers */
function page({ held = 'assets/index-OLD.js', gate = true, mark = null, storage = true } = {}) {
  const seen = { reloads: 0, deleted: [], letGo: 0, ticks: [], marks: [] };
  const store = new Map(mark ? [['munni_shell_rescue', mark]] : []);
  const sandbox = {
    document: {
      querySelector: (selector) => {
        if (selector.includes('update-gate')) return gate ? {} : null;
        return held ? { getAttribute: () => `/${held}` } : null;
      },
    },
    sessionStorage: {
      getItem: (key) => {
        if (!storage) throw new Error('storage is closed');
        return store.get(key) ?? null;
      },
      setItem: (key, value) => {
        store.set(key, value);
        seen.marks.push(value);
      },
    },
    caches: {
      keys: async () => ['workbox-precache-v2-https://munni.example/', 'munni-runtime-config'],
      delete: async (name) => seen.deleted.push(name),
    },
    navigator: { serviceWorker: { getRegistrations: async () => [{ unregister: async () => (seen.letGo += 1) }] } },
    location: { reload: () => (seen.reloads += 1) },
    setInterval: (tick) => seen.ticks.push(tick),
    clearInterval: () => undefined,
    Promise,
    Number,
    String,
  };
  runInNewContext(readFileSync(RESCUE, 'utf8').replace('__MUNNI_ENTRY__', ENTRY), sandbox);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  return { seen, tick: async () => { for (const tick of seen.ticks) tick(); await settle(); } };
}

test('shell rescue: a shell that is the server\'s own, or an older one the app still works in, is left alone', async () => {
  const own = page({ held: ENTRY });
  assert.equal(own.seen.ticks.length, 0);
  const working = page({ gate: false });
  await working.tick();
  assert.deepEqual([working.seen.reloads, working.seen.deleted.length, working.seen.marks.length], [0, 0, 0]);
});

test('shell rescue: an older shell at the update gate loses the app files its worker answers from and loads again — the worker stays', async () => {
  const stuck = page();
  await stuck.tick();
  assert.deepEqual(stuck.seen.deleted, ['workbox-precache-v2-https://munni.example/']);
  assert.equal(stuck.seen.letGo, 0, 'the push subscription lives on the worker');
  assert.equal(stuck.seen.reloads, 1);
  assert.deepEqual(stuck.seen.marks, [`${ENTRY}:1`]);
});

test('shell rescue: a second try lets the worker go too, a third never comes, and another build counts again', async () => {
  const again = page({ mark: `${ENTRY}:1` });
  await again.tick();
  assert.deepEqual([again.seen.letGo, again.seen.reloads], [1, 1]);
  assert.deepEqual(again.seen.marks, [`${ENTRY}:2`]);
  assert.equal(page({ mark: `${ENTRY}:2` }).seen.ticks.length, 0, 'no reload in a circle');
  const next = page({ mark: 'assets/index-BEFORE.js:2' });
  await next.tick();
  assert.deepEqual(next.seen.marks, [`${ENTRY}:1`]);
});

test('shell rescue: a page whose storage is closed starts as if the script were not there', () => {
  assert.equal(page({ storage: false }).seen.ticks.length, 0);
});

// ── the content policy's connect-src: open in the image, narrowed per deployment at start ────────────────────────────
const SNIPPET = join(dirname(SCRIPT), 'security-headers.conf');
const policyLine = (text) => /add_header Content-Security-Policy "([^"]*)" always;/.exec(text)[1];
const directives = (policy) => Object.fromEntries(policy.split('; ').map((part) => [part.split(' ')[0], part.split(' ').slice(1)]));

function policyAfter(env, runs = 1) {
  const root = mkdtempSync(join(tmpdir(), 'munni-web-root-'));
  const snippet = join(root, 'security-headers.conf');
  writeFileSync(snippet, readFileSync(SNIPPET, 'utf8'));
  let out = '';
  for (let i = 0; i < runs; i += 1) out = execFileSync('sh', [SCRIPT], { env: { PATH: process.env.PATH, MUNNI_HTML_ROOT: root, MUNNI_CSP_SNIPPET: snippet, ...env }, encoding: 'utf8' });
  return { out, text: readFileSync(snippet, 'utf8'), policy: directives(policyLine(readFileSync(snippet, 'utf8'))) };
}

test('40-runtime-config: a deployment that names its servers lets a page reach those and itself, nothing else; the rest of the policy stays as baked', () => {
  const baked = directives(policyLine(readFileSync(SNIPPET, 'utf8')));
  assert.deepEqual(baked['connect-src'], ['*'], 'the image itself serves every deployment');
  const r = policyAfter({
    MUNNI_API_URL: 'https://api.munni.example/v1',
    MUNNI_LOGTO_ENDPOINT: 'https://login.munni.example/',
    MUNNI_GLITCHTIP_DSN: 'https://0123456789abcdef@reports.munni.example/7',
    MUNNI_PUBLIC_ORIGIN: 'https://api.munni.example',
    MUNNI_LAB_URL: 'https://lab.munni.example:8443/x',
  });
  assert.deepEqual(r.policy['connect-src'], ["'self'", 'https://api.munni.example', 'https://login.munni.example', 'https://reports.munni.example', 'https://lab.munni.example:8443', 'data:', 'blob:']);
  assert.ok(!r.text.includes('0123456789abcdef'), 'the key of the crash-report address stays out of the header');
  assert.deepEqual({ ...r.policy, 'connect-src': baked['connect-src'] }, baked, 'no other directive moved');
  assert.match(r.out, /connect-src narrowed to this deployment's own servers \(4\)/);
});

test('40-runtime-config: a container that starts again finds its policy narrowed and leaves it; one without MUNNI_API_URL keeps the baked one', () => {
  const env = { MUNNI_API_URL: 'https://api.munni.example', MUNNI_LOGTO_ENDPOINT: 'https://login.munni.example' };
  assert.equal(policyAfter(env, 2).text, policyAfter(env, 1).text);
  assert.deepEqual(policyAfter({ MUNNI_LOGTO_ENDPOINT: 'https://login.munni.example' }).policy['connect-src'], ['*'], 'the baked config applies there and its servers are not known at start');
});

test('40-runtime-config: the local twin over plain http reaches its API for requests and for logos; a server on the web app\'s own host needs no entry', () => {
  const local = policyAfter({ MUNNI_API_URL: 'http://localhost:8180', MUNNI_LOGTO_ENDPOINT: 'http://localhost:3301' });
  assert.deepEqual(local.policy['connect-src'], ["'self'", 'http://localhost:8180', 'http://localhost:3301', 'data:', 'blob:']);
  assert.ok(local.policy['img-src'].includes('http://localhost:8180'));
  assert.deepEqual(policyAfter({ MUNNI_API_URL: '/api' }).policy['connect-src'], ["'self'", 'data:', 'blob:']);
});

test('40-runtime-config: only a scheme and a host ever reach the header, whatever an address holds', () => {
  const r = policyAfter({ MUNNI_API_URL: 'https://api.munni.example', MUNNI_PUBLIC_ORIGIN: 'https://app.munni.example"; script-src *; x "', MUNNI_LAB_URL: 'javascript:alert(1)' });
  assert.deepEqual(r.policy['connect-src'], ["'self'", 'https://api.munni.example', 'https://app.munni.example', 'data:', 'blob:']);
  assert.deepEqual(r.policy['script-src'], ["'self'"]);
  assert.equal(r.text.split('\n').filter((line) => line.startsWith('add_header Content-Security-Policy')).length, 1);
});
