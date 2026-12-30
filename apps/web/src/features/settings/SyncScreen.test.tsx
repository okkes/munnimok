// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USER_TEST_DB, USER_TEST_SUB, renderApp, renderAppAsUser, seedOfflineProfile } from '@/test/harness';
import { MunniDB } from '@/db/schema';
import { userStateSpaceId } from '@/domain/userState';
import { encodeHlc } from '@/sync/hlc';
import { resetApiCapabilitiesCache } from '@/lib/api';

const SPACE = 's-user';
const refusedOp = (opId: string, entity: string, entityId: string) => ({
  opId,
  spaceId: SPACE,
  entity,
  entityId,
  fields: { note: 'made up' },
  hlc: encodeHlc({ wallMs: Date.UTC(2026, 10, 3, 9, 30), counter: 0, deviceId: 'devT' }),
});

const inStore = async <T,>(read: (db: MunniDB) => Promise<T>): Promise<T> => {
  const db = new MunniDB(USER_TEST_DB);
  try {
    return await read(db);
  } finally {
    db.close();
  }
};

/** the scripted server refuses every change of the space until `accept` flips; the history line a page action writes
 *  it takes: refused too, that line would stand in the list where the change just dismissed stood */
function refusingServer() {
  const server = { accept: false, pushed: [] as { entity: string; fields: Record<string, unknown> }[] };
  const api = {
    [`POST /sync/${SPACE}/push`]: (body: unknown) => {
      const { ops } = body as { ops: { entity: string; fields: Record<string, unknown> }[] };
      if (!server.accept && ops.some((op) => op.entity !== 'activity')) return new Response(JSON.stringify({ error: 'refused' }), { status: 400 });
      server.pushed.push(...ops);
      return { lastSeq: 0 };
    },
  };
  return { server, api };
}

