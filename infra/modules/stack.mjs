import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAgents } from './agents.mjs';

// every platform runs ONE shared stack and N environment stacks; names, hosts and ports derive from <platform, env, slot>

// MUNNI_PLATFORMS_DIR / MUNNI_RENDER_DIR: test overrides so specs never touch the real tree
const HERE = dirname(fileURLToPath(import.meta.url));
export const PLATFORMS_DIR = () => process.env.MUNNI_PLATFORMS_DIR ?? join(HERE, '..', 'platforms');
const RENDER_DIR = () => process.env.MUNNI_RENDER_DIR ?? join(HERE, '..', 'rendered');

export const PLATFORM_IDS = ['lcl', 'nas', 'rpi'];
export const PLATFORM_LABELS = { lcl: 'This computer', nas: 'Synology NAS', rpi: 'Raspberry Pi' };
export const RESERVED_ENV_NAMES = new Set(['shared', 'platform', 'all']);
/** 2-12 lowercase letters/digits, starting with a letter (hostnames, compose project names, GitHub environments) */
export const ENV_NAME_RE = /^[a-z][a-z0-9]{1,11}$/;
export const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
/** the branch a stack's runs check out (#416): the platform's choice, else its image channel decides — latest = master releases, dev = the dev branch */
export const branchFor = (platformBranch, channel) => platformBranch || (channel === 'latest' ? 'master' : channel);

/** environment ports come from the SLOT — stable across deletions; the connector control plane (#367) sits past the shared stack's fixed 8383-8386 */
export const PORT_SLOT = { web: 8380, admin: 8381, api: 8382, connector: 8387, lab: 8388, logto: 3201, logtoAdmin: 3202 };
export const SHARED_PORTS = { glitchtip: 8383, vault: 8384, control: 8385, pgadmin: 8386 };
export const envPorts = (slot) => Object.fromEntries(Object.entries(PORT_SLOT).map(([k, base]) => [k, base + 100 * slot]));

export const stackName = (platform, env = null) => `munni-${platform}-${env ?? 'shared'}`;
export function parseStackName(name) {
  const m = /^munni-([a-z]{2,5})-([a-z0-9]{2,12})$/.exec(String(name ?? ''));
  if (!m) return null;
  return { platform: m[1], env: m[2] === 'shared' ? null : m[2] };
}

/** LAN mode (lcl only): infra/rendered/lan-host holds the machine's LAN address */
export function lanHost() {
  const file = join(RENDER_DIR(), 'lan-host');
  if (!existsSync(file)) return null;
  const host = readFileSync(file, 'utf8').trim();
  return /^[0-9a-zA-Z.-]+$/.test(host) ? host : null;
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };

const platformFile = (id) => join(PLATFORMS_DIR(), id, 'platform.json');
const envsDir = (id) => join(PLATFORMS_DIR(), id, 'envs');
const envFile = (id, env) => join(envsDir(id), `${env}.json`);

export function listPlatforms() {
  const dir = PLATFORMS_DIR();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((id) => existsSync(platformFile(id)))
    .map((id) => loadPlatform(id));
}

export function loadPlatform(id) {
  const file = platformFile(id);
  if (!existsSync(file)) throw new Error(`unknown platform "${id}" — no ${file}`);
  return normalizePlatform(id, readJson(file), file);
}

/** the platform config as every reader sees it — exported so a copy read from git (the applied side of a pending verdict) compares like for like */
export function normalizePlatform(id, cfg, file = null) {
  if (cfg.platform !== id) throw new Error(`${file ?? `platform ${id}`} declares platform "${cfg.platform}" — must match its folder`);
  return {
    label: PLATFORM_LABELS[id] ?? id,
    registry: 'ghcr.io/okkes',
    sharedChannel: 'latest',
    // the pooled agents' egress is a CLAIM the control planes believe (a home line is residential, a rack is not)
    // the branch every run of this platform checks out (#416); empty = by each stack's image channel
    branch: null,
    ...cfg,
    agentEgress: { country: 'NL', kind: 'residential', ...(cfg.agentEgress ?? {}) },
    backup: backupPlan(cfg.backup, file ?? `platform ${id}`),
    delivery: cfg.delivery ?? (id === 'lcl' ? 'docker' : id === 'nas' ? 'synology' : 'ssh'),
    branch: validBranch(cfg.branch, file ?? `platform ${id}`),
    file,
  };
}

