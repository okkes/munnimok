import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyReverseProxy, ensureWildcardCertificate, ensureLiveDir, ensurePollerTask, inspectNas, resolveLiveDir, publishedPathParts,
  dsmAdvice, dsmLogin, dsmSession, DSM_LOGIN_ATTEMPTS, isPermissionError, isTransport, pollerScript, POLLER_TASK_NAME, tlsCovers, certValid, summarizeNas,
  probeLoginShapes, probeCallShapes, probeSessionFacts, describeLoginShapes, describeCallShapes, LOGIN_SHAPES, CALL_SHAPES, SESSION_SHAPES,
  readPollerLog, proxyRules, systemInfo,
} from '../modules/dsm.mjs';
import { scratchPlatforms } from './fixture.mjs';

const fx = scratchPlatforms();
const { loadStack } = await import('../modules/stack.mjs');
test.after(() => fx.cleanup());

const CREDS = { url: 'https://nas.example:5001/', user: 'deploy', pass: 'pw' };
const noWait = async () => {};

function dsm(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const p = init?.body instanceof FormData
      ? Object.fromEntries([...init.body].map(([k, v]) => [k, v]))
      : Object.fromEntries(new URLSearchParams(init?.body ?? ''));
    if (u.searchParams.get('_sid')) p._sid = u.searchParams.get('_sid');
    const key = `${p.api}.${p.method}`;
    calls.push({ url, key, params: p, init });
    if (p.api === 'SYNO.API.Auth' && p.method === 'login') return { json: async () => ({ success: true, data: { sid: `SID-${p.session ?? 'DSM'}`, synotoken: 'TOK' } }) };
    if (p.api === 'SYNO.API.Auth' && p.method === 'logout') return { json: async () => ({ success: true }) };
    const r = routes[key];
    if (!r) return { json: async () => ({ success: false, error: { code: 103 } }) };
    const out = typeof r === 'function' ? await r(p, calls) : r;
    if (out instanceof Error) throw out;
    if (out?.__http) return { status: out.__http, json: async () => { throw new SyntaxError('Unexpected token <'); }, text: async () => '<html>gateway</html>' };
    return { json: async () => out };
  };
  return { calls, fetchImpl };
}
const ok = (data = {}) => ({ success: true, data });
const fail = (code, extra = {}) => ({ success: false, error: { code, ...extra } });
const netErr = (code) => { const e = new Error('fetch failed'); e.cause = { code }; return e; };
const stack = loadStack('munni-nas-prod');
const H = { web: 'munni-prod-nas.nas.example', admin: 'munni-prod-nas-admin.nas.example', api: 'munni-prod-nas-api.nas.example', lab: 'munni-prod-nas-lab.nas.example', logto: 'munni-prod-nas-logto.nas.example', logtoAdmin: 'munni-prod-nas-logto-admin.nas.example' };
const NOT_COVERED = async () => ({ covers: false, code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
const OLD = { id: 'old1', desc: 'nas.example', is_default: true, subject: { common_name: 'nas.example', sub_alt_name: ['nas.example'] }, valid_till: 'Oct 20 17:39:26 2036 GMT', services: [] };
const WILD = { id: 'wild1', desc: 'nas.example;*.nas.example', is_default: false, subject: { common_name: 'nas.example', sub_alt_name: ['nas.example', '*.nas.example'] }, valid_till: 'Dec  9 00:00:00 2036 GMT', services: [] };
const RULE_U1 = { display_name: 'web.nas.example', display_name_i18n: '', isPkg: false, multiple_cert: true, owner: 'root', service: 'u1', subscriber: 'ReverseProxy', user_setable: true };
// DSM 7.3 lists the id as UUID; a lowercase uuid (older captures) still counts
const RULES = ok({ entries: [{ UUID: 'u1', frontend: { fqdn: 'web.nas.example' } }, { uuid: 'u9', frontend: { fqdn: 'other.nas.example' } }] });

test('proxyRules: every service of a stack gets a rule — an environment its five hosts, the shared stack its four — each onto its published port', () => {
  assert.deepEqual(proxyRules(stack), [
    { key: 'web', host: H.web, port: 8380 }, { key: 'admin', host: H.admin, port: 8381 }, { key: 'api', host: H.api, port: 8382 }, { key: 'lab', host: H.lab, port: 8388 },
    { key: 'logto', host: H.logto, port: 3201 }, { key: 'logtoAdmin', host: H.logtoAdmin, port: 3202 },
  ]);
  assert.deepEqual(proxyRules(loadStack('munni-nas-staging')).map((r) => [r.host, r.port]), [['munni-staging-nas.nas.example', 8480], ['munni-staging-nas-admin.nas.example', 8481], ['munni-staging-nas-api.nas.example', 8482], ['munni-staging-nas-lab.nas.example', 8488], ['munni-staging-nas-logto.nas.example', 3301], ['munni-staging-nas-logto-admin.nas.example', 3302]]);
  assert.deepEqual(proxyRules(loadStack('munni-nas-shared')), [
    { key: 'glitchtip', host: 'glitchtip-nas.nas.example', port: 8383 }, { key: 'vault', host: 'vault-nas.nas.example', port: 8384 },
    { key: 'control', host: 'control-nas.nas.example', port: 8385 }, { key: 'pgadmin', host: 'pgadmin-nas.nas.example', port: 8386 },
  ]);
});

test('dsm: every call rides the sid AND the SynoToken; error codes come with the operator advice; a hand-set access profile survives an update', async () => {
  const { calls, fetchImpl } = dsm({
    'SYNO.Core.AppPortal.ReverseProxy.list': ok({ entries: [{ UUID: 'a1', frontend: { fqdn: H.admin, acl_id: 'lan-only' }, backend: { port: 1 } }, { UUID: 'l1', frontend: { fqdn: H.logto }, backend: { port: 3201 } }] }),
    'SYNO.Core.AppPortal.ReverseProxy.create': ok({}),
    'SYNO.Core.AppPortal.ReverseProxy.update': ok({}),
  });
  const out = await applyReverseProxy(stack, CREDS, fetchImpl);
  assert.deepEqual(out, { created: [H.web, H.api, H.lab, H.logtoAdmin], updated: [H.admin], unchanged: [H.logto] }, 'missing rules are created, a wrong port updated, a right one left alone');
  const created = calls.filter((c) => c.key === 'SYNO.Core.AppPortal.ReverseProxy.create').map((c) => JSON.parse(c.params.entry));
  assert.deepEqual(created.map((e) => [e.frontend.fqdn, e.frontend.port, e.backend.fqdn, e.backend.port]), [[H.web, 443, 'localhost', 8380], [H.api, 443, 'localhost', 8382], [H.lab, 443, 'localhost', 8388], [H.logtoAdmin, 443, 'localhost', 3202]], 'https on 443 in front, the stack\'s published port behind');
  assert.equal(created[0].description, `munni-nas-prod: ${H.web}`);
  const list = calls.find((c) => c.key === 'SYNO.Core.AppPortal.ReverseProxy.list');
  assert.equal(list.params._sid, 'SID-DSM');
  assert.equal(list.params.SynoToken, 'TOK');
  // DSM 7.3 reads the sid + CSRF token from the query string / header, not the POST body (119 otherwise)
  assert.match(list.url, /\/webapi\/entry\.cgi\?_sid=SID-DSM&SynoToken=TOK$/, 'the sid and the token ride the query string');
  assert.equal(list.init.headers['X-SYNO-TOKEN'], 'TOK', 'and the token the header');
  assert.match(calls.at(-1).url, /entry\.cgi\?_sid=SID-DSM$/, 'the logout carries the sid in the query too');
  assert.equal(calls[0].params.enable_syno_token, 'yes');
  assert.match(calls[0].url, /\/webapi\/entry\.cgi\?enable_syno_token=yes$/, 'DSM 7\'s login path, the token asked for in the URL too (as acme.sh does)');
  assert.equal('session' in calls[0].params, false, 'the Control Panel login names no session — DSM refuses names it does not know with 402 (found live 2026-09-16)');
  assert.equal('session' in calls.at(-1).params, false, 'nor does its logout');
  const update = JSON.parse(calls.find((c) => c.key === 'SYNO.Core.AppPortal.ReverseProxy.update').params.entry);
  assert.equal(update.UUID, 'a1');
  assert.equal(update.frontend.acl_id, 'lan-only', 'the LAN-only profile the operator set is kept');
  assert.equal(update.backend.port, 8381);
  assert.match(dsmAdvice(new Error('DSM SYNO.API.Auth.login failed: {"code":402}')), /application it names/);
  assert.match(dsmAdvice(new Error('DSM SYNO.API.Auth.login failed: {"code":402}')), /session DSM does not know/, '402 names the other cause too');
  assert.match(dsmAdvice(new Error('DSM SYNO.API.Auth.login failed: {"code":402}')), /administrators group/, '402 names the admin step too — one text with validate.mjs');
  assert.match(dsmAdvice(new Error('DSM x failed: {"code":119}')), /SID not found/);
  assert.match(dsmAdvice(new Error('DSM x failed: {"code":105}')), /administrators group/);
  assert.match(dsmAdvice(new Error('DSM x failed: {"code":5524}')), /rate limit/);
  assert.equal(dsmAdvice(new Error('nothing')), '');
  // the account's rights are the ONE manual step: those codes never redden a run
  for (const code of [402, 105]) assert.equal(isPermissionError(new Error(`DSM x failed: {"code":${code}}`)), true, `${code} is the account's rights`);
  assert.equal(isPermissionError(new Error('DSM x failed: {"code":119}')), false, '119 is a session the call did not carry right — a real failure, never "fix the account"');
  assert.equal(isPermissionError(new Error('DSM x failed: {"code":5524}')), false);
});

test('dsm session: a login whose sid DSM does not know (119 on the first call with it) is made again, and any other answer proves the session', async () => {
  // answers[n - 1] is what DSM says to the first call of the n-th login; the last one repeats
  const nas = (answers) => {
    const seen = [];
    let logins = 0;
    const fetchImpl = async (url, init) => {
      const p = Object.fromEntries(new URLSearchParams(init?.body ?? ''));
      seen.push({ key: `${p.api}.${p.method}`, sid: new URL(url).searchParams.get('_sid'), token: init?.headers?.['X-SYNO-TOKEN'] ?? null });
      if (p.method === 'login') { logins++; return { json: async () => ok({ sid: `S${logins}`, synotoken: `T${logins}` }) }; }
      if (p.api === 'SYNO.FileStation.Info') return { json: async () => answers[Math.min(logins, answers.length) - 1] };
      return { json: async () => ok({ shares: [] }) };
    };
    return { seen, fetchImpl, logins: () => logins };
  };

  const lost = nas([fail(119), ok()]);
  const s = await dsmSession(CREDS, lost.fetchImpl, { session: 'FileStation', sleepImpl: noWait });
  assert.equal(lost.logins(), 2, 'the session DSM did not know is asked for again');
  assert.deepEqual([s.sid, s.token], ['S2', 'T2']);
  assert.deepEqual(lost.seen.filter((c) => c.key === 'SYNO.FileStation.Info.get').map((c) => [c.sid, c.token]), [['S1', 'T1'], ['S2', 'T2']], 'each login is checked with its own sid and token, carried as every call carries them');
  await s.call('SYNO.FileStation.List', 2, 'list_share');
  assert.deepEqual([lost.seen.at(-1).sid, lost.seen.at(-1).token], ['S2', 'T2'], 'the calls ride the session DSM answered with');
  // DSM lists a session it refused for a week unless it is signed out, and it accepts that sign-out (#639)
  assert.deepEqual(lost.seen.map((c) => `${c.key} ${c.sid ?? '-'}`).slice(0, 4), ['SYNO.API.Auth.login -', 'SYNO.FileStation.Info.get S1', 'SYNO.API.Auth.logout S1', 'SYNO.API.Auth.login -'], 'the session DSM did not know is signed out before the next one is asked for');

  const known = nas([ok()]);
  await dsmSession(CREDS, known.fetchImpl, { sleepImpl: noWait });
  assert.equal(known.logins(), 1);

  // a refusal for rights is an answer too: DSM knows the session
  const noRights = nas([fail(105)]);
  await dsmSession(CREDS, noRights.fetchImpl, { sleepImpl: noWait });
  assert.equal(noRights.logins(), 1);

  // a check that gets no answer proves nothing: the call that follows says what is wrong
  const silent = nas([netErr('ECONNRESET')]);
  const quiet = async (url, init) => { const r = await silent.fetchImpl(url, init); const body = await r.json(); if (body instanceof Error) throw body; return { json: async () => body }; };
  await dsmSession(CREDS, quiet, { sleepImpl: noWait });
  assert.equal(silent.logins(), 1);

  const gone = nas([fail(119)]);
  const g = await dsmSession(CREDS, gone.fetchImpl, { sleepImpl: noWait });
  assert.equal(gone.logins(), DSM_LOGIN_ATTEMPTS, 'it stops asking');
  await assert.rejects(g.call('SYNO.FileStation.Info', 2, 'get'), (e) => /"code":119/.test(e.message) && /one login in fifty/.test(dsmAdvice(e)));
  await g.logout();
  assert.deepEqual(gone.seen.filter((c) => c.key === 'SYNO.API.Auth.logout').map((c) => c.sid), ['S1', 'S2', 'S3', 'S4'], 'every session asked for is signed out, the last one by whoever holds it');
});

test('dsm transport: a login that gets no answer fails fast for the wizard check, and is retried through a web-server restart for a session', async () => {
  let n = 0;
  const flaky = async (url, init) => {
    const p = Object.fromEntries(new URLSearchParams(init.body));
    if (p.method !== 'login') return { json: async () => ok() };
    n++;
    if (n === 1) throw netErr('ECONNREFUSED');
    return { json: async () => ({ success: true, data: { sid: 'S', synotoken: 'T', session: p.session } }) };
  };
  await assert.rejects(dsmLogin('https://nas.example', 'u', 'p', flaky), (e) => isTransport(e) && /no answer \(ECONNREFUSED\)/.test(e.message));
  assert.equal(n, 1, 'no retry by default');
  n = 0;
  const s = await dsmSession(CREDS, flaky, { sleepImpl: noWait });
  assert.equal(s.sid, 'S');
  assert.equal(n, 2, 'a session retries the login once the NAS answers again');
  const refused = dsm({});
  await assert.rejects(dsmSession(CREDS, async () => ({ json: async () => fail(402) }), { sleepImpl: noWait }), (e) => !isTransport(e) && /"code":402/.test(e.message));
  assert.equal(refused.calls.length, 0);

  // a READ that meets the web-server restart a certificate change causes is
  // asked again; a WRITE never is (a repeated create duplicates)
  const seen = {};
  const restarting = async (url, init) => {
    const p = Object.fromEntries(new URLSearchParams(init.body));
    if (p.api === 'SYNO.API.Auth') return { json: async () => ({ success: true, data: { sid: 'S', synotoken: 'T' } }) };
    const key = `${p.api}.${p.method}`;
    seen[key] = (seen[key] ?? 0) + 1;
    if (seen[key] === 1) throw netErr('ECONNRESET');
    return { json: async () => ok({ entries: [] }) };
  };
  const live = await dsmSession(CREDS, restarting, { sleepImpl: noWait });
  assert.deepEqual(await live.read('SYNO.Core.AppPortal.ReverseProxy', 1, 'list'), { entries: [] });
  assert.equal(seen['SYNO.Core.AppPortal.ReverseProxy.list'], 2, 'a read is asked again once the NAS answers');
  await assert.rejects(live.call('SYNO.Core.AppPortal.ReverseProxy', 1, 'create', { entry: '{}' }), (e) => isTransport(e));
  assert.equal(seen['SYNO.Core.AppPortal.ReverseProxy.create'], 1, 'a write is never repeated');
});

test('certificate: a covered host costs nothing; an uncovered one reuses a held wildcard (set default + bind the rules) or requests one the way the wizard does', async () => {
  const a = dsm({});
  const covered = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: a.fetchImpl, probeImpl: async () => ({ covers: true }) });
  assert.equal(covered.state, 'covered');
  assert.equal(a.calls.length, 0);

  const b = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ ...OLD, services: [RULE_U1] }, WILD] }),
    'SYNO.Core.Certificate.CRT.set': ok({}),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({ restart_httpd: true }),
  });
  const reused = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example', 'api.nas.example'], fetchImpl: b.fetchImpl, probeImpl: NOT_COVERED });
  assert.equal(reused.state, 'set-default');
  const set = b.calls.find((c) => c.key === 'SYNO.Core.Certificate.CRT.set');
  assert.equal(set.params.as_default, 'true');
  assert.equal(set.params.id, '"wild1"');
  assert.ok(!b.calls.some((c) => c.key === 'SYNO.Core.Certificate.LetsEncrypt.create'), 'no new request when one is held');
  const bind = JSON.parse(b.calls.find((c) => c.key === 'SYNO.Core.Certificate.Service.set').params.settings);
  assert.deepEqual(bind, [{ service: RULE_U1, old_id: 'old1', id: 'wild1' }]);
  assert.match(reused.detail, /1 rule moved onto it \(web\.nas\.example\)/);
  assert.match(reused.detail, /no rule yet for api\.nas\.example/);

  let listed = 0;
  const c = dsm({
    'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: listed++ === 0 ? [OLD] : [OLD, { ...WILD, id: 'new', is_default: true }] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': ok({ restart_httpd: true }),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({}),
  });
  const waits = [];
  const origTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => { waits.push(ms); return origTimeout.call(AbortSignal, ms); };
  let created;
  try {
    created = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'ops@nas.example', hosts: ['web.nas.example'], fetchImpl: c.fetchImpl, probeImpl: NOT_COVERED });
  } finally {
    AbortSignal.timeout = origTimeout;
  }
  assert.equal(created.state, 'created');
  assert.equal(created.id, 'new');
  const create = c.calls.find((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create');
  assert.equal(create.params.domain_name, '"nas.example;*.nas.example"');
  assert.equal(create.params.email, '"ops@nas.example"');
  assert.equal(create.params.as_default, 'true');
  assert.equal(create.params.version, '1');
  assert.ok(waits.includes(360000), 'the wizard call waits six minutes like DSM’s own UI');
  assert.ok(waits.includes(30000), 'every other call keeps the short timeout');
  const firstBind = JSON.parse(c.calls.find((x) => x.key === 'SYNO.Core.Certificate.Service.set').params.settings);
  assert.equal(firstBind.length, 1);
  assert.equal(firstBind[0].old_id, '');
  assert.equal(firstBind[0].id, 'new');
  assert.equal(firstBind[0].service.service, 'u1');
  assert.equal(firstBind[0].service.subscriber, 'ReverseProxy');

  // every Service.set restarts DSM's web server, so a rule already on the wildcard is not re-bound
  const st = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [OLD, { ...WILD, is_default: true, services: [RULE_U1] }] }),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({ restart_httpd: true }),
  });
  const steady = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: st.fetchImpl, probeImpl: NOT_COVERED });
  assert.equal(steady.state, 'present');
  assert.ok(!st.calls.some((x) => x.key === 'SYNO.Core.Certificate.Service.set'), 'a rule already on the wildcard is never re-bound');
  assert.match(steady.detail, /the 1 rule already use it/);
  assert.doesNotMatch(steady.detail, /moved onto it/);

  // a wildcard DSM lists by SAN only (imported by hand, or by acme.sh — its
  // desc is free text) is recognised: never requested a second time
  const acme = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ ...WILD, id: 'acme', desc: 'acme.sh', is_default: true }] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': ok({}),
  });
  const imported = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: acme.fetchImpl, probeImpl: NOT_COVERED });
  assert.equal(imported.state, 'present');
  assert.equal(imported.id, 'acme');
  assert.ok(!acme.calls.some((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create'), 'recognised by its SAN — no request');

  const cn = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ ...WILD, id: 'cn-only', is_default: true, subject: { common_name: 'nas.example' } }] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': ok({}),
  });
  const cnOnly = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: cn.fetchImpl, probeImpl: NOT_COVERED });
  assert.equal(cnOnly.state, 'present');
  assert.ok(!cn.calls.some((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create'));

  // EVERY host is probed, not just the web one: a rule keeps the certificate
  // it was created with, so a covered web host is no proof for the rest
  const m = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ ...OLD, services: [RULE_U1] }, { ...WILD, is_default: true }] }),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({}),
  });
  const mixed = await ensureWildcardCertificate(CREDS, {
    domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example', 'api.nas.example'],
    fetchImpl: m.fetchImpl, probeImpl: async (h) => (h === 'web.nas.example' ? { covers: true } : { covers: false, code: 'ERR_TLS_CERT_ALTNAME_INVALID' }),
  });
  assert.equal(mixed.state, 'present');
  assert.match(mixed.detail, /api\.nas\.example is not covered/);
  assert.ok(m.calls.some((x) => x.key === 'SYNO.Core.Certificate.Service.set'), 'the rule still on the old certificate is moved');

  // every host covered and DSM lists no wildcard (an own-domain multi-SAN
  // certificate): nothing is requested — a covered host never spends a slot
  const n = dsm({ 'SYNO.Core.Certificate.CRT.list': ok({ certificates: [OLD] }), 'SYNO.Core.Certificate.LetsEncrypt.create': ok({}) });
  const served = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: n.fetchImpl, probeImpl: async () => ({ covers: true }) });
  assert.equal(served.state, 'covered');
  assert.ok(!n.calls.some((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create'));

  // a probe that cannot tell (DNS down, a runner DSM blocks) is not a reason to stop: the list decides
  const e = dsm({ 'SYNO.Core.Certificate.CRT.list': ok({ certificates: [OLD, { ...WILD, is_default: true }] }) });
  const unknownPresent = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: e.fetchImpl, probeImpl: async () => ({ covers: null, code: 'ENOTFOUND' }) });
  assert.equal(unknownPresent.state, 'present');
  assert.match(unknownPresent.detail, /could not probe web\.nas\.example \(ENOTFOUND\)/);
  let listedF = 0;
  const f = dsm({ 'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: listedF++ === 0 ? [OLD] : [OLD, { ...WILD, id: 'unknownNew', is_default: true }] }), 'SYNO.Core.Certificate.LetsEncrypt.create': ok({}) });
  const unknownCreated = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: f.fetchImpl, probeImpl: async () => ({ covers: null, code: 'ETIMEDOUT' }), sleepImpl: noWait });
  assert.equal(unknownCreated.state, 'created');
  assert.equal(unknownCreated.id, 'unknownNew', 'the certificate the request produced is named — never "created" without an id');
  assert.equal(f.calls.filter((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create').length, 1);
});

test('certificate: an expired wildcard counts as absent; a non-owner never requests; only a request DSM never answered is looked up again', async () => {
  // the default wildcard expired (DSM 7.3 leaves the old object bound) → a new request, never "present"
  const expired = { ...WILD, id: 'stale', is_default: true, valid_till: 'Jan  1 00:00:00 2020 GMT' };
  let listed = 0;
  const a = dsm({
    'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: listed++ === 0 ? [expired] : [expired, { ...WILD, id: 'fresh', is_default: true }] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': ok({}),
  });
  const renewed = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: a.fetchImpl, probeImpl: async () => ({ covers: false, code: 'CERT_HAS_EXPIRED' }) });
  assert.equal(renewed.state, 'created');
  assert.equal(renewed.id, 'fresh');
  assert.match(renewed.detail, /stale, expired/);
  assert.equal(certValid(expired), false);
  assert.equal(certValid(WILD), true);
  assert.equal(certValid({ valid_till: 'not a date' }), true, 'unparseable stays valid');

  const b = dsm({ 'SYNO.Core.Certificate.CRT.list': ok({ certificates: [OLD] }) });
  const absent = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', owner: false, fetchImpl: b.fetchImpl, probeImpl: NOT_COVERED });
  assert.equal(absent.state, 'absent');
  assert.match(absent.detail, /prod twin/);
  assert.ok(!b.calls.some((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create'));
  const b2 = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ ...OLD, services: [RULE_U1] }, { ...WILD, is_default: true }] }),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({}),
  });
  const adopted = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', owner: false, hosts: ['web.nas.example'], fetchImpl: b2.fetchImpl, probeImpl: NOT_COVERED });
  assert.equal(adopted.state, 'present');
  assert.ok(b2.calls.some((x) => x.key === 'SYNO.Core.Certificate.Service.set'), 'the non-owner still moves its rules onto the wildcard');

  // a wizard call that outlives the wait is NOT retried: the list decides,
  // and the certificate that arrives is still bound to the rules
  let listedLate = 0;
  const d = dsm({
    'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: listedLate++ === 0 ? [] : [{ ...WILD, id: 'late', is_default: true }] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': () => { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; return e; },
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({}),
  });
  const late = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: d.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait });
  assert.equal(late.state, 'created');
  assert.equal(late.id, 'late');
  assert.equal(d.calls.filter((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create').length, 1);
  assert.equal(JSON.parse(d.calls.find((x) => x.key === 'SYNO.Core.Certificate.Service.set').params.settings)[0].id, 'late', 'a certificate that arrived after the wait is bound too');

  // …and still nothing after the whole wait → the step FAILS (a green run
  // would chain Deploy over rules still on the old certificate), one request ever
  const p = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': () => { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; return e; },
  });
  await assert.rejects(
    ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: p.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait, pollTries: 3 }),
    (e) => /still running on the NAS/.test(e.message) && !isTransport(e),
  );
  assert.equal(p.calls.filter((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create').length, 1, 'never re-requested — every request counts');
  assert.equal(p.calls.filter((x) => x.key === 'SYNO.Core.Certificate.CRT.list').length, 5, 'the list is polled: once before the request, then the four looks of the wait');

  // DSM's front nginx answering 504 means the request is STILL RUNNING: the
  // list is polled until the certificate lands, never re-requested
  let listed504 = 0;
  const g = dsm({
    'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: listed504++ < 3 ? [] : [{ ...WILD, id: 'via504', is_default: true }] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': { __http: 504 },
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({}),
  });
  const gateway = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: g.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait });
  assert.equal(gateway.state, 'created');
  assert.match(gateway.detail, /HTTP 504/);
  assert.equal(JSON.parse(g.calls.find((x) => x.key === 'SYNO.Core.Certificate.Service.set').params.settings)[0].id, 'via504');

  // a failure DSM ANSWERED — even one whose text says "Timeout" — is final: no second list, no second request
  const h = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': fail(5503, { errors: { msg: 'Fetching http://nas.example/.well-known/acme-challenge/x: Timeout during connect' } }),
  });
  await assert.rejects(ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: h.fetchImpl, probeImpl: NOT_COVERED }), /"code":5503/);
  assert.equal(h.calls.filter((x) => x.key === 'SYNO.Core.Certificate.CRT.list').length, 1);
  assert.equal(h.calls.filter((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create').length, 1);
  const rate = dsm({ 'SYNO.Core.Certificate.CRT.list': ok({ certificates: [] }), 'SYNO.Core.Certificate.LetsEncrypt.create': fail(5524) });
  await assert.rejects(ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: rate.fetchImpl, probeImpl: NOT_COVERED }), (e) => /"code":5524/.test(e.message) && /rate limit/.test(dsmAdvice(e)));

  // set-as-default whose answer is lost to DSM's web-server restart: the list confirms it
  let setTried = false;
  const k = dsm({
    'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: [OLD, { ...WILD, is_default: setTried }] }),
    'SYNO.Core.Certificate.CRT.set': () => { setTried = true; return netErr('ECONNRESET'); },
  });
  const dropped = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: k.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait });
  assert.equal(dropped.state, 'set-default');

  // …and a lost answer the list does NOT confirm stays an error: never a green run on the old default
  const kk = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [OLD, WILD] }),
    'SYNO.Core.Certificate.CRT.set': () => netErr('ECONNRESET'),
  });
  await assert.rejects(ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', fetchImpl: kk.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait }), /ECONNRESET/);
  assert.equal(kk.calls.filter((x) => x.key === 'SYNO.Core.Certificate.CRT.set').length, 1, 'a write is never retried');

  let bindTried = false;
  const bindDrop = dsm({
    'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: [{ ...OLD, services: bindTried ? [] : [RULE_U1] }, { ...WILD, is_default: true, services: bindTried ? [RULE_U1] : [] }] }),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': () => { bindTried = true; return netErr('ECONNRESET'); },
  });
  const boundAnyway = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: bindDrop.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait });
  assert.equal(boundAnyway.state, 'present', 'the rule is listed under the wildcard after the restart — the binding landed');
  const bindLost = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ ...OLD, services: [RULE_U1] }, { ...WILD, is_default: true }] }),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': () => netErr('ECONNRESET'),
  });
  await assert.rejects(ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: bindLost.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait }), /ECONNRESET/);
});

