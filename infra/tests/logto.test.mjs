import test from 'node:test';
import assert from 'node:assert/strict';
import { scratchPlatforms, fakeGh, DOMAIN } from './fixture.mjs';

const fx = scratchPlatforms();
const {
  appDefinitions, applyApps, ensureAdminRole, listUsers, setAdmin, applySocialConnectors, applyBranding, applySignUpPolicy, applyTokenClaims, applyTwoStep, applyLockout, ensureManagementAccess, claimConsole, logtoAnswers, removeApps, writeBack, writeBackConnector, MACHINE_SECRET_NAME, TOKEN_CLAIMS_SCRIPT, MFA_FACTORS, SENTINEL_POLICY,
  ADMIN_RESOURCE, ADMIN_SCOPE, ADMIN_ROLE, MANAGEMENT_ROLE,
} = await import('../modules/logto.mjs');
const { loadStack } = await import('../modules/stack.mjs');
test.after(() => fx.cleanup());

const creds = { m2mId: 'infra1', m2mSecret: 's' };
const ok = (body = {}) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const gone = () => ({ ok: true, status: 204, json: async () => null, text: async () => '' });

function fakeLogto({ users = [], apps = [], roles = [], resources = [], signInExp = { signInMode: 'SignInAndRegister', signUp: { identifiers: ['username'], password: true, verify: false }, signIn: { methods: [{ identifier: 'username', password: true, verificationCode: false, isPasswordPrimary: true }] }, socialSignIn: {} } } = {}) {
  const state = { apps, resources, scopes: {}, roles, roleScopes: {}, roleUsers: {}, roleApps: {}, users, tokens: [], secrets: {}, signInExp, jwt: {}, accountCenter: { enabled: false, fields: {} } };
  let n = 0;
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url);
    const method = init.method ?? 'GET';
    // Logto answers one page per call (page from 1, page_size 20 unless asked)
    const paged = (rows) => { const size = Number(searchParams.get('page_size') ?? 20); const page = Number(searchParams.get('page') ?? 1); return rows.slice((page - 1) * size, page * size); };
    const body = init.body && String(init.body).startsWith('{') ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (pathname === '/oidc/token') { state.tokens.push({ auth: init.headers.authorization, form: Object.fromEntries(new URLSearchParams(String(init.body))) }); return ok({ access_token: 't' }); }
    let m;
    // Logto's application endpoints carry no secret; a new app gets its "Default secret" in the secrets table, the module adds its own
    if (pathname === '/api/applications') { if (method === 'GET') return ok(state.apps); const app = { id: `app${++n}`, ...body }; state.apps.push(app); state.secrets[app.id] = [{ applicationId: app.id, name: 'Default secret', value: `default${n}`, createdAt: 1, expiresAt: null }]; return ok(app); }
    if ((m = /^\/api\/applications\/([^/]+)\/secrets$/.exec(pathname))) {
      state.secrets[m[1]] ??= [];
      if (method === 'GET') return ok(state.secrets[m[1]]);
      if (state.secrets[m[1]].some((s) => s.name === body.name)) return { ok: false, status: 422, json: async () => ({}), text: async () => '{"code":"application.secret_name_exists"}' };
      const s = { applicationId: m[1], name: body.name, value: `value${++n}`, createdAt: 1, expiresAt: null }; state.secrets[m[1]].push(s); return { ...ok(s), status: 201 };
    }
    if ((m = /^\/api\/applications\/([^/]+)$/.exec(pathname))) {
      const i = state.apps.findIndex((a) => a.id === m[1]);
      if (method === 'DELETE') { state.apps.splice(i, 1); return gone(); }
      state.apps[i] = { ...state.apps[i], ...body }; return ok(state.apps[i]);
    }
    if (pathname === '/api/resources') { if (method === 'GET') return ok(state.resources); const r = { id: `res${++n}`, ...body }; state.resources.push(r); return ok(r); }
    if ((m = /^\/api\/resources\/([^/]+)$/.exec(pathname)) && method === 'DELETE') { state.resources = state.resources.filter((r) => r.id !== m[1]); return gone(); }
    if ((m = /^\/api\/resources\/([^/]+)\/scopes$/.exec(pathname))) {
      state.scopes[m[1]] ??= [];
      if (method === 'GET') return ok(state.scopes[m[1]]);
      const s = { id: `scope${++n}`, resourceId: m[1], ...body }; state.scopes[m[1]].push(s); return ok(s);
    }
    if (pathname === '/api/roles') { if (method === 'GET') return ok(state.roles); const r = { id: `role${++n}`, name: body.name, type: body.type }; state.roles.push(r); state.roleScopes[r.id] = [...(body.scopeIds ?? [])]; return ok(r); }
    if ((m = /^\/api\/roles\/([^/]+)\/scopes$/.exec(pathname))) {
      state.roleScopes[m[1]] ??= [];
      if (method === 'GET') return ok(state.roleScopes[m[1]].map((id) => ({ id })));
      state.roleScopes[m[1]].push(...body.scopeIds); return ok({});
    }
    if ((m = /^\/api\/roles\/([^/]+)\/users$/.exec(pathname))) {
      state.roleUsers[m[1]] ??= [];
      if (method === 'GET') return ok(paged(state.roleUsers[m[1]].map((id) => ({ id }))));
      state.roleUsers[m[1]].push(...body.userIds); return ok({});
    }
    if ((m = /^\/api\/roles\/([^/]+)\/users\/([^/]+)$/.exec(pathname)) && method === 'DELETE') { state.roleUsers[m[1]] = (state.roleUsers[m[1]] ?? []).filter((id) => id !== m[2]); return gone(); }
    if ((m = /^\/api\/roles\/([^/]+)\/applications$/.exec(pathname))) {
      state.roleApps[m[1]] ??= [];
      if (method === 'GET') return ok(state.roleApps[m[1]].map((id) => ({ id })));
      state.roleApps[m[1]].push(...body.applicationIds); return { ok: true, status: 201, json: async () => ({}), text: async () => 'Created' };
    }
    // the sign-in experience: one row, a PATCH replaces the keys it carries (as Logto does)
    if (pathname === '/api/sign-in-exp') { if (method === 'PATCH') state.signInExp = { ...state.signInExp, ...body }; return ok(state.signInExp); }
    // the account page's settings: a PATCH replaces the keys it carries
    if (pathname === '/api/account-center') { if (method === 'PATCH') state.accountCenter = { ...state.accountCenter, ...body }; return ok(state.accountCenter); }
    if (pathname === '/api/users') return ok(paged(state.users));
    // Logto keeps one customizer per token type under its config key; the list is the only read that never answers 404
    if (pathname === '/api/configs/jwt-customizer') return ok(Object.entries(state.jwt).map(([key, value]) => ({ key, value })));
    if (pathname === '/api/configs/jwt-customizer/access-token' && method === 'PUT') { state.jwt['jwt.accessToken'] = body; return { ...ok(body), status: 201 }; }
    return { ok: false, status: 404, json: async () => ({}), text: async () => `unhandled ${method} ${pathname}` };
  };
  return { state, calls, fetchImpl, writes: () => calls.filter((c) => c.method !== 'GET' && !c.url.endsWith('/oidc/token')).length };
}

