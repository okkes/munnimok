// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportError } from '@/lib/report';
import { HlcClock } from '@/sync/hlc';
import { FakePhone } from '@/test/fakePhone';
import type { StorageBackend } from './backend';
import { DexieBackend } from './backend';
import { destroyStorage, openStorageBackend, phoneStoreNote, rebuildStore, replaceStore, storeProven, storeStateText } from './openStore';
import type { OpenOptions } from './openStore';
import { Repo } from './repo';
import { MunniDB } from './schema';
import { SqlStorageBackend } from './sqlBackend';
import { StoreTrouble } from './storeFaults';
import { tenderTuning } from './storeTender';

vi.mock('@/lib/report', () => ({ reportError: vi.fn() }));

const NAME = 'munni_offline_p1';
const SPACE = 's1';
const DAY = 24 * 3_600_000;
const BUILD = 100;

let phone: FakePhone;
let live: StorageBackend[] = [];

beforeEach(async () => {
  localStorage.clear();
  for (const db of await indexedDB.databases()) if (db.name) indexedDB.deleteDatabase(db.name);
  phone = await FakePhone.make();
  phone.install();
  Object.assign(tenderTuning, { beginMs: 0, followMs: 0, lookMs: 3_600_000 });
  vi.mocked(reportError).mockClear();
});
afterEach(() => {
  for (const store of live.splice(0)) store.close();
  FakePhone.remove();
});

// one start of the app on this phone
async function start(options: OpenOptions = {}, name = NAME): Promise<StorageBackend> {
  const store = await openStorageBackend(name, { use: 'own', build: BUILD, now: () => phone.now, ...options });
  live.push(store);
  return store;
}

/** the phone ends the app; nothing of the page is left to write */
async function ended(): Promise<void> {
  for (const store of live.splice(0)) store.close();
  await settled();
  phone.kill();
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 30));
const trouble = (start: Promise<unknown>): Promise<StoreTrouble> => start.then(() => Promise.reject(new Error('it opened')), (err: unknown) => err as StoreTrouble);
const writer = (store: StorageBackend, trackOutbox = false) => new Repo(store, new HlcClock('this-phone', undefined, () => ++phone.now), { trackOutbox });
const account = (name: string) => ({ name, type: 'checking' as const, balanceCents: 100 });
const accounts = async (store: StorageBackend) => (await store.allRows('account')).map((row) => row.name).sort((a, b) => a.localeCompare(b));

/** everything the app wrote so far stands in the journal beside the database */
const journaled = (file: string, id: string) =>
  vi.waitFor(async () => {
    expect(phone.names()).toContain(file);
    expect(await phone.read(file, `SELECT id FROM entry WHERE id = '${id}'`)).toHaveLength(1);
  });

// a profile in use for days: two copies and the changes since the second, each start on its own day
async function longInUse(): Promise<void> {
  await writer(await start()).upsert('account', SPACE, 'a1', account('Day one'));
  await journaled(`${NAME}.changes`, 'a1');
  for (const day of [2, 3]) {
    await ended();
    phone.now += DAY;
    const store = await start();
    await vi.waitFor(() => expect(phone.names(`${NAME}.s${day - 1}`)).toEqual([`${NAME}.s${day - 1}`]));
    await writer(store).upsert('account', SPACE, `a${day}`, account(`Day ${day === 2 ? 'two' : 'three'}`));
    await journaled(`${NAME}.changes`, `a${day}`);
  }
}

describe('a browser', () => {
  it('keeps an identity in its own database, and an erase removes it while another handle still holds it open (#363)', async () => {
    FakePhone.remove();
    const store = await openStorageBackend(NAME);
    expect(store).toBeInstanceOf(DexieBackend);
    await store.metaPut('probe', 1);
    expect(storeStateText(NAME)).toBe('browser');
    await rebuildStore(NAME);
    await destroyStorage(NAME);
    expect(await Dexie.exists(NAME)).toBe(false);
  });

  it('a database filled from a file takes the place of what stood there, and one that fails to fill leaves nothing half', async () => {
    FakePhone.remove();
    await replaceStore(NAME, {}, async (store) => store.metaPut('from', 'file'));
    const store = await openStorageBackend(NAME);
    expect((await store.metaGet('from'))?.value).toBe('file');
    store.close();
    await expect(replaceStore(NAME, {}, async () => Promise.reject(new Error('the file ends too soon')))).rejects.toThrow('too soon');
    expect(await Dexie.exists(NAME)).toBe(false);
  });
});

