import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import type { AnyRoute, RouterHistory } from '@tanstack/react-router';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { cleanup, render } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, vi } from 'vitest';
import { createAppRouter, routeTree } from '@/app/router';
import { LogtoAppProvider } from '@/features/auth/logto';
import { LangProvider } from '@/i18n';
import { ThemeProvider } from '@/app/theme';
import { DataProvider } from '@/app/data';
import { clearQueryCache } from '@/db/useQuery';
import { useSession } from '@/app/session';
import type { Identity } from '@/app/session';
import { addOfflineProfile } from '@/features/auth/offlineProfiles';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB, identityDbName } from '@/db/schema';
import { HlcClock } from '@/sync/hlc';

// vitest runs without globals, so RTL cannot self-register its cleanup
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals(); // renderAppAsUser stubs fetch
});

// #554: the lazy screens load once, up front, as the eager imports did — a
// test never pays a screen's first transform inside its findBy timeout
const preloadScreens = (route: AnyRoute): Promise<unknown> =>
  Promise.all([route.options.component?.preload?.(), ...((route.children as AnyRoute[] | undefined) ?? []).map(preloadScreens)]);
await preloadScreens(routeTree);

export function renderWithProviders(ui: ReactElement) {
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ThemeProvider>
        <LangProvider>{children}</LangProvider>
      </ThemeProvider>
    ),
  });
}

/** await findBy*: DataProvider renders children only once the seed is in place */
export function renderWithData(ui: ReactElement) {
  localStorage.setItem('munni_lang', 'en');
  clearQueryCache(); // #361: no cross-test row bleed (fresh dbs, same ids)
  useSession.setState({ identity: { kind: 'demo' } });
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ThemeProvider>
        <LangProvider>
          <DataProvider>{children}</DataProvider>
        </LangProvider>
      </ThemeProvider>
    ),
  });
}

/** `history`: one whose steps a test takes as a person does (`personHistory`), standing on `path` */
export function renderApp(path: string, { signedIn = true, identity, history }: { signedIn?: boolean; identity?: Identity; history?: RouterHistory } = {}) {
  localStorage.setItem('munni_lang', 'en');
  // #361: specs re-seed fresh databases under the same space id; the remount cache must not carry rows across
  clearQueryCache();
  if (identity) useSession.getState().login(identity);
  else if (signedIn) useSession.getState().login({ kind: 'demo' });
  else useSession.getState().logout();
  const router = createAppRouter(history ?? createMemoryHistory({ initialEntries: [path] }));
  const rendered = render(
    <LogtoAppProvider>
      <ThemeProvider>
        <LangProvider>
          <RouterProvider router={router} />
        </LangProvider>
      </ThemeProvider>
    </LogtoAppProvider>,
  );
  // a spec that arrives on a screen again (a deep link landing where the app already is) navigates the app's own router
  return Object.assign(rendered, { router });
}

export const OFFLINE_TEST_SPACE = 's-offline';

