// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '@/test/harness';
import { reportError } from '@/lib/report';
import { ACTIVITY_CAP, completeActivity, logActivity, logActivityAs, logRowActivity, pruneActivity, spaceHistory } from './activity';

vi.mock('@/lib/report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/report')>()),
  reportError: vi.fn(),
}));

describe('activity history', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    indexedDB.deleteDatabase('munni_act_test');
  });

  it('logActivity appends who-did-what and prunes beyond the cap', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_act_test');
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await store.metaPut('profile', { name: 'Okkes' });

    await logActivity(store, repo, 's1', 'txAdd', 'Coffee');
    let rows = (await store.bySpace('activity', 's1')).filter((r) => r.deleted === 0);
    expect(rows).toHaveLength(1);
    expect(rows[0].actorName).toBe('Okkes');
    expect(rows[0].kind).toBe('txAdd');
    expect(rows[0].detail).toBe('Coffee');

    for (let i = 0; i < ACTIVITY_CAP + 10; i++) {
      await repo.upsert('activity', 's1', repo.newId(), {
        kind: 'note',
        at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      });
    }
    await pruneActivity(store, repo, 's1');
    rows = (await store.bySpace('activity', 's1')).filter((r) => r.deleted === 0);
    // the 2026-01-01 seeds are older than the 90-day bound too: only the fresh first row survives
    expect(rows).toHaveLength(1);
    expect(rows[0].detail).toBe('Coffee');

    for (let i = 0; i < ACTIVITY_CAP + 10; i++) {
      await repo.upsert('activity', 's2', repo.newId(), {
        kind: 'note',
        at: new Date(Date.now() - i * 1000).toISOString(),
      });
    }
    await pruneActivity(store, repo, 's2');
    rows = (await store.bySpace('activity', 's2')).filter((r) => r.deleted === 0);
    expect(rows).toHaveLength(ACTIVITY_CAP);
    const times = rows.map((r) => r.at).sort((a, b) => a.localeCompare(b));
    expect(times[0] > new Date(Date.UTC(2026, 0, 1, 0, 0, 0)).toISOString()).toBe(true);
    db.close();
  });

  it('logRowActivity resolves the row name when the patch has none', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_act_test');
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('budget', 's1', 'b1', { name: 'Groceries' });

    await logRowActivity(store, repo, 's1', 'budget', 'b1', 'budgetEdit');
    await logRowActivity(store, repo, 's1', 'budget', 'b1', 'budgetRemove', 'Renamed');
    const rows = (await store.bySpace('activity', 's1')).filter((r) => r.deleted === 0);
    expect(rows.map((r) => [r.kind, r.detail]).sort()).toEqual([
      ['budgetEdit', 'Groceries'],
      ['budgetRemove', 'Renamed'],
    ]);
    db.close();
  });

  it('#725: a line written under a derived id is completed later — once, and never brought back once pruned', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_act_test');
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });

    await logActivityAs(store, repo, 's1', 'scan:r1', 'receiptScan');
    const written = await store.get('activity', 'scan:r1');
    expect(written).toMatchObject({ kind: 'receiptScan', deleted: 0 });
    expect(written?.detail).toBeUndefined();

    await completeActivity(store, repo, 'scan:r1', undefined);
    expect((await store.get('activity', 'scan:r1'))?.detail).toBeUndefined();
    await completeActivity(store, repo, 'scan:r1', 'Corner Shop');
    const named = await store.get('activity', 'scan:r1');
    expect(named).toMatchObject({ kind: 'receiptScan', detail: 'Corner Shop', at: written?.at });
    expect((await store.bySpace('activity', 's1')).filter((r) => r.deleted === 0)).toHaveLength(1);

    await repo.remove('activity', 's1', 'scan:r1');
    await completeActivity(store, repo, 'scan:r1', 'Other Shop');
    expect(await store.get('activity', 'scan:r1')).toMatchObject({ deleted: 1 });
    await completeActivity(store, repo, 'scan:nothing', 'Corner Shop');
    expect(await store.get('activity', 'scan:nothing')).toBeUndefined();
    db.close();
  });

  it('a space’s history holds its own lines and those of the events it is in, newest first — nothing of another space’s event', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { saveEvent } = await import('./eventStore');
    const { eventScopeId } = await import('@/domain/eventIds');
    const db = new MunniDB('munni_act_test');
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await saveEvent(repo, 's1', 'trip', { name: 'Trip' });
    await saveEvent(repo, 's2', 'fair', { name: 'Fair' });
    const line = (spaceId: string, id: string, kind: string, at: string) => repo.upsert('activity', spaceId, id, { kind, at });
    await line('s1', 'a', 'txAdd', '2026-07-01T10:00:00Z');
    await line(eventScopeId('trip'), 'b', 'eventEdit', '2026-07-02T10:00:00Z');
    await line(eventScopeId('fair'), 'c', 'eventEdit', '2026-07-03T10:00:00Z');
    await line('s2', 'd', 'txAdd', '2026-07-04T10:00:00Z');
    expect((await spaceHistory(store, 's1')).map((row) => row.id)).toEqual(['b', 'a']);
    expect((await spaceHistory(store, 's2')).map((row) => row.id)).toEqual(['d', 'c']);
    db.close();
  });

  it('a history write that fails lets the action through and is reported once', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_act_test');
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('activity', 's1', 'scan:r1', { kind: 'scanAdd', at: '2026-07-01T10:00:00Z' });
    const broken = new Error('disk full');
    vi.spyOn(repo, 'upsert').mockRejectedValue(broken);
    vi.mocked(reportError).mockClear();

    await expect(logActivity(store, repo, 's1', 'txAdd', 'Coffee')).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenLastCalledWith('activity.record', broken);

    await expect(completeActivity(store, repo, 'scan:r1', 'Corner Shop')).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenLastCalledWith('activity.complete', broken);

    await expect(logRowActivity(store, repo, 's1', 'budget', 'b1', 'budgetEdit', 'Groceries')).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledTimes(3);
    vi.spyOn(store, 'get').mockRejectedValueOnce(broken);
    await expect(logRowActivity(store, repo, 's1', 'budget', 'b1', 'budgetEdit')).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledTimes(4);
    expect(reportError).toHaveBeenLastCalledWith('activity.rowName', broken);
    vi.restoreAllMocks();
    db.close();
  });

  it('a manual transaction shows up in the bell history tab', async () => {
    renderApp('/transactions');
    await screen.findByTestId('tx-list');
    fireEvent.click(screen.getByTestId('tx-add'));
    fireEvent.change(await screen.findByTestId('txform-amount'), { target: { value: '4,50' } });
    fireEvent.change(screen.getByTestId('txform-merchant'), { target: { value: 'Bakery' } });
    // two demo manual accounts → the account must be picked explicitly
    fireEvent.click(await screen.findByTestId('txform-account'));
    fireEvent.click(await screen.findByTestId('txform-account-demo_main'));
    fireEvent.click(screen.getByTestId('txform-save'));
    await waitFor(() => expect(screen.getByTestId('screen-tx-detail').textContent).toContain('Bakery'));

    fireEvent.click(screen.getAllByTestId('tab-home')[0]);
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-tab-activity'));
    const list = await screen.findByTestId('history-list');
    expect(list.textContent).toContain('Bakery');

    const row = list.querySelector('[data-testid^="history-row-"]');
    expect(row?.tagName).not.toBe('BUTTON');
    const actorButton = list.querySelector('[data-testid^="history-actor-"]') as HTMLElement;
    fireEvent.click(actorButton);
    await screen.findByTestId('screen-profile');
  }, 15_000);
});
