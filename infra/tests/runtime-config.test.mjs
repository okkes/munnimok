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
