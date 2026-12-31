import { config } from '@/app/config';
import { apiCapabilitiesKnown, apiFetch, getApiCapabilities } from '@/lib/api';
import { isNativeApp } from '@/lib/platform';
import { KEY_HEADER, sendChange } from '@/lib/serverChange';
import type { ChangeOutcome } from '@/lib/serverChange';
import { isUnreachable } from '@/lib/unreachable';
import type { DeviceClass } from './manifestForm';
import type {
  AgentView,
  BindingView,
  Catalogue,
  ConnectionAccountLink,
  EnrollmentView,
  ErrorEnvelope,
  JobView,
  LiveFrame,
  LiveInputEvent,
  LookupOption,
  PrivateAgentRequest,
  PrivateAgentStatus,
  RelayInfo,
  SessionView,
  SyncOutcome,
} from './types';

// the relay's client (docs/connectors/relay.md): the munni API's `/connectors/*` mints the subject and binds sessions
// to the user; demo and offline identities never reach here (apiFetch refuses them)

export class ConnectorError extends Error {
  constructor(
    readonly status: number,
    readonly envelope: ErrorEnvelope,
    /** #441 L1: the failed job whose last picture waits on the person's word */
    readonly artifactsJobId?: string,
  ) {
    super(`connector ${envelope.code} (${status})`);
    this.name = 'ConnectorError';
  }
}

const AWAY: ReadonlySet<number> = new Set([502, 503, 504]);
/** a look at a run that got no answer, or a gateway's: it says nothing about the run, whose own failure comes in its view */
export const relayAway = (err: unknown): boolean =>
  isUnreachable(err) || (err instanceof ConnectorError && (AWAY.has(err.status) || err.envelope.code === UNREACHABLE.code));

/** what a screen says when munni itself could not be reached, or broke off: no party had a word in it */
export const UNREACHABLE: ErrorEnvelope = {
  code: 'munni_unavailable',
  retriable: true,
  userAction: 'wait',
  messageKey: 'connect.error.munni_unavailable',
};

/** what the person is told about a request that failed; `otherwise` for a fault of ours */
export const failureOf = (err: unknown, otherwise: ErrorEnvelope): ErrorEnvelope => {
  if (err instanceof ConnectorError) return err.envelope;
  return isUnreachable(err) ? UNREACHABLE : otherwise;
};

export const deviceClass = (): DeviceClass => (isNativeApp() ? 'native' : 'web');

const BASE = '/connectors';

/** a phone that slept mid-request must not hang the job follow for ever (prod 2026-10-06) */
const POLL_TIMEOUT_MS = 20_000;
/** a courtesy to the relay, said again another time: nobody waits long for it */
const STORED_TIMEOUT_MS = 5_000;

/** a failed answer that is not the envelope (a validation problem, a bare 404) still speaks it */
function envelopeOf(status: number, body: unknown, retryAfter: string | null): ErrorEnvelope {
  const error = (body as { error?: unknown } | null)?.error;
  if (error && typeof error === 'object' && 'code' in error) return error as ErrorEnvelope;
  // munni's own limit answers without an envelope: a pause to wait out, never a failure for the bell
  if (status === 429) {
    const seconds = Number(retryAfter);
    return { code: 'rate_limited', retriable: true, userAction: 'wait', messageKey: 'connect.error.rate_limited', retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null };
  }
  // the relay names a party's failure, and a session it does not know, in its envelope: a 5xx or a 404 without one is a
  // gateway's in front of a server that restarts, and says nothing about a sign-in
  if (status >= 500 || status === 404) return UNREACHABLE;
  return { code: 'invalid_request', retriable: false, userAction: 'none', messageKey: 'connect.error.invalid_request' };
}

const NOT_OFFERED: ErrorEnvelope = { code: 'unsupported_resource', retriable: false, userAction: 'none', messageKey: 'connect.error.unsupported_resource' };

// a server without the relay answers each of its addresses "not found": its /health says so once, and this page asks
// none of them again. Undefined until a /health answer was read
let relayOff: boolean | undefined;

