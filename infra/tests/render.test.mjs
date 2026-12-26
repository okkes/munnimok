import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { scratchPlatforms, DOMAIN } from './fixture.mjs';

const fx = scratchPlatforms();
const { renderStack, templatePlaceholders, sharedNet, GATE_ROUTES, GATE_AT_ONCE, GATE_RATE } = await import('../modules/render.mjs');
const { loadStack, loadPlatform, savePlatform } = await import('../modules/stack.mjs');
test.after(() => fx.cleanup());

const servicesOf = (compose) => [...compose.split(/^services:$/m)[1].split(/^volumes:$/m)[0].matchAll(/^  ([a-z-]+):$/gm)].map((m) => m[1]);
const block = (compose, service) => new RegExp(`^  ${service}:\\n([\\s\\S]*?)(?=^  [a-z-]+:$|^volumes:$)`, 'm').exec(compose)?.[1] ?? assert.fail(`service ${service} not rendered`);
function under(svc, key) {
  const lines = svc.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^    ${key}:`).test(l));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) { if (!/^      /.test(l)) break; if (/^      \S/.test(l)) out.push(l.slice(6)); }
  return out;
}
const envOf = (svc) => Object.fromEntries(under(svc, 'environment').map((l) => /^([A-Za-z_0-9]+): ?(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
const portsOf = (svc) => under(svc, 'ports').map((l) => l.replace(/^- "|"$/g, ''));
const corsOf = (svc) => Object.entries(envOf(svc)).filter(([k]) => k.startsWith('Cors__Origins__')).sort(([a], [b]) => Number(a.split('__')[2]) - Number(b.split('__')[2])).map(([, v]) => v);
const render = (name, values) => {
  const stack = loadStack(name);
  const dir = renderStack(stack, values);
  const read = (f) => readFileSync(join(dir, f), 'utf8');
  return { stack, dir, files: readdirSync(dir).sort(), compose: read(`docker-compose.${name}.yml`), env: read(`.env.${name}`), read };
};
const siteAddresses = (caddy) => [...caddy.matchAll(/^(\S+) \{$/gm)].map((m) => m[1]).filter((a) => a !== '{');
// a line search rather than a regex built from the address (an address is data, not a pattern)
const proxyOf = (caddy, address) => {
  const lines = caddy.split('\n');
  const at = lines.indexOf(`${address} {`);
  return at < 0 ? undefined : /^\treverse_proxy (\S+)/.exec(lines[at + 1] ?? '')?.[1];
};

test('shared stack on lcl: glitchtip with its own database, vault, control, pgadmin, ocr, valkey and the family Caddy, joined by the platform\'s shared network; the env renders with real values', () => {
  const { compose, env, files, read, stack } = render('munni-lcl-shared', { POSTGRES_PASSWORD: 'pg-1', GLITCHTIP_SECRET_KEY: 'sk', PGADMIN_PASSWORD: 'pga', GLITCHTIP_ADMIN_PASSWORD: 'gap', GLITCHTIP_API_TOKEN: 'tok', CONTROL_LOGTO_APP_ID: 'ctl' });
  assert.deepEqual(files, ['.env.munni-lcl-shared', 'Caddyfile', 'docker-compose.munni-lcl-shared.yml', 'initdb', 'pgadmin-servers.json']);
  assert.deepEqual(servicesOf(compose), ['glitchtip-db', 'glitchtip', 'valkey', 'ocr', 'vaultwarden', 'family-tls', 'control', 'pgadmin']);
  // GlitchTip's major is named: a new one changes how it is run, so it must not arrive with a pull
  assert.match(block(compose, 'glitchtip'), /^    image: glitchtip\/glitchtip:\d+$/m);
  assert.match(block(compose, 'vaultwarden'), /^    image: vaultwarden\/server:\d+\.\d+\.\d+$/m, 'the vault names its whole version: no deploy updates it by itself (#601)');
  assert.match(compose, /^name: munni-lcl-shared$/m);
  assert.equal(sharedNet('lcl'), 'munni-lcl-shared-net');
  assert.match(compose, /^    name: munni-lcl-shared-net$/m);
  const gt = envOf(block(compose, 'glitchtip'));
  assert.equal(gt.DATABASE_URL, 'postgres://munni:${POSTGRES_PASSWORD}@glitchtip-db:5432/glitchtip');
  assert.equal(gt.GLITCHTIP_TRANSACTION_RETENTION_DAYS, '30', 'a month of performance timings; crash reports keep the default (#603)');
  assert.equal(gt.GLITCHTIP_DOMAIN, 'http://localhost:8383');
  assert.equal(gt.VALKEY_URL, 'redis://valkey:6379/0');
  assert.deepEqual(portsOf(block(compose, 'glitchtip')), ['8383:8000']);
  assert.equal(envOf(block(compose, 'glitchtip-db')).POSTGRES_DB, 'glitchtip');
  assert.equal(envOf(block(compose, 'vaultwarden')).DOMAIN, 'https://localhost:8384');
  assert.deepEqual(portsOf(block(compose, 'family-tls')), ['8384:8384'], 'the family Caddy publishes the vault\'s https port; no 443 without LAN mode');
  const control = envOf(block(compose, 'control'));
  assert.deepEqual(control, { MUNNI_API_URL: 'http://localhost:8382', MUNNI_LOGTO_ENDPOINT: 'http://localhost:3201', MUNNI_LOGTO_APP_ID: '${CONTROL_LOGTO_APP_ID}', MUNNI_LOGTO_RESOURCE: 'http://localhost:8382' }, 'the cockpit signs in through the control environment (prod, the lowest slot)');
  assert.deepEqual(portsOf(block(compose, 'control')), ['8385:80']);
  assert.deepEqual(portsOf(block(compose, 'pgadmin')), ['8386:80']);
  assert.match(block(compose, 'pgadmin'), /pgadmin-servers\.json:\/pgadmin4\/servers\.json:ro/);
  const servers = JSON.parse(read('pgadmin-servers.json')).Servers;
  assert.deepEqual(Object.values(servers).map((s) => [s.Name, s.Host, s.MaintenanceDB, s.Group]), [['prod', 'postgres-prod', 'munni', 'munni lcl'], ['dev', 'postgres-dev', 'munni', 'munni lcl'], ['glitchtip (shared)', 'glitchtip-db', 'glitchtip', 'munni lcl']]);
  assert.match(env, /^POSTGRES_PASSWORD=pg-1$/m);
  assert.match(env, /^GLITCHTIP_SEED_EMAIL=admin@munni\.lcl$/m);
  assert.match(env, /^GLITCHTIP_SEED_TOKEN=tok$/m);
  assert.match(env, /^TAG=dev$/m);
  assert.match(env, /^REGISTRY=ghcr\.io\/okkes$/m);
  assert.match(env, /^CONTROL_LOGTO_APP_ID=ctl$/m);
  assert.match(env, /^GHCR_PAT=$/m, 'a value nobody supplied renders empty');
  assert.doesNotMatch(env, /\$\{/, 'every placeholder substituted');
  assert.deepEqual(siteAddresses(read('Caddyfile')), ['https://localhost:8384'], 'without LAN mode the Caddy fronts the vault only');
  assert.equal(stack.delivery, 'docker');
});

test('shared stack in LAN mode: the family Caddy takes 443 and fronts every environment\'s five hosts plus the shared four, serving its root certificate over plain http', () => {
  fx.lanOn('192.168.1.50');
  try {
    const { compose, read } = render('munni-lcl-shared');
    const d = '192-168-1-50.sslip.io';
    assert.deepEqual(portsOf(block(compose, 'family-tls')), ['8384:8384', '443:443', '80:80']);
    assert.equal(envOf(block(compose, 'glitchtip')).GLITCHTIP_DOMAIN, `https://glitchtip-lcl.${d}`);
    assert.equal(envOf(block(compose, 'vaultwarden')).DOMAIN, `https://vault-lcl.${d}`);
    assert.equal(envOf(block(compose, 'control')).MUNNI_API_URL, `https://munni-prod-lcl-api.${d}`);
    const caddy = read('Caddyfile');
    assert.match(caddy, /^\tlocal_certs$/m);
    assert.deepEqual(siteAddresses(caddy).sort(), [
      'https://localhost:8384',
      ...['prod', 'dev'].flatMap((e) => [`https://munni-${e}-lcl.${d}`, `https://munni-${e}-lcl-admin.${d}`, `https://munni-${e}-lcl-lab.${d}`, `https://munni-${e}-lcl-api.${d}`, `https://munni-${e}-lcl-logto.${d}`, `https://munni-${e}-lcl-logto-admin.${d}`]),
      `https://glitchtip-lcl.${d}`, `https://control-lcl.${d}`, `https://pgadmin-lcl.${d}`, `https://vault-lcl.${d}`,
      `http://ca.${d}`,
    ].sort());
    assert.equal(proxyOf(caddy, `https://munni-prod-lcl.${d}`), 'web-prod:80');
    assert.equal(proxyOf(caddy, `https://munni-prod-lcl-api.${d}`), 'api-prod:8080');
    assert.equal(proxyOf(caddy, `https://munni-prod-lcl-logto.${d}`), 'logto-gate-prod:3201', 'the sign-in pages through the environment\'s gate, as on the NAS');
    assert.equal(proxyOf(caddy, `https://munni-dev-lcl-logto-admin.${d}`), 'logto-gate-dev:3302', 'each environment\'s Logto on its slot ports');
    assert.equal(proxyOf(caddy, `https://glitchtip-lcl.${d}`), 'glitchtip:8000');
    assert.equal(proxyOf(caddy, `https://vault-lcl.${d}`), 'vaultwarden:80');
    assert.match(caddy, /header \/root\.crt Content-Type application\/x-x509-ca-cert/, 'the root certificate downloads as a certificate');
    const caSite = caddy.slice(caddy.indexOf(`http://ca.${d} {`));
    assert.match(caSite, /^\thandle \/root\.crt \{\n\t\tfile_server\n\t\}$/m, 'the certificate is the one file the site hands out');
    assert.match(caSite, /^\thandle \{\n\t\trespond 404\n\t\}$/m, 'every other path is refused: the authority\'s keys lie in the same folder');
    assert.ok(!caSite.includes('browse'), 'the folder is never listed');
    assert.equal(caSite.match(/file_server/g)?.length, 1, 'no second file server beside the certificate\'s');
  } finally {
    fx.lanOff();
  }
});

