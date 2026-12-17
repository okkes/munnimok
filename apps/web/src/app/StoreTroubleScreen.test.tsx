// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeBackup } from '@/application/backupFile';
import { DexieBackend } from '@/db/backend';
import type { StorageBackend } from '@/db/backend';
import { openStorageBackend } from '@/db/openStore';
import { Repo } from '@/db/repo';
import { MunniDB, identityDbName } from '@/db/schema';
import { tenderTuning } from '@/db/storeTender';
import { addOfflineProfile } from '@/features/auth/offlineProfiles';
import { HlcClock } from '@/sync/hlc';
import { FakePhone } from '@/test/fakePhone';
import { renderApp, renderAppAsUser } from '@/test/harness';
import type { Identity } from './session';
import { readSessionIdentity } from './session';
import { usePhoneFull } from './StoreNotices';
import { troubleTuning } from './StoreTroubleScreen';

const SPACE = 's1';

let phone: FakePhone;
let identity: Identity;
let name: string;
const fetchSpy = vi.fn(async (_: RequestInfo | URL) => new Response('', { status: 404 }));
const asked = () => fetchSpy.mock.calls.map(([url]) => String(url));

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
  phone = await FakePhone.make();
  phone.install();
  Object.assign(tenderTuning, { beginMs: 0, followMs: 0, lookMs: 3_600_000 });
  troubleTuning.lockedMs = 50;
  const profile = addOfflineProfile('Sam');
  identity = { kind: 'offline', profileId: profile.id };
  name = identityDbName(`offline_${profile.id}`);
});
afterEach(async () => {
  cleanup();
  await quiet();
  FakePhone.remove();
});

const quiet = () => new Promise((resolve) => setTimeout(resolve, 50));
const slow = { timeout: 8_000 };

async function ended(store?: StorageBackend): Promise<void> {
  store?.close();
  cleanup();
  await quiet();
  phone.kill();
}