/** an offline profile whose store already holds a space, so it boots past onboarding; pass the identity to renderApp */
export async function seedOfflineProfile(write: (repo: Repo) => Promise<void>): Promise<Identity> {
  const profile = addOfflineProfile('Offline tester');
  const db = new MunniDB(identityDbName(`offline_${profile.id}`));
  const repo = new Repo(new DexieBackend(db), new HlcClock('offline-seed'), { trackOutbox: false });
  await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, { name: 'Personal', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await write(repo);
  db.close();
  return { kind: 'offline', profileId: profile.id };
}

export const USER_TEST_SUB = 'test-user';
export const USER_TEST_DB = `munni_user_${USER_TEST_SUB}`;

export interface UserAppOptions {
  /** spaces the fake server owns; their rows arrive via the bootstrap pull. #505: `role` = the test user's role, named by the heads */
  spaces?: { id: string; name: string; kind?: 'personal' | 'shared'; inviteLock?: 0 | 1; role?: 'owner' | 'contributor' | 'reader'; historyStartDate?: string }[];
  /** the heads' role for any listed id, feeds too — the real server names a feed reached only through an attachment "reader" */
  roles?: Record<string, 'owner' | 'contributor' | 'reader'>;
  /** REST handlers keyed `${METHOD} ${pathname}` — everything unhandled is 404 */
  api?: Record<string, (body: unknown, url: URL) => unknown>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const bootstrapSpaceOp = (space: NonNullable<UserAppOptions['spaces']>[number]) => ({
  opId: `srv-${space.id}`,
  spaceId: space.id,
  entity: 'space',
  entityId: space.id,
  fields: {
    name: space.name,
    kind: space.kind ?? 'personal',
    currency: 'EUR',
    periodType: 'month',
    periodDay: 1,
    ...(space.inviteLock !== undefined ? { inviteLock: space.inviteLock } : {}),
    ...(space.historyStartDate ? { historyStartDate: space.historyStartDate } : {}),
  },
  hlc: '000000100-0000-server',
});

/** #569: the heads round's answer: every listed space's head reads as moved */
async function syncHeads(
  api: NonNullable<UserAppOptions['api']>,
  spaces: NonNullable<UserAppOptions['spaces']>,
  roles: NonNullable<UserAppOptions['roles']>,
  url: URL,
  scopes: ReadonlySet<string>,
): Promise<Response> {
  const listed = api['GET /me/spaces'] ? await api['GET /me/spaces'](undefined, url) : spaces.map((s) => s.id);
  if (listed instanceof Response) return listed;
  return json([
    ...(listed as string[]).map((spaceId) => {
      const role = roles[spaceId] ?? spaces.find((s) => s.id === spaceId)?.role;
      return { spaceId, latestSeq: Number.MAX_SAFE_INTEGER, ...(role ? { role } : {}) };
    }),
    // an event's scope the test user pushed is theirs to reach, as the real server's maker and link rules have it
    ...[...scopes].filter((spaceId) => !(listed as string[]).includes(spaceId)).map((spaceId) => ({ spaceId, latestSeq: 0 })),
  ]);
}

function pullResponse(spaces: NonNullable<UserAppOptions['spaces']>, url: URL, encodedSpaceId: string): Response {
  const space = spaces.find((s) => s.id === decodeURIComponent(encodedSpaceId));
  const since = Number(url.searchParams.get('since') ?? 0);
  if (space && since === 0) return json({ ops: [bootstrapSpaceOp(space)], latestSeq: 1 });
  return json({ ops: [], latestSeq: since });
}

/** the scripted server keeps the event scopes it was sent for the whole file, as the real one keeps them across starts */
const pushedScopes = new Set<string>();

/** the test user against the scripted server, without a render — for screens outside the route tree */
export function mockUserServer({ spaces = [{ id: 's-user', name: 'Personal' }], roles = {}, api = {} }: UserAppOptions = {}) {
  localStorage.setItem('munni_lang', 'en');
  clearQueryCache(); // #361: no cross-test row bleed (fresh dbs, same ids)
  useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB, testAuth: true });
  const scopes = pushedScopes;

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    const handler = api[`${method} ${url.pathname}`];
    if (handler) {
      const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined;
      // awaited so a handler can return a never-resolving promise to
      // simulate a hanging (down-but-not-refusing) server
      const out = await handler(body, url);
      return out instanceof Response ? out : json(out);
    }
    // #569: a round reads every space's head at once; tests name the server's
    // spaces through GET /me/spaces (or `spaces`) — no head is known here, so
    // every one reads as moved and is pulled, as each was before
    if (url.pathname === '/sync/heads') return syncHeads(api, spaces, roles, url, scopes);
    if (url.pathname === '/me/spaces') return json(spaces.map((s) => s.id));
    const push = /^\/sync\/([^/]+)\/push$/.exec(url.pathname);
    if (push) {
      if (push[1].startsWith('ev-')) scopes.add(decodeURIComponent(push[1]));
      return json({ lastSeq: 0 });
    }
    const pull = /^\/sync\/([^/]+)\/pull$/.exec(url.pathname);
    if (pull) return pullResponse(spaces, url, pull[1]);
    // the scripted server hands out history only (what a test scripts is its pull): "no snapshot for you", as the
    // real one answers a reader of an archived feed
    if (/^\/sync\/[^/]+\/bootstrap$/.test(url.pathname)) return new Response(null, { status: 204 });
    // SSE stream: an immediately-closed stream — the engine falls back to polling
    if (url.pathname === '/sync/events') return new Response('', { status: 200 });
    // the handshake must agree with THIS build's protocol, or every
    // user-identity spec sits behind a false "server outdated" (#148 r3)
    if (url.pathname === '/health') return json({ capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 });
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export function renderAppAsUser(path: string, options: UserAppOptions = {}) {
  const fetchMock = mockUserServer(options);
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  const result = render(
    <LogtoAppProvider>
      <ThemeProvider>
        <LangProvider>
          <RouterProvider router={router} />
        </LangProvider>
      </ThemeProvider>
    </LogtoAppProvider>,
  );
  return { ...result, fetchMock, router };
}