test('shared stack on nas: the same services behind DSM\'s reverse proxy — every service publishes its port, no family Caddy, the env stays a TEMPLATE for CI', () => {
  const { compose, env, files, stack } = render('munni-nas-shared');
  assert.deepEqual(files, ['.env.munni-nas-shared', 'docker-compose.munni-nas-shared.yml', 'initdb', 'pgadmin-servers.json']);
  assert.deepEqual(servicesOf(compose), ['glitchtip-db', 'glitchtip', 'valkey', 'ocr', 'vaultwarden', 'control', 'pgadmin']);
  assert.deepEqual(portsOf(block(compose, 'vaultwarden')), ['8384:80']);
  assert.deepEqual(portsOf(block(compose, 'glitchtip')), ['8383:8000']);
  assert.deepEqual(portsOf(block(compose, 'control')), ['8385:80']);
  assert.deepEqual(portsOf(block(compose, 'pgadmin')), ['8386:80']);
  assert.equal(envOf(block(compose, 'glitchtip')).GLITCHTIP_DOMAIN, `https://glitchtip-nas.${DOMAIN}`);
  assert.equal(envOf(block(compose, 'vaultwarden')).DOMAIN, `https://vault-nas.${DOMAIN}`);
  assert.equal(envOf(block(compose, 'control')).MUNNI_API_URL, `https://munni-prod-nas-api.${DOMAIN}`);
  assert.match(env, /TEMPLATE — CI fills the placeholders from the GitHub environment "nas-shared"/);
  assert.match(env, /^POSTGRES_PASSWORD=\$\{POSTGRES_PASSWORD\}$/m);
  assert.match(env, /^TAG=latest$/m);
  assert.match(env, /^GLITCHTIP_SEED_EMAIL=admin@munni\.nas$/m);
  assert.deepEqual(templatePlaceholders(stack), ['GHCR_PAT', 'POSTGRES_PASSWORD', 'GLITCHTIP_SECRET_KEY', 'GLITCHTIP_EMAIL_URL', 'PGADMIN_PASSWORD', 'GLITCHTIP_ADMIN_PASSWORD', 'GLITCHTIP_API_TOKEN', 'VAULT_SIGNUPS_ALLOWED', 'CONTROL_LOGTO_APP_ID', 'BACKUP_CERT']);
  // the control environment named by platform.json wins over the lowest slot
  const cfg = loadPlatform('nas');
  savePlatform({ ...cfg, controlEnv: 'staging' });
  try {
    assert.equal(envOf(block(render('munni-nas-shared').compose, 'control')).MUNNI_LOGTO_ENDPOINT, `https://munni-staging-nas-logto.${DOMAIN}`);
  } finally {
    savePlatform(cfg);
  }
});