test('live dir: ONE rule — the parent of SYNOLOGY_PATH — resolved through the share’s real path, never guessed', async () => {
  assert.deepEqual(publishedPathParts('/docker/munni/published'), { share: 'docker', publishedSharePath: '/docker/munni/published', liveSharePath: '/docker/munni', rest: ['munni'], leaf: 'published' });
  assert.equal(publishedPathParts('docker/munni-iac/incoming/').liveSharePath, '/docker/munni-iac', 'the parent, whatever the leaf is called (deploy-nas.yml uses dirname)');
  assert.equal(publishedPathParts('/docker/published').liveSharePath, '/docker');
  assert.throws(() => publishedPathParts('/docker'), /inside a shared folder/);
  assert.throws(() => publishedPathParts(''), /inside a shared folder/);
  const shares = { shares: [{ name: 'docker', additional: { real_path: '/volume2/docker' } }] };
  const s = { call: async () => shares };
  assert.deepEqual(await resolveLiveDir(s, 'docker/munni/published'), { share: 'docker', publishedSharePath: '/docker/munni/published', liveSharePath: '/docker/munni', rest: ['munni'], leaf: 'published', liveDir: '/volume2/docker/munni', publishedDir: '/volume2/docker/munni/published' });
  assert.equal((await resolveLiveDir(s, '/docker/munni/')).liveDir, '/volume2/docker', 'no /published suffix magic: the parent of the last segment');
  await assert.rejects(resolveLiveDir({ call: async () => ({ shares: [] }) }, '/docker/munni/published'), /no shared folder named "docker"/);
  await assert.rejects(resolveLiveDir({ call: async () => { throw new Error('DSM SYNO.FileStation.List.list_share failed: {"code":119}'); } }, '/docker/munni/published'), /could not resolve the real path .*SID not found.*not touched/);
  // FileStation may refuse the Core session: with creds, a FileStation session is tried
  const fsOnly = dsm({ 'SYNO.FileStation.List.list_share': (p) => (p._sid === 'SID-FileStation' ? ok(shares) : fail(119)) });
  const core = await dsmSession(CREDS, fsOnly.fetchImpl, { sleepImpl: noWait });
  const viaFs = await resolveLiveDir(core, '/docker/munni/published', { creds: CREDS, fetchImpl: fsOnly.fetchImpl, sleepImpl: noWait });
  assert.equal(viaFs.liveDir, '/volume2/docker/munni');
  assert.ok(fsOnly.calls.some((c) => c.key === 'SYNO.API.Auth.login' && c.params.session === 'FileStation'));
});

