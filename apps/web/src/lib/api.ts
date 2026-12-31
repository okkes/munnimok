import { noticeAccountPaused } from '@/app/accountPause';
import { config } from '@/app/config';
import { getAccessToken, waitForAuthReady } from '@/app/authToken';
import { readSessionIdentity } from '@/app/session';
import { isSessionExpired } from '@/app/sessionExpiry';
import { CLIENT_OUTDATED, CLIENT_PROTOCOL, PROTOCOL_HEADER, protocolIssueFor } from './protocol';
import type { ProtocolIssue } from './protocol';
import { getDeviceId } from '@/db/device';
import { isNativeApp } from './platform';
import { scrubUrl } from './scrubUrl';
import { reach } from './unreachable';

function devicePlatform(): string {
  if (!isNativeApp()) return 'web';
  return /Android/i.test(navigator.userAgent) ? 'android' : 'ios';
}

/** every request names the calling device, its platform and the build's protocol: the server refuses device-less calls
 *  with 401 {device-required} and a sync request without a current protocol with 426 {client-outdated} */
export function deviceHeaders(): Record<string, string> {
  return { 'X-Munni-Device': getDeviceId(), 'X-Munni-Platform': devicePlatform(), [PROTOCOL_HEADER]: String(CLIENT_PROTOCOL) };
}

// the server's minimum only ever rises: a build it refused once stays refused until the page loads a newer one, also
// through a round whose question to /health gets no answer
let refusedAsOutdated = false;

/** a 426 client-outdated is the server's own word that this build is too old: the update screen takes over from there */
export async function noticeClientOutdated(response: Response): Promise<void> {
  if (response.status !== 426) return;
  const body = await response.clone().json().catch(() => null);
  if ((body as { error?: string } | null)?.error === CLIENT_OUTDATED) refusedAsOutdated = true;
}

/** a 410 device-revoked from any endpoint means another device revoked this one (disconnect = wipe): data.tsx erases it */
export async function noticeDeviceRevoked(response: Response): Promise<void> {
  if (response.status !== 410) return;
  const body = await response.clone().json().catch(() => null);
  if ((body as { error?: string } | null)?.error === 'device-revoked') {
    globalThis.dispatchEvent(new CustomEvent('munni:device-revoked'));
  }
}

function assertNetworkAllowed(): void {
  const identity = readSessionIdentity();
  // the local-first law at the choke point: demo/offline identities never touch the network, whatever a screen forgets
  // to gate; signed out (null) stays allowed for login provisioning
  if (identity && identity.kind !== 'user') {
    throw new Error('local-only identity — API access denied');
  }
}

// one breadcrumb per page: a refused session is named once, however many background calls hit the 401
let handlingAuthExpiry = false;

/** test seam */
export function resetAuthExpiryGuard(): void {
  handlingAuthExpiry = false;
}

// a fresh token still refused: the session is spent (IdP restart, revocation), retrying is useless
// local-first: nobody is logged out or wiped; the offline banner offers Sign in (#222), near app open OIDC re-mints silently
// a breadcrumb, not an event (GlitchTip 7/13/14): a sign-in that then fails reports from where it fails
async function noteSessionRefused(): Promise<void> {
  if (!handlingAuthExpiry) {
    handlingAuthExpiry = true;
    console.warn('session refused: double 401 on a fresh token — asking for a sign-in, nothing logged out');
  }
  const { markSessionExpired, attemptSilentReentry } = await import('@/app/sessionExpiry');
  if (!markSessionExpired()) return;
  const { oidcSignIn } = await import('@/app/authToken');
  const { callbackUri } = await import('@/features/auth/logto');
  void attemptSilentReentry(() => oidcSignIn(callbackUri()).then(() => undefined)).catch(() => undefined);
}

// a stalled connection (a captive portal, a proxy that never answers) left a screen waiting for good. Generous: the
// API waits up to a minute on a connector, and a receipt photo read takes its time
export const API_REQUEST_LIMIT_MS = 90_000;

function withinLimit(own: AbortSignal | null | undefined, limitMs: number | null): AbortSignal | undefined {
  if (limitMs === null || typeof AbortSignal.timeout !== 'function') return own ?? undefined;
  const limit = AbortSignal.timeout(limitMs);
  if (!own) return limit;
  // a WebKit without AbortSignal.any keeps the caller's own signal
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([own, limit]) : own;
}

/** the server's whole answer, whatever its status. No answer (the time limit, no network, a connection cut off) throws
 *  `UnreachableError`; a request the caller's own signal cancelled throws what it was cancelled with */