test('shared stack with no environment yet (mid create/delete): renders with the control values empty and pgAdmin over glitchtip-db alone', () => {
  const envs = ['prod', 'dev'];
  for (const e of envs) fx.removeEnv('lcl', e);
  try {
    const { compose, read } = render('munni-lcl-shared');
    assert.deepEqual(envOf(block(compose, 'control')), { MUNNI_API_URL: '', MUNNI_LOGTO_ENDPOINT: '', MUNNI_LOGTO_APP_ID: '${CONTROL_LOGTO_APP_ID}', MUNNI_LOGTO_RESOURCE: '' });
    assert.deepEqual(Object.values(JSON.parse(read('pgadmin-servers.json')).Servers).map((s) => s.Host), ['glitchtip-db']);
  } finally {
    fx.writeEnv('lcl', { env: 'prod', slot: 0, channel: 'dev', features: { push: true, banking: ['gocardless'], signin: ['google'] } });
    fx.writeEnv('lcl', { env: 'dev', slot: 1, channel: 'dev' });
  }
});

test('environment stack on nas: env-suffixed services with plain in-stack aliases, own Postgres + own Logto (public hostnames resolved via host-gateway), the api\'s CORS with the control cockpit when it powers it', () => {
  const { compose, env, stack } = render('munni-nas-prod');
  assert.match(compose, /^name: munni-nas-prod$/m);
  assert.deepEqual(servicesOf(compose), ['postgres-prod', 'web-prod', 'admin-prod', 'lab-prod', 'api-prod', 'logto-prod', 'logto-gate-prod']);
  for (const [svc, alias] of [['postgres-prod', 'postgres'], ['web-prod', 'web'], ['admin-prod', 'admin'], ['lab-prod', 'lab'], ['api-prod', 'api'], ['logto-prod', 'logto'], ['logto-gate-prod', 'logto-gate']]) {
    assert.match(block(compose, svc), new RegExp(`aliases: \\[${alias}\\]`), `${svc} answers to "${alias}" inside the stack`);
    assert.match(block(compose, svc), /^      shared: \{\}$/m, `${svc} joins the platform's shared network`);
  }
  assert.match(compose, /^    external: true\n    name: munni-nas-shared-net$/m);
  assert.match(block(compose, 'postgres-prod'), /image: postgres:18\.6-alpine/, 'the postgres image stays pinned');
  const web = envOf(block(compose, 'web-prod'));
  assert.deepEqual(web, {
    MUNNI_API_URL: `https://munni-prod-nas-api.${DOMAIN}`, MUNNI_LOGTO_ENDPOINT: `https://munni-prod-nas-logto.${DOMAIN}`, MUNNI_LOGTO_APP_ID: '${WEB_LOGTO_APP_ID}',
    MUNNI_LOGTO_RESOURCE: `https://munni-prod-nas-api.${DOMAIN}`, MUNNI_GLITCHTIP_DSN: '${WEB_GLITCHTIP_DSN}', MUNNI_TRACES_SAMPLE_RATE: '"0.2"', MUNNI_CHANNEL: 'production', MUNNI_NATIVE_SCHEME: 'munni-prod-nas', MUNNI_PUBLIC_ORIGIN: `https://munni-prod-nas.${DOMAIN}`,
    // app links: the container renders the two /.well-known files from these — the team id rides the env file
    MUNNI_ANDROID_PACKAGE: 'app.munni.nas.prod', MUNNI_ANDROID_CERT_SHA256: '', MUNNI_IOS_BUNDLE_ID: 'app.munni.nas.prod', MUNNI_APPLE_TEAM_ID: '${APPLE_TEAM_ID}',
  });
  assert.deepEqual(portsOf(block(compose, 'web-prod')), ['8380:80']);
  assert.equal(envOf(block(compose, 'admin-prod')).MUNNI_LOGTO_APP_ID, '${ADMIN_LOGTO_APP_ID}');
  assert.equal(envOf(block(compose, 'admin-prod')).MUNNI_LAB_URL, `https://munni-prod-nas-lab.${DOMAIN}`, 'the portal hands its Connectors tab over to the lab (#441)');
  assert.deepEqual(envOf(block(compose, 'lab-prod')), { MUNNI_API_URL: `https://munni-prod-nas-api.${DOMAIN}`, MUNNI_LOGTO_ENDPOINT: `https://munni-prod-nas-logto.${DOMAIN}`, MUNNI_LOGTO_APP_ID: '${LAB_LOGTO_APP_ID}', MUNNI_LOGTO_RESOURCE: `https://munni-prod-nas-api.${DOMAIN}`, MUNNI_GLITCHTIP_DSN: '${LAB_GLITCHTIP_DSN}' });
  assert.deepEqual(portsOf(block(compose, 'lab-prod')), ['8388:80']);
  assert.match(env, /^LAB_LOGTO_APP_ID=\$\{VITE_LOGTO_APP_ID_LAB\}$/m);
  assert.match(env, /^LAB_GLITCHTIP_DSN=\$\{VITE_GLITCHTIP_DSN_LAB\}$/m);
  const api = envOf(block(compose, 'api-prod'));
  assert.equal(api.Auth__Authority, `https://munni-prod-nas-logto.${DOMAIN}/oidc`);
  assert.equal(api.Auth__Audience, `https://munni-prod-nas-api.${DOMAIN}`);
  assert.deepEqual(Object.keys(api).filter((k) => k.startsWith('Auth__')), ['Auth__Authority', 'Auth__Audience', 'Auth__InviteOnly', 'Auth__GrantClaim'], 'hosted: https-strict, metadata from the authority itself');
  assert.equal(api.Auth__InviteOnly, '"false"', 'registration open unless features.inviteOnly says otherwise — the api reports the flag in /health capabilities (user 2026-10-07)');
  assert.equal(api.Auth__GrantClaim, 'required', 'every person\'s token names its sign-in grant: a disconnected device is refused by it, whatever device name it sends');
  assert.equal(api.Web__Url, api.Cors__Origins__0, 'the api knows the web app by its own setting (the invitation link) - the first CORS origin');
  assert.deepEqual(corsOf(block(compose, 'api-prod')), [`https://munni-prod-nas.${DOMAIN}`, `https://munni-prod-nas-admin.${DOMAIN}`, `https://munni-prod-nas-lab.${DOMAIN}`, `https://control-nas.${DOMAIN}`, 'https://localhost', 'capacitor://localhost']);
  assert.equal(api.ConnectionStrings__Db, 'Host=postgres;Database=munni;Username=munni;Password=${POSTGRES_PASSWORD}');
  assert.equal(api.Ocr__BaseUrl, 'http://ocr:8884');
  assert.equal(api.Sentry__Dsn, '${API_SENTRY_DSN:-}');
  assert.equal(api.Sentry__TracesSampleRate, '"0.2"');
  assert.deepEqual(portsOf(block(compose, 'api-prod')), ['8382:8080']);
  assert.deepEqual(under(block(compose, 'api-prod'), 'depends_on'), ['postgres-prod:', 'logto-prod:']);
  const logto = envOf(block(compose, 'logto-prod'));
  assert.deepEqual(logto, { TRUST_PROXY_HEADER: '"1"', DB_URL: 'postgres://munni:${POSTGRES_PASSWORD}@postgres:5432/logto', ENDPOINT: `https://munni-prod-nas-logto.${DOMAIN}`, ADMIN_ENDPOINT: `https://munni-prod-nas-logto-admin.${DOMAIN}`, PORT: '"3201"', ADMIN_PORT: '"3202"' });
  assert.deepEqual(under(block(compose, 'logto-prod'), 'extra_hosts'), [`- "munni-prod-nas-logto.${DOMAIN}:host-gateway"`, `- "munni-prod-nas-logto-admin.${DOMAIN}:host-gateway"`]);
  assert.deepEqual(portsOf(block(compose, 'logto-prod')), [], 'Logto is reached through its gate alone');
  assert.deepEqual(portsOf(block(compose, 'logto-gate-prod')), ['3201:3201', '3202:3202'], 'DSM\'s proxy rules keep their ports: the gate answers on them now');
  assert.match(block(compose, 'logto-prod'), /db seed -- --swe && npm run alteration deploy latest && npm start/, 'seed before alteration');
  assert.match(render('munni-nas-prod').read('initdb/01-create-databases.sql'), /CREATE DATABASE logto;/);
  assert.match(env, /TEMPLATE — CI fills the placeholders from the GitHub environment "nas-prod"/);
  assert.match(env, /^TAG=latest$/m);
  assert.match(env, /^PUSH_VAPID_SUBJECT=mailto:admin@nas\.example$/m);
  assert.match(env, /^LOGTO_SEED_INFRA_ID=\$\{LOGTO_INFRA_M2M_ID\}$/m);
  assert.match(env, /^WEB_LOGTO_APP_ID=\$\{VITE_LOGTO_APP_ID\}$/m);
  for (const n of ['GHCR_PAT', 'POSTGRES_PASSWORD', 'LOGTO_INFRA_M2M_ID', 'LOGTO_ADMIN_M2M_SECRET', 'LOGTO_M2M_APP_ID', 'VITE_LOGTO_APP_ID_ADMIN', 'VITE_GLITCHTIP_DSN', 'API_SENTRY_DSN', 'GOCARDLESS_SECRET_ID', 'ENABLEBANKING_PRIVATE_KEY_PEM', 'PUSH_VAPID_PRIVATE_KEY', 'FCM_SERVICE_ACCOUNT_JSON', 'LOGODEV_PUBLIC_TOKEN']) {
    assert.ok(templatePlaceholders(stack).includes(n), `${n} is a placeholder of the environment template`);
  }
  assert.equal(new Set(templatePlaceholders(stack)).size, templatePlaceholders(stack).length, 'each placeholder named once');

  const staging = render('munni-nas-staging');
  assert.deepEqual(servicesOf(staging.compose), ['postgres-staging', 'web-staging', 'admin-staging', 'lab-staging', 'api-staging', 'logto-staging', 'logto-gate-staging']);
  assert.deepEqual(portsOf(block(staging.compose, 'web-staging')), ['8480:80']);
  assert.deepEqual(portsOf(block(staging.compose, 'logto-gate-staging')), ['3301:3301', '3302:3302']);
  assert.equal(envOf(block(staging.compose, 'web-staging')).MUNNI_CHANNEL, 'staging');
  // a staging environment is the test ground: every trace, on the web app and the api alike
  assert.equal(envOf(block(staging.compose, 'web-staging')).MUNNI_TRACES_SAMPLE_RATE, '"1"');
  assert.equal(envOf(block(staging.compose, 'api-staging')).Sentry__TracesSampleRate, '"1"');
  assert.deepEqual(corsOf(block(staging.compose, 'api-staging')), [`https://munni-staging-nas.${DOMAIN}`, `https://munni-staging-nas-admin.${DOMAIN}`, `https://munni-staging-nas-lab.${DOMAIN}`, 'https://localhost', 'capacitor://localhost']);
  assert.match(staging.env, /^TAG=dev$/m);
});