test('appDefinitions: web/admin SPAs, the native shell, the api\'s m2m app — and the control cockpit only for the environment that powers it; LAN mode registers the localhost twins too', () => {
  const prod = loadStack('munni-nas-prod');
  const defs = appDefinitions(prod);
  assert.deepEqual(Object.keys(defs), ['web', 'admin', 'lab', 'native', 'm2m', 'control']);
  assert.equal(defs.lab.name, 'munni-nas-prod lab');
  assert.deepEqual(defs.lab.oidcClientMetadata.redirectUris, [`https://munni-prod-nas-lab.${DOMAIN}/auth-callback`]);
  assert.deepEqual(defs.web, { name: 'munni-nas-prod web', type: 'SPA', oidcClientMetadata: { redirectUris: [`https://munni-prod-nas.${DOMAIN}/auth-callback`], postLogoutRedirectUris: [`https://munni-prod-nas.${DOMAIN}`] }, customClientMetadata: { corsAllowedOrigins: [`https://munni-prod-nas.${DOMAIN}`] } });
  assert.equal(defs.admin.name, 'munni-nas-prod admin');
  assert.deepEqual(defs.admin.oidcClientMetadata.redirectUris, [`https://munni-prod-nas-admin.${DOMAIN}/auth-callback`]);
  assert.deepEqual(defs.native, {
    name: 'munni-nas-prod native', type: 'Native',
    oidcClientMetadata: { redirectUris: ['munni-prod-nas://auth-callback'], postLogoutRedirectUris: ['munni-prod-nas://signed-out'] },
    // the phone's refresh token never rotates and lives 90 days: a rotated token the webview lost was presented again
    // and Logto's reuse detection killed the grant (prod logs 2026-10-08); the SPAs keep rotation
    customClientMetadata: { corsAllowedOrigins: ['capacitor://localhost', 'https://localhost'], rotateRefreshToken: false, refreshTokenTtlInDays: 90 },
  });
  for (const key of ['web', 'admin', 'lab', 'control']) {
    assert.equal(defs[key].customClientMetadata.rotateRefreshToken, undefined, `${key}: a browser keeps localStorage and the cross-tab lock serialises its refreshes — rotation stays`);
    assert.equal(defs[key].customClientMetadata.refreshTokenTtlInDays, undefined, `${key}: Logto's default TTL`);
  }
  assert.deepEqual(defs.m2m, { name: 'munni-nas-prod api m2m', type: 'MachineToMachine' });
  assert.deepEqual(defs.control.oidcClientMetadata.redirectUris, [`https://control-nas.${DOMAIN}/auth-callback`], 'the cockpit lives on the shared stack\'s host');
  assert.deepEqual(Object.keys(appDefinitions(loadStack('munni-nas-staging'))), ['web', 'admin', 'lab', 'native', 'm2m'], 'staging does not power the cockpit');

  assert.deepEqual(appDefinitions(loadStack('munni-lcl-prod')).web.oidcClientMetadata.redirectUris, ['http://localhost:8380/auth-callback']);
  fx.lanOn('192.168.1.50');
  try {
    const lan = appDefinitions(loadStack('munni-lcl-prod'));
    assert.deepEqual(lan.web.oidcClientMetadata.redirectUris, ['https://munni-prod-lcl.192-168-1-50.sslip.io/auth-callback', 'http://localhost:8380/auth-callback'], 'host-browser use keeps working beside the LAN name');
    assert.deepEqual(lan.web.customClientMetadata.corsAllowedOrigins, ['https://munni-prod-lcl.192-168-1-50.sslip.io', 'http://localhost:8380']);
    assert.deepEqual(lan.control.customClientMetadata.corsAllowedOrigins, ['https://control-lcl.192-168-1-50.sslip.io', 'http://localhost:8385']);
    assert.deepEqual(lan.native.oidcClientMetadata.redirectUris, ['munni-prod-lcl://auth-callback'], 'the phone returns on its scheme, whatever name the web answers on');
  } finally {
    fx.lanOff();
  }
});