test('poller task: created root-owned behind a password-confirm token, every 5 minutes all day, in the live dir next to published; present → untouched; 4800 → retried without monthly_week; an unresolved live dir never rewrites a task', async () => {
  const shares = ok({ shares: [{ name: 'docker', additional: { real_path: '/volume2/docker' } }] });
  const a = dsm({
    'SYNO.FileStation.List.list_share': shares,
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 3, name: 'other', owner: 'root', real_owner: 'root' }] }),
    'SYNO.Core.User.PasswordConfirm.auth': ok({ SynoConfirmPWToken: 'CONFIRM' }),
    'SYNO.Core.TaskScheduler.Root.create': ok({ id: 42 }),
  });
  const created = await ensurePollerTask(CREDS, { publishedPath: 'docker/munni-iac/published', fetchImpl: a.fetchImpl });
  assert.equal(created.state, 'created');
  assert.equal(created.id, 42);
  assert.equal(created.liveDir, '/volume2/docker/munni-iac', 'the share’s real path replaces the FileStation share name');
  const create = a.calls.find((c) => c.key === 'SYNO.Core.TaskScheduler.Root.create');
  assert.equal(create.params.name, POLLER_TASK_NAME);
  assert.equal(create.params.real_owner, 'root');
  assert.equal(create.params.type, 'script');
  assert.equal(create.params.SynoConfirmPWToken, 'CONFIRM');
  assert.equal(create.params.version, '4');
  const schedule = JSON.parse(create.params.schedule);
  assert.equal(schedule.repeat_min, 5);
  assert.equal(schedule.last_work_hour, 23);
  assert.equal(schedule.repeat_date, 1001);
  assert.equal(schedule.week_day, '0,1,2,3,4,5,6');
  const extra = JSON.parse(create.params.extra);
  assert.equal(extra.script, pollerScript('/volume2/docker/munni-iac'));
  assert.equal(extra.script, 'cd "/volume2/docker/munni-iac" && cp apply.sh .apply.run && MUNNI_LIVE_DIR="/volume2/docker/munni-iac" MUNNI_PUBLISHED_DIR="/volume2/docker/munni-iac/published" sh .apply.run', 'quoted cd (share names may hold spaces), both dirs passed — apply.sh guesses nothing');
  const confirm = a.calls.find((c) => c.key === 'SYNO.Core.User.PasswordConfirm.auth');
  assert.equal(confirm.params.password, 'pw');

  const b = dsm({
    'SYNO.FileStation.List.list_share': shares,
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 42, name: POLLER_TASK_NAME, owner: 'root', real_owner: 'root', enable: true }] }),
    'SYNO.Core.TaskScheduler.get': ok({ id: 42, enable: true, extra: { script: pollerScript('/volume2/docker/munni-iac') } }),
  });
  const present = await ensurePollerTask(CREDS, { publishedPath: '/docker/munni-iac/published', fetchImpl: b.fetchImpl });
  assert.equal(present.state, 'present');
  assert.ok(!b.calls.some((c) => c.key.startsWith('SYNO.Core.TaskScheduler.Root')));

  const off = dsm({
    'SYNO.FileStation.List.list_share': shares,
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 42, name: POLLER_TASK_NAME, owner: 'root', real_owner: 'root', enable: false }] }),
    'SYNO.Core.TaskScheduler.get': ok({ id: 42, enable: false, extra: { script: pollerScript('/volume2/docker/munni-iac') } }),
    'SYNO.Core.User.PasswordConfirm.auth': ok({ SynoConfirmPWToken: 'CONFIRM' }),
    'SYNO.Core.TaskScheduler.Root.set': ok({}),
  });
  const reenabled = await ensurePollerTask(CREDS, { publishedPath: '/docker/munni-iac/published', fetchImpl: off.fetchImpl });
  assert.equal(reenabled.state, 'updated');
  const reset = off.calls.find((c) => c.key === 'SYNO.Core.TaskScheduler.Root.set');
  assert.equal(reset.params.id, '42');
  assert.equal(reset.params.enable, 'true', 'a disabled poller is switched back on');

  const c = dsm({
    'SYNO.FileStation.List.list_share': shares,
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 42, name: POLLER_TASK_NAME, owner: 'root', real_owner: 'root' }] }),
    'SYNO.Core.TaskScheduler.get': ok({ id: 42, extra: { script: 'old' } }),
    'SYNO.Core.User.PasswordConfirm.auth': ok({ SynoConfirmPWToken: 'CONFIRM' }),
    'SYNO.Core.TaskScheduler.Root.set': ok({}),
  });
  const updated = await ensurePollerTask(CREDS, { publishedPath: '/docker/munni-iac/published', fetchImpl: c.fetchImpl });
  assert.equal(updated.state, 'updated');
  assert.equal(c.calls.find((x) => x.key === 'SYNO.Core.TaskScheduler.Root.set').params.id, '42');

  // 4800 on the first shape → the same create without monthly_week, with a fresh token
  let attempts = 0;
  const d = dsm({
    'SYNO.FileStation.List.list_share': shares,
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [] }),
    'SYNO.Core.User.PasswordConfirm.auth': ok({ SynoConfirmPWToken: 'CONFIRM' }),
    'SYNO.Core.TaskScheduler.Root.create': (p) => { attempts++; return JSON.parse(p.schedule).monthly_week ? fail(4800) : ok({ id: 7 }); },
  });
  const retried = await ensurePollerTask(CREDS, { publishedPath: 'docker/munni/published', fetchImpl: d.fetchImpl });
  assert.equal(retried.state, 'created');
  assert.equal(attempts, 2);

  const e = dsm({
    'SYNO.FileStation.List.list_share': fail(119),
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 42, name: POLLER_TASK_NAME, owner: 'root', real_owner: 'root' }] }),
    'SYNO.Core.TaskScheduler.get': ok({ id: 42, extra: { script: pollerScript('/volume1/docker/munni') } }),
  });
  const kept = await ensurePollerTask(CREDS, { publishedPath: '/docker/munni/published', fetchImpl: e.fetchImpl, sleepImpl: noWait });
  assert.equal(kept.state, 'present');
  assert.equal(kept.untouched, true);
  assert.equal(kept.liveDir, '/volume1/docker/munni');
  assert.match(kept.detail, /left as it is/);
  assert.ok(!e.calls.some((x) => x.key.startsWith('SYNO.Core.TaskScheduler.Root')), 'never rewritten onto a guess');
  const f = dsm({ 'SYNO.FileStation.List.list_share': fail(119), 'SYNO.Core.TaskScheduler.list': ok({ tasks: [] }) });
  await assert.rejects(ensurePollerTask(CREDS, { publishedPath: '/docker/munni/published', fetchImpl: f.fetchImpl, sleepImpl: noWait }), /could not resolve the real path/);
  await assert.rejects(ensurePollerTask(CREDS, { publishedPath: '', fetchImpl: f.fetchImpl, sleepImpl: noWait }), /inside a shared folder/);
});