describe('a phone’s key (#739)', () => {
  it('is made once, at the very first start, and never again', async () => {
    (await start()).close();
    const first = phone.secret;
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    await start();
    expect(phone.secret).toBe(first);
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each(['ios', 'android'] as const)('%s: a key the phone will not give is not replaced: the start says why and changes nothing', async (platform) => {
    phone.platform = platform;
    await writer(await start()).upsert('account', SPACE, 'a1', account('Kept'));
    await ended();
    const [secret, files] = [phone.secret, phone.names()];
    phone.keyFault = 'unreadable';
    expect(await trouble(start())).toMatchObject({ reason: 'key' });
    expect([phone.secret, phone.names()]).toEqual([secret, files]);

    phone.keyFault = null;
    expect(await accounts(await start())).toEqual(['Kept']);
  });

  it('an iPhone not unlocked since it started waits, and nobody is told of a fault', async () => {
    (await start()).close();
    await ended();
    phone.keyFault = 'locked';
    expect(await trouble(start())).toMatchObject({ reason: 'locked' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a key that is gone: an account’s database is made anew for the server to fill, and the old file waits for the proof', async () => {
    const store = await start({ use: 'synced' });
    await writer(store, true).upsert('account', SPACE, 'a1', account('On the server too'));
    await ended();
    phone.secret = null;

    const again = await start({ use: 'synced' });
    expect(await accounts(again)).toEqual([]);
    expect(phoneStoreNote(NAME)?.repairs).toEqual([{ at: phone.now, reason: 'key', from: 'server', changes: 0, gaps: true }]);
    // the change it had not sent yet went with the key: the person is told
    expect(phoneStoreNote(NAME)?.tell).toBe(true);
    expect(phone.names()).toEqual(expect.arrayContaining([NAME, `${NAME}.g1`]));
    again.close();
    await storeProven(NAME, 'synced');
    expect(phone.names()).not.toContain(NAME);
  });

  it('a key that is gone: a profile without a server says so instead of starting empty', async () => {
    await longInUse();
    await ended();
    const other = 'munni_offline_p2';
    await writer(await start({}, other)).upsert('account', SPACE, 'b1', account('Another profile'));
    await ended();
    phone.secret = null;
    expect(await trouble(start())).toMatchObject({ reason: 'key' });
    expect(phone.names()).toContain(NAME);
    // there is a new key by now: still not a matter of damage, for neither of them
    expect(await trouble(start())).toMatchObject({ reason: 'key' });
    expect(await trouble(start({}, other))).toMatchObject({ reason: 'key' });
    await replaceStore(NAME, { use: 'own' }, null);
    await start();
    expect(phoneStoreNote(NAME)?.keyGone).toBeUndefined();
  });
});

describe('an account’s database that is damaged (#739)', () => {
  const synced: OpenOptions = { use: 'synced' };

  async function inUse(): Promise<StorageBackend> {
    const store = await start(synced);
    await writer(store, true).upsert('account', SPACE, 'a1', account('Not sent yet'));
    await store.connectorConnPut({ id: 'shop-1', provider: 'shop', state: 'active', refreshedAt: '2026-01-01T00:00:00Z' });
    await store.metaPut('activeSpaceId', SPACE);
    await store.metaPut('syncCursor_s1', 41);
    return store;
  }

  it.each(['ios', 'android'] as const)('%s: is made anew with what no server holds; the rest is asked for again', async (platform) => {
    phone.platform = platform;
    await inUse();
    await journaled(`${NAME}.unsent`, 'activeSpaceId');
    await ended();
    phone.breakHeader(NAME);

    const work: string[] = [];
    const store = await start({ ...synced, onWork: (step) => work.push(step.work) });
    expect(work).toEqual(['repair']);
    expect(await store.outboxAll()).toHaveLength(1);
    expect(await store.connectorConnAll()).toHaveLength(1);
    expect((await store.metaGet('activeSpaceId'))?.value).toBe(SPACE);
    expect(await store.metaGet('syncCursor_s1')).toBeUndefined();
    expect(await accounts(store)).toEqual([]);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ reason: 'damaged', from: 'server', changes: 1 });
    expect(storeStateText(NAME, phone.now)).toContain('rebuilt 0 h ago: damaged, from server, 1 changes');
  });

  it('what the server has got leaves the journal: it is not sent twice', async () => {
    const store = await inUse();
    const [op] = await store.outboxAll();
    await journaled(`${NAME}.unsent`, op.opId);
    await store.outboxDelete([op.opId]);
    await vi.waitFor(async () => expect(await phone.read(`${NAME}.unsent`, `SELECT id FROM entry WHERE kind = 'outbox'`)).toEqual([]));
    expect(await phone.read(`${NAME}.unsent`, `SELECT id FROM entry WHERE id = 'syncCursor_s1'`)).toEqual([]);
  });

  it('with no journal to be had, the old file gives what it still can', async () => {
    const store = await inUse();
    await writer(store, true).upsert('account', SPACE, 'a2', account('Not sent either'));
    await ended();
    phone.files.delete(`${NAME}.unsent`);
    await phone.breakTable(NAME, 'e_account');
    localStorage.setItem(`munni_store:${NAME}`, JSON.stringify({ known: true, suspect: {} }));

    const again = await start(synced);
    expect(await again.outboxAll()).toHaveLength(2);
    expect(await again.connectorConnAll()).toHaveLength(1);
  });

  it('what waited before there was a journal is in it too', async () => {
    tenderTuning.beginMs = 3_600_000;
    await inUse();
    await ended();
    tenderTuning.beginMs = 0;
    await start(synced);
    await journaled(`${NAME}.unsent`, 'shop-1');
  });

  it('damage found while the app runs: it is told once, and the next open puts it right', async () => {
    await inUse();
    await journaled(`${NAME}.unsent`, 'activeSpaceId');
    await ended();
    await phone.breakTable(NAME, 'e_account');

    const onDamage = vi.fn();
    const store = await start({ ...synced, onDamage });
    await expect(store.allRows('account')).rejects.toThrow(/malformed/);
    await expect(store.allRows('account')).rejects.toThrow(/malformed/);
    expect(onDamage).toHaveBeenCalledTimes(1);
    store.close();

    const again = await start({ ...synced, onDamage });
    expect(await accounts(again)).toEqual([]);
    expect(await again.outboxAll()).toHaveLength(1);
  });

  it('the daily look finds damage nobody ran into yet', async () => {
    await inUse();
    await ended();
    await phone.breakTable(NAME, 'e_receipt');
    tenderTuning.lookMs = 0;
    const onDamage = vi.fn();
    await start({ ...synced, onDamage });
    await vi.waitFor(() => expect(onDamage).toHaveBeenCalledTimes(1));
    expect(phoneStoreNote(NAME)?.suspect).toEqual({});
  });

  it('an answer that was only the connection’s: the database is looked at, found whole, and kept', async () => {
    const onDamage = vi.fn();
    const store = await start({ ...synced, onDamage });
    const run = phone.sqlite.run;
    phone.sqlite.run = async () => Promise.reject(new Error('run: out of memory'));
    await expect(store.metaPut('x', 1)).rejects.toThrow('out of memory');
    expect(onDamage).toHaveBeenCalledTimes(1);
    phone.sqlite.run = run;
    await ended();

    const again = await start({ ...synced, onDamage });
    expect(phoneStoreNote(NAME)).toMatchObject({ checkedAt: phone.now });
    expect(phoneStoreNote(NAME)?.suspect).toBeUndefined();
    phone.sqlite.run = async () => Promise.reject(new Error('run: out of memory'));
    await expect(again.metaPut('x', 1)).rejects.toThrow('out of memory');
    expect(onDamage).toHaveBeenCalledTimes(1);
  });

  it('a phone that damages everything it is given stops after three times, and says so', async () => {
    for (let time = 0; time < 3; time += 1) {
      await start(synced);
      await ended();
      phone.breakHeader(phone.names().filter((name) => /^munni_offline_p1(\.g\d+)?$/.test(name)).at(-1) as string);
    }
    await start(synced);
    await ended();
    phone.breakHeader(`${NAME}.g3`);
    expect(await trouble(start(synced))).toMatchObject({ reason: 'damaged' });
    // asked for by the person, it is done once more
    await rebuildStore(NAME, { use: 'synced', now: () => phone.now });
    await start(synced);
    expect(phone.names()).toContain(`${NAME}.g4`);
  });
});

describe('a profile that never leaves the phone (#739)', () => {
  it('a copy is made once a day and at an update, checked, and two are kept', async () => {
    await longInUse();
    expect(phone.names(`${NAME}.s`)).toEqual([`${NAME}.s1`, `${NAME}.s2`]);
    await ended();
    await start();
    await settled();
    expect(phone.copied).toHaveLength(2);

    await ended();
    await start({ build: BUILD + 1 });
    await vi.waitFor(() => expect(phone.names(`${NAME}.s`)).toEqual([`${NAME}.s2`, `${NAME}.s3`]));
    expect(phoneStoreNote(NAME)?.copyAt).toBe(phone.now);
    // what both copies hold is no longer a change since
    expect(await phone.read(`${NAME}.changes`, 'SELECT id FROM entry ORDER BY id')).toEqual([{ id: 'a3' }]);
  });

  it('damaged: the last copy and every change since it, to the last one', async () => {
    await longInUse();
    await ended();
    phone.breakHeader(NAME);
    const store = await start();
    expect(await accounts(store)).toEqual(['Day one', 'Day three', 'Day two']);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ reason: 'damaged', from: 'copy', changes: 1 });
    expect(phoneStoreNote(NAME)?.repairs?.[0].gaps).toBeUndefined();
    // the damaged file goes once a copy of the new one was found whole
    await vi.waitFor(() => expect(phone.names()).not.toContain(NAME));
    expect(phone.names()).toContain(`${NAME}.g1`);
  });

  it('what was changed in the last moment comes out of the damaged file itself; where it does not read any more, that is said', async () => {
    const lastMoment = async (id: string) => {
      await ended();
      // the journal has not come to it yet
      tenderTuning.beginMs = 3_600_000;
      await writer(await start()).upsert('account', SPACE, id, account(`Last ${id}`));
      await ended();
      tenderTuning.beginMs = 0;
    };
    const suspected = () => localStorage.setItem(`munni_store:${NAME}`, JSON.stringify({ ...phoneStoreNote(NAME), suspect: {} }));
    await longInUse();
    await lastMoment('a4');
    await phone.breakTable(NAME, 'e_category');
    suspected();
    expect(await accounts(await start())).toEqual(['Day one', 'Day three', 'Day two', 'Last a4']);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ from: 'copy', changes: 2 });
    expect(phoneStoreNote(NAME)?.repairs?.[0].gaps).toBeUndefined();

    await lastMoment('a5');
    await phone.breakTable(`${NAME}.g1`, 'e_account');
    suspected();
    expect(await accounts(await start())).toEqual(['Day one', 'Day three', 'Day two', 'Last a4']);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ from: 'copy', gaps: true });
  });

  it('the newest copy damaged as well: the one before it, and the changes since that', async () => {
    await longInUse();
    await ended();
    phone.breakHeader(NAME);
    await phone.breakTable(`${NAME}.s2`, 'e_account');
    expect(await accounts(await start())).toEqual(['Day one', 'Day three', 'Day two']);
  });

  it('never copied yet: its journal began with it and knows everything, removals too', async () => {
    const store = await start();
    await writer(store).upsert('account', SPACE, 'a1', account('Kept'));
    await store.deleteRow('account', 'none');
    await writer(store).upsert('account', SPACE, 'a2', account('Gone'));
    await store.deleteBySpace('account', SPACE);
    await writer(store).upsert('account', SPACE, 'a1', account('Back'));
    await journaled(`${NAME}.changes`, 'a1');
    await settled();
    await ended();
    phone.breakHeader(NAME);
    expect(await accounts(await start())).toEqual(['Back']);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ from: 'changes' });
  });

  it('a journal that is lost: the copy, and the note that changes since it are missing', async () => {
    await longInUse();
    await ended();
    phone.breakHeader(NAME);
    phone.breakHeader(`${NAME}.changes`);
    expect(await accounts(await start())).toEqual(['Day one', 'Day two']);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ from: 'copy', changes: 0, gaps: true });
  });

  it('a way back with gaps: what the damaged file itself still gives closes them as far as it can', async () => {
    await longInUse();
    await ended();
    phone.files.delete(`${NAME}.changes`);
    await phone.breakTable(NAME, 'e_category');
    localStorage.setItem(`munni_store:${NAME}`, JSON.stringify({ ...phoneStoreNote(NAME), suspect: {} }));
    expect(await accounts(await start())).toEqual(['Day one', 'Day three', 'Day two']);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ from: 'copy', gaps: true });
  });

  it('an index that misses a row is in the copy as well: it is made anew', async () => {
    await longInUse();
    await ended();
    const index = 'idx_e_account_space';
    await phone.misindex(`${NAME}.s2`, index, `INSERT OR REPLACE INTO e_account (id, spaceId, json) VALUES ('a9', '${SPACE}', '{"id":"a9","name":"Off the index","deleted":0}')`);
    expect(await phone.read(`${NAME}.s2`, `SELECT id FROM e_account INDEXED BY ${index} WHERE spaceId = '${SPACE}' AND id = 'a9'`)).toEqual([]);
    phone.breakHeader(NAME);
    await start();
    expect(await phone.read(`${NAME}.g1`, `SELECT id FROM e_account INDEXED BY ${index} WHERE spaceId = '${SPACE}' AND id = 'a9'`)).toEqual([{ id: 'a9' }]);
  });

  it('a database closed before its upkeep began: the files are the next one’s', async () => {
    await longInUse();
    await ended();
    phone.now += DAY;
    const first = await start();
    await replaceStore(NAME, { use: 'own', now: () => phone.now }, async (store) => {
      // the upkeep of the first is due by now, and waits
      await settled();
      first.close();
      await writer(store).upsert('account', SPACE, 'f1', account('From the file'));
    });
    await settled();
    expect(phone.names(`${NAME}.s`)).toEqual([`${NAME}.s1`, `${NAME}.s2`, `${NAME}.s3.new`]);
    expect(await accounts(await start())).toEqual(['From the file']);
  });

  it('a repair that ends the app again and again: the third time munni asks, and one more try is three', async () => {
    await longInUse();
    await ended();
    phone.breakHeader(NAME);
    localStorage.setItem(`munni_store:${NAME}`, JSON.stringify({ ...phoneStoreNote(NAME), cutShort: 3 }));
    expect(await trouble(start())).toMatchObject({ reason: 'unknown', detail: 'the repair was cut short 3 times' });
    const during: unknown[] = [];
    expect(await accounts(await start({ onWork: () => during.push(phoneStoreNote(NAME)?.cutShort) }))).toHaveLength(3);
    expect(during).toEqual([1]);
    expect(phoneStoreNote(NAME)?.cutShort).toBeUndefined();
  });

  it('a journal damaged alone is started over, and the next start makes the copy it counts from', async () => {
    await longInUse();
    await ended();
    phone.breakHeader(`${NAME}.changes`);
    const store = await start();
    await vi.waitFor(() => expect(phoneStoreNote(NAME)?.copyDue).toBe(true));
    await writer(store).upsert('account', SPACE, 'a4', account('Day four'));
    await journaled(`${NAME}.changes`, 'a4');
    await ended();
    await start();
    await vi.waitFor(() => expect(phone.names(`${NAME}.s`)).toEqual([`${NAME}.s2`, `${NAME}.s3`]));
  });

  it('a copy that is not whole is thrown away; the database itself is looked at before anyone is alarmed', async () => {
    await longInUse();
    await ended();
    phone.now += DAY;
    tenderTuning.beginMs = 3_600_000;
    await start();
    await ended();
    phone.breakHeader(`${NAME}.s3.new`);
    tenderTuning.beginMs = 0;
    const onDamage = vi.fn();
    await start({ onDamage });
    await vi.waitFor(() => expect(phoneStoreNote(NAME)?.copyDue).toBe(true));
    expect(phone.names(`${NAME}.s`)).toEqual([`${NAME}.s1`, `${NAME}.s2`]);
    expect(onDamage).not.toHaveBeenCalled();
  });

  it('no room: the database opens, the copy waits, and the phone says why', async () => {
    await longInUse();
    await ended();
    phone.now += DAY;
    phone.free = 10_000_000;
    expect(await accounts(await start())).toHaveLength(3);
    expect(phone.copied).toHaveLength(2);
    expect(phoneStoreNote(NAME)?.tight).toBe(true);
    expect(storeStateText(NAME, phone.now)).toContain('no room for a copy');
  });

  it('a full phone changes nothing, whatever else is wrong', async () => {
    await longInUse();
    await ended();
    const files = phone.names();
    phone.refusals.push('database or disk is full (code 13)');
    expect(await trouble(start())).toMatchObject({ reason: 'full' });
    expect(phone.names()).toEqual(files);
    expect(await accounts(await start())).toHaveLength(3);
  });

  it('a phone that runs full while the app is open: the app hears of it, and nothing is called damaged', async () => {
    const [onFull, onDamage] = [vi.fn(), vi.fn()];
    const store = await start({ onFull, onDamage });
    phone.sqlite.run = async () => Promise.reject(new Error('run: database or disk is full'));
    await expect(store.metaPut('x', 1)).rejects.toThrow('full');
    expect(onFull).toHaveBeenCalled();
    expect(onDamage).not.toHaveBeenCalled();
  });

  it('a moment’s fault is tried once more; one that stays is told with the engine’s words', async () => {
    (await start()).close();
    await ended();
    phone.refusals.push('the disk did not answer');
    (await start()).close();
    await ended();
    phone.refusals.push('the disk did not answer', 'the disk did not answer');
    expect(await trouble(start())).toMatchObject({ reason: 'unknown', detail: 'the disk did not answer' });
    expect(phoneStoreNote(NAME)?.repairs).toBeUndefined();
  });

  // a profile from before there were copies, damaged before the first one was made
  async function noWayBack(): Promise<void> {
    tenderTuning.beginMs = 3_600_000;
    const store = await start();
    for (const n of [1, 2, 3]) await writer(store).upsert('account', SPACE, `a${n}`, account(`Account ${n}`));
    await writer(store).upsert('category', SPACE, 'c1', { name: 'Food' });
    await ended();
    tenderTuning.beginMs = 0;
    for (const file of phone.names(`${NAME}.`)) phone.files.delete(file);
    await phone.breakTable(NAME, 'e_category');
    localStorage.setItem(`munni_store:${NAME}`, JSON.stringify({ known: true, suspect: {} }));
  }

  it('no way back: munni asks instead of guessing, and a rebuild takes what can still be read', async () => {
    await noWayBack();
    expect(await trouble(start())).toMatchObject({ reason: 'damaged' });
    expect(phone.names()).toEqual([NAME]);

    await rebuildStore(NAME, { use: 'own', now: () => phone.now });
    const store = await start();
    expect(await accounts(store)).toEqual(['Account 1', 'Account 2', 'Account 3']);
    expect(phoneStoreNote(NAME)?.repairs?.[0]).toMatchObject({ from: 'salvage', changes: 3 });
  });

  it('a backup file, or an empty start, takes the database’s place, and nothing of the old one is laid over it', async () => {
    await longInUse();
    await ended();
    await replaceStore(NAME, { use: 'own', now: () => phone.now }, async (store) => writer(store).upsert('account', SPACE, 'f1', account('From the file')));
    const store = await start();
    expect(await accounts(store)).toEqual(['From the file']);
    await vi.waitFor(() => expect(phone.names(`${NAME}.s`)).toHaveLength(1));
    await journaled(`${NAME}.changes`, 'f1').catch(() => undefined);
    await ended();
    phone.breakHeader(`${NAME}.g1`);
    expect(await accounts(await start())).toEqual(['From the file']);

    await ended();
    await replaceStore(NAME, { use: 'own', newKey: true, now: () => phone.now }, null);
    expect(await accounts(await start())).toEqual([]);
  });

  it('a file that will not fill leaves everything as it was', async () => {
    await longInUse();
    await ended();
    const files = phone.names();
    await expect(replaceStore(NAME, { use: 'own' }, async () => Promise.reject(new Error('wrong password')))).rejects.toThrow('wrong password');
    expect(phone.names()).toEqual(files);
  });

  it('the profile is known and its database is not here: a new phone filled from a backup', async () => {
    (await start()).close();
    await ended();
    phone.files.clear();
    expect(await trouble(start())).toMatchObject({ reason: 'missing' });
    // an account in the same place is simply filled again
    expect(await accounts(await start({ use: 'synced' }))).toEqual([]);
  });

  it('a profile made by "Go offline": its first start makes the copy, and what waited for the server is dropped', async () => {
    const synced = await start({ use: 'synced' });
    await writer(synced, true).upsert('account', SPACE, 'a1', account('Mine now'));
    await journaled(`${NAME}.unsent`, (await synced.outboxAll())[0].opId);
    await ended();
    await start();
    await vi.waitFor(() => expect(phone.names()).toEqual([NAME, `${NAME}.changes`, `${NAME}.s1`]));
  });
});