test('applyApps: upsert by name — the first run creates the five apps and the API resource, the next converges the existing ones in place; the token is minted with the infra credential for the Management API', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto();
  const first = await applyApps(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.deepEqual(Object.keys(first), ['web', 'admin', 'lab', 'native', 'm2m', 'control', 'resource']);
  assert.deepEqual(logto.state.apps.map((a) => a.name), ['munni-nas-prod web', 'munni-nas-prod admin', 'munni-nas-prod lab', 'munni-nas-prod native', 'munni-nas-prod api m2m', 'munni-nas-prod control']);
  const m2m = logto.state.apps.find((a) => a.type === 'MachineToMachine');
  assert.equal(first.m2m.secret, logto.state.secrets[m2m.id].find((s) => s.name === MACHINE_SECRET_NAME).value, "the api's machine credential is the module's own application secret — the app endpoints carry none");
  assert.deepEqual(logto.state.resources, [{ id: first.resource.id, name: 'munni-nas-prod api', indicator: `https://munni-prod-nas-api.${DOMAIN}` }]);
  assert.deepEqual(logto.state.tokens[0], { auth: `Basic ${Buffer.from('infra1:s').toString('base64')}`, form: { grant_type: 'client_credentials', resource: 'https://default.logto.app/api', scope: 'all' } });
  const writesAfterFirst = logto.writes();
  const second = await applyApps(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.deepEqual(second, first, 'same ids, same resource');
  assert.equal(logto.state.apps.length, 6);
  assert.equal(logto.state.resources.length, 1);
  assert.equal(logto.writes(), writesAfterFirst + 6, 'one PATCH per app carries the current definition — nothing created twice');
  assert.equal(logto.state.secrets[m2m.id].length, 2, "Default secret + the module's own — read back, not minted again");
  assert.ok(logto.calls.filter((c) => c.method === 'PATCH').every((c) => c.body.oidcClientMetadata || c.body.type === 'MachineToMachine'));
  await assert.rejects(applyApps(prod, creds, { fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'bad credential' }) }), /401.*bad credential/);
});

test('applyApps: an application that already exists converges on the token policy — the PATCH carries the whole customClientMetadata, so the native app created before 2026-10-08 (rotation on, 14-day TTL) stops rotating on the next Bootstrap', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto({ apps: [
    { id: 'native-old', name: 'munni-nas-prod native', type: 'Native', oidcClientMetadata: { redirectUris: ['munni-prod-nas://auth-callback'], postLogoutRedirectUris: [] }, customClientMetadata: { corsAllowedOrigins: ['capacitor://localhost', 'https://localhost'] } },
    { id: 'web-old', name: 'munni-nas-prod web', type: 'SPA', oidcClientMetadata: { redirectUris: [], postLogoutRedirectUris: [] }, customClientMetadata: { corsAllowedOrigins: [`https://munni-prod-nas.${DOMAIN}`] } },
  ] });
  const apps = await applyApps(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.equal(apps.native.id, 'native-old', 'the same application — the phones keep their app id');
  const patch = logto.calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/api/applications/native-old'));
  assert.deepEqual(patch.body.customClientMetadata, { corsAllowedOrigins: ['capacitor://localhost', 'https://localhost'], rotateRefreshToken: false, refreshTokenTtlInDays: 90 });
  assert.deepEqual(logto.state.apps.find((a) => a.id === 'native-old').customClientMetadata, patch.body.customClientMetadata, 'what Logto holds afterwards');
  const web = logto.calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/api/applications/web-old'));
  assert.deepEqual(web.body.customClientMetadata, { corsAllowedOrigins: [`https://munni-prod-nas.${DOMAIN}`] }, 'the SPA is patched too and carries no rotation key — Logto keeps rotating its tokens');
});

test('ensureAdminRole: the API resource carries the `admin` scope and the role "munni admin" grants it — created once, a role that lost the scope gets it back', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto();
  const r = await ensureAdminRole(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.deepEqual(logto.state.resources.map((x) => x.indicator), [`https://munni-prod-nas-api.${DOMAIN}`], 'the resource is ensured on the way');
  assert.deepEqual(logto.state.scopes[r.resourceId].map((s) => [s.id, s.name]), [[r.scopeId, ADMIN_SCOPE]]);
  assert.deepEqual(logto.state.roles, [{ id: r.roleId, name: ADMIN_ROLE, type: 'User' }]);
  assert.deepEqual(logto.state.roleScopes[r.roleId], [r.scopeId]);
  const writes = logto.writes();
  assert.deepEqual(await ensureAdminRole(prod, creds, { fetchImpl: logto.fetchImpl }), r, 'idempotent');
  assert.equal(logto.writes(), writes);
  logto.state.roleScopes[r.roleId] = [];
  assert.deepEqual(await ensureAdminRole(prod, creds, { fetchImpl: logto.fetchImpl }), r);
  assert.deepEqual(logto.state.roleScopes[r.roleId], [r.scopeId], 'relinked, no second role');
  assert.equal(logto.state.roles.length, 1);
});

test('listUsers + setAdmin: every user of the environment with whether they hold the admin role; granting and revoking go through the role\'s members, never twice', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto({ users: [{ id: 'u1', username: 'ann', name: 'Ann', primaryEmail: 'ann@x', avatar: null, lastSignInAt: 1758240000000 }, { id: 'u2', username: 'bob' }] });
  assert.deepEqual(await listUsers(prod, creds, { fetchImpl: logto.fetchImpl }), [
    // Logto hands epoch ms; the listing speaks ISO (the page printed "NaN d ago")
    { id: 'u1', username: 'ann', name: 'Ann', email: 'ann@x', avatar: null, admin: false, lastSignInAt: new Date(1758240000000).toISOString() },
    { id: 'u2', username: 'bob', name: null, email: null, avatar: null, admin: false, lastSignInAt: null },
  ], 'no role yet: nobody is an admin');
  assert.deepEqual(await setAdmin(prod, creds, 'u2', true, { fetchImpl: logto.fetchImpl }), { userId: 'u2', admin: true });
  const role = logto.state.roles.find((x) => x.name === ADMIN_ROLE);
  assert.deepEqual(logto.state.roleUsers[role.id], ['u2']);
  assert.deepEqual((await listUsers(prod, creds, { fetchImpl: logto.fetchImpl })).map((u) => [u.id, u.admin]), [['u1', false], ['u2', true]]);
  const grants = () => logto.calls.filter((c) => c.method === 'POST' && c.url.endsWith(`/roles/${role.id}/users`)).length;
  const before = grants();
  await setAdmin(prod, creds, 'u2', true, { fetchImpl: logto.fetchImpl });
  assert.equal(grants(), before, 'already an admin: nothing sent');
  assert.deepEqual(await setAdmin(prod, creds, 'u2', false, { fetchImpl: logto.fetchImpl }), { userId: 'u2', admin: false });
  assert.deepEqual(logto.state.roleUsers[role.id], []);
  assert.ok(logto.calls.some((c) => c.method === 'DELETE' && c.url.endsWith(`/roles/${role.id}/users/u2`)));
});