test('live dir: apply.sh is uploaded through FileStation (multipart, _sid in the query, file last) and the published folder is created', async () => {
  const a = dsm({
    'SYNO.FileStation.Upload.upload': ok({ file: 'apply.sh' }),
    'SYNO.FileStation.CreateFolder.create': ok({ folders: [] }),
  });
  const out = await ensureLiveDir(CREDS, { publishedPath: '/docker/munni-iac/published', applyScript: '#!/bin/sh\necho hi\n', fetchImpl: a.fetchImpl });
  assert.equal(out.state, 'ready');
  assert.equal(out.liveSharePath, '/docker/munni-iac');
  const login = a.calls.find((c) => c.key === 'SYNO.API.Auth.login');
  assert.equal(login.params.session, 'FileStation');
  const up = a.calls.find((c) => c.key === 'SYNO.FileStation.Upload.upload');
  assert.equal(up.params._sid, 'SID-FileStation');
  assert.ok(/\/webapi\/entry\.cgi\?_sid=SID-FileStation&SynoToken=TOK$/.test(up.url), 'the sid rides the query string, as upload.sh does — and the session’s CSRF token with it (119 without it, found live 2026-09-16)');
  assert.equal(up.init.headers['X-SYNO-TOKEN'], 'TOK', 'the token rides the header too');
  assert.equal(up.init.headers['content-type'], undefined, 'multipart: the boundary is fetch’s to set');
  assert.equal(up.params.path, '/docker/munni-iac');
  assert.equal(up.params.version, '2');
  assert.equal(up.params.create_parents, 'true');
  assert.equal(up.params.overwrite, 'true');
  assert.ok(up.params.file instanceof Blob);
  assert.equal(up.params.file.name, 'apply.sh');
  assert.equal(await up.params.file.text(), '#!/bin/sh\necho hi\n');
  assert.equal([...up.init.body.keys()].at(-1), 'file', 'the file is the last multipart field (FileStation reads the parameters before it)');
  const folder = a.calls.find((c) => c.key === 'SYNO.FileStation.CreateFolder.create');
  assert.equal(folder.params.version, '2');
  assert.deepEqual(JSON.parse(folder.params.folder_path), ['/docker/munni-iac']);
  assert.deepEqual(JSON.parse(folder.params.name), ['published']);
  assert.equal(folder.params.force_parent, 'true');
  assert.equal(folder.params._sid, 'SID-FileStation');
});

