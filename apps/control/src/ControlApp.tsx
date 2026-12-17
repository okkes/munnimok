import { useCallback, useEffect, useRef, useState } from 'react';
import type { ControlConfig } from './config';
import { ConsentsScreen } from './ConsentsScreen';
import { HealthScreen } from './HealthScreen';
import { homeOf, labs } from './platformHealth';
import type { PlatformHealth } from './platformHealth';

interface ConnectorProvider {
  providerId: string;
  state: string;
  since: string;
  reasonKey?: string | null;
  acceptsWork: boolean;
  quota?: { limit?: number | null; remaining?: number | null; resetAt?: string | null; seenAt?: string | null } | null;
  /** the party keeps an inventory at the operator's account (an aggregator's consents) — the only ones that answer for it (#561) */
  inventory?: boolean;
}
interface ConnectorStatus {
  service: { kinds: string[]; version: string; manifestDigest: string };
  providers: ConnectorProvider[];
  agents: { total: number; online: number; revoked: number };
  queue: { queued: number; running: number; awaitingInput: number };
  relay?: { openStreams: number };
}
/** null = not asked yet; 'absent' = the designated environment runs no connectors (404); 'unreachable' = its control plane did not answer */
type ConnectorsView = ConnectorStatus | 'absent' | 'unreachable' | null;

type Screen = 'health' | 'connectors' | 'consents';

const NAV: [Screen, string][] = [
  ['health', 'Health'],
  ['connectors', 'Connectors'],
  ['consents', 'Bank consents'],
];

const HEALTH_EVERY_MS = 60_000;
/** an API whose database hangs would hold the first question open, and the page blank */
const PING_LIMIT_MS = 10_000;

// the API refuses requests naming no device (X-Munni-Device); a stable id lets Logged-in devices disconnect it
const DEVICE_KEY = 'munni_control_device';
function deviceId(): string {
  try {
    const known = localStorage.getItem(DEVICE_KEY);
    if (known) return known;
    const minted = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, minted);
    return minted;
  } catch {
    return 'control-console';
  }
}
function forgetDevice(): void {
  try {
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    // storage unavailable — nothing was remembered
  }
}

const when =(iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString() : '—');

export function quotaLine(quota: ConnectorProvider['quota']): string {
  if (!quota || (quota.limit == null && quota.remaining == null)) return '—';
  const left = `${quota.remaining ?? '?'} / ${quota.limit ?? '?'}`;
  return quota.resetAt ? `${left} · resets ${when(quota.resetAt)}` : left;
}

const quotaLow = (quota: ConnectorProvider['quota']): boolean =>
  quota?.remaining != null && quota.limit != null && quota.limit > 0 && quota.remaining <= quota.limit / 5;

interface ControlAppProps {
  config: ControlConfig;
  /** null = test-auth mode (X-User-Sub header from the sub box) */
  getToken: (() => Promise<string | undefined>) | null;
  /** absent in test-auth mode; a freshly granted admin role rides on the next token */
  signOut?: () => void;
}