test('listUsers + setAdmin: an environment with more people than one page of Logto\'s answer lists them all, and a revoke reaches a member past the first page', async () => {
  const prod = loadStack('munni-nas-prod');
  const users = Array.from({ length: 230 }, (_, i) => ({ id: `u${i + 1}`, username: `user${i + 1}` }));
  const logto = fakeLogto({ users });
  const { roleId } = await ensureAdminRole(prod, creds, { fetchImpl: logto.fetchImpl });
  logto.state.roleUsers[roleId] = users.slice(0, 150).map((u) => u.id);
  const listed = await listUsers(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.equal(listed.length, 230);
  assert.equal(listed.find((u) => u.id === 'u140').admin, true);
  assert.equal(listed.find((u) => u.id === 'u151').admin, false);
  await setAdmin(prod, creds, 'u140', false, { fetchImpl: logto.fetchImpl });
  assert.ok(!logto.state.roleUsers[roleId].includes('u140'), 'the revoke was sent');
  const grants = () => logto.calls.filter((c) => c.method === 'POST' && c.url.endsWith(`/roles/${roleId}/users`)).length;
  await setAdmin(prod, creds, 'u149', true, { fetchImpl: logto.fetchImpl });
  assert.equal(grants(), 0, 'already a member past the first page: nothing sent');
});

test('removeApps: the environment\'s apps go by their names and its API resource by its indicator — another environment\'s stay', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto({ apps: [{ id: 'keep', name: 'munni-nas-staging web', type: 'SPA' }], resources: [{ id: 'keep-res', name: 'munni-nas-staging api', indicator: `https://munni-staging-nas-api.${DOMAIN}` }] });
  await applyApps(prod, creds, { fetchImpl: logto.fetchImpl });
  const r = await removeApps(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.deepEqual(r, { removed: ['munni-nas-prod web', 'munni-nas-prod admin', 'munni-nas-prod lab', 'munni-nas-prod native', 'munni-nas-prod api m2m', 'munni-nas-prod control', `resource https://munni-prod-nas-api.${DOMAIN}`], absent: [] });
  assert.deepEqual(logto.state.apps.map((a) => a.id), ['keep']);
  assert.deepEqual(logto.state.resources.map((x) => x.id), ['keep-res']);
  const again = await removeApps(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.deepEqual(again, { removed: [], absent: ['munni-nas-prod web', 'munni-nas-prod admin', 'munni-nas-prod lab', 'munni-nas-prod native', 'munni-nas-prod api m2m', 'munni-nas-prod control'] });
});

test('writeBack: the frontends\' app ids and endpoints become variables of the stack\'s GitHub environment, the api\'s machine credential its secrets', () => {
  const gh = fakeGh();
  try {
    gh.seed('nas-prod');
    const prod = loadStack('munni-nas-prod');
    writeBack(prod, { web: { id: 'w1' }, admin: { id: 'a1' }, lab: { id: 'l1' }, native: { id: 'n1' }, m2m: { id: 'm1', secret: 'ms' } });
    assert.deepEqual(gh.variables('nas-prod'), {
      VITE_LOGTO_APP_ID: 'w1', VITE_LOGTO_APP_ID_ADMIN: 'a1', VITE_LOGTO_APP_ID_LAB: 'l1', VITE_LOGTO_ENDPOINT: `https://munni-prod-nas-logto.${DOMAIN}`,
      NATIVE_LOGTO_APP_ID: 'n1', NATIVE_API_URL: `https://munni-prod-nas-api.${DOMAIN}`, NATIVE_PUBLIC_ORIGIN: `https://munni-prod-nas.${DOMAIN}`, NATIVE_LOGTO_ENDPOINT: `https://munni-prod-nas-logto.${DOMAIN}`, NATIVE_LOGTO_RESOURCE: `https://munni-prod-nas-api.${DOMAIN}`,
    });
    assert.deepEqual(gh.secrets('nas-prod'), { LOGTO_M2M_APP_ID: 'm1', LOGTO_M2M_APP_SECRET: 'ms' });
    assert.ok(gh.calls().filter((c) => c[0] === 'secret').every((c) => !c.includes('m1') && !c.includes('ms')), 'a secret value travels on stdin, never in the arguments');
  } finally {
    gh.cleanup();
  }
});

test('writeBack / writeBackConnector refuse a credential without a value — the string "undefined" reached GitHub once Logto stopped carrying the secret on its application endpoints (2026-10-01)', () => {
  const gh = fakeGh();
  try {
    gh.seed('nas-prod');
    const prod = loadStack('munni-nas-prod');
    assert.throws(() => writeBack(prod, { web: { id: 'w1' }, admin: { id: 'a1' }, lab: { id: 'l1' }, native: { id: 'n1' }, m2m: { id: 'm1', secret: undefined } }), /LOGTO_M2M_APP_SECRET: no value to write back/);
    assert.throws(() => writeBackConnector(prod, { appId: 'c1', secret: '' }), /CONNECTOR_M2M_APP_SECRET: no value to write back/);
    assert.deepEqual(gh.secrets('nas-prod'), {}, 'nothing stored');
    assert.deepEqual(gh.variables('nas-prod'), {}, 'not even the ids — the write-back is all or nothing');
    writeBackConnector(prod, { appId: 'c1', secret: 'cs' });
    assert.deepEqual(gh.secrets('nas-prod'), { CONNECTOR_M2M_APP_ID: 'c1', CONNECTOR_M2M_APP_SECRET: 'cs' });
    assert.ok(gh.calls().filter((c) => c[0] === 'secret').every((c) => !c.includes('c1') && !c.includes('cs')), 'a secret value travels on stdin, never in the arguments');
  } finally {
    gh.cleanup();
  }
});

test('applyBranding: an https web origin serves the logo by url; a plain-http one (lcl) is inlined as a data URI because Logto\'s CSP allows https images only', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body && String(init.body).startsWith('{') ? JSON.parse(init.body) : null });
    if (url.endsWith('/oidc/token')) return ok({ access_token: 't' });
    if (url.endsWith('/icon-192.png')) return { ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => Uint8Array.from([137, 80, 78, 71]).buffer };
    return ok({});
  };
  const prod = loadStack('munni-nas-prod');
  assert.deepEqual(await applyBranding(prod, creds, { fetchImpl }), { logoUrl: `https://munni-prod-nas.${DOMAIN}/icon-512.png` });
  const exp = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/sign-in-exp'));
  assert.deepEqual(exp.body.branding, { logoUrl: `https://munni-prod-nas.${DOMAIN}/icon-512.png`, darkLogoUrl: `https://munni-prod-nas.${DOMAIN}/icon-512.png`, favicon: `https://munni-prod-nas.${DOMAIN}/icon-192.png` });
  assert.equal(exp.body.color.primaryColor, '#08372B');
  const local = await applyBranding(loadStack('munni-lcl-prod'), creds, { fetchImpl });
  assert.equal(local.logoUrl, `data:image/png;base64,${Buffer.from([137, 80, 78, 71]).toString('base64')}`);
  assert.ok(calls.some((c) => c.url === 'http://localhost:8380/icon-192.png'));
});