test('inspectNas + tlsCovers: read-only views the verify step prints — certificate, bindings, task, live dir', async () => {
  const a = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ id: 'w', desc: 'd;*.d', is_default: true, subject: { common_name: 'd' }, valid_till: 'Dec  9 00:00:00 2036 GMT', services: [{ service: 'u1', subscriber: 'ReverseProxy' }] }] }),
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 9, name: POLLER_TASK_NAME, enable: true }] }),
    'SYNO.FileStation.List.list_share': fail(119),
    'SYNO.Core.AppPortal.ReverseProxy.list': ok({ entries: [{ UUID: 'u1', frontend: { fqdn: 'web.d' } }, { UUID: 'u2', frontend: { fqdn: 'api.d' } }] }),
  });
  const view = await inspectNas(CREDS, { domain: 'd', publishedPath: '/docker/munni/published', hosts: ['web.d', 'api.d', 'admin.d'], fetchImpl: a.fetchImpl, sleepImpl: noWait });
  assert.deepEqual(view.wildcard, { id: 'w', isDefault: true, expired: false, validTill: 'Dec  9 00:00:00 2036 GMT' });
  assert.deepEqual(view.task, { id: 9, enabled: true });
  assert.equal(view.liveDir, null);
  assert.match(view.liveDirError, /could not resolve the real path/);
  assert.deepEqual(view.bindings, { bound: ['web.d'], elsewhere: ['api.d'], noRule: ['admin.d'] });
  const b = dsm({
    'SYNO.Core.Certificate.CRT.list': ok({ certificates: [{ id: 'x', desc: 'd;*.d', is_default: true, valid_till: 'Jan  1 00:00:00 2020 GMT' }] }),
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [] }),
    'SYNO.FileStation.List.list_share': ok({ shares: [{ name: 'docker', additional: { real_path: '/volume1/docker' } }] }),
  });
  const stale = await inspectNas(CREDS, { domain: 'd', publishedPath: '/docker/munni/published', fetchImpl: b.fetchImpl });
  assert.equal(stale.wildcard.expired, true);
  assert.equal(stale.task, null);
  assert.equal(stale.liveDir, '/volume1/docker/munni');
  assert.equal(stale.bindings, null);
  const bad = await tlsCovers('x.example', async () => { throw netErr('ERR_TLS_CERT_ALTNAME_INVALID'); });
  assert.deepEqual(bad, { covers: false, code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  const good = await tlsCovers('x.example', async () => ({ status: 200 }));
  assert.deepEqual(good, { covers: true });
  const dns = await tlsCovers('x.example', async () => { throw netErr('ENOTFOUND'); });
  assert.equal(dns.covers, null);
});

