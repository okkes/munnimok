// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { takeAfterLogin } from '@/app/afterLogin';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { DEMO_SPACE_ID, isoDaysAgo } from '@/db/seed';
import { HlcClock } from '@/sync/hlc';
import { OFFLINE_TEST_SPACE, USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { saveEvent } from '@/application/eventStore';
import type { EventFields } from '@/application/eventStore';
import type { EventSplitRow } from '@/db/types';
import { eventScopeId, eventSpaceId, eventSplitId } from '@/domain/eventIds';
import { IGNORED_SET } from '@/domain/events';
import { accountLinkId, txMetaId } from '@/domain/feedIds';
import { tickFields, tickedIn } from '@/domain/tickSet';
import { resetDemoSplits } from './demoSplits';
import { boundEvents, eventSuggestions, pickSplitEvent, skipSuggestion } from './splitEvents';

/** a split's bond as whichever device linked it left it in the event's scope */
const bond = (repo: Repo, eventId: string, splitId: string, more: Partial<EventSplitRow> = {}) =>
  repo.upsert('eventSplit', eventScopeId(eventId), eventSplitId(eventId, splitId), { eventId, splitId, ...more });

/** the test user's events, written as their device writes them: each in its own scope, queued for the server */
async function seedEvents(events: [string, EventFields, string?, string[]?][]): Promise<void> {
  const db = new MunniDB(USER_TEST_DB);
  const repo = new Repo(new DexieBackend(db), new HlcClock('seed-events'), { trackOutbox: true });
  for (const [id, fields, splitId, ignored] of events) {
    await saveEvent(repo, 's-user', id, fields);
    if (splitId) await bond(repo, id, splitId, { name: 'Barcelona', ...tickFields(IGNORED_SET, ignored ?? []) });
  }
  db.close();
}

const bondOf = async (db: MunniDB, eventId: string) => db.eventSplits.get(eventSplitId(eventId, ID));

// happy-dom has no canvas — the downscaler is covered by lib/image.test.ts
vi.mock('@/lib/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/image')>()),
  downscaleImage: vi.fn(async () => 'data:image/jpeg;base64,ZmFrZQ=='),
}));

const ME = '11111111-1111-1111-1111-111111111111';
const ANNA = '22222222-2222-2222-2222-222222222222';
const BEN = '33333333-3333-3333-3333-333333333333';
const CARA = '44444444-4444-4444-4444-444444444444';
const ID = 'split-1';

type Json = Record<string, unknown>;

const entry = (id: string, description: string, cents: number, paidBy: string, shares: [string, number][], more: Json = {}) => ({
  id,
  kind: 'expense',
  paidByUserId: paidBy,
  description,
  amountCents: cents,
  date: '2026-11-10',
  shareMode: 'equal',
  shares: shares.map(([userId, c]) => ({ userId, cents: c })),
  originalCurrency: null,
  originalCents: null,
  hasReceipt: false,
  sourceTxId: null,
  sourceSpaceId: null,
  createdBy: paidBy,
  canEdit: true,
  ...more,
});

const member = (userId: string, displayName: string, role = 'contributor', state = 'active') => ({ userId, role, state, displayName, picture: null, isMe: userId === ME });

function server(over: { split?: Json; members?: Json[]; entries?: Json[]; payments?: Json[]; requests?: Json[] | null; friendInvites?: Json[] | null } = {}) {
  const state = {
    split: {
      id: ID, name: 'Barcelona', currency: 'EUR', status: 'open', role: 'owner', state: 'active', picture: '/events/beach.jpg',
      startDate: null, endDate: null, attachedSpaceId: null, attachedEventId: null, deleteAt: null,
      ...over.split,
    } as Json,
    members: over.members ?? [member(ME, 'Me', 'owner'), member(ANNA, 'Anna')],
    entries: (over.entries ?? [entry('e-tapas', 'Tapas', 3000, ME, [[ME, 1500], [ANNA, 1500]])]) as Json[],
    payments: (over.payments ?? []) as Json[],
    requests: over.requests === undefined ? [] : over.requests,
    friendInvites: over.friendInvites === undefined ? [] : over.friendInvites,
    link: { token: null, expiresAt: null, maxUses: 0, uses: 0, needsApproval: false } as Json,
    gone: false,
  };
  const calls: [string, unknown][] = [];
  const balances = () => {
    const nets = new Map<string, number>();
    for (const e of state.entries as { paidByUserId: string; amountCents: number; shares: { userId: string; cents: number }[] }[]) {
      nets.set(e.paidByUserId, (nets.get(e.paidByUserId) ?? 0) + e.amountCents);
      for (const share of e.shares) nets.set(share.userId, (nets.get(share.userId) ?? 0) - share.cents);
    }
    return nets;
  };
  const summary = () => ({
    ...state.split,
    memberCount: state.members.filter((m) => m.state === 'active').length,
    entryCount: state.entries.length,
    totalCents: state.entries.filter((e) => e.kind === 'expense').reduce((sum, e) => sum + (e.amountCents as number), 0),
    myBalanceCents: balances().get(ME) ?? 0,
  });
  const plan = () => {
    // two people: whoever is behind pays whoever is ahead
    const [debtor] = [...balances()].filter(([, c]) => c < 0);
    const [creditor] = [...balances()].filter(([, c]) => c > 0);
    return debtor && creditor ? [{ fromUserId: debtor[0], toUserId: creditor[0], amountCents: -debtor[1] }] : [];
  };
  const note = (key: string, act?: (body: unknown) => unknown) => (body: unknown) => {
    calls.push([key, body]);
    return act?.(body) ?? { id: ID };
  };
  const stored = (body: unknown): Json => {
    const draft = body as Json & { shares: { userId: string; cents?: number; pct?: number }[]; amountCents: number };
    const among: { userId: string; cents?: number; pct?: number }[] = draft.shares.length > 0 ? draft.shares : state.members.map((m) => ({ userId: m.userId as string }));
    const centsOf = (share: { cents?: number; pct?: number }): number => {
      if (share.cents !== undefined) return share.cents;
      return Math.round(share.pct === undefined ? draft.amountCents / among.length : (draft.amountCents * share.pct) / 100);
    };
    const shares = among.map((share) => ({ userId: share.userId, cents: centsOf(share) }));
    return { ...entry(draft.id as string, draft.description as string, draft.amountCents, draft.paidByUserId as string, []), ...draft, shares, hasReceipt: !!draft.receipt };
  };
  const api: Record<string, (body: unknown, url: URL) => unknown> = {
    'GET /splits': () => (state.gone ? [] : [summary()]),
    'GET /splits/friend-invites': () => [],
    'GET /friends': () => ({ friends: [{ userId: BEN, displayName: 'Ben' }, { userId: ANNA, displayName: 'Anna' }], receivedPending: [] }),
    [`GET /splits/${ID}`]: () => (state.gone ? new Response('{}', { status: 404 }) : { split: summary(), members: state.members, entries: state.entries, payments: state.payments, requests: state.requests, friendInvites: state.friendInvites }),
    [`PUT /splits/${ID}`]: note('update', (body) => Object.assign(state.split, body)),
    [`GET /splits/${ID}/settlement`]: () => plan(),
    [`POST /splits/${ID}/entries`]: note('entry', (body) => void state.entries.push(stored(body))),
    [`POST /splits/${ID}/settle`]: note('settle', () => {
      state.payments = plan().map((p, i) => ({ id: `pay-${i}`, ...p, paidAt: null }));
      state.split.status = 'settled';
      state.entries = state.entries.map((e) => ({ ...e, canEdit: false }));
    }),
    [`POST /splits/${ID}/reopen`]: note('reopen', () => {
      state.payments = [];
      state.split.status = 'open';
    }),
    [`POST /splits/${ID}/payments/pay-0/paid`]: note('paid', (body) => {
      state.payments = state.payments.map((p) => ({ ...p, paidAt: (body as { paid: boolean }).paid ? '2026-11-12T10:00:00Z' : null }));
      if ((body as { paid: boolean }).paid) state.split.status = 'archived';
    }),
    [`POST /splits/${ID}/archive`]: note('archive', () => void (state.split.status = 'archived')),
    [`POST /splits/${ID}/leave`]: note('leave', () => void (state.gone = true)),
    [`POST /splits/${ID}/delete`]: note('delete', () => {
      state.split.deleteAt = '2026-11-19T10:00:00Z';
      return { deleted: false, deleteAt: state.split.deleteAt };
    }),
    [`DELETE /splits/${ID}/delete`]: note('keep', () => void (state.split.deleteAt = null)),
    [`GET /splits/${ID}/invites`]: () => state.link,
    [`POST /splits/${ID}/invites`]: note('link', (body) => (state.link = { token: 'tok-new', expiresAt: null, uses: 0, maxUses: 0, needsApproval: false, ...(body as Json) })),
    [`DELETE /splits/${ID}/invites`]: note('link-stop', () => (state.link = { token: null, expiresAt: null, maxUses: 0, uses: 0, needsApproval: false })),
    [`POST /splits/${ID}/friend-invites`]: note('friend', (body) => void state.friendInvites?.push({ id: 'inv-1', toUserId: (body as { toUserId: string }).toUserId, displayName: 'Ben', picture: null, status: 'pending', createdAt: '2026-11-12T10:00:00Z' })),
    [`DELETE /splits/${ID}/friend-invites/inv-1`]: note('friend-cancel', () => void (state.friendInvites = [])),
    [`POST /splits/${ID}/requests/req-1/approve`]: note('approve', () => {
      state.requests = (state.requests ?? []).filter((r) => r.id !== 'req-1');
      state.members.push(member(CARA, 'Cara'));
    }),
    [`POST /splits/${ID}/requests/req-2/refuse`]: note('refuse', () => void (state.requests = (state.requests ?? []).filter((r) => r.id !== 'req-2'))),
    [`POST /splits/${ID}/members/${ANNA}/promote`]: note('promote', () => void (state.members = state.members.map((m) => (m.userId === ANNA ? { ...m, role: 'owner' } : m)))),
    [`DELETE /splits/${ID}/members/${ANNA}`]: note('remove', () => void (state.members = state.members.map((m) => (m.userId === ANNA ? { ...m, state: 'removed', role: 'contributor' } : m)))),
    [`POST /splits/${ID}/attach`]: note('attach', (body) => void (state.split.attachedEventId = (body as { eventId: string | null }).eventId)),
  };
  return { api, state, calls, sent: (key: string) => calls.filter(([k]) => k === key).map(([, body]) => body) };
}

