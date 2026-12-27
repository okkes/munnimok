import test from 'node:test';
import assert from 'node:assert/strict';
import { scratchPlatforms, fakeGh } from './fixture.mjs';

const fx = scratchPlatforms();
const gh = fakeGh();
const {
  MANIFEST, generateValue, vapidPair, featureOn, platformEntries, entriesFor, mirroredEntries, ensureSecrets, verifySecrets, satisfiedBy, foldFallbacks,
  ensureEnvironment, deleteEnvironment, existingEnvSecrets, existingEnvVariables, platformEnvironments, setPlatformSecret, setPlatformVariable,
} = await import('../modules/secrets.mjs');
const { loadStack } = await import('../modules/stack.mjs');
test.after(() => { gh.cleanup(); fx.cleanup(); });

const entry = (name) => MANIFEST.secrets.find((s) => s.name === name);
const names = (entries) => entries.map((e) => e.name).sort();
const required = (entries) => names(entries.filter((e) => !e.optional && e.owner !== 'module'));

test('generateValue: Logto machine credentials take Logto\'s shapes (21-char id with its tenant prefix, 48-hex secret), GlitchTip tokens 40 hex, everything else a 32-byte token; VAPID comes as a pair', () => {
  const infra = generateValue('LOGTO_INFRA_M2M_ID');
  assert.match(infra, /^infra[0-9a-f]{16}$/);
  assert.match(generateValue('LOGTO_ADMIN_M2M_ID'), /^admin[0-9a-f]{16}$/);
  assert.equal(infra.length, 21, 'Logto stores application ids in a 21-character column');
  assert.match(generateValue('LOGTO_INFRA_M2M_SECRET'), /^[0-9a-f]{48}$/);
  assert.match(generateValue('GLITCHTIP_API_TOKEN'), /^[0-9a-f]{40}$/);
  assert.match(generateValue('GLITCHTIP_SECRET_KEY'), /^[A-Za-z0-9_-]{43}$/);
  assert.match(generateValue('POSTGRES_PASSWORD'), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(generateValue('LOGTO_INFRA_M2M_ID'), infra, 'random every time');
  assert.throws(() => generateValue('PUSH_VAPID_PUBLIC_KEY'), /pair/);
  const pair = vapidPair();
  assert.match(pair.publicKey, /^B[A-Za-z0-9_-]{86}$/, 'an uncompressed P-256 point (65 bytes), base64url');
  assert.match(pair.privateKey, /^[A-Za-z0-9_-]{43}$/);
});

test('featureOn: banking and sign-in providers are lists, the app features flags, email always on', () => {
  const stack = { features: { banking: ['gocardless'], signin: ['apple'], push: true, android: false } };
  assert.equal(featureOn(stack, 'gocardless'), true);
  assert.equal(featureOn(stack, 'enablebanking'), false);
  assert.equal(featureOn(stack, 'apple'), true);
  assert.equal(featureOn(stack, 'google'), false);
  assert.equal(featureOn(stack, 'push'), true);
  assert.equal(featureOn(stack, 'android'), false);
  assert.equal(featureOn(stack, 'ios'), false);
  assert.equal(featureOn(stack, 'email'), true);
  assert.equal(featureOn(stack, undefined), true, 'an entry without a feature is always needed');
  assert.equal(featureOn({}, 'gocardless'), false);
});

test('manifest fallback: one Apple membership — LOGTO_APPLE_TEAM_ID is satisfied by APPLE_TEAM_ID (same scope, both the operator\'s) and folded from it; nothing else stands in for anything', () => {
  const withFallback = MANIFEST.secrets.filter((s) => s.fallback);
  assert.deepEqual(withFallback.map((s) => `${s.name}←${s.fallback}`), ['LOGTO_APPLE_TEAM_ID←APPLE_TEAM_ID']);
  for (const s of withFallback) {
    const f = entry(s.fallback);
    assert.ok(f, `${s.fallback} is an entry`);
    assert.equal(f.scope, s.scope, 'the same environment carries both');
    assert.equal(f.owner, 'operator');
  }
  assert.equal(satisfiedBy(entry('LOGTO_APPLE_TEAM_ID'), (n) => n === 'APPLE_TEAM_ID'), true);
  assert.equal(satisfiedBy(entry('LOGTO_APPLE_TEAM_ID'), () => false), false);
  assert.equal(satisfiedBy(entry('LOGTO_APPLE_KEY_ID'), (n) => n === 'APPLE_TEAM_ID'), false, 'no fallback, no stand-in');
  assert.deepEqual(foldFallbacks({ LOGTO_APPLE_CLIENT_ID: 'svc' }, { APPLE_TEAM_ID: 'TEAM123456' }), { LOGTO_APPLE_CLIENT_ID: 'svc', LOGTO_APPLE_TEAM_ID: 'TEAM123456' }, 'the source fills the target');
  assert.deepEqual(foldFallbacks({ LOGTO_APPLE_TEAM_ID: 'OWN', APPLE_TEAM_ID: 'OTHER' }), { LOGTO_APPLE_TEAM_ID: 'OWN', APPLE_TEAM_ID: 'OTHER' }, 'an own value is never overwritten');
  assert.deepEqual(foldFallbacks({ APPLE_TEAM_ID: 'SELF' }), { APPLE_TEAM_ID: 'SELF', LOGTO_APPLE_TEAM_ID: 'SELF' }, 'without a source the target folds itself');
  assert.equal(entry('APPLE_DEV_CERT_SERIAL').optional, true, 'the certificate serial travels with the .p12, never asked');
});

test('entriesFor: the shared stack owns the platform-scoped values (+ its own postgres), an environment the env-scoped ones its features enable (+ its own postgres); mirroredEntries = the platform values an environment must also see', () => {
  const shared = entriesFor(loadStack('munni-nas-shared'));
  assert.ok(shared.every((e) => ['platform', 'stack'].includes(e.scope)));
  for (const n of ['PLATFORM_DOMAIN', 'SYNOLOGY_URL', 'GLITCHTIP_API_TOKEN', 'PGADMIN_PASSWORD', 'VAULT_ADMIN_EMAIL', 'POSTGRES_PASSWORD']) assert.ok(names(shared).includes(n), `${n} belongs to the shared stack`);

  const prod = entriesFor(loadStack('munni-nas-prod'));
  assert.ok(prod.every((e) => ['env', 'stack'].includes(e.scope)));
  for (const n of ['LOGTO_INFRA_M2M_ID', 'LOGTO_ADMIN_M2M_SECRET', 'PUSH_VAPID_PUBLIC_KEY', 'GOCARDLESS_SECRET_ID', 'FCM_SERVICE_ACCOUNT_JSON', 'LOGODEV_SECRET_KEY', 'LOGTO_GOOGLE_CLIENT_ID', 'LOGTO_APPLE_PRIVATE_KEY', 'PLAY_SERVICE_ACCOUNT_JSON', 'ASC_KEY_P8', 'POSTGRES_PASSWORD']) assert.ok(names(prod).includes(n), `${n} belongs to the prod environment`);
  assert.deepEqual([...new Set(prod.map((e) => e.feature).filter(Boolean))].sort(), ['android', 'apple', 'gocardless', 'google', 'ios', 'logos', 'push'], 'exactly the features prod enables');
  const staging = entriesFor(loadStack('munni-nas-staging'));
  assert.deepEqual([...new Set(staging.map((e) => e.feature).filter(Boolean))], ['android'], 'staging enables android only — its entries follow');
  assert.ok(staging.every((e) => featureOn(loadStack('munni-nas-staging'), e.feature)));
  assert.ok(names(staging).includes('PLAY_SERVICE_ACCOUNT_JSON'));
  assert.ok(names(staging).includes('LOGTO_INFRA_M2M_ID'), 'feature-less env entries are always there');

  const lcl = entriesFor(loadStack('munni-lcl-shared'));
  assert.ok(lcl.every((e) => !e.platforms || e.platforms.includes('lcl')));
  for (const n of ['GLITCHTIP_API_TOKEN', 'VAULT_ADMIN_EMAIL', 'POSTGRES_PASSWORD']) assert.ok(names(lcl).includes(n));
  assert.deepEqual(names(platformEntries('nas').filter((e) => e.platforms)), ['ACME_EMAIL', 'BACKUP_CERT', 'BACKUP_KEY', 'PLATFORM_DOMAIN', 'SYNOLOGY_PASS', 'SYNOLOGY_PATH', 'SYNOLOGY_URL', 'SYNOLOGY_USER'], 'the platform-restricted entries are the NAS ones');
  assert.ok(platformEntries('lcl').every((e) => e.scope !== 'wizard'), 'the wizard\'s own token is no stack\'s');

  const mirrored = mirroredEntries(loadStack('munni-nas-prod'));
  assert.ok(mirrored.length > 0);
  assert.ok(mirrored.every((e) => e.scope === 'platform'));
  assert.deepEqual(names(mirrored), names(platformEntries('nas').filter((e) => e.scope === 'platform' && !e.sharedOnly)));
  assert.ok(!names(mirrored).includes('GLITCHTIP_SECRET_KEY') && !names(mirrored).includes('PGADMIN_PASSWORD') && names(mirrored).includes('GLITCHTIP_API_TOKEN'), 'the shared stack keeps its own keys; the token every environment needs is mirrored');
  assert.deepEqual(mirroredEntries(loadStack('munni-nas-shared')), []);
});

const prodStack = () => loadStack('munni-nas-prod');
const sharedStack = () => loadStack('munni-nas-shared');

test('ensureSecrets (environment, before the shared stack ran): mints VAPID + its Logto credentials + its postgres into its own environment, reports the operator values its features need and the platform values it is still waiting for', () => {
  const r = ensureSecrets(prodStack());
  assert.deepEqual(r.minted.sort(), ['BACKUP_CERT', 'BACKUP_KEY', 'LOGTO_ADMIN_M2M_ID', 'LOGTO_ADMIN_M2M_SECRET', 'LOGTO_INFRA_M2M_ID', 'LOGTO_INFRA_M2M_SECRET', 'POSTGRES_PASSWORD', 'PUSH_VAPID_PRIVATE_KEY', 'PUSH_VAPID_PUBLIC_KEY']);
  const stored = gh.secrets('nas-prod');
  assert.deepEqual(Object.keys(r.values).sort(), r.minted.filter((n) => !n.startsWith('PUSH_VAPID_')).sort(), 'the minted values come back by name, so the same run can file them in the vault');
  assert.equal(r.values.LOGTO_INFRA_M2M_ID, stored.LOGTO_INFRA_M2M_ID, 'the value returned is the value stored');
  assert.deepEqual(Object.keys(stored).sort(), r.minted.sort(), 'exactly the minted ones landed in nas-prod');
  assert.match(stored.PUSH_VAPID_PUBLIC_KEY, /^B[A-Za-z0-9_-]{86}$/);
  assert.match(stored.LOGTO_INFRA_M2M_ID, /^infra[0-9a-f]{16}$/);
  assert.deepEqual([...r.waitingForShared].sort(), required(mirroredEntries(prodStack())), 'every required platform value: nothing mirrored yet');
  assert.ok(r.waitingForShared.includes('GLITCHTIP_API_TOKEN') && r.waitingForShared.includes('SYNOLOGY_URL'));
  assert.deepEqual([...r.missingOperator].sort(), required(entriesFor(prodStack()).filter((e) => e.owner === 'operator')));
  for (const n of ['GOCARDLESS_SECRET_ID', 'FCM_SERVICE_ACCOUNT_JSON', 'LOGTO_APPLE_KEY_ID', 'ASC_ISSUER_ID', 'APPLE_DEV_CERT_P12']) assert.ok(r.missingOperator.includes(n), `${n} is asked from the operator`);
  assert.deepEqual(gh.calls()[0], ['api', '-X', 'PUT', 'repos/{owner}/{repo}/environments/nas-prod'], 'the environment is created first');
  const secretSets = gh.calls().filter((c) => c[0] === 'secret' && c[1] === 'set');
  assert.ok(secretSets.length > 0);
  assert.ok(secretSets.every((c) => !Object.values(stored).some((v) => c.includes(v))), 'a secret value travels on stdin, never in the arguments');

  const again = ensureSecrets(prodStack());
  assert.deepEqual(again.minted, [], 'stable across runs');
  assert.deepEqual(gh.secrets('nas-prod'), stored);

  const staging = ensureSecrets(loadStack('munni-nas-staging'));
  assert.deepEqual([...new Set(staging.missingOperator.map((n) => entry(n).feature))], ['android'], 'staging asks only for what android needs');
  assert.notEqual(gh.secrets('nas-staging').POSTGRES_PASSWORD, stored.POSTGRES_PASSWORD, 'every environment its own postgres password');
});

test('ensureSecrets (shared stack): mints the platform secrets into <platform>-shared AND mirrors them into every <platform>-<env>; the environments then wait only for the operator values', () => {
  const r = ensureSecrets(sharedStack());
  const generated = names(entriesFor(sharedStack()).filter((e) => e.owner === 'generated'));
  assert.deepEqual(r.minted.sort(), generated);
  for (const n of ['GLITCHTIP_SECRET_KEY', 'GLITCHTIP_ADMIN_PASSWORD', 'GLITCHTIP_API_TOKEN', 'PGADMIN_PASSWORD', 'POSTGRES_PASSWORD']) assert.ok(r.minted.includes(n), `${n} minted by the shared stack`);
  assert.deepEqual(r.waitingForShared, []);
  assert.deepEqual(r.missingOperator, ['PLATFORM_DOMAIN', 'SYNOLOGY_URL', 'SYNOLOGY_USER', 'SYNOLOGY_PASS', 'SYNOLOGY_PATH', 'VAULT_ADMIN_EMAIL', 'VAULT_MASTER_PASSWORD']);
  const shared = gh.secrets('nas-shared');
  assert.match(shared.GLITCHTIP_API_TOKEN, /^[0-9a-f]{40}$/);
  const platformNames = names(entriesFor(sharedStack()).filter((e) => e.owner === 'generated' && e.scope === 'platform'));
  for (const env of ['nas-prod', 'nas-staging']) {
    for (const n of platformNames) {
      if (entry(n).sharedOnly) assert.equal(gh.secrets(env)[n], undefined, `${n} stays the shared stack's`);
      else assert.equal(gh.secrets(env)[n], shared[n], `${n} mirrored into ${env} with the same value`);
    }
    assert.notEqual(gh.secrets(env).POSTGRES_PASSWORD, shared.POSTGRES_PASSWORD, 'the shared postgres password stays the shared stack\'s');
  }
  const own = names(entriesFor(sharedStack()).filter((e) => e.scope === 'stack'));
  assert.deepEqual(own, ['BACKUP_CERT', 'BACKUP_KEY', 'POSTGRES_PASSWORD']);
  assert.ok(Object.keys(shared).every((n) => own.includes(n) || platformNames.includes(n)), 'the shared environment holds platform values + what is its own: its postgres and its backup pair');
  for (const env of ['nas-prod', 'nas-staging']) assert.notEqual(gh.secrets(env).BACKUP_KEY, shared.BACKUP_KEY, 'a backup key is one stack\'s, never mirrored');

  const prod = ensureSecrets(prodStack());
  assert.deepEqual(prod.minted, []);
  assert.deepEqual(prod.waitingForShared, ['PLATFORM_DOMAIN', 'SYNOLOGY_URL', 'SYNOLOGY_USER', 'SYNOLOGY_PASS', 'SYNOLOGY_PATH', 'VAULT_ADMIN_EMAIL', 'VAULT_MASTER_PASSWORD']);
  gh.seed('nas-prod', { secrets: { PLATFORM_DOMAIN: 'nas.example', SYNOLOGY_URL: 'https://nas:5001', SYNOLOGY_USER: 'deploy', SYNOLOGY_PASS: 'pw', SYNOLOGY_PATH: '/docker/munni-nas/published' } });
  assert.deepEqual(ensureSecrets(prodStack()).waitingForShared, ['VAULT_ADMIN_EMAIL', 'VAULT_MASTER_PASSWORD']);

  gh.resetCalls();
  assert.deepEqual(ensureSecrets(sharedStack()).minted, []);
  assert.deepEqual(gh.secrets('nas-shared'), shared);
  assert.ok(gh.calls().every((c) => c[0] === 'api' && c[2] !== 'DELETE'), 'reads and environment PUTs only');
});

test('ensureSecrets: an environment that lacks a mirrored platform value gets the SAME value the shared stack runs with when the job carries it (never a re-mint); an unknown value is minted afresh for every environment; --rotate re-mints on demand', () => {
  const before = gh.secrets('nas-shared');
  gh.forget('nas-staging', 'GLITCHTIP_API_TOKEN');
  process.env.GLITCHTIP_API_TOKEN = before.GLITCHTIP_API_TOKEN;
  try {
    const healed = ensureSecrets(sharedStack());
    assert.deepEqual(healed.minted, [], 'nothing re-minted — the running GlitchTip keeps its token');
    assert.deepEqual(healed.mirrored, ['GLITCHTIP_API_TOKEN']);
    assert.equal(gh.secrets('nas-staging').GLITCHTIP_API_TOKEN, before.GLITCHTIP_API_TOKEN, 'the environment added later gets the value in use');
    assert.deepEqual(gh.secrets('nas-shared'), before, 'the shared environment is untouched');
  } finally {
    delete process.env.GLITCHTIP_API_TOKEN;
  }
  gh.forget('nas-staging', 'GLITCHTIP_API_TOKEN');
  const reminted = ensureSecrets(sharedStack());
  assert.deepEqual(reminted.minted, ['GLITCHTIP_API_TOKEN'], 'without the value at hand a fresh mint is the only way — it reaches every environment');
  const after = gh.secrets('nas-shared');
  assert.notEqual(after.GLITCHTIP_API_TOKEN, before.GLITCHTIP_API_TOKEN);
  for (const env of ['nas-shared', 'nas-prod', 'nas-staging']) assert.equal(gh.secrets(env).GLITCHTIP_API_TOKEN, after.GLITCHTIP_API_TOKEN);
  assert.equal(after.PGADMIN_PASSWORD, before.PGADMIN_PASSWORD, 'the others stay');
  assert.equal(gh.secrets('nas-prod').PGADMIN_PASSWORD, undefined, 'a sharedOnly value never reaches an environment');

  const rotated = ensureSecrets(sharedStack(), { rotate: ['GLITCHTIP_API_TOKEN'] });
  assert.deepEqual(rotated.minted, ['GLITCHTIP_API_TOKEN']);
  const token = gh.secrets('nas-shared').GLITCHTIP_API_TOKEN;
  assert.notEqual(token, before.GLITCHTIP_API_TOKEN);
  assert.match(token, /^[0-9a-f]{40}$/);
  assert.equal(gh.secrets('nas-prod').GLITCHTIP_API_TOKEN, token, 'the rotated value reaches the environments too');

  const prodBefore = gh.secrets('nas-prod');
  const vapid = ensureSecrets(prodStack(), { rotate: ['PUSH_VAPID_PUBLIC_KEY'] });
  assert.deepEqual(vapid.minted, ['PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_PRIVATE_KEY'], 'VAPID rotates as a pair');
  const prodAfter = gh.secrets('nas-prod');
  assert.notEqual(prodAfter.PUSH_VAPID_PUBLIC_KEY, prodBefore.PUSH_VAPID_PUBLIC_KEY);
  assert.notEqual(prodAfter.PUSH_VAPID_PRIVATE_KEY, prodBefore.PUSH_VAPID_PRIVATE_KEY);
  assert.equal(prodAfter.LOGTO_INFRA_M2M_ID, prodBefore.LOGTO_INFRA_M2M_ID);
  const m2m = ensureSecrets(prodStack(), { rotate: ['LOGTO_INFRA_M2M_ID'] });
  assert.deepEqual(m2m.minted, ['LOGTO_INFRA_M2M_ID']);
  assert.notEqual(gh.secrets('nas-prod').LOGTO_INFRA_M2M_ID, prodBefore.LOGTO_INFRA_M2M_ID);
});

test('verifySecrets: names what the manifest requires and is not there, and what is there without a manifest entry', () => {
  const prod = prodStack();
  const v = verifySecrets(prod);
  assert.deepEqual([...v.missing].sort(), required([...entriesFor(prod), ...mirroredEntries(prod)]).filter((n) => !(n in gh.secrets('nas-prod'))));
  assert.ok(v.missing.includes('GOCARDLESS_SECRET_ID') && v.missing.includes('VAULT_ADMIN_EMAIL'));
  assert.deepEqual(v.unmanaged, []);
  // one Apple membership: the App Store Connect tile's Team ID satisfies the sign-in tile's (the prod verify went red on it)
  assert.ok(v.missing.includes('LOGTO_APPLE_TEAM_ID') && v.missing.includes('APPLE_TEAM_ID'), 'nothing of Apple stored yet');
  gh.seed('nas-prod', { secrets: { APPLE_TEAM_ID: 'TEAM123456', APPLE_DEV_CERT_SERIAL: '1A2B3C' } });
  const oneTeam = verifySecrets(prod);
  assert.ok(!oneTeam.missing.includes('LOGTO_APPLE_TEAM_ID') && !oneTeam.missing.includes('APPLE_TEAM_ID'), 'the ios tile\'s Team ID stands in for the sign-in tile\'s');
  assert.deepEqual(oneTeam.unmanaged, [], 'the serial has its manifest entry');
  assert.ok(!ensureSecrets(prod).missingOperator.includes('LOGTO_APPLE_TEAM_ID'), 'the apply agrees with the verify');
  gh.seed('nas-prod', { secrets: Object.fromEntries(oneTeam.missing.map((n) => [n, `value-of-${n}`])) });
  gh.seed('nas-prod', { secrets: { NAS_LEGACY_THING: 'old' } });
  const filled = verifySecrets(prod);
  assert.deepEqual(filled.missing, []);
  assert.deepEqual(filled.unmanaged, ['NAS_LEGACY_THING']);
});

test('platform writes reach every environment of the platform; environments can be created, listed and deleted', () => {
  const prod = prodStack();
  assert.deepEqual(platformEnvironments(prod), ['nas-shared', 'nas-prod', 'nas-staging']);
  assert.deepEqual(platformEnvironments(sharedStack()), ['nas-shared', 'nas-prod', 'nas-staging']);
  setPlatformSecret(prod, 'CONTROL_LOGTO_APP_ID', 'ctl-app');
  setPlatformVariable(prod, 'VITE_LOGTO_APP_ID_CONTROL', 'ctl-app');
  for (const env of ['nas-shared', 'nas-prod', 'nas-staging']) {
    assert.equal(gh.secrets(env).CONTROL_LOGTO_APP_ID, 'ctl-app');
    assert.deepEqual(existingEnvVariables(env), { VITE_LOGTO_APP_ID_CONTROL: 'ctl-app' });
  }
  assert.ok(existingEnvSecrets('nas-shared').has('GLITCHTIP_API_TOKEN'));
  ensureEnvironment('nas-qa');
  assert.deepEqual(existingEnvSecrets('nas-qa'), new Set());
  assert.equal(deleteEnvironment('nas-qa'), true);
  assert.equal(deleteEnvironment('nas-qa'), false, 'already gone');
  assert.throws(() => existingEnvSecrets('nas-qa'), /404/);
});
