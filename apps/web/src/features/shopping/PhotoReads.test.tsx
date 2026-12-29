// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TEST_DB, USER_TEST_SUB, renderAppAsUser } from '@/test/harness';
import type { UserAppOptions } from '@/test/harness';
import { useSession } from '@/app/session';
import { pendingPhotoReads } from '@/application/photoReads';
import { writeReceiptPhotos } from '@/application/receiptFiles';
import { writeReceiptLink } from '@/application/receiptLinks';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { HlcClock } from '@/sync/hlc';
import * as api from '@/lib/api';
import { setReceiptAiChoice } from './receiptAi';

// a photo read whose answer is lost, on a signed-in person's app against the scripted server

const PHOTO = 'data:image/jpeg;base64,ZmFrZQ==';
const LONG = { timeout: 8000 };

async function onDevice<T>(work: (store: DexieBackend, repo: Repo) => Promise<T>): Promise<T> {
  const db = new MunniDB(USER_TEST_DB);
  const store = new DexieBackend(db);
  try {
    return await work(store, new Repo(store, new HlcClock('t'), { trackOutbox: false }));
  } finally {
    db.close();
  }
}

const pendingNow = () => onDevice((store) => pendingPhotoReads(store));
const receiptNow = () => onDevice((store) => store.get('receipt', 'r1'));