async function refuseWithoutRelay(): Promise<void> {
  if (relayOff === undefined) {
    const said = await getApiCapabilities();
    if (apiCapabilitiesKnown()) relayOff = said.connectors === false;
  }
  if (relayOff) throw new ConnectorError(404, NOT_OFFERED);
}

async function call<T>(path: string, init: RequestInit = {}, limitMs?: number): Promise<{ status: number; body: T }> {
  await refuseWithoutRelay();
  const headers = new Headers(init.headers);
  headers.set('X-Device-Class', deviceClass());
  // a party that cannot be reached answers 503 by design — the choke
  // point must not file it as an unexpected server answer
  const response = await apiFetch(`${BASE}${path}`, { ...init, headers }, { expectStatuses: [503], partyAuth: true, limitMs });
  const body = (await response.json().catch(() => null)) as T;
  if (!response.ok) throw new ConnectorError(response.status, envelopeOf(response.status, body, response.headers.get('Retry-After')));
  return { status: response.status, body };
}

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

/** an option's value as the logo route takes it: base64url of the UTF-8 bytes, unpadded (a value may carry `|` or spaces) */
export const lookupToken = (value: string): string => {
  const padded = btoa(String.fromCodePoint(...new TextEncoder().encode(value))).replaceAll('+', '-').replaceAll('/', '_');
  let end = padded.length;
  while (end > 0 && padded[end - 1] === '=') end -= 1;
  return padded.slice(0, end);
};

export interface LoginBody {
  connectionId: string;
  inputs?: Record<string, string>;
  config?: Record<string, string>;
  credentialBundle?: string;
  label?: string;
  preferAgent?: string;
  idempotencyKey?: string;
}

export interface SyncBody {
  connectionId: string;
  bundle: string;
  /** yyyy-mm-dd; absent = the party's full history window */
  since?: string;
  /** yyyy-mm-dd: a pass over older history (#460), up to this day */
  until?: string;
}

export type SyncAnswer = { accepted: false; outcome: SyncOutcome } | { accepted: true; job: JobView };