/** where the nightly backups go (a path below a shared folder that exists), from which hour, and how many days stay */
export const BACKUP_DEFAULTS = { folder: '/backups/munni', hour: 3, keep: 7 };
function backupPlan(value, where) {
  const plan = { ...BACKUP_DEFAULTS, ...(value ?? {}) };
  // the three land in a file a root script reads: nothing but a plain path and two small numbers
  if (typeof plan.folder !== 'string' || !/^\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(plan.folder) || plan.folder.includes('..')) throw new Error(`${where}: backup.folder "${plan.folder}" is not a path below a shared folder (like /backups/munni)`);
  if (!Number.isInteger(plan.hour) || plan.hour < 0 || plan.hour > 23) throw new Error(`${where}: backup.hour "${plan.hour}" is not an hour (0-23)`);
  if (!Number.isInteger(plan.keep) || plan.keep < 1 || plan.keep > 365) throw new Error(`${where}: backup.keep "${plan.keep}" is not a number of days (1-365)`);
  return plan;
}

const wholeNumber = (value) => (Number.isInteger(value) ? value : /^\d{1,3}$/.test(String(value ?? '').trim()) ? Number(String(value).trim()) : Number.NaN);
/** the hour and the days a person may change, checked the way the platform file is read; the folder is not moved this way */
export function backupChange(current, { hour, keep } = {}) {
  const next = { ...current };
  if (hour !== undefined) next.hour = wholeNumber(hour);
  if (keep !== undefined) next.keep = wholeNumber(keep);
  return backupPlan(next, 'backup settings');
}

/** the line the poller leaves about its own clock (`<epoch> <+hhmm> <zone>`): the clock a night's hour is read on */
export const NAS_CLOCK_FILE = 'clock.txt';
export function parseNasClock(raw) {
  const m = /^(\d{9,11}) ([+-])(\d{2})(\d{2}) ([A-Za-z0-9+-]{1,10})$/.exec(String(raw ?? '').split('\n')[0].trim());
  return m ? { at: Number(m[1]), offset: `${m[2]}${m[3]}:${m[4]}`, zone: m[5] } : null;
}
/** "CET, UTC+01:00"; a clock that names its zone only by its offset says the offset once */
export const nasClockWords = (clock) => (clock ? `${/^[+-]?\d+$/.test(clock.zone) ? '' : `${clock.zone}, `}UTC${clock.offset}` : null);

/** the plan as a person reads it: the hour is a time of the night, and a bare "3" was taken for "every three hours" (#860) */
export const backupWords = (plan) =>
  `Backups: every stack once a night, from ${String(plan.hour).padStart(2, '0')}:00 on the NAS's clock; ${plan.keep === 1 ? 'only the last day is' : `the last ${plan.keep} days are`} kept, under ${plan.folder} on the NAS.`;

function validBranch(value, where) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !BRANCH_RE.test(value)) throw new Error(`${where}: branch "${value}" is not a branch name`);
  return value;
}

export function savePlatform(cfg) {
  const { file: _f, ...rest } = cfg;
  writeJson(platformFile(cfg.platform), rest);
  return loadPlatform(cfg.platform);
}

export function platformEnvs(id) {
  const dir = envsDir(id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => normalizeEnv(id, readJson(join(dir, f)), f.replace(/\.json$/, '')))
    .sort((a, b) => a.slot - b.slot);
}

export function normalizeEnv(platform, raw, fromFile) {
  const env = raw.env ?? fromFile;
  if (!ENV_NAME_RE.test(env) || RESERVED_ENV_NAMES.has(env)) throw new Error(`environment name "${env}" is invalid (2-12 lowercase letters/digits, not ${[...RESERVED_ENV_NAMES].join('/')})`);
  if (!Number.isInteger(raw.slot) || raw.slot < 0) throw new Error(`environment "${env}" on ${platform} has no integer slot`);
  // inviteOnly: the environment's Logto admits new accounts through the admin portal's invitation alone;
  // a Bootstrap applies it
  const features = { android: false, ios: false, push: false, logos: false, imageSearch: false, receiptAi: false, telemetry: true, pgadmin: true, connectors: false, inviteOnly: false, banking: [], signin: [], ...(raw.features ?? {}) };
  const agents = normalizeAgents(raw.agents);
  const appChannel = raw.appChannel ?? (env === 'prod' ? 'production' : 'staging');
  return {
    env,
    slot: raw.slot,
    channel: raw.channel === 'dev' ? 'dev' : 'latest',
    appChannel,
    label: raw.label ?? `munni ${env}-${platform}`,
    features,
    agents,
    // tracing: the share of traces web, api, connector and agents send to GlitchTip
    // a fifth on production, all on staging, 0 = errors only; applied by a Deploy
    tracing: normalizeTracing(raw.tracing, env, appChannel),
    store: {
      androidPackage: raw.store?.androidPackage ?? `app.munni.${platform}.${env}`,
      iosBundleId: raw.store?.iosBundleId ?? raw.store?.androidPackage ?? `app.munni.${platform}.${env}`,
      // the SHA-256 of the certificate Play signs the installed app with (App signing key certificate, Play Console) —
      // Android App Links verify against it; one or more, comma-separated; null until the operator pastes it
      androidCertSha256: raw.store?.androidCertSha256 ?? null,
    },
  };
}