/** read-only cockpit over /control/* of the designated environment; every write stays in its lab and admin portal */
export function ControlApp({ config, getToken, signOut }: Readonly<ControlAppProps>) {
  // survives the full page reload a Logto re-auth causes
  const [screen, setScreen] = useState<Screen>(() => {
    const saved = sessionStorage.getItem('munni_control_screen');
    return NAV.some(([id]) => id === saved) ? (saved as Screen) : 'health';
  });
  const [consentsFocus, setConsentsFocus] = useState<string | null>(null);
  const openScreen = (next: Screen, focus: string | null = null) => {
    sessionStorage.setItem('munni_control_screen', next);
    setConsentsFocus(focus);
    setScreen(next);
  };
  const [sub, setSub] = useState(() => localStorage.getItem('munni_control_sub') ?? '');
  const [platform, setPlatform] = useState<PlatformHealth | null>(null);
  const [platformFailed, setPlatformFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const admitted = useRef(false);
  const [connectors, setConnectors] = useState<ConnectorsView>(null);
  // 'denied' = api said 403; 'unreachable' = no answer (network/CORS/5xx): a blocked request must not read as "not an admin"
  const [denied, setDenied] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  // asking anything signed in needs the database; this one question does not
  const [databaseDown, setDatabaseDown] = useState(false);
  // 'disconnected' = api said 410 twice: this sign-in was ended from the account (Logged-in devices)
  const [disconnected, setDisconnected] = useState(false);
  const blocked = denied || unreachable || disconnected;

  const call = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Content-Type', 'application/json');
      headers.set('X-Munni-Device', deviceId());
      headers.set('X-Munni-Platform', 'web');
      if (getToken) {
        const token = await getToken();
        if (token) headers.set('Authorization', `Bearer ${token}`);
      } else if (sub) {
        headers.set('X-User-Sub', sub);
      }
      return fetch(`${config.apiUrl}${path}`, { ...init, headers });
    },
    [config.apiUrl, getToken, sub],
  );

  const askHealth = useCallback(async () => {
    setAsking(true);
    const res = await call('/control/health').catch(() => null);
    const report = res?.ok ? ((await res.json().catch(() => null)) as PlatformHealth | null) : null;
    if (report?.environments) setPlatform(report);
    setPlatformFailed(!report?.environments);
    setAsking(false);
  }, [call]);

  const reload = useCallback(async () => {
    // a new sign-in from a browser that was disconnected still names the old device: it registers as a new one and asks
    // once more. Refused again, it is the sign-in itself that ended
    const knock = () => call('/control/ping', { signal: AbortSignal.timeout(PING_LIMIT_MS) }).catch(() => null);
    let ping = await knock();
    if (ping?.status === 410) {
      forgetDevice();
      ping = await knock();
    }
    setDisconnected(ping?.status === 410);
    if (ping?.status === 410) return;
    setDenied(ping?.status === 403);
    const silent = !ping || (!ping.ok && ping.status !== 403);
    setUnreachable(silent);
    if (silent) {
      const ready = await fetch(`${config.apiUrl}/health/ready`).catch(() => null);
      const said = ready ? ((await ready.json().catch(() => null)) as { database?: boolean } | null) : null;
      setDatabaseDown(said?.database === false);
    }
    admitted.current = Boolean(ping?.ok);
    if (!ping?.ok) return;
    void askHealth();
    const connectorsRes = await call('/control/connectors/status').catch(() => null);
    if (!connectorsRes || connectorsRes.status === 404) setConnectors('absent');
    else if (!connectorsRes.ok) setConnectors('unreachable');
    else setConnectors((await connectorsRes.json()) as ConnectorStatus);
  }, [call, askHealth, config.apiUrl]);

  useEffect(() => {
    if (getToken || sub) void reload();
  }, [reload, getToken, sub]);

  useEffect(() => {
    if (screen !== 'health') return;
    const timer = setInterval(() => {
      if (admitted.current && document.visibilityState === 'visible') void askHealth();
    }, HEALTH_EVERY_MS);
    return () => clearInterval(timer);
  }, [screen, askHealth]);

  const home = homeOf(platform);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          munni<span className="dot">.</span> <span className="brand-sub">control</span>
        </div>
        <nav>
          {NAV.map(([id, label]) => (
            <button
              key={id}
              data-testid={`nav-${id}`}
              className={screen === id ? 'active' : ''}
              onClick={() => openScreen(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          {signOut && (
            <button className="btn" data-testid="control-signout" onClick={signOut}>
              Sign out
            </button>
          )}
          {!getToken && (
            <input
              data-testid="control-sub"
              value={sub}
              placeholder="test subject (X-User-Sub)"
              onChange={(e) => {
                setSub(e.target.value);
                localStorage.setItem('munni_control_sub', e.target.value);
              }}
            />
          )}
        </div>
      </aside>

      <main className="content">
        {denied && (
          <p className="denied">
            This account has no admin access yet — its sign-in carries no admin scope. An operator switches admin on for it in the setup wizard
            (the environment&apos;s Access tab); then sign out and in again — the role rides on the next token.
            {signOut && (
              <button className="btn" data-testid="control-denied-signout" style={{ marginLeft: 12 }} onClick={signOut}>
                Sign out
              </button>
            )}
          </p>
        )}
        {unreachable && (
          <p className="denied" data-testid="control-unreachable">
            {databaseDown
              ? 'The environment this cockpit signs in through runs, but its database did not answer. Nothing can be read until it does.'
              : 'The control API did not answer — is the environment running (and this origin allowed)?'}
          </p>
        )}
        {disconnected && (
          <p className="denied" data-testid="control-disconnected">
            This browser was disconnected from the account. Sign out and in again to use it.
            {signOut && (
              <button className="btn" data-testid="control-disconnected-signout" style={{ marginLeft: 12 }} onClick={signOut}>
                Sign out
              </button>
            )}
          </p>
        )}
        {!blocked && screen === 'health' && <HealthScreen platform={platform} failed={platformFailed} asking={asking} onRefresh={() => void askHealth()} />}
        {!blocked && screen === 'connectors' && (
          <>
            <h1>Connectors{home ? ` — ${home.label}` : ''}</h1>
            <p className="muted" data-testid="control-connectors-where">
              This page reads {home ? <b>{home.label}</b> : 'one environment'} alone: the environment this cockpit signs in through. Pausing,
              resuming and retiring a party, and everything about another environment&apos;s parties, is in that environment&apos;s own lab
              {labs(platform).map((lab) => (
                <span key={lab.url}>
                  {' · '}
                  <a href={lab.url} target="_blank" rel="noreferrer">
                    {lab.label} ↗
                  </a>
                </span>
              ))}
            </p>
            <ConnectorsScreen status={connectors} onOpenConsents={(id) => openScreen('consents', id)} />
          </>
        )}
        {!blocked && screen === 'consents' && (isLive(connectors) ? (
          <ConsentsScreen parties={connectors.providers.filter((p) => p.inventory).map((p) => p.providerId)} call={call} platform={platform} focus={consentsFocus} />
        ) : (
          <>
            <h1>Bank consents</h1>
            <ConnectorsNote status={connectors} />
          </>
        ))}
      </main>
    </div>
  );
}

function Tile({ label, value, warn = false }: Readonly<{ label: string; value: string; warn?: boolean }>) {
  return (
    <div className={`tile ${warn ? 'tile-warn' : ''}`}>
      <div className="tile-value">{value}</div>
      <div className="tile-label">{label}</div>
    </div>
  );
}

const isLive = (status: ConnectorsView): status is ConnectorStatus => status !== null && status !== 'absent' && status !== 'unreachable';

function ConnectorsNote({ status }: Readonly<{ status: ConnectorsView }>) {
  const note = {
    absent: 'The environment this cockpit signs in through runs no connectors.',
    unreachable: 'The control plane of the environment this cockpit signs in through did not answer.',
  };
  return (
    <section className="card" data-testid="control-connectors-note">
      <p className="hint">{status === null || isLive(status) ? 'loading…' : note[status]}</p>
    </section>
  );
}

const STATE_CHIP: Record<string, string> = { healthy: 'ok-chip', degraded: 'warn-chip', paused: 'warn-chip', retired: 'danger-chip' };

/** read-only: pausing, resuming and revoking stay in the environment's own lab */
function ConnectorsScreen({ status, onOpenConsents }: Readonly<{ status: ConnectorsView; onOpenConsents: (providerId: string) => void }>) {
  if (!isLive(status)) return <ConnectorsNote status={status} />;
  return (
    <>
      <div className="tiles" data-testid="control-connectors-tiles">
        <Tile label="Parties accepting work" value={`${status.providers.filter((p) => p.acceptsWork).length} / ${status.providers.length}`} />
        <Tile label="Agents online" value={`${status.agents.online} / ${status.agents.total}`} warn={status.agents.online === 0 && status.agents.total > 0} />
        <Tile label="Jobs in flight · awaiting input" value={`${status.queue.queued + status.queue.running} · ${status.queue.awaitingInput}`} warn={status.queue.awaitingInput > 0} />
      </div>
      <section className="card">
        <h2>Parties</h2>
        <p className="hint">
          control plane {status.service.version} · catalogue {status.service.manifestDigest.slice(0, 12)} · {status.service.kinds.join(', ')}. The
          budget is what a party last said about its own allowance (an aggregator&apos;s daily calls — one account serves every environment).
        </p>
        <table data-testid="control-connectors">
          <thead>
            <tr>
              <th>Party</th>
              <th>State</th>
              <th>Since</th>
              <th>Budget</th>
              <th>Reason</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {status.providers.map((p) => (
              <tr key={p.providerId} className={p.acceptsWork ? '' : 'stale'}>
                <td>{p.providerId}</td>
                <td>
                  <span className={`chip ${STATE_CHIP[p.state] ?? ''}`}>{p.state}</span>
                </td>
                <td>{when(p.since)}</td>
                <td className={quotaLow(p.quota) ? 'warn' : ''} data-testid={`control-quota-${p.providerId}`}>
                  {quotaLine(p.quota)}
                </td>
                <td>{p.reasonKey ?? '—'}</td>
                <td className="cell-actions">
                  {/* #561: only a party with an account of munni's at an aggregator keeps an inventory — any other answered 400 */}
                  {p.inventory && (
                    <button data-testid={`control-consents-${p.providerId}`} className="btn" onClick={() => onOpenConsents(p.providerId)}>
                      consents
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {status.providers.length === 0 && (
              <tr>
                <td colSpan={6}>—</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}