export const connectorApi = {
  /** what this environment runs; null when the relay is not mapped at all */
  async info(): Promise<RelayInfo | null> {
    try {
      return (await call<RelayInfo>('')).body;
    } catch (err) {
      if (err instanceof ConnectorError && err.status === 404) return null;
      throw err;
    }
  },

  async catalogue(etag: string | null): Promise<{ catalogue: Catalogue; etag: string | null } | null> {
    await refuseWithoutRelay();
    const headers = new Headers({ 'X-Device-Class': deviceClass() });
    if (etag) headers.set('If-None-Match', etag);
    const response = await apiFetch(`${BASE}/providers`, { headers }, { expectStatuses: [503] });
    if (response.status === 304) return null;
    const body = (await response.json().catch(() => null)) as Catalogue | null;
    if (!response.ok || !body) throw new ConnectorError(response.status, envelopeOf(response.status, body, response.headers.get('Retry-After')));
    return { catalogue: body, etag: response.headers.get('ETag') };
  },

  /** #524: which accounts each of the caller's connections reaches — per person, unlike an account row's last-fetcher stamp */
  async accounts(): Promise<ConnectionAccountLink[]> {
    return (await call<ConnectionAccountLink[]>('/accounts')).body;
  },

  async sessions(): Promise<BindingView[]> {
    return (await call<BindingView[]>('/sessions')).body;
  },

  /** what a party lists for a lookup field (§15), searched as the person types; the step's other values ride along as the party's context */
  async options(provider: string, field: string, query: string, context: Readonly<Record<string, string>>): Promise<LookupOption[]> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(context)) if (value) params.set(key, value);
    params.set('q', query);
    return (await call<{ options: LookupOption[] }>(`/${provider}/options/${field}?${params.toString()}`)).body.options;
  },

  /** an option's logo, vendored by the platform: an image tag fetches it, so the address is absolute and the route asks no credentials */
  optionLogoUrl(provider: string, field: string, value: string): string {
    // #655: the query makes it an address no browser holds yet — an answer kept for its month from before the route
    // named its CORS header is refused whenever a picture's pixels are read
    return `${config.apiUrl}${BASE}/${provider}/options/${field}/${lookupToken(value)}/logo?cors=1`;
  },

  /** 200 = settled with the bundle attached, 202 = a run to follow */
  async startLogin(provider: string, body: LoginBody): Promise<{ settled: boolean; view: SessionView }> {
    const { status, body: view } = await call<SessionView>(`/${provider}/login`, json(body));
    return { settled: status === 200, view };
  },

  async login(provider: string, sessionId: string): Promise<SessionView> {
    return (await call<SessionView>(`/${provider}/login/${sessionId}`)).body;
  },

  async answer(provider: string, sessionId: string, challengeId: string, value: string): Promise<SessionView> {
    return (await call<SessionView>(`/${provider}/login/${sessionId}/answer`, json({ challengeId, value }))).body;
  },

  async cancel(provider: string, sessionId: string): Promise<SessionView> {
    return (await call<SessionView>(`/${provider}/login/${sessionId}/cancel`, { method: 'POST' })).body;
  },

  async challengeImage(provider: string, sessionId: string, challengeId: string): Promise<Blob | null> {
    const response = await apiFetch(`${BASE}/${provider}/login/${sessionId}/challenges/${challengeId}/image`, {
      headers: { 'X-Device-Class': deviceClass() },
    });
    return response.ok ? response.blob() : null;
  },

  /** the newest live frame past `after`; null when there is none yet */
  async liveFrame(provider: string, sessionId: string, challengeId: string, after: number): Promise<LiveFrame | null> {
    const response = await apiFetch(
      `${BASE}/${provider}/login/${sessionId}/challenges/${challengeId}/live/frame?after=${after}`,
      { headers: { 'X-Device-Class': deviceClass() } },
      { expectStatuses: [503] },
    );
    if (response.status === 204) return null;
    if (!response.ok) throw new ConnectorError(response.status, envelopeOf(response.status, await response.json().catch(() => null), response.headers.get('Retry-After')));
    const [width, height] = (response.headers.get('X-Live-Size') ?? '390x844').split('x').map(Number);
    // a relay that lost the sequence header hands back the caller's own mark: the view polls at its idle pace instead of
    // asking again at once (the storm of 2026-10-01)
    const sequenceHeader = response.headers.get('X-Live-Sequence');
    return {
      sequence: sequenceHeader ? Number(sequenceHeader) : after,
      width: width || 390,
      height: height || 844,
      origin: response.headers.get('X-Live-Origin') ?? undefined,
      blob: await response.blob(),
    };
  },

  /** #429: one response carrying every picture past `after` as it is taken (read by liveStream.ts) */
  async liveStream(provider: string, sessionId: string, challengeId: string, after: number, signal: AbortSignal): Promise<Response> {
    const response = await apiFetch(
      `${BASE}/${provider}/login/${sessionId}/challenges/${challengeId}/live/stream?after=${after}`,
      { headers: { 'X-Device-Class': deviceClass(), Accept: 'text/event-stream' }, signal },
      { expectStatuses: [503], limitMs: null },
    );
    if (!response.ok) throw new ConnectorError(response.status, envelopeOf(response.status, await response.json().catch(() => null), response.headers.get('Retry-After')));
    return response;
  },

  async liveInput(provider: string, sessionId: string, challengeId: string, events: LiveInputEvent[]): Promise<void> {
    await call<unknown>(`/${provider}/login/${sessionId}/challenges/${challengeId}/live/input`, json({ events }));
  },

  /** resume, fetch, ingest, acknowledge — or a job when the fetch outran its window */
  async sync(provider: string, body: SyncBody): Promise<SyncAnswer> {
    const { status, body: answer } = await call<SyncOutcome & JobView>(`/${provider}/sync`, json(body));
    return status === 202 ? { accepted: true, job: answer } : { accepted: false, outcome: answer };
  },

  async job(provider: string, jobId: string): Promise<JobView> {
    return (await call<JobView>(`/${provider}/jobs/${jobId}`, {}, POLL_TIMEOUT_MS)).body;
  },

  async answerJob(provider: string, jobId: string, challengeId: string, value: string): Promise<JobView> {
    return (await call<JobView>(`/${provider}/jobs/${jobId}/answer`, json({ challengeId, value }))).body;
  },

  /** #441 L1: the person says the people who run munni may see what a failed run left behind; the control plane keeps it a month */
  async shareArtifacts(provider: string, jobId: string): Promise<void> {
    await call<unknown>(`/${provider}/jobs/${jobId}/artifacts/share`, { method: 'POST' });
  },

  async declineArtifacts(provider: string, jobId: string): Promise<void> {
    await call<unknown>(`/${provider}/jobs/${jobId}/artifacts`, { method: 'DELETE' });
  },

  /** ingests the job's page once it succeeded and walks on to the resources after it; `running` while the
   *  job has not finished — or when the next pass became a job of its own, and the view is then THAT job's */
  async collect(provider: string, jobId: string, bundle: string, since?: string, until?: string): Promise<{ running: boolean; job: JobView }> {
    const { status, body: job } = await call<JobView>(`/${provider}/jobs/${jobId}/collect`, json({ bundle, since, until }));
    return { running: status === 202, job };
  },

  /** hands a consent the relay fetches by itself over to it; nothing is fetched */
  async custody(provider: string, connectionId: string, bundle: string): Promise<void> {
    await call<null>(`/${provider}/custody`, json({ connectionId, bundle }));
  },

  /** this device has stored the sign-in of that number: the connector may let its own copy go */
  async stored(provider: string, sessionId: string, number: number): Promise<void> {
    await call<null>(`/${provider}/sessions/${sessionId}/stored`, json({ number }), STORED_TIMEOUT_MS);
  },

  /** always removes the binding; signs out at the party when a bundle rides along. The connection id reaches what a
   *  connection whose sign-in had ended left on the relay: that sign-in took its binding along */
  async disconnect(
    provider: string,
    sessionId: string,
    bundle?: string,
    connectionId?: string,
  ): Promise<{ loggedOut: boolean; jobId?: string; reason?: string }> {
    return (
      await call<{ loggedOut: boolean; jobId?: string; reason?: string }>(`/${provider}/sessions/${sessionId}`, {
        method: 'DELETE',
        body: JSON.stringify({ ...(bundle ? { bundle } : {}), ...(connectionId ? { connectionId } : {}) }),
      })
    ).body;
  },

  /** the owner's word that a connection on hold is still wanted: it is fetched again */
  async confirmHeld(provider: string, sessionId: string, key: string): Promise<ChangeOutcome> {
    return (await sendChange(`${BASE}/${provider}/sessions/${sessionId}/confirm`, { method: 'POST' }, key)).outcome;
  },

  async agents(): Promise<AgentView[]> {
    return (await call<{ agents: AgentView[] }>('/agents')).body.agents;
  },

  /** a one-time code and the compose line that starts the agent; the address is null where agents are not offered */
  async enrol(name: string): Promise<EnrollmentView> {
    return (await call<EnrollmentView>('/agents/enrollment', json({ name }))).body;
  },

  async revokeAgent(agentId: string): Promise<void> {
    await call<unknown>(`/agents/${agentId}`, { method: 'DELETE' });
  },

  async privateAgents(): Promise<PrivateAgentStatus> {
    return (await call<PrivateAgentStatus>('/private-agents/mine')).body;
  },

  /** asks the admin for a slot; asking twice is one request */
  async requestPrivateAgent(): Promise<PrivateAgentRequest> {
    return (await call<PrivateAgentRequest>('/private-agents/requests', { method: 'POST' })).body;
  },

  async withdrawPrivateRequest(requestId: string): Promise<void> {
    await call<unknown>(`/private-agents/requests/${requestId}`, { method: 'DELETE' });
  },

  /** gives the slot back — it wipes the sign-ins it keeps before the next person gets it. `key`: given back twice, it
   *  must not take a slot handed out in between */
  async giveBackPrivateAgent(key: string): Promise<void> {
    await call<unknown>('/private-agents/mine', { method: 'DELETE', headers: { [KEY_HEADER]: key } });
  },
};