const text = (testId: string) => screen.getByTestId(testId).textContent ?? '';
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  indexedDB.deleteDatabase(USER_TEST_DB);
  indexedDB.deleteDatabase('munni_demo');
  resetDemoSplits();
});

describe('Splits', () => {
  it('the list sorts splits by where they stand, says what each cost and where I stand, and folds the archived ones away', async () => {
    const base = { currency: 'EUR', role: 'owner', state: 'active', picture: null, startDate: null, endDate: null, attachedSpaceId: null, attachedEventId: null, memberCount: 3, entryCount: 2, deleteAt: null };
    renderAppAsUser('/splits', {
      api: {
        'GET /splits/friend-invites': () => [],
        'GET /splits': () => [
          { ...base, id: 'run', name: 'Wintersport', status: 'open', startDate: '2020-01-01', endDate: '2020-01-08', totalCents: 247_000, myBalanceCents: 4250 },
          { ...base, id: 'plan', name: 'Antwerp', status: 'open', startDate: '2999-01-01', totalCents: 0, myBalanceCents: 0, memberCount: 1 },
          { ...base, id: 'pay', name: 'Lowlands', status: 'settled', totalCents: 125_250, myBalanceCents: -20_450 },
          { ...base, id: 'old', name: 'Barcelona 2025', status: 'archived', totalCents: 87_460, myBalanceCents: 0 },
          { ...base, id: 'del', name: 'Mistake', status: 'open', totalCents: 0, myBalanceCents: 0, deleteAt: '2026-11-19T10:00:00Z' },
        ],
      },
    });
    const running = await screen.findByTestId('splits-section-running');
    expect(running.textContent).toContain('Wintersport');
    expect(running.textContent).toMatch(/1 Jan 2020 – 8 Jan 2020 · 3 members/);
    expect(running.textContent).toContain('Total €2,470.00');
    expect(text('split-standing-run')).toBe('you get €42.50');
    expect(running.textContent).toContain('Being deleted');
    expect(text('splits-section-planned')).toMatch(/Antwerp.*from 1 Jan 2999 · 1 member/);
    expect(text('splits-section-settling')).toContain('Lowlands');
    expect(text('split-standing-pay')).toBe('you owe €204.50');
    expect(screen.queryByTestId('split-row-old')).toBeNull();
    fireEvent.click(screen.getByTestId('splits-archived-toggle'));
    expect(screen.getByTestId('split-row-old').textContent).toContain('Barcelona 2025');
  });

  it('a new split takes a name, a picture, days and a currency; the form says what is missing', async () => {
    const created: unknown[] = [];
    renderAppAsUser('/splits', {
      api: {
        'GET /splits': () => [],
        'GET /splits/friend-invites': () => [],
        'POST /splits': (body) => {
          created.push(body);
          return { id: (body as { id: string }).id };
        },
      },
    });
    await screen.findByTestId('splits-empty');
    fireEvent.click(screen.getByTestId('splits-add'));
    await screen.findByTestId('split-form');
    fireEvent.click(screen.getByTestId('split-create'));
    expect(screen.getByTestId('splitform-name-blocker')).toBeTruthy();
    type('split-name', ' Weekend Antwerp ');
    type('splitform-from', '2026-12-10');
    type('splitform-to', '2026-12-05');
    fireEvent.click(screen.getByTestId('split-create'));
    expect(screen.getByTestId('splitform-dates-blocker')).toBeTruthy();
    expect(created).toHaveLength(0);
    type('splitform-to', '2026-12-12');
    fireEvent.click(screen.getByTestId('splitform-pic-city'));
    fireEvent.click(screen.getByTestId('splitform-currency-CHF'));
    fireEvent.click(screen.getByTestId('split-create'));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ name: 'Weekend Antwerp', currency: 'CHF', picture: '/events/city.jpg', startDate: '2026-12-10', endDate: '2026-12-12', spaceId: 's-user' });
  });

  it('a friend’s invitation waits on the list and in the bell: yes opens the split, no takes it off', async () => {
    let invitations = [{ id: 'inv-9', splitId: ID, splitName: 'Ski trip', picture: null, fromName: 'Anna', createdAt: '2026-11-12T10:00:00Z' }];
    const answers: string[] = [];
    const { api } = server();
    renderAppAsUser('/splits', {
      api: {
        ...api,
        'GET /splits/friend-invites': () => invitations,
        'POST /splits/friend-invites/inv-9/decline': () => {
          answers.push('decline');
          invitations = [];
          return { splitId: null };
        },
        'POST /splits/friend-invites/inv-9/accept': () => {
          answers.push('accept');
          return { splitId: ID };
        },
      },
    });
    expect((await screen.findByTestId('split-invitation-inv-9')).textContent).toContain('Anna invited you to “Ski trip”');
    fireEvent.click(screen.getByTestId('split-invitation-decline-inv-9'));
    await waitFor(() => expect(screen.queryByTestId('split-invitation-inv-9')).toBeNull());

    invitations = [{ id: 'inv-9', splitId: ID, splitName: 'Ski trip', picture: null, fromName: 'Anna', createdAt: '2026-11-12T10:00:00Z' }];
    cleanup();
    renderAppAsUser('/', { api: { ...api, 'GET /splits/friend-invites': () => invitations, 'POST /splits/friend-invites/inv-9/accept': () => ({ splitId: ID }) } });
    fireEvent.click(await screen.findByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-split-invite-inv-9'));
    fireEvent.click(await screen.findByTestId('split-invitation-join-inv-9'));
    await screen.findByTestId('screen-split-detail');
    expect(answers).toEqual(['decline']);
  });

  it('one split: what it cost, who stands where, what settling now would ask, and its expenses', async () => {
    const { api } = server({ split: { startDate: '2026-11-08', endDate: '2026-11-11' } });
    renderAppAsUser(`/splits/${ID}`, { api });
    await screen.findByTestId('split-header');
    expect(text('split-total')).toBe('€30.00');
    expect(screen.getByTestId('split-status').getAttribute('data-status')).toBe('open');
    expect(text('split-header')).toMatch(/8 Nov 2026 – 11 Nov 2026 · 2 members/);
    const ledger = await screen.findByTestId('split-ledger');
    expect(ledger.textContent).toContain('+€15.00');
    expect(ledger.textContent).toContain('-€15.00');
    expect((await screen.findByTestId('split-transfer')).textContent).toContain('Anna owes you €15.00');
    expect(text('split-entries')).toMatch(/Tapas.*paid by you.*€30\.00/);
  });

  it('an expense is read by everyone and changed by its people: the sheet says who, takes a change, and deletes on a second tap', async () => {
    const locked = entry('e-hotel', 'Hotel', 20_000, ANNA, [[ME, 10_000], [ANNA, 10_000]], { canEdit: false, hasReceipt: true, shareMode: 'exact' });
    const { api, sent, state } = server({ split: { role: 'contributor' }, members: [member(ME, 'Me'), member(ANNA, 'Anna', 'owner')], entries: [entry('e-tapas', 'Tapas', 3000, ME, [[ME, 1500], [ANNA, 1500]]), locked] });
    const changed: unknown[] = [];
    const removed: string[] = [];
    renderAppAsUser(`/splits/${ID}`, {
      api: {
        ...api,
        [`GET /splits/${ID}/entries/e-hotel/receipt`]: () => ({ image: 'data:image/jpeg;base64,cGhvdG8=' }),
        [`PUT /splits/${ID}/entries/e-tapas`]: (body) => {
          changed.push(body);
          state.entries = state.entries.map((e) => (e.id === 'e-tapas' ? { ...e, description: (body as { description: string }).description } : e));
          return { id: 'e-tapas' };
        },
        [`DELETE /splits/${ID}/entries/e-tapas`]: () => {
          removed.push('e-tapas');
          state.entries = state.entries.filter((e) => e.id !== 'e-tapas');
          return {};
        },
      },
    });
    fireEvent.click(await screen.findByTestId('split-entry-open-e-hotel'));
    const form = await screen.findByTestId('splitentry-form');
    expect(form.getAttribute('data-readonly')).toBe('true');
    expect(screen.getByTestId('splitentry-readonly')).toBeTruthy();
    expect(screen.queryByTestId('split-entry-save')).toBeNull();
    expect((screen.getByTestId(`splitentry-value-${ANNA}`) as HTMLInputElement).value).toBe('100.00');
    fireEvent.click(screen.getByTestId('splitentry-receipt-view'));
    expect((await screen.findByTestId('splitentry-receipt-image')).getAttribute('src')).toContain('cGhvdG8=');
    expect(screen.queryByTestId('splitentry-receipt-remove')).toBeNull();

    cleanup();
    renderAppAsUser(`/splits/${ID}`, { api: { ...api, [`PUT /splits/${ID}/entries/e-tapas`]: (body) => void changed.push(body), [`DELETE /splits/${ID}/entries/e-tapas`]: () => void removed.push('e-tapas') } });
    fireEvent.click(await screen.findByTestId('split-entry-open-e-tapas'));
    await screen.findByTestId('splitentry-form');
    type('split-entry-desc', 'Tapas and wine');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(changed).toHaveLength(1));
    expect(changed[0]).toMatchObject({ id: 'e-tapas', description: 'Tapas and wine', amountCents: 3000, shareMode: 'equal' });
    // untouched: the photo is not sent along
    expect(changed[0]).not.toHaveProperty('receipt');

    fireEvent.click(await screen.findByTestId('split-entry-open-e-tapas'));
    fireEvent.click(await screen.findByTestId('split-entry-delete'));
    expect(text('split-entry-delete')).toBe('Delete it for everyone?');
    expect(removed).toHaveLength(0);
    fireEvent.click(screen.getByTestId('split-entry-delete'));
    await waitFor(() => expect(removed).toEqual(['e-tapas']));
    expect(sent('entry')).toHaveLength(0);
  }, 15_000);

  it('one of my own transactions becomes an expense: searched across my spaces, copied, and marked in its space', async () => {
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('space', 's-trip', 's-trip', { name: 'Trips', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's-trip', 'acc-trip', { name: 'Card', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    const tx = (id: string, spaceId: string, merchant: string, cents: number, date: string, more: Record<string, unknown> = {}) =>
      repo.upsert('transaction', spaceId, id, { accountId: 'acc-trip', date, amountCents: cents, currency: 'EUR', merchant, needsReview: 0, ...more } as never);
    await tx('tx-ski', 's-trip', 'Ski rental Val Thorens', -18_450, '2026-11-08');
    await tx('tx-salary', 's-trip', 'Salary', 250_000, '2026-11-01');
    await tx('tx-ah', 's-user', 'Albert Heijn', -2310, '2026-11-09');
    await tx('tx-in', 's-user', 'Chalet deposit', -40_000, '2026-10-01', { splitRef: { splitId: ID, name: 'Barcelona' } });
    db.close();

    const { api, sent } = server();
    renderAppAsUser(`/splits/${ID}`, { api });
    fireEvent.click(await screen.findByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-from-tx'));
    await screen.findByTestId('split-tx-sheet');
    // payments of every space, never money that came in; one already in this split says so and cannot be added again
    await screen.findByTestId('split-tx-tx-ski');
    expect(screen.getByTestId('split-tx-tx-ah')).toBeTruthy();
    expect(screen.queryByTestId('split-tx-tx-salary')).toBeNull();
    expect((screen.getByTestId('split-tx-tx-in') as HTMLButtonElement).disabled).toBe(true);
    expect(text('split-tx-tx-in')).toContain('in split “Barcelona”');
    fireEvent.click(screen.getByTestId('split-tx-space-s-user'));
    expect(screen.queryByTestId('split-tx-tx-ski')).toBeNull();
    fireEvent.click(screen.getByTestId('split-tx-space-all'));
    type('split-tx-search', '184,50');
    await waitFor(() => expect(screen.queryByTestId('split-tx-tx-ah')).toBeNull());
    type('split-tx-search', '2026-11-08');
    expect(screen.getByTestId('split-tx-tx-ski')).toBeTruthy();
    type('split-tx-search', 'nothing like it');
    expect(screen.getByTestId('split-tx-none')).toBeTruthy();
    type('split-tx-search', 'ski');
    fireEvent.click(screen.getByTestId('split-tx-tx-ski'));

    await screen.findByTestId('splitentry-from-tx');
    expect((screen.getByTestId('split-entry-desc') as HTMLInputElement).value).toBe('Ski rental Val Thorens');
    expect((screen.getByTestId('split-entry-amount') as HTMLInputElement).value).toBe('184.50');
    expect((screen.getByTestId('split-entry-date') as HTMLInputElement).value).toBe('2026-11-08');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(sent('entry')).toHaveLength(1));
    expect(sent('entry')[0]).toMatchObject({ description: 'Ski rental Val Thorens', amountCents: 18_450, date: '2026-11-08', sourceTxId: 'tx-ski', sourceSpaceId: 's-trip' });

    const check = new MunniDB(USER_TEST_DB);
    await waitFor(async () => expect((await check.transactions.get('tx-ski'))?.splitRef).toEqual({ splitId: ID, name: 'Barcelona' }));
    check.close();
  }, 20_000);

  it('a transaction is found by its amount written in its own currency’s decimals', async () => {
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's-user', 'acc-card', { name: 'Card', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    const tx = (id: string, merchant: string, currency: string) =>
      repo.upsert('transaction', 's-user', id, { accountId: 'acc-card', date: '2026-11-08', amountCents: -1234, currency, merchant, needsReview: 0 } as never);
    await tx('tx-yen', 'Ramen bar', 'JPY');
    await tx('tx-euro', 'Bakery', 'EUR');
    await tx('tx-dinar', 'Spice market', 'KWD');
    db.close();

    const { api } = server();
    renderAppAsUser(`/splits/${ID}`, { api });
    fireEvent.click(await screen.findByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-from-tx'));
    await screen.findByTestId('split-tx-tx-dinar');
    const found = () => ['tx-yen', 'tx-euro', 'tx-dinar'].filter((id) => screen.queryByTestId(`split-tx-${id}`));
    type('split-tx-search', '1234');
    await waitFor(() => expect(found()).toEqual(['tx-yen']));
    type('split-tx-search', '12,34');
    await waitFor(() => expect(found()).toEqual(['tx-euro']));
    type('split-tx-search', '1.234');
    await waitFor(() => expect(found()).toEqual(['tx-dinar']));
  }, 20_000);

  it('a save tried again after an answer that never came is the same payment and the same expense: one id per draft', async () => {
    const { api } = server();
    const bodies: { id: string }[] = [];
    const lostOnce = (body: unknown) => {
      bodies.push(body as { id: string });
      return bodies.length % 2 === 1 ? new Response('{}', { status: 503 }) : { id: (body as { id: string }).id };
    };
    renderAppAsUser(`/splits/${ID}`, { api: { ...api, [`POST /splits/${ID}/entries`]: lostOnce } });
    fireEvent.click(await screen.findByTestId('split-settle'));
    await screen.findByTestId('split-payment-sheet');
    fireEvent.click(screen.getByTestId('split-payment-save'));
    await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    await waitFor(() => expect((screen.getByTestId('split-payment-save') as HTMLButtonElement).disabled).toBe(false));
    expect((await screen.findByTestId('split-payment-failed')).textContent).toBe("Couldn't confirm the change. Check your connection and try again.");
    const first = bodies.length;
    fireEvent.click(screen.getByTestId('split-payment-save'));
    await waitFor(() => expect(bodies.length).toBeGreaterThan(first));
    expect(new Set(bodies.map((b) => b.id)).size).toBe(1);

    cleanup();
    bodies.length = 0;
    renderAppAsUser(`/splits/${ID}`, { api: { ...api, [`POST /splits/${ID}/entries`]: lostOnce } });
    fireEvent.click(await screen.findByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-manual'));
    await screen.findByTestId('splitentry-form');
    type('split-entry-desc', 'Taxi');
    type('split-entry-amount', '24,00');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await screen.findByTestId('splitentry-failed');
    const before = bodies.length;
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(bodies.length).toBeGreaterThan(before));
    expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
  }, 20_000);

  it('a payment between two members is recorded from what settling would ask, or from scratch', async () => {
    const { api, sent } = server();
    renderAppAsUser(`/splits/${ID}`, { api });
    fireEvent.click(await screen.findByTestId('split-settle'));
    await screen.findByTestId('split-payment-sheet');
    expect((screen.getByTestId('split-payment-amount') as HTMLInputElement).value).toBe('15.00');
    type('split-payment-amount', '10,00');
    fireEvent.click(screen.getByTestId('split-payment-save'));
    await waitFor(() => expect(sent('entry')).toHaveLength(1));
    expect(sent('entry')[0]).toMatchObject({ kind: 'settlement', paidByUserId: ANNA, amountCents: 1000, shareMode: 'exact', shares: [{ userId: ME, cents: 1000 }] });
    await waitFor(() => expect(text('split-entries')).toContain('Anna paid you back'));
    await waitFor(() => expect(text('split-transfer')).toContain('€5.00'));

    fireEvent.click(screen.getByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-payment'));
    type('split-payment-amount', '5,00');
    expect((screen.getByTestId('split-payment-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId(`split-payment-to-${ME}`));
    expect((screen.getByTestId('split-payment-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId(`split-payment-to-${ANNA}`));
    fireEvent.click(screen.getByTestId('split-payment-save'));
    await waitFor(() => expect(sent('entry')).toHaveLength(2));
    expect(sent('entry')[1]).toMatchObject({ kind: 'settlement', paidByUserId: ME, shares: [{ userId: ANNA, cents: 500 }] });
  }, 15_000);

  it('the people of a split: owners promote, take out and answer the queue; the link has its limits and a code; a friend is asked and un-asked', async () => {
    const { api, sent, state } = server({
      requests: [
        { id: 'req-1', userId: CARA, displayName: 'Cara', picture: null, createdAt: '2026-11-12T09:00:00Z' },
        { id: 'req-2', userId: BEN, displayName: null, picture: null, createdAt: '2026-11-12T09:05:00Z' },
      ],
    });
    renderAppAsUser(`/splits/${ID}`, { api });
    const row = await screen.findByTestId('split-people-row');
    expect(row.textContent).toContain('2 waiting to join');
    fireEvent.click(row);
    await screen.findByTestId('split-people');
    expect(text(`split-member-${ME}`)).toMatch(/you.*Owner/);
    expect(text(`split-member-${ANNA}`)).toMatch(/Anna.*Contributor/);

    fireEvent.click(screen.getByTestId(`split-approve-${CARA}`));
    await screen.findByTestId(`split-member-${CARA}`);
    fireEvent.click(await screen.findByTestId(`split-refuse-${BEN}`));
    await waitFor(() => expect(screen.queryByTestId('split-requests')).toBeNull());
    expect(sent('approve')).toHaveLength(1);
    expect(sent('refuse')).toHaveLength(1);

    fireEvent.click(screen.getByTestId(`split-promote-${ANNA}`));
    await waitFor(() => expect(text(`split-member-${ANNA}`)).toContain('Owner'));
    expect(screen.queryByTestId(`split-promote-${ANNA}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`split-remove-${ANNA}`));
    expect(sent('remove')).toHaveLength(0);
    fireEvent.click(screen.getByTestId(`split-remove-${ANNA}`));
    await waitFor(() => expect(screen.getByTestId(`split-member-${ANNA}`).getAttribute('data-state')).toBe('removed'));
    expect(text(`split-member-${ANNA}`)).toContain('Removed');

    expect(await screen.findByTestId('split-invite-none')).toBeTruthy();
    type('split-link-max', '6');
    type('split-link-days', '14');
    fireEvent.click(screen.getByTestId('split-link-approval'));
    fireEvent.click(screen.getByTestId('split-invite-create'));
    await screen.findByTestId('split-invite-qr');
    expect(sent('link')[0]).toEqual({ maxUses: 6, needsApproval: true, validDays: 14 });
    expect(text('split-invite-link')).toContain('/splits/join/tok-new');
    expect(text('split-invite-facts')).toBe('0 of 6 used · an owner lets people in · no end date');
    fireEvent.click(screen.getByTestId('split-invite-new'));
    expect(screen.getByTestId('split-invite-new-note')).toBeTruthy();
    fireEvent.click(screen.getByTestId('split-invite-create'));
    await waitFor(() => expect(sent('link')).toHaveLength(2));
    expect(sent('link')[1]).toEqual({ maxUses: 0, needsApproval: false, validDays: 0 });
    fireEvent.click(await screen.findByTestId('split-invite-stop'));
    await screen.findByTestId('split-invite-none');
    expect(sent('link-stop')).toHaveLength(1);

    // Anna was taken out, so she is asked like anyone
    const friend = await screen.findByTestId(`split-friend-${BEN}`);
    fireEvent.click(within(friend).getByTestId(`split-friend-invite-${BEN}`));
    await waitFor(() => expect(text(`split-friend-${BEN}`)).toContain('Invited — no answer yet'));
    expect(sent('friend')[0]).toEqual({ toUserId: BEN });
    fireEvent.click(screen.getByTestId(`split-friend-cancel-${BEN}`));
    await waitFor(() => expect(screen.getByTestId(`split-friend-invite-${BEN}`)).toBeTruthy());
    state.friendInvites = [{ id: 'inv-2', toUserId: BEN, displayName: 'Ben', picture: null, status: 'declined', createdAt: '2026-11-12T10:00:00Z' }];
    fireEvent.click(screen.getByTestId(`split-friend-invite-${BEN}`));
    await waitFor(() => expect(sent('friend')).toHaveLength(2));
  }, 25_000);

  it('an owner settles: the plan stands, payments are marked paid and the last one archives; reopen, archive, delete with its countdown, leave', async () => {
    const { api, sent, state } = server();
    renderAppAsUser(`/splits/${ID}`, { api });
    fireEvent.click(await screen.findByTestId('split-settle-now'));
    expect((await screen.findByTestId('split-ask-settle')).textContent).toContain('fewest payments');
    fireEvent.click(screen.getByTestId('split-ask-confirm'));
    await waitFor(() => expect(screen.getByTestId('split-status').getAttribute('data-status')).toBe('settled'));
    expect(text('split-closed-note')).toContain('Settled');
    expect(text('split-payments-cap')).toBe('Payments · 0 of 1 paid');
    expect(text('split-payment-pay-0')).toContain('Anna owes you €15.00');
    expect(screen.queryByTestId('split-add-entry')).toBeNull();
    expect(screen.queryByTestId('split-preview')).toBeNull();

    fireEvent.click(screen.getByTestId('split-reopen'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    await screen.findByTestId('split-preview');
    expect(sent('reopen')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('split-settle-now'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    fireEvent.click(await screen.findByTestId('split-payment-toggle-pay-0'));
    await waitFor(() => expect(screen.getByTestId('split-status').getAttribute('data-status')).toBe('archived'));
    expect(sent('paid')[0]).toEqual({ paid: true });
    expect(screen.getByTestId('split-payment-pay-0').getAttribute('data-paid')).toBe('true');
    expect(text('split-closed-note')).toContain('Archived');
    expect(screen.queryByTestId('split-payment-toggle-pay-0')).toBeNull();
    expect(screen.queryByTestId('split-edit')).toBeNull();
    expect(screen.queryByTestId('split-archive')).toBeNull();

    fireEvent.click(screen.getByTestId('split-delete'));
    expect((await screen.findByTestId('split-ask-delete')).textContent).toContain('7 days');
    fireEvent.click(screen.getByTestId('split-ask-confirm'));
    expect((await screen.findByTestId('split-delete-banner')).textContent).toContain('19 November');
    expect(screen.queryByTestId('split-delete')).toBeNull();
    fireEvent.click(screen.getByTestId('split-keep'));
    await waitFor(() => expect(screen.queryByTestId('split-delete-banner')).toBeNull());
    expect(sent('keep')).toHaveLength(1);

    state.split.status = 'open';
    state.payments = [];
    cleanup();
    renderAppAsUser(`/splits/${ID}`, { api });
    fireEvent.click(await screen.findByTestId('split-archive'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    await waitFor(() => expect(sent('archive')).toHaveLength(1));

    fireEvent.click(await screen.findByTestId('split-leave'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    await screen.findByTestId('screen-splits');
    expect(sent('leave')).toHaveLength(1);
  }, 25_000);

  it('a leave whose answer got lost is found in the server\'s own word, and is not asked a second time', async () => {
    const { api } = server({ split: { role: 'contributor' }, members: [member(ME, 'Me'), member(ANNA, 'Anna', 'owner')], requests: null, friendInvites: null });
    let left = false;
    let asked = 0;
    renderAppAsUser(`/splits/${ID}`, {
      api: {
        ...api,
        [`GET /splits/${ID}`]: (body) => (left ? new Response('{}', { status: 404 }) : api[`GET /splits/${ID}`](body, new URL('http://x'))),
        [`POST /splits/${ID}/leave`]: () => {
          asked += 1;
          throw new DOMException('signal timed out', 'TimeoutError');
        },
      },
    });
    fireEvent.click(await screen.findByTestId('split-leave'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    expect((await screen.findByTestId('split-action-failed')).textContent).toContain("Couldn't confirm");
    expect(screen.getByTestId('screen-split-detail')).toBeTruthy();

    left = true;
    act(() => void window.dispatchEvent(new Event('online')));
    await screen.findByTestId('screen-splits');
    expect(asked).toBe(1);
  }, 25_000);

  it('an action that did not go through says so, and leaving stays on the split until the server has let the person go', async () => {
    const { api } = server({ split: { role: 'contributor' }, members: [member(ME, 'Me'), member(ANNA, 'Anna', 'owner')], requests: null, friendInvites: null });
    let down = true;
    const leaves: number[] = [];
    renderAppAsUser(`/splits/${ID}`, {
      api: {
        ...api,
        [`POST /splits/${ID}/leave`]: (body) => {
          leaves.push(1);
          return down ? new Response('{}', { status: 503 }) : api[`POST /splits/${ID}/leave`](body, new URL('http://x'));
        },
      },
    });
    fireEvent.click(await screen.findByTestId('split-leave'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    expect((await screen.findByTestId('split-action-failed')).textContent).toContain("Couldn't confirm");
    expect(screen.getByTestId('screen-split-detail')).toBeTruthy();
    expect(screen.queryByTestId('screen-splits')).toBeNull();

    down = false;
    fireEvent.click(screen.getByTestId('split-leave'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    await screen.findByTestId('screen-splits');
    expect(leaves.length).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it('a contributor sees the split and its people but none of an owner’s doors; taken out, the split leaves the list and its page says it is gone', async () => {
    const { api, state } = server({ split: { role: 'contributor' }, members: [member(ME, 'Me'), member(ANNA, 'Anna', 'owner')], requests: null, friendInvites: null });
    renderAppAsUser(`/splits/${ID}`, { api });
    await screen.findByTestId('split-actions');
    for (const door of ['split-edit', 'split-settle-now', 'split-archive', 'split-delete', 'split-reopen']) expect(screen.queryByTestId(door)).toBeNull();
    expect(screen.getByTestId('split-leave')).toBeTruthy();
    fireEvent.click(screen.getByTestId('split-people-row'));
    expect((await screen.findByTestId('split-people-owner-note')).textContent).toContain('Only owners invite');
    expect(screen.queryByTestId('split-invite-panel')).toBeNull();
    expect(screen.queryByTestId(`split-remove-${ANNA}`)).toBeNull();

    // the server answers someone taken out as it answers for a split that is deleted
    state.gone = true;
    cleanup();
    renderAppAsUser(`/splits/${ID}`, { api });
    expect((await screen.findByTestId('split-gone')).textContent).toContain('no longer exists');
    cleanup();
    renderAppAsUser('/splits', { api });
    await screen.findByTestId('splits-empty');
    expect(screen.queryByTestId(`split-row-${ID}`)).toBeNull();
  }, 15_000);

  it('an owner changes the split’s facts; its currency stands once something was entered; it sits on one regular event, and ticking another moves it there', async () => {
    await seedEvents([
      ['ev-rome', { name: 'Rome weekend' }],
      ['ev-ski', { name: 'Ski week', archived: 1, note: 'Chalet with the cousins' }],
    ]);
    const { api, sent } = server();
    renderAppAsUser(`/splits/${ID}`, { api });
    fireEvent.click(await screen.findByTestId('split-edit'));
    await screen.findByTestId('split-form');
    expect((screen.getByTestId('split-name') as HTMLInputElement).value).toBe('Barcelona');
    expect(text('splitform-currency-fixed')).toContain('EUR');
    type('split-name', 'Barcelona 2026');
    fireEvent.click(screen.getByTestId('split-create'));
    await waitFor(() => expect(sent('update')).toHaveLength(1));
    expect(sent('update')[0]).toMatchObject({ name: 'Barcelona 2026', currency: 'EUR', picture: '/events/beach.jpg' });

    // the bond is the event's own fact: one event of mine carries this split at a time, and lets go again
    expect(text('split-event-row')).toContain('Not linked to an event');
    fireEvent.click(screen.getByTestId('split-event-row'));
    // #537: an archived event waits behind one row; unfolded it says so and comes after the running ones; the eye shows
    // which event it was before it is ticked
    await screen.findByTestId('split-event-ev-rome');
    expect(screen.queryByTestId('split-event-ev-ski')).toBeNull();
    const fold = screen.getByTestId('split-event-archived-toggle');
    expect(fold.textContent).toBe('Show archived events (1)');
    fireEvent.click(fold);
    expect(fold.textContent).toBe('Hide archived events');
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(text('split-event-ev-ski-archived')).toBe('Archived');
    expect(screen.queryByTestId('split-event-ev-rome-archived')).toBeNull();
    const listed = [...screen.getByTestId('split-events-sheet').querySelectorAll('[data-testid$="-row"]')].map((row) => row.getAttribute('data-testid'));
    expect(listed).toEqual(['split-event-ev-rome-row', 'split-event-ev-ski-row']);
    fireEvent.click(screen.getByTestId('split-event-ev-ski-peek'));
    expect((await screen.findByTestId('split-event-ev-ski-preview')).textContent).toContain('Chalet with the cousins');
    expect(text('split-event-row')).toContain('Not linked to an event');
    fireEvent.click(screen.getByTestId('split-event-ev-rome'));
    await waitFor(() => expect(text('split-event-row')).toBe('Rome weekend'));
    expect(screen.queryByTestId('split-events-moved')).toBeNull();
    fireEvent.click(screen.getByTestId('split-event-ev-ski'));
    await waitFor(() => expect(screen.getByTestId('split-event-ev-ski').getAttribute('aria-pressed')).toBe('true'));
    await waitFor(() => expect(text('split-event-row')).toBe('Ski week'));
    expect(screen.getByTestId('split-event-ev-rome').getAttribute('aria-pressed')).toBe('false');
    expect(text('split-events-moved')).toBe('No longer on “Rome weekend”: a split sits on one of your events.');
    const check = new MunniDB(USER_TEST_DB);
    // the link carries the split's name for the event's people who are not in it
    expect(await bondOf(check, 'ev-ski')).toMatchObject({ eventId: 'ev-ski', splitId: ID, name: 'Barcelona 2026', deleted: 0 });
    expect((await bondOf(check, 'ev-rome'))?.deleted).toBe(1);
    // folded again, the ticked archived event stays in view, and with nothing left behind it the row goes
    fireEvent.click(fold);
    expect(screen.getByTestId('split-event-ev-ski').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('split-event-archived-toggle')).toBeNull();
    fireEvent.click(screen.getByTestId('split-event-ev-ski'));
    await waitFor(() => expect(text('split-event-row')).toBe('Not linked to an event'));
    expect((await bondOf(check, 'ev-ski'))?.deleted).toBe(1);
    // unticked, it keeps its place instead of vanishing under the finger
    await waitFor(() => expect(screen.getByTestId('split-event-ev-ski').getAttribute('aria-pressed')).toBe('false'));
    check.close();
    fireEvent.click(screen.getByTestId('split-events-done'));
    // nothing of this goes to the server: it is the space's own
    expect(sent('attach')).toHaveLength(0);
  }, 15_000);

  it('the events sheet opens with an archived event that is already linked in view, the other archived ones folded below it (#537)', async () => {
    await seedEvents([
      ['ev-lake', { name: 'Lake cabin', archived: 1 }, ID],
      ['ev-fair', { name: 'Village fair', archived: 1 }],
      ['ev-dunes', { name: 'Dune walk', archived: 1 }],
    ]);
    const { api } = server();
    renderAppAsUser(`/splits/${ID}`, { api });
    await waitFor(() => expect(text('split-event-row')).toBe('Lake cabin'));
    fireEvent.click(screen.getByTestId('split-event-row'));
    expect((await screen.findByTestId('split-event-ev-lake')).getAttribute('aria-pressed')).toBe('true');
    expect(text('split-event-ev-lake-archived')).toBe('Archived');
    expect(screen.queryByTestId('split-event-ev-fair')).toBeNull();
    const fold = screen.getByTestId('split-event-archived-toggle');
    expect(fold.textContent).toBe('Show archived events (2)');
    fireEvent.click(fold);
    const sheet = screen.getByTestId('split-events-sheet');
    const order = [...sheet.querySelectorAll('[data-testid$="-row"], [data-testid="split-event-archived-toggle"]')].map((node) => node.getAttribute('data-testid'));
    expect(order).toEqual(['split-event-ev-lake-row', 'split-event-archived-toggle', 'split-event-ev-dunes-row', 'split-event-ev-fair-row']);
    fireEvent.click(fold);
    expect(screen.queryByTestId('split-event-ev-fair')).toBeNull();
    expect(screen.getByTestId('split-event-ev-lake')).toBeTruthy();
  }, 15_000);

  it('a split and its event are compared both ways: add the payment that is missing in one, or ignore it for good', async () => {
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's-user', 'acc', { name: 'Card', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await seedEvents([['ev-rome', { name: 'Rome weekend' }, ID, ['tx-skipped']]]);
    const tx =(id: string, merchant: string, cents: number, more: Record<string, unknown> = {}) =>
      repo.upsert('transaction', 's-user', id, { accountId: 'acc', date: '2026-11-09', amountCents: cents, currency: 'EUR', merchant, needsReview: 0, txType: 'expense', ...more } as never);
    await tx('tx-hotel', 'Hotel Roma', -42_000);
    await tx('tx-taxi', 'Taxi Fiumicino', -5500);
    await tx('tx-pasta', 'Trattoria', -6400, { eventId: 'ev-rome' });
    await tx('tx-gelato', 'Gelateria', -900, { eventId: 'ev-rome' });
    await tx('tx-skipped', 'Souvenirs', -2000, { eventId: 'ev-rome' });
    await tx('tx-refund', 'Refund', 1500, { eventId: 'ev-rome' });
    db.close();
    const mine = (id: string, txId: string, title: string, cents: number) => entry(id, title, cents, ME, [[ME, cents / 2], [ANNA, cents / 2]], { sourceTxId: txId, sourceSpaceId: 's-user' });
    const { api } = server({ entries: [mine('e-hotel', 'tx-hotel', 'Hotel Roma', 42_000), mine('e-taxi', 'tx-taxi', 'Taxi Fiumicino', 5500)] });
    renderAppAsUser(`/splits/${ID}`, { api });

    const toEvent = await screen.findByTestId('split-suggest-to-event');
    expect(toEvent.textContent).toContain('In the split, not yet in “Rome weekend”');
    expect(toEvent.textContent).toContain('Hotel Roma');
    fireEvent.click(screen.getByTestId('split-suggest-ignore-tx-taxi'));
    await waitFor(() => expect(screen.queryByTestId('split-suggest-tx-taxi')).toBeNull());
    fireEvent.click(screen.getByTestId('split-suggest-add-tx-hotel'));
    await waitFor(() => expect(screen.queryByTestId('split-suggest-to-event')).toBeNull());
    const check = new MunniDB(USER_TEST_DB);
    expect((await check.transactions.get('tx-hotel'))?.eventId).toBe('ev-rome');
    expect((await check.transactions.get('tx-taxi'))?.eventId).toBeUndefined();
    expect(tickedIn((await bondOf(check, 'ev-rome'))!, IGNORED_SET)).toEqual(['tx-skipped', 'tx-taxi']);

    // in the event, not in the split: money that came in and what was ignored before stay out
    const toSplit = screen.getByTestId('split-suggest-to-split');
    expect(toSplit.textContent).toContain('In “Rome weekend”, not in the split');
    expect(screen.queryByTestId('split-suggest-tx-skipped')).toBeNull();
    expect(screen.queryByTestId('split-suggest-tx-refund')).toBeNull();
    fireEvent.click(screen.getByTestId('split-suggest-ignore-tx-gelato'));
    await waitFor(() => expect(screen.queryByTestId('split-suggest-tx-gelato')).toBeNull());
    fireEvent.click(screen.getByTestId('split-suggest-add-tx-pasta'));
    await screen.findByTestId('splitentry-from-tx');
    expect((screen.getByTestId('split-entry-desc') as HTMLInputElement).value).toBe('Trattoria');
    expect((screen.getByTestId('split-entry-amount') as HTMLInputElement).value).toBe('64.00');
    check.close();

    cleanup();
    renderAppAsUser('/events/ev-rome', { api });
    expect((await screen.findByTestId(`event-split-pending-${ID}`)).textContent).toBe('1 payment of this event is not in the split');
  }, 20_000);

  it('the join screen says where I stand with a link: its picture and inviter, approval asked first, waiting, taken out, my own, already in', async () => {
    const peek = { splitName: 'Ski trip', currency: 'EUR', picture: '/events/winter.jpg', inviterName: 'Anna', mine: false, member: false, splitId: null, needsApproval: true, waiting: false, removed: false };
    const accepted: unknown[] = [];
    const { api } = server();
    const join = (over: Record<string, unknown>, accept: () => unknown) =>
      renderAppAsUser('/splits/join/tok-abc', {
        api: {
          ...api,
          'GET /splits/invites/tok-abc': () => ({ ...peek, ...over }),
          'POST /splits/invites/tok-abc/accept': (body) => {
            accepted.push(body);
            return accept();
          },
        },
      });

    join({}, () => ({ splitId: null, state: 'waiting' }));
    const card = await screen.findByTestId('split-join-card');
    expect(card.textContent).toContain('Anna invited you to');
    expect(card.textContent).toContain('Ski trip');
    expect(screen.getByTestId('split-join-approval')).toBeTruthy();
    expect(text('split-join-confirm')).toBe('Ask to join');
    fireEvent.click(screen.getByTestId('split-join-confirm'));
    await screen.findByTestId('split-join-waiting');
    expect(accepted[0]).toEqual({ spaceId: 's-user' });

    cleanup();
    join({ needsApproval: false }, () => ({ splitId: ID, state: 'joined' }));
    fireEvent.click(await screen.findByTestId('split-join-confirm'));
    await screen.findByTestId('screen-split-detail');

    cleanup();
    join({ waiting: true }, () => ({}));
    await screen.findByTestId('split-join-waiting');
    cleanup();
    join({ removed: true }, () => ({}));
    expect((await screen.findByTestId('split-join-removed')).textContent).toContain('took you out');
    cleanup();
    join({ needsApproval: false }, () => new Response('{}', { status: 403 }));
    fireEvent.click(await screen.findByTestId('split-join-confirm'));
    await screen.findByTestId('split-join-removed');
    cleanup();
    join({ needsApproval: false }, () => new Response('{}', { status: 404 }));
    fireEvent.click(await screen.findByTestId('split-join-confirm'));
    await screen.findByTestId('split-join-invalid');

    cleanup();
    join({ mine: true, member: true, splitId: ID }, () => ({}));
    await screen.findByTestId('split-join-own');
    cleanup();
    join({ member: true, splitId: ID }, () => ({}));
    await screen.findByTestId('split-join-already');
    fireEvent.click(screen.getByTestId('split-join-open'));
    await screen.findByTestId('screen-split-detail');
  }, 25_000);

  it('joining whose answer got lost is read back from the link: somebody who is in by now is let through, not joined twice', async () => {
    let joined = false;
    let asked = 0;
    renderAppAsUser('/splits/join/tok-lost', {
      api: {
        'GET /splits/invites/tok-lost': () => ({ splitName: 'Weekend', currency: 'EUR', picture: null, inviterName: 'Anna', mine: false, member: joined, splitId: joined ? ID : null, needsApproval: false, waiting: false, removed: false }),
        'POST /splits/invites/tok-lost/accept': () => {
          asked += 1;
          joined = true;
          throw new DOMException('signal timed out', 'TimeoutError');
        },
      },
    });
    fireEvent.click(await screen.findByTestId('split-join-confirm'));
    expect((await screen.findByTestId('split-join-unconfirmed')).textContent).toContain("Couldn't confirm the change.");
    fireEvent.click(screen.getByTestId('split-join-retry'));
    expect(await screen.findByTestId('split-join-already')).toBeTruthy();
    expect(asked).toBe(1);
  }, 25_000);

  it('a link the server cannot be asked about says that and can be tried again; a dead one says so; no account, no joining', async () => {
    let up = false;
    renderAppAsUser('/splits/join/tok-abc', {
      api: {
        'GET /splits/invites/tok-abc': () => (up ? new Response('{}', { status: 404 }) : new Response('{}', { status: 503 })),
      },
    });
    await screen.findByTestId('split-join-unreachable');
    up = true;
    fireEvent.click(screen.getByTestId('split-join-retry'));
    await screen.findByTestId('split-join-invalid');

    cleanup();
    renderApp('/splits/join/tok-abc');
    expect(await screen.findByTestId('split-join-needs-account')).toBeTruthy();
  });

  it('an invitation opened while signed out is remembered for after the sign-in (#538)', async () => {
    renderApp('/splits/join/tok-abc', { signedIn: false });
    await screen.findByTestId('screen-login');
    expect(takeAfterLogin()).toBe('/splits/join/tok-abc');
    // once only: the next sign-in lands on Home again
    expect(takeAfterLogin()).toBeNull();
  });

  it('a regular event shows what its split cost in total, and where I stand; Home shows my running split', async () => {
    // the bond is a row of the event's scope: a link the server kept from before arrives as one (its fold wrote it)
    await seedEvents([['ev-rome', { name: 'Rome weekend' }, ID]]);
    const { api } = server();
    renderAppAsUser('/events/ev-rome', { api });
    const summary = await screen.findByTestId(`event-split-summary-${ID}`);
    expect(summary.textContent).toContain('Barcelona');
    expect(text(`event-split-total-${ID}`)).toBe('€30.00');
    expect(text(`event-split-standing-${ID}`)).toBe('you get €15.00');
    fireEvent.click(summary);
    await screen.findByTestId('screen-split-detail');

    cleanup();
    renderAppAsUser('/', { api });
    const block = await screen.findByTestId('home-split-top');
    expect(block.textContent).toContain('Barcelona');
    expect(block.textContent).toContain('€15.00');
    fireEvent.click(screen.getByTestId('home-splits-all'));
    await screen.findByTestId('screen-splits');
  }, 15_000);

  it('an event carries several splits: each I am in shows its own cost and what is missing from it, one I am not in is only named', async () => {
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's-user', 'acc', { name: 'Card', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    for (const [id, merchant, cents] of [['tx-pasta', 'Trattoria', -6400], ['tx-wine', 'Enoteca', -3000]] as const) {
      await repo.upsert('transaction', 's-user', id, { accountId: 'acc', date: '2026-11-09', amountCents: cents, currency: 'EUR', merchant, needsReview: 0, txType: 'expense', eventId: 'ev-rome' } as never);
    }
    db.close();
    await seedEvents([['ev-rome', { name: 'Rome weekend' }, ID]]);
    const more = new MunniDB(USER_TEST_DB);
    const moreRepo = new Repo(new DexieBackend(more), new HlcClock('seed-more'), { trackOutbox: true });
    await bond(moreRepo, 'ev-rome', 'split-2', { name: 'Lisbon' });
    // someone else in the space linked a split this person is not in
    await bond(moreRepo, 'ev-rome', 'split-9', { name: 'Office party' });
    more.close();

    const { api } = server({ entries: [entry('e-pasta', 'Trattoria', 6400, ME, [[ME, 3200], [ANNA, 3200]], { sourceTxId: 'tx-pasta', sourceSpaceId: 's-user' })] });
    const lisbon = {
      id: 'split-2', name: 'Lisbon', currency: 'EUR', status: 'open', role: 'contributor', state: 'active', picture: null, startDate: null, endDate: null,
      attachedSpaceId: null, attachedEventId: null, deleteAt: null, memberCount: 2, entryCount: 0, totalCents: 0, myBalanceCents: 0,
    };
    const both = {
      ...api,
      'GET /splits': (body: unknown, url: URL) => [...(api['GET /splits'](body, url) as Json[]), lisbon],
      'GET /splits/split-2': () => ({ split: lisbon, members: [member(ME, 'Me'), member(ANNA, 'Anna', 'owner')], entries: [], payments: [], requests: [], friendInvites: [] }),
    };
    renderAppAsUser('/events/ev-rome', { api: both });
    expect((await screen.findByTestId(`event-split-summary-${ID}`)).textContent).toContain('Barcelona');
    expect(text(`event-split-total-${ID}`)).toBe('€64.00');
    expect(text(`event-split-standing-${ID}`)).toBe('you get €32.00');
    expect(text('event-split-summary-split-2')).toContain('Lisbon');
    expect(text('event-split-standing-split-2')).toBe('you are even');
    // each split is compared with the event on its own
    await waitFor(() => expect(text(`event-split-pending-${ID}`)).toBe('1 payment of this event is not in the split'));
    await waitFor(() => expect(text('event-split-pending-split-2')).toBe('2 payments of this event are not in the split'));
    const other = screen.getByTestId('event-split-linked-split-9');
    expect(other.textContent).toBe('Linked to the split “Office party”');
    expect(other.tagName).not.toBe('BUTTON');
    expect(screen.queryByTestId('event-split-summary-split-9')).toBeNull();
    const order = [...screen.getByTestId('event-splits').children].map((node) => node.getAttribute('data-testid'));
    expect(order).toEqual([`event-split-summary-${ID}`, 'event-split-summary-split-2', 'event-split-linked-split-9']);

    cleanup();
    renderAppAsUser(`/splits/${ID}`, { api: both });
    const toSplit = await screen.findByTestId('split-suggest-to-split');
    expect(toSplit.textContent).toContain('Enoteca');
    expect(toSplit.textContent).not.toContain('Trattoria');
  }, 20_000);

  it('a split sits on one of the events a person sees: another takes it over, an event they only read is refused, and older double links stay until changed', async () => {
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Personal', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('space', 's-family', 's-family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    // the family's event as its writers left it: this person only reads it
    await saveEvent(repo, 's-family', 'ev-fam', { name: 'Family dinner' });
    db.close();
    // both links were made before a split sat on one event
    await seedEvents([
      ['ev-rome', { name: 'Rome weekend' }, ID],
      ['ev-ski', { name: 'Ski week' }, ID],
    ]);
    const { api } = server();
    const family = eventScopeId('ev-fam');
    const options = {
      spaces: [
        { id: 's-user', name: 'Personal' },
        { id: 's-family', name: 'Family', kind: 'shared' as const, role: 'reader' as const },
      ],
      roles: { [family]: 'reader' as const },
      api: { ...api, 'GET /me/spaces': () => ['s-user', 's-family', family] },
    };
    renderAppAsUser(`/splits/${ID}`, options);
    await waitFor(() => expect(text('split-event-row')).toBe('Rome weekend, Ski week'));
    fireEvent.click(screen.getByTestId('split-event-row'));
    await waitFor(() => expect(text('split-event-ev-fam-row')).toContain('Family · read only'));
    expect(screen.getByTestId('split-event-ev-rome').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('split-event-ev-ski').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('split-event-ev-ski'));
    await waitFor(() => expect(text('split-event-row')).toBe('Rome weekend'));
    fireEvent.click(screen.getByTestId('split-event-ev-ski'));
    await waitFor(() => expect(text('split-event-row')).toBe('Ski week'));
    expect(text('split-events-moved')).toBe('No longer on “Rome weekend”: a split sits on one of your events.');
    const check = new MunniDB(USER_TEST_DB);
    expect((await bondOf(check, 'ev-rome'))?.deleted).toBe(1);
    expect(await bondOf(check, 'ev-ski')).toMatchObject({ deleted: 0, name: 'Barcelona' });

    fireEvent.click(screen.getByTestId('split-event-ev-fam'));
    expect((await screen.findByTestId('split-events-refused')).textContent).toBe('You can only read “Family dinner”, so its splits stay as they are.');
    expect(await bondOf(check, 'ev-fam')).toBeUndefined();
    expect(text('split-event-row')).toBe('Ski week');
    check.close();

    // a writer of the family put the split on their dinner too: it stays there, and nothing of mine takes it away
    cleanup();
    const theirs = new MunniDB(USER_TEST_DB);
    await bond(new Repo(new DexieBackend(theirs), new HlcClock('family-writer'), { trackOutbox: false }), 'ev-fam', ID, { name: 'Barcelona' });
    theirs.close();
    renderAppAsUser(`/splits/${ID}`, options);
    await waitFor(() => expect(text('split-event-row')).toBe('Family dinner, Ski week'));
    fireEvent.click(screen.getByTestId('split-event-row'));
    await waitFor(() => expect(text('split-event-ev-fam-row')).toContain('read only'));
    fireEvent.click(screen.getByTestId('split-event-ev-rome'));
    expect((await screen.findByTestId('split-events-refused')).textContent).toBe('This split is on “Family dinner”, which you can only read, so it stays there.');
    expect(screen.getByTestId('split-event-ev-rome').getAttribute('aria-pressed')).toBe('false');
    const after = new MunniDB(USER_TEST_DB);
    expect((await bondOf(after, 'ev-rome'))?.deleted).toBe(1);
    expect((await bondOf(after, 'ev-fam'))?.deleted).toBe(0);
    after.close();
  }, 25_000);

  it('in a profile without an account, an event names the splits it carries and nothing more', async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await saveEvent(repo, OFFLINE_TEST_SPACE, 'ev-lake', { name: 'Lake cabin' });
      await bond(repo, 'ev-lake', ID, { name: 'Barcelona' });
      await bond(repo, 'ev-lake', 'split-old');
    });
    renderApp('/events/ev-lake', { identity });
    expect((await screen.findByTestId(`event-split-linked-${ID}`)).textContent).toBe('Linked to the split “Barcelona”');
    expect(text('event-split-linked-split-old')).toBe('Linked to a split');
    expect(screen.queryByTestId(`event-split-summary-${ID}`)).toBeNull();
  });

  it('in the demo, one event carries two splits, each with its own card', async () => {
    renderApp('/splits');
    await screen.findByTestId('splits-demo-note');
    const db = new MunniDB('munni_demo');
    await saveEvent(new Repo(new DexieBackend(db), new HlcClock('seed-demo'), { trackOutbox: false }), DEMO_SPACE_ID, 'ev-alps', { name: 'Alps week' });
    db.close();
    cleanup();
    renderApp('/splits/demo-split-ski');
    fireEvent.click(await screen.findByTestId('split-event-row'));
    fireEvent.click(await screen.findByTestId('split-event-ev-alps'));
    await waitFor(() => expect(text('split-event-row')).toBe('Alps week'));
    cleanup();
    renderApp('/splits/demo-split-antwerp');
    fireEvent.click(await screen.findByTestId('split-event-row'));
    fireEvent.click(await screen.findByTestId('split-event-ev-alps'));
    await waitFor(() => expect(text('split-event-row')).toBe('Alps week'));
    cleanup();
    renderApp('/events/ev-alps');
    expect((await screen.findByTestId('event-split-summary-demo-split-ski')).textContent).toContain('Wintersport Val Thorens');
    expect((await screen.findByTestId('event-split-summary-demo-split-antwerp')).textContent).toContain('Weekend Antwerpen');
  }, 20_000);

  it('the demo shows example splits — running, planned, being settled, archived — and they work on the device', async () => {
    renderApp('/splits');
    expect((await screen.findByTestId('splits-demo-note')).textContent).toContain('example splits');
    expect((await screen.findByTestId('splits-section-running')).textContent).toContain('Wintersport Val Thorens');
    expect(text('splits-section-planned')).toContain('Weekend Antwerpen');
    expect(text('splits-section-settling')).toContain('Lowlands');
    fireEvent.click(screen.getByTestId('splits-archived-toggle'));
    expect(screen.getByTestId('split-row-demo-split-barcelona')).toBeTruthy();

    fireEvent.click(screen.getByTestId('splits-add'));
    type('split-name', 'Camping');
    fireEvent.click(screen.getByTestId('split-create'));
    await screen.findByTestId('screen-split-detail');
    fireEvent.click(await screen.findByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-manual'));
    type('split-entry-desc', 'Tent');
    type('split-entry-amount', '80,00');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(text('split-entries')).toContain('Tent'));
    expect(text('split-total')).toBe('€80.00');
    fireEvent.click(screen.getByTestId('split-delete'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    await screen.findByTestId('screen-splits');
    expect(screen.queryByText('Camping')).toBeNull();

    fireEvent.click(await screen.findByTestId('split-row-demo-split-ski'));
    expect((await screen.findByTestId('split-people-row')).textContent).toContain('1 waiting to join');
    await screen.findByTestId('split-preview');
    fireEvent.click(screen.getByTestId('split-settle-now'));
    fireEvent.click(await screen.findByTestId('split-ask-confirm'));
    await screen.findByTestId('split-payments');
    cleanup();
    renderApp('/splits/demo-split-festival');
    fireEvent.click(await screen.findByTestId('split-payment-toggle-demo-pay-2'));
    await waitFor(() => expect(screen.getByTestId('split-status').getAttribute('data-status')).toBe('archived'));
  }, 30_000);
});

describe('Splits: an event in two spaces', () => {
  it('a payment both spaces show is offered once, and ignoring it hides it in both', async () => {
    indexedDB.deleteDatabase('splits-two-spaces');
    const db = new MunniDB('splits-two-spaces');
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('two-spaces'), { trackOutbox: false });
    const [HOME, FAMILY, FEED] = ['s-home', 's-family', 'feed-joint'];
    for (const [id, name] of [[HOME, 'Home'], [FAMILY, 'Family']]) {
      await repo.upsert('space', id, id, { name, kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
      await repo.upsert('accountLink', id, accountLinkId(id, FEED), { feedSpaceId: FEED, accountId: 'acc-joint', historyFrom: '2026-01-01' });
    }
    await repo.upsert('account', FEED, 'acc-joint', { name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    const paid = (id: string, spaceId: string, merchant: string, cents: number, more: Record<string, unknown> = {}) =>
      repo.upsert('transaction', spaceId, id, { accountId: 'acc-joint', date: '2026-11-09', amountCents: cents, currency: 'EUR', merchant, needsReview: 0, txType: 'expense', ...more } as never);
    await paid('tx-dinner', FEED, 'Lakeside dinner', -8000);
    await paid('tx-hotel', FEED, 'Lake hotel', -20_000);
    await paid('tx-taxi', FEED, 'Taxi', -2500);
    const meta = (spaceId: string, txId: string, fields: Record<string, unknown>) => repo.upsert('txMeta', spaceId, txMetaId(spaceId, txId), { txId, ...fields });
    for (const spaceId of [HOME, FAMILY]) {
      await meta(spaceId, 'tx-dinner', { eventId: 'ev-lake' });
      await meta(spaceId, 'tx-hotel', { eventId: 'ev-lake' });
    }
    // the family added the hotel to the split already: its mark in one space is enough
    await meta(FAMILY, 'tx-hotel', { splitRef: { splitId: ID, name: 'Barcelona' } });
    await repo.upsert('account', FAMILY, 'acc-cash', { name: 'Cash', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('transaction', FAMILY, 'tx-boat', { accountId: 'acc-cash', date: '2026-11-10', amountCents: -1500, currency: 'EUR', merchant: 'Boat rental', needsReview: 0, txType: 'expense', eventId: 'ev-lake' } as never);
    await saveEvent(repo, HOME, 'ev-lake', { name: 'Lake trip' });
    await repo.upsert('eventSpace', eventScopeId('ev-lake'), eventSpaceId('ev-lake', FAMILY), { eventId: 'ev-lake', linkedSpaceId: FAMILY, spaceName: 'Family' });
    await bond(repo, 'ev-lake', ID, { name: 'Barcelona' });

    const [event] = await boundEvents(store, ID);
    const entries = [entry('e-taxi', 'Taxi', 2500, ME, [[ME, 1250], [ANNA, 1250]], { sourceTxId: 'tx-taxi', sourceSpaceId: HOME })] as never;
    const ids = (found: { tx: { id: string } }[]) => found.map((suggestion) => suggestion.tx.id).sort((a, b) => a.localeCompare(b));
    let found = await eventSuggestions(store, ID, [event], entries);
    expect(ids(found.toSplit)).toEqual(['tx-boat', 'tx-dinner']);
    expect(ids(found.toEvent)).toEqual(['tx-taxi']);
    // added to the event from a space this person may change
    expect((await eventSuggestions(store, ID, [event], entries, (spaceId) => spaceId !== HOME)).toEvent[0].tx.spaceId).toBe(FAMILY);
    expect((await eventSuggestions(store, ID, [event], entries, () => false)).toEvent).toEqual([]);

    // the ignore lives on the event's link to the split, which both spaces share
    await skipSuggestion(store, repo, 'ev-lake', ID, 'tx-dinner');
    found = await eventSuggestions(store, ID, [event], entries);
    expect(ids(found.toSplit)).toEqual(['tx-boat']);

    // the split moves to another event and back: what was ignored goes along, also from the link that was taken away
    await saveEvent(repo, HOME, 'ev-cabin', { name: 'Cabin' });
    const split = { id: ID, name: 'Barcelona' };
    const ignoredOn = async (eventId: string) => {
      const held = await bondOf(db, eventId);
      return held?.deleted === 0 ? tickedIn(held, IGNORED_SET) : null;
    };
    expect(await pickSplitEvent(store, repo, split, 'ev-cabin')).toEqual({ outcome: 'linked', movedFrom: ['Lake trip'] });
    expect(await ignoredOn('ev-lake')).toBeNull();
    expect(await ignoredOn('ev-cabin')).toEqual(['tx-dinner']);
    await skipSuggestion(store, repo, 'ev-cabin', ID, 'tx-boat');
    // an answer on a link that is gone is nobody's
    await skipSuggestion(store, repo, 'ev-lake', ID, 'tx-taxi');
    await pickSplitEvent(store, repo, split, 'ev-lake');
    expect(await ignoredOn('ev-cabin')).toBeNull();
    expect(await ignoredOn('ev-lake')).toEqual(['tx-boat', 'tx-dinner']);
    db.close();
  });

  it('From your transactions lists a payment two spaces show once: the row of the space the person is in, else of the first space; each space keeps its own row under its chip', async () => {
    renderApp('/splits');
    await screen.findByTestId('splits-demo-note');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-once'), { trackOutbox: false });
    // Family comes before Demo in the app's order of spaces, Trips after it
    const [FAMILY, TRIPS] = ['a-family', 'z-trips'];
    await repo.upsert('space', FAMILY, FAMILY, { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('space', TRIPS, TRIPS, { name: 'Trips', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const feed = async (feedId: string, spaces: string[], txId: string, merchant: string) => {
      await repo.upsert('account', feedId, `acc-${feedId}`, { name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
      for (const spaceId of spaces) await repo.upsert('accountLink', spaceId, accountLinkId(spaceId, feedId), { feedSpaceId: feedId, accountId: `acc-${feedId}`, historyFrom: isoDaysAgo(400) });
      await repo.upsert('transaction', feedId, txId, { accountId: `acc-${feedId}`, date: isoDaysAgo(3), amountCents: -6_400, currency: 'EUR', merchant, needsReview: 0 } as never);
    };
    await feed('feed-joint', [DEMO_SPACE_ID, FAMILY], 'tx-dinner', 'Lakeside dinner');
    await feed('feed-club', [FAMILY, TRIPS], 'tx-ferry', 'Lakeside ferry');
    // Family added the dinner to this split already: its mark in one space is enough
    await repo.upsert('txMeta', FAMILY, txMetaId(FAMILY, 'tx-dinner'), { txId: 'tx-dinner', needsReview: 0, splitRef: { splitId: 'demo-split-ski', name: 'Wintersport Val Thorens' } });
    await db.meta.put({ key: 'activeSpaceId', value: DEMO_SPACE_ID });
    db.close();
    cleanup();

    renderApp('/splits/demo-split-ski');
    fireEvent.click(await screen.findByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-from-tx'));
    // the demo's own payments fill the first page: the search keeps to these two
    await screen.findByTestId('split-tx-search');
    type('split-tx-search', 'lakeside');
    await screen.findAllByTestId('split-tx-tx-ferry', {}, { timeout: 8000 });
    expect(screen.getAllByTestId('split-tx-tx-dinner')).toHaveLength(1);
    expect(screen.getAllByTestId('split-tx-tx-ferry')).toHaveLength(1);
    expect(text('split-tx-tx-dinner')).toContain('Demo');
    expect(text('split-tx-tx-dinner')).toContain('in split “Wintersport Val Thorens”');
    expect((screen.getByTestId('split-tx-tx-dinner') as HTMLButtonElement).disabled).toBe(true);
    expect(text('split-tx-tx-ferry')).toContain('Family');

    fireEvent.click(screen.getByTestId(`split-tx-space-${TRIPS}`));
    await waitFor(() => expect(text('split-tx-tx-ferry')).toContain('Trips'));
    expect(screen.queryByTestId('split-tx-tx-dinner')).toBeNull();
    fireEvent.click(screen.getByTestId(`split-tx-space-${FAMILY}`));
    await waitFor(() => expect(text('split-tx-tx-dinner')).toContain('Family'));
    expect(screen.getAllByTestId('split-tx-tx-dinner')).toHaveLength(1);
  }, 20_000);
});

describe('Splits: the demo’s stand-in', () => {
  it('keeps to its seed where the server would refuse: no links to follow, no friends to ask, only an owner’s doors for an owner', async () => {
    const { demoSplits } = await import('./demoSplits');
    expect(await demoSplits.peek('anything')).toBe('gone');
    expect(await demoSplits.inviteFriend('demo-split-ski', 'x', 'k')).toBe('refused');
    expect(await demoSplits.get('nope')).toBe('gone');
    expect((await demoSplits.link('demo-split-antwerp'))?.token).toBeNull();
    expect(await demoSplits.promote('demo-split-antwerp', 'demo-sam')).toBe('refused');
  });
});

describe('Splits: entering an expense', () => {
  it('an expense is divided equally among the ticked, by amounts or by percentages — and the form says what does not add up', async () => {
    const { api, sent } = server({ members: [member(ME, 'Me', 'owner'), member(ANNA, 'Anna'), member(BEN, 'Ben')] });
    renderAppAsUser(`/splits/${ID}`, { api });
    fireEvent.click(await screen.findByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-manual'));
    await screen.findByTestId('splitentry-form');

    fireEvent.click(screen.getByTestId('split-entry-save'));
    expect(screen.getByTestId('splitentry-name-blocker')).toBeTruthy();
    expect(screen.getByTestId('splitentry-amount-blocker')).toBeTruthy();

    type('split-entry-desc', 'Taxi');
    type('split-entry-amount', '25,00');
    type('split-entry-date', '2026-11-09');
    fireEvent.click(screen.getByTestId(`split-payer-${ANNA}`));
    fireEvent.click(screen.getByTestId(`splitentry-share-${ANNA}`));
    expect(text('splitentry-shares')).toContain('€12.50');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(sent('entry')).toHaveLength(1));
    expect(sent('entry')[0]).toMatchObject({ kind: 'expense', description: 'Taxi', amountCents: 2500, date: '2026-11-09', paidByUserId: ANNA, shareMode: 'equal', shares: [{ userId: ME }, { userId: BEN }] });
    await waitFor(() => expect(text('split-entries')).toContain('Taxi'));

    fireEvent.click(screen.getByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-manual'));
    type('split-entry-desc', 'Hotel');
    type('split-entry-amount', '100,00');
    fireEvent.click(screen.getByTestId('splitentry-mode-exact'));
    type(`splitentry-value-${ME}`, '40,00');
    type(`splitentry-value-${ANNA}`, '50,00');
    expect(text('splitentry-left')).toBe('€10.00 left to divide');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    expect(sent('entry')).toHaveLength(1);
    type(`splitentry-value-${BEN}`, '20,00');
    expect(text('splitentry-left')).toBe('€10.00 too much');
    type(`splitentry-value-${BEN}`, '10,00');
    expect(screen.queryByTestId('splitentry-left')).toBeNull();
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(sent('entry')).toHaveLength(2));
    expect(sent('entry')[1]).toMatchObject({ shareMode: 'exact', shares: [{ userId: ME, cents: 4000 }, { userId: ANNA, cents: 5000 }, { userId: BEN, cents: 1000 }] });

    fireEvent.click(screen.getByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-manual'));
    type('split-entry-desc', 'Fondue');
    type('split-entry-amount', '90,00');
    fireEvent.click(screen.getByTestId('splitentry-mode-percent'));
    type(`splitentry-value-${ME}`, '50');
    type(`splitentry-value-${ANNA}`, '25');
    expect(text('splitentry-left')).toBe('25% left to divide');
    type(`splitentry-value-${BEN}`, '25');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(sent('entry')).toHaveLength(3));
    expect(sent('entry')[2]).toMatchObject({ shareMode: 'percent', shares: [{ userId: ME, pct: 50 }, { userId: ANNA, pct: 25 }, { userId: BEN, pct: 25 }] });
  }, 20_000);

  it('another currency keeps what was paid there next to what it counts as; a receipt photo rides along', async () => {
    const { api, sent } = server();
    renderAppAsUser(`/splits/${ID}`, { api: { ...api, 'GET /rates/range': () => ({ source: 'ECB', base: 'EUR', days: [{ date: '2026-11-10', rates: { CHF: '0.5' } }] }) } });
    fireEvent.click(await screen.findByTestId('split-add-entry'));
    fireEvent.click(await screen.findByTestId('split-add-manual'));
    type('split-entry-desc', 'Raclette');
    type('split-entry-date', '2026-11-10');
    fireEvent.click(screen.getByTestId('splitentry-foreign-toggle'));
    fireEvent.click(screen.getByTestId('splitentry-foreign-CHF'));
    type('split-entry-amount', '1,00');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    expect(screen.getByTestId('splitentry-foreign-blocker')).toBeTruthy();
    type('splitentry-foreign-amount', '50,00');
    await waitFor(() => expect((screen.getByTestId('split-entry-amount') as HTMLInputElement).value).toBe('100.00'));
    type('split-entry-amount', '101,35');
    fireEvent.change(screen.getByTestId('splitentry-receipt-file'), { target: { files: [new File(['x'], 'bon.jpg', { type: 'image/jpeg' })] } });
    await screen.findByTestId('splitentry-receipt-view');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(sent('entry')).toHaveLength(1));
    expect(sent('entry')[0]).toMatchObject({ amountCents: 10_135, originalCurrency: 'CHF', originalCents: 5000, receipt: 'data:image/jpeg;base64,ZmFrZQ==' });
    await waitFor(() => expect(text('split-entries')).toMatch(/Raclette.*CHF.*€101\.35/));
  }, 15_000);

  it('an expense in another currency that is opened again keeps what it counts as, until what was paid there changes', async () => {
    const rates = vi.fn(() => ({ source: 'ECB', base: 'EUR', days: [{ date: '2026-11-10', rates: { CHF: '0.5' } }] }));
    const changed: unknown[] = [];
    const { api } = server({ entries: [entry('e-souvenirs', 'Souvenirs', 5120, ME, [[ME, 2560], [ANNA, 2560]], { originalCurrency: 'CHF', originalCents: 4900 })] });
    renderAppAsUser(`/splits/${ID}`, { api: { ...api, 'GET /rates/range': rates, [`PUT /splits/${ID}/entries/e-souvenirs`]: (body) => void changed.push(body) } });
    const counts = () => (screen.getByTestId('split-entry-amount') as HTMLInputElement).value;

    fireEvent.click(await screen.findByTestId('split-entry-open-e-souvenirs'));
    await screen.findByTestId('splitentry-form');
    // nothing happens is the point: a rate asked for would be the conversion on its way
    await waitFor(() => expect(rates).toHaveBeenCalled(), { timeout: 500 }).catch(() => undefined);
    expect(rates).not.toHaveBeenCalled();
    expect(counts()).toBe('51.20');
    type('split-entry-desc', 'Souvenirs, Bern');
    fireEvent.click(screen.getByTestId('split-entry-save'));
    await waitFor(() => expect(changed).toHaveLength(1));
    expect(changed[0]).toMatchObject({ description: 'Souvenirs, Bern', amountCents: 5120, originalCurrency: 'CHF', originalCents: 4900 });

    fireEvent.click(await screen.findByTestId('split-entry-open-e-souvenirs'));
    await screen.findByTestId('splitentry-form');
    type('splitentry-foreign-amount', '50,00');
    await waitFor(() => expect(counts()).toBe('100.00'));
  }, 15_000);
});

  it('a new split opened before the space is read takes the space’s currency when it comes, and keeps the name typed meanwhile', async () => {
    const app = renderAppAsUser('/settings', { api: { 'GET /splits': () => [], 'GET /splits/friend-invites': () => [] } });
    await screen.findByTestId('screen-settings');
    await fromAnotherDevice(USER_TEST_DB, async (repo) => void (await repo.upsert('space', 's-user', 's-user', { currency: 'CHF' })));
    const release = holdReads('space');
    await act(() => app.router.navigate({ to: '/splits' }));
    fireEvent.click(await screen.findByTestId('splits-add'));
    type('split-name', 'Weekend Antwerp');
    await release();
    const chosen = (code: string) => screen.getByTestId(`splitform-currency-${code}`).getAttribute('aria-pressed');
    await waitFor(() => expect(chosen('CHF')).toBe('true'));
    expect((screen.getByTestId('split-name') as HTMLInputElement).value).toBe('Weekend Antwerp');

    fireEvent.click(screen.getByTestId('splitform-currency-USD'));
    await fromAnotherDevice(USER_TEST_DB, async (repo) => void (await repo.upsert('space', 's-user', 's-user', { currency: 'GBP' })));
    await act(async () => undefined);
    expect(chosen('USD')).toBe('true');
  }, 20_000);