test('certificate: a create DSM answered but lists a moment later is polled, then bound — never "created" without an id; one that never lists fails the step', async () => {
  let n = 0;
  const slow = dsm({
    'SYNO.Core.Certificate.CRT.list': () => ok({ certificates: n++ < 3 ? [] : [{ ...WILD, id: 'soon', is_default: true }] }),
    'SYNO.Core.Certificate.LetsEncrypt.create': ok({}),
    'SYNO.Core.AppPortal.ReverseProxy.list': RULES,
    'SYNO.Core.Certificate.Service.set': ok({}),
  });
  const r = await ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: slow.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait });
  assert.equal(r.state, 'created');
  assert.equal(r.id, 'soon');
  assert.match(r.detail, /requested through DSM and set as default/);
  assert.equal(JSON.parse(slow.calls.find((x) => x.key === 'SYNO.Core.Certificate.Service.set').params.settings)[0].id, 'soon', 'the rules are bound to the certificate that listed late');
  assert.equal(slow.calls.filter((x) => x.key === 'SYNO.Core.Certificate.LetsEncrypt.create').length, 1);
  const never = dsm({ 'SYNO.Core.Certificate.CRT.list': ok({ certificates: [] }), 'SYNO.Core.Certificate.LetsEncrypt.create': ok({}) });
  await assert.rejects(
    ensureWildcardCertificate(CREDS, { domain: 'nas.example', probeHost: 'web.nas.example', email: 'x@y.z', hosts: ['web.nas.example'], fetchImpl: never.fetchImpl, probeImpl: NOT_COVERED, sleepImpl: noWait, pollTries: 2 }),
    /DSM answered, but its list holds no wildcard/,
  );
  assert.ok(!never.calls.some((x) => x.key === 'SYNO.Core.Certificate.Service.set'), 'nothing is bound to a certificate that is not there');
});

test('poller task: a hand-made poller under another name is adopted (renamed, pointed at the resolved dirs), never doubled; the wizard digest carries no host name', async () => {
  const shares = ok({ shares: [{ name: 'docker', additional: { real_path: '/volume1/docker' } }] });
  const a = dsm({
    'SYNO.FileStation.List.list_share': shares,
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 2, name: 'backup', owner: 'root', real_owner: 'root' }, { id: 5, name: 'munni apply', owner: 'root', real_owner: 'root' }] }),
    'SYNO.Core.TaskScheduler.get': (p) => ok(p.id === '5' ? { id: 5, enable: true, extra: { script: 'cd /volume1/docker/munni && cp apply.sh .apply.run && sh .apply.run' } } : { id: 2, extra: { script: 'rsync -a /volume1/photo /volumeUSB1/usbshare' } }),
    'SYNO.Core.User.PasswordConfirm.auth': ok({ SynoConfirmPWToken: 'CONFIRM' }),
    'SYNO.Core.TaskScheduler.Root.set': ok({}),
  });
  const adopted = await ensurePollerTask(CREDS, { publishedPath: '/docker/munni/published', fetchImpl: a.fetchImpl });
  assert.equal(adopted.state, 'adopted');
  // …but a hand-made poller for ANOTHER live dir is another pipeline's: left alone, ours is created beside it
  const other = dsm({
    'SYNO.FileStation.List.list_share': shares,
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 5, name: 'Munni Deploy', owner: 'root', real_owner: 'root' }] }),
    'SYNO.Core.TaskScheduler.get': ok({ id: 5, enable: true, extra: { script: 'cd /volume1/docker/munni && cp apply.sh .apply.run && sh .apply.run' } }),
    'SYNO.Core.User.PasswordConfirm.auth': ok({ SynoConfirmPWToken: 'CONFIRM' }),
    'SYNO.Core.TaskScheduler.Root.create': ok({ id: 8 }),
  });
  const beside = await ensurePollerTask(CREDS, { publishedPath: '/docker/munni-iac/published', fetchImpl: other.fetchImpl });
  assert.equal(beside.state, 'created', 'the legacy poller in /volume1/docker/munni is not ours');
  assert.equal(beside.id, 8);
  assert.ok(!other.calls.some((c) => c.key === 'SYNO.Core.TaskScheduler.Root.set'), 'the other pipeline’s task is never touched');
  assert.equal(adopted.id, 5);
  assert.ok(!a.calls.some((c) => c.key === 'SYNO.Core.TaskScheduler.Root.create'), 'no second poller');
  const set = a.calls.find((c) => c.key === 'SYNO.Core.TaskScheduler.Root.set');
  assert.equal(set.params.id, '5');
  assert.equal(set.params.name, POLLER_TASK_NAME, 'renamed to the managed name');
  assert.equal(JSON.parse(set.params.extra).script, pollerScript('/volume1/docker/munni'));
  // the digest the wizard reads holds flags and counts only — never a host name (the domain is a secret)
  const digest = summarizeNas({ wildcard: { id: 'w', isDefault: true, expired: false, validTill: 'Dec  9 00:00:00 2036 GMT' }, task: { id: 5, enabled: false }, liveDir: '/volume1/docker/munni', liveDirError: null, bindings: { bound: ['web.nas.example'], elsewhere: ['api.nas.example'], noRule: [] } }, 3);
  assert.deepEqual(digest, { dsm: { ok: true }, wildcard: { isDefault: true, expired: false, validTill: 'Dec  9 00:00:00 2036 GMT' }, task: { enabled: false }, liveDir: '/volume1/docker/munni', bindings: { bound: 1, elsewhere: 1, noRule: 0, total: 3 } });
  assert.ok(!JSON.stringify(digest).includes('nas.example'));
});

test('login shapes: when DSM refuses the bootstrap login, every other shape is tried, accepted ones are logged out, and the verdict names each', async () => {
  const seen = [];
  const picky = async (url, init) => {
    const p = Object.fromEntries(new URLSearchParams(init.body));
    seen.push(p);
    if (p.method === 'logout') return { json: async () => ({ success: true }) };
    if (p.api === 'SYNO.Core.Desktop.Initdata') return { json: async () => ok({ Session: { is_admin: String(p._sid).startsWith('S-7') } }) };
    if (p.version === '7' && p.session === 'Core') return { json: async () => fail(402) };
    return { json: async () => ({ success: true, data: { sid: `S-${p.version}-${p.session ?? 'none'}`, ...(new URL(url).searchParams.get('enable_syno_token') === 'yes' ? { synotoken: 'T' } : {}) } }) };
  };
  const shapes = await probeLoginShapes(CREDS, picky);
  assert.equal(shapes.length, LOGIN_SHAPES.length);
  assert.deepEqual(shapes.filter((s) => !s.ok).map((s) => s.code), [402], 'the v7/Core shape is refused with its code');
  assert.equal(shapes.find((s) => s.label.startsWith('v7 entry.cgi, no session')).admin, true, 'every accepted session is asked whether DSM treats it as an administrator');
  assert.equal(shapes.find((s) => s.label.startsWith('v6 session=FileStation')).admin, false);
  assert.ok(shapes.find((s) => s.label.startsWith('v7 entry.cgi, no session')).ok);
  assert.equal(shapes.find((s) => s.label.startsWith('v7 entry.cgi, no session')).token, true, 'a token came back when asked for in the URL');
  assert.equal(shapes.find((s) => s.label.startsWith('v6 session=FileStation')).token, false, 'the upload script never asks in the URL — and the line says so');
  assert.ok(shapes.find((s) => s.label.startsWith('v6 session=FileStation')).ok);
  const logouts = seen.filter((p) => p.method === 'logout');
  assert.equal(logouts.length, shapes.filter((s) => s.ok).length, 'every accepted session is logged out');
  assert.equal(logouts.find((p) => p.version === '6' && p.session === 'FileStation')._sid, 'S-6-FileStation');
  assert.match(describeLoginShapes(shapes), /^v7 entry\.cgi, no session \(bootstrap\): ok \(token, admin\); v7 auth\.cgi, no session: ok \(token, admin\); v7 entry\.cgi \+ device token asked: ok \(token, admin\); v7 entry\.cgi \+ client=browser: ok \(token, admin\); v7 session=Core \(the old bootstrap\): refused 402; v7 session=FileStation: ok \(NO token, admin\); v6 session=FileStation \(upload\.sh\): ok \(NO token, NOT admin\)$/);
  const down = await probeLoginShapes(CREDS, async () => { throw netErr('ECONNREFUSED'); }, LOGIN_SHAPES.slice(0, 1));
  assert.equal(down[0].transport, true);
  assert.match(describeLoginShapes(down), /no answer/);
});

