// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_TEST_SPACE, USER_TEST_DB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { DEMO_SPACE_ID, isoDaysAgo } from '@/db/seed';
import { HlcClock } from '@/sync/hlc';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { MunniDB, identityDbName } from '@/db/schema';
import { eventScopeId, eventSpaceId, eventSplitId, eventTxId } from '@/domain/eventIds';
import { accountLinkId, txMetaId } from '@/domain/feedIds';
import { eventListUnits, unitsByDay } from './EventDetailScreen';
import { saveEvent, shareEvent } from '@/application/eventStore';
import { fromAnotherDevice, holdReads } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';

// happy-dom has no canvas: the downscaler is covered by lib/image.test.ts (#446)
const FAKE_PHOTO = 'data:image/jpeg;base64,ZmFrZQ==';
vi.mock('@/lib/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/image')>()),
  downscaleImage: vi.fn(async () => FAKE_PHOTO),
}));

// the names of an event's spaces are a read of their own: a test holds it back to see what a screen shows until it answers
const spaceNameRead = vi.hoisted(() => ({ hold: undefined as Promise<void> | undefined }));
vi.mock('@/application/spaceNames', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/application/spaceNames')>();
  return {
    ...real,
    readSpaceNames: async (...args: Parameters<typeof real.readSpaceNames>) => {
      await spaceNameRead.hold;
      return real.readSpaceNames(...args);
    },
  };
});

function holdSpaceNames(): () => void {
  let release: () => void = () => undefined;
  spaceNameRead.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => {
    spaceNameRead.hold = undefined;
    release();
  };
}

const nameBarIn = (el: HTMLElement): Element | null => el.querySelector('[data-testid="space-name-loading"]');

async function createEvent(name: string, from?: string, to?: string, budget?: string) {
  fireEvent.click(await screen.findByTestId('events-add'));
  await screen.findByTestId('eventform-name');
  fireEvent.change(screen.getByTestId('eventform-name'), { target: { value: name } });
  if (from) fireEvent.change(screen.getByTestId('eventform-from'), { target: { value: from } });
  if (to) fireEvent.change(screen.getByTestId('eventform-to'), { target: { value: to } });
  if (budget) fireEvent.change(screen.getByTestId('eventform-budget'), { target: { value: budget } });
  fireEvent.click(screen.getByTestId('eventform-save'));
  await waitFor(() => {
    expect(document.querySelector('[data-testid^="event-card-"]')).toBeTruthy();
  });
  return document.querySelector('[data-testid^="event-card-"]')!;
}

const formValue = (field: string): string => (screen.getByTestId(`eventform-${field}`) as HTMLInputElement).value;
const typeInForm = (field: string, value: string) => fireEvent.change(screen.getByTestId(`eventform-${field}`), { target: { value } });

/** The event's page with its form's read of the space still under way. The page keeps the form mounted behind it, and
 *  that form reads the space as soon as the page is up: a hold put on once the page shows races with that read. Reached
 *  from the list, the page shows from the payments the list read, and every read of the space from then on waits */
async function openEventWhileSpaceIsRead(identity: Awaited<ReturnType<typeof yenProfile>>, eventId: string): Promise<() => Promise<void>> {
  renderApp('/events', { identity });
  const card = await screen.findByTestId(`event-card-${eventId}`);
  const release = holdReads('space');
  fireEvent.click(card);
  await screen.findByTestId('eventdetail-edit');
  return release;
}

/** an offline profile whose space keeps yen, with one event on it whose estimate names no currency of its own */
const yenProfile = () =>
  seedOfflineProfile(async (repo) => {
    await repo.upsert('space', OFFLINE_TEST_SPACE, OFFLINE_TEST_SPACE, { currency: 'JPY' });
    await saveEvent(repo, OFFLINE_TEST_SPACE, 'ev-lake', { name: 'Lake weekend', from: '2026-05-01', to: '2026-05-03', budgetCents: 45_000, note: 'Bring a tent' });
    await repo.store.metaPut('activeSpaceId', OFFLINE_TEST_SPACE);
  });
const offlineDb = (identity: Awaited<ReturnType<typeof yenProfile>>): string => identityDbName(`offline_${(identity as { profileId: string }).profileId}`);