describe('a phone an earlier build left on the browser’s database (#739)', () => {
  // what such a phone holds: the copy its person worked on, and the encrypted database it once left
  async function fallenBack({ round = true } = {}): Promise<void> {
    const encrypted = await start({ use: 'synced' });
    await writer(encrypted, true).upsert('account', SPACE, 'left', account('Never sent from the old one'));
    await ended();
    for (const file of phone.names(`${NAME}.`)) phone.files.delete(file);
    localStorage.clear();
    const db = new MunniDB(NAME);
    const copy = new DexieBackend(db);
    await writer(copy, true).upsert('account', SPACE, 'a1', account('Made on the copy'));
    if (round) await copy.metaPut('lastSyncAt', 1);
    db.close();
    localStorage.setItem(`munni_store_away:${NAME}`, JSON.stringify({ since: 1, tries: 2, nextTryAt: phone.now + DAY }));
  }

  it('moves at its first start, whatever the old schedule said; the copy goes once the new database has proven itself', async () => {
    await fallenBack();
    const steps: number[] = [];
    const store = await start({ use: 'synced', onWork: ({ work, done }) => work === 'move' && steps.push(done) });
    expect(await accounts(store)).toEqual(['Made on the copy', 'Never sent from the old one']);
    expect(await store.outboxAll()).toHaveLength(2);
    expect(steps.at(-1)).toBeGreaterThan(0);
    expect(await Dexie.exists(NAME)).toBe(true);

    await storeProven(NAME, 'synced');
    expect(await Dexie.exists(NAME)).toBe(false);
    expect(phone.names()).not.toContain(NAME);
    expect(localStorage.getItem(`munni_store_away:${NAME}`)).toBeNull();
    await ended();
    expect(await accounts(await start({ use: 'synced' }))).toHaveLength(2);
  });

  it('a copy no round has ended on takes what was left unsent for sending only, not onto rows it may not hold', async () => {
    await fallenBack({ round: false });
    const store = await start({ use: 'synced' });
    expect(await accounts(store)).toEqual(['Made on the copy']);
    expect(await store.outboxAll()).toHaveLength(2);
  });

  it('one that does not arrive leaves the copy where it is, and the next start tries again', async () => {
    await fallenBack();
    phone.refusals.push('', 'database or disk is full (code 13)');
    expect(await trouble(start({ use: 'synced' }))).toMatchObject({ reason: 'full' });
    expect(await Dexie.exists(NAME)).toBe(true);
    expect(await accounts(await start({ use: 'synced' }))).toHaveLength(2);
  });

  it('a key that cannot be read is what sent it there: a new one is made, unless another profile still needs the old', async () => {
    await fallenBack();
    phone.keyFault = 'unreadable';
    phone.files.set('munni_offline_other', { ...phone.files.get(NAME)!, at: 1 });
    expect(await trouble(start({ use: 'synced' }))).toMatchObject({ reason: 'key', readable: true });
    const { secret } = phone;
    // that one runs on a copy of its own: it needs the old key no more than this one does
    localStorage.setItem('munni_store_away:munni_offline_other', '{}');
    expect(await accounts(await start({ use: 'synced' }))).toEqual(['Made on the copy']);
    expect(phone.secret).not.toBe(secret);
  });

  it('a key another profile waits for, and the person goes on: a new one, and the copy moves', async () => {
    await fallenBack();
    phone.keyFault = 'unreadable';
    phone.files.set('munni_offline_other', { ...phone.files.get(NAME)!, at: 1 });
    await rebuildStore(NAME, { use: 'own', newKey: true, now: () => phone.now });
    expect(await accounts(await start())).toEqual(['Made on the copy']);
  });

  it('the encrypted database it left is damaged: what it still gives comes along, and the move goes on', async () => {
    await fallenBack();
    await phone.breakTable(NAME, 'e_category');
    expect(await accounts(await start({ use: 'synced' }))).toEqual(['Made on the copy', 'Never sent from the old one']);
    expect(phone.names().filter((file) => file.endsWith('.new'))).toEqual([]);
  });

  it('a row that does not arrive: the start says so each time, and a rebuild goes on without that row', async () => {
    await fallenBack();
    const copy = new MunniDB(NAME);
    await writer(new DexieBackend(copy)).upsert('account', SPACE, 'a2', account('Will not travel'));
    copy.close();
    const put = SqlStorageBackend.prototype.putMany;
    const refused = vi.spyOn(SqlStorageBackend.prototype, 'putMany').mockImplementation(async function (this: SqlStorageBackend, entity, rows) {
      if (rows.some((row) => row.id === 'a2')) throw new Error('too deep to write');
      return put.call(this, entity, rows);
    });
    expect(await trouble(start())).toMatchObject({ reason: 'unknown', detail: expect.stringContaining('too deep to write') });
    await rebuildStore(NAME, { use: 'own', now: () => phone.now });
    refused.mockRestore();
    expect(await accounts(await start())).toEqual(['Made on the copy', 'Never sent from the old one']);
    expect(phoneStoreNote(NAME)).toMatchObject({ tell: true, repairs: [{ from: 'salvage', gaps: true }] });
  });

  it('a copy the browser opens no more: a rebuild takes what the encrypted database still holds', async () => {
    await fallenBack();
    const open = indexedDB.open.bind(indexedDB);
    const broken = vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
      if (name === NAME) throw new DOMException('Internal error opening backing store', 'UnknownError');
      return open(name, version);
    });
    expect(await trouble(start())).toMatchObject({ reason: 'unknown' });
    await rebuildStore(NAME, { use: 'own', now: () => phone.now });
    broken.mockRestore();
    expect(await accounts(await start())).toEqual(['Never sent from the old one']);
  });

  it('a move that ends the app again and again is asked about as well', async () => {
    await fallenBack();
    localStorage.setItem(`munni_store:${NAME}`, JSON.stringify({ cutShort: 3 }));
    expect(await trouble(start({ use: 'synced' }))).toMatchObject({ reason: 'unknown', detail: 'moving the copy was cut short 3 times' });
    expect(await accounts(await start({ use: 'synced' }))).toHaveLength(2);
  });

  it('an identity erased while its encrypted database was out of reach: nothing of it is read back', async () => {
    await fallenBack();
    localStorage.setItem(`munni_store_away:${NAME}`, JSON.stringify({ since: 1, tries: 0, nextTryAt: 0, wiped: true }));
    expect(await accounts(await start({ use: 'synced' }))).toEqual(['Made on the copy']);
  });

  it('…and one nobody came back to since: its encrypted database goes at the next start, whoever starts', async () => {
    await fallenBack();
    await new MunniDB(NAME).delete();
    localStorage.setItem(`munni_store_away:${NAME}`, JSON.stringify({ since: 1, wiped: true }));
    await start({}, 'munni_offline_p2');
    expect(phone.names(NAME)).toEqual([]);
    expect(localStorage.getItem(`munni_store_away:${NAME}`)).toBeNull();
    expect(await accounts(await start({ use: 'synced' }))).toEqual([]);
  });

  it('the old device-wide switch: every copy under it is the current one, and the switch goes', async () => {
    await fallenBack();
    localStorage.removeItem(`munni_store_away:${NAME}`);
    localStorage.setItem('munni_encrypted_store', '0');
    expect(await accounts(await start({ use: 'synced' }))).toContain('Made on the copy');
    expect(localStorage.getItem('munni_encrypted_store')).toBeNull();
  });

  it('a copy that is no longer there: the encrypted database is simply the one', async () => {
    await fallenBack();
    await new MunniDB(NAME).delete();
    expect(await accounts(await start({ use: 'synced' }))).toEqual(['Never sent from the old one']);
  });
});