const MGMT_ROLE_ROW = () => ({ id: 'role-mgmt', name: 'Logto Management API access', type: 'MachineToMachine' });

test('ensureManagementAccess: the api\'s machine app is put behind Logto\'s built-in Management API role once (account deletion + invitations need it); a second run grants nothing; a missing role or app says so instead of making one', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto({ roles: [MGMT_ROLE_ROW()] });
  await assert.rejects(ensureManagementAccess(prod, creds, { fetchImpl: logto.fetchImpl }), /no application "munni-nas-prod api m2m" yet/);
  const apps = await applyApps(prod, creds, { fetchImpl: logto.fetchImpl });
  const first = await ensureManagementAccess(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.deepEqual(first, { role: MANAGEMENT_ROLE, roleId: 'role-mgmt', appId: apps.m2m.id, granted: true });
  assert.equal(MANAGEMENT_ROLE, 'Logto Management API access', 'the seed\'s name — the wizard\'s seed SQL links the infra credential to the same role');
  assert.deepEqual(logto.state.roleApps['role-mgmt'], [apps.m2m.id]);
  const grants = () => logto.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/roles/role-mgmt/applications'));
  assert.deepEqual(grants().map((c) => c.body), [{ applicationIds: [apps.m2m.id] }]);
  assert.deepEqual(await ensureManagementAccess(prod, creds, { fetchImpl: logto.fetchImpl }), { ...first, granted: false }, 'already held: nothing sent');
  assert.equal(grants().length, 1);
  assert.equal(logto.state.roles.length, 1, 'the built-in role is never recreated');
  await assert.rejects(ensureManagementAccess(prod, creds, { fetchImpl: fakeLogto().fetchImpl }), /no role "Logto Management API access"/);
});

const USERNAME_SIGN_UP = { identifiers: ['username'], password: true, verify: false };
const USERNAME_METHOD = { identifier: 'username', password: true, verificationCode: false, isPasswordPrimary: true };

const WHOLE_SOCIAL = { automaticAccountLinking: true, skipRequiredIdentifiers: true };

test('applySignUpPolicy: invitation-only is ONE connector-free patch — sign-in only + a social sign-in that joins the account of its verified e-mail and asks no username after it (#779); the tenant\'s sign-up identifiers and sign-in methods are left exactly as they are (no e-mail connector today: Logto refuses an e-mail identifier or code method without one); the next run sends nothing', async () => {
  const prod = loadStack('munni-nas-prod');
  const invited = { ...prod, features: { ...prod.features, inviteOnly: true } };
  const logto = fakeLogto();
  assert.deepEqual(await applySignUpPolicy(invited, creds, { fetchImpl: logto.fetchImpl }), { inviteOnly: true, changed: true, reopened: false });
  const patches = () => logto.calls.filter((c) => c.method === 'PATCH' && c.url.endsWith('/api/sign-in-exp'));
  assert.equal(patches().length, 1);
  assert.deepEqual(patches()[0].body, { signInMode: 'SignIn', socialSignIn: WHOLE_SOCIAL }, 'neither signUp nor signIn in the patch — enabled_connector_not_found otherwise');
  assert.equal(logto.state.signInExp.signInMode, 'SignIn');
  assert.deepEqual(logto.state.signInExp.signUp, USERNAME_SIGN_UP, 'a username tenant stays a username tenant — the invitee completes a username + password on Logto\'s own screens');
  assert.deepEqual(logto.state.signInExp.signIn.methods, [USERNAME_METHOD]);
  assert.deepEqual(await applySignUpPolicy(invited, creds, { fetchImpl: logto.fetchImpl }), { inviteOnly: true, changed: false, reopened: false }, 'converged: nothing differs');
  assert.equal(patches().length, 1, 'idempotent');
  logto.state.signInExp = { ...logto.state.signInExp, socialSignIn: { automaticAccountLinking: true, other: 'kept' } };
  assert.deepEqual(await applySignUpPolicy(invited, creds, { fetchImpl: logto.fetchImpl }), { inviteOnly: true, changed: true, reopened: false });
  assert.deepEqual(patches()[1].body, { socialSignIn: { ...WHOLE_SOCIAL, other: 'kept' } });
  assert.deepEqual(logto.state.signInExp.signUp, USERNAME_SIGN_UP, 'still untouched');
});