export async function apiFetch(
  path: string,
  init: RequestInit = {},
  opts?: {
    /** #281: statuses a caller handles as a designed branch (e.g. the /feeds 409 personal-feed fallback): not reported */
    expectStatuses?: readonly number[];
    /** the relay speaks for a PARTY: its 401 is the party's lapsed login, never munni's session: no retry, no expiry mark */
    partyAuth?: boolean;
    /** null for a response that stays open on purpose (a stream): the limit would cut its body */
    limitMs?: number | null;
  },
): Promise<Response> {
  assertNetworkAllowed();
  const identity = readSessionIdentity();
  /** signed in through Logto: the only identity that carries a bearer and can lose its session */
  const oidcUser = identity?.kind === 'user' && !identity.testAuth;
  // cold-start guard: screens fire requests before Logto restores the session; those went out bearer-less, hit 401 twice
  // and logged the user out, wiping a healthy refresh token, on every app update. Wait for the restore
  if (oidcUser) await waitForAuthReady();
  // #654: a session known to be gone asks the server nothing — the answer is the 401 it would give
  if (oidcUser && isSessionExpired()) return new Response(null, { status: 401 });
  const limitMs = opts?.limitMs === undefined ? API_REQUEST_LIMIT_MS : opts.limitMs;
  const work = `${init.method ?? 'GET'} ${scrubUrl(path)}`;
  let sentBearer = false;
  const attempt = async (): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('Content-Type', 'application/json');
    for (const [name, value] of Object.entries(deviceHeaders())) headers.set(name, value);
    if (identity?.kind === 'user') {
      if (identity.testAuth) headers.set('X-User-Sub', identity.sub);
      else {
        const token = await getAccessToken();
        sentBearer = !!token;
        if (token) headers.set('Authorization', `Bearer ${token}`);
      }
    }
    const signal = withinLimit(init.signal, limitMs);
    return reach(work, () => fetch(`${config.apiUrl}${path}`, { ...init, headers, signal }), { own: init.signal, stream: limitMs === null });
  };
  let response = await attempt();
  await noticeDeviceRevoked(response);
  await noticeAccountPaused(response);
  if (response.status === 401 && oidcUser && !opts?.partyAuth) {
    response = await attempt();
    // a 401 WITHOUT a bearer proves nothing about the refresh token —
    // only a rejected real token means the session is truly dead
    if (response.status === 401 && sentBearer) await noteSessionRefused();
  }
  // #186: unexpected answers reach GlitchTip from here; 401/403/410 have own handlers, plain 4xx are the caller's business
  // 500 and 409 are "should not happen"; 502/503/504 are a gateway's or restart's answer, left to the callers' retry UI
  if ((response.status === 500 || response.status === 409) && !opts?.expectStatuses?.includes(response.status)) {
    const { reportWarning } = await import('@/lib/report');
    // the route only: a query or an id would carry what a person typed or owns, and split one fault into many issues
    reportWarning('api', `apiFetch ${work} -> ${response.status}`, { status: response.status });
  }
  return response;
}

export interface ApiCapabilities {
  push?: boolean;
  vapidPublicKey?: string;
  /** logo.dev brand search proxy configured server-side */
  logos?: boolean;
  /** #521: the API searches the web for pictures (Brave Search key configured) */
  imageSearch?: boolean;
  /** #567: the API has a vision model read receipt photos (the reader's key configured) */
  receiptAi?: boolean;
  /** the version of the reader's own category list: an answer said against another may be asked again */
  receiptAiCatalog?: string;
  /** sign-up is closed: accounts come from invitation links (Logto's magic link, /invite) */
  inviteOnly?: boolean;
  /** the connector relay is mapped; false: every `/connectors` address answers "not found" */
  connectors?: boolean;
}

let capabilities: ApiCapabilities | null = null;
let protocolIssue: ProtocolIssue | null = null;

/** test seam: the per-page-load cache must not leak between test cases */
export function resetApiCapabilitiesCache(): void {
  capabilities = null;
  protocolIssue = null;
  refusedAsOutdated = false;
}

export const getProtocolIssue = (): ProtocolIssue | null => (refusedAsOutdated ? CLIENT_OUTDATED : protocolIssue);

/** false until /health has answered: an empty answer from getApiCapabilities then means "could not ask", not "offers nothing" */
export const apiCapabilitiesKnown = (): boolean => capabilities !== null;

// the start of the app must not hang on a server that is away; a sync round gets what each of its requests gets,
// or a slow line ends every round at this question while the sync itself would have gone through
const START_HEALTH_LIMIT_MS = 3000;
const ROUND_HEALTH_LIMIT_MS = 30_000;

/** null: the question got no answer, and nothing is cached — the next caller asks again */
async function askHealth(limitMs = START_HEALTH_LIMIT_MS): Promise<ApiCapabilities | null> {
  const identity = readSessionIdentity();
  // offline identities ask no server anything, and nothing is kept in case a user signs in later
  if (identity && identity.kind !== 'user') return null;
  try {
    const res = await reach('GET /health', () => fetch(`${config.apiUrl}/health`, { signal: AbortSignal.timeout(limitMs) }));
    // a refusal carries no version and no features: read as an answer, it would switch every feature off for this page
    if (!res.ok) return null;
    const body = (await res.json()) as {
      capabilities?: ApiCapabilities;
      protocol: number;
      minClientProtocol: number;
    };
    protocolIssue = protocolIssueFor(body);
    capabilities = body.capabilities ?? {};
    return capabilities;
  } catch {
    return null;
  }
}

/** what the server offers; "no features" while it could not be asked (booted offline, an identity without a server) */
export async function getApiCapabilities(): Promise<ApiCapabilities> {
  return capabilities ?? (await askHealth()) ?? {};
}

/** a sync round's version question (#752), asked afresh each time: an updated server lifts its own block, and what the
 *  server refused stays refused. Null when it got no answer — no verdict, so the round does not sync on it */
export async function refreshApiCapabilities(): Promise<ApiCapabilities | null> {
  capabilities = null;
  protocolIssue = null;
  return askHealth(ROUND_HEALTH_LIMIT_MS);
}
