import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import type { AdminConfig } from './config';
import bundledCatalog from './generated/bundledCatalog.json';
import { InvitationsScreen, type InvitationsDoc, type InviteResult } from './InvitationsScreen';
import { BankConnectionsScreen, type BankConnectionRow, type BankConnectionsDoc } from './BankConnectionsScreen';
import { ImageSearchScreen, type ImageSearchDoc } from './ImageSearchScreen';
import { ReceiptReadingScreen, type ReceiptReadingDoc } from './ReceiptReadingScreen';
import { DiagnosisPanel, type UserDiagnosis } from './DiagnosisPanel';
import { ConfirmButton, outcomeLine, whenText, type DisconnectOutcome, type SessionRow } from './sessionBits';

interface AdminUser {
  id: string;
  sub: string;
  displayName: string | null;
  email: string | null;
  createdAt: string;
  /** spaces the user is a member of — the IBAN-keyed bank feeds are counted apart */
  spaceCount: number;
  feedCount?: number;
  /** since when the server refuses this person, on every device; null: it does not */
  suspendedAt?: string | null;
  /** where it was put on: this console, or the sign-in service's own */
  suspendedBy?: 'munni' | 'sign-in' | null;
}
interface HealthInfo {
  build?: string;
  capabilities?: Record<string, unknown>;
}

function membershipLabel(u: AdminUser): string {
  const spaces = `${u.spaceCount} space${u.spaceCount === 1 ? '' : 's'}`;
  if (!u.feedCount) return spaces;
  return `${spaces} · ${u.feedCount} bank feed${u.feedCount === 1 ? '' : 's'}`;
}

/** the server's two ways of saying "not now" that an operator can do something about; any other answer is none of them */
const NOT_NOW: Readonly<Record<string, string>> = {
  'access-suspended': 'The access of this account is suspended. Another operator can give it back under Users, or in the sign-in service.',
  'restore-settling':
    'The server was put back from a backup and lets nobody in until it has taken away again what was taken away since. It goes on by itself; if this stays, the server’s log and the restore section of deploy/nas/README.md say what to do.',
};

async function notNowLine(ping: Response | null): Promise<string | null> {
  if (ping?.status !== 503) return null;
  const body = (await ping.json().catch(() => null)) as { error?: string } | null;
  return NOT_NOW[body?.error ?? ''] ?? null;
}

async function readInvitations(res: Response | null): Promise<InvitationsDoc | string> {
  if (res?.ok) return (await res.json()) as InvitationsDoc;
  return failureLine(res);
}

async function readReceiptReading(res: Response | null): Promise<ReceiptReadingDoc | string> {
  if (res?.ok) return (await res.json()) as ReceiptReadingDoc;
  return failureLine(res);
}

async function readImageSearch(res: Response | null): Promise<ImageSearchDoc | string> {
  if (res?.ok) return (await res.json()) as ImageSearchDoc;
  return failureLine(res);
}

async function readBankConnections(res: Response | null): Promise<BankConnectionsDoc | string> {
  if (res?.ok) return (await res.json()) as BankConnectionsDoc;
  return failureLine(res);
}

async function failureLine(res: Response | null): Promise<string> {
  const body = (await res?.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? (res ? `HTTP ${res.status}` : 'network');
}

type Screen = 'overview' | 'users' | 'invitations' | 'connectors' | 'bank-connections' | 'catalog' | 'image-search' | 'receipt-reading';
const SCREENS: Screen[] = ['overview', 'users', 'invitations', 'connectors', 'bank-connections', 'catalog', 'image-search', 'receipt-reading'];

interface CatalogCategory {
  id: string;
  parentId?: string;
  names: { en: string; nl: string; tr: string };
  icon: string;
  txTypes?: string[];
  deleted?: boolean;
}
interface CatalogKeywordRule {
  catId: string;
  keywords: string[];
}
/** receipts v3 R9: operator-curated merchant patterns per store, so the auto-matcher improves without an app release */
interface CatalogStoreRule {
  id: string;
  patterns: string[];
}
interface CatalogDoc {
  version: number;
  categories: CatalogCategory[];
  keywords: CatalogKeywordRule[];
  stores?: CatalogStoreRule[];
}
const EMPTY_CATALOG: CatalogDoc = { version: 0, categories: [], keywords: [], stores: [] };
interface CatalogRefusal {
  /** another publish came in between: only a reload can go on */
  conflict: boolean;
  reason: string;
}
const CATALOG_CONFLICT =
  'Someone published a newer version of the catalog while you were editing. Reload the latest version before publishing your changes.';

/** the connectable + coming-soon stores the matcher knows about */
const STORE_IDS = ['ah', 'jumbo', 'bol', 'coolblue', 'mediamarkt', 'amazon'] as const;

interface CategoryNames {
  en: string;
  nl: string;
  tr: string;
}
interface BundledCategory {
  id: string;
  parentId?: string;
  nameKey: string;
  names: CategoryNames;
  icon: string;
  isParent?: boolean;
  hidden?: boolean;
  txTypes: string[];
}
interface BundledKeywordRule {
  lang: string;
  catId: string;
  keywords: string[];
}

/** the API refuses requests naming no device (X-Munni-Device): one stable id per browser, listed in Logged-in devices */
const DEVICE_KEY = 'munni_admin_device';
function deviceId(): string {
  try {
    const known = localStorage.getItem(DEVICE_KEY);
    if (known) return known;
    const minted = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, minted);
    return minted;
  } catch {
    return 'admin-console';
  }
}
function forgetDevice(): void {
  try {
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    // storage unavailable — nothing was remembered
  }
}