test('environment stack: the api and the web app carry a check of their own, which is what a deploy waits on before it counts as applied — the api\'s asks the database, with room for its migrations', () => {
  const { compose, dir } = render('munni-nas-staging', {});
  const api = block(compose, 'api-staging');
  assert.match(api, /healthcheck:\n      test: \["CMD-SHELL", "wget -qO- http:\/\/127\.0\.0\.1:8080\/health\/ready >\/dev\/null \|\| exit 1"\]/);
  assert.match(api, /start_period: 120s/, 'a long migration is not a failed try');
  assert.match(block(compose, 'web-staging'), /healthcheck:\n      test: \["CMD-SHELL", "wget -q --spider http:\/\/127\.0\.0\.1\/ \|\| exit 1"\]/);
  assert.match(block(compose, 'postgres-staging'), /healthcheck:/);
  // update.sh finds the services to wait on by reading this very file
  const update = readFileSync(new URL('../../deploy/update.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const program = /checked_services\(\) \{\n {2}awk '([^']+)' "\$COMPOSE_FILE"\n\}/.exec(update)?.[1] ?? assert.fail('update.sh no longer lists the checked services this way');
  const waitedOn = execFileSync('awk', [program, join(dir, 'docker-compose.munni-nas-staging.yml')], { encoding: 'utf8' }).trim().split('\n');
  for (const svc of ['postgres-staging', 'web-staging', 'api-staging']) assert.ok(waitedOn.includes(svc), `${svc} is waited on`);
  assert.ok(waitedOn.every((svc) => servicesOf(compose).includes(svc)), 'only services, never a network or a volume');
  assert.ok(!waitedOn.includes('logto-staging'), 'Logto has no check of its own: its first start seeds for minutes');
});

test('the cockpit\'s health page (#571): the api it signs in through, and only that one, is told every service of every environment and of the shared stack', () => {
  const watchOf = (compose, svc) => {
    const line = envOf(block(compose, svc)).Control__Watch;
    return line === undefined ? undefined : JSON.parse(line.replace(/^'|'$/g, '').replaceAll("''", "'").replaceAll('$$', '$'));
  };
  const checks = (group) => Object.fromEntries(group.services.map((x) => [x.key, x.check]));
  fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true, connectors: true }, agents: { pooled: 2 } });
  try {
    const groups = watchOf(render('munni-nas-prod').compose, 'api-prod');
    assert.deepEqual(groups.map((g) => [g.env, g.label, g.home]), [['prod', 'prod · nas', true], ['staging', 'staging · nas', false], [null, 'shared', false]]);
    const [prod, staging, shared] = groups;
    // asked where people go: a proxy rule or a certificate that broke is seen as well
    assert.deepEqual(checks(staging), {
      web: `https://munni-staging-nas.${DOMAIN}/version.json`,
      admin: `https://munni-staging-nas-admin.${DOMAIN}/`,
      api: `https://munni-staging-nas-api.${DOMAIN}/health/ready`,
      lab: `https://munni-staging-nas-lab.${DOMAIN}/`,
      connector: `https://munni-staging-nas-connector.${DOMAIN}/v1/health/ready`,
      logto: `https://munni-staging-nas-logto.${DOMAIN}/oidc/.well-known/openid-configuration`,
      logtoAdmin: `https://munni-staging-nas-logto-admin.${DOMAIN}/`,
    });
    assert.equal(staging.services.find((x) => x.key === 'connector').agents, 2, 'how many agents should be there: none online of none is no fault');
    assert.equal(staging.services.find((x) => x.key === 'lab').url, `https://munni-staging-nas-lab.${DOMAIN}`, 'the address to open');
    assert.equal(checks(prod).connector, undefined, 'an environment without connectors has no control plane to ask');
    assert.deepEqual(checks(shared), { glitchtip: `https://glitchtip-nas.${DOMAIN}/api/0/`, vault: `https://vault-nas.${DOMAIN}/alive`, pgadmin: `https://pgadmin-nas.${DOMAIN}/misc/ping` }, 'the cockpit does not ask after itself');
    assert.equal(watchOf(render('munni-nas-staging').compose, 'api-staging'), undefined);
  } finally {
    fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true } });
  }

  // localhost inside a container is the container: in-network names on this computer, and the vault's own CA is not asked
  const local = watchOf(render('munni-lcl-prod', { POSTGRES_PASSWORD: 'pg' }).compose, 'api-prod');
  const dev = local.find((g) => g.env === 'dev');
  assert.deepEqual(checks(dev), {
    web: 'http://web-dev/version.json',
    admin: 'http://admin-dev/',
    lab: 'http://lab-dev/',
    api: 'http://api-dev:8080/health/ready',
    logto: 'http://logto-gate-dev:3301/oidc/.well-known/openid-configuration',
    logtoAdmin: 'http://logto-gate-dev:3302/',
  });
  assert.equal(dev.services.find((x) => x.key === 'web').url, 'http://localhost:8480');
  assert.deepEqual(checks(local.at(-1)), { glitchtip: 'http://glitchtip:8000/api/0/', vault: null, pgadmin: 'http://pgadmin/misc/ping' });
});

