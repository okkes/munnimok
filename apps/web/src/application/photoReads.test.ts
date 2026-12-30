// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import type { ReceiptRow } from '@/db/types';
import { PHOTO_READ_KEPT_MS, READER_AWAY_WAIT_MS, dropPhotoReads, holdPhotoRead, isPending, notePhotoReadLost, openPhotoRead, pendingPhotoReads, resumePhotoReads, settlePhotoRead } from './photoReads';
import type { PhotoAnswer, ResumeEnv } from './photoReads';
import { deleteReceipt, readReceiptFile, writeReceiptPhotos } from './receiptFiles';

const SPACE = 'space-1';
const PICTURES = ['data:image/jpeg;base64,dG9w', 'data:image/jpeg;base64,Ym90dG9t'];
const LINES = [{ name: 'Test Tea', totalCents: 450 }];
type Reading = NonNullable<ReceiptRow['items']>;

let dbName: string;
let phone: Device;
let count = 0;

beforeEach(() => {
  vi.useRealTimers();
  dbName = `photo_reads_${++count}_${crypto.randomUUID()}`;
  phone = newDevice('phone', new DexieBackend(new MunniDB(dbName)));
});

async function keepPhoto(id = 'r1', pictures = PICTURES): Promise<void> {
  await phone.repo.upsert('receipt', SPACE, id, { source: 'photo', date: '2026-12-01', totalCents: null, ...(await writeReceiptPhotos(phone.repo, SPACE, id, pictures)) });
}

/** a reader that lands its lines on the receipt, as the app does */
function reader(device: Device, answers: (images: readonly string[], readId: string) => Promise<PhotoAnswer<Reading>> | PhotoAnswer<Reading>) {
  const ask = vi.fn(async (images: readonly string[], readId: string) => answers(images, readId));
  const land = vi.fn(async (_read: unknown, receipt: ReceiptRow, items: Reading) => {
    await device.repo.upsert('receipt', receipt.spaceId, receipt.id, { items });
  });
  const taken = vi.fn();
  const env: ResumeEnv<Reading> = { store: device.store, repo: device.repo, ask, land, taken };
  return { env, ask, land, taken };
}

const read = (): PhotoAnswer<Reading> => ({ state: 'read', reading: LINES });