test('applySignUpPolicy: with the flag off (the default) a sign-in-only tenant opens registration again with a mode-only patch — identifiers, methods and the social sign-in untouched; an open tenant gets the same whole social sign-in, once', async () => {
  const prod = loadStack('munni-nas-prod');
  assert.equal(prod.features.inviteOnly, false, 'the default');
  const logto = fakeLogto({ signInExp: { signInMode: 'SignIn', signUp: USERNAME_SIGN_UP, signIn: { methods: [USERNAME_METHOD] }, socialSignIn: WHOLE_SOCIAL } });
  assert.deepEqual(await applySignUpPolicy(prod, creds, { fetchImpl: logto.fetchImpl }), { inviteOnly: false, changed: true, reopened: true });
  const patches = () => logto.calls.filter((c) => c.method === 'PATCH' && c.url.endsWith('/api/sign-in-exp'));
  assert.deepEqual(patches().map((c) => c.body), [{ signInMode: 'SignInAndRegister' }], 'the mode alone');
  assert.deepEqual(logto.state.signInExp, { signInMode: 'SignInAndRegister', signUp: USERNAME_SIGN_UP, signIn: { methods: [USERNAME_METHOD] }, socialSignIn: WHOLE_SOCIAL });
  assert.deepEqual(await applySignUpPolicy(prod, creds, { fetchImpl: logto.fetchImpl }), { inviteOnly: false, changed: false, reopened: false });
  assert.equal(patches().length, 1);
  const open = fakeLogto();
  assert.deepEqual(await applySignUpPolicy(prod, creds, { fetchImpl: open.fetchImpl }), { inviteOnly: false, changed: true, reopened: false });
  assert.deepEqual(open.calls.filter((c) => c.method === 'PATCH').map((c) => c.body), [{ socialSignIn: WHOLE_SOCIAL }]);
  assert.deepEqual(await applySignUpPolicy(prod, creds, { fetchImpl: open.fetchImpl }), { inviteOnly: false, changed: false, reopened: false });
});

test('applyTokenClaims: every person\'s access token names its grant and session (the api ties a device to its sign-in by them); put in place once, a customizer someone changed is put back, the next run sends nothing', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto();
  assert.deepEqual(await applyTokenClaims(prod, creds, { fetchImpl: logto.fetchImpl }), { changed: true, replaced: false });
  assert.deepEqual(logto.state.jwt['jwt.accessToken'], { script: TOKEN_CLAIMS_SCRIPT, environmentVariables: {} });
  assert.match(TOKEN_CLAIMS_SCRIPT, /munni_grant: token\.grantId/);
  assert.match(TOKEN_CLAIMS_SCRIPT, /munni_session: token\.sessionUid/);
  assert.equal(logto.state.jwt['jwt.clientCredentials'], undefined, 'machine tokens are left as they are');
  const puts = () => logto.calls.filter((c) => c.method === 'PUT').length;
  assert.deepEqual(await applyTokenClaims(prod, creds, { fetchImpl: logto.fetchImpl }), { changed: false, replaced: false });
  assert.equal(puts(), 1, 'converged: nothing sent');
  logto.state.jwt['jwt.accessToken'] = { script: 'const getCustomJwtClaims = async () => ({});' };
  assert.deepEqual(await applyTokenClaims(prod, creds, { fetchImpl: logto.fetchImpl }), { changed: true, replaced: true });
  assert.equal(logto.state.jwt['jwt.accessToken'].script, TOKEN_CLAIMS_SCRIPT);
});

test('applyTwoStep: an authenticator app, a passkey and backup codes are offered at sign-in and may be skipped (never mandatory); passkey sign-in is on; the account page shows the second steps only; what else the mfa setting holds stays; the next run sends nothing', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto();
  logto.state.signInExp.mfa = { factors: [], policy: 'PromptAtSignInAndSignUp', skipAdditionalBindingSuggestion: true };
  logto.state.accountCenter.fields = { name: 'ReadOnly' };
  const result = await applyTwoStep(prod, creds, { fetchImpl: logto.fetchImpl });
  assert.equal(result.changed, true);
  assert.equal(result.accountPage, `${prod.urls.logto}/account/security`);
  assert.deepEqual(MFA_FACTORS, ['Totp', 'WebAuthn', 'BackupCode']);
  assert.deepEqual(logto.state.signInExp.mfa, { factors: MFA_FACTORS, policy: 'PromptOnlyAtSignIn', skipAdditionalBindingSuggestion: true }, 'Logto resets a left-out field: the whole object goes back');
  assert.doesNotMatch(logto.state.signInExp.mfa.policy, /Mandatory/);
  assert.deepEqual(logto.state.signInExp.passkeySignIn, { enabled: true, showPasskeyButton: true, allowAutofill: true });
  assert.equal(logto.state.signInExp.signInMode, 'SignInAndRegister', 'sign-up is not this step\'s business');
  assert.deepEqual(logto.state.accountCenter, { enabled: true, fields: { name: 'ReadOnly', mfa: 'Edit', passkey: 'Edit' } });
  const writes = logto.writes();
  assert.deepEqual(await applyTwoStep(prod, creds, { fetchImpl: logto.fetchImpl }), { changed: false, accountPage: result.accountPage });
  assert.equal(logto.writes(), writes, 'converged: nothing sent');
  logto.state.signInExp.mfa = { ...logto.state.signInExp.mfa, policy: 'NoPrompt' };
  assert.equal((await applyTwoStep(prod, creds, { fetchImpl: logto.fetchImpl })).changed, true, 'a policy changed by hand is put back');
  assert.equal(logto.state.signInExp.mfa.policy, 'PromptOnlyAtSignIn');
});