// both read the caller's address for their limits: one that believed any X-Forwarded-For would let a caller choose it
test('the api and the control plane believe a forwarded address only from the environment\'s own proxy: DSM\'s through the container\'s gateway on the NAS, the family Caddy in LAN mode, nobody on plain localhost', () => {
  const trustedOf = (svc) => Object.entries(envOf(svc)).filter(([k]) => k.startsWith('TrustedProxies__')).map(([k, v]) => `${k}=${v}`);
  const lclValues = { POSTGRES_PASSWORD: 'pg', CONNECTOR_SEAL_KEY_K1: 'seal', CONNECTOR_ENROLLMENT_HMAC: 'hmac', CONNECTOR_SUBJECT_SALT: 'salt', CONNECTOR_FLEET_CODE: 'AGNT-AAAA-BBBB' };
  fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true, connectors: true } });
  fx.writeEnv('lcl', { env: 'dev', slot: 1, channel: 'dev', features: { connectors: true } });
  try {
    const nas = render('munni-nas-staging').compose;
    assert.deepEqual(trustedOf(block(nas, 'api-staging')), ['TrustedProxies__0=gateway']);
    assert.deepEqual(trustedOf(block(nas, 'connector-staging')), ['TrustedProxies__0=gateway']);

    const plain = render('munni-lcl-dev', lclValues).compose;
    assert.deepEqual(trustedOf(block(plain, 'api-dev')), [], 'browsers reach the published port straight');
    assert.deepEqual(trustedOf(block(plain, 'connector-dev')), []);

    fx.lanOn('192.168.1.50');
    try {
      const lan = render('munni-lcl-dev', lclValues).compose;
      assert.deepEqual(trustedOf(block(lan, 'api-dev')), ['TrustedProxies__0=family-tls']);
      assert.deepEqual(trustedOf(block(lan, 'connector-dev')), ['TrustedProxies__0=family-tls']);
    } finally {
      fx.lanOff();
    }
  } finally {
    fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true } });
    fx.writeEnv('lcl', { env: 'dev', slot: 1, channel: 'dev' });
  }
});