interface AdminAppProps {
  config: AdminConfig;
  /** null = test-auth mode (X-User-Sub header from the sub box) */
  getToken: (() => Promise<string | undefined>) | null;
  /** absent in test-auth mode; a freshly granted admin role rides on the next token */
  signOut?: () => void;
  /** the OIDC session's state (absent in test-auth mode): a dead refresh grant, and the way back in */
  session?: { expired: boolean; signIn: () => void };
}

/** shares no code with the member app on purpose; /admin/* is gated server-side */
export function AdminApp({ config, getToken, signOut, session }: Readonly<AdminAppProps>) {
  // survives the page reload a Logto re-auth causes: else every token hiccup dumps the operator back on Overview
  const [screen, setScreen] = useState<Screen>(() => {
    const saved = sessionStorage.getItem('munni_admin_screen');
    return saved && (SCREENS as readonly string[]).includes(saved) ? (saved as Screen) : 'overview';
  });
  const openScreen = (next: Screen) => {
    sessionStorage.setItem('munni_admin_screen', next);
    setScreen(next);
  };
  const [sub, setSub] = useState(() => localStorage.getItem('munni_admin_sub') ?? '');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [catalog, setCatalog] = useState<CatalogDoc | null>(null);
  const [invitations, setInvitations] = useState<InvitationsDoc | string | null>(null);
  const [bankConnections, setBankConnections] = useState<BankConnectionsDoc | string | null>(null);
  const [bankAll, setBankAll] = useState(false);
  const [imageSearch, setImageSearch] = useState<ImageSearchDoc | string | null>(null);
  const [receiptReading, setReceiptReading] = useState<ReceiptReadingDoc | string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 'denied' = the api said 403; 'unreachable' = no answer (network/CORS/5xx): one shared message made a blocked
  // request read as "not an admin"
  const [denied, setDenied] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  // 'disconnected' = the api said 410 twice: this sign-in was ended from the account (Logged-in devices)
  const [disconnected, setDisconnected] = useState(false);
  // why the server answers "not now", in words; the line about a server that did not answer would send them looking wrong
  const [notNow, setNotNow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogRefusal, setCatalogRefusal] = useState<CatalogRefusal | null>(null);
  // a refusal speaks of the version the editor had open, never of a newer one loaded since
  useEffect(() => setCatalogRefusal(null), [catalog?.version]);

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

  const sessionExpired = session?.expired === true;
  // blocked: nothing loaded — the empty screens would only mislead (a dead session included)
  const blocked = denied || unreachable || disconnected || sessionExpired;
  const reload = useCallback(async () => {
    // a dead refresh grant: no call would carry a bearer, so none goes out (no 401 hammering, no false "did not answer")
    if (sessionExpired) return;
    // a new sign-in from a browser that was disconnected still names the old device: it registers as a new one and asks
    // once more. Refused again, it is the sign-in itself that ended
    let ping = await call('/admin/ping').catch(() => null);
    if (ping?.status === 410) {
      forgetDevice();
      ping = await call('/admin/ping').catch(() => null);
    }
    setDisconnected(ping?.status === 410);
    if (ping?.status === 410) return;
    setDenied(ping?.status === 403);
    setNotNow(await notNowLine(ping));
    setUnreachable(!ping || (!ping.ok && ping.status !== 403));
    if (!ping?.ok) return;
    const [usersRes, healthRes] = await Promise.all([
      call('/admin/users').catch(() => null),
      fetch(`${config.apiUrl}/health`).catch(() => null),
    ]);
    if (!usersRes) {
      setUnreachable(true);
      return;
    }
    if (usersRes.ok) setUsers((await usersRes.json()) as AdminUser[]);
    if (healthRes?.ok) setHealth((await healthRes.json()) as HealthInfo);
    const [catalogRes, invitesRes, bankRes, imageRes, receiptRes] = await Promise.all([
      call('/catalog').catch(() => null),
      call('/admin/invitations').catch(() => null),
      call(`/admin/bank-connections${bankAll ? '?all=true' : ''}`).catch(() => null),
      call('/admin/image-search').catch(() => null),
      call('/admin/receipt-reading').catch(() => null),
    ]);
    if (catalogRes?.status === 204) setCatalog(EMPTY_CATALOG);
    else if (catalogRes?.ok) setCatalog((await catalogRes.json()) as CatalogDoc);
    setInvitations(await readInvitations(invitesRes));
    setBankConnections(await readBankConnections(bankRes));
    setImageSearch(await readImageSearch(imageRes));
    setReceiptReading(await readReceiptReading(receiptRes));
  }, [call, config.apiUrl, sessionExpired, bankAll]);

  useEffect(() => {
    if (getToken || sub) void reload();
  }, [reload, getToken, sub]);

  const act = async (fn: () => Promise<Response>) => {
    setBusy(true);
    setError(null);
    const res = await fn().catch(() => null);
    if (!res?.ok) {
      // a plain string from this api, the connector's envelope ({ code, … }) from the relay
      const body = (await res?.json().catch(() => null)) as { error?: string | { code?: string } } | null;
      const reason = typeof body?.error === 'string' ? body.error : body?.error?.code;
      setError(reason ?? 'request failed');
    }
    try {
      await reload();
    } finally {
      setBusy(false);
    }
    return res;
  };

  // pickProvider retired (#175): both providers are offered to the END
  // USER at connect time — there is no admin-selected "active" one.
  // a refused publish keeps the editor as it is: the reload that follows other actions would replace the edits under a newer version
  const publishCatalog = async (
    expectedVersion: number,
    categories: CatalogCategory[],
    keywords: CatalogKeywordRule[],
    stores: CatalogStoreRule[],
  ) => {
    setBusy(true);
    setError(null);
    setCatalogRefusal(null);
    try {
      const res = await call('/admin/catalog', {
        method: 'PUT',
        body: JSON.stringify({ expectedVersion, categories, keywords, stores }),
      }).catch(() => null);
      if (res?.ok) {
        await reload();
        return;
      }
      const body = (await res?.json().catch(() => null)) as { error?: string } | null;
      if (res?.status === 409) setCatalogRefusal({ conflict: true, reason: CATALOG_CONFLICT });
      else setCatalogRefusal({ conflict: false, reason: body?.error ?? 'request failed' });
    } finally {
      setBusy(false);
    }
  };

  const reloadCatalog = async () => {
    setCatalogRefusal(null);
    setBusy(true);
    try {
      await reload();
    } finally {
      setBusy(false);
    }
  };

  // ended at the party, then forgotten here; the strip says what the party did
  const disconnectSession = async (row: SessionRow): Promise<DisconnectOutcome | null> => {
    setNotice(null);
    const res = await act(() => call(`/admin/bank-connections/${encodeURIComponent(row.sessionId)}`, { method: 'DELETE' }));
    if (!res?.ok) return null;
    const outcome = (await res.json()) as DisconnectOutcome;
    setNotice(outcomeLine(outcome));
    return outcome;
  };

  const changeAccess = async (user: AdminUser) => {
    const lift = !!user.suspendedAt;
    setNotice(null);
    const res = await act(() => call(`/admin/users/${encodeURIComponent(user.sub)}/${lift ? 'lift' : 'suspend'}`, { method: 'POST' }));
    if (!res?.ok) return;
    const who = user.displayName ?? user.sub;
    setNotice(
      lift
        ? `${who} has access again. The sign-in service hears it within a minute, or once it is up; they may have to sign in again.`
        : `${who} is suspended: the server refuses all their devices from now on. The sign-in service hears it within a minute, or once it is up.`,
    );
  };

  const cleanUpSessions = async (rows: BankConnectionRow[]) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    let ended = 0;
    for (const row of rows) {
      const res = await call(`/admin/bank-connections/${encodeURIComponent(row.sessionId)}`, { method: 'DELETE' }).catch(() => null);
      if (res?.ok) ended += 1;
    }
    try {
      await reload();
    } finally {
      setBusy(false);
    }
    const failed = rows.length - ended;
    const tail = failed > 0 ? `, ${failed} could not be` : '';
    setNotice(`${ended} stale connection${ended === 1 ? '' : 's'} disconnected${tail}.`);
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          munni<span className="dot">.</span> <span className="brand-sub">admin</span>
        </div>
        <nav>
          {(
            [
              ['overview', 'Overview'],
              ['users', 'Users'],
              ['invitations', 'Invitations'],
              ['connectors', 'Connectors'],
              ['bank-connections', 'Bank connections'],
              ['catalog', 'Catalog'],
              ['image-search', 'Picture search'],
              ['receipt-reading', 'Receipt reading'],
            ] as [Screen, string][]
          ).map(([id, label]) => (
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
            <button className="btn" data-testid="admin-signout" onClick={signOut}>
              Sign out
            </button>
          )}
          {!getToken && (
            <input
              data-testid="admin-sub"
              value={sub}
              placeholder="test subject (X-User-Sub)"
              onChange={(e) => {
                setSub(e.target.value);
                localStorage.setItem('munni_admin_sub', e.target.value);
              }}
            />
          )}
        </div>
      </aside>

      <main className="content">
        {session?.expired && (
          <p className="denied" data-testid="admin-session-expired">
            Your session expired — sign in again.{' '}
            <button className="btn" data-testid="admin-session-signin" style={{ marginLeft: 12 }} onClick={session.signIn}>
              Sign in
            </button>
          </p>
        )}
        {denied && (
          <p className="denied">
            This account has no admin access yet — its sign-in carries no admin scope. An operator switches admin on for it in the setup wizard
            (the environment&apos;s Access tab); then sign out and in again — the role rides on the next token.
            {signOut && (
              <button className="btn" data-testid="admin-denied-signout" style={{ marginLeft: 12 }} onClick={signOut}>
                Sign out
              </button>
            )}
          </p>
        )}
        {unreachable && (
          <p className="denied" data-testid="admin-unreachable">
            {notNow ?? 'The admin API did not answer — is the environment running (and this origin allowed)?'}
          </p>
        )}
        {disconnected && (
          <p className="denied" data-testid="admin-disconnected">
            This browser was disconnected from the account. Sign out and in again to use it.
            {signOut && (
              <button className="btn" data-testid="admin-disconnected-signout" style={{ marginLeft: 12 }} onClick={signOut}>
                Sign out
              </button>
            )}
          </p>
        )}
        {error && (
          <p className="error" data-testid="admin-error">
            {error}
          </p>
        )}
        {notice && (
          <p className="notice" data-testid="admin-notice">
            {notice}
          </p>
        )}
        {!blocked && screen === 'overview' && (
          <OverviewScreen users={users} health={health} />
        )}
        {!blocked && screen === 'catalog' && catalog && (
          <CatalogScreen
            key={catalog.version}
            doc={catalog}
            busy={busy}
            refusal={catalogRefusal}
            onPublish={(...args) => void publishCatalog(...args)}
            onReload={() => void reloadCatalog()}
          />
        )}
        {!blocked && screen === 'connectors' && (
          <LabHandoverScreen labUrl={config.labUrl} onOpenBankConnections={() => openScreen('bank-connections')} />
        )}
        {!blocked && screen === 'bank-connections' && (
          <BankConnectionsScreen
            doc={bankConnections}
            busy={busy}
            onToggleAll={(all) => {
              setBankConnections(null);
              setBankAll(all);
            }}
            onDisconnect={(row) => void disconnectSession(row)}
            onCleanUp={(rows) => void cleanUpSessions(rows)}
          />
        )}
        {!blocked && screen === 'invitations' && (
          <InvitationsScreen
            doc={invitations}
            inviteOnlyFallback={health?.capabilities?.inviteOnly === true}
            busy={busy}
            onInvite={async (email) => {
              const res = await act(() => call('/admin/invitations', { method: 'POST', body: JSON.stringify({ email }) }));
              return res?.ok ? ((await res.json()) as InviteResult) : null;
            }}
            onRevoke={(id) => void act(() => call(`/admin/invitations/${encodeURIComponent(id)}`, { method: 'DELETE' }))}
          />
        )}
        {!blocked && screen === 'image-search' && (
          <ImageSearchScreen
            doc={imageSearch}
            busy={busy}
            onSave={(dailyPerUser) => void act(() => call('/admin/image-search', { method: 'PUT', body: JSON.stringify({ dailyPerUser }) }))}
          />
        )}
        {!blocked && screen === 'receipt-reading' && (
          <ReceiptReadingScreen
            doc={receiptReading}
            busy={busy}
            onSave={(settings) => void act(() => call('/admin/receipt-reading', { method: 'PUT', body: JSON.stringify(settings) }))}
          />
        )}
        {!blocked && screen === 'users' && (
          <UsersScreen
            users={users}
            busy={busy}
            onChangeAccess={(user) => void changeAccess(user)}
            onDisconnect={disconnectSession}
            onDiagnose={async (sub) => {
              const res = await call(`/admin/users/${encodeURIComponent(sub)}/diagnosis`).catch(() => null);
              if (!res?.ok) {
                const reason = res ? `HTTP ${res.status}` : 'network';
                return `request failed (${reason}) — reload and retry`;
              }
              return (await res.json()) as UserDiagnosis;
            }}
          />
        )}
      </main>
    </div>
  );
}