test('applyLockout: a person is locked only after 5 wrong answers to one check within the hour, for 15 minutes (Logto keeps wrong passwords and each second step in counts of their own under this one policy); the next run sends nothing', async () => {
  const prod = loadStack('munni-nas-prod');
  const logto = fakeLogto();
  assert.deepEqual(await applyLockout(prod, creds, { fetchImpl: logto.fetchImpl }), { changed: true, maxAttempts: 5, lockoutDuration: 15 });
  assert.deepEqual(logto.state.signInExp.sentinelPolicy, SENTINEL_POLICY);
  const sent = logto.calls.find((c) => c.method === 'PATCH');
  assert.deepEqual(Object.keys(sent.body), ['sentinelPolicy'], 'nothing else of the sign-in experience is sent');
  const writes = logto.writes();
  assert.equal((await applyLockout(prod, creds, { fetchImpl: logto.fetchImpl })).changed, false);
  assert.equal(logto.writes(), writes, 'converged: nothing sent');
});

test('logtoAnswers: a token for the infra credential means the seed landed; a refusal or no answer means not yet', async () => {
  const prod = loadStack('munni-nas-prod');
  assert.equal(await logtoAnswers(prod, creds, async () => ok({ access_token: 't' })), true);
  assert.equal(await logtoAnswers(prod, creds, async () => ({ ok: false, status: 401, text: async () => 'invalid_client' })), false);
  assert.equal(await logtoAnswers(prod, creds, async () => { throw new Error('ECONNREFUSED'); }), false);
});

const env = { urls: { logto: 'http://logto.test' } };

function fakeConnectors(connectors) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const raw = init.body === undefined ? null : String(init.body);
    calls.push({ url, method: init.method ?? 'GET', body: raw?.startsWith('{') ? JSON.parse(raw) : raw });
    if (url.endsWith('/oidc/token')) return ok({ access_token: 't' });
    if (url.includes('/api/connectors?')) return ok(connectors);
    if (init.method === 'DELETE') return gone();
    return ok({});
  };
  return { calls, fetchImpl };
}