test('the registry login uses the owner of the platform\'s registry, in the shared stack and in each environment', () => {
  const cfg = loadPlatform('nas');
  savePlatform({ ...cfg, registry: 'ghcr.io/another-owner' });
  try {
    assert.match(render('munni-nas-shared').env, /^GHCR_USER=another-owner$/m);
    assert.match(render('munni-nas-staging').env, /^GHCR_USER=another-owner$/m);
  } finally {
    savePlatform(cfg);
  }
});

test('the connector service reports the build number its image was made with, not the channel it was pulled from', () => {
  fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true, connectors: true } });
  try {
    const nas = render('munni-nas-staging').compose;
    assert.equal(envOf(block(nas, 'connector-staging')).BUILD_NUMBER, undefined);
  } finally {
    fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true } });
  }
});

test('environment stack: features.inviteOnly reaches the api as Auth__InviteOnly — the policy itself lives in Logto (Bootstrap), the api only reports it (user 2026-10-07)', () => {
  fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true, inviteOnly: true } });
  try {
    assert.equal(envOf(block(render('munni-nas-staging').compose, 'api-staging')).Auth__InviteOnly, '"true"');
  } finally {
    fx.writeEnv('nas', { env: 'staging', slot: 1, channel: 'dev', features: { android: true } });
  }
});