/** #441: the connectors are the lab's now: every operator act on a party, an agent or a slot lives there */
function LabHandoverScreen({ labUrl, onOpenBankConnections }: Readonly<{ labUrl: string; onOpenBankConnections: () => void }>) {
  return (
    <>
      <h1>Connectors</h1>
      <section className="card" data-testid="connectors-handover">
        <p className="hint">
          The connectors moved to the lab: the parties with the kill switch, the fleet and the private slots, the canaries and an
          aggregator&apos;s inventory — and from there the test bench and the recorder. Same account, same admin role.
        </p>
        <a className="btn" data-testid="connectors-open-lab" href={labUrl} target="_blank" rel="noreferrer">
          Open the lab
        </a>
      </section>
      {/* the people's own consents stay in this portal: the lab is about the parties, not the persons */}
      <section className="card">
        <p className="hint">
          The bank consents of the users — every GoCardless and Enable Banking connection, with a disconnect per row and a clean-up of the
          stale ones — have their own page here: Bank connections.
        </p>
        <button className="btn" data-testid="connectors-open-bank-connections" type="button" onClick={onOpenBankConnections}>
          Open Bank connections
        </button>
      </section>
    </>
  );
}

function OverviewScreen({ users, health }: Readonly<{ users: AdminUser[]; health: HealthInfo | null }>) {
  const caps = Object.entries(health?.capabilities ?? {}).filter(([, v]) => typeof v === 'boolean');

  return (
    <>
      <h1>Overview</h1>
      <div className="tiles" data-testid="overview-tiles">
        <Tile label="Users" value={String(users.length)} />
        <Tile label="Space memberships" value={String(users.reduce((sum, u) => sum + u.spaceCount, 0))} />
        <Tile label="Bank feeds" value={String(users.reduce((sum, u) => sum + (u.feedCount ?? 0), 0))} />
      </div>

      {health && (
        <section className="card">
          <h2>Server</h2>
          <div className="chips" data-testid="overview-capabilities">
            <span className="chip on">build {health.build ?? '—'}</span>
            {caps.map(([name, on]) => (
              <span key={name} className={`chip ${on ? 'on' : ''}`}>
                {name}
              </span>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
function Tile({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="tile">
      <div className="tile-value">{value}</div>
      <div className="tile-label">{label}</div>
    </div>
  );
}

function UsersScreen({
  users,
  busy,
  onChangeAccess,
  onDiagnose,
  onDisconnect,
}: Readonly<{
  users: AdminUser[];
  busy: boolean;
  /** suspends somebody who has access, gives it back to somebody suspended */
  onChangeAccess: (user: AdminUser) => void;
  /** resolves to the diagnosis, or a human-readable failure line */
  onDiagnose: (sub: string) => Promise<UserDiagnosis | string>;
  /** the diagnosis is read again once it settles */
  onDisconnect: (row: SessionRow) => Promise<unknown>;
}>) {
  const [query, setQuery] = useState('');
  const [diag, setDiag] = useState<{ sub: string; data: UserDiagnosis | string | null } | null>(null);
  const loadDiagnosis = (sub: string) => {
    setDiag({ sub, data: null });
    void onDiagnose(sub).then((data) => setDiag((prev) => (prev?.sub === sub ? { sub, data } : prev)));
  };
  const toggleDiagnosis = (sub: string) => {
    if (diag?.sub === sub) {
      setDiag(null);
      return;
    }
    loadDiagnosis(sub);
  };
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      [u.displayName, u.email, u.sub].some((field) => field?.toLowerCase().includes(q)),
    );
  }, [users, query]);

  return (
    <>
      <h1>Users</h1>
      <input
        data-testid="users-search"
        className="search"
        value={query}
        placeholder="Search name, email or sub…"
        onChange={(e) => setQuery(e.target.value)}
      />
      <section className="card">
        <p className="hint">
          Suspend ends somebody&apos;s access to the server at once, on every device and in the consoles, whatever sign-in they still hold.
          Nothing is erased, here or on their devices, and their devices send what waited once you give the access back. A suspension made
          in the sign-in service&apos;s own console shows here within a minute, and goes when it is lifted there; one made here is lifted here.
        </p>
        <table data-testid="admin-users">
          <thead>
            <tr>
              <th>User</th>
              <th>Joined</th>
              <th>Spaces</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {filtered.map((u) => (
              <tr key={u.id}>
                <td>
                  <div className="cell-title">
                    {u.displayName ?? u.sub}
                    {u.suspendedAt && (
                      <span className="chip warn-chip" data-testid={`suspended-${u.sub}`} title={`since ${whenText(u.suspendedAt)}`}>
                        {u.suspendedBy === 'munni' ? 'suspended' : 'suspended in the sign-in service'}
                      </span>
                    )}
                  </div>
                  <div className="cell-sub">
                    {u.email ? `${u.email} · ` : ''}
                    {u.sub}
                  </div>
                </td>
                <td>{new Date(u.createdAt).toLocaleDateString()}</td>
                <td>{membershipLabel(u)}</td>
                <td className="cell-actions">
                  <button
                    data-testid={`diagnose-${u.sub}`}
                    className="btn"
                    onClick={() => toggleDiagnosis(u.sub)}
                  >
                    {diag?.sub === u.sub ? 'Hide' : 'Diagnose'}
                  </button>
                  <ConfirmButton
                    // another question once it changed: an armed one must not stay armed for the opposite
                    key={u.suspendedAt ? 'lift' : 'suspend'}
                    label={u.suspendedAt ? 'Give access back' : 'Suspend'}
                    question={u.suspendedAt ? 'Let them in again?' : 'Refuse all their devices?'}
                    yes={u.suspendedAt ? 'Yes, give it back' : 'Yes, suspend'}
                    testId={`access-${u.sub}`}
                    disabled={busy}
                    onConfirm={() => onChangeAccess(u)}
                  />
                </td>
              </tr>
            ))}
            {diag && (
              <tr data-testid="user-diagnosis">
                <td colSpan={4}>
                  {!diag.data && <span className="sub">loading…</span>}
                  {typeof diag.data === 'string' && <span className="sub">{diag.data}</span>}
                  {diag.data && typeof diag.data !== 'string' && (
                    <DiagnosisPanel
                      data={diag.data}
                      busy={busy}
                      onDisconnect={(row) => {
                        const { sub } = diag;
                        void onDisconnect(row).then(() => loadDiagnosis(sub));
                      }}
                    />
                  )}
                </td>
              </tr>
            )}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={4}>—</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}

const TX_TYPES = ['expense', 'income', 'saving', 'transfer', 'debtPayment', 'investment', 'adjustment'];

/**
 * edits the OVERLAY document, not the app bundle; publishing bumps the server-owned version, clients pick it up on next sync
 */
/** what every app ships with — the baseline the overlay edits against */
const BUNDLED = bundledCatalog as { categories: BundledCategory[]; keywords: BundledKeywordRule[] };

interface TreeRow {
  id: string;
  parentId?: string;
  icon?: string;
  txTypes: string[];
  /** as the app calls it; an id outlives its first name (`consumption` is Eating out today) */
  names: CategoryNames;
  bundled: boolean;
  hidden?: boolean;
  overlay?: CatalogCategory;
}

/** synthesized tombstones mark themselves by naming all languages the id */
const isSyntheticTombstone = (c: CatalogCategory) =>
  !!c.deleted && c.names.en === c.id && c.names.nl === c.id && c.names.tr === c.id;

function buildTree(categories: CatalogCategory[]): { mains: TreeRow[]; childrenOf: (id: string) => TreeRow[]; byId: ReadonlyMap<string, TreeRow> } {
  const rows = new Map<string, TreeRow>();
  for (const b of BUNDLED.categories) {
    rows.set(b.id, { id: b.id, parentId: b.parentId, icon: b.icon, txTypes: b.txTypes, names: b.names, bundled: true, hidden: b.hidden });
  }
  for (const o of categories) {
    const existing = rows.get(o.id);
    if (existing) {
      existing.overlay = o;
      if (!isSyntheticTombstone(o)) existing.names = o.names;
    } else rows.set(o.id, { id: o.id, parentId: o.parentId, icon: o.icon, txTypes: o.txTypes ?? [], names: o.names, bundled: false, overlay: o });
  }
  const all = [...rows.values()];
  return {
    mains: all.filter((r) => !r.parentId),
    childrenOf: (id: string) => all.filter((r) => r.parentId === id),
    byId: rows,
  };
}

function rowBadge(row: TreeRow): { text: string; cls: string } | null {
  if (row.overlay?.deleted) return { text: 'retired', cls: 'chip danger-chip' };
  if (row.overlay && !row.bundled) return { text: 'new', cls: 'chip ok-chip' };
  if (row.overlay) return { text: 'renamed', cls: 'chip warn-chip' };
  if (row.hidden) return { text: 'not offered in the app', cls: 'chip' };
  return null;
}

function CatalogScreen({
  doc,
  busy,
  refusal,
  onPublish,
  onReload,
}: Readonly<{
  doc: CatalogDoc;
  busy: boolean;
  refusal: CatalogRefusal | null;
  onPublish: (expectedVersion: number, categories: CatalogCategory[], keywords: CatalogKeywordRule[], stores: CatalogStoreRule[]) => void;
  onReload: () => void;
}>) {
  const [categories, setCategories] = useState<CatalogCategory[]>(doc.categories);
  const [keywords, setKeywords] = useState<CatalogKeywordRule[]>(doc.keywords);
  // raw text per store, parsed on publish: a controlled parse-on-type input would swallow the comma just typed
  const [storeText, setStoreText] = useState<Record<string, string>>(() =>
    Object.fromEntries((doc.stores ?? []).map((s) => [s.id, s.patterns.join(', ')])),
  );
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; typed: string } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState({ id: '', parentId: '', en: '', nl: '', tr: '', icon: '', txType: 'expense' });
  const [keywordDraft, setKeywordDraft] = useState({ catId: '', words: '' });
  const storeRules = (): CatalogStoreRule[] =>
    STORE_IDS.flatMap((id) => {
      const patterns = (storeText[id] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
      return patterns.length > 0 ? [{ id, patterns }] : [];
    });
  const dirty =
    JSON.stringify(categories) !== JSON.stringify(doc.categories) ||
    JSON.stringify(keywords) !== JSON.stringify(doc.keywords) ||
    JSON.stringify(storeRules()) !== JSON.stringify(doc.stores ?? []);

  const tree = buildTree(categories);
  const matches = (row: TreeRow) => {
    const q = search.trim().toLowerCase();
    return !q || [row.id, row.names.en, row.names.nl, row.names.tr].some((word) => word.toLowerCase().includes(q));
  };

  const catLabel = (id: string) => tree.byId.get(id)?.names.en ?? id;
  const selectableCats = tree.mains
    .filter((m) => !m.overlay?.deleted)
    .flatMap((m) => [
      { row: m, sub: false },
      ...tree
        .childrenOf(m.id)
        .filter((s) => !s.overlay?.deleted)
        .flatMap((s) => [{ row: s, sub: true }, ...tree.childrenOf(s.id).filter((l) => !l.overlay?.deleted).map((l) => ({ row: l, sub: true }))]),
    ]);

  const openForm = (prefill: Partial<typeof draft>) => {
    setDraft({ id: '', parentId: '', en: '', nl: '', tr: '', icon: '', txType: 'expense', ...prefill });
    setFormOpen(true);
  };

  const addCategory = () => {
    const id = draft.id.trim();
    if (!id || !draft.en.trim() || !draft.nl.trim() || !draft.tr.trim() || !draft.icon.trim()) return;
    setCategories([
      ...categories.filter((c) => c.id !== id), // re-editing an override replaces it
      {
        id,
        parentId: draft.parentId.trim() || undefined,
        names: { en: draft.en.trim(), nl: draft.nl.trim(), tr: draft.tr.trim() },
        icon: draft.icon.trim(),
        txTypes: [draft.txType],
      },
    ]);
    setFormOpen(false);
  };

  /** a bundled row without an overlay gets a synthesized tombstone; restoring one removes it again */
  const toggleRow = (row: TreeRow) => {
    setConfirmDelete(null);
    if (!row.overlay) {
      setCategories([
        ...categories,
        {
          id: row.id,
          parentId: row.parentId,
          names: { en: row.id, nl: row.id, tr: row.id },
          icon: row.icon ?? 'shape',
          txTypes: row.txTypes,
          deleted: true,
        },
      ]);
      return;
    }
    if (isSyntheticTombstone(row.overlay)) {
      setCategories(categories.filter((c) => c.id !== row.id));
      return;
    }
    setCategories(categories.map((c) => (c.id === row.id ? { ...c, deleted: !c.deleted } : c)));
  };

  const addKeywordRule = () => {
    const catId = keywordDraft.catId.trim();
    const words = keywordDraft.words
      .split(',')
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean);
    if (!catId || words.length === 0) return;
    setKeywords([...keywords, { catId, keywords: words }]);
    setKeywordDraft({ catId: '', words: '' });
  };

  const renderRow = (row: TreeRow, sub: boolean) => {
    const badge = rowBadge(row);
    return (
      <div
        key={row.id}
        className={'tree-row' + (sub ? ' tree-sub' : '') + (row.overlay?.deleted ? ' retired' : '')}
        data-testid={row.overlay ? 'catalog-cat-' + row.id : 'catalog-row-' + row.id}
      >
        <span className="tree-label">
          <span className="tree-name">{row.names.en}</span>
          <span className="sub">
            {row.names.nl} · {row.names.tr}
          </span>
          <code className="tree-id">{row.id}</code>
          {row.icon && <code className="tree-icon">{row.icon}</code>}
          {badge && <span className={badge.cls}>{badge.text}</span>}
        </span>
        <span className="tree-actions">
          {!sub && !row.overlay?.deleted && (
            <button
              data-testid={'catalog-addsub-' + row.id}
              disabled={busy}
              onClick={() => openForm({ parentId: row.id, txType: row.txTypes[0] ?? 'expense' })}
            >
              + sub
            </button>
          )}
          {!row.overlay?.deleted && (
            <button
              data-testid={'catalog-prefill-' + row.id}
              disabled={busy}
              onClick={() =>
                openForm({
                  id: row.id,
                  parentId: row.parentId ?? '',
                  icon: row.overlay?.icon ?? row.icon ?? '',
                  txType: row.overlay?.txTypes?.[0] ?? row.txTypes[0] ?? 'expense',
                  ...row.names,
                })
              }
            >
              rename
            </button>
          )}
          <CatalogRowAction
            cat={row.overlay ?? { id: row.id, names: { en: row.id, nl: row.id, tr: row.id }, icon: row.icon ?? '', txTypes: row.txTypes }}
            busy={busy}
            confirm={confirmDelete?.id === row.id ? confirmDelete : null}
            onArm={() => setConfirmDelete({ id: row.id, typed: '' })}
            onType={(typed) => setConfirmDelete({ id: row.id, typed })}
            onToggle={() => toggleRow(row)}
          />
        </span>
      </div>
    );
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Catalog</h1>
          <p className="sub">
            The category tree every device ships with, plus this overlay on top — rename, add or retire here and
            publish; clients apply the new version on their next sync. Retired categories detach their
            transactions to Uncategorized; user-created categories are never touched.
          </p>
        </div>
        <span className="chip">v{doc.version}</span>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Categories</h2>
          <span className="card-tools">
            <input
              data-testid="catalog-search"
              className="search"
              placeholder="filter…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button data-testid="catalog-add-main" disabled={busy} onClick={() => openForm({})}>
              + main category
            </button>
          </span>
        </div>

        {formOpen && (
          <div className="editor" data-testid="catalog-editor">
            <div className="editor-grid">
              <input data-testid="catalog-new-id" placeholder="id" value={draft.id} onChange={(e) => setDraft({ ...draft, id: e.target.value })} />
              <input data-testid="catalog-new-parent" placeholder="parentId (empty = main)" value={draft.parentId} onChange={(e) => setDraft({ ...draft, parentId: e.target.value })} />
              <input data-testid="catalog-new-en" placeholder="EN" value={draft.en} onChange={(e) => setDraft({ ...draft, en: e.target.value })} />
              <input data-testid="catalog-new-nl" placeholder="NL" value={draft.nl} onChange={(e) => setDraft({ ...draft, nl: e.target.value })} />
              <input data-testid="catalog-new-tr" placeholder="TR" value={draft.tr} onChange={(e) => setDraft({ ...draft, tr: e.target.value })} />
              <input data-testid="catalog-new-icon" placeholder="mdi icon" value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.target.value })} />
              <select data-testid="catalog-new-type" value={draft.txType} onChange={(e) => setDraft({ ...draft, txType: e.target.value })}>
                {TX_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="editor-actions">
              <span className="sub">An EXISTING id renames/overrides; a new id adds. All three languages required.</span>
              <span>
                <button data-testid="catalog-editor-cancel" onClick={() => setFormOpen(false)}>
                  cancel
                </button>
                <button data-testid="catalog-add-category" className="primary" disabled={busy} onClick={addCategory}>
                  Save entry
                </button>
              </span>
            </div>
          </div>
        )}

        <div className="tree" data-testid="catalog-categories">
          {tree.mains.map((main) => {
            const subs = tree.childrenOf(main.id);
            const visible = matches(main) || subs.some(matches);
            if (!visible) return null;
            return (
              <div key={main.id} className="tree-group">
                {renderRow(main, false)}
                {subs
                  .filter((row) => matches(row) || matches(main))
                  .map((row) => (
                    <Fragment key={row.id}>
                      {renderRow(row, true)}
                      {/* overlay additions may nest under a sub (padel under hobby): render that third level too */}
                      {tree.childrenOf(row.id).map((leaf) => renderRow(leaf, true))}
                    </Fragment>
                  ))}
              </div>
            );
          })}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Prediction keywords</h2>
          <span className="sub">published rules win ties against the bundled set</span>
        </div>
        {keywords.length > 0 && (
          <table data-testid="catalog-keywords">
            <thead>
              <tr>
                <th>category</th><th>keywords</th><th></th>
              </tr>
            </thead>
            <tbody>
              {keywords.map((rule, i) => (
                <tr key={rule.catId + '-' + i}>
                  <td>
                    <span className="cell-title">{catLabel(rule.catId)}</span>
                    <div className="cell-sub">{rule.catId}</div>
                  </td>
                  <td className="kw-words">{rule.keywords.join(', ')}</td>
                  <td className="cell-actions">
                    <button data-testid={'catalog-kw-remove-' + i} disabled={busy} onClick={() => setKeywords(keywords.filter((_, j) => j !== i))}>
                      remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="form-row">
          <select data-testid="catalog-kw-cat" value={keywordDraft.catId} onChange={(e) => setKeywordDraft({ ...keywordDraft, catId: e.target.value })}>
            <option value="">Category…</option>
            {selectableCats.map(({ row, sub }) => (
              <option key={row.id} value={row.id}>
                {sub ? `— ${row.names.en}` : row.names.en}
              </option>
            ))}
          </select>
          <input data-testid="catalog-kw-words" placeholder="keywords, comma, separated" value={keywordDraft.words} onChange={(e) => setKeywordDraft({ ...keywordDraft, words: e.target.value })} />
          <button data-testid="catalog-add-keyword" className="btn" disabled={busy} onClick={addKeywordRule}>
            Add rule
          </button>
        </div>
        <details>
          <summary className="sub" style={{ cursor: 'pointer' }}>
            Bundled baseline: {BUNDLED.keywords.length} keyword rules — click to browse
          </summary>
          <table>
            <thead><tr><th>lang</th><th>category</th><th>keywords</th></tr></thead>
            <tbody>
              {BUNDLED.keywords.map((rule, i) => (
                <tr key={rule.catId + '-' + i}>
                  <td>{rule.lang}</td>
                  <td>
                    <span className="cell-title">{catLabel(rule.catId)}</span>
                    <div className="cell-sub">{rule.catId}</div>
                  </td>
                  <td className="kw-words">{rule.keywords.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Store matching</h2>
          <span className="sub">
            comma-separated regular expressions of at most 200 characters, no repeated group that repeats inside; empty = the bundled fingerprint
          </span>
        </div>
        <table data-testid="catalog-stores">
          <thead>
            <tr>
              <th>store</th><th>merchant patterns</th>
            </tr>
          </thead>
          <tbody>
            {STORE_IDS.map((id) => (
              <tr key={id}>
                <td><span className="cell-title">{id}</span></td>
                <td>
                  <input
                    data-testid={'catalog-store-' + id}
                    placeholder="albert heijn, \bah\b"
                    value={storeText[id] ?? ''}
                    onChange={(e) => setStoreText((current) => ({ ...current, [id]: e.target.value }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className={'pubbar' + (dirty || refusal ? ' show' : '')}>
        <span className="sub">{dirty ? 'Unpublished changes' : 'Everything published'}</span>
        {refusal && (
          <span className="error" data-testid="catalog-refusal">
            {refusal.reason}
          </span>
        )}
        {refusal?.conflict ? (
          <button data-testid="catalog-reload" className="primary" disabled={busy} onClick={onReload}>
            Reload catalog
          </button>
        ) : (
          <button
            data-testid="catalog-publish"
            className="primary"
            disabled={busy || !dirty}
            onClick={() => onPublish(doc.version, categories, keywords, storeRules())}
          >
            Publish version {doc.version + 1}
          </button>
        )}
      </div>
    </>
  );
}

function CatalogRowAction({
  cat,
  busy,
  confirm,
  onArm,
  onType,
  onToggle,
}: Readonly<{
  cat: CatalogCategory;
  busy: boolean;
  confirm: { id: string; typed: string } | null;
  onArm: () => void;
  onType: (typed: string) => void;
  onToggle: () => void;
}>) {
  if (cat.deleted) {
    return (
      <button data-testid={'catalog-restore-' + cat.id} disabled={busy} onClick={onToggle}>
        restore
      </button>
    );
  }
  if (confirm) {
    return (
      <span className="confirm-delete">
        <input
          data-testid="catalog-delete-typed"
          placeholder={'type ' + cat.id}
          value={confirm.typed}
          onChange={(e) => onType(e.target.value)}
        />
        <button data-testid="catalog-delete-confirm" disabled={confirm.typed !== cat.id} onClick={onToggle}>
          retire
        </button>
      </span>
    );
  }
  return (
    <button data-testid={'catalog-delete-' + cat.id} disabled={busy} onClick={onArm}>
      retire…
    </button>
  );
}