function normalizeTracing(raw, env, appChannel) {
  const sampleRate = raw?.sampleRate ?? (appChannel === 'production' ? 0.2 : 1);
  if (typeof sampleRate !== 'number' || !Number.isFinite(sampleRate) || sampleRate < 0 || sampleRate > 1) {
    throw new Error(`environment "${env}" has a tracing.sampleRate that is not a number between 0 and 1`);
  }
  return { sampleRate };
}

export function loadEnv(platform, env) {
  const file = envFile(platform, env);
  if (!existsSync(file)) throw new Error(`unknown environment "${env}" on ${platform} — no ${file}`);
  return normalizeEnv(platform, readJson(file), env);
}

export function nextSlot(platform) {
  const used = new Set(platformEnvs(platform).map((e) => e.slot));
  let slot = 0;
  while (used.has(slot)) slot += 1;
  return slot;
}

export function saveEnv(platform, cfg) {
  const normalized = normalizeEnv(platform, cfg, cfg.env);
  writeJson(envFile(platform, normalized.env), normalized);
  return normalized;
}

export function removeEnv(platform, env) {
  const file = envFile(platform, env);
  if (existsSync(file)) rmSync(file);
}

export function listStacks() {
  return listPlatforms().flatMap((p) => [stackName(p.platform), ...platformEnvs(p.platform).map((e) => stackName(p.platform, e.env))]);
}

/** an environment's hosts; the connector control plane's only when the environment runs connectors (household agents dial it from outside) */
export const hostsFor = (platform, env = null, { connectors = false } = {}) => (env
  ? {
    web: `munni-${env}-${platform}`,
    admin: `munni-${env}-${platform}-admin`,
    api: `munni-${env}-${platform}-api`,
    lab: `munni-${env}-${platform}-lab`,
    ...(connectors ? { connector: `munni-${env}-${platform}-connector` } : {}),
    logto: `munni-${env}-${platform}-logto`,
    logtoAdmin: `munni-${env}-${platform}-logto-admin`,
  }
  : { glitchtip: `glitchtip-${platform}`, vault: `vault-${platform}`, control: `control-${platform}`, pgadmin: `pgadmin-${platform}` });

/** a stand-in domain for callers that never address a host (the workflow matrices run outside any GitHub environment) */
export const UNRESOLVED_DOMAIN = 'domain.unresolved.invalid';

/** the platform's domain: the JSON's value, with ${PLATFORM_DOMAIN} taken from the environment (a secret in the public repo) */
export function platformDomain(p, { lenient = false } = {}) {
  if (!p.domain) return null;
  if (p.domain !== '${PLATFORM_DOMAIN}') return p.domain;
  if (process.env.PLATFORM_DOMAIN) return process.env.PLATFORM_DOMAIN;
  if (lenient) return UNRESOLVED_DOMAIN;
  throw new Error(`PLATFORM_DOMAIN is not set — the ${p.platform} platform's domain is a secret the environment provides`);
}

