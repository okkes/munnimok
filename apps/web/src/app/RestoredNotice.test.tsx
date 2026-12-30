// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { settingsArrived } from '@/lib/settingsBus';
import { HlcClock } from '@/sync/hlc';
import { RESTORED_KEY } from '@/sync/generation';
import type { RestoredNotice } from '@/sync/generation';
import { USER_TEST_DB, renderAppAsUser } from '@/test/harness';

const SPACE = 's-home';
const spaces = [{ id: SPACE, name: 'Home', kind: 'shared' as const, role: 'owner' as const }];

async function seed(notice?: RestoredNotice) {
  const db = new MunniDB(USER_TEST_DB);
  await db.meta.put({ key: 'activeSpaceId', value: SPACE });
  if (notice) await db.meta.put({ key: RESTORED_KEY, value: notice });
  const repo = new Repo(new DexieBackend(db), new HlcClock('seed829'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
  db.close();
}

async function storedNotice(): Promise<unknown> {
  const db = new MunniDB(USER_TEST_DB);
  try {
    return (await db.meta.get(RESTORED_KEY))?.value;
  } finally {
    db.close();
  }
}

describe('#829: what a device says after the server was put back from a backup', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('says once what it sent back and what stays on this device only, and nothing again after it was read', async () => {
    await seed({ mode: 'recover', sent: 3, taken: 7, kept: ['Trip', ''], removed: [] });
    renderAppAsUser('/', { spaces });

    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    expect(document.body.textContent).toContain('The server was restored from a backup');
    expect(sheet.textContent).toContain('This device still held 3 changes the backup did not have, and sent them back.');
    expect(sheet.textContent).toContain('“Trip” is not on the server any more.');
    expect(sheet.textContent).toContain('Some of your data is not on the server any more.');
    // rows that went back to the server's own are no news after a recovery
    expect(sheet.textContent).not.toContain('7');

    fireEvent.click(screen.getByTestId('server-restored-ok'));
    await waitFor(() => expect(screen.queryByTestId('server-restored-sheet')).toBeNull());
    expect(await storedNotice()).toBeUndefined();
  }, 25_000);

  it('after a rollback it says what went back and what was taken off, in the person’s language and with a singular', async () => {
    await seed({ mode: 'rollback', sent: 0, taken: 1, kept: [], removed: ['Reis'] });
    renderAppAsUser('/', { spaces });
    localStorage.setItem('munni_lang', 'nl');
    act(() => settingsArrived());

    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    await waitFor(() => expect(document.body.textContent).toContain('De server is teruggezet naar een eerdere stand'));
    expect(sheet.textContent).toContain('Eén onderdeel op dit apparaat is mee teruggegaan.');
    expect(sheet.textContent).toContain('‘Reis’ hoorde niet bij die stand en is van dit apparaat gehaald.');
  }, 25_000);

  it('changes that were never sent are named first, with the way to where the person decides', async () => {
    await seed({ mode: 'rollback', sent: 0, taken: 0, kept: [], removed: [] });
    const db = new MunniDB(USER_TEST_DB);
    const op = { opId: 'op-h1', spaceId: SPACE, entity: 'goal', entityId: 'g-made-up', fields: { name: 'Made up' }, hlc: new HlcClock('seed829').now() };
    await db.meta.put({ key: `heldOps_${SPACE}`, value: { ops: [op], lacking: [], mine: true } });
    db.close();
    renderAppAsUser('/', { spaces });

    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    expect(sheet.textContent).toContain('One change made on this device before that was not sent. It stays here until you decide on the Sync page.');
    fireEvent.click(screen.getByTestId('server-restored-to-sync'));
    expect(await screen.findByTestId('sync-page-held-changes', undefined, { timeout: 5000 })).toBeTruthy();
    await waitFor(async () => expect(await storedNotice()).toBeUndefined());
  }, 25_000);

  it('an owner whose server stands with the access of the backup is asked to look at it, with the way to the spaces', async () => {
    await seed({ mode: 'recover', sent: 0, taken: 0, kept: [], removed: [], checkAccess: true });
    renderAppAsUser('/', { spaces });
    const sheet = await screen.findByTestId('server-restored-sheet', undefined, { timeout: 8000 });
    expect(sheet.textContent).toContain('Check who has access to your shared spaces');
    fireEvent.click(screen.getByTestId('server-restored-to-spaces'));
    expect(await screen.findByTestId('screen-spaces', undefined, { timeout: 5000 })).toBeTruthy();
  }, 25_000);

  it('a device with nothing to tell shows nothing', async () => {
    await seed();
    renderAppAsUser('/', { spaces });
    await screen.findByTestId('home-screen', undefined, { timeout: 8000 }).catch(() => null);
    expect(screen.queryByTestId('server-restored-sheet')).toBeNull();
  }, 25_000);
});