describe('an erase on a phone', () => {
  it('takes every file of the identity and no other’s', async () => {
    (await start({}, 'munni_offline_p10')).close();
    await longInUse();
    await ended();
    await destroyStorage(NAME);
    expect(phone.names()).toEqual(expect.arrayContaining(['munni_offline_p10']));
    expect(phone.names(`${NAME}.`).concat(phone.names(NAME).filter((name) => name === NAME))).toEqual([]);
    expect(phoneStoreNote(NAME)).toEqual({});
  });

  it('that leaves a file behind fails out loud: nobody is told their data is gone (#685)', async () => {
    (await start()).close();
    await ended();
    phone.guard.remove = async () => undefined;
    await expect(destroyStorage(NAME)).rejects.toThrow(/survived its erase/);
  });

  it('cut short, it is ended by the next start, whoever starts', async () => {
    await longInUse();
    await ended();
    const remove = phone.guard.remove;
    let left = 1;
    phone.guard.remove = async (file) => {
      if (left-- === 0) throw new Error('the app was closed');
      await remove(file);
    };
    await expect(destroyStorage(NAME)).rejects.toThrow('the app was closed');
    // whatever is cut short, the database is not left behind without its changes
    expect(phone.names()).toContain(NAME);
    phone.guard.remove = remove;
    await start({}, 'munni_offline_p2');
    expect(phone.names(`${NAME}`)).toEqual([]);
    expect(phoneStoreNote(NAME)).toEqual({});
  });

  it('the demo is made anew when it is damaged: there is nothing of anybody in it', async () => {
    await start({ use: 'demo' });
    await ended();
    phone.breakHeader(NAME);
    expect(await accounts(await start({ use: 'demo' }))).toEqual([]);
    expect(phone.names()).toContain(`${NAME}.g1`);
  });
});