/** `lenient`: a nas stack loads without the domain (urls carry UNRESOLVED_DOMAIN), for listings only */
export function loadStack(name, { lenient = false } = {}) {
  const parsed = parseStackName(name);
  if (!parsed) throw new Error(`"${name}" is not a stack name (munni-<platform>-<env|shared>)`);
  const p = loadPlatform(parsed.platform);
  const shared = parsed.env === null;
  const envCfg = shared ? null : loadEnv(p.platform, parsed.env);
  const local = p.delivery === 'docker';
  const lan = local ? lanHost() : null;
  const domain = local ? (lan ? `${lan.replaceAll('.', '-')}.sslip.io` : null) : platformDomain(p, { lenient });
  const ports = shared ? { ...SHARED_PORTS } : envPorts(envCfg.slot);
  const hosts = hostsFor(p.platform, parsed.env, { connectors: Boolean(envCfg?.features.connectors) });
  const host = (key) => {
    if (!hosts[key]) throw new Error(`stack ${name} has no service "${key}"`);
    return domain ? `${hosts[key]}.${domain}` : 'localhost';
  };
  const url = (key) => {
    if (domain) return `https://${host(key)}`;
    // plain localhost (no LAN mode): http on the published port, except the vault (Bitwarden refuses http)
    return `${key === 'vault' ? 'https' : 'http'}://localhost:${ports[key]}`;
  };
  const urls = Object.fromEntries(Object.keys(hosts).map((k) => [k, url(k)]));
  const controlEnvName = shared ? (p.controlEnv ?? platformEnvs(p.platform)[0]?.env ?? null) : null;
  return {
    stack: name,
    platform: p.platform,
    platformLabel: p.label,
    delivery: p.delivery,
    env: parsed.env,
    role: shared ? 'shared' : 'env',
    channel: shared ? p.sharedChannel : envCfg.channel,
    branch: branchFor(p.branch, shared ? p.sharedChannel : envCfg.channel),
    appChannel: shared ? null : envCfg.appChannel,
    slot: shared ? null : envCfg.slot,
    ports,
    hosts,
    host,
    urls,
    domain,
    lan,
    registry: p.registry,
    backup: p.backup,
    publishedPath: p.publishedPath ?? null,
    sharedStack: stackName(p.platform),
    controlApi: controlEnvName ? stackName(p.platform, controlEnvName) : null,
    githubEnvironment: `${p.platform}-${parsed.env ?? 'shared'}`,
    features: shared ? { telemetry: true } : envCfg.features,
    agents: shared ? null : { ...envCfg.agents, egress: p.agentEgress },
    tracing: shared ? null : envCfg.tracing,
    store: shared ? null : envCfg.store,
    label: shared ? `munni shared (${p.label})` : envCfg.label,
    native: shared ? null : {
      appId: envCfg.store.androidPackage,
      iosAppId: envCfg.store.iosBundleId,
      label: envCfg.label,
      scheme: `munni-${parsed.env}-${p.platform}`,
    },
    file: shared ? p.file : envFile(p.platform, parsed.env),
  };
}

export function sharedOf(stack) {
  return stack.role === 'shared' ? stack : loadStack(stack.sharedStack);
}

export const platformEnvStacks = (platform) => platformEnvs(platform).map((e) => loadStack(stackName(platform, e.env)));

// names and the page worth opening per host key of hostsFor; a key missing here still shows, under its own name
const SERVICE_INFO = {
  web: { name: 'munni app', what: 'the app people use' },
  admin: { name: 'Admin portal', what: 'users, invitations, bank connections' },
  lab: { name: 'Lab', what: 'the connector workbench: parties, agents, the test bench' },
  // no link to the API reference: the api serves it only in Development, and every environment here runs as Production
  api: { name: 'API', what: 'the sync API — its health', path: '/health' },
  connector: { name: 'Connector control plane', what: 'where household agents dial in — its health', path: '/v1/health' },
  logto: { name: 'Logto', what: 'the sign-in endpoint — its OpenID configuration', path: '/oidc/.well-known/openid-configuration' },
  logtoAdmin: { name: 'Logto console', what: 'the sign-in admin console' },
  glitchtip: { name: 'GlitchTip', what: 'crash reports and performance of every environment' },
  vault: { name: 'Vault', what: 'every generated password (Vaultwarden)' },
  control: { name: 'Control cockpit', what: 'every environment at a glance: the health of its services, parties, bank consents' },
  pgadmin: { name: 'pgAdmin', what: 'one console over every database of the platform' },
};

export function stackServices(stack) {
  return Object.entries(stack.urls).map(([key, base]) => {
    const info = SERVICE_INFO[key] ?? { name: key, what: '' };
    return { key, name: info.name, what: info.what, url: `${base}${info.path ?? ''}` };
  });
}

const AUTONOMY_FILE = () => join(RENDER_DIR(), 'local-autonomy.json');
export const AUTONOMY_DEFAULTS = Object.freeze({ enabled: false, intervalMinutes: 10, lastCheckAt: null, lastResult: null });

export function loadAutonomy() {
  const file = AUTONOMY_FILE();
  if (!existsSync(file)) return { ...AUTONOMY_DEFAULTS };
  try {
    return { ...AUTONOMY_DEFAULTS, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {
    return { ...AUTONOMY_DEFAULTS };
  }
}

export function saveAutonomy(state) {
  const next = { ...AUTONOMY_DEFAULTS, ...state };
  mkdirSync(dirname(AUTONOMY_FILE()), { recursive: true });
  writeFileSync(AUTONOMY_FILE(), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