test('call shapes: when a read is refused after an accepted login, sessions made four ways are each carried three ways and every answer is named; one logout per session', async () => {
  const seen = [];
  const strict = async (url, init) => {
    const u = new URL(url);
    const p = Object.fromEntries(new URLSearchParams(init.body));
    seen.push({ url, p, headers: init.headers ?? {} });
    if (p.api === 'SYNO.API.Auth') return { json: async () => ({ success: true, data: { sid: `SID-${u.pathname.split('/').pop()}-${p.format}`, synotoken: 'TOK' } }) };
    // this DSM finds the session by the sid in the query string or the id cookie (never the body) and wants the token in the header or the query
    const sid = u.searchParams.get('_sid') ?? /\bid=([^;]+)/.exec(String(init.headers?.cookie ?? ''))?.[1];
    const tokenOk = u.searchParams.get('SynoToken') === 'TOK' || init.headers?.['X-SYNO-TOKEN'] === 'TOK';
    if (!sid || !tokenOk) return { json: async () => fail(119) };
    // …and grants the Control Panel APIs only to a session made on DSM 7's login path
    return { json: async () => (sid.startsWith('SID-entry.cgi') ? ok({ certificates: [] }) : fail(105)) };
  };
  const list = await probeCallShapes(CREDS, strict);
  assert.equal(list.length, SESSION_SHAPES.length * (1 + CALL_SHAPES.length));
  const verdict = (session, call) => { const x = list.find((y) => y.label === `${session} → ${call}`); return x.ok ? 'ok' : x.code; };
  assert.equal(verdict('entry.cgi format=sid (bootstrap)', 'login'), 'ok');
  assert.equal(verdict('entry.cgi format=sid (bootstrap)', 'sid+token in query + X-SYNO-TOKEN (bootstrap)'), 'ok');
  assert.equal(verdict('entry.cgi format=sid (bootstrap)', 'sid in body + X-SYNO-TOKEN (acme.sh)'), 119, 'a body sid is not found');
  assert.equal(verdict('entry.cgi format=sid (bootstrap)', 'cookie id=sid + X-SYNO-TOKEN (DSM UI)'), 'ok');
  assert.equal(verdict('auth.cgi format=sid', 'sid+token in query + X-SYNO-TOKEN (bootstrap)'), 105, 'a DSM 6-path session is found but not privileged');
  assert.equal(seen.filter((x) => x.p.method === 'login').length, 4, 'one login per session shape');
  assert.equal(seen.filter((x) => x.p.method === 'logout').length, 4, 'and one logout each');
  const text = describeCallShapes(list);
  assert.match(text, /^entry\.cgi format=sid \(bootstrap\): login: ok \(token\); sid\+token in query \+ X-SYNO-TOKEN \(bootstrap\): ok; sid in body \+ X-SYNO-TOKEN \(acme\.sh\): refused 119; cookie id=sid \+ X-SYNO-TOKEN \(DSM UI\): ok\n/);
  assert.match(text, /auth\.cgi format=sid: login: ok \(token\); sid\+token in query \+ X-SYNO-TOKEN \(bootstrap\): refused 105/);
  const s = await dsmSession(CREDS, strict);
  assert.deepEqual(await s.read('SYNO.Core.Certificate.CRT', 1, 'list'), { certificates: [] });
});

test('session facts: what DSM says about a refused session — flags, versions and enum words only, never a free string; one login, one logout', async () => {
  const seen = [];
  const dsm73 = async (url, init) => {
    const p = Object.fromEntries(new URLSearchParams(init.body));
    seen.push(p);
    const r = (data) => ({ json: async () => ({ success: true, data }) });
    if (p.api === 'SYNO.API.Auth' && p.method === 'login') return r({ sid: 'S', synotoken: 'T', account: 'deploy', is_portal_port: false, ik_message: '' });
    if (p.api === 'SYNO.API.Auth') return r({});
    if (p.api === 'SYNO.Core.Desktop.Initdata') return r({ Session: { is_admin: false, user: 'deploy', otp_enforced: true, expire_time: 7 }, ActionPrivilege: { 'SYNO.SDS.AdminCenter': false, note: 'free text' }, AppPrivilege: { 'SYNO.SDS.App.FileStation3.Instance': true }, ServerTime: 1 });
    if (p.api === 'SYNO.API.Info') return r({ 'SYNO.Core.Certificate.CRT': { minVersion: 1, maxVersion: 1 }, 'SYNO.API.Auth': { minVersion: 1, maxVersion: 7 }, 'SYNO.Core.OTP.EnforcePolicy': { minVersion: 1, maxVersion: 1 }, 'SYNO.Core.OTP': { minVersion: 1, maxVersion: 2 }, 'SYNO.Core.User': { minVersion: 1, maxVersion: 1 } });
    if (p.api === 'SYNO.Core.OTP.EnforcePolicy') return { json: async () => fail(105) };
    if (p.api === 'SYNO.Core.OTP') return r({ enforce_option: 'admin', enabled: true, users: ['secret name'], mail: 'x@y.z' });
    return { json: async () => fail(102) };
  };
  const facts = await probeSessionFacts(CREDS, dsm73);
  assert.deepEqual(facts.loginKeys, ['account', 'ik_message', 'is_portal_port', 'sid', 'synotoken']);
  assert.deepEqual(facts.initdata.sessionKeys, ['expire_time', 'is_admin', 'otp_enforced', 'user']);
  assert.deepEqual(facts.initdata.session, { is_admin: false, otp_enforced: true, expire_time: 7 }, 'the session flags, no user name');
  assert.deepEqual(facts.initdata.actionPrivilege, { 'SYNO.SDS.AdminCenter': false }, 'free text is dropped');
  assert.deepEqual(facts.initdata.appPrivilege, { 'SYNO.SDS.App.FileStation3.Instance': true });
  assert.equal(facts.apis['SYNO.Core.Certificate.CRT'], '1-1');
  assert.equal(facts.apis['SYNO.Core.TaskScheduler'], 'absent');
  assert.deepEqual(facts.otp, { 'SYNO.Core.OTP v2': { enforce_option: 'admin', enabled: true }, 'SYNO.Core.OTP.EnforcePolicy v1': 'error 105' }, 'every 2FA-related API is read with its newest version; enum words stay, lists and addresses go');
  assert.equal(seen.find((p) => p.api === 'SYNO.Core.OTP').version, '2');
  assert.ok(!JSON.stringify(facts).includes('deploy') && !JSON.stringify(facts).includes('secret name') && !JSON.stringify(facts).includes('x@y.z'), 'no free string leaves the NAS');
  assert.equal(seen.filter((p) => p.method === 'login').length, 1);
  assert.equal(seen.filter((p) => p.method === 'logout').length, 1);
});

test('poller log: the last lines of <live>/deploy.log come through FileStation as the raw file (sid + token in the query, token in the header); a missing log is DSM\'s error, not an empty tail', async () => {
  const seen = [];
  const nas = (logText) => async (url, init) => {
    const u = new URL(url);
    const p = { ...Object.fromEntries(u.searchParams), ...Object.fromEntries(new URLSearchParams(init?.body ?? '')) };
    seen.push({ p, headers: init?.headers ?? {} });
    if (p.api === 'SYNO.API.Auth' && p.method === 'login') return { json: async () => ({ success: true, data: { sid: 'FS', synotoken: 'TOK' } }) };
    if (p.api === 'SYNO.API.Auth') return { json: async () => ({ success: true }) };
    if (p.api === 'SYNO.FileStation.Download') return { text: async () => (logText ?? JSON.stringify({ success: false, error: { code: 408 } })) };
    return { json: async () => fail(102) };
  };
  const text = Array.from({ length: 20 }, (_, i) => `2026-09-16 15:1${i % 10}:00 line ${i + 1}`).join('\n') + '\n';
  const log = await readPollerLog(CREDS, { publishedPath: '/docker/munni-iac/published', fetchImpl: nas(text), lines: 3 });
  assert.equal(log.path, '/docker/munni-iac/deploy.log', 'the log sits in the live dir, the parent of the published folder');
  assert.deepEqual(log.lines, ['2026-09-16 15:17:00 line 18', '2026-09-16 15:18:00 line 19', '2026-09-16 15:19:00 line 20']);
  const dl = seen.find((x) => x.p.api === 'SYNO.FileStation.Download');
  assert.equal(dl.p.mode, 'open');
  assert.equal(dl.p.path, '["/docker/munni-iac/deploy.log"]');
  assert.equal(dl.p._sid, 'FS');
  assert.equal(dl.p.SynoToken, 'TOK');
  assert.equal(dl.headers['X-SYNO-TOKEN'], 'TOK');
  assert.equal(seen.find((x) => x.p.method === 'login').p.session, 'FileStation', 'a FileStation session reads files');
  assert.equal(seen.filter((x) => x.p.method === 'logout').length, 1);
  await assert.rejects(readPollerLog(CREDS, { publishedPath: '/docker/munni-iac/published', fetchImpl: nas(null) }), /"code":408/);
});

