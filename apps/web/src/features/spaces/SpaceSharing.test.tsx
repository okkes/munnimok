// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';

const ME = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';
const CARA = '33333333-3333-3333-3333-333333333333';

const member = (userId: string, name: string, role: string) => ({ userId, displayName: name, role, picture: null });

describe('SpaceSharing (user identity, scripted server)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('#391: a locked space shows the invitation switch off and no invite door; the owner opens invitations right there', async () => {
    renderAppAsUser('/spaces/s-user/members', {
      spaces: [{ id: 's-user', name: 'Personal', inviteLock: 1 }],
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner')],
        'GET /friends': () => ({ friends: [{ userId: BOB, displayName: 'Bob' }], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => [],
      },
    });

    const toggle = await screen.findByTestId('space-invite-toggle');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByTestId('space-members-add')).toBeNull();
    expect(screen.queryByTestId('space-addfriend-input')).toBeNull();

    fireEvent.click(toggle);
    expect(await screen.findByTestId('space-members-add', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByTestId('space-invite-toggle').getAttribute('aria-checked')).toBe('true');
  }, 15_000);

  it('owner invites via the ONE sheet: search narrows, role travels, cancel confirms (#170/#171/#304/#303)', async () => {
    let outgoing: { id: string; toUserId: string; toName: string; role: string }[] = [];
    const sentBodies: unknown[] = [];
    let revoked = 0;
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner')],
        'GET /friends': () => ({
          friends: [
            { userId: BOB, displayName: 'Bob' },
            { userId: CARA, displayName: 'Cara' },
          ],
          sentPending: [],
          receivedPending: [],
        }),
        'GET /spaces/s-user/invites': () => outgoing,
        'POST /spaces/s-user/invites': (body) => {
          sentBodies.push(body);
          outgoing = [{ id: 'inv1', toUserId: BOB, toName: 'Bob', role: 'reader' }];
          return {};
        },
        'DELETE /spaces/invites/inv1': () => {
          revoked += 1;
          outgoing = [];
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-members-add'));
    await screen.findByTestId('space-invite-sheet');
    await screen.findByTestId(`space-invite-row-${CARA}`);
    fireEvent.change(screen.getByTestId('space-invite-search'), { target: { value: 'bo' } });
    await waitFor(() => expect(screen.queryByTestId(`space-invite-row-${CARA}`)).toBeNull());

    fireEvent.click(screen.getByTestId(`space-invite-row-${BOB}`));
    expect((await screen.findByTestId('space-invite-full-id')).textContent).toBe(BOB);
    fireEvent.click(screen.getByTestId('space-invite-role-reader'));
    fireEvent.click(screen.getByTestId('space-invite-send'));

    expect(await screen.findByTestId('space-invite-sent')).toBeTruthy();
    const pendingRow = (await screen.findByTestId('space-invite-revoke-inv1')).closest('div')!;
    expect(sentBodies[0]).toMatchObject({ toUserId: BOB, role: 'reader', spaceName: 'Personal' });
    expect(pendingRow.textContent).toContain('Reader');

    fireEvent.click(screen.getByTestId('space-invite-revoke-inv1'));
    expect((await screen.findByTestId('space-revoke-body')).textContent).toContain('Bob');
    fireEvent.click(screen.getByTestId('space-revoke-cancel'));
    expect(revoked).toBe(0);
    expect(screen.getByTestId('space-invite-revoke-inv1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('space-invite-revoke-inv1'));
    fireEvent.click(await screen.findByTestId('space-revoke-confirm'));
    await waitFor(() => expect(screen.queryByTestId('space-invite-revoke-inv1')).toBeNull());
    expect(revoked).toBe(1);
  }, 15_000);

  it('member rows open the sheet: member-since, role change and kick live there (#172)', async () => {
    let members = [
      member(ME, 'Me', 'owner'),
      { ...member(BOB, 'Bob', 'contributor'), joinedAt: '2026-03-05T12:00:00Z' },
    ];
    const roleChanges: unknown[] = [];
    let kickUrl: URL | null = null;
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => members,
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => [],
        [`PUT /spaces/s-user/members/${BOB}/role`]: (body) => {
          roleChanges.push(body);
          members = [members[0], { ...members[1], role: 'reader' }];
          return {};
        },
        [`DELETE /spaces/s-user/members/${BOB}`]: (_body, url) => {
          kickUrl = url;
          members = [members[0]];
          return {};
        },
      },
    });

    expect(screen.queryByTestId(`space-role-${BOB}`)).toBeNull();
    expect(screen.queryByTestId(`space-kick-${BOB}`)).toBeNull();
    fireEvent.click(await screen.findByTestId(`member-row-${BOB}`));
    expect((await screen.findByTestId('member-sheet-id')).textContent).toBe(BOB);
    expect(screen.getByTestId('member-sheet-since').textContent).toContain('2026');

    fireEvent.click(screen.getByTestId('member-sheet-role-reader'));
    await waitFor(() => expect(roleChanges).toEqual([{ role: 'reader', spaceName: 'Personal' }]));

    fireEvent.click(screen.getByTestId('member-sheet-remove'));
    expect((await screen.findByTestId('space-kick-body')).textContent).toContain('Bob');
    fireEvent.click(screen.getByTestId('space-kick-confirm'));
    await waitFor(() => expect(screen.queryByTestId(`member-row-${BOB}`)).toBeNull());
    expect(kickUrl!.searchParams.get('spaceName')).toBe('Personal');
  }, 15_000);

  it('a removal or a role change the server refused is not written into the history, and the member stays listed', async () => {
    const asked: string[] = [];
    let loads = 0;
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => {
          loads += 1;
          return [member(ME, 'Me', 'owner'), member(BOB, 'Bob', 'contributor')];
        },
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => [],
        [`PUT /spaces/s-user/members/${BOB}/role`]: () => {
          asked.push('role');
          return new Response('{"error":"last owner"}', { status: 400 });
        },
        [`DELETE /spaces/s-user/members/${BOB}`]: () => {
          asked.push('remove');
          return new Response('{}', { status: 403 });
        },
      },
    });
    fireEvent.click(await screen.findByTestId(`member-row-${BOB}`));
    fireEvent.click(await screen.findByTestId('member-sheet-role-reader'));
    await waitFor(() => expect(asked).toEqual(['role']));
    expect((await screen.findByTestId('member-sheet-failed')).textContent).toBe('The server did not accept this. Nothing was changed.');
    fireEvent.click(screen.getByTestId('member-sheet-remove'));
    const confirm = await screen.findByTestId('space-kick-confirm');
    // the list is read again after the answer: by then a history line would have been written
    const before = loads;
    fireEvent.click(confirm);
    await waitFor(() => expect(asked).toEqual(['role', 'remove']));
    await waitFor(() => expect(loads).toBeGreaterThan(before));
    expect(await screen.findByTestId('space-kick-error')).toBeTruthy();
    expect(screen.getByTestId(`member-row-${BOB}`)).toBeTruthy();

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    const kinds = (await db.activities.toArray()).map((a) => a.kind);
    expect(kinds).not.toContain('memberRemove');
    expect(kinds).not.toContain('memberRole');
    db.close();
  }, 15_000);

  it('adding a NEW person carries the space and the picked role (#169)', async () => {
    const friendRequests: unknown[] = [];
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner')],
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => [],
        'POST /friends/requests': (body) => {
          friendRequests.push(body);
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-members-add'));
    await screen.findByTestId('space-invite-sheet');

    fireEvent.click(await screen.findByTestId('space-addfriend-send'));
    expect(await screen.findByTestId('space-addfriend-blocker')).toBeTruthy();
    expect(friendRequests).toEqual([]);

    expect(screen.getByTestId('space-addfriend-autonote').textContent).toContain('Personal');
    fireEvent.change(screen.getByTestId('space-addfriend-input'), { target: { value: 'some-user-id' } });
    fireEvent.click(screen.getByTestId('space-addfriend-role-reader'));
    fireEvent.click(screen.getByTestId('space-addfriend-send'));
    expect(await screen.findByTestId('space-addfriend-sent')).toBeTruthy();
    expect(friendRequests).toEqual([
      { toUserId: 'some-user-id', spaceId: 's-user', role: 'reader', spaceName: 'Personal' },
    ]);
  }, 15_000);

  it('a reader sees the read-only note on space settings', async () => {
    renderAppAsUser('/spaces/s-user', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'reader')],
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => new Response('', { status: 403 }), // not an owner
      },
    });

    expect(await screen.findByTestId('space-reader-note')).toBeTruthy();
  }, 15_000);

  it('a member leaves the space from space settings: server removal, then local purge', async () => {
    const removals: string[] = [];
    renderAppAsUser('/spaces/s-user', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'contributor')],
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => new Response('', { status: 403 }),
        [`DELETE /spaces/s-user/members/${ME}`]: () => {
          removals.push(ME);
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-edit-leave'));
    fireEvent.click(await screen.findByTestId('space-edit-leave-sheet-confirm'));

    await screen.findByTestId('screen-spaces', {}, { timeout: 5000 });
    expect(removals).toEqual([ME]);
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => expect(await db.spaces.get('s-user')).toBeUndefined());
    db.close();
  }, 15_000);

  it('a leave whose answer got lost keeps the space until the server says the person is out, and asks it once', async () => {
    let asked = 0;
    let out = false;
    renderAppAsUser('/spaces/s-user', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => (out ? new Response('', { status: 403 }) : [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'contributor')]),
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => new Response('', { status: 403 }),
        [`DELETE /spaces/s-user/members/${ME}`]: () => {
          asked += 1;
          throw new TypeError('Failed to fetch');
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-edit-leave'));
    fireEvent.click(await screen.findByTestId('space-edit-leave-sheet-confirm'));

    expect((await screen.findByTestId('space-edit-leave-sheet-error')).textContent).toBe("Couldn't confirm the change. Check your connection and try again.");
    expect(screen.getByTestId('space-edit-leave-sheet-confirm')).toBeTruthy();
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    expect(await db.spaces.get('s-user')).toBeTruthy();

    out = true;
    act(() => void window.dispatchEvent(new Event('online')));
    await screen.findByTestId('screen-spaces');
    expect(await db.spaces.get('s-user')).toBeUndefined();
    expect(asked).toBe(1);
    db.close();
  }, 15_000);

  it('a leave the server refuses says it was refused on the members screen’s sheet', async () => {
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'contributor')],
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => new Response('', { status: 403 }),
        [`DELETE /spaces/s-user/members/${ME}`]: () => new Response('', { status: 403 }),
      },
    });

    fireEvent.click(await screen.findByTestId('space-leave'));
    fireEvent.click(await screen.findByTestId('space-leave-confirm'));

    expect((await screen.findByTestId('space-leave-error')).textContent).toContain('did not accept');
    fireEvent.click(screen.getByTestId('space-leave-cancel'));
    fireEvent.click(screen.getByTestId('space-leave'));
    await screen.findByTestId('space-leave-confirm');
    expect(screen.queryByTestId('space-leave-error')).toBeNull();
  }, 15_000);

  it('a reader sees no invite tools on the members screen', async () => {
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'reader')],
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => new Response('', { status: 403 }), // not an owner
      },
    });

    await screen.findByTestId('screen-space-members');
    await waitFor(() => expect(screen.queryByTestId('space-addfriend-input')).toBeNull());
    expect(screen.queryByTestId('space-members-add')).toBeNull();
    fireEvent.click(await screen.findByTestId(`member-row-${BOB}`));
    await screen.findByTestId('member-sheet');
    expect(await screen.findByTestId('member-sheet-rolelabel')).toBeTruthy();
    expect(screen.queryByTestId('member-sheet-role-reader')).toBeNull();
    expect(screen.queryByTestId('member-sheet-remove')).toBeNull();
  }, 15_000);

  it('pending space invites show on the Spaces tab; accepting clears the banner and stamps the space shared (#277 r2)', async () => {
    let invites = [
      { id: 'i1', spaceId: 's-new', spaceName: 'Big Family', fromUserId: BOB, fromName: 'Bob', role: 'contributor' },
    ];
    const responses: string[] = [];
    renderAppAsUser('/spaces', {
      // the joined space syncs in still claiming kind personal: the owner-side flip never reached this device
      spaces: [
        { id: 's-user', name: 'Personal' },
        { id: 's-new', name: 'Big Family' },
      ],
      api: {
        'GET /me/invites': () => invites,
        'POST /spaces/invites/i1/accept': () => {
          responses.push('accept');
          invites = [];
          return {};
        },
      },
    });

    const banner = await screen.findByTestId('space-invites');
    expect(banner.textContent).toContain('Big Family');
    expect(banner.textContent).toContain('Bob');

    fireEvent.click(screen.getByTestId('space-invite-accept-i1'));
    await waitFor(() => expect(screen.queryByTestId('space-invites')).toBeNull());
    expect(responses).toEqual(['accept']);

    expect(await screen.findByTestId('space-shared-badge-s-new', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByTestId('space-row-s-new').textContent).toContain('Bob');
  }, 15_000);

  it('#277 r2 heal: a 2-member payload flips a joiner row that still says personal', async () => {
    const membersApi = {
      'GET /me': () => ({ userId: ME, displayName: 'Me' }),
      'GET /me/invites': () => [],
      'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'contributor')],
      'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
      'GET /spaces/s-user/invites': () => new Response('', { status: 403 }), // not an owner
    };
    renderAppAsUser('/spaces/s-user/members', {
      spaces: [{ id: 's-user', name: 'Family' }], // arrives kind personal
      api: membersApi,
    });

    // the member list loading IS the heal trigger
    await screen.findByTestId(`member-row-${BOB}`);
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB(USER_TEST_DB);
    await waitFor(async () => {
      const row = await db.spaces.get('s-user');
      expect(row?.kind).toBe('shared');
      expect(row?.createdByName).toBe('Bob');
    });
    db.close();

    cleanup();
    renderAppAsUser('/spaces', { spaces: [{ id: 's-user', name: 'Family' }], api: membersApi });
    expect(await screen.findByTestId('space-shared-badge-s-user', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByTestId('space-row-s-user').textContent).toContain('Bob');
  }, 15_000);

  it('#291: a friend request pends right there; 404 AND a malformed id both say no such user (r2)', async () => {
    let sent: { id: string; toUserId: string; toName: string | null; spaceName: string }[] = [];
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner')],
        'GET /friends': () => ({ friends: [], sentPending: sent, receivedPending: [] }),
        'GET /spaces/s-user/invites': () => [],
        'POST /friends/requests': (body) => {
          const to = (body as { toUserId: string }).toUserId;
          if (to === 'ghost') return new Response('', { status: 404 });
          // ToUserId is a Guid server-side: a malformed id dies in model binding as a 400 before the 404 branch
          if (to === 'not-a-guid') return new Response('', { status: 400 });
          sent = [
            { id: 's1', toUserId: BOB, toName: 'Bob', spaceName: 'Personal' },
            { id: 's2', toUserId: CARA, toName: 'Cara', spaceName: 'Elsewhere' },
          ];
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-members-add'));
    await screen.findByTestId('space-invite-sheet');

    fireEvent.change(await screen.findByTestId('space-addfriend-input'), { target: { value: 'ghost' } });
    fireEvent.click(screen.getByTestId('space-addfriend-send'));
    expect(await screen.findByTestId('space-addfriend-notfound')).toBeTruthy();
    expect(screen.queryByTestId('space-addfriend-sent')).toBeNull();
    expect((screen.getByTestId('space-addfriend-input') as HTMLInputElement).value).toBe('ghost');

    fireEvent.change(screen.getByTestId('space-addfriend-input'), { target: { value: 'not-a-guid' } });
    await waitFor(() => expect(screen.queryByTestId('space-addfriend-notfound')).toBeNull());
    fireEvent.click(screen.getByTestId('space-addfriend-send'));
    expect(await screen.findByTestId('space-addfriend-notfound')).toBeTruthy();
    expect(screen.queryByTestId('space-addfriend-sent')).toBeNull();

    fireEvent.change(screen.getByTestId('space-addfriend-input'), { target: { value: BOB } });
    await waitFor(() => expect(screen.queryByTestId('space-addfriend-notfound')).toBeNull());
    fireEvent.click(screen.getByTestId('space-addfriend-send'));
    const row = await screen.findByTestId(`space-friendpending-${BOB}`);
    expect(row.textContent).toContain('Bob');
    expect(row.textContent).toContain('Friend request pending');
    expect(await screen.findByTestId('space-addfriend-sent')).toBeTruthy();
    // …but only requests carrying THIS space's name
    expect(screen.queryByTestId(`space-friendpending-${CARA}`)).toBeNull();
  }, 15_000);

  it('#292/#304: the self row reads a bare "Me" with the mark AFTER it — a member NAMED Me gets neither', async () => {
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Okkes' }),
        'GET /me/invites': () => [],
        // BOB tries to pose by naming himself "Me"
        'GET /spaces/s-user/members': () => [member(ME, 'Okkes', 'owner'), member(BOB, 'Me', 'contributor')],
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => [],
      },
    });

    const selfRow = await screen.findByTestId(`member-row-${ME}`);
    const mark = await within(selfRow).findByTestId('member-me-icon');
    expect(selfRow.textContent).toContain('Me');
    expect(selfRow.textContent).not.toContain('Okkes');
    const name = within(selfRow).getByText('Me');
    expect(name.compareDocumentPosition(mark) & 4).toBe(4);

    const bobRow = screen.getByTestId(`member-row-${BOB}`);
    expect(within(bobRow).queryByTestId('member-me-icon')).toBeNull();
    expect(bobRow.textContent).toContain('Me');
    expect(bobRow.textContent).not.toContain('Okkes');
  }, 15_000);

  it('#304: leaving from the members screen asks with the aligned danger sheet, then removes + navigates', async () => {
    const removals: string[] = [];
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(BOB, 'Bob', 'owner'), member(ME, 'Me', 'contributor')],
        'GET /friends': () => ({ friends: [], sentPending: [], receivedPending: [] }),
        'GET /spaces/s-user/invites': () => new Response('', { status: 403 }), // not an owner
        [`DELETE /spaces/s-user/members/${ME}`]: () => {
          removals.push(ME);
          return {};
        },
      },
    });

    fireEvent.click(await screen.findByTestId('space-leave'));
    expect(await screen.findByTestId('space-leave-body')).toBeTruthy();
    expect(removals).toEqual([]);

    fireEvent.click(screen.getByTestId('space-leave-cancel'));
    expect(removals).toEqual([]);

    fireEvent.click(screen.getByTestId('space-leave'));
    fireEvent.click(await screen.findByTestId('space-leave-confirm'));
    await screen.findByTestId('screen-spaces', {}, { timeout: 5000 });
    expect(removals).toEqual([ME]);
  }, 15_000);

  it('#291 r2: someone with a pending SPACE invite never doubles as a friend-request row', async () => {
    renderAppAsUser('/spaces/s-user/members', {
      api: {
        'GET /me': () => ({ userId: ME, displayName: 'Me' }),
        'GET /me/invites': () => [],
        'GET /spaces/s-user/members': () => [member(ME, 'Me', 'owner')],
        // the same person is in BOTH sources: the richer space invite must be the only row
        'GET /friends': () => ({
          friends: [],
          sentPending: [
            { id: 's1', toUserId: BOB, toName: 'Bob', spaceName: 'Personal' },
            { id: 's2', toUserId: CARA, toName: 'Cara', spaceName: 'Personal' },
          ],
          receivedPending: [],
        }),
        'GET /spaces/s-user/invites': () => [{ id: 'inv1', toUserId: BOB, toName: 'Bob', role: 'contributor' }],
      },
    });

    await screen.findByTestId('space-invite-revoke-inv1');
    expect(screen.queryByTestId(`space-friendpending-${BOB}`)).toBeNull();
    expect(await screen.findByTestId(`space-friendpending-${CARA}`)).toBeTruthy();
  }, 15_000);
});