/** a photo taken on a payment of another space than the one the app opens in */
const seedPhoto = (spaceId = 's-user') =>
  onDevice(async (_store, repo) => {
    await repo.upsert('account', spaceId, `acc-${spaceId}`, { name: 'Current', type: 'checking', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('transaction', spaceId, 'pay-1', { accountId: `acc-${spaceId}`, date: '2026-12-01', merchant: 'Bank text', amountCents: -450, currency: 'EUR' });
    await repo.upsert('receipt', spaceId, 'r1', { source: 'photo', date: '2026-12-01', merchant: 'Bank text', totalCents: 450, currency: 'EUR', ...(await writeReceiptPhotos(repo, spaceId, 'r1', [PHOTO])) });
    await writeReceiptLink(repo, spaceId, { id: 'r1', spaceId }, 'pay-1', false);
  });

const reading = {
  state: 'ok',
  until: null,
  receipt: {
    merchant: 'Corner Shop',
    date: '2026-11-12',
    currency: 'EUR',
    totalCents: 450,
    reconciled: true,
    catalog: 'c1',
    lines: [{ name: 'Test Tea', quantity: 1, unitCents: 450, totalCents: 450, kind: 'item', result: 'cat', key: 'groceryDairy' }],
  },
};

interface Asked {
  images: string[];
  readId: string;
}

/** the real server's rule: an id it answered is answered the same, and the reader is asked once */
function photoServer() {
  const asked: Asked[] = [];
  const reads = new Set<string>();
  let line: 'cut' | 'hangs' | 'up' = 'up';
  let hangUp = () => {};
  const handlers: NonNullable<UserAppOptions['api']> = {
    'GET /me/spaces': () => ['s-user', 's-other'],
    'POST /receipts/read': (body) => {
      asked.push(body as Asked);
      reads.add((body as Asked).readId);
      if (line === 'cut') throw new TypeError('network connection was lost');
      if (line === 'up') return reading;
      return new Promise((_, reject) => {
        hangUp = () => reject(new TypeError('the page went away'));
      });
    },
  };
  return {
    asked,
    reads,
    handlers,
    /** a page that closes takes its open request with it */
    pageCloses: () => hangUp(),
    set: (now: typeof line) => {
      line = now;
    },
  };
}

const SPACES = [{ id: 's-user', name: 'Personal' }, { id: 's-other', name: 'Other' }];

function open(server: ReturnType<typeof photoServer>, path: string) {
  return renderAppAsUser(path, { spaces: SPACES, api: server.handlers });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  indexedDB.deleteDatabase(USER_TEST_DB);
  vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true, receiptAiCatalog: 'c1' });
  useSession.getState().login({ kind: 'user', sub: USER_TEST_SUB });
  setReceiptAiChoice('yes');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a photo read whose answer is lost (#866)', () => {
  it('says that munni asks again; the person’s own next try goes out under the same id and lands once', async () => {
    await seedPhoto();
    const server = photoServer();
    server.set('cut');
    const { fetchMock } = open(server, '/receipts/r1');
    fireEvent.click(await screen.findByTestId('receipt-ai-read', {}, LONG));
    const note = await screen.findByTestId('receipt-ai-note', {}, LONG);
    expect([note.getAttribute('data-state'), note.textContent]).toEqual([
      'lost',
      'The answer did not arrive. munni asks for it again by itself as soon as there is a connection; the photo is not read twice.',
    ]);

    server.set('up');
    fireEvent.click(screen.getByTestId('receipt-ai-read'));
    await screen.findByText('Test Tea', {}, LONG);
    await waitFor(() => expect(screen.queryByTestId('receipt-ai-note')).toBeNull());
    expect(server.reads.size).toBe(1);
    expect(server.asked.every((one) => one.images.join() === PHOTO)).toBe(true);
    await waitFor(async () => expect(await pendingNow()).toEqual({}));
    // the server hears that it need not keep the reading for the rest of the day
    const [readId] = server.reads;
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith(`/receipts/read/${readId}`) && init?.method === 'DELETE')).toBe(true));
  }, 25_000);

  it('the app closed in the middle of a read: opened again, on another screen and in another space, it asks under the same id and the reading lands on its receipt', async () => {
    await seedPhoto('s-other');
    await onDevice((store) => store.metaPut('activeSpaceId', 's-other'));
    const server = photoServer();
    server.set('hangs');
    open(server, '/receipts/r1');
    fireEvent.click(await screen.findByTestId('receipt-ai-read', {}, LONG));
    await waitFor(() => expect(server.asked).toHaveLength(1));
    const [first] = Object.values(await pendingNow());
    expect(first).toMatchObject({ id: server.asked[0].readId, receiptId: 'r1', spaceId: 's-other' });
    cleanup();
    server.pageCloses();

    await onDevice((store) => store.metaPut('activeSpaceId', 's-user'));
    server.set('up');
    open(server, '/settings');
    await waitFor(async () => expect((await receiptNow())?.items).toEqual([{ name: 'Test Tea', totalCents: 450 }]), LONG);
    await waitFor(async () => expect(await pendingNow()).toEqual({}));
    expect(server.asked.map((one) => one.readId)).toEqual([first.id, first.id]);

    // as if it had been waited for there: the payment keeps its own shop and day, and the picture stays
    const receipt = await receiptNow();
    expect(receipt).toMatchObject({ merchant: 'Bank text', date: '2026-12-01' });
    expect(await onDevice((store) => store.get('receiptFile', receipt!.imageId!))).toMatchObject({ dataUrl: PHOTO, deleted: 0 });
    expect((await onDevice((store) => store.bySpace('receiptLink', 's-other')))[0].picks?.['pay-1']).toEqual([{ line: 0, catId: 'groceryDairy', amountCents: 450 }]);
  }, 25_000);

  it('a no to the reader ends the waiting: nothing more is sent', async () => {
    await seedPhoto();
    const server = photoServer();
    server.set('cut');
    open(server, '/receipts/r1');
    fireEvent.click(await screen.findByTestId('receipt-ai-read', {}, LONG));
    await screen.findByTestId('receipt-ai-note', {}, LONG);
    const sent = server.asked.length;
    cleanup();

    setReceiptAiChoice('no');
    server.set('up');
    open(server, '/settings');
    await waitFor(async () => expect(await pendingNow()).toEqual({}), LONG);
    expect(server.asked).toHaveLength(sent);
    expect((await receiptNow())?.items).toBeUndefined();
  }, 25_000);
});