describe('the Sync page (user identity, scripted server)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
    resetApiCapabilitiesCache();
  });
  afterEach(() => cleanup());

  it('the settings row counts the refused changes and opens the page, which names each by its kind and time, never by its row', async () => {
    await inStore((db) => db.meta.put({ key: `parkedOps_${SPACE}`, value: [refusedOp('op-r1', 'transaction', 'tx-made-up-9'), refusedOp('op-r2', 'goal', 'g-made-up-4')] }));
    const { api } = refusingServer();
    renderAppAsUser('/settings', { api });

    const sub = await screen.findByTestId('settings-sync-refused', {}, { timeout: 5000 });
    expect(sub.textContent).toBe('Changes the server refused: 2');
    fireEvent.click(screen.getByTestId('settings-sync-row'));

    await screen.findByTestId('screen-settings-sync', {}, { timeout: 5000 });
    const items = await screen.findAllByTestId('sync-page-refused-item', {}, { timeout: 5000 });
    expect(items.map((item) => item.textContent)).toEqual([expect.stringContaining('Transaction'), expect.stringContaining('Goal')]);
    expect(items[0].textContent).toMatch(/Nov.*2026/);
    const page = screen.getByTestId('screen-settings-sync').textContent ?? '';
    for (const hidden of ['tx-made-up-9', 'g-made-up-4', SPACE, 'op-r1', 'made up']) expect(page).not.toContain(hidden);
    expect(screen.getByTestId('sync-page-waiting').textContent).toBe('0');

    fireEvent.click(screen.getByTestId('settingssync-back'));
    expect(await screen.findByTestId('screen-settings', {}, { timeout: 5000 })).toBeTruthy();
  }, 20_000);

  it('send again says what the server did: still refused, then accepted — and the history keeps the line', async () => {
    await inStore((db) => db.meta.put({ key: `parkedOps_${SPACE}`, value: [refusedOp('op-r1', 'transaction', 'tx-made-up-9')] }));
    const { server, api } = refusingServer();
    renderAppAsUser('/settings/sync', { api });
    await screen.findByTestId('sync-page-refused-item', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('sync-page-status').textContent).not.toBe('Syncing…'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('sync-page-send-again'));
    const outcome = await screen.findByTestId('sync-page-outcome', {}, { timeout: 5000 });
    expect(outcome.textContent).toBe('The server still refuses 1. They stay saved on this device.');

    server.accept = true;
    fireEvent.click(screen.getByTestId('sync-page-send-again'));
    await waitFor(() => expect(screen.getByTestId('sync-page-outcome').textContent).toBe('The server accepted them.'), { timeout: 5000 });
    expect(await screen.findByTestId('sync-page-refused-none')).toBeTruthy();
    expect(server.pushed.some((op) => op.entity === 'transaction')).toBe(true);
    await waitFor(() => expect(server.pushed.some((op) => op.entity === 'activity' && op.fields.kind === 'syncResend')).toBe(true), { timeout: 5000 });
  }, 20_000);

  it('a change the server will never take as it is says why: too large, or a space past the count', async () => {
    await inStore((db) =>
      db.meta.put({
        key: `parkedOps_${SPACE}`,
        value: [{ ...refusedOp('op-r1', 'receiptFile', 'f-made-up-1'), refusedFor: 'change-bytes' }, { ...refusedOp('op-r2', 'space', SPACE), refusedFor: 'spaces-total' }],
      }),
    );
    const { api } = refusingServer();
    renderAppAsUser('/settings/sync', { api });
    await waitFor(() => expect(screen.getAllByTestId('sync-page-refused-why')).toHaveLength(2), { timeout: 5000 });
    const why = screen.getAllByTestId('sync-page-refused-why').map((line) => line.textContent);
    expect(why).toContain('Too large for the server to keep.');
    expect(why).toContain('You have the most spaces the server keeps for one person. Delete a space you no longer use, then send it again.');
  }, 20_000);

  describe('changes from before the server was set back', () => {
    const heldOf = (ops: unknown[], more: object = {}) => ({ key: `heldOps_${SPACE}`, value: { ops, lacking: [], mine: true, ...more } });
    const kept = () => inStore((db) => db.meta.get(`heldOps_${SPACE}`));

    it('settings counts them and the page lists them per space by kind and time, never by row; sent, they go up and the history keeps the line', async () => {
      await inStore(async (db) => {
        await db.meta.put(heldOf([refusedOp('op-h1', 'transaction', 'tx-made-up-9'), refusedOp('op-h2', 'transaction', 'tx-made-up-9'), refusedOp('op-h3', 'goal', 'g-made-up-4')]));
      });
      const { server, api } = refusingServer();
      server.accept = true;
      renderAppAsUser('/settings', { api });
      expect((await screen.findByTestId('settings-sync-held', {}, { timeout: 5000 })).textContent).toBe('Changes waiting for your decision: 2');
      fireEvent.click(screen.getByTestId('settings-sync-row'));

      const block = await screen.findByTestId('sync-page-held-changes', {}, { timeout: 5000 });
      // two changes of one row are one to the person
      expect(screen.getAllByTestId('sync-page-held-item')).toHaveLength(2);
      expect(screen.getByTestId('sync-page-held-count').textContent).toBe('2 changes wait for your decision');
      expect(block.textContent).toMatch(/Transaction.*Nov.*2026/);
      expect(screen.getByTestId('sync-page-held-hint').textContent).toContain('Sending them brings back what was changed here');
      for (const hidden of ['tx-made-up-9', 'g-made-up-4', SPACE, 'op-h1', 'made up']) expect(block.textContent).not.toContain(hidden);
      expect(server.pushed.some((op) => op.entity === 'transaction')).toBe(false);

      fireEvent.click(screen.getByTestId('sync-page-held-send'));
      await waitFor(() => expect(screen.getByTestId('sync-page-held-outcome').textContent).toBe('The server accepted them.'), { timeout: 8000 });
      await waitFor(() => expect(screen.queryByTestId('sync-page-held-changes')).toBeNull(), { timeout: 5000 });
      expect(server.pushed.filter((op) => op.entity !== 'activity').map((op) => op.entity).sort()).toEqual(['goal', 'transaction', 'transaction']);
      await waitFor(() => expect(server.pushed.some((op) => op.entity === 'activity' && op.fields.kind === 'syncHeldSend')).toBe(true), { timeout: 5000 });
    }, 30_000);

    it('sent and turned down by the server, they are said to be among the refused changes', async () => {
      await inStore((db) => db.meta.put(heldOf([refusedOp('op-h1', 'transaction', 'tx-made-up-9')])));
      const { api } = refusingServer();
      renderAppAsUser('/settings/sync', { api });
      fireEvent.click(await screen.findByTestId('sync-page-held-send', {}, { timeout: 5000 }));
      await waitFor(() => expect(screen.getByTestId('sync-page-held-outcome').textContent).toBe('The server did not accept all of them. They are listed under the refused changes.'), { timeout: 8000 });
      expect(await screen.findAllByTestId('sync-page-refused-item')).toHaveLength(1);
    }, 20_000);

    it('discard asks first: left, everything still waits; confirmed, it is gone and nothing of it was sent', async () => {
      await inStore((db) => db.meta.put(heldOf([refusedOp('op-h1', 'transaction', 'tx-made-up-9')])));
      const { server, api } = refusingServer();
      server.accept = true;
      renderAppAsUser('/settings/sync', { api });
      fireEvent.click(await screen.findByTestId('sync-page-held-discard', {}, { timeout: 5000 }));
      expect((await screen.findByTestId('sync-held-discard-body')).textContent).toBe('The changes are gone for good, and what they belong to becomes what the server has.');
      fireEvent.click(screen.getByTestId('sync-held-discard-cancel'));
      expect((await kept())?.value).toBeDefined();

      fireEvent.click(screen.getByTestId('sync-page-held-discard'));
      await waitFor(() => expect((screen.getByTestId('sync-held-discard-confirm') as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByTestId('sync-held-discard-confirm'));
      await waitFor(() => expect(screen.getByTestId('sync-page-held-outcome').textContent).toContain('Discarded.'), { timeout: 5000 });
      await waitFor(() => expect(screen.queryByTestId('sync-page-held-changes')).toBeNull(), { timeout: 5000 });
      expect(await kept()).toBeUndefined();
      expect(server.pushed.some((op) => op.entity === 'transaction')).toBe(false);
      await waitFor(async () => expect(await inStore((db) => db.activities.filter((line) => line.kind === 'syncHeldDrop').count())).toBe(1), { timeout: 5000 });
    }, 30_000);

    it('a space of somebody else’s that the server does not have cannot be sent, only discarded, and the sheet says it leaves; a long list opens', async () => {
      const ops = Array.from({ length: 9 }, (_, n) => ({ ...refusedOp(`op-h${n}`, 'transaction', `tx-made-up-${n}`), spaceId: 's-made-up-trip' }));
      await inStore((db) => db.meta.put({ key: 'heldOps_s-made-up-trip', value: { ops, lacking: [], mine: false, absent: true } }));
      const { api } = refusingServer();
      renderAppAsUser('/settings/sync', { api });
      const send = (await screen.findByTestId('sync-page-held-send', {}, { timeout: 5000 })) as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      expect(screen.getByTestId('sync-page-held-hint').textContent).toBe('The server does not have this for you right now. You can send the changes once it does.');
      expect(screen.getAllByTestId('sync-page-held-item')).toHaveLength(6);
      fireEvent.click(screen.getByTestId('sync-page-held-all'));
      expect(screen.getAllByTestId('sync-page-held-item')).toHaveLength(9);
      fireEvent.click(screen.getByTestId('sync-page-held-discard'));
      expect((await screen.findByTestId('sync-held-discard-body')).textContent).toContain('it leaves this device with everything in it');
    }, 20_000);

    it('the person’s own marks are called that; a space that nothing names keeps the plain words', async () => {
      const own = userStateSpaceId(USER_TEST_SUB);
      const seen = (spaceId: string, id: string) => ({ ...refusedOp(`op-${id}`, 'txSeen', id), spaceId });
      await inStore((db) =>
        db.meta.bulkPut([
          { key: `heldOps_${own}`, value: { ops: [seen(own, 'seen-made-up')], lacking: [], mine: true } },
          { key: 'heldOps_s-made-up-gone', value: { ops: [seen('s-made-up-gone', 'seen-elsewhere')], lacking: [], mine: false, absent: true } },
        ]),
      );
      const { api } = refusingServer();
      renderAppAsUser('/settings/sync', { api });
      await screen.findByTestId('sync-page-held-changes', {}, { timeout: 5000 });
      await waitFor(() =>
        expect(screen.getAllByTestId('sync-page-held-name').map((name) => name.textContent)).toEqual(
          expect.arrayContaining(['Your own marks, such as what you have seen', 'Data without a name']),
        ),
      );
    }, 20_000);
  });

  it('what the device keeps until a put-back server has it again is listed by name; a device that keeps nothing shows no such list', async () => {
    await inStore((db) => db.meta.put({ key: 'awaitingServer', value: [{ spaceId: 's-made-up-trip', name: 'Trip' }, { spaceId: 'f-made-up-feed', name: '' }] }));
    const { api } = refusingServer();
    renderAppAsUser('/settings/sync', { api });
    await waitFor(() => expect(screen.getAllByTestId('sync-page-kept-item')).toHaveLength(2), { timeout: 5000 });
    expect(screen.getAllByTestId('sync-page-kept-item').map((item) => item.textContent)).toEqual(['Trip', 'Data without a name']);
    const card = screen.getByTestId('sync-page-kept').textContent ?? '';
    expect(card).toContain('The server was restored from a backup that does not have these.');
    for (const hidden of ['s-made-up-trip', 'f-made-up-feed']) expect(card).not.toContain(hidden);

    cleanup();
    await inStore((db) => db.meta.delete('awaitingServer'));
    renderAppAsUser('/settings/sync', { api });
    await screen.findByTestId('sync-page-refused-none', {}, { timeout: 5000 });
    expect(screen.queryByTestId('sync-page-kept')).toBeNull();
  }, 20_000);

  it('a day\'s share of the server that is spent says until when sending waits, and the change stays queued', async () => {
    await inStore((db) => db.outbox.put({ ...refusedOp('op-q1', 'transaction', 'tx-made-up-2'), entity: 'transaction' }));
    const api = {
      [`POST /sync/${SPACE}/push`]: () =>
        new Response(JSON.stringify({ error: 'limit', limit: 'push-rows-per-day', max: 10, used: 10 }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' },
        }),
    };
    renderAppAsUser('/settings/sync', { api });
    const held = await screen.findByTestId('sync-page-held', {}, { timeout: 5000 });
    expect(held.textContent).toMatch(/^Sending is paused until .+: this account has sent a great deal today\./);
    await waitFor(() => expect(screen.getByTestId('sync-page-waiting').textContent).toBe('1'), { timeout: 5000 });
  }, 20_000);

  it('dismiss takes a refused change off the list for good and writes the history line', async () => {
    await inStore((db) => db.meta.put({ key: `parkedOps_${SPACE}`, value: [refusedOp('op-r1', 'transaction', 'tx-made-up-9'), refusedOp('op-r2', 'goal', 'g-made-up-4')] }));
    const { api } = refusingServer();
    renderAppAsUser('/settings/sync', { api });
    const items = await screen.findAllByTestId('sync-page-refused-item', {}, { timeout: 5000 });
    expect(items).toHaveLength(2);

    fireEvent.click(screen.getAllByTestId('sync-page-dismiss')[0]);
    await waitFor(() => expect(screen.getAllByTestId('sync-page-refused-item')).toHaveLength(1), { timeout: 5000 });
    expect(screen.getByTestId('sync-page-refused-item').textContent).toContain('Goal');
    const kept = await inStore((db) => db.meta.get(`parkedOps_${SPACE}`));
    expect((kept?.value as { opId: string }[]).map((op) => op.opId)).toEqual(['op-r2']);
    await waitFor(async () => expect(await inStore((db) => db.activities.filter((line) => line.kind === 'syncDismiss').count())).toBe(1), { timeout: 5000 });
  }, 20_000);
});

describe('the Sync page (no server behind the profile)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  afterEach(() => cleanup());

  it('an offline profile reads that everything stays on this device, not a fault', async () => {
    renderApp('/settings', { identity: await seedOfflineProfile(async () => {}) });
    const row = await screen.findByTestId('settings-sync-row', {}, { timeout: 5000 });
    expect(row.textContent).toContain('On this device only');
    fireEvent.click(row);
    const note = await screen.findByTestId('sync-page-local-only', {}, { timeout: 5000 });
    expect(note.textContent).toContain('There is no server to sync with');
    expect(screen.queryByTestId('sync-page-status')).toBeNull();
  }, 15_000);

  it('the demo reads the same', async () => {
    renderApp('/settings/sync');
    expect((await screen.findByTestId('sync-page-local-only', {}, { timeout: 5000 })).textContent).toContain('on this device');
  }, 15_000);
});