/** the profile as it stood when the app was last closed */
async function inUse(): Promise<void> {
  const store = await openStorageBackend(name, { use: 'own', build: 1, now: () => phone.now });
  const repo = new Repo(store, new HlcClock('seed'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'Household', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('account', SPACE, 'a1', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 100 });
  await store.metaPut('minaTutorialDone', true);
  await vi.waitFor(async () => expect(await phone.read(`${name}.changes`, `SELECT id FROM entry WHERE id = 'a1'`)).toHaveLength(1));
  await ended(store);
}

/** no copy and no changes beside it: a phone that got damaged before munni kept any */
async function withoutAWayBack(): Promise<void> {
  for (const file of phone.names(`${name}.`)) phone.files.delete(file);
  await phone.breakTable(name, 'e_category');
  localStorage.setItem(`munni_store:${name}`, JSON.stringify({ known: true, suspect: {} }));
}

const accountsNow = async (): Promise<unknown[]> => {
  const main = phone.names(name).filter((file) => /^munni_offline_[\w-]+(\.g\d+)?$/.test(file)).at(-1) as string;
  return (await phone.read(main, 'SELECT id FROM e_account ORDER BY id')).map((row) => row.id);
};

const trouble = async (reason: string) => {
  const at = await screen.findByTestId('store-trouble', {}, slow);
  await waitFor(() => expect(at.dataset.reason).toBe(reason), slow);
  return at;
};

describe('the app cannot start on a phone’s database (#739)', () => {
  it('a damaged one with no way back: munni asks, a rebuild saves what can be read, and the app says what may be missing', async () => {
    await inUse();
    await withoutAWayBack();
    renderApp('/', { identity });
    await trouble('damaged');
    expect(screen.getByTestId('store-trouble-body').textContent).toContain('munni found no good copy');

    fireEvent.click(screen.getByTestId('store-diagnose'));
    const report = (await screen.findByTestId('store-report', {}, slow)) as HTMLTextAreaElement;
    expect(report.value).toContain('trouble: damaged');
    expect(report.value).toContain('session: offline');

    // the back button leaves the question: asked again, it is a new step
    const steps = vi.spyOn(window.history, 'pushState');
    fireEvent.click(screen.getByTestId('store-rebuild'));
    await screen.findByTestId('store-rebuild-confirm');
    fireEvent.popState(window);
    fireEvent.click(screen.getByTestId('store-rebuild'));
    expect(steps).toHaveBeenCalledTimes(2);
    steps.mockRestore();
    expect(phone.names()).toEqual([name]);

    fireEvent.click(screen.getByTestId('store-rebuild-confirm'));
    expect(await screen.findByTestId('screen-home', {}, slow)).toBeTruthy();
    expect((await screen.findByTestId('store-put-right', {}, slow)).dataset.from).toBe('salvage');
    expect(await accountsNow()).toEqual(['a1']);
    fireEvent.click(screen.getByTestId('store-put-right-ok'));
    await waitFor(() => expect(screen.queryByTestId('store-put-right')).toBeNull());
    // the app asks its own files for a newer build; nothing else leaves
    expect(asked().filter((url) => !url.endsWith('/version.json'))).toEqual([]);

    // said once
    await ended();
    renderApp('/', { identity });
    await screen.findByTestId('screen-home', {}, slow);
    expect(screen.queryByTestId('store-put-right')).toBeNull();
  }, 30_000);

  it('a key the phone does not give: no rebuild from nothing, but a start without data, which is asked twice', async () => {
    await inUse();
    phone.keyFault = 'unreadable';
    renderApp('/', { identity });
    await trouble('key');
    expect(screen.queryByTestId('store-rebuild')).toBeNull();
    fireEvent.click(screen.getByTestId('store-empty'));
    expect((await screen.findByTestId('store-empty-body')).textContent).toContain('Other offline profiles on this phone lose their data too');
    fireEvent.click(screen.getByTestId('store-empty-confirm'));
    expect(await screen.findByTestId('screen-onboarding', {}, slow)).toBeTruthy();
    expect(phone.names()).toContain(`${name}.g1`);
    expect(await accountsNow()).toEqual([]);
  }, 30_000);

  it('a key the phone does not give, and the data on the copy an earlier build ran on: a rebuild loses nothing of it', async () => {
    await inUse();
    const copy = new DexieBackend(new MunniDB(name));
    await new Repo(copy, new HlcClock('copy'), { trackOutbox: false }).upsert('space', SPACE, SPACE, { name: 'On the copy', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await copy.metaPut('minaTutorialDone', true);
    copy.close();
    localStorage.setItem(`munni_store_away:${name}`, '{}');
    phone.files.set('munni_offline_other', { ...phone.files.get(name)!, at: 1 });
    phone.keyFault = 'unreadable';
    renderApp('/', { identity });
    await trouble('key');
    expect(screen.getByTestId('store-trouble-body').textContent).toContain('munni can still read yours');
    fireEvent.click(screen.getByTestId('store-rebuild'));
    expect((await screen.findByTestId('store-rebuild-body')).textContent).toMatch(/puts your data in it\. Other offline profiles/);
    fireEvent.click(screen.getByTestId('store-rebuild-confirm'));
    expect(await screen.findByTestId('screen-home', {}, slow)).toBeTruthy();
    expect(await phone.read(`${name}.g1`, 'SELECT id FROM e_space')).toEqual([{ id: SPACE }]);
  }, 30_000);

  it('a phone not unlocked yet: the app waits and goes on by itself', async () => {
    await inUse();
    phone.keyFault = 'locked';
    renderApp('/', { identity });
    const at = await trouble('locked');
    expect(at.querySelectorAll('button')).toHaveLength(0);
    phone.keyFault = null;
    expect(await screen.findByTestId('screen-home', {}, slow)).toBeTruthy();
    expect(screen.queryByTestId('store-put-right')).toBeNull();
  }, 30_000);

  it('a full phone: nothing to rebuild, and the next try opens', async () => {
    await inUse();
    phone.refusals.push('database or disk is full');
    renderApp('/', { identity });
    await trouble('full');
    expect(screen.queryByTestId('store-rebuild')).toBeNull();
    expect(screen.queryByTestId('store-empty')).toBeNull();
    fireEvent.click(screen.getByTestId('store-again'));
    expect(await screen.findByTestId('screen-home', {}, slow)).toBeTruthy();
  }, 30_000);

  it('a new phone that has the profile and not its data: the backup file fills it', async () => {
    await inUse();
    const store = await openStorageBackend(name, { use: 'own', build: 1 });
    const parts: BlobPart[] = [];
    await writeBackup(store, { name: 'Sam' }, 'correct horse', 1, async (bytes) => void parts.push(bytes as BlobPart));
    await ended(store);
    phone.files.clear();

    renderApp('/', { identity });
    await trouble('missing');
    fireEvent.click(screen.getByTestId('store-file'));
    fireEvent.click(await screen.findByTestId('restore-run'));
    expect(screen.getByTestId('restore-blocker')).toBeTruthy();
    fireEvent.change(screen.getByTestId('restore-file'), { target: { files: [new File(parts, 'munni-backup.munni')] } });
    fireEvent.change(screen.getByTestId('restore-password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('restore-run'));
    expect((await screen.findByTestId('restore-fault', {}, slow)).textContent).toBe('That password does not open this file.');
    expect(phone.names()).toEqual([]);

    fireEvent.change(screen.getByTestId('restore-password'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByTestId('restore-run'));
    expect(await screen.findByTestId('screen-home', {}, slow)).toBeTruthy();
    expect(await accountsNow()).toEqual(['a1']);
  }, 30_000);

  it('damage the app runs into while it is open: it puts itself right and says so', async () => {
    await inUse();
    phone.now += 24 * 3_600_000;
    await phone.breakTable(name, 'e_category');
    localStorage.setItem(`munni_store:${name}`, JSON.stringify({ known: true }));
    renderApp('/', { identity });
    expect((await screen.findByTestId('store-put-right', {}, slow)).textContent).toContain('nothing is missing');
    expect(await screen.findByTestId('screen-home', {}, slow)).toBeTruthy();
    expect(await accountsNow()).toEqual(['a1']);
  }, 30_000);

  it('signing out leaves the way to the other profiles open', async () => {
    await inUse();
    await withoutAWayBack();
    renderApp('/', { identity });
    await trouble('damaged');
    const assign = vi.spyOn(globalThis.location, 'assign').mockImplementation(() => undefined);
    fireEvent.click(screen.getByTestId('store-signout'));
    expect(assign).toHaveBeenCalledWith('/#/login');
    expect(readSessionIdentity()).toBeNull();
    assign.mockRestore();
  }, 30_000);

  it('an account whose key the phone does not give: a rebuild makes a new one and the server fills it', async () => {
    renderAppAsUser('/');
    await screen.findByTestId('screen-home', {}, slow);
    await ended();
    phone.keyFault = 'unreadable';
    renderAppAsUser('/');
    await trouble('key');
    expect(screen.queryByTestId('store-file')).toBeNull();
    const before = phone.secret;
    fireEvent.click(screen.getByTestId('store-rebuild'));
    expect((await screen.findByTestId('store-rebuild-body')).textContent).toContain('not sent yet are lost');
    fireEvent.click(screen.getByTestId('store-rebuild-confirm'));
    expect(await screen.findByTestId('screen-home', {}, slow)).toBeTruthy();
    expect(phone.secret).not.toBe(before);
  }, 30_000);

  it('a phone that runs full while the app is open says that the last change was not saved', async () => {
    await inUse();
    renderApp('/', { identity });
    await screen.findByTestId('screen-home', {}, slow);
    act(() => usePhoneFull.getState().set(true));
    expect((await screen.findByTestId('store-phone-full', {}, slow)).textContent).toContain('could not save your last change');
    fireEvent.click(screen.getByTestId('store-phone-full-ok'));
    expect(usePhoneFull.getState().full).toBe(false);
  }, 30_000);
});