describe('Events (demo identity)', () => {
  beforeEach(() => {
    spaceNameRead.hold = undefined;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('an edited form asks before a stray dismissal drops it (dirty guard)', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    fireEvent.click(await screen.findByTestId('events-add'));
    fireEvent.change(await screen.findByTestId('eventform-name'), { target: { value: 'Ski trip' } });

    fireEvent.keyDown(window, { key: 'Escape' });
    await screen.findByTestId('sheet-discard');
    fireEvent.click(screen.getByTestId('sheet-keep-editing'));
    // test-mode sheets stay mounted: the retained value is the observable, not the confirm's absence
    expect((screen.getByTestId('eventform-name') as HTMLInputElement).value).toBe('Ski trip');

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('sheet-discard'));
    await waitFor(() => expect(screen.queryByTestId('sheet-discard')).toBeNull());
    expect(document.querySelector('[data-testid^="event-card-"]')).toBeNull();
  }, 15_000);

  it('#366: an ask whose edits settle underneath it still answers — Discard closes, nothing is left hidden', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    fireEvent.click(await screen.findByTestId('events-add'));
    fireEvent.change(await screen.findByTestId('eventform-name'), { target: { value: 'Ski trip' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    await screen.findByTestId('sheet-discard');
    fireEvent.change(screen.getByTestId('eventform-name'), { target: { value: '' } });
    expect(screen.getByTestId('sheet-discard')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sheet-discard'));
    await waitFor(() => expect(screen.queryByTestId('sheet-discard')).toBeNull());
    fireEvent.click(await screen.findByTestId('events-add'));
    expect((await screen.findByTestId('eventform-name') as HTMLInputElement).value).toBe('');
  }, 15_000);

  it('an event the device cannot store stays in its form with what was typed, which says so; the next press stores it once', async () => {
    renderApp('/events');
    fireEvent.click(await screen.findByTestId('events-add'));
    fireEvent.change(await screen.findByTestId('eventform-name'), { target: { value: 'Ski trip' } });
    const mend = refuseWrites('eventInfo');
    fireEvent.click(screen.getByTestId('eventform-save'));
    expect((await screen.findByTestId('eventform-save-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(formValue('name')).toBe('Ski trip');
    const db = new MunniDB('munni_demo');
    expect(await db.tableFor('eventSpace').count()).toBe(0);
    await mend();
    fireEvent.click(screen.getByTestId('eventform-save'));
    await waitFor(() => expect(document.querySelectorAll('[data-testid^="event-card-"]')).toHaveLength(1));
    expect(await db.tableFor('eventSpace').count()).toBe(1);
    db.close();
  }, 15_000);

  it('an estimate that reads as no amount is refused with the reason, never dropped; an empty one is no estimate', async () => {
    renderApp('/events');
    fireEvent.click(await screen.findByTestId('events-add'));
    fireEvent.change(await screen.findByTestId('eventform-name'), { target: { value: 'Ski trip' } });
    typeInForm('budget', '1.2.3');
    fireEvent.click(screen.getByTestId('eventform-save'));
    expect(await screen.findByTestId('unreadable-eventform-budget')).toBeTruthy();
    const db = new MunniDB('munni_demo');
    expect(await db.tableFor('eventInfo').count()).toBe(0);
    typeInForm('budget', '');
    fireEvent.click(screen.getByTestId('eventform-save'));
    await waitFor(async () => expect(await db.tableFor('eventInfo').count()).toBe(1));
    db.close();
  }, 15_000);

  it('an event the device cannot take away stays, and its history does not say otherwise', async () => {
    renderApp('/events');
    await createEvent('Ski trip');
    fireEvent.click(document.querySelector('[data-testid^="event-card-"]')!);
    fireEvent.click(await screen.findByTestId('eventdetail-edit'));
    fireEvent.click(await screen.findByTestId('eventform-delete'));
    const mend = refuseWrites('eventSpace');
    fireEvent.click(screen.getByTestId('eventform-delete'));
    expect(await screen.findByTestId('eventform-save-failed')).toBeTruthy();
    const db = new MunniDB('munni_demo');
    expect((await db.tableFor('eventInfo').toArray()).map((row) => row.deleted)).toEqual([0]);
    expect(await db.activities.filter((line) => line.kind === 'eventRemove').count()).toBe(0);
    await mend();
    fireEvent.click(screen.getByTestId('eventform-delete'));
    await waitFor(async () => expect(await db.activities.filter((line) => line.kind === 'eventRemove').count()).toBe(1));
    db.close();
  }, 15_000);

  it('creates an event; the card shows range and a zero total', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    await screen.findByTestId('events-empty');

    const card = await createEvent('Rome trip', isoDaysAgo(180), isoDaysAgo(160), '500');
    expect(card.textContent).toContain('Rome trip');
    expect(card.textContent).toMatch(/€0[.,]00/);
  }, 15_000);

  it('#446 (user): an uploaded picture is dragged into frame; the focus is saved and every rendering crops at it', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    fireEvent.click(await screen.findByTestId('events-add'));
    await screen.findByTestId('eventform-name');
    fireEvent.change(screen.getByTestId('eventform-name'), { target: { value: 'Framed' } });
    expect(screen.queryByTestId('eventform-focus')).toBeNull();
    const file = new File(['x'], 'photo.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('eventform-upload-input'), { target: { files: [file] } });
    const frame = await screen.findByTestId('eventform-focus');
    // a loaded 1200×400 picture in a 300×112 frame overhangs 36px sideways
    frame.getBoundingClientRect = () => ({ width: 300, height: 112, x: 0, y: 0, top: 0, left: 0, right: 300, bottom: 112, toJSON: () => ({}) });
    const img = screen.getByTestId('eventform-focus-img') as HTMLImageElement;
    Object.defineProperty(img, 'naturalWidth', { value: 1200, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 400, configurable: true });
    fireEvent.load(img);
    // dragging the picture 18px left (half the overhang) reveals its right edge
    fireEvent.pointerDown(frame, { pointerId: 1, clientX: 100, clientY: 50 });
    fireEvent.pointerMove(frame, { pointerId: 1, clientX: 82, clientY: 50 });
    fireEvent.pointerUp(frame, { pointerId: 1 });
    await waitFor(() => expect(img.style.objectPosition).toBe('100% 50%'));

    fireEvent.click(screen.getByTestId('eventform-save'));
    const card = await waitFor(() => {
      const found = document.querySelector('[data-testid^="event-card-"]');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    expect((card.querySelector('img') as HTMLElement).style.objectPosition).toBe('100% 50%');
    fireEvent.click(card);
    const hero = await screen.findByTestId('eventdetail-hero');
    expect((hero.querySelector('img') as HTMLElement).style.objectPosition).toBe('100% 50%');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const rows = await db.eventInfos.toArray();
      expect(rows.find((r) => r.name === 'Framed')?.pictureFocus).toEqual({ x: 100, y: 50 });
    });
    db.close();
  }, 20_000);

  it('#195: a nameless save is refused with the blocker; typing clears it', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    await screen.findByTestId('events-empty');

    fireEvent.click(await screen.findByTestId('events-add'));
    await screen.findByTestId('eventform-name');
    expect((screen.getByTestId('eventform-save') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('eventform-save'));
    expect(await screen.findByTestId('eventform-save-blocker')).toBeTruthy();
    expect(screen.getByTestId('eventform-name').getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[data-testid^="event-card-"]')).toBeNull();

    fireEvent.change(screen.getByTestId('eventform-name'), { target: { value: 'Ski trip' } });
    await waitFor(() => expect(screen.queryByTestId('eventform-save-blocker')).toBeNull());
    expect(screen.getByTestId('eventform-name').getAttribute('aria-invalid')).toBe('false');
  }, 15_000);

  it('detail suggests txs in the date range and attach-all adopts them', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Rome trip', isoDaysAgo(180), isoDaysAgo(160));

    fireEvent.click(card);
    await screen.findByTestId('eventdetail-hero');
    // the boot chain (typed-splits migrations, mirror mints, pair matcher) keeps writing and slows emissions: waits get headroom
    const banner = await screen.findByTestId('eventdetail-suggest', {}, { timeout: 15_000 });
    expect(banner.textContent).toMatch(/[1-9]/);

    // pick by a real row id: a prefix query grabbed the eventpick-list container, so the exclusion never toggled
    fireEvent.click(screen.getByTestId('eventdetail-attach-all'));
    await screen.findByTestId('eventpick-list');
    fireEvent.click(await screen.findByTestId('eventpick-dm2')); // exclude the rent
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('eventpick-attach'));
    await waitFor(() => expect(screen.getByTestId('eventdetail-total').textContent).toMatch(/€[1-9]/), { timeout: 15_000 });
    await waitFor(() => expect(screen.getByTestId('eventdetail-find-more').textContent).toMatch(/1/), { timeout: 8000 });
    expect(screen.queryByTestId('eventdetail-suggest')).toBeNull();
    // the boot's background passes may still re-type a row for a moment: the blocks are waited for, not read once
    await screen.findByTestId('eventdetail-cats', {}, { timeout: 8000 });
    await screen.findByTestId('eventdetail-txs', {}, { timeout: 8000 });
    fireEvent.click(screen.getByTestId('eventdetail-find-more'));
    await screen.findByTestId('eventpick-list');
  }, 45_000);

  it('#143: a split offers its parts one by one — the container itself is never a pick', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-partpick'), { trackOutbox: false });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'evsplit', {
      accountId: 'demo_main', date: isoDaysAgo(170), amountCents: -6000, currency: 'EUR',
      merchant: 'Split Dinner', catId: 'restaurants', needsReview: 0,
      // #211: the explicit cats null marks these as PARTS for the boot fold
      cats: null as never,
      splits: [
        { id: 'p1', catId: 'restaurants', amountCents: 4500 },
        { id: 'p2', catId: 'groceries', amountCents: 1500 },
      ],
    });
    const card = await createEvent('Parts trip', isoDaysAgo(180), isoDaysAgo(160));
    fireEvent.click(card);
    await screen.findByTestId('eventdetail-hero');
    await screen.findByTestId('eventdetail-suggest', {}, { timeout: 15_000 });
    fireEvent.click(screen.getByTestId('eventdetail-attach-all'));
    await screen.findByTestId('eventpick-list');

    await screen.findByTestId('eventpick-evsplit-part-0');
    expect(screen.queryByTestId('eventpick-evsplit')).toBeNull();
    // the list ticks what it holds when it opens; a payment that reaches it a moment later is listed unticked, so the
    // test sets both ticks itself instead of counting on which of the two it got
    const ticked = (part: number) => screen.getByTestId(`eventpick-evsplit-part-${part}`).getAttribute('aria-pressed') === 'true';
    if (!ticked(0)) fireEvent.click(screen.getByTestId('eventpick-evsplit-part-0'));
    await waitFor(() => expect(ticked(0)).toBe(true));
    if (ticked(1)) fireEvent.click(screen.getByTestId('eventpick-evsplit-part-1'));
    await waitFor(() => expect(ticked(1)).toBe(false));
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('eventpick-attach'));
    await waitFor(async () => {
      const rowNow = await db.transactions.get('evsplit');
      expect(rowNow?.splits?.[0]?.eventId).toBeTruthy();
      expect(rowNow?.splits?.[1]?.eventId).toBeUndefined();
      expect(rowNow?.eventId ?? undefined).toBeUndefined();
    }, { timeout: 15_000 });
    await screen.findByTestId('tx-part-solo-evsplit-0', {}, { timeout: 8000 });
    db.close();
  }, 45_000);

  it('#447 (user): money received inside the range is offered too — only the person’s own movements stay out', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Graduation', isoDaysAgo(180), isoDaysAgo(160));
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-attach-all'));
    await screen.findByTestId('eventpick-list');
    // the demo salary (dm1, +€2,200) falls in the range: it is a pick now
    await screen.findByTestId('eventpick-dm1');
    // the savings transfer (dm12) is the person’s own money moving — never event money
    expect(screen.queryByTestId('eventpick-dm12')).toBeNull();
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('eventpick-all'));
    fireEvent.click(screen.getByTestId('eventpick-dm1'));
    await waitFor(() => expect(screen.getByTestId('eventpick-attach').textContent).toMatch(/[+]€2[.,]200/));
  }, 20_000);

  it('#448 (user): money received shows as a surplus with a plus, and a credit’s detail offers the event row', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Graduation gift', isoDaysAgo(180), isoDaysAgo(160), '100');
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-attach-all'));
    await screen.findByTestId('eventpick-list');
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('eventpick-all'));
    fireEvent.click(screen.getByTestId('eventpick-dm1')); // the salary: +€2,200
    fireEvent.click(screen.getByTestId('eventpick-dm9')); // a coffee: −€4.50
    fireEvent.click(screen.getByTestId('eventpick-attach'));
    await waitFor(() => expect(screen.getByTestId('eventdetail-total').textContent).toMatch(/[+]€2[.,]195/), { timeout: 15_000 });
    const flows = screen.getByTestId('eventdetail-flows').textContent ?? '';
    expect(flows).toMatch(/4[.,]50/);
    expect(flows).toMatch(/2[.,]200/);
    await waitFor(() => expect(screen.getByTestId('eventdetail-cats').textContent).toMatch(/4[.,]50/), { timeout: 8000 });
    expect(screen.getByTestId('eventdetail-cats').textContent).not.toMatch(/2[.,]200/);
    fireEvent.click(await screen.findByTestId('tx-row-dm1'));
    const row = await screen.findByTestId('tx-detail-event-row');
    expect(row.textContent).toContain('Graduation gift');
  }, 30_000);

  it('#144: select/deselect-all sweep the whole pick list in one tap', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Sweep trip', isoDaysAgo(180), isoDaysAgo(160));
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-attach-all'));
    await screen.findByTestId('eventpick-list');
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });

    expect(screen.getByTestId('eventpick-all').dataset.state).toBe('all');
    fireEvent.click(screen.getByTestId('eventpick-all'));
    expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('eventpick-all').dataset.state).toBe('none');
    fireEvent.click(screen.getByTestId('eventpick-all'));
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false));
  }, 20_000);

  it('tapping a breakdown category unfolds subs and filters the payments (user request)', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Rome trip', isoDaysAgo(180), isoDaysAgo(160));
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-attach-all'));
    await screen.findByTestId('eventpick-list');
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('eventpick-attach'));
    await screen.findByTestId('eventdetail-txs', {}, { timeout: 8000 });
    // attach-all writes one tx at a time and the banner goes before the last row lands: count only once it holds still
    await waitFor(() => expect(screen.queryByTestId('eventdetail-suggest')).toBeNull(), { timeout: 8000 });
    const rows = () => document.querySelectorAll('[data-testid="eventdetail-txs"] [data-testid^="tx-row-"]').length;
    let allCount = -1;
    await waitFor(
      () => {
        const now = rows();
        const settled = now === allCount;
        allCount = now;
        expect(settled).toBe(true);
      },
      { timeout: 8000, interval: 250 },
    );
    const mainRow = document.querySelector('[data-testid^="eventdetail-cat-"]')!;
    fireEvent.click(mainRow);
    await waitFor(() => expect(document.querySelector('[data-testid^="eventdetail-subcat-"]')).toBeTruthy());
    const filtered = document.querySelectorAll('[data-testid="eventdetail-txs"] [data-testid^="tx-row-"]').length;
    expect(filtered).toBeGreaterThan(0);
    expect(filtered).toBeLessThanOrEqual(allCount);

    fireEvent.click(document.querySelector('[data-testid^="eventdetail-subcat-"]')!);
    fireEvent.click(await screen.findByTestId('eventdetail-filter-clear'));
    await waitFor(() =>
      expect(document.querySelectorAll('[data-testid="eventdetail-txs"] [data-testid^="tx-row-"]').length).toBe(allCount),
    );
  }, 20_000);

  it('a transaction can leave the event through the tx-detail picker', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Rome trip', isoDaysAgo(180), isoDaysAgo(160));
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-attach-all'));
    await screen.findByTestId('eventpick-list');
    await waitFor(() => expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('eventpick-attach'));
    const txList = await screen.findByTestId('eventdetail-txs', {}, { timeout: 8000 });

    fireEvent.click(txList.querySelector('button')!);
    const row = await screen.findByTestId('tx-detail-event-row');
    expect(row.textContent).toContain('Rome trip');
    fireEvent.click(row);
    await screen.findByTestId('tx-event-list');
    fireEvent.click(screen.getByTestId('tx-event-none'));
    await waitFor(() => expect(screen.getByTestId('tx-detail-event-row').textContent).toContain('None'));
  }, 20_000);

  it('#570 (user): an event without dates takes transactions from the whole list — looked at first, picked across searches', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Wedding gifts');
    fireEvent.click(card);
    await screen.findByTestId('eventdetail-hero');
    expect(screen.queryByTestId('eventdetail-suggest')).toBeNull();
    fireEvent.click(screen.getByTestId('eventdetail-add'));
    await screen.findByTestId('eventpick-list');
    expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByTestId('eventpick-search'), { target: { value: 'Netflix' } });
    await waitFor(() => expect(screen.queryByTestId('eventpick-dm2')).toBeNull());
    fireEvent.click(await screen.findByTestId('tx-row-dm5'));
    expect((await screen.findByTestId('tx-peek')).textContent).toContain('13.99');
    fireEvent.click(screen.getByTestId('eventpick-peek-toggle'));
    await waitFor(() => expect(screen.getByTestId('eventpick-dm5').getAttribute('aria-pressed')).toBe('true'));

    fireEvent.change(screen.getByTestId('eventpick-search'), { target: { value: 'Spotify' } });
    fireEvent.click(await screen.findByTestId('eventpick-dm4'));
    await waitFor(() => expect(screen.getByTestId('eventpick-attach').textContent).toContain('2'));
    fireEvent.click(screen.getByTestId('eventpick-attach'));
    const txs = await screen.findByTestId('eventdetail-txs', {}, { timeout: 8000 });
    await waitFor(() => {
      expect(txs.querySelector('[data-testid="tx-row-dm4"]')).toBeTruthy();
      expect(txs.querySelector('[data-testid="tx-row-dm5"]')).toBeTruthy();
    });
  }, 30_000);

  it('#537 (user): event pickers label archived events after the active ones and let one be peeked at first', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-537'), { trackOutbox: false });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-live', { name: 'Madeira', from: '2026-05-01', to: '2026-05-08' });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-old', { name: 'Hotel Les Sorbiers', note: 'Mini honeymoon part 2', archived: 1 });
    db.close();
    cleanup();
    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-event-row'));
    const list = await screen.findByTestId('tx-event-list');
    await screen.findByTestId('tx-event-ev-old-archived');
    expect(screen.queryByTestId('tx-event-ev-live-archived')).toBeNull();
    const rows = [...list.querySelectorAll('[data-testid$="-row"]')].map((el) => el.getAttribute('data-testid'));
    expect(rows.indexOf('tx-event-ev-live-row')).toBeLessThan(rows.indexOf('tx-event-ev-old-row'));
    fireEvent.click(screen.getByTestId('tx-event-ev-old-peek'));
    expect((await screen.findByTestId('tx-event-ev-old-preview')).textContent).toContain('Mini honeymoon part 2');
    expect(screen.getByTestId('tx-detail-event-row').textContent).not.toContain('Les Sorbiers');
    fireEvent.click(screen.getByTestId('tx-event-ev-old'));
    await waitFor(() => expect(screen.getByTestId('tx-detail-event-row').textContent).toContain('Les Sorbiers'));
  }, 20_000);

  it('#804: an event peeked at in a picker marks a total that holds a converted payment and says what it left out', async () => {
    const first = renderApp('/events');
    await screen.findByTestId('screen-events');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-peek'), { trackOutbox: false });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-peek', { name: 'Road trip' });
    const paid = { accountId: 'demo_main', date: isoDaysAgo(3), merchant: 'Diner', catId: 'restaurants', needsReview: 0 as const, eventId: 'ev-peek' };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'peek-usd', { ...paid, amountCents: -125_00, currency: 'USD' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'peek-gbp', { ...paid, amountCents: -10_00, currency: 'GBP' });
    await db.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [isoDaysAgo(5)]: { USD: '1.25' } }, asked: {} } });
    db.close();
    first.unmount();

    renderApp('/transactions/dm6');
    fireEvent.click(await screen.findByTestId('tx-detail-event-row'));
    fireEvent.click(await screen.findByTestId('tx-event-ev-peek-peek'));
    // 125 dollars are 100 euro at the fixing before the day; the pounds have no rate
    await waitFor(() => expect(screen.getByTestId('tx-event-ev-peek-preview').textContent).toMatch(/≈ €100[.,]00/), { timeout: 8000 });
    expect(screen.getByTestId('tx-event-ev-peek-preview-not-counted').textContent).toBe('1 amount without an exchange rate is not counted');
  }, 25_000);

  it('#804: on the event page every figure that holds a converted payment reads ≈, a row of euros only does not', async () => {
    const first = renderApp('/events');
    await screen.findByTestId('screen-events');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-fx-detail'), { trackOutbox: false });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-fxd', { name: 'City break', from: isoDaysAgo(4), to: isoDaysAgo(2) });
    const paid = { accountId: 'demo_main', date: isoDaysAgo(3), merchant: 'Bistro', needsReview: 0 as const, eventId: 'ev-fxd' };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'fxd-dinner', { ...paid, catId: 'restaurants', amountCents: -20_00, currency: 'EUR' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'fxd-room', { ...paid, catId: 'hotel', amountCents: -60_00, currency: 'EUR' });
    db.close();
    first.unmount();

    // all in euros: nothing is marked
    const second = renderApp('/events/ev-fxd');
    await waitFor(() => expect(screen.getByTestId('eventdetail-cat-consumption').textContent).toMatch(/€20[.,]00/), { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId('eventdetail-dates').textContent).toMatch(/€26[.,]67 \/ day/));
    expect(screen.getByTestId('eventdetail-cats').textContent).not.toContain('≈');
    expect(screen.getByTestId('eventdetail-dates').textContent).not.toContain('≈');
    second.unmount();

    const again = new MunniDB('munni_demo');
    const repo2 = new Repo(new DexieBackend(again), new HlcClock('seed-fx-detail2'), { trackOutbox: false });
    await repo2.upsert('transaction', DEMO_SPACE_ID, 'fxd-lunch', { ...paid, catId: 'restaurants', amountCents: -12_50, currency: 'USD' });
    await again.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [isoDaysAgo(5)]: { USD: '1.25' } }, asked: {} } });
    again.close();
    renderApp('/events/ev-fxd');
    // 12.50 dollars are 10 euro: the restaurant row holds them, the hotel row is euros only
    await waitFor(() => expect(screen.getByTestId('eventdetail-cat-consumption').textContent).toMatch(/≈ €30[.,]00/), { timeout: 8000 });
    expect(screen.getByTestId('eventdetail-cat-holiday').textContent).not.toContain('≈');
    expect(screen.getByTestId('eventdetail-total').textContent).toMatch(/≈ €90[.,]00/);
    expect(screen.getByTestId('eventdetail-dates').textContent).toMatch(/≈ €30[.,]00 \/ day/);
    fireEvent.click(screen.getByTestId('eventdetail-cat-consumption'));
    await waitFor(() => expect(screen.getByTestId('eventdetail-subcat-restaurants').textContent).toMatch(/≈ €30[.,]00/));
  }, 30_000);

  it('#493 (user ss): a paid-back expense and the credit that paid it read as settled in the event', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-493'), { trackOutbox: false });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev493', { name: 'Hôtel Les Sorbiers' });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'hotel493', {
      accountId: 'demo_main', date: isoDaysAgo(20), amountCents: -10_100, currency: 'EUR', merchant: 'Les Sorbiers',
      catId: 'expenseReimburse', needsReview: 0, eventId: 'ev493', reimbursements: [{ txId: 'back493', amountCents: 10_100 }],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'back493', {
      accountId: 'demo_main', date: isoDaysAgo(21), amountCents: 10_100, currency: 'EUR', merchant: 'O. Doker e/o E. Voorbeeld',
      catId: 'reimburse', needsReview: 0, eventId: 'ev493',
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'fuel493', {
      accountId: 'demo_main', date: isoDaysAgo(19), amountCents: -976, currency: 'EUR', merchant: 'Shell',
      catId: 'transport', needsReview: 0, eventId: 'ev493',
    });
    db.close();
    cleanup();
    renderApp('/events/ev493');
    const txs = await screen.findByTestId('eventdetail-txs', {}, { timeout: 8000 });
    // the expense alone stands for the pair — where the money went — and says something is linked to it
    const expense = await waitFor(() => {
      const el = txs.querySelector('[data-testid="tx-row-hotel493"]');
      expect(el?.querySelector('.line-through')?.textContent).toMatch(/101[.,]00/);
      return el!;
    }, { timeout: 8000 });
    expect(expense.textContent).toMatch(/€0[.,]00/);
    expect(screen.getByTestId('tx-row-linked-hotel493').textContent).toContain('Linked');
    expect(txs.querySelector('[data-testid="tx-row-back493"]')).toBeNull();
    expect(screen.queryByTestId('eventdetail-linked-hotel493')).toBeNull();
    expect(screen.getByTestId('screen-event-detail').textContent).toContain('Payments · 2');

    // "Show linked separately" brings the paying credit out, as a unit with its expense
    fireEvent.click(screen.getByTestId('eventdetail-filter-linked'));
    const credit = await waitFor(() => {
      const el = txs.querySelector('[data-testid="tx-row-back493"]');
      expect(el?.querySelector('.line-through')?.textContent).toMatch(/101[.,]00/);
      return el!;
    });
    expect(credit.textContent).toMatch(/€0[.,]00/);
    expect(screen.queryByTestId('tx-row-linked-hotel493')).toBeNull();
    expect(screen.getByTestId('screen-event-detail').textContent).toContain('Payments · 3');
    await waitFor(() => expect(screen.getByTestId('eventdetail-total').textContent).toMatch(/9[.,]76/));
    await waitFor(() => expect(screen.getByTestId('eventdetail-cats').textContent).not.toMatch(/101/), { timeout: 8000 });
    expect(screen.queryByTestId('eventdetail-flows')).toBeNull();
    expect(txs.querySelector('[data-testid="tx-row-hotel493"]')?.textContent).toContain('Reimbursed');

    // the expense and its credit are one linked unit under the expense's day; the credit's own day has no group of its own
    const unit = screen.getByTestId('eventdetail-linked-hotel493');
    expect(unit.textContent).toContain('Linked reimbursement');
    expect(unit.querySelector('[data-testid="tx-row-hotel493"]')).toBeTruthy();
    expect(unit.querySelector('[data-testid="tx-row-back493"]')).toBeTruthy();
    expect(screen.getByTestId(`eventdetail-day-${isoDaysAgo(20)}`).contains(unit)).toBe(true);
    expect(screen.queryByTestId(`eventdetail-day-${isoDaysAgo(21)}`)).toBeNull();
    // every other payment stands under its own day
    expect(screen.getByTestId(`eventdetail-day-${isoDaysAgo(19)}`).querySelector('[data-testid="tx-row-fuel493"]')).toBeTruthy();
  }, 20_000);

  it('#493: the units of an event list — a credit joins the expense it paid back, a split is never a head, order is kept', () => {
    const tx = (id: string, date: string, over: Record<string, unknown> = {}) => ({ id, date, ...over });
    const list = [
      tx('late-credit', '2026-07-14'),
      tx('shell', '2026-07-13'),
      tx('hotel', '2026-07-11', { reimbursements: [{ txId: 'late-credit', amountCents: 5000 }, { txId: 'early-credit', amountCents: 5100 }] }),
      tx('split', '2026-07-11', { reimbursements: [{ txId: 'shell', amountCents: 1 }], splits: [{ id: 'a', catId: 'groceries', amountCents: 1 }, { id: 'b', catId: 'coffee', amountCents: 1 }] }),
      tx('early-credit', '2026-07-10'),
      tx('elsewhere', '2026-07-09', { reimbursements: [{ txId: 'not-in-the-list', amountCents: 1 }] }),
    ];
    const units = eventListUnits(list);
    expect(units.map((u) => u.rows.map((r) => r.id))).toEqual([['shell'], ['hotel', 'late-credit', 'early-credit'], ['split'], ['elsewhere']]);
    expect(unitsByDay(units).map(([day, dayUnits]) => [day, dayUnits.length])).toEqual([
      ['2026-07-13', 1],
      ['2026-07-11', 2],
      ['2026-07-09', 1],
    ]);
  });

  it('an event lives in a scope of its own that its space links: made, renamed, archived and deleted there, each step in the space’s history', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Lake weekend');
    const id = card.getAttribute('data-testid')!.replace('event-card-', '');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect(await db.eventInfos.get(id)).toMatchObject({ spaceId: eventScopeId(id), name: 'Lake weekend', deleted: 0 });
      expect(await db.eventSpaces.get(eventSpaceId(id, DEMO_SPACE_ID))).toMatchObject({ eventId: id, linkedSpaceId: DEMO_SPACE_ID, deleted: 0 });
    });
    expect(await db.events.get(id)).toBeUndefined();

    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-edit'));
    fireEvent.change(await screen.findByTestId('eventform-name'), { target: { value: 'Lake week' } });
    fireEvent.click(screen.getByTestId('eventform-save'));
    await waitFor(() => expect(screen.queryByTestId('eventform-archive')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('screen-event-detail').textContent).toContain('Lake week'));
    fireEvent.click(screen.getByTestId('eventdetail-edit'));
    fireEvent.click(await screen.findByTestId('eventform-archive'));
    await waitFor(() => expect(screen.queryByTestId('eventform-archive')).toBeNull());
    await waitFor(async () => expect((await db.eventInfos.get(id))?.archived).toBe(1));
    fireEvent.click(screen.getByTestId('eventdetail-edit'));
    // in its only space the event is deleted, after a line that says its payments stay
    await waitFor(() => expect(screen.getByTestId('eventform-delete').textContent).toBe('Delete'));
    fireEvent.click(screen.getByTestId('eventform-delete'));
    expect(screen.getByTestId('eventform-remove-note').textContent).toBe('The event is deleted. Its payments stay, as normal transactions.');
    fireEvent.click(screen.getByTestId('eventform-delete'));
    await screen.findByTestId('screen-events');
    await waitFor(async () => expect(await db.eventInfos.get(id)).toBeUndefined());
    expect(await db.eventSpaces.count()).toBe(0);
    // the event's own lines went with its scope; the space keeps the line that it was deleted
    await waitFor(async () => {
      const kinds = (await db.activities.toArray()).filter((row) => row.deleted === 0).map((row) => `${row.spaceId}:${row.kind}:${row.detail ?? ''}`);
      expect(kinds).toContain(`${DEMO_SPACE_ID}:eventRemove:Lake week`);
    });
    db.close();
  }, 30_000);

  it('a store still in the old shape shows the same events after a start without a network, their payments and their Splitser bond kept', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-old'), { trackOutbox: false });
    // rows as an app before the update wrote them: each event a row of the space
    await repo.upsert('event', DEMO_SPACE_ID, 'ev-dunes', { name: 'Dune walk', from: isoDaysAgo(30), to: isoDaysAgo(28), budgetCents: 20_000, splitId: 'split-dunes', splitSkips: ['tx-skip'] });
    await repo.upsert('event', DEMO_SPACE_ID, 'ev-fair', { name: 'Village fair', archived: 1 });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-dunes', {
      accountId: 'demo_main', date: isoDaysAgo(29), amountCents: -4_250, currency: 'EUR', merchant: 'Beach kiosk', catId: 'restaurants', needsReview: 0, eventId: 'ev-dunes',
    });
    db.close();
    cleanup();
    renderApp('/events');
    const dunes = await screen.findByTestId('event-card-ev-dunes');
    expect(dunes.textContent).toContain('Dune walk');
    await waitFor(() => expect(screen.getByTestId('event-total-ev-dunes').textContent).toMatch(/42[.,]50/));
    expect(screen.getByTestId('event-archived-ev-fair').textContent).toBe('Archived');

    const check = new MunniDB('munni_demo');
    expect((await check.events.get('ev-dunes'))?.deleted).toBe(1);
    expect(await check.eventInfos.get('ev-dunes')).toMatchObject({ spaceId: eventScopeId('ev-dunes'), name: 'Dune walk', budgetCents: 20_000 });
    expect(await check.eventSplits.get(eventSplitId('ev-dunes', 'split-dunes'))).toMatchObject({ eventId: 'ev-dunes', splitId: 'split-dunes', 'ignored/tx-skip': 1, deleted: 0 });
    check.close();
  }, 20_000);

  it('signed in, the first start after the update without a network shows the events as before; the move waits in the queue', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-user'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Personal', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's-user', 'acc', { name: 'Card', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('event', 's-user', 'ev-trip', { name: 'Harbour trip', from: isoDaysAgo(12), to: isoDaysAgo(10) });
    await repo.upsert('transaction', 's-user', 'tx-ferry', {
      accountId: 'acc', date: isoDaysAgo(11), amountCents: -3_600, currency: 'EUR', merchant: 'Ferry', catId: 'transport', needsReview: 0, eventId: 'ev-trip',
    });
    db.close();
    const offline = () => {
      throw new TypeError('Failed to fetch');
    };
    renderAppAsUser('/events', { api: { 'GET /health': offline, 'GET /sync/heads': offline, 'GET /me': offline, 'GET /me/spaces': offline } });
    expect((await screen.findByTestId('event-card-ev-trip')).textContent).toContain('Harbour trip');
    await waitFor(() => expect(screen.getByTestId('event-total-ev-trip').textContent).toMatch(/36[.,]00/));

    const check = new MunniDB(USER_TEST_DB);
    const queued = await check.outbox.toArray();
    expect(new Set(queued.map((op) => op.spaceId))).toEqual(new Set([eventScopeId('ev-trip'), 's-user']));
    // the space's queue also holds the hand-kept account's opening, written at the same start
    expect(queued.find((op) => op.spaceId === 's-user' && op.entity === 'event')).toMatchObject({ entityId: 'ev-trip', deleted: true });
    check.close();
  }, 20_000);

  it('an event is shared with another space the person writes: the sheet is a step of its own, and each space says where else the event is', async () => {
    const app = renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-share'), { trackOutbox: false });
    await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const card = await createEvent('Lake weekend');
    const id = card.getAttribute('data-testid')!.replace('event-card-', '');
    fireEvent.click(card);
    await waitFor(() => expect(screen.getByTestId('eventdetail-spaces').textContent).toBe('DemoShare with another space'));

    fireEvent.click(screen.getByTestId('eventdetail-share'));
    await screen.findByTestId('eventshare-space-family');
    expect(screen.queryByTestId(`eventshare-space-${DEMO_SPACE_ID}`)).toBeNull();
    expect(screen.queryByTestId('eventshare-confirm-line')).toBeNull();
    // Back leaves the step and stays on the event
    app.router.history.back();
    await waitFor(() => expect(app.router.state.location.search).not.toHaveProperty('share'));
    expect(app.router.state.location.pathname).toBe(`/events/${id}`);

    fireEvent.click(screen.getByTestId('eventdetail-share'));
    fireEvent.click(await screen.findByTestId('eventshare-space-family'));
    expect(screen.getByTestId('eventshare-confirm-line').textContent).toBe('Everyone in Family will see this event and all its payments with their details.');
    fireEvent.click(screen.getByTestId('eventshare-confirm'));
    await waitFor(() => expect(screen.getByTestId('eventdetail-space-family').textContent).toBe('Family'));
    await waitFor(() => expect(app.router.state.location.search).not.toHaveProperty('share'));
    expect(app.router.state.location.pathname).toBe(`/events/${id}`);
    await waitFor(async () => {
      const lines = await db.activities.where('spaceId').equals(eventScopeId(id)).toArray();
      expect(lines.map((line) => [line.kind, line.detail, line.detail2])).toContainEqual(['eventShare', 'Lake weekend', 'Family']);
    });
    expect(await db.eventSpaces.get(eventSpaceId(id, 'family'))).toMatchObject({ linkedSpaceId: 'family', spaceName: 'Family', deleted: 0 });

    // from the other space: the event is there, says where else it is, and may be changed there too
    await db.meta.put({ key: 'activeSpaceId', value: 'family' });
    db.close();
    cleanup();
    renderApp('/events');
    expect((await screen.findByTestId(`event-also-${id}`)).textContent).toBe('Also in Demo');
    fireEvent.click(screen.getByTestId(`event-card-${id}`));
    await waitFor(() => expect(screen.getByTestId('eventdetail-spaces').textContent).toBe('FamilyDemoShare with another space'));
    expect(screen.getByTestId('eventdetail-edit')).toBeTruthy();
  }, 30_000);

  it('a person with one space sees no Spaces block on an event: there is no space to name and none to pick', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    fireEvent.click(await createEvent('Solo trip'));
    await screen.findByTestId('eventdetail-add');
    await expect(screen.findByTestId('eventdetail-spaces', {}, { timeout: 1500 })).rejects.toThrow();
    expect(screen.queryByTestId('eventdetail-share')).toBeNull();
  }, 20_000);

  it('removed from one of its spaces after a confirmation that says what happens, the event stays in the other and this space’s payment lets go of it', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-unshare'), { trackOutbox: false });
    await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-lake', { name: 'Lake weekend' });
    await shareEvent(repo, 'ev-lake', 'family');
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-lake', {
      accountId: 'demo_main', date: isoDaysAgo(3), amountCents: -1_850, currency: 'EUR', merchant: 'Boat rental', catId: 'transport', needsReview: 0, eventId: 'ev-lake',
    });
    db.close();
    cleanup();
    renderApp('/events');
    expect((await screen.findByTestId('event-also-ev-lake')).textContent).toBe('Also in Family');
    fireEvent.click(screen.getByTestId('event-card-ev-lake'));
    fireEvent.click(await screen.findByTestId('eventdetail-edit'));
    const red = await screen.findByTestId('eventform-delete');
    await waitFor(() => expect(red.textContent).toBe('Remove from Demo'));
    fireEvent.click(red);
    expect(screen.getByTestId('eventform-remove-note').textContent).toBe(
      '“Lake weekend” leaves Demo and stays in Family. The payments of Demo stay, as normal transactions.',
    );
    expect(red.textContent).toBe('Confirm');
    fireEvent.click(red);
    await screen.findByTestId('screen-events');

    const check = new MunniDB('munni_demo');
    await waitFor(async () => {
      expect((await check.eventSpaces.get(eventSpaceId('ev-lake', DEMO_SPACE_ID)))?.deleted).toBe(1);
      expect((await check.transactions.get('tx-lake'))?.eventId).toBe('');
    });
    expect((await check.eventInfos.get('ev-lake'))?.deleted).toBe(0);
    expect((await check.eventSpaces.get(eventSpaceId('ev-lake', 'family')))?.deleted).toBe(0);
    await waitFor(() => expect(screen.queryByTestId('event-card-ev-lake')).toBeNull());
    await waitFor(async () => {
      const lines = (await check.activities.toArray()).map((line) => `${line.spaceId}:${line.kind}:${line.detail}:${line.detail2}`);
      expect(lines).toContain(`${DEMO_SPACE_ID}:eventUnshare:Lake weekend:Demo`);
      expect(lines).toContain(`${eventScopeId('ev-lake')}:eventUnshare:Lake weekend:Demo`);
    });
    check.close();
  }, 30_000);

  it('in an offline profile an event is shared and taken out again, nothing waiting for a network', async () => {
    const identity = await seedOfflineProfile(async (repo) => {
      await repo.upsert('space', 's-family', 's-family', { name: 'Family', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
      await saveEvent(repo, OFFLINE_TEST_SPACE, 'ev-dunes', { name: 'Dune walk' });
      await repo.store.metaPut('activeSpaceId', OFFLINE_TEST_SPACE);
    });
    renderApp('/events/ev-dunes', { identity });
    fireEvent.click(await screen.findByTestId('eventdetail-share'));
    fireEvent.click(await screen.findByTestId('eventshare-space-s-family'));
    fireEvent.click(screen.getByTestId('eventshare-confirm'));
    await waitFor(() => expect(screen.getByTestId('eventdetail-space-s-family').textContent).toBe('Family'));

    fireEvent.click(screen.getByTestId('eventdetail-edit'));
    const red = await screen.findByTestId('eventform-delete');
    await waitFor(() => expect(red.textContent).toBe('Remove from Personal'));
    fireEvent.click(red);
    fireEvent.click(red);
    await screen.findByTestId('screen-events');
    await waitFor(() => expect(screen.queryByTestId('event-card-ev-dunes')).toBeNull());
    const db = new MunniDB(identityDbName(`offline_${identity.kind === 'offline' ? identity.profileId : ''}`));
    await waitFor(async () => expect((await db.eventSpaces.get(eventSpaceId('ev-dunes', OFFLINE_TEST_SPACE)))?.deleted).toBe(1));
    expect((await db.eventSpaces.get(eventSpaceId('ev-dunes', 's-family')))?.deleted).toBe(0);
    expect((await db.eventInfos.get('ev-dunes'))?.deleted).toBe(0);
    db.close();
  }, 30_000);

  it('signed in, the event’s controls follow the role in its spaces: a reader sees none, a writer of another of its spaces may change it but adds no payment here and takes it out of no space they only read', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-roles'), { trackOutbox: false });
    const spaces = [
      { id: 's-club', name: 'Club', role: 'reader' },
      { id: 's-home', name: 'Personal', role: 'owner' },
      { id: 's-work', name: 'Workshop', role: 'contributor' },
      { id: 's-book', name: 'Book circle', role: 'reader' },
    ] as const;
    for (const space of spaces) await repo.upsert('space', space.id, space.id, { name: space.name, kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await saveEvent(repo, 's-club', 'ev-quiz', { name: 'Quiz night' });
    await saveEvent(repo, 's-club', 'ev-fair', { name: 'Village fair' });
    await shareEvent(repo, 'ev-fair', 's-home');
    const roles = { [eventScopeId('ev-quiz')]: 'reader', [eventScopeId('ev-fair')]: 'contributor' } as const;
    await db.meta.put({ key: 'spaceRoles', value: { ...Object.fromEntries(spaces.map((space) => [space.id, space.role])), ...roles } });
    await db.meta.put({ key: 'activeSpaceId', value: 's-club' });
    db.close();
    const ids = [...spaces.map((space) => space.id), ...Object.keys(roles)];
    const app = renderAppAsUser('/events/ev-quiz', { spaces: [...spaces], roles: { ...roles }, api: { 'GET /me/spaces': () => ids } });

    // only reading every space of the event: nothing changes it from here
    await screen.findByTestId('eventdetail-readonly-note');
    await screen.findByTestId('eventdetail-space-s-club');
    expect(screen.queryByTestId('eventdetail-edit')).toBeNull();
    expect(screen.queryByTestId('eventdetail-share')).toBeNull();

    // a writer of another of its spaces changes it from here; this space's payments stay out of reach
    await app.router.navigate({ to: '/events/$eventId', params: { eventId: 'ev-fair' } });
    fireEvent.click(await screen.findByTestId('eventdetail-share'));
    await screen.findByTestId('eventshare-space-s-work');
    expect(screen.queryByTestId('eventshare-space-s-book')).toBeNull();
    expect(screen.queryByTestId('eventshare-space-s-home')).toBeNull();
    app.router.history.back();
    await waitFor(() => expect(app.router.state.location.search).not.toHaveProperty('share'));
    expect(screen.queryByTestId('eventdetail-add')).toBeNull();
    fireEvent.click(screen.getByTestId('eventdetail-edit'));
    await screen.findByTestId('eventform-archive');
    expect(screen.queryByTestId('eventform-delete')).toBeNull();
  }, 30_000);

  it('a shared event lists this space’s payments, then the other spaces’ with their space; one total counts a payment both spaces hold once', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-whole'), { trackOutbox: false });
    await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('space', 'flat', 'flat', { name: 'London flat', kind: 'shared', currency: 'GBP', periodType: 'month', periodDay: 1 });
    // one bank account both Demo and Family show: its payment is one transaction in both
    await repo.upsert('account', 'feed-joint', 'acct-joint', { name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    for (const space of [DEMO_SPACE_ID, 'family']) {
      await repo.upsert('accountLink', space, accountLinkId(space, 'feed-joint'), { feedSpaceId: 'feed-joint', accountId: 'acct-joint', historyFrom: isoDaysAgo(400) });
    }
    await repo.upsert('transaction', 'feed-joint', 'tx-boat', { accountId: 'acct-joint', date: isoDaysAgo(3), amountCents: -4_000, currency: 'EUR', merchant: 'Boat rental', needsReview: 0 });
    await repo.upsert('txMeta', DEMO_SPACE_ID, txMetaId(DEMO_SPACE_ID, 'tx-boat'), { txId: 'tx-boat', needsReview: 0, catId: 'transport', eventId: 'ev-lake' });
    await repo.upsert('transaction', 'family', 'tx-fuel', {
      accountId: 'family-wallet', date: isoDaysAgo(2), amountCents: -2_500, currency: 'EUR', merchant: 'Harbour fuel', catId: 'transport', needsReview: 0, eventId: 'ev-lake',
    });
    await repo.upsert('transaction', 'flat', 'tx-pub', {
      accountId: 'flat-wallet', date: isoDaysAgo(1), amountCents: -1_200, currency: 'GBP', merchant: 'Pub lunch', catId: 'restaurants', needsReview: 0, eventId: 'ev-lake',
    });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-lake', { name: 'Lake weekend' });
    await shareEvent(repo, 'ev-lake', 'family');
    await shareEvent(repo, 'ev-lake', 'flat');
    db.close();
    cleanup();

    // the start's pass publishes each space's payments; Family takes the boat it shows too
    renderApp('/events/ev-lake');
    const fuel = eventTxId('ev-lake', 'tx-fuel', '2500#0', 'family');
    const pub = eventTxId('ev-lake', 'tx-pub', '1200#0', 'flat');
    await screen.findByTestId(`eventdetail-other-${fuel}`, {}, { timeout: 15_000 });
    await screen.findByTestId(`eventdetail-other-${pub}`);
    expect(screen.getByTestId('eventdetail-txs').querySelector('[data-testid="tx-row-tx-boat"]')).toBeTruthy();
    expect(screen.queryByTestId(`eventdetail-other-${eventTxId('ev-lake', 'tx-boat', '4000#0', 'family')}`)).toBeNull();
    expect(screen.getByTestId(`eventdetail-other-space-${fuel}`).textContent).toBe('Family');
    expect(screen.getByTestId(`eventdetail-other-space-${pub}`).textContent).toBe('London flat');
    expect(screen.getByTestId(`eventdetail-other-${fuel}`).textContent).toContain('Harbour fuel');
    expect(screen.getByTestId(`eventdetail-other-${pub}`).textContent).toMatch(/£12[.,]00/);
    // the boat once, the fuel beside it; the pounds are listed and left out, with a line that says so
    await waitFor(() => expect(screen.getByTestId('eventdetail-total').textContent).toMatch(/€65[.,]00/));
    expect(screen.getByTestId('eventdetail-other-currency').textContent).toBe('1 payment in another currency is listed but not in the total');
    expect(screen.getByTestId('screen-event-detail').textContent).toContain('Payments · 3');
    const from = screen.getByTestId('eventdetail-from-family');
    expect(from.textContent).toContain('From Family');
    expect(from.textContent).toMatch(/€25[.,]00/);
    expect(screen.getByTestId('eventdetail-cat-transport').textContent).toMatch(/€40[.,]00/);
    // another space's row is one door, with nothing else to press inside it
    expect(screen.getByTestId(`eventdetail-other-${fuel}`).tagName).toBe('BUTTON');
    expect(screen.getByTestId(`eventdetail-other-${fuel}`).querySelector('button, a')).toBeNull();

    fireEvent.click(from);
    await waitFor(() => expect(screen.queryByTestId('eventdetail-txs')).toBeNull());
    expect(screen.queryByTestId(`eventdetail-other-${pub}`)).toBeNull();
    expect(screen.getByTestId('eventdetail-filter-clear').textContent).toBe('From Family');
    expect(screen.getByTestId('screen-event-detail').textContent).toContain('Payments · 1');
    fireEvent.click(screen.getByTestId('eventdetail-filter-clear'));
    await screen.findByTestId('eventdetail-txs');

    cleanup();
    renderApp('/events');
    await waitFor(() => expect(screen.getByTestId('event-total-ev-lake').textContent).toMatch(/€65[.,]00/), { timeout: 8000 });
    // the card's total leaves the pounds out as well, and says so
    expect(screen.getByTestId('event-not-counted-ev-lake').textContent).toBe('1 amount without an exchange rate is not counted');

    // from Family: the boat is its own row, with its own category; the Demo claim of it is not shown again
    const check = new MunniDB('munni_demo');
    expect((await check.txMeta.get(txMetaId('family', 'tx-boat')))?.eventId).toBe('ev-lake');
    await check.meta.put({ key: 'activeSpaceId', value: 'family' });
    check.close();
    cleanup();
    renderApp('/events/ev-lake');
    const own = await screen.findByTestId('eventdetail-txs', {}, { timeout: 8000 });
    await waitFor(() => expect(own.querySelector('[data-testid="tx-row-tx-boat"]')).toBeTruthy());
    expect(own.querySelector('[data-testid="tx-row-tx-fuel"]')).toBeTruthy();
    expect(screen.queryByTestId(`eventdetail-other-${eventTxId('ev-lake', 'tx-boat', '4000#0', DEMO_SPACE_ID)}`)).toBeNull();
    await screen.findByTestId(`eventdetail-other-${pub}`);
    await waitFor(() => expect(screen.getByTestId('eventdetail-total').textContent).toMatch(/€65[.,]00/));
  }, 45_000);

  /** the boat both spaces show, split 60/40 by Demo with the 60 in the shared event; looked at from Family */
  async function seedBoatHeldByDemo() {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-held'), { trackOutbox: false });
    await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'feed-joint', 'acct-joint', { name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    for (const space of [DEMO_SPACE_ID, 'family']) {
      await repo.upsert('accountLink', space, accountLinkId(space, 'feed-joint'), { feedSpaceId: 'feed-joint', accountId: 'acct-joint', historyFrom: isoDaysAgo(400) });
    }
    await repo.upsert('transaction', 'feed-joint', 'tx-boat', { accountId: 'acct-joint', date: isoDaysAgo(3), amountCents: -10_000, currency: 'EUR', merchant: 'Boat rental', needsReview: 0 });
    await repo.upsert('txMeta', DEMO_SPACE_ID, txMetaId(DEMO_SPACE_ID, 'tx-boat'), {
      txId: 'tx-boat', needsReview: 0, catId: 'transport', cats: null as never,
      splits: [{ id: 'a', catId: 'transport', amountCents: 6_000, eventId: 'ev-lake' }, { id: 'b', catId: 'restaurants', amountCents: 4_000 }],
    });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-lake', { name: 'Lake weekend' });
    await shareEvent(repo, 'ev-lake', 'family');
    await db.meta.put({ key: 'activeSpaceId', value: 'family' });
    db.close();
    cleanup();
  }
  const heldLine = 'Demo has this payment in this event, split differently. To add it here, split it so a part has the same amount as there.';

  it('the picker lists its payments while the event’s spaces are still read: the space that holds one is a placeholder until its name is in', async () => {
    await seedBoatHeldByDemo();
    const release = holdSpaceNames();
    renderApp('/events/ev-lake/add');
    const held = await screen.findByTestId('eventpick-held-tx-boat', {}, { timeout: 15_000 });
    expect(nameBarIn(held)).toBeTruthy();
    expect(held.textContent).toBe(heldLine.replace('Demo', ''));
    expect((screen.getByTestId('eventpick-tx-boat') as HTMLButtonElement).disabled).toBe(true);
    release();
    await waitFor(() => expect(screen.getByTestId('eventpick-held-tx-boat').textContent).toBe(heldLine));
    expect(screen.queryByTestId('space-name-loading')).toBeNull();
  }, 30_000);

  it('a payment another space holds in the event split differently says so, cannot be picked for it, and is left as it is until it is split alike', async () => {
    await seedBoatHeldByDemo();
    const line = heldLine;
    renderApp('/events/ev-lake/add');
    expect((await screen.findByTestId('eventpick-held-tx-boat', {}, { timeout: 15_000 })).textContent).toBe(line);
    expect((screen.getByTestId('eventpick-tx-boat') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('tx-row-tx-boat'));
    expect((await screen.findByTestId('eventpick-peek-toggle') as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    renderApp('/transactions/tx-boat');
    expect((await screen.findByTestId('tx-detail-event-held-ev-lake', {}, { timeout: 8000 })).textContent).toBe(
      'Demo has this payment in “Lake weekend”, split differently. To add it to that event here, split it so a part has the same amount as there.',
    );
    fireEvent.click(screen.getByTestId('tx-detail-event-row'));
    expect((await screen.findByTestId('tx-event-ev-lake-held')).textContent).toBe(line);
    expect((screen.getByTestId('tx-event-ev-lake') as HTMLButtonElement).disabled).toBe(true);
    const check = new MunniDB('munni_demo');
    // the automatic fill may have put its own category on the row by now: the event and a split are what must not be there
    const untouched = await check.txMeta.get(txMetaId('family', 'tx-boat'));
    expect([untouched?.eventId, untouched?.splits]).toEqual([undefined, undefined]);
    // split the same way here, the 60 joins the event and the line goes
    await new Repo(new DexieBackend(check), new HlcClock('family-person'), { trackOutbox: false }).upsert('txMeta', 'family', txMetaId('family', 'tx-boat'), {
      txId: 'tx-boat', needsReview: 0, cats: null as never,
      splits: [{ id: 'x', catId: 'transport', amountCents: 6_000 }, { id: 'y', catId: 'groceries', amountCents: 4_000 }],
    });
    check.close();
    cleanup();
    renderApp('/transactions/tx-boat');
    await screen.findByTestId('screen-tx-detail');
    const after = new MunniDB('munni_demo');
    await waitFor(async () => expect((await after.txMeta.get(txMetaId('family', 'tx-boat')))?.splits?.map((part) => part.eventId)).toEqual(['ev-lake', undefined]), { timeout: 15_000 });
    after.close();
    await waitFor(() => expect(screen.queryByTestId('tx-detail-event-held-ev-lake')).toBeNull());
  }, 45_000);

  it('a writer of both spaces adds the other space’s payments from the picker’s chip: that space writes its own word and claim, the space looked from writes nothing of its own', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-chips'), { trackOutbox: false });
    await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('category', 'family', 'fam-sailing', { parentId: 'transport', name: 'Sailing lessons', icon: 'sail-boat', color: '', txType: 'expense', direction: 'debit', sortOrder: 999, builtin: 0 });
    const feed = async (feedId: string, spaces: string[]) => {
      await repo.upsert('account', feedId, `acc-${feedId}`, { name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
      for (const space of spaces) await repo.upsert('accountLink', space, accountLinkId(space, feedId), { feedSpaceId: feedId, accountId: `acc-${feedId}`, historyFrom: isoDaysAgo(400) });
    };
    // one account both spaces show, one only Family shows, and a payment Family typed in itself
    await feed('feed-joint', [DEMO_SPACE_ID, 'family']);
    await feed('feed-family', ['family']);
    await repo.upsert('transaction', 'feed-joint', 'tx-boat', { accountId: 'acc-feed-joint', date: isoDaysAgo(3), amountCents: -4_000, currency: 'EUR', merchant: 'Boat rental', needsReview: 0 });
    await repo.upsert('txMeta', 'family', txMetaId('family', 'tx-boat'), { txId: 'tx-boat', needsReview: 0, catId: 'fam-sailing', titleOverride: 'Sailing lesson' });
    await repo.upsert('transaction', 'feed-family', 'tx-ferry', { accountId: 'acc-feed-family', date: isoDaysAgo(2), amountCents: -1_800, currency: 'EUR', merchant: 'Harbour ferry', needsReview: 0 });
    await repo.upsert('transaction', 'family', 'tx-fuel', {
      accountId: 'family-wallet', date: isoDaysAgo(1), amountCents: -2_500, currency: 'EUR', merchant: 'Harbour fuel', catId: 'transport', needsReview: 0,
    });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-lake', { name: 'Lake weekend' });
    await shareEvent(repo, 'ev-lake', 'family');
    await db.meta.put({ key: 'activeSpaceId', value: DEMO_SPACE_ID });
    db.close();
    cleanup();

    const app = renderApp('/events/ev-lake');
    fireEvent.click(await screen.findByTestId('eventdetail-add'));
    // the space looked from first, then the event's other space; choosing one is a filter, not a step of its own
    const chips = await screen.findByTestId('eventpick-spaces');
    expect(chips.textContent).toBe('DemoFamily');
    expect(screen.getByTestId(`eventpick-space-${DEMO_SPACE_ID}`).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByTestId('eventpick-search'), { target: { value: 'harbour' } });
    await waitFor(() => expect(screen.getByTestId('eventpick-empty')).toBeTruthy());
    fireEvent.click(screen.getByTestId('eventpick-space-family'));
    await screen.findByTestId('tx-row-tx-ferry');
    expect(screen.getByTestId('eventpick-space-family').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('eventpick-from-line').textContent).toBe('These are the payments of Family. What you add joins the event as a payment of Family, just as if you added it there.');
    expect(app.router.state.location.pathname).toBe('/events/ev-lake/add');
    expect(app.router.state.location.search).toEqual({});
    app.router.history.back();
    await screen.findByTestId('screen-event-detail');
    expect(app.router.state.location.pathname).toBe('/events/ev-lake');

    // the payment both spaces show is listed under each chip as that space has it: its own title and category
    fireEvent.click(await screen.findByTestId('eventdetail-add'));
    fireEvent.change(await screen.findByTestId('eventpick-search'), { target: { value: 'boat' } });
    const demoBoat = await screen.findByTestId('tx-row-tx-boat', {}, { timeout: 8000 });
    expect(demoBoat.textContent).toContain('Boat rental');
    expect(demoBoat.textContent).not.toContain('Sailing');
    // the chips come a moment after the rows: the event's spaces are their own read
    fireEvent.click(await screen.findByTestId('eventpick-space-family'));
    await waitFor(() => expect(screen.getByTestId('tx-row-tx-boat').textContent).toContain('Sailing lesson'));
    await waitFor(() => expect(screen.getByTestId('tx-row-tx-boat').textContent).toContain('Sailing lessons'));
    fireEvent.change(screen.getByTestId('eventpick-search'), { target: { value: 'harbour' } });
    fireEvent.click(await screen.findByTestId('eventpick-tx-ferry'));
    fireEvent.click(screen.getByTestId('eventpick-tx-fuel'));
    await waitFor(() => expect(screen.getByTestId('eventpick-attach').textContent).toMatch(/Attach 2 · €43[.,]00/));
    fireEvent.click(screen.getByTestId('eventpick-attach'));
    const ferryClaim = eventTxId('ev-lake', 'tx-ferry', '1800#0', 'family');
    const fuelClaim = eventTxId('ev-lake', 'tx-fuel', '2500#0', 'family');
    await screen.findByTestId(`eventdetail-other-${ferryClaim}`, {}, { timeout: 15_000 });
    await screen.findByTestId(`eventdetail-other-${fuelClaim}`);

    const check = new MunniDB('munni_demo');
    expect((await check.txMeta.get(txMetaId('family', 'tx-ferry')))?.eventId).toBe('ev-lake');
    expect(await check.transactions.get('tx-fuel')).toMatchObject({ spaceId: 'family', eventId: 'ev-lake' });
    expect(await check.eventTxs.get(ferryClaim)).toMatchObject({ claimSpaceId: 'family', txId: 'tx-ferry', deleted: 0 });
    // Demo shows neither payment: it wrote no overlay, no claim and no history line of its own
    expect(await check.txMeta.get(txMetaId(DEMO_SPACE_ID, 'tx-ferry'))).toBeUndefined();
    expect((await check.eventTxs.toArray()).filter((claim) => claim.claimSpaceId === DEMO_SPACE_ID)).toEqual([]);
    await waitFor(async () => {
      const lines = (await check.activities.toArray()).filter((line) => line.kind === 'txLink' && line.detail?.startsWith('Lake weekend')).map((line) => `${line.spaceId}:${line.detail}`);
      expect(lines).toEqual(['family:Lake weekend +2']);
    });
    expect((await check.txMeta.get(txMetaId('family', 'tx-boat')))?.eventId).toBeUndefined();
    check.close();
  }, 45_000);

  it('under another space’s chip, a payment the space looked from holds split differently says so and cannot be picked', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-chip-held'), { trackOutbox: false });
    await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'feed-joint', 'acct-joint', { name: 'Joint', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    for (const space of [DEMO_SPACE_ID, 'family']) {
      await repo.upsert('accountLink', space, accountLinkId(space, 'feed-joint'), { feedSpaceId: 'feed-joint', accountId: 'acct-joint', historyFrom: isoDaysAgo(400) });
    }
    await repo.upsert('transaction', 'feed-joint', 'tx-boat', { accountId: 'acct-joint', date: isoDaysAgo(3), amountCents: -10_000, currency: 'EUR', merchant: 'Boat rental', needsReview: 0 });
    // Demo split the boat 60/40 and put the 60 in the event; its 40 is still Demo's to add
    await repo.upsert('txMeta', DEMO_SPACE_ID, txMetaId(DEMO_SPACE_ID, 'tx-boat'), {
      txId: 'tx-boat', needsReview: 0, catId: 'transport', cats: null as never,
      splits: [{ id: 'a', catId: 'transport', amountCents: 6_000, eventId: 'ev-lake' }, { id: 'b', catId: 'restaurants', amountCents: 4_000 }],
    });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-lake', { name: 'Lake weekend' });
    await shareEvent(repo, 'ev-lake', 'family');
    await db.meta.put({ key: 'activeSpaceId', value: DEMO_SPACE_ID });
    db.close();
    cleanup();

    renderApp('/events/ev-lake/add');
    fireEvent.change(await screen.findByTestId('eventpick-search'), { target: { value: 'boat' } });
    await screen.findByTestId('eventpick-tx-boat-part-1', {}, { timeout: 15_000 });
    expect(screen.queryByTestId('eventpick-held-tx-boat#1')).toBeNull();
    fireEvent.click(await screen.findByTestId('eventpick-space-family'));
    expect((await screen.findByTestId('eventpick-held-tx-boat', {}, { timeout: 15_000 })).textContent).toBe(
      'Demo has this payment in this event, split differently. To add it here, split it so a part has the same amount as there.',
    );
    expect((screen.getByTestId('eventpick-tx-boat') as HTMLButtonElement).disabled).toBe(true);
    // the search goes along from chip to chip
    expect((screen.getByTestId('eventpick-search') as HTMLInputElement).value).toBe('boat');
    fireEvent.click(screen.getByTestId(`eventpick-space-${DEMO_SPACE_ID}`));
    await screen.findByTestId('eventpick-tx-boat-part-1');
    expect(screen.queryByTestId('eventpick-from-line')).toBeNull();
  }, 30_000);

  it('signed in, the picker’s chips are the event’s spaces the person writes: never one they only read or are not in, and none from a space they only read', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-chip-roles'), { trackOutbox: false });
    const spaces = [
      { id: 's-home', name: 'Personal', role: 'owner' },
      { id: 's-club', name: 'Club', role: 'reader' },
      { id: 's-work', name: 'Workshop', role: 'contributor' },
    ] as const;
    for (const space of spaces) {
      await repo.upsert('space', space.id, space.id, { name: space.name, kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
      await repo.upsert('transaction', space.id, `tx-${space.id}`, {
        accountId: `cash-${space.id}`, date: isoDaysAgo(2), amountCents: -1_500, currency: 'EUR', merchant: `Market ${space.name}`, catId: 'groceries', needsReview: 0,
      });
    }
    // the fair is in all three and in a space this person is not in; the quiz only here and in the club
    await saveEvent(repo, 's-home', 'ev-fair', { name: 'Village fair' });
    for (const other of ['s-club', 's-work']) await shareEvent(repo, 'ev-fair', other);
    await repo.upsert('eventSpace', eventScopeId('ev-fair'), eventSpaceId('ev-fair', 's-strangers'), { eventId: 'ev-fair', linkedSpaceId: 's-strangers', spaceName: 'Neighbours' });
    await saveEvent(repo, 's-home', 'ev-quiz', { name: 'Quiz night' });
    await shareEvent(repo, 'ev-quiz', 's-club');
    const roles = { [eventScopeId('ev-fair')]: 'contributor', [eventScopeId('ev-quiz')]: 'contributor' } as const;
    await db.meta.put({ key: 'spaceRoles', value: { ...Object.fromEntries(spaces.map((space) => [space.id, space.role])), ...roles } });
    await db.meta.put({ key: 'activeSpaceId', value: 's-home' });
    db.close();
    const ids = [...spaces.map((space) => space.id), ...Object.keys(roles)];
    const app = renderAppAsUser('/events/ev-fair/add', { spaces: [...spaces], roles: { ...roles }, api: { 'GET /me/spaces': () => ids } });

    await screen.findByTestId('eventpick-space-s-work');
    expect(screen.getByTestId('eventpick-spaces').textContent).toBe('PersonalWorkshop');
    expect(screen.queryByTestId('eventpick-space-s-club')).toBeNull();
    expect(screen.queryByTestId('eventpick-space-s-strangers')).toBeNull();
    fireEvent.click(screen.getByTestId('eventpick-space-s-work'));
    await screen.findByTestId('eventpick-tx-s-work');
    expect(screen.queryByTestId('eventpick-tx-s-club')).toBeNull();

    // a writer of one of the event's spaces and a reader of the other: the picker as it always was
    await app.router.navigate({ to: '/events/$eventId/add', params: { eventId: 'ev-quiz' } });
    await screen.findByTestId('eventpick-tx-s-home');
    expect(screen.queryByTestId('eventpick-spaces')).toBeNull();
    cleanup();

    // looked at from the space they only read, nothing is added from here, from any space
    const again = new MunniDB(USER_TEST_DB);
    await again.meta.put({ key: 'activeSpaceId', value: 's-club' });
    again.close();
    renderAppAsUser('/events/ev-fair/add', { spaces: [...spaces], roles: { ...roles }, api: { 'GET /me/spaces': () => ids } });
    await screen.findByTestId('eventpick-tx-s-club');
    await screen.findByTestId('eventpick-readonly-note');
    expect(screen.queryByTestId('eventpick-spaces')).toBeNull();
    expect((screen.getByTestId('eventpick-attach') as HTMLButtonElement).disabled).toBe(true);
  }, 30_000);

  it('Edit tapped while a save is still being written opens the form, and the save’s close does not take it away', async () => {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const card = await createEvent('Lake weekend');
    const id = card.getAttribute('data-testid')!.replace('event-card-', '');
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-edit'));
    fireEvent.change(await screen.findByTestId('eventform-name'), { target: { value: 'Lake week' } });
    fireEvent.click(screen.getByTestId('eventform-save'));
    fireEvent.click(screen.getByTestId('eventdetail-edit'));

    // the history line is written after the save's close had its turn
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const lines = await db.activities.where('spaceId').equals(eventScopeId(id)).toArray();
      expect(lines.some((line) => line.kind === 'eventEdit' && line.detail === 'Lake week')).toBe(true);
    });
    // the form opened again follows the event until something is typed: the saved name shows once it is read back
    await waitFor(() => expect((screen.getByTestId('eventform-name') as HTMLInputElement).value).toBe('Lake week'));
    expect(screen.getByTestId('eventform-archive')).toBeTruthy();
    db.close();
  }, 20_000);

  it('a cleared date, estimate and note travel as changes of their own, so the person’s other devices clear them too', async () => {
    indexedDB.deleteDatabase(USER_TEST_DB);
    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-clear'), { trackOutbox: false });
    await repo.upsert('space', 's-user', 's-user', { name: 'Personal', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await saveEvent(repo, 's-user', 'ev-clear', { name: 'Harbour trip', from: isoDaysAgo(12), to: isoDaysAgo(10), budgetCents: 30_000, note: 'Ferry both ways' });
    db.close();
    const offline = () => {
      throw new TypeError('Failed to fetch');
    };
    renderAppAsUser('/events/ev-clear', { api: { 'GET /health': offline, 'GET /sync/heads': offline, 'GET /me': offline, 'GET /me/spaces': offline } });
    fireEvent.click(await screen.findByTestId('eventdetail-edit'));
    await waitFor(() => expect((screen.getByTestId('eventform-note') as HTMLInputElement).value).toBe('Ferry both ways'));
    for (const field of ['eventform-from', 'eventform-to', 'eventform-budget', 'eventform-note']) fireEvent.change(screen.getByTestId(field), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('eventform-save'));

    const check = new MunniDB(USER_TEST_DB);
    // what reaches the server is the op as JSON: an undefined field never leaves the device
    await waitFor(async () => {
      const ops = (await check.outbox.toArray()).filter((op) => op.entity === 'eventInfo' && op.entityId === 'ev-clear');
      expect(JSON.parse(JSON.stringify(ops.at(-1)?.fields ?? {}))).toMatchObject({ name: 'Harbour trip', from: null, to: null, budgetCents: null, note: null });
    });
    check.close();
  }, 20_000);

  it('settings row reaches events; archiving dims the card', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(screen.getByTestId('settings-events-row'));
    await screen.findByTestId('screen-events');

    const card = await createEvent('Old party');
    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('eventdetail-edit'));
    fireEvent.click(await screen.findByTestId('eventform-archive'));
    // the button unmounts via onClose only after the write resolved —
    // unmounting earlier would close the db under the in-flight put
    await waitFor(() => expect(screen.queryByTestId('eventform-archive')).toBeNull());

    cleanup();
    renderApp('/events');
    await waitFor(
      () => {
        const archived = document.querySelector('[data-testid^="event-card-"]');
        expect(archived?.className).toContain('bg-transparent');
        expect(archived?.className).not.toContain('opacity');
        expect(archived?.querySelector('[data-testid^="event-archived-"]')?.textContent).toBe('Archived');
      },
      { timeout: 5000 },
    );
  }, 15_000);
});

describe('an event form typed into before everything is read', () => {
  beforeEach(() => {
    spaceNameRead.hold = undefined;
    localStorage.clear();
    sessionStorage.clear();
  });

  it('shows what the event holds at once, keeps what is typed while the space is still read, and then adds the estimate', async () => {
    const release = await openEventWhileSpaceIsRead(await yenProfile(), 'ev-lake');
    fireEvent.click(screen.getByTestId('eventdetail-edit'));
    expect(['name', 'from', 'to', 'budget', 'note'].map(formValue)).toEqual(['Lake weekend', '2026-05-01', '2026-05-03', '', 'Bring a tent']);
    typeInForm('name', 'Lake week');
    typeInForm('note', '');
    await release();
    await waitFor(() => expect(formValue('budget')).toBe('45000'));
    expect(['name', 'from', 'to', 'note'].map(formValue)).toEqual(['Lake week', '2026-05-01', '2026-05-03', '']);
  }, 20_000);

  it('never writes over an estimate typed before the space is read, and saves it in the space’s currency, once', async () => {
    const identity = await yenProfile();
    const app = renderApp('/settings', { identity });
    await screen.findByTestId('screen-settings');
    const release = holdReads('space');
    await app.router.navigate({ to: '/events' });
    fireEvent.click(await screen.findByTestId('events-add'));
    typeInForm('name', 'City trip');
    typeInForm('budget', '1200');
    fireEvent.click(screen.getByTestId('eventform-save'));
    fireEvent.click(screen.getByTestId('eventform-save'));
    const db = new MunniDB(offlineDb(identity));
    const saved = async () => (await db.eventInfos.toArray()).filter((row) => row.name === 'City trip');
    expect(await saved()).toEqual([]);
    expect(['name', 'budget'].map(formValue)).toEqual(['City trip', '1200']);
    await release();
    await waitFor(async () => expect(await saved()).toMatchObject([{ budgetCents: 1200, budgetCurrency: 'JPY' }]));
    db.close();
  }, 20_000);

  it('keeps the estimate of an event that is saved before its form could show it', async () => {
    const identity = await yenProfile();
    const release = await openEventWhileSpaceIsRead(identity, 'ev-lake');
    fireEvent.click(screen.getByTestId('eventdetail-edit'));
    typeInForm('name', 'Lake week');
    fireEvent.click(screen.getByTestId('eventform-save'));
    await release();
    const db = new MunniDB(offlineDb(identity));
    await waitFor(async () => expect(await db.eventInfos.get('ev-lake')).toMatchObject({ name: 'Lake week', budgetCents: 45_000, budgetCurrency: 'JPY' }));
    db.close();
  }, 20_000);

  it('a change from another device reaches the fields nobody touched, and no other', async () => {
    const identity = await yenProfile();
    renderApp('/events/ev-lake', { identity });
    fireEvent.click(await screen.findByTestId('eventdetail-edit'));
    await waitFor(() => expect(formValue('budget')).toBe('45000'));
    typeInForm('name', 'Lake week');
    typeInForm('budget', '60000');
    await fromAnotherDevice(offlineDb(identity), async (repo) => {
      await repo.upsert('eventInfo', eventScopeId('ev-lake'), 'ev-lake', { name: 'Lake days', budgetCents: 50_000, note: 'Bring two tents' });
    });
    await waitFor(() => expect(formValue('note')).toBe('Bring two tents'));
    expect(['name', 'budget'].map(formValue)).toEqual(['Lake week', '60000']);
  }, 20_000);
});

describe('another space’s payment in a shared event opens read-only (demo identity)', () => {
  const E = 'ev-lake';
  const SCOPE = eventScopeId(E);
  const FUEL = eventTxId(E, 'tx-fuel', '2500#0', 'family');
  const PICTURE = 'file-harbour-receipt';
  const PHOTO = 'data:image/jpeg;base64,aGFyYm91cg==';

  beforeEach(() => {
    spaceNameRead.hold = undefined;
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  /** the event shared between Demo and Family, Family's payment in it as Family's writers wrote it: this device holds
   *  none of Family's own rows, only what the event holds; a link written without a name names no space */
  async function seedFamilyClaim(write: (repo: Repo) => Promise<void> = async () => undefined, link: { spaceName?: string } = { spaceName: 'Family' }) {
    renderApp('/events');
    await screen.findByTestId('screen-events');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('family-writer'), { trackOutbox: false });
    await saveEvent(repo, DEMO_SPACE_ID, E, { name: 'Lake weekend' });
    await repo.upsert('eventSpace', SCOPE, eventSpaceId(E, 'family'), { eventId: E, linkedSpaceId: 'family', ...link });
    await repo.upsert('eventTx', SCOPE, FUEL, {
      eventId: E, txId: 'tx-fuel', key: '2500#0', claimSpaceId: 'family', home: 'family', txAbsCents: 2_500, absCents: 2_500, at: '2026-07-01T10:00:00.000Z',
      title: 'Harbour lunch', date: isoDaysAgo(2), amountCents: -2_500, currency: 'EUR', txType: 'expense', spentCents: 2_500, receivedCents: 0,
      card: {
        account: 'Family wallet',
        description: 'Card payment at the harbour',
        category: { nameKey: 'cat.restaurants', icon: 'room-service-outline' },
        notes: 'Split with the neighbours',
        receipts: [{ merchant: 'Harbour cafe', date: isoDaysAgo(2), totalCents: 2_500, items: [{ name: 'Fish soup', qty: 2, cents: 1_800 }, { name: 'Lemonade', cents: 700, sure: 'est' }, { name: 'Mussels', qty: 0.5, unit: 'kg', cents: 0 }, { name: 'Olives' }], fileIds: [PICTURE] }],
        reimbursements: [{ label: 'Neighbours pay back', cents: 1_000, date: isoDaysAgo(1) }],
      },
    });
    await repo.upsert('eventFile', SCOPE, PICTURE, { eventId: E, claimId: FUEL, dataUrl: PHOTO });
    await write(repo);
    db.close();
    cleanup();
  }

  it('#804: another space’s payment counted from dollars marks its slice and the spent figures ≈; one in euros does not', async () => {
    await seedFamilyClaim();
    renderApp(`/events/${E}`);
    await waitFor(() => expect(screen.getByTestId('eventdetail-from-family').textContent).toMatch(/€25[.,]00/), { timeout: 8000 });
    expect(screen.getByTestId('eventdetail-from-family').textContent).not.toContain('≈');
    expect(screen.getByTestId('eventdetail-total').textContent).not.toContain('≈');
    cleanup();

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('family-writer-2'), { trackOutbox: false });
    await repo.upsert('eventTx', SCOPE, FUEL, { currency: 'USD' });
    await db.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [isoDaysAgo(5)]: { USD: '1.25' } }, asked: {} } });
    db.close();
    renderApp(`/events/${E}`);
    // 25 dollars are 20 euro
    await waitFor(() => expect(screen.getByTestId('eventdetail-from-family').textContent).toMatch(/≈ €20[.,]00/), { timeout: 8000 });
    expect(screen.getByTestId('eventdetail-total').textContent).toMatch(/≈ €20[.,]00/);
  }, 25_000);

  it('#804: an estimate set in euros, seen from a dollar space, reads at the latest rate marked ≈; with no rate it is named in euros', async () => {
    const first = renderApp('/events');
    await screen.findByTestId('screen-events');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-fx'), { trackOutbox: false });
    await repo.upsert('space', DEMO_SPACE_ID, DEMO_SPACE_ID, { currency: 'USD' });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-fx', { name: 'Coast trip', budgetCents: 60_000, budgetCurrency: 'EUR' });
    db.close();
    first.unmount();

    const second = renderApp('/events');
    // while the space is still being read the estimate shows as the space's own money, bar included: wait for both
    await waitFor(
      () => {
        expect(screen.getByTestId('event-budget-ev-fx').textContent).toMatch(/€600[.,]00/);
        expect(screen.queryByTestId('event-progress-ev-fx')).toBeNull();
      },
      { timeout: 8000 },
    );
    second.unmount();

    const again = new MunniDB('munni_demo');
    await again.meta.put({ key: 'fxRates', value: { v: 2, fixings: { [isoDaysAgo(1)]: { USD: '1.25' } }, asked: {} } });
    again.close();
    renderApp('/events/ev-fx');
    await waitFor(() => expect(screen.getByTestId('eventdetail-budget').textContent).toMatch(/≈ \$750[.,]00/), { timeout: 8000 });
  }, 25_000);

  it('#804: a receipt in lira on a euro payment is shown in lira on its details, the money paid back in its own currency', async () => {
    await seedFamilyClaim(async (repo) => {
      await repo.upsert('eventTx', SCOPE, FUEL, {
        card: {
          receipts: [{ merchant: 'Harbour bazaar', date: isoDaysAgo(2), totalCents: 45_000, currency: 'TRY', items: [{ name: 'Tea set', cents: 45_000 }] }],
          reimbursements: [{ label: 'Neighbours pay back', cents: 1_000, currency: 'EUR', date: isoDaysAgo(1) }],
        },
      });
    });
    renderApp(`/events/${E}`);
    fireEvent.click(await screen.findByTestId(`eventdetail-other-${FUEL}`, {}, { timeout: 8000 }));
    await waitFor(() => expect(screen.getByTestId('eventpay-receipt-0-total').textContent).toMatch(/450[.,]00/));
    expect(screen.getByTestId('eventpay-receipt-0-total').textContent).not.toContain('€');
    expect(screen.getByTestId('eventpay-receipt-0-item-0-amount').textContent).not.toContain('€');
    expect(screen.getByTestId('eventpay-reimb-0').textContent).toMatch(/\+€10[.,]00/);
    expect(screen.getByTestId('eventpay-amount').textContent).toMatch(/€25[.,]00/);
  });

  it('tapped, the row opens the payment’s details; the picture is the only thing that answers a tap, and back closes each step', async () => {
    await seedFamilyClaim();
    const app = renderApp(`/events/${E}`);
    fireEvent.click(await screen.findByTestId(`eventdetail-other-${FUEL}`, {}, { timeout: 8000 }));
    const page = await screen.findByTestId('screen-event-payment');
    await waitFor(() => expect(page.textContent).toContain('Harbour lunch'));
    expect(screen.getByTestId('eventpay-belongs').textContent).toBe('This payment belongs to Family. It is shown here as it is there, and it cannot be changed here.');
    expect(screen.queryByTestId('eventpay-switch')).toBeNull();
    expect(screen.getByTestId('eventpay-amount').textContent).toMatch(/€25[.,]00/);
    expect(screen.getByTestId('eventpay-account').textContent).toContain('Family wallet');
    expect(screen.getByTestId('eventpay-category').textContent).toContain('Dining out');
    expect(screen.getByTestId('eventpay-description').textContent).toContain('Card payment at the harbour');
    expect(screen.getByTestId('eventpay-notes').textContent).toBe('Split with the neighbours');
    expect(screen.getByTestId('eventpay-receipt-0').textContent).toContain('Harbour cafe');
    expect(screen.getByTestId('eventpay-receipt-0-item-0').textContent).toMatch(/Fish soup2×€18[.,]00/);
    expect(screen.getByTestId('eventpay-receipt-0-item-2').textContent).toMatch(/Mussels0[.,]5 kg/);
    // #797: a price worked out says so, one the receipt does not state is a dash with words, never 0,00
    expect(screen.getByTestId('eventpay-receipt-0-item-1-amount').textContent).toMatch(/^≈ €7[.,]00/);
    expect(screen.getByTestId('eventpay-receipt-0-item-3-amount').textContent).toBe('—Not known');
    expect(screen.getByTestId('eventpay-reimb-0').textContent).toMatch(/Neighbours pay back.*\+€10[.,]00/);
    // nothing on it opens another payment, a receipt or an editor: only the way back and the picture
    const pressable = [...page.querySelectorAll('button, a, input, textarea, select')].map((control) => control.getAttribute('data-testid'));
    expect(pressable).toEqual(['eventpay-back', `eventpay-picture-${PICTURE}`]);

    fireEvent.click(screen.getByTestId(`eventpay-picture-${PICTURE}`));
    await screen.findByTestId('eventpay-picture-view');
    expect(app.router.state.location.search).toMatchObject({ picture: PICTURE });
    expect((screen.getByTestId('eventpay-picture-zoom-img') as HTMLImageElement).src).toBe(PHOTO);
    app.router.history.back();
    await waitFor(() => expect(app.router.state.location.search).not.toHaveProperty('picture'));
    expect(screen.getByTestId('screen-event-payment')).toBeTruthy();
    app.router.history.back();
    await screen.findByTestId('screen-event-detail');
  }, 30_000);

  it('until the event’s spaces are read, a placeholder stands where another space is named on the event and its payment; once read, the payment names it at once', async () => {
    await seedFamilyClaim();
    const release = holdSpaceNames();
    renderApp(`/events/${E}`);
    const pill = await screen.findByTestId(`eventdetail-other-space-${FUEL}`, {}, { timeout: 8000 });
    expect(nameBarIn(pill)).toBeTruthy();
    expect(pill.textContent).toBe('');
    const from = screen.getByTestId('eventdetail-from-family');
    expect(nameBarIn(from)).toBeTruthy();
    expect(from.textContent).not.toContain('another space');
    fireEvent.click(from);
    await waitFor(() => expect(nameBarIn(screen.getByTestId('eventdetail-filter-clear'))).toBeTruthy());
    release();
    await waitFor(() => expect(screen.getByTestId('eventdetail-filter-clear').textContent).toBe('From Family'));
    expect(screen.getByTestId(`eventdetail-other-space-${FUEL}`).textContent).toBe('Family');

    // read once, the name is there on the next screen before that screen's own read answers
    const releaseAgain = holdSpaceNames();
    fireEvent.click(screen.getByTestId(`eventdetail-other-${FUEL}`));
    const belongs = await screen.findByTestId('eventpay-belongs');
    expect(belongs.textContent).toBe('This payment belongs to Family. It is shown here as it is there, and it cannot be changed here.');
    expect(screen.getByTestId('eventpay-space').textContent).toBe('Family');
    releaseAgain();
  }, 30_000);

  it('the payment’s page shows itself while its space’s name is read, a placeholder in the name’s place; a space with no name to show is “another space”', async () => {
    await seedFamilyClaim(undefined, {});
    const release = holdSpaceNames();
    renderApp(`/events/${E}/payment/${FUEL}`);
    const belongs = await screen.findByTestId('eventpay-belongs', {}, { timeout: 8000 });
    expect(nameBarIn(belongs)).toBeTruthy();
    expect(belongs.textContent).toBe('This payment belongs to . It is shown here as it is there, and it cannot be changed here.');
    // read aloud, the gap in the sentence says that the name is loading
    expect(within(belongs).getByRole('status', { name: 'Loading…' })).toBe(nameBarIn(belongs));
    expect(nameBarIn(screen.getByTestId('eventpay-space'))).toBeTruthy();
    expect(screen.getByTestId('eventpay-amount').textContent).toMatch(/€25[.,]00/);
    release();
    await waitFor(() =>
      expect(screen.getByTestId('eventpay-belongs').textContent).toBe('This payment belongs to another space. It is shown here as it is there, and it cannot be changed here.'),
    );
    expect(screen.getByTestId('eventpay-space').textContent).toBe('another space');
  }, 30_000);

  it('the switch to the payment’s space works while that space’s name is still read', async () => {
    await seedFamilyClaim(async (repo) => {
      await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
      await repo.upsert('account', 'family', 'family-wallet', { name: 'Family wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
      await repo.upsert('transaction', 'family', 'tx-fuel', {
        accountId: 'family-wallet', date: isoDaysAgo(2), amountCents: -2_500, currency: 'EUR', merchant: 'Harbour lunch', catId: 'restaurants', needsReview: 0, eventId: E,
      });
    });
    const release = holdSpaceNames();
    renderApp(`/events/${E}/payment/${FUEL}`);
    const button = await screen.findByTestId('eventpay-switch', {}, { timeout: 8000 });
    expect(nameBarIn(button)).toBeTruthy();
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByTestId('tx-detail-title', {}, { timeout: 8000 })).textContent).toContain('Harbour lunch');
    release();
  }, 30_000);

  it('a member of the payment’s space switches there from the page and lands on the payment itself', async () => {
    await seedFamilyClaim(async (repo) => {
      await repo.upsert('space', 'family', 'family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
      await repo.upsert('account', 'family', 'family-wallet', { name: 'Family wallet', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 0 });
      await repo.upsert('transaction', 'family', 'tx-fuel', {
        accountId: 'family-wallet', date: isoDaysAgo(2), amountCents: -2_500, currency: 'EUR', merchant: 'Harbour lunch', catId: 'restaurants', notes: 'Split with the neighbours', needsReview: 0, eventId: E,
      });
    });
    renderApp(`/events/${E}/payment/${FUEL}`);
    const belongs = await screen.findByTestId('eventpay-belongs', {}, { timeout: 8000 });
    expect(belongs.textContent).toContain('To change it, switch to Family.');
    fireEvent.click(screen.getByTestId('eventpay-switch'));
    expect((await screen.findByTestId('tx-detail-title', {}, { timeout: 8000 })).textContent).toContain('Harbour lunch');
    const check = new MunniDB('munni_demo');
    expect((await check.meta.get('activeSpaceId'))?.value).toBe('family');
    check.close();
  }, 30_000);

  it('a claim another space ended is emptied on the device, and its page is no longer there', async () => {
    await seedFamilyClaim(async (repo) => {
      await repo.remove('eventFile', SCOPE, PICTURE);
      await repo.remove('eventTx', SCOPE, FUEL);
    });
    renderApp(`/events/${E}/payment/${FUEL}`);
    await screen.findByTestId('screen-event-detail', {}, { timeout: 8000 });
    expect(screen.queryByTestId(`eventdetail-other-${FUEL}`)).toBeNull();
    const check = new MunniDB('munni_demo');
    await waitFor(async () => expect(await check.eventTxs.get(FUEL)).not.toHaveProperty('card'), { timeout: 8000 });
    expect(await check.eventTxs.get(FUEL)).not.toHaveProperty('title');
    await waitFor(async () => expect(await check.eventFiles.get(PICTURE)).not.toHaveProperty('dataUrl'), { timeout: 8000 });
    check.close();
  }, 30_000);
});
