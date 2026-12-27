import { execFileSync } from 'node:child_process';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platformEnvStacks } from './stack.mjs';

export const MANIFEST = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'secrets.manifest.json'), 'utf8'),
);

const b64url = (buf) => buf.toString('base64url');

export const STANDING_CODES = ['CONNECTOR_FLEET_CODE', 'CONNECTOR_PRIVATE_CODE'];

/** RFC 8292 VAPID pair: raw P-256 public point (65B) + private scalar, base64url */
export function vapidPair() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { publicKey: b64url(pub), privateKey: jwk.d };
}

export const BACKUP_PAIR = ['BACKUP_KEY', 'BACKUP_CERT'];

/** a stack's backup pair: the private key as PEM and a self-signed certificate (CMS encrypts to a certificate) as one line of base64 */
export function backupPair(stack, run = execFileSync) {
  const dir = mkdtempSync(join(tmpdir(), 'munni-backup-pair-'));
  try {
    const key = join(dir, 'key.pem');
    const cert = join(dir, 'cert.pem');
    // MSYS_NO_PATHCONV: Git Bash would rewrite the subject into a path
    run('openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '36500', '-subj', `/CN=munni backup ${stack}`, '-keyout', key, '-out', cert], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
    const pem = readFileSync(cert, 'utf8');
    return { key: readFileSync(key, 'utf8'), cert: pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
}

export function generateValue(name) {
  if (name.startsWith('PUSH_VAPID_')) throw new Error('VAPID keys are generated as a pair — handled by ensureSecrets');
  if (BACKUP_PAIR.includes(name)) throw new Error('the backup key and its certificate are generated as a pair — handled by ensureSecrets');
  // Logto machine credentials: an application id is 21 characters (Logto's column), a secret up to 64
  if (/^LOGTO_[A-Z]+_M2M_ID$/.test(name)) return `${name.includes('ADMIN') ? 'admin' : 'infra'}${randomBytes(8).toString('hex')}`;
  if (/^LOGTO_[A-Z]+_M2M_SECRET$/.test(name)) return randomBytes(24).toString('hex');
  // GlitchTip API tokens are 40 hex characters (its own generator's shape)
  if (name === 'GLITCHTIP_API_TOKEN') return randomBytes(20).toString('hex');
  // the connector's seal key and enrollment HMAC are read with Convert.FromBase64String: standard base64, 32 bytes
  if (name === 'CONNECTOR_SEAL_KEY_K1' || name === 'CONNECTOR_ENROLLMENT_HMAC') return randomBytes(32).toString('base64');
  // a standing code stays valid for years and nobody types it, so it gets 256 bits instead of the hand-typed one-time
  // code's 40; the control plane takes any string, the prefix only tells a reader what it is
  if (STANDING_CODES.includes(name)) return `AGNT-${randomBytes(32).toString('hex')}`;
  return b64url(randomBytes(32));
}

/** the standing codes as vault items: GitHub never hands a secret back, so the vault is where an operator reads one */
export function standingCodeItems(values) {
  return STANDING_CODES.filter((name) => values[name]).map((name) => ({
    name,
    password: values[name],
    notes: MANIFEST.secrets.find((s) => s.name === name)?.rotation ?? '',
  }));
}

/** the backup key as a vault note: GitHub never hands a secret back, and opening a night by hand needs the key */
export function backupKeyItem(stack, key) {
  return {
    name: `Backup key (${stack})`,
    kind: 'note',
    notes: `Opens the nightly backups of ${stack}, the .cms files in its backup folder:\n  openssl cms -decrypt -binary -inform DER -inkey key.pem -in FILE.cms -out FILE\nThe Restore workflow uses the same key from GitHub. This vault runs on the machine the backups are made on, so a copy of this note elsewhere is what a lost machine leaves you.\n\n${key}`,
  };
}

export function featureOn(stack, feature) {
  if (!feature) return true;
  const f = stack.features ?? {};
  switch (feature) {
    case 'gocardless':
    case 'enablebanking':
      return (f.banking ?? []).includes(feature);
    case 'google':
    case 'apple':
      return (f.signin ?? []).includes(feature);
    case 'email':
      return true; // optional anyway: mails or the web UI
    default:
      return Boolean(f[feature]);
  }
}

export const platformEntries = (platform) => MANIFEST.secrets.filter((s) => s.scope !== 'wizard' && (!s.platforms || s.platforms.includes(platform)));

// the shared stack owns the platform-scoped entries (+ its POSTGRES_PASSWORD);
// an environment the env-scoped ones its features need (+ its own postgres)
export function entriesFor(stack) {
  return platformEntries(stack.platform).filter((s) => {
    if (s.scope === 'stack') return true;
    if (s.scope === 'platform') return stack.role === 'shared';
    if (s.scope === 'env') return stack.role === 'env' && featureOn(stack, s.feature);
    return false;
  });
}

/** platform-scoped entries an ENVIRONMENT stack must also see (mirrored into its GitHub environment) — a sharedOnly value (GlitchTip's own keys, pgAdmin's login) stays with the shared stack */
export const mirroredEntries = (stack) => (stack.role === 'env' ? platformEntries(stack.platform).filter((s) => s.scope === 'platform' && !s.sharedOnly) : []);

/** is a manifest entry satisfied by what is present? one that names a `fallback` (LOGTO_APPLE_TEAM_ID ← APPLE_TEAM_ID: one Apple membership) is, when the fallback is */
export const satisfiedBy = (entry, has) => has(entry.name) || Boolean(entry.fallback && has(entry.fallback));

export function foldFallbacks(target, source = target) {
  for (const entry of MANIFEST.secrets) {
    if (!entry.fallback || target[entry.name]) continue;
    const value = source[entry.fallback] || target[entry.fallback];
    if (value) target[entry.name] = value;
  }
  return target;
}

export function ensureEnvironment(env) {
  gh(['api', '-X', 'PUT', `repos/{owner}/{repo}/environments/${encodeURIComponent(env)}`]);
}

export function deleteEnvironment(env) {
  try {
    gh(['api', '-X', 'DELETE', `repos/{owner}/{repo}/environments/${encodeURIComponent(env)}`]);
    return true;
  } catch (e) {
    if (/404|Not Found/.test(String(e.stderr ?? e.message))) return false;
    throw e;
  }
}

export function existingEnvSecrets(env) {
  const out = gh(['api', `repos/{owner}/{repo}/environments/${encodeURIComponent(env)}/secrets`, '--paginate', '-q', '.secrets[].name']);
  return new Set(out.split(/\s+/).filter(Boolean));
}

export function existingEnvVariables(env) {
  const out = gh(['api', `repos/{owner}/{repo}/environments/${encodeURIComponent(env)}/variables?per_page=100`, '--paginate', '-q', '.variables[] | "\\(.name)=\\(.value)"']);
  return Object.fromEntries(out.split('\n').filter(Boolean).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
}

export function setEnvSecret(env, name, value) {
  // gh reads the value from stdin when --body is absent: it stays off the process list
  gh(['secret', 'set', name, '--env', env], value);
}

export function setEnvVariable(env, name, value) {
  gh(['variable', 'set', name, '--env', env, '--body', value]);
}

export function platformEnvironments(stack) {
  return [...new Set([stack.sharedStack.replace(/^munni-/, ''), ...platformEnvStacks(stack.platform).map((s) => s.githubEnvironment)])];
}

export function setPlatformSecret(stack, name, value) {
  for (const env of platformEnvironments(stack)) {
    ensureEnvironment(env);
    setEnvSecret(env, name, value);
  }
}

export function setPlatformVariable(stack, name, value) {
  for (const env of platformEnvironments(stack)) {
    ensureEnvironment(env);
    setEnvVariable(env, name, value);
  }
}

// mints missing generated secrets (platform-scoped ones from the shared stack, mirrored into every environment)
// `rotate` re-mints named ones
export function ensureSecrets(stack, { rotate = [], mintBackupPair = backupPair } = {}) {
  const env = stack.githubEnvironment;
  ensureEnvironment(env);
  const present = existingEnvSecrets(env);
  const minted = [];
  // the minted values themselves, by name — the same run files them in the platform's vault; GitHub never hands a secret back
  const values = {};
  const mirrored = [];
  const missingOperator = [];
  const waitingForShared = [];
  const setOwn = (name, value) => {
    const entry = MANIFEST.secrets.find((s) => s.name === name);
    // a platform value reaches every environment of the platform — a sharedOnly one stays in the shared stack's own environment
    return entry?.scope === 'platform' && !entry.sharedOnly ? setPlatformSecret(stack, name, value) : setEnvSecret(env, name, value);
  };

  if (stack.role === 'env') {
    const vapidNeeded = rotate.includes('PUSH_VAPID_PUBLIC_KEY') || !present.has('PUSH_VAPID_PUBLIC_KEY') || !present.has('PUSH_VAPID_PRIVATE_KEY');
    if (vapidNeeded) {
      const pair = vapidPair();
      setEnvSecret(env, 'PUSH_VAPID_PUBLIC_KEY', pair.publicKey);
      setEnvSecret(env, 'PUSH_VAPID_PRIVATE_KEY', pair.privateKey);
      minted.push('PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_PRIVATE_KEY');
    }
    for (const entry of mirroredEntries(stack)) {
      if (!entry.optional && entry.owner !== 'module' && !present.has(entry.name)) waitingForShared.push(entry.name);
    }
  }
  if (entriesFor(stack).some((e) => e.name === 'BACKUP_KEY')) {
    // one without the other opens nothing: both are minted whenever either is asked for or missing
    if (BACKUP_PAIR.some((n) => rotate.includes(n) || !present.has(n))) {
      const pair = mintBackupPair(stack.stack);
      setEnvSecret(env, 'BACKUP_KEY', pair.key);
      setEnvSecret(env, 'BACKUP_CERT', pair.cert);
      minted.push(...BACKUP_PAIR);
      values.BACKUP_KEY = pair.key;
      values.BACKUP_CERT = pair.cert;
    }
  }
  for (const entry of entriesFor(stack)) {
    if (entry.name.startsWith('PUSH_VAPID_') || BACKUP_PAIR.includes(entry.name)) continue;
    // a platform-scoped generated value must also reach every environment of the platform — unless it is the shared stack's alone
    const envsLacking = entry.owner === 'generated' && entry.scope === 'platform' && !entry.sharedOnly
      ? platformEnvStacks(stack.platform).map((s) => s.githubEnvironment).filter((e) => { ensureEnvironment(e); return !existingEnvSecrets(e).has(entry.name); })
      : [];
    const have = present.has(entry.name) && !rotate.includes(entry.name);
    if (have && !envsLacking.length) continue;
    if (entry.owner === 'generated') {
      // an environment added later gets the value the shared stack already runs with — the job carries it — never a re-mint that would strand the running services
      const known = have ? process.env[entry.name] : '';
      if (known) {
        for (const e of envsLacking) setEnvSecret(e, entry.name, known);
        mirrored.push(entry.name);
      } else {
        const value = generateValue(entry.name);
        setOwn(entry.name, value);
        minted.push(entry.name);
        values[entry.name] = value;
      }
    } else if (entry.owner === 'operator' && !entry.optional && !satisfiedBy(entry, (n) => present.has(n))) {
      missingOperator.push(entry.name);
    }
    // module-owned: written back later — never minted
  }
  return { minted, mirrored, missingOperator, waitingForShared, values };
}

export function verifySecrets(stack) {
  const present = existingEnvSecrets(stack.githubEnvironment);
  const expected = [...entriesFor(stack), ...mirroredEntries(stack)];
  const missing = expected.filter((s) => !s.optional && s.owner !== 'module' && !satisfiedBy(s, (n) => present.has(n))).map((s) => s.name);
  const unmanaged = [...present].filter((name) => !MANIFEST.secrets.some((s) => s.name === name));
  return { missing, unmanaged };
}