test('environment stack on lcl: in-network Logto metadata over http, CORS with the localhost twins and the control cockpit in LAN mode, real values in the env file', () => {
  const values = { POSTGRES_PASSWORD: 'pg-prod', LOGTO_INFRA_M2M_ID: 'infra1', ENABLEBANKING_PRIVATE_KEY_PEM: "it's a key", VITE_LOGTO_APP_ID: 'web-app' };
  const plain = render('munni-lcl-prod', values);
  const api = envOf(block(plain.compose, 'api-prod'));
  assert.equal(api.Auth__Authority, 'http://localhost:3201/oidc');
  assert.equal(api.Auth__MetadataAddress, 'http://logto:3201/oidc/.well-known/openid-configuration', 'the issuer stays the browser-facing url; metadata is fetched in-network');
  assert.equal(api.Auth__RequireHttps, '"false"');
  assert.deepEqual(corsOf(block(plain.compose, 'api-prod')), ['http://localhost:8380', 'http://localhost:8381', 'http://localhost:8388', 'http://localhost:8385', 'https://localhost', 'capacitor://localhost']);
  assert.equal(envOf(block(plain.compose, 'logto-prod')).TRUST_PROXY_HEADER, '"0"', 'no proxy in front without LAN mode');
  assert.deepEqual(under(block(plain.compose, 'logto-prod'), 'extra_hosts'), [], 'localhost needs no host-gateway mapping');
  assert.equal(envOf(block(plain.compose, 'web-prod')).MUNNI_PUBLIC_ORIGIN, 'http://localhost:8380');
  assert.match(plain.env, /real values — never commit this file/);
  assert.match(plain.env, /^POSTGRES_PASSWORD=pg-prod$/m);
  assert.match(plain.env, /^LOGTO_SEED_INFRA_ID=infra1$/m);
  assert.match(plain.env, /^WEB_LOGTO_APP_ID=web-app$/m);
  assert.match(plain.env, /^ENABLEBANKING_PRIVATE_KEY_PEM='its a key'$/m, 'a single quote would end the quoted value — stripped');
  assert.match(plain.env, /^PUSH_VAPID_SUBJECT=mailto:admin@localhost$/m);
  assert.match(plain.env, /^LOGODEV_SECRET_KEY=$/m);
  // #521: the Brave key is empty where the feature is off; the api reads it by its own name
  assert.match(plain.env, /^BRAVE_SEARCH_API_KEY=$/m);
  assert.match(plain.compose, /ImageSearch__BraveKey: \$\{BRAVE_SEARCH_API_KEY:-\}/);
  assert.match(plain.env, /^RECEIPT_AI_API_KEY=$/m);
  assert.match(plain.compose, /ReceiptAi__ApiKey: \$\{RECEIPT_AI_API_KEY:-\}/);
  assert.doesNotMatch(plain.env, /\$\{/);
  const dev = render('munni-lcl-dev', values);
  assert.deepEqual(corsOf(block(dev.compose, 'api-dev')), ['http://localhost:8480', 'http://localhost:8481', 'http://localhost:8488', 'https://localhost', 'capacitor://localhost'], 'dev does not power the cockpit');

  fx.lanOn('192.168.1.50');
  try {
    const d = '192-168-1-50.sslip.io';
    const lan = render('munni-lcl-prod', values);
    assert.deepEqual(corsOf(block(lan.compose, 'api-prod')), [`https://munni-prod-lcl.${d}`, `https://munni-prod-lcl-admin.${d}`, `https://munni-prod-lcl-lab.${d}`, 'http://localhost:8380', 'http://localhost:8381', 'http://localhost:8388', `https://control-lcl.${d}`, 'http://localhost:8385', 'https://localhost', 'capacitor://localhost']);
    assert.equal(envOf(block(lan.compose, 'logto-prod')).TRUST_PROXY_HEADER, '"1"', 'behind the family Caddy');
    assert.equal(envOf(block(lan.compose, 'logto-prod')).ENDPOINT, `https://munni-prod-lcl-logto.${d}`);
    assert.equal(envOf(block(lan.compose, 'api-prod')).Auth__MetadataAddress, 'http://logto:3201/oidc/.well-known/openid-configuration');
    assert.equal(envOf(block(lan.compose, 'web-prod')).MUNNI_PUBLIC_ORIGIN, `https://munni-prod-lcl.${d}`);
    assert.ok(lan.env.split('\n').includes(`PUSH_VAPID_SUBJECT=mailto:admin@${d}`), 'the push subject names the LAN host');
  } finally {
    fx.lanOff();
  }
});

test('environment stack: the sign-in pages sit behind a gate that answers 429 to an address guessing passwords or codes — only the routes that check them count, everything else passes; its configuration travels inside the compose file', async () => {
  const { compose, files } = render('munni-nas-prod');
  assert.ok(!files.some((f) => /gate/.test(f)), 'no file beside the compose file: a deploy ships only what the default branch\'s workflow lists');
  const gate = block(compose, 'logto-gate-prod');
  assert.match(gate, /image: nginx:\d+\.\d+-alpine/, 'the gate image is pinned to a minor line');
  assert.doesNotMatch(gate, /volumes:/, 'nothing is mounted');
  assert.ok(gate.includes(`- printf '%s\\n' "$$GATE_CONF" > /etc/nginx/conf.d/default.conf && exec nginx -g 'daemon off;'`), 'the container writes its own configuration, then runs nginx');
  assert.deepEqual(under(gate, 'depends_on'), ['logto-prod:']);

  // the configuration as the container gets it: the block under GATE_CONF, its indent taken off and compose's "$$" read as "$"
  const lines = gate.split('\n');
  const from = lines.findIndex((l) => l.trim() === 'GATE_CONF: |') + 1;
  const to = lines.findIndex((l, i) => i >= from && /^ {4}\S/.test(l));
  const carried = lines.slice(from, to);
  assert.ok(carried.every((l) => l === '' || l.startsWith('        ')), 'every line sits inside the block');
  assert.ok(!carried.some((l) => /(^|[^$])\$([^$]|$)/.test(l)), 'no single "$" is left for compose to read as its own variable');
  const conf = `${carried.map((l) => l.slice(8)).join('\n').replaceAll('$$', '$')}\n`;
  assert.equal(GATE_AT_ONCE, 10);
  assert.equal(GATE_RATE, '1r/m');
  assert.match(conf, /limit_req zone=credentials burst=9 nodelay;/, 'ten at once: the request in rate plus nine more');
  assert.match(conf, /limit_req_zone \$gate_key zone=credentials:10m rate=1r\/m;/);
  assert.match(conf, /limit_req_status 429;/);
  assert.match(conf, /real_ip_header X-Forwarded-For;\nreal_ip_recursive off;/, 'the last address the proxy appended, never one the client wrote');
  assert.doesNotMatch(conf, /set_real_ip_from 0\.0\.0\.0/, 'only private hops are trusted to name the client');
  const servers = conf.split(/^server \{$/m).slice(1);
  assert.deepEqual(servers.map((s) => /listen (\d+);/.exec(s)?.[1]), ['3201', '3202']);
  for (const s of servers) {
    const port = /listen (\d+);/.exec(s)[1];
    assert.ok(s.includes(`set $logto_upstream http://logto:${port};`), `port ${port} reaches Logto's own ${port}`);
  }
  assert.match(conf, /proxy_set_header Host \$http_host;/);
  assert.doesNotMatch(conf, /proxy_set_header X-Forwarded-For/, 'Logto sees the forwarded headers exactly as before');
  assert.match(conf, /"~\*\^nl" "Te veel inlogpogingen/);
  assert.match(conf, /"~\*\^tr" "Ağınızdan çok fazla/);

  // the map's patterns, read as the regular expressions nginx makes of them
  const patterns = [...conf.matchAll(/^ {4}"~\*(.+)" 1;$/gm)].map((m) => new RegExp(m[1], 'i'));
  assert.equal(patterns.length, GATE_ROUTES.length);
  const counted = (line) => patterns.some((re) => re.test(line));
  for (const line of [
    'POST /api/experience/verification/password', 'POST /api/experience/verification/totp/verify', 'POST /api/experience/verification/backup-code/verify',
    'POST /api/experience/verification/web-authn/authentication/verify', 'POST /api/experience/verification/sign-in-passkey/authentication/verify',
    'POST /api/experience/verification/verification-code/verify', 'POST /api/experience/verification/mfa-verification-code/verify', 'POST /api/experience/verification/one-time-token/verify',
    'POST /api/verifications/password', 'PUT /api/interaction', 'PATCH /api/interaction/identifiers', 'PUT /api/interaction/mfa',
    'post /API/Experience/Verification/Password/',
  ]) assert.ok(counted(line), `${line} counts`);
  for (const line of [
    'GET /sign-in', 'GET /oidc/.well-known/openid-configuration', 'POST /oidc/token', 'GET /oidc/jwks', 'GET /assets/index.js',
    'PUT /api/experience', 'POST /api/experience/submit', 'POST /api/experience/verification/totp/secret', 'POST /api/experience/identification',
    'GET /api/experience/verification/password', 'POST /api/experience/verification/password-reset', 'DELETE /api/interaction',
  ]) assert.ok(!counted(line), `${line} passes untouched`);

});