const withEnv = async (vars, fn) => {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test('social connectors live under their FIXED ids — a generated-id instance is replaced so the documented callback is the real one', async () => {
  await withEnv({ LOGTO_GOOGLE_CLIENT_ID: 'cid', LOGTO_GOOGLE_CLIENT_SECRET: 'sec', LOGTO_APPLE_CLIENT_ID: '', LOGTO_APPLE_TEAM_ID: '', LOGTO_APPLE_KEY_ID: '', LOGTO_APPLE_PRIVATE_KEY: '' }, async () => {
    // Google under a random id gave redirect_uri_mismatch (live 2026-09-09)
    const stale = fakeConnectors([{ id: 'r72tfa2jqdxd', connectorId: 'google-universal', target: 'google' }]);
    const out = await applySocialConnectors(env, creds, { fetchImpl: stale.fetchImpl });
    assert.deepEqual(out.applied, ['google']);
    assert.deepEqual(out.renamed, ['r72tfa2jqdxd → google-universal']);
    assert.equal(out.callbacks.google, 'http://logto.test/callback/google-universal');
    const del = stale.calls.find((c) => c.method === 'DELETE');
    assert.equal(del.url, 'http://logto.test/api/connectors/r72tfa2jqdxd');
    const post = stale.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/connectors'));
    assert.equal(post.body.id, 'google-universal', 'the proposed id IS the factory id');
    assert.equal(post.body.connectorId, 'google-universal');
    assert.equal(post.body.config.clientId, 'cid');
    // Google's own session continued the same account after "Use another account": the chooser is asked for
    assert.deepEqual(post.body.config.prompts, ['select_account']);
    const exp = stale.calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/sign-in-exp'));
    assert.deepEqual(exp.body.socialSignInConnectorTargets, ['google']);

    const fine = fakeConnectors([{ id: 'google-universal', connectorId: 'google-universal', target: 'google' }]);
    const out2 = await applySocialConnectors(env, creds, { fetchImpl: fine.fetchImpl });
    assert.deepEqual(out2.renamed, []);
    assert.deepEqual(fine.calls.filter((c) => c.method !== 'GET').map((c) => c.method), ['POST', 'PATCH', 'PATCH'], 'the token, the config refresh, the sign-in experience');
    const patch = fine.calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/api/connectors/google-universal'));
    assert.equal(patch.body.config.clientSecret, 'sec');
    assert.deepEqual(patch.body.config.prompts, ['select_account'], 'an instance from before the prompt converges on the next Bootstrap');

    const none = fakeConnectors([]);
    await withEnv({ LOGTO_GOOGLE_CLIENT_ID: '', LOGTO_GOOGLE_CLIENT_SECRET: '' }, async () => {
      const out3 = await applySocialConnectors(env, creds, { fetchImpl: none.fetchImpl });
      assert.deepEqual(out3, { applied: [] });
      assert.deepEqual(none.calls.map((c) => c.url), ['http://logto.test/oidc/token'], 'signed in, then nothing to do');
    });
  });
});

function fakeTenants({ consoleUsers = [], signInMode = 'SignInAndRegister', members = [], memberRoles = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const raw = init.body === undefined ? null : String(init.body);
    const body = raw?.startsWith('{') ? JSON.parse(raw) : raw;
    calls.push({ url, method: init.method ?? 'GET', body, auth: init.headers?.authorization ?? null });
    if (url.endsWith('/oidc/token')) return ok({ access_token: url.startsWith('http://admin.') ? 'admin-token' : 'app-token' });
    // Logto OSS has TWO tenant organizations (the admin tenant's and the default's); the console manages the latter
    if (url.includes('/api/organizations?')) return ok([{ id: 't-admin', name: 'Tenant admin' }, { id: 't-default', name: 'Tenant default' }, { id: 'o-other', name: 'not a tenant' }]);
    if (url.includes('/api/organization-roles?')) return ok([{ id: 'or-admin', name: 'admin' }, { id: 'or-member', name: 'member' }]);
    if (/\/api\/organizations\/t-[a-z]+\/users\/[^/]+\/roles\?/.test(url)) return ok(memberRoles.map((n) => ({ id: n === 'admin' ? 'or-admin' : 'or-member', name: n })));
    if (/\/api\/organizations\/t-[a-z]+\/users\?/.test(url)) return ok(members.map((id) => ({ id })));
    if (url.includes('/api/organizations/t-') && init.method === 'POST') return { ok: true, status: 201, json: async () => ({}), text: async () => 'Created' };
    if (url.includes('/api/users?')) return ok(consoleUsers);
    if (url.endsWith('/api/users') && init.method === 'POST') return ok({ id: 'u-console', username: body.username });
    if (url.includes('/api/roles?')) return ok([{ id: 'r-user', name: 'user' }, { id: 'r-admin', name: 'default:admin' }, { id: 'r-other', name: 'something else' }]);
    if (url.endsWith('/api/sign-in-exp') && !init.method) return ok({ signInMode });
    return ok({});
  };
  return { calls, fetchImpl };
}
const twoTenants = { urls: { logto: 'http://logto.test', logtoAdmin: 'http://admin.logto.test' } };

test('claimConsole: with the admin-tenant credential the console admin is created once with the console roles AND the tenant organization\'s admin role, the console is switched to sign-in; an existing member is left alone; an existing user without the membership gets it', async () => {
  const fresh = fakeTenants();
  const r = await claimConsole(twoTenants, { adminId: 'adminx', adminSecret: 's' }, { fetchImpl: fresh.fetchImpl, password: 'pw-for-test' });
  assert.deepEqual(r, { created: { username: 'admin', password: 'pw-for-test', id: 'u-console' }, existing: false, modeSet: true, membership: { organizations: ['t-admin', 't-default'], role: 'admin', joined: ['t-admin', 't-default'], granted: ['t-admin', 't-default'] } });
  for (const org of ['t-admin', 't-default']) {
    assert.deepEqual(fresh.calls.find((c) => c.method === 'POST' && c.url.endsWith(`/api/organizations/${org}/users`)).body, { userIds: ['u-console'] }, `joined ${org}`);
    assert.deepEqual(fresh.calls.find((c) => c.method === 'POST' && c.url.endsWith(`/api/organizations/${org}/users/u-console/roles`)).body, { organizationRoleIds: ['or-admin'] }, `as the admin of ${org} — the console opens on "Access denied" without t-default`);
  }
  assert.ok(!fresh.calls.some((c) => c.url.includes('/api/organizations/o-other/')), 'a non-tenant organization is left alone');
  const token = fresh.calls.find((c) => c.url.endsWith('/oidc/token'));
  assert.equal(token.url, 'http://admin.logto.test/oidc/token', 'the ADMIN endpoint issues the token');
  assert.match(String(token.body), new RegExp(`resource=${encodeURIComponent(ADMIN_RESOURCE)}`), 'for the admin tenant\'s Management API');
  const create = fresh.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/users'));
  assert.deepEqual(create.body, { username: 'admin', password: 'pw-for-test' });
  assert.deepEqual(fresh.calls.find((c) => c.url.endsWith('/api/users/u-console/roles')).body, { roleIds: ['r-user', 'r-admin'] }, 'user + default:admin, not the rest');
  assert.deepEqual(fresh.calls.find((c) => c.method === 'PATCH').body, { signInMode: 'SignIn' });
  const generated = await claimConsole(twoTenants, { adminId: 'adminx', adminSecret: 's' }, { fetchImpl: fakeTenants().fetchImpl });
  assert.match(generated.created.password, /^[A-Za-z0-9_-]{16}$/, 'a password is generated when none is given');
  const taken = fakeTenants({ consoleUsers: [{ id: 'someone', username: 'admin' }], signInMode: 'SignIn', members: ['someone'], memberRoles: ['admin'] });
  const again = await claimConsole(twoTenants, { adminId: 'adminx', adminSecret: 's' }, { fetchImpl: taken.fetchImpl });
  assert.deepEqual(again, { created: null, existing: true, modeSet: false, membership: { organizations: ['t-admin', 't-default'], role: 'admin', joined: [], granted: [] } });
  assert.deepEqual(taken.calls.filter((c) => c.method && c.method !== 'GET').map((c) => c.method), ['POST'], 'only the token call writes — nothing created twice');
  // repair path: an admin created before the organization step is joined + promoted on the next run
  const legacy = fakeTenants({ consoleUsers: [{ id: 'someone', username: 'admin' }], signInMode: 'SignIn' });
  const repaired = await claimConsole(twoTenants, { adminId: 'adminx', adminSecret: 's' }, { fetchImpl: legacy.fetchImpl });
  assert.deepEqual(repaired.membership, { organizations: ['t-admin', 't-default'], role: 'admin', joined: ['t-admin', 't-default'], granted: ['t-admin', 't-default'] });
  assert.equal(repaired.created, null, 'nothing created twice');
});
