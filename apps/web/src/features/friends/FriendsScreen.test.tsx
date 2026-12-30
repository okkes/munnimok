// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Outlet, RouterProvider, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
import { USER_TEST_DB, renderApp, renderAppAsUser } from '@/test/harness';
import { personHistory } from '@/test/personHistory';
import { FriendProfileSheet } from './FriendProfileSheet';
import type { FriendProfile } from './FriendProfileSheet';

const ME = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
const CARA = '33333333-3333-3333-3333-333333333333';

describe('FriendsScreen', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    indexedDB.deleteDatabase('munni_demo');
  });

  it('demo identities see the requires-account note instead of the tools', async () => {
    renderApp('/friends');
    expect(await screen.findByTestId('friends-requires-account')).toBeTruthy();
    expect(screen.queryByTestId('friends-add-input')).toBeNull();
  });

  it('an accept the server refuses says so and keeps the request', async () => {
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => ({
          friends: [],
          sentPending: [],
          receivedPending: [{ id: 'r1', fromUserId: CARA, fromName: 'Cara', toUserId: ME, toName: null }],
        }),
        'POST /friends/requests/r1/accept': () => new Response('{}', { status: 403 }),
      },
    });

    fireEvent.click(await screen.findByTestId('friends-accept-r1'));
    expect((await screen.findByTestId('friends-action-failed')).textContent).toBe('The server did not accept this. Nothing was changed.');
    expect(screen.getByTestId('friends-accept-r1')).toBeTruthy();
  }, 15_000);

  it('a request the server never answered says so and keeps the typed id; the list read behind it fails without a word', async () => {
    let away = false;
    const offline = () => {
      throw new DOMException('signal timed out', 'TimeoutError');
    };
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => (away ? offline() : { friends: [{ userId: BOB, displayName: 'Bob', picture: null }], sentPending: [], receivedPending: [] }),
        'POST /friends/requests': offline,
      },
    });
    await screen.findByTestId(`friends-row-${BOB}`);
    away = true;
    fireEvent.change(screen.getByTestId('friends-add-input'), { target: { value: CARA } });
    fireEvent.click(screen.getByTestId('friends-add-send'));

    expect(await screen.findByTestId('friends-action-failed')).toBeTruthy();
    expect((screen.getByTestId('friends-add-input') as HTMLInputElement).value).toBe(CARA);
    expect(screen.getByTestId(`friends-row-${BOB}`)).toBeTruthy();
  }, 15_000);

  // the server took the request and its answer got lost, or it never got it: only its own list can tell
  const askWithLostAnswer = async (took: boolean) => {
    let away = false;
    const sent: string[] = [];
    const answers: (() => unknown)[] = [
      () => {
        away = true;
        if (took) sent.push(CARA);
        throw new DOMException('signal timed out', 'TimeoutError');
      },
    ];
    const posted = vi.fn(() => {
      const answer = answers.shift();
      if (answer) return answer();
      sent.push(CARA);
      return {};
    });
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => {
          if (away) throw new TypeError('Failed to fetch');
          return { friends: [], sentPending: sent.map((id) => ({ id: 's1', fromUserId: ME, fromName: null, toUserId: id, toName: 'Cara' })), receivedPending: [] };
        },
        'POST /friends/requests': posted,
      },
    });
    fireEvent.change(await screen.findByTestId('friends-add-input'), { target: { value: CARA } });
    fireEvent.click(screen.getByTestId('friends-add-send'));
    expect((await screen.findByTestId('friends-action-failed')).textContent).toBe("Couldn't confirm the change. Check your connection and try again.");
    away = false;
    act(() => void window.dispatchEvent(new Event('online')));
    return posted;
  };

  it('a request that arrived although its answer got lost is found and not sent again', async () => {
    const posted = await askWithLostAnswer(true);
    await waitFor(() => expect(screen.getByTestId('friends-action-failed').textContent).toBe('The change went through after all.'));
    expect(await screen.findByTestId('friends-sent')).toBeTruthy();
    expect((screen.getByTestId('friends-add-input') as HTMLInputElement).value).toBe('');
    expect(posted).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('a request that never arrived is offered again, and pressing sends it', async () => {
    const posted = await askWithLostAnswer(false);
    await waitFor(() => expect(screen.getByTestId('friends-action-failed').textContent).toBe('The change did not arrive. You can try again.'));
    fireEvent.click(screen.getByTestId('friends-add-send'));
    expect(await screen.findByTestId('friends-sent')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('friends-action-failed')).toBeNull());
    expect(posted).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('lists friends and pending requests; accept and remove round-trip', async () => {
    let friends = [{ userId: BOB, displayName: 'Bob', picture: null }];
    let received = [{ id: 'r1', fromUserId: CARA, fromName: 'Cara', toUserId: ME, toName: null }];
    const calls: string[] = [];
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => ({ friends, sentPending: [], receivedPending: received }),
        'POST /friends/requests/r1/accept': () => {
          calls.push('accept');
          friends = [...friends, { userId: CARA, displayName: 'Cara', picture: null }];
          received = [];
          return {};
        },
        [`DELETE /friends/${BOB}`]: () => {
          calls.push('remove');
          friends = friends.filter((f) => f.userId !== BOB);
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('friends-accept-r1'));
    await waitFor(() => expect(screen.queryByTestId('friends-received')).toBeNull());
    expect(screen.getByTestId('friends-list').textContent).toContain('Cara');

    expect(screen.queryByTestId(`friends-remove-${BOB}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`friends-row-${BOB}`));
    expect((await screen.findByTestId('friend-profile-id')).textContent).toBe(BOB);
    fireEvent.click(screen.getByTestId('friend-profile-remove'));
    expect((await screen.findByTestId('friends-remove-text')).textContent).toContain('Bob');
    fireEvent.click(screen.getByTestId('friends-remove-confirm'));
    await waitFor(() => expect(screen.getByTestId('friends-list').textContent).not.toContain('Bob'));
    expect(calls).toEqual(['accept', 'remove']);
  }, 15_000);

  it('the profile sheet copies the full id and zooms a real picture (#165)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => ({
          friends: [{ userId: BOB, displayName: 'Bob', picture: 'data:image/png;base64,x' }],
          sentPending: [],
          receivedPending: [],
        }),
      },
    });

    fireEvent.click(await screen.findByTestId(`friends-row-${BOB}`));
    await screen.findByTestId('friend-profile-sheet');
    fireEvent.click(await screen.findByTestId('friend-profile-copy'));
    expect(writeText).toHaveBeenCalledWith(BOB);

    fireEvent.click(screen.getByTestId('friend-profile-avatar'));
    fireEvent.click(await screen.findByTestId('friend-picture-viewer'));
    await waitFor(() => expect(screen.queryByTestId('friend-picture-viewer')).toBeNull());
  }, 15_000);

  it('a space-carrying request explains that accepting also joins (#169)', async () => {
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => ({
          friends: [],
          sentPending: [],
          receivedPending: [
            { id: 'r1', fromUserId: CARA, fromName: 'Cara', toUserId: ME, toName: null, spaceName: 'Big Family' },
          ],
        }),
      },
    });

    const received = await screen.findByTestId('friends-received');
    await waitFor(() => expect(received.textContent).toContain('Accepting also joins Big Family'));
  }, 15_000);

  it('sends a friend request from the id box', async () => {
    const requests: unknown[] = [];
    let sent: { id: string; fromUserId: string; fromName: string | null; toUserId: string; toName: string | null }[] = [];
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => ({ friends: [], sentPending: sent, receivedPending: [] }),
        'POST /friends/requests': (body) => {
          requests.push(body);
          sent = [{ id: 's1', fromUserId: ME, fromName: null, toUserId: BOB, toName: 'Bob' }];
          return {};
        },
      },
    });

    const send = (await screen.findByTestId('friends-add-send')) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(await screen.findByTestId('friends-add-blocker')).toBeTruthy();
    expect(requests).toEqual([]);

    fireEvent.change(await screen.findByTestId('friends-add-input'), { target: { value: ` ${BOB} ` } });
    fireEvent.click(screen.getByTestId('friends-add-send'));
    await screen.findByTestId('friends-sent');
    expect(requests).toEqual([{ toUserId: BOB }]); // trimmed, no space piggyback
    expect((screen.getByTestId('friends-add-input') as HTMLInputElement).value).toBe('');
    expect(screen.queryByTestId('friends-add-blocker')).toBeNull();
  }, 15_000);

  it('#291: a 404 send says "no such user" at the field and pends nothing', async () => {
    const requests: unknown[] = [];
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'POST /friends/requests': (body) => {
          requests.push(body);
          return new Response('', { status: 404 });
        },
      },
    });

    fireEvent.change(await screen.findByTestId('friends-add-input'), { target: { value: 'ghost-id' } });
    fireEvent.click(screen.getByTestId('friends-add-send'));
    expect(await screen.findByTestId('friends-add-notfound')).toBeTruthy();
    expect(requests).toHaveLength(1);
    expect(screen.queryByTestId('friends-sent')).toBeNull();
    expect((screen.getByTestId('friends-add-input') as HTMLInputElement).value).toBe('ghost-id');

    fireEvent.change(screen.getByTestId('friends-add-input'), { target: { value: 'ghost-i' } });
    await waitFor(() => expect(screen.queryByTestId('friends-add-notfound')).toBeNull());
  }, 15_000);

  it('#277 r2: accepting a space-carrying request stamps the arriving space shared', async () => {
    let joined = false;
    renderAppAsUser('/friends', {
      // /me/spaces admits Big Family only after the accept, as a joiner first meets a space
      spaces: [
        { id: 's-user', name: 'Personal' },
        { id: 's-fam', name: 'Big Family' },
      ],
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/spaces': () => (joined ? ['s-user', 's-fam'] : ['s-user']),
        'GET /friends': () => ({
          friends: [],
          sentPending: [],
          receivedPending: joined
            ? []
            : [{ id: 'r1', fromUserId: CARA, fromName: 'Cara', toUserId: ME, toName: null, spaceName: 'Big Family' }],
        }),
        'POST /friends/requests/r1/accept': () => {
          joined = true;
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('friends-accept-r1'));

    // the request names no space id: the stamp keys on what arrived NEW wearing the request's space name
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(
      async () => {
        const row = await db.spaces.get('s-fam');
        expect(row?.kind).toBe('shared');
        expect(row?.createdByName).toBe('Cara');
      },
      { timeout: 10_000 },
    );
    expect((await db.spaces.get('s-user'))?.kind).toBe('personal');
    db.close();
  }, 15_000);

  it('an add-friend handoff focuses the id input on arrival (#180)', async () => {
    const { setFriendsAddIntent } = await import('./friendsHandoff');
    setFriendsAddIntent();
    renderAppAsUser('/friends', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
      },
    });
    const input = await screen.findByTestId('friends-add-input');
    await waitFor(() => expect(document.activeElement).toBe(input));
  }, 15_000);
});

describe('a friend’s enlarged picture answers back like the sheet under it (#825)', () => {
  function Host() {
    const [friend, setFriend] = useState<FriendProfile | null>(null);
    return (
      <div>
        <output data-testid="host-state">{friend ? 'open' : 'closed'}</output>
        <button data-testid="host-open" onClick={() => setFriend({ userId: BOB, displayName: 'Bob', picture: 'data:image/png;base64,x' })}>
          open
        </button>
        <FriendProfileSheet friend={friend} onOpenChange={(open) => !open && setFriend(null)} onRemove={() => undefined} />
      </div>
    );
  }
  const renderHost = () => {
    localStorage.setItem('munni_lang', 'en');
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const before = createRoute({ getParentRoute: () => rootRoute, path: '/before', component: () => <p data-testid="before">before</p> });
    const page = createRoute({ getParentRoute: () => rootRoute, path: '/friends', component: Host });
    const { history, personBack } = personHistory(['/before', '/friends']);
    const router = createRouter({ routeTree: rootRoute.addChildren([before, page]), history });
    render(
      <LangProvider>
        <RouterProvider router={router} />
      </LangProvider>,
    );
    return { entry: () => router.history.location.state.__TSR_index, back: () => act(() => personBack()) };
  };
  const openPicture = async (entry: () => number) => {
    fireEvent.click(await screen.findByTestId('host-open'));
    await waitFor(() => expect(entry()).toBe(2));
    fireEvent.click(await screen.findByTestId('friend-profile-avatar'));
    await screen.findByTestId('friend-picture-viewer');
    await waitFor(() => expect(entry()).toBe(3));
  };

  it('back closes the picture alone, and the next back the profile sheet', async () => {
    const { entry, back } = renderHost();
    await openPicture(entry);
    back();
    await waitFor(() => expect(screen.queryByTestId('friend-picture-viewer')).toBeNull());
    expect(screen.getByTestId('host-state').textContent).toBe('open');
    expect(entry()).toBe(2);
    back();
    await waitFor(() => expect(screen.getByTestId('host-state').textContent).toBe('closed'));
    expect(entry()).toBe(1);
  });

  it('a tap on the picture closes it and takes its entry out again', async () => {
    const { entry } = renderHost();
    await openPicture(entry);
    fireEvent.click(screen.getByTestId('friend-picture-viewer'));
    await waitFor(() => expect(entry()).toBe(2));
    expect(screen.queryByTestId('friend-picture-viewer')).toBeNull();
    expect(screen.getByTestId('host-state').textContent).toBe('open');
  });
});