describe('a photo read keeps its id until its reading is on the receipt (#866)', () => {
  it('an app closed in the middle of a read asks again under the same id with the same pictures, and the reading lands once', async () => {
    await keepPhoto();
    const asked = await openPhotoRead(phone.store, 'r1', SPACE);

    // the app is opened again: everything it knows is what the device kept
    const restarted = newDevice('phone', new DexieBackend(new MunniDB(dbName)));
    const { env, ask, land, taken } = reader(restarted, read);
    await resumePhotoReads(env);

    expect(ask.mock.calls).toEqual([[PICTURES, asked.id]]);
    expect(land.mock.calls[0][0]).toMatchObject({ receiptId: 'r1', spaceId: SPACE });
    expect((await restarted.store.get('receipt', 'r1'))?.items).toEqual(LINES);
    expect(taken.mock.calls).toEqual([[asked.id]]);
    expect(await pendingPhotoReads(restarted.store)).toEqual({});
    await resumePhotoReads(env);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('the person asking again gets the id of the read without an answer; other pictures, a finished read and a day later are new reads', async () => {
    await keepPhoto();
    const first = await openPhotoRead(phone.store, 'r1', SPACE);
    await notePhotoReadLost(phone.store, first);
    const again = await openPhotoRead(phone.store, 'r1', SPACE);
    expect([again.id, again.at, again.lost]).toEqual([first.id, first.at, undefined]);

    await phone.repo.upsert('receipt', SPACE, 'r1', await writeReceiptPhotos(phone.repo, SPACE, 'r1', ['data:image/jpeg;base64,bmV3'], (n) => `image:new:${n}`));
    await phone.repo.upsert('receipt', SPACE, 'r1', { moreImageIds: null as never });
    const retaken = await openPhotoRead(phone.store, 'r1', SPACE);
    expect(retaken.id).not.toBe(first.id);
    // what the old read still brings no longer counts
    expect([await isPending(phone.store, first), await isPending(phone.store, retaken)]).toEqual([false, true]);

    await settlePhotoRead(phone.store, retaken);
    const third = await openPhotoRead(phone.store, 'r1', SPACE);
    expect(third.id).not.toBe(retaken.id);

    vi.useFakeTimers({ now: third.at + PHOTO_READ_KEPT_MS, toFake: ['Date'] });
    expect(await pendingPhotoReads(phone.store)).toEqual({});
    const { env, ask } = reader(phone, read);
    await resumePhotoReads(env);
    expect(ask).not.toHaveBeenCalled();
    expect((await openPhotoRead(phone.store, 'r1', SPACE)).id).not.toBe(third.id);
  });

  it('a receipt deleted meanwhile drops the reading, before it is asked for and while the reader is at it', async () => {
    await keepPhoto('gone');
    await keepPhoto('going');
    await openPhotoRead(phone.store, 'gone', SPACE);
    await deleteReceipt(phone.repo, { id: 'gone', spaceId: SPACE });
    const going = await openPhotoRead(phone.store, 'going', SPACE);
    const { env, ask, land, taken } = reader(phone, async () => {
      await deleteReceipt(phone.repo, { id: 'going', spaceId: SPACE });
      return read();
    });

    await resumePhotoReads(env);

    expect(ask.mock.calls).toEqual([[PICTURES, going.id]]);
    expect(land).not.toHaveBeenCalled();
    expect(taken).toHaveBeenCalledTimes(2);
    expect(await pendingPhotoReads(phone.store)).toEqual({});
    expect((await phone.store.get('receipt', 'going'))?.deleted).toBe(1);
  });

  it('lines written on the receipt since stay: a late reading never lands over them', async () => {
    await keepPhoto();
    await openPhotoRead(phone.store, 'r1', SPACE);
    const typed = [{ name: 'Typed by hand', totalCents: 100 }];
    await phone.repo.upsert('receipt', SPACE, 'r1', { items: typed });
    const { env, ask, land } = reader(phone, read);

    await resumePhotoReads(env);

    expect([ask.mock.calls.length, land.mock.calls.length]).toEqual([0, 0]);
    expect((await phone.store.get('receipt', 'r1'))?.items).toEqual(typed);
    expect(await pendingPhotoReads(phone.store)).toEqual({});
  });

  it('without an answer the read stays and the others are not tried; a reader with nothing to give is left alone for a while', async () => {
    await keepPhoto('r1');
    await keepPhoto('r2');
    await openPhotoRead(phone.store, 'r1', SPACE);
    await openPhotoRead(phone.store, 'r2', SPACE);
    const offline = reader(phone, () => ({ state: 'lost' }));
    await resumePhotoReads(offline.env);
    expect(offline.ask).toHaveBeenCalledTimes(1);
    expect(Object.values(await pendingPhotoReads(phone.store)).map((one) => one.lost)).toEqual([1, undefined]);

    const away = reader(phone, () => ({ state: 'away' }));
    await resumePhotoReads(away.env);
    await resumePhotoReads(away.env);
    expect(away.ask).toHaveBeenCalledTimes(2);
    expect(away.taken).not.toHaveBeenCalled();

    vi.useFakeTimers({ now: Date.now() + READER_AWAY_WAIT_MS + 1000, toFake: ['Date'] });
    const back = reader(phone, read);
    await resumePhotoReads(back.env);
    expect(back.land).toHaveBeenCalledTimes(2);
  });

  it('two at the same moment are one: a pass leaves a read somebody waits for, and whoever comes second finds it done', async () => {
    await keepPhoto();
    const pending = await openPhotoRead(phone.store, 'r1', SPACE);
    const { env, ask } = reader(phone, read);
    let answer = () => {};
    const seen: string[] = [];
    const person = holdPhotoRead('r1', async () => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      await settlePhotoRead(phone.store, pending);
      seen.push('first');
    });
    const beside = holdPhotoRead('r1', async () => {
      seen.push((await isPending(phone.store, pending)) ? 'asks again' : 'finds it done');
    });
    await resumePhotoReads(env);
    expect(ask).not.toHaveBeenCalled();
    answer();
    await Promise.all([person, beside]);
    expect(seen).toEqual(['first', 'finds it done']);
  });

  it('once the reading is stored and the read cleared away, the kept pictures are there still, on the second device too', async () => {
    await keepPhoto();
    const laptop = newDevice('laptop');
    const log = new OpLog();
    await openPhotoRead(phone.store, 'r1', SPACE);
    await resumePhotoReads(reader(phone, read).env);
    await openPhotoRead(phone.store, 'r1', SPACE);
    await dropPhotoReads(phone.store);
    expect(await pendingPhotoReads(phone.store)).toEqual({});

    await log.sync(phone, laptop);

    // the pending read is this device's own: nothing of it travels
    expect(new Set(log.ops.map((op) => op.entity))).toEqual(new Set(['receipt', 'receiptFile']));
    for (const { store } of [phone, laptop]) {
      const receipt = await store.get('receipt', 'r1');
      expect(receipt?.items).toEqual(LINES);
      expect(await Promise.all([receipt!.imageId!, ...receipt!.moreImageIds!].map((id) => readReceiptFile(store, id)))).toEqual(PICTURES);
    }
  });
});