import { readLiveFile } from '../modules/dsm.mjs';
test('readLiveFile: the stamp marker of the live dir comes through FileStation raw — what after-apply waits for', async () => {
  const nas = async (url, init) => {
    const u = new URL(url);
    const p = { ...Object.fromEntries(u.searchParams), ...Object.fromEntries(new URLSearchParams(init?.body ?? '')) };
    if (p.api === 'SYNO.API.Auth' && p.method === 'login') return { json: async () => ({ success: true, data: { sid: 'FS', synotoken: 'TOK' } }) };
    if (p.api === 'SYNO.API.Auth') return { json: async () => ({ success: true }) };
    if (p.api === 'SYNO.FileStation.Download') return { text: async () => (p.path === '["/docker/munni-iac/.applied_version_iac_prod"]' ? 'abc123\n' : JSON.stringify({ success: false, error: { code: 408 } })) };
    return { json: async () => fail(102) };
  };
  const r = await readLiveFile(CREDS, { publishedPath: '/docker/munni-iac/published', file: '.applied_version_iac_prod', fetchImpl: nas });
  assert.equal(r.path, '/docker/munni-iac/.applied_version_iac_prod');
  assert.equal(r.text.trim(), 'abc123');
  await assert.rejects(readLiveFile(CREDS, { publishedPath: '/docker/munni-iac/published', file: 'missing', fetchImpl: nas }), /"code":408/);
  // DSM answers a missing file with its HTML error page — that is not content
  const html = async (url, init) => {
    const p = { ...Object.fromEntries(new URL(url).searchParams), ...Object.fromEntries(new URLSearchParams(init?.body ?? '')) };
    if (p.api === 'SYNO.API.Auth') return { json: async () => ({ success: true, data: { sid: 'FS', synotoken: 'TOK' } }) };
    return { status: 404, text: async () => '<!DOCTYPE html><html><body>Not found</body></html>' };
  };
  await assert.rejects(readLiveFile(CREDS, { publishedPath: '/docker/munni-iac/published', file: '.applied_version_iac_staging', fetchImpl: html }), /no such file .*\.applied_version_iac_staging/);
});

import { removeReverseProxy, removePollerTask, removeLiveDir, requestRemoval } from '../modules/dsm.mjs';
test('cleanup: the stack\'s rules go by uuid, the poller task by id (root API as the fallback), the live dir through FileStation, and a removal is a stamp reading "remove"', async () => {
  const a = dsm({
    'SYNO.Core.AppPortal.ReverseProxy.list': ok({ entries: [{ UUID: 'u1', frontend: { fqdn: H.web } }, { UUID: 'u2', frontend: { fqdn: H.api } }, { UUID: 'u9', frontend: { fqdn: 'munni-staging-nas.nas.example' } }] }),
    'SYNO.Core.AppPortal.ReverseProxy.delete': ok({}),
  });
  const rules = await removeReverseProxy(stack, CREDS, a.fetchImpl);
  assert.deepEqual(rules, { removed: [H.web, H.api], absent: [H.admin, H.lab, H.logto, H.logtoAdmin] });
  assert.deepEqual(a.calls.filter((c) => c.key === 'SYNO.Core.AppPortal.ReverseProxy.delete').map((c) => c.params.uuids), ['["u1"]', '["u2"]'], 'never the other rule');
  const t = dsm({
    'SYNO.Core.TaskScheduler.list': ok({ tasks: [{ id: 42, name: POLLER_TASK_NAME, owner: 'root', real_owner: 'root' }] }),
    // DSM 7.3's own 4800 message: "tasks must be an array of {id, real_owner}"
    // v4 has no delete (103); the version that has it wants tasks=[{id, real_owner}]
    'SYNO.Core.TaskScheduler.delete': (p) => (p.version === '4' ? fail(103) : (p.tasks === '[{"id":42,"real_owner":"root"}]' ? ok({}) : fail(4800, { errors: { msg: 'tasks must be an array of {id, real_owner}' } }))),
  });
  const task = await removePollerTask(CREDS, { fetchImpl: t.fetchImpl });
  assert.equal(task.state, 'removed');
  assert.match(task.detail, /v3\)$/, 'the sweep stops at the first version that has the method');
  assert.deepEqual(t.calls.filter((c) => c.key === 'SYNO.Core.TaskScheduler.delete').map((c) => c.params.version), ['4', '3'], 'downwards from the newest, every call in DSM\'s shape');
  assert.ok(!t.calls.some((c) => c.key === 'SYNO.Core.User.PasswordConfirm.auth'), 'no password confirm for a delete');
  assert.match(dsmAdvice(new Error('DSM x failed: {"code":103}')), /method does not exist/);
  const none = dsm({ 'SYNO.Core.TaskScheduler.list': ok({ tasks: [] }) });
  assert.equal((await removePollerTask(CREDS, { fetchImpl: none.fetchImpl })).state, 'absent');
  const fs = dsm({ 'SYNO.FileStation.Delete.delete': ok({}) });
  const dir = await removeLiveDir(CREDS, { publishedPath: '/docker/munni-iac/published', fetchImpl: fs.fetchImpl });
  assert.equal(dir.state, 'removed');
  const del = fs.calls.find((c) => c.key === 'SYNO.FileStation.Delete.delete');
  assert.equal(del.params.path, '["/docker/munni-iac"]', 'the live dir, not only the published folder');
  assert.equal(del.params._sid, 'SID-FileStation');
  const up = dsm({ 'SYNO.FileStation.Upload.upload': ok({}) });
  const req = await requestRemoval(CREDS, { publishedPath: '/docker/munni-iac/published', stamp: 'VERSION_IAC_STAGING', fetchImpl: up.fetchImpl });
  assert.equal(req.state, 'requested');
  const upload = up.calls.find((c) => c.key === 'SYNO.FileStation.Upload.upload');
  assert.equal(upload.params.path, '/docker/munni-iac/published');
  assert.equal(await upload.init.body.get('file').text(), 'remove\n');
});

import { publishFiles } from '../modules/dsm.mjs';
test('publishFiles: files go into the published folder in the order given — a request\'s stamp after what it names — through one session that is closed again', async () => {
  const up = dsm({ 'SYNO.FileStation.Upload.upload': ok({}) });
  const r = await publishFiles(CREDS, { publishedPath: '/docker/munni-iac/published', files: [{ name: 'restore-munni-iac-prod.key', content: 'KEY\n' }, { name: 'RESTORE_IAC_PROD', content: 'ID=20261226120000\n' }], fetchImpl: up.fetchImpl });
  assert.equal(r.state, 'published');
  const uploads = up.calls.filter((c) => c.key === 'SYNO.FileStation.Upload.upload');
  assert.deepEqual(uploads.map((c) => c.init.body.get('file').name), ['restore-munni-iac-prod.key', 'RESTORE_IAC_PROD']);
  assert.ok(uploads.every((c) => c.params.path === '/docker/munni-iac/published'));
  assert.equal(await uploads[0].init.body.get('file').text(), 'KEY\n');
  assert.equal(up.calls.filter((c) => c.key === 'SYNO.API.Auth.login').length, 1);
  assert.ok(up.calls.some((c) => c.key === 'SYNO.API.Auth.logout'), 'the session is closed');
  assert.ok(!r.detail.includes('KEY'), 'what is said about it names the files, never what they hold');
});

test('systemInfo (#420): the host\'s memory and model from SYNO.Core.System, through a session that is closed again; a missing size reads as null', async () => {
  const box = dsm({ 'SYNO.Core.System.info': { success: true, data: { ram_size: 8192, model: 'DS923+' } } });
  assert.deepEqual(await systemInfo(CREDS, { fetchImpl: box.fetchImpl, sleepImpl: noWait }), { ramMb: 8192, model: 'DS923+' });
  assert.ok(box.calls.some((c) => c.key === 'SYNO.API.Auth.logout'), 'the session is closed');
  const bare = dsm({ 'SYNO.Core.System.info': { success: true, data: { model: 'DS223' } } });
  assert.deepEqual(await systemInfo(CREDS, { fetchImpl: bare.fetchImpl, sleepImpl: noWait }), { ramMb: null, model: 'DS223' });
});
