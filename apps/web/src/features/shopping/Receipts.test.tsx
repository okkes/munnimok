// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TEST_DB, USER_TEST_SUB, renderApp, renderAppAsUser, renderWithData } from '@/test/harness';
import { useSession } from '@/app/session';
import type { SpaceTx } from '@/db/joined';
import type { LineCat, ReceiptItem, ReceiptLinkRow, ReceiptRow } from '@/db/types';
import type { ReceiptEntry } from '@/application/receiptLinks';
import type { ReceiptOps } from '@/application/receipts';
import { lineMark } from '@/domain/receiptLineCats';
import { LangProvider } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import { dataUrlBytes } from './PdfView';
import { ReceiptBody } from './ReceiptBody';
import { ReceiptFacts } from './ReceiptFacts';
import { ReceiptItems, filedLines, formatQty } from './ReceiptItems';
import { ReceiptList } from './ReceiptList';
import { clampZoom } from './ZoomFrame';

// pdf.js is mocked: happy-dom has no canvas, and the viewer's shape is what is under test
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 2,
      getPage: () =>
        Promise.resolve({
          getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
          render: () => ({ promise: Promise.resolve() }),
        }),
    }),
  }),
}));
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: 'pdf.worker.js' }));

// happy-dom has no canvas — the downscaler is covered by lib/image.test.ts
const FAKE_PHOTO = 'data:image/jpeg;base64,ZmFrZQ==';
vi.mock('@/lib/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/image')>()),
  downscaleImage: vi.fn(async () => FAKE_PHOTO),
}));
// the proposal's yes, counted: the exit animation must not let a second tap write twice
vi.mock('@/application/receiptLinks', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/application/receiptLinks')>();
  return { ...mod, acceptProposal: vi.fn(mod.acceptProposal) };
});
import { acceptProposal, shownReceipt } from '@/application/receiptLinks';
import { RouterProvider } from '@tanstack/react-router';
import { createAppRouter } from '@/app/router';
import { ThemeProvider } from '@/app/theme';
import { clearQueryCache } from '@/db/useQuery';
import { LogtoAppProvider } from '@/features/auth/logto';
import { personHistory } from '@/test/personHistory';

async function openFirstTx(): Promise<string> {
  renderApp('/transactions');
  const row = await waitFor(() => {
    const el = document.querySelector('[data-testid^="tx-row-"]');
    expect(el).toBeTruthy();
    return el!;
  });
  fireEvent.click(row);
  await screen.findByTestId('receipt-empty');
  return row.getAttribute('data-testid')!.slice('tx-row-'.length);
}

/** #542: with receipts to pick from, the camera and the upload wait behind New receipt */
async function openNewReceipt(prefix = 'receipt-pick'): Promise<void> {
  await screen.findByTestId(`${prefix}-sheet`);
  const door = screen.queryByTestId(`${prefix}-new`);
  if (door?.getAttribute('aria-expanded') === 'false') fireEvent.click(door);
}

async function attachPhoto(): Promise<HTMLElement> {
  fireEvent.click(screen.getByTestId('receipt-empty'));
  await openNewReceipt();
  const file = new File(['x'], 'bon.jpg', { type: 'image/jpeg' });
  fireEvent.change(await screen.findByTestId('receipt-file'), { target: { files: [file] } });
  fireEvent.click(await screen.findByTestId('receipt-shots-done'));
  return screen.findByTestId('receipt-card', {}, { timeout: 5000 });
}

async function demoRepo() {
  const { MunniDB } = await import('@/db/schema');
  const { Repo } = await import('@/db/repo');
  const { DexieBackend } = await import('@/db/backend');
  const { HlcClock } = await import('@/sync/hlc');
  const db = new MunniDB('munni_demo');
  return { db, repo: new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false }) };
}

type DemoRepo = Awaited<ReturnType<typeof demoRepo>>['repo'];

/** a shop's receipt where it lives — its connection's own feed — with the demo space reading that feed; answers the feed */
async function seedShopReceipt(repo: DemoRepo, connectionId: string, store: string, receiptId: string, fields: Partial<ReceiptRow>): Promise<string> {
  const { demoReceiptFeedId } = await import('@/application/storeFeed');
  const { storeConnLinkId } = await import('@/domain/feedIds');
  const feed = demoReceiptFeedId(connectionId);
  await repo.upsert('storeConnLink', 'demo_space', storeConnLinkId('demo_space', connectionId), { instanceId: connectionId, store, displayName: store, feedSpaceId: feed });
  await repo.upsert('receipt', feed, receiptId, { source: store, instanceId: connectionId, date: '2026-07-03', totalCents: 0, ...fields });
  return feed;
}

/** what the demo space decided about a receipt; answers the link's id */
async function seedLink(repo: DemoRepo, receiptId: string, feedSpaceId: string, state: Partial<ReceiptLinkRow>): Promise<string> {
  const { receiptLinkId } = await import('@/domain/feedIds');
  const id = receiptLinkId('demo_space', receiptId);
  await repo.upsert('receiptLink', 'demo_space', id, { receiptId, feedSpaceId, auto: 0, ...state });
  return id;
}

describe('Receipts (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    indexedDB.deleteDatabase(USER_TEST_DB);
    // the reader's consent belongs to whoever is signed in: set before the app starts, it is the demo's
    useSession.setState({ identity: { kind: 'demo' } });
  });

  it('#817: back closes the attach sheet on a payment and leaves the payment’s page in place', async () => {
    // the person's back, as a browser's button gives it: not the app's own `back()`
    const { history, personBack } = personHistory(['/transactions']);
    const router = createAppRouter(history);
    localStorage.setItem('munni_lang', 'en');
    clearQueryCache();
    useSession.getState().login({ kind: 'demo' });
    render(
      <LogtoAppProvider>
        <ThemeProvider>
          <LangProvider>
            <RouterProvider router={router} />
          </LangProvider>
        </ThemeProvider>
      </LogtoAppProvider>,
    );
    const row = await waitFor(() => {
      const el = document.querySelector('[data-testid^="tx-row-"]');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(row);
    await screen.findByTestId('receipt-empty');
    const page = router.history.location.href;
    const entry = () => router.history.location.state.__TSR_index;
    const pageEntry = entry();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await screen.findByTestId('receipt-pick-sheet');
    await waitFor(() => expect(entry()).toBe(pageEntry + 1));
    act(() => personBack());
    await waitFor(() => expect(entry()).toBe(pageEntry));
    expect(router.history.location.href).toBe(page);
    expect(screen.getByTestId('receipt-empty')).toBeTruthy();
    // it really closed: opening it again takes a fresh entry
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await waitFor(() => expect(entry()).toBe(pageEntry + 1));
  }, 15_000);

  it('a photo attaches to the transaction and the delete two-tap removes it', async () => {
    await openFirstTx();

    const card = await attachPhoto();
    // #630: the picture is a file of its own, read once the card stands
    expect((await screen.findByTestId('receipt-card-picture')).getAttribute('src')).toBe(FAKE_PHOTO);
    expect(card.textContent).toMatch(/€[0-9]/);
    // the amount it starts with is the payment's, so it says the payment's currency
    const kept = await demoRepo();
    const photos = (await kept.db.receipts.where('spaceId').equals('demo_space').toArray()).filter((r) => r.source === 'photo' && r.deleted === 0);
    expect(photos.map((r) => r.currency)).toEqual(['EUR']);

    fireEvent.click(card);
    fireEvent.click(await screen.findByTestId('receipt-delete'));
    fireEvent.click(screen.getByTestId('receipt-delete'));
    await screen.findByTestId('receipt-empty');
    // the photo was the space's own receipt: it goes with its link
    const { db } = await demoRepo();
    await waitFor(async () => {
      expect((await db.receiptLinks.toArray()).every((l) => l.deleted === 1)).toBe(true);
      expect((await db.receipts.where('spaceId').equals('demo_space').toArray()).every((r) => r.deleted === 1)).toBe(true);
    });
    db.close();
  }, 15_000);

  it('the connections door reaches the hub; the demo shows its connections and cannot connect', async () => {
    await openFirstTx();
    // the rich demo seed is off under vitest (demo-rich.test.ts covers it): the two connections are written here
    const { db, repo } = await demoRepo();
    const { storeConnLinkId } = await import('@/domain/feedIds');
    await repo.upsert('storeConn', 'demo_store_feed', 'demo_conn_ah', { store: 'ah', displayName: 'Albert Heijn', connectedAt: '2026-08-01', status: 'ok' });
    await repo.upsert('storeConn', 'demo_store_feed', 'demo_conn_jumbo', { store: 'jumbo', displayName: 'Jumbo', connectedAt: '2026-09-01', status: 'expired' });
    await repo.upsert('storeConnLink', 'demo_space', storeConnLinkId('demo_space', 'demo_conn_ah'), { instanceId: 'demo_conn_ah', store: 'ah', displayName: 'Albert Heijn', feedSpaceId: 'demo_store_feed:demo_conn_ah' });
    await repo.store.connectorConnPut({ id: 'demo_conn_ah', provider: 'ah', bundle: 'sb_v1.demo', state: 'active', refreshedAt: '2026-09-29T08:00:00Z', lastSyncAt: '2026-09-29T08:00:00Z' });
    await repo.store.connectorConnPut({ id: 'demo_conn_jumbo', provider: 'jumbo', state: 'needs_reauth', refreshedAt: '2026-09-27T08:00:00Z' });
    db.close();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    fireEvent.click(await screen.findByTestId('receipt-connections'));
    await screen.findByTestId('screen-connections');
    expect(screen.getByTestId('conn-privacy')).toBeTruthy();
    const ah = await screen.findByTestId('conn-card-demo_conn_ah');
    expect(ah.textContent).toContain('Albert Heijn');
    expect((await screen.findByTestId('conn-state-demo_conn_ah')).textContent).toMatch(/Synced/);
    expect((await screen.findByTestId('conn-state-demo_conn_jumbo')).textContent).toMatch(/Reconnect needed/);
    await waitFor(() => expect(screen.getByTestId('conn-usedin-demo_conn_ah').textContent).toContain('Demo'));
    expect(screen.getByTestId('conn-signin-note')).toBeTruthy();
    expect(screen.queryByTestId('conn-add-open')).toBeNull();
    expect(screen.queryByTestId('conn-sync-demo_conn_ah')).toBeNull();
    expect(screen.getByTestId('conn-photo-note')).toBeTruthy();
  }, 15_000);

  it('opened from its own transaction, the receipt screen hides the linked-tx block', async () => {
    await openFirstTx();
    const card = await attachPhoto();

    fireEvent.click(card);
    await screen.findByTestId('screen-receipt');
    await screen.findByTestId('receipt-view-total');
    // once transactions resolve the sheet knows the receipt IS linked:
    // no link button — and no block pointing back at this very tx
    await waitFor(() => expect(screen.queryByTestId('receipt-link-tx')).toBeNull());
    expect(screen.queryByTestId('receipt-linked-tx')).toBeNull();
  }, 15_000);

  it('where the environment has a vision model read receipts (#567), a photo’s screen offers that reading: the lines land on the receipt and can be read again', async () => {
    const api = await import('@/lib/api');
    const receiptAi = await import('./receiptAi');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue({
      state: 'ok',
      until: null,
      receipt: {
        merchant: 'Albert Heijn',
        date: '2026-11-12',
        currency: 'EUR',
        totalCents: 328,
        reconciled: true,
        lines: [
          { name: 'Halfvolle melk', quantity: 1, unitCents: 129, totalCents: 129, kind: 'item', result: 'cat', key: 'groceries' },
          { name: 'Volkoren brood', quantity: 1, unitCents: 199, totalCents: 199, kind: 'item', result: 'none', key: null },
        ],
      },
    });
    try {
      await openFirstTx();
      fireEvent.click(await attachPhoto());
      await screen.findByTestId('screen-receipt');
      const door = await screen.findByTestId('receipt-ai-read');
      expect(door.textContent).toBe('Read this receipt');
      expect(screen.queryByTestId('receipt-read-items')).toBeNull();

      fireEvent.click(door);
      fireEvent.click(await screen.findByTestId('receipt-ai-yes'));
      await screen.findByText('Halfvolle melk');
      expect(screen.getByText('Volkoren brood')).toBeTruthy();
      expect(screen.getByTestId('receipt-item-cat-0').textContent).toBe('Groceries');
      expect(read.mock.calls[0][0]).toEqual([FAKE_PHOTO]);
      await waitFor(() => expect(screen.getByTestId('receipt-ai-read').textContent).toBe('Read again'));
      // the answers ride the same write as their lines, kept apart from them
      const { db, repo } = await demoRepo();
      const [kept] = (await repo.store.bySpace('receipt', 'demo_space')).filter((row) => row.items?.length);
      expect(kept.items).toEqual([
        { name: 'Halfvolle melk', totalCents: 129 },
        { name: 'Volkoren brood', totalCents: 199 },
      ]);
      expect(kept.lineCats?.['0']).toMatchObject({ s: 'cat', k: 'groceries' });
      expect(kept.lineCats?.['1']).toMatchObject({ s: 'none' });
      expect(kept.fieldVersions.lineCats).toBe(kept.fieldVersions.items);
      db.close();
    } finally {
      caps.mockRestore();
      read.mockRestore();
    }
  }, 15_000);

  it('#648: a photo taken on a transaction is read where it was taken — by the card’s own door, or without one when the standing order is on', async () => {
    const api = await import('@/lib/api');
    const receiptAi = await import('./receiptAi');
    const { downscaleImage } = await import('@/lib/image');
    const stored = (name: string) => `data:image/jpeg;base64,${btoa(name)}`;
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue({
      state: 'ok',
      until: null,
      receipt: {
        merchant: 'Albert Heijn',
        date: '2026-11-12',
        currency: 'EUR',
        totalCents: 328,
        reconciled: true,
        lines: [
          { name: 'Halfvolle melk', quantity: 1, unitCents: 129, totalCents: 129, kind: 'item', result: 'cat', key: 'groceries' },
          { name: 'Volkoren brood', quantity: 1, unitCents: 199, totalCents: 199, kind: 'item', result: 'none', key: null },
        ],
      },
    });
    receiptAi.setReceiptAiChoice('yes');
    try {
      await openFirstTx();
      await attachPhoto();
      const door = await screen.findByTestId('receipt-card-ai-read');
      expect(door.textContent).toBe('Read this receipt');
      expect(read).not.toHaveBeenCalled();
      fireEvent.click(door);
      const lines = await screen.findByTestId('receipt-card-items', {}, { timeout: 5000 });
      expect(lines.textContent).toContain('Halfvolle melk');
      expect(screen.getByTestId('receipt-card-item-cat-0').textContent).toBe('Groceries');
      await waitFor(() => expect(screen.getByTestId('receipt-card-ai-read').textContent).toBe('Read again'));
      expect(read).toHaveBeenCalledTimes(1);

      receiptAi.setReceiptAutoRead(true);
      fireEvent.click(screen.getByTestId('receipt-change'));
      await openNewReceipt();
      // #722: a long receipt in two parts, read once with both — other pictures than the first (#726: the same is kept once)
      vi.mocked(downscaleImage).mockImplementation(async (file) => stored((file as File).name));
      const file = new File(['y'], 'bon2.jpg', { type: 'image/jpeg' });
      fireEvent.change(await screen.findByTestId('receipt-upload-file'), { target: { files: [file, new File(['z'], 'bon3.jpg', { type: 'image/jpeg' })] } });
      await screen.findByTestId('receipt-shot-1');
      expect(screen.getByTestId('receipt-shots-done').textContent).toBe('Read receipt');
      fireEvent.click(screen.getByTestId('receipt-shots-done'));
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2), { timeout: 5000 });
      expect(read.mock.calls[1][0]).toEqual([stored('bon2.jpg'), stored('bon3.jpg')]);
      expect((await screen.findByTestId('receipt-card-pictures')).textContent).toBe('2');
    } finally {
      vi.mocked(downscaleImage).mockImplementation(async () => FAKE_PHOTO);
      caps.mockRestore();
      read.mockRestore();
    }
  }, 20_000);

  it('#648: a photo read on a payment the person verified leaves its category alone; the lines stand in the transaction with “Categorise by receipt” under them', async () => {
    const api = await import('@/lib/api');
    const receiptAi = await import('./receiptAi');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue({
      state: 'ok',
      until: null,
      receipt: {
        merchant: 'Albert Heijn',
        date: '2026-11-12',
        currency: 'EUR',
        totalCents: 2310,
        reconciled: true,
        lines: [
          { name: 'Halfvolle melk', quantity: 1, unitCents: 1000, totalCents: 1000, kind: 'item', result: 'none', key: null },
          { name: 'Chocolade', quantity: 1, unitCents: 800, totalCents: 800, kind: 'item', result: 'cat', key: 'sweets' },
          { name: 'Brood', quantity: 1, unitCents: 760, totalCents: 760, kind: 'item', result: 'none', key: null },
          { name: 'Bonus', quantity: 1, unitCents: 250, totalCents: -250, kind: 'discount', result: 'na', key: null },
        ],
      },
    });
    receiptAi.setReceiptAiChoice('yes');
    try {
      renderApp('/transactions/dm101');
      await screen.findByTestId('receipt-empty');
      fireEvent.click(await attachPhoto());
      await screen.findByTestId('screen-receipt');
      fireEvent.click(await screen.findByTestId('receipt-ai-read'));
      await screen.findByText('Chocolade');

      const { db, repo } = await demoRepo();
      await waitFor(async () => {
        const link = (await repo.store.bySpace('receiptLink', 'demo_space')).find((l) => l.txId === 'dm101' && l.deleted === 0);
        expect(link?.picks ?? {}).toEqual({});
        const receipt = await repo.store.get('receipt', link?.receiptId ?? '');
        expect(receipt).toMatchObject({ spaceId: 'demo_space', totalCents: 2310 });
      });
      const before = await repo.store.get('transaction', 'dm101');
      expect(before?.cats ?? []).toEqual([]);
      db.close();

      cleanup();
      renderApp('/transactions/dm101');
      const lines = await screen.findByTestId('receipt-card-items', {}, { timeout: 5000 });
      expect(lines.textContent).toContain('Chocolade');
      expect(screen.getByTestId('receipt-card-item-cat-1').textContent).toBe('Eating out › Treats');
      fireEvent.click(screen.getByTestId('receipt-categorise'));
      // #768: the suggestion stands on its line already
      expect((await screen.findByTestId('receiptcats-cat-1')).textContent).toBe('Eating out › Treats');
      fireEvent.click(screen.getByTestId('receiptcats-apply'));
      const after = await demoRepo();
      await waitFor(async () => {
        const tx = await after.repo.store.get('transaction', 'dm101');
        // #718: the one filed line is eating out, so the rest joins that main's Other
        expect(tx?.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
          { catId: 'sweets', amountCents: 722 },
          { catId: 'consumptionOther', amountCents: 1588 },
        ]);
      });
      after.db.close();
    } finally {
      caps.mockRestore();
      read.mockRestore();
    }
  }, 20_000);

  it('a payment is categorised by its receipt’s lines (#567): a ticked line takes a category and its paid share, the rest joins the Other of the lines’ main (#718), and the sheet reopens on it', async () => {
    renderApp('/transactions/dm101');
    await screen.findByTestId('receipt-empty');
    await attachPhoto();
    expect(screen.queryByTestId('receipt-categorise')).toBeNull();

    // the lines a reader would hand back: 25.60 printed, 2.50 off, 23.10 paid — the payment's own amount
    const { db, repo } = await demoRepo();
    const link = (await repo.store.bySpace('receiptLink', 'demo_space')).find((l) => l.txId === 'dm101' && l.deleted === 0)!;
    await repo.upsert('receipt', 'demo_space', link.receiptId, {
      totalCents: 2310,
      items: [
        { name: 'Halfvolle melk', totalCents: 1000 },
        { name: 'Chocolade', totalCents: 800 },
        { name: 'Brood', totalCents: 760 },
        { name: 'Bonus', totalCents: -250, kind: 'discount' },
      ],
    });

    const door = await screen.findByTestId('receipt-categorise');
    expect(door.textContent).toBe('Categorise by receipt');
    fireEvent.click(door);
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.getByTestId('receiptcats-left').textContent).toContain('23.10');
    fireEvent.click(screen.getByTestId('receiptcats-tick-1'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(await screen.findByTestId('catpicker-sweets'));
    expect((await screen.findByTestId('receiptcats-cat-1')).textContent).toBe('Eating out › Treats');
    expect(screen.getByTestId('receiptcats-left').textContent).toContain('15.88');
    // #718: the rest joins Eating out › Other, whatever the payment was filed under before; it reads as its main (#711)
    expect(screen.getByTestId('receiptcats-rest').textContent).toContain('Eating out');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));

    await waitFor(() => expect(screen.getByTestId('tx-detail-categories').textContent).toMatch(/Treats.*7\.22/));
    expect(screen.getByTestId('tx-detail-categories').textContent).toMatch(/Eating out.*15\.88/);
    await waitFor(async () => {
      const stored = await repo.store.get('receiptLink', link.id);
      expect(stored?.picks).toEqual({ dm101: [{ line: 1, catId: 'sweets', amountCents: 722 }] });
    });
    // #648: the photo is kept unless the person chose otherwise — using its lines leaves it alone
    expect((await repo.store.get('receipt', link.receiptId))?.imageId).toBeTruthy();

    // the shop's next receipt with that product: the space's own word stands before the reader's, which is kept as said
    const { writeReceiptLink } = await import('@/application/receiptLinks');
    const shop = (await repo.store.get('receipt', link.receiptId))?.merchant;
    const items = [{ name: 'CHOCOLADE', totalCents: 500 }];
    const lineCats = { '0': { of: lineMark(items[0]), s: 'cat' as const, k: 'groceries', v: 'c1' } };
    await repo.upsert('receipt', 'demo_space', 'r-next', { source: 'photo', date: '2026-11-13', totalCents: 500, merchant: shop, items, lineCats });
    await writeReceiptLink(repo, 'demo_space', { id: 'r-next', spaceId: 'demo_space' }, 'dm102', false);
    db.close();

    // opened again later, the sheet starts from what was kept
    cleanup();
    renderApp('/transactions/dm101');
    fireEvent.click(await screen.findByTestId('receipt-categorise', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('receiptcats-cat-1')).textContent).toBe('Eating out › Treats');
    expect(screen.getByTestId('receiptcats-placed').textContent).toContain('7.22');

    cleanup();
    renderApp('/transactions/dm102');
    await waitFor(() => expect(screen.getByTestId('receipt-card-item-cat-0').textContent).toBe('Eating out › Treats'), { timeout: 5000 });
    const after = await demoRepo();
    expect((await after.repo.store.get('receipt', 'r-next'))?.lineCats).toEqual(lineCats);
    after.db.close();
  }, 25_000);

  it('a scan made on no payment is kept in the space’s currency, so its figures name one from the start', async () => {
    renderApp('/home');
    const fab = await screen.findByTestId('home-fab');
    const { db, repo } = await demoRepo();
    await repo.upsert('space', 'demo_space', 'demo_space', { currency: 'CHF' });
    db.close();
    fireEvent.click(fab);
    fireEvent.click(await screen.findByTestId('home-quick-receipt'));
    fireEvent.change(await screen.findByTestId('receipt-quick-file'), { target: { files: [new File(['x'], 'bon.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(await screen.findByTestId('receipt-quick-shots-done'));
    await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
    const { DEMO_SCANS_FEED_ID } = await import('@/application/storeFeed');
    const again = await demoRepo();
    await waitFor(async () => {
      const scans = (await again.repo.store.bySpace('receipt', DEMO_SCANS_FEED_ID)).filter((r) => r.deleted === 0);
      expect(scans.map((r) => r.currency)).toEqual(['CHF']);
    }, { timeout: 5000 });
    again.db.close();
  }, 20_000);

  it('a receipt kept from Home before its transaction exists (#567): its facts are typed on its own screen, and the payment it fits is asked about it', async () => {
    renderApp('/home');
    fireEvent.click(await screen.findByTestId('home-fab'));
    fireEvent.click(await screen.findByTestId('home-quick-receipt'));
    await screen.findByTestId('receipt-quick-sheet');
    fireEvent.change(await screen.findByTestId('receipt-quick-file'), { target: { files: [new File(['x'], 'bon.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(await screen.findByTestId('receipt-quick-shots-done'));

    // its screen opens at once: no amount yet, so nothing to recognise a payment by
    await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
    await screen.findByTestId('receipt-facts');
    expect(screen.queryByTestId('receipt-waiting')).toBeNull();
    expect((screen.getByTestId('receipt-facts-save') as HTMLButtonElement).disabled).toBe(true);

    // the demo's Albert Heijn payment of 23.10 was yesterday — and is reviewed, so the fit asks instead of attaching
    fireEvent.change(screen.getByTestId('receipt-facts-shop'), { target: { value: 'Albert Heijn' } });
    fireEvent.change(screen.getByTestId('receipt-facts-amount'), { target: { value: '23,10' } });
    fireEvent.click(screen.getByTestId('receipt-facts-save'));

    const { db, repo } = await demoRepo();
    const { DEMO_SCANS_FEED_ID } = await import('@/application/storeFeed');
    await waitFor(async () => {
      const proposal = (await repo.store.bySpace('receiptLink', 'demo_space')).find((l) => l.proposedTxId === 'dm101' && l.deleted === 0);
      expect(proposal?.feedSpaceId).toBe(DEMO_SCANS_FEED_ID);
      const scan = await repo.store.get('receipt', proposal?.receiptId ?? '');
      expect(scan).toMatchObject({ spaceId: DEMO_SCANS_FEED_ID, source: 'photo', totalCents: 2310, merchant: 'Albert Heijn' });
      expect((await repo.store.get('receiptFile', scan?.imageId ?? ''))?.dataUrl).toBe(FAKE_PHOTO);
    }, { timeout: 5000 });
    db.close();

    cleanup();
    renderApp('/transactions/dm101');
    fireEvent.click(await screen.findByTestId('receipt-proposal-accept'));
    const card = await screen.findByTestId('receipt-card');
    expect(card.textContent).toContain('23.10');
  }, 25_000);

  it('the receipts browser lists receipts and opens the full view', async () => {
    await openFirstTx();
    await attachPhoto();

    cleanup();
    renderApp('/receipts');
    await screen.findByTestId('screen-receipts');
    const row = await waitFor(
      () => {
        const el = document.querySelector('[data-testid^="receipt-row-"][data-testid*="-"]');
        expect(el).toBeTruthy();
        return el!;
      },
      { timeout: 5000 },
    );
    expect(row.textContent).toMatch(/€[0-9]/);
    fireEvent.click(row);
    await screen.findByTestId('screen-receipt');
    expect((await screen.findByTestId('receipt-view-total')).textContent).toMatch(/€[0-9]/);
    expect(screen.getByTestId('receipt-head')).toBeTruthy();
    fireEvent.click(screen.getByTestId('receipt-back'));
  }, 15_000);

  it('settings reaches receipts; the connections door reaches the hub', async () => {
    renderApp('/settings');
    await screen.findByTestId('screen-settings');
    fireEvent.click(await screen.findByTestId('settings-receipts-row'));
    await screen.findByTestId('screen-receipts');
    fireEvent.click(screen.getByTestId('receipts-connections'));
    expect(await screen.findByTestId('screen-connections')).toBeTruthy();
  }, 15_000);

  it('#648: the receipts browser lists by day, filters by shop or scanned, and searches names and amounts', async () => {
    await openFirstTx();
    await attachPhoto();

    const { db, repo } = await demoRepo();
    const JUMBO = 'rcp2:jumbo:demo_conn_jumbo:x1';
    await seedShopReceipt(repo, 'demo_conn_jumbo', 'jumbo', JUMBO, { date: '2026-07-01', totalCents: 2199, merchant: 'Jumbo', items: [{ name: 'HALFVOLLE MELK', totalCents: 258 }] });
    db.close();
    cleanup();

    renderApp('/receipts');
    await screen.findByTestId('screen-receipts');
    const jumbo = `receipt-row-${JUMBO}`;
    const rows = () => [...document.querySelectorAll('[data-testid^="receipt-row-"]')].map((row) => row.getAttribute('data-testid'));
    const day = await screen.findByTestId('receipts-day-2026-07-01');
    expect(day.textContent).toMatch(/Jul/);
    expect(day.querySelector(`[data-testid="${jumbo}"]`)).toBeTruthy();
    const everything = rows().length;
    expect(everything).toBeGreaterThan(1);
    // where each lives: the shop's in a feed the space reads, the photo in the space itself
    expect(screen.getByTestId(`receipt-scope-${JUMBO}`).dataset.scope).toBe('global');
    expect([...document.querySelectorAll('[data-scope="space"]')]).toHaveLength(everything - 1);
    // a mark is an icon: its words are still there to be read out, and the name beside it keeps the row's width
    const shared = screen.getByTestId(`receipt-scope-${JUMBO}`);
    expect(shared.querySelector('.mdi-earth')).toBeTruthy();
    expect(shared.title).toBe('Global');
    expect(shared.querySelector('.sr-only')?.textContent).toBe('Global');
    const open = screen.getByTestId(`receipt-unmatched-${JUMBO}`);
    expect(open.querySelector('.mdi-link-off')).toBeTruthy();
    expect(open.querySelector('.sr-only')?.textContent).toBe('Unmatched');
    expect(document.querySelector('[data-scope="space"] .mdi-account-group-outline')).toBeTruthy();
    // the filter for what is not linked wears the same icon beside its words
    expect(screen.getByTestId('receipts-filter-unlinked').querySelector('.mdi-link-off')).toBeTruthy();

    fireEvent.click(screen.getByTestId('receipts-filter-scanned'));
    await waitFor(() => expect(screen.queryByTestId(jumbo)).toBeNull());
    expect(rows().length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('receipts-filter-jumbo'));
    await waitFor(() => expect(screen.getByTestId(jumbo)).toBeTruthy());
    fireEvent.click(screen.getByTestId('receipts-filter-jumbo'));
    await waitFor(() => expect(rows()).toHaveLength(everything));

    fireEvent.change(screen.getByTestId('receipts-search'), { target: { value: 'melk' } });
    await waitFor(() => expect(rows().length).toBeLessThan(everything));
    expect(screen.getByTestId(jumbo)).toBeTruthy();
    fireEvent.change(screen.getByTestId('receipts-search'), { target: { value: '21,99' } });
    await waitFor(() => expect(rows()).toEqual([jumbo]));
    fireEvent.change(screen.getByTestId('receipts-search'), { target: { value: 'nothing reads like this' } });
    expect(await screen.findByTestId('receipts-none-found')).toBeTruthy();

    fireEvent.change(screen.getByTestId('receipts-search'), { target: { value: '' } });
    fireEvent.click(await screen.findByTestId('receipts-filter-unlinked'));
    await waitFor(() => expect(rows().length).toBeLessThan(everything));
    expect(screen.getByTestId(jumbo)).toBeTruthy();
  }, 20_000);

  it('a fetched receipt carries its invoice, opened in place (#367)', async () => {
    renderApp('/receipts');
    await screen.findByTestId('screen-receipts');
    const { db, repo } = await demoRepo();
    const INVOICED = 'rcp2:bol:demo_conn_bol:o-1';
    const { demoReceiptFeedId } = await import('@/application/storeFeed');
    await repo.upsert('receiptFile', demoReceiptFeedId('demo_conn_bol'), 'rfile-bol-inv', { ownerId: INVOICED, dataUrl: 'data:application/pdf;base64,JVBERi0=' });
    await seedShopReceipt(repo, 'demo_conn_bol', 'bol', INVOICED, {
      date: '2026-07-02',
      totalCents: 4999,
      merchant: 'bol',
      documents: [
        { kind: 'invoice', mime: 'application/pdf', filename: 'factuur-1.pdf', fileId: 'rfile-bol-inv' },
        { kind: 'invoice', mime: 'application/pdf', filename: 'creditnota.pdf', fileId: 'rfile-not-here-yet' },
      ],
    });
    db.close();
    const row = await screen.findByTestId(`receipt-row-${INVOICED}`, {}, { timeout: 5000 });
    const invoice = within(row).getByTestId(`receipt-invoice-${INVOICED}`);
    expect(invoice.querySelector('.mdi-file-pdf-box')).toBeTruthy();
    expect(invoice.title).toBe('Invoice');
    fireEvent.click(row);
    await screen.findByTestId('receipt-documents');
    fireEvent.click(screen.getByTestId('receipt-document-0'));
    await screen.findByTestId('receipt-invoice-view');
    expect((screen.getByTestId('receipt-invoice-download') as HTMLAnchorElement).getAttribute('download')).toBe('factuur-1.pdf');
    await screen.findByTestId('receipt-pdf-page-2');
    expect(screen.getByTestId('receipt-invoice-view').closest('[data-full]')).toBeTruthy();
    expect(screen.getByTestId('receipt-pdf-zoom').textContent).toBe('100%');
    expect((screen.getByTestId('receipt-pdf-zoom-out') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('receipt-pdf-zoom-in'));
    expect(screen.getByTestId('receipt-pdf-zoom').textContent).toBe('125%');
    expect((screen.getByTestId('receipt-pdf-zoom-out') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('receipt-pdf-zoom-fit'));
    expect(screen.getByTestId('receipt-pdf-zoom').textContent).toBe('100%');

    // #630: an invoice whose file has not reached this device says so instead of an empty sheet
    fireEvent.click(screen.getByTestId('receipt-document-1'));
    expect((await screen.findByTestId('receipt-invoice-missing')).textContent).toMatch(/not on this device yet/);
    expect(screen.queryByTestId('receipt-invoice-view')).toBeNull();
  }, 15_000);

  it('the receipt’s picture zooms (#568): buttons, a double tap in and back out, ctrl/⌘ + wheel, a two-finger pinch, a mouse drag', async () => {
    await openFirstTx();
    fireEvent.click(await attachPhoto());
    fireEvent.click(await screen.findByTestId('receipt-picture'));
    await screen.findByTestId('receipt-picture-view');
    const zoom = () => screen.getByTestId('receipt-picture-zoom-zoom').textContent;
    const frame = screen.getByTestId('receipt-picture-zoom-frame');
    expect((screen.getByTestId('receipt-picture-zoom-img') as HTMLImageElement).getAttribute('src')).toBe(FAKE_PHOTO);
    expect(zoom()).toBe('100%');
    fireEvent.click(screen.getByTestId('receipt-picture-zoom-zoom-in'));
    expect(zoom()).toBe('125%');
    const tap = () => {
      fireEvent.pointerDown(frame, { pointerId: 1, clientX: 60, clientY: 80 });
      fireEvent.pointerUp(frame, { pointerId: 1, clientX: 60, clientY: 80 });
    };
    tap();
    tap();
    expect(zoom()).toBe('100%');
    tap();
    tap();
    expect(zoom()).toBe('250%');
    const wheel = new WheelEvent('wheel', { deltaY: -100, cancelable: true, bubbles: true });
    Object.defineProperty(wheel, 'ctrlKey', { value: true }); // happy-dom's WheelEvent drops the modifiers
    fireEvent(frame, wheel);
    await waitFor(() => expect(zoom()).toBe('275%'));
    fireEvent.click(screen.getByTestId('receipt-picture-zoom-zoom-fit'));
    fireEvent.pointerDown(frame, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(frame, { pointerId: 2, clientX: 200, clientY: 100 });
    fireEvent.pointerMove(frame, { pointerId: 2, clientX: 300, clientY: 100 });
    await waitFor(() => expect(screen.getByTestId('receipt-picture-zoom-content').style.transform).toBe('scale(2)'));
    fireEvent.pointerUp(frame, { pointerId: 2, clientX: 300, clientY: 100 });
    fireEvent.pointerUp(frame, { pointerId: 1, clientX: 100, clientY: 100 });
    await waitFor(() => expect(zoom()).toBe('200%'));
    expect(screen.getByTestId('receipt-picture-zoom-content').style.transform).toBe('');
    fireEvent.pointerDown(frame, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 150, clientY: 150 });
    fireEvent.pointerMove(frame, { pointerId: 3, pointerType: 'mouse', clientX: 110, clientY: 120 });
    expect(frame.dataset.dragging).toBe('1');
    fireEvent.pointerUp(frame, { pointerId: 3, pointerType: 'mouse', clientX: 110, clientY: 120 });
    expect(frame.dataset.dragging).toBeUndefined();
    expect(zoom()).toBe('200%');
  }, 20_000);

  it('the sheet’s own capture (#496, #542): a phone takes a photo or uploads one, a desktop uploads; an upload attaches it', async () => {
    const real = window.matchMedia.bind(window);
    const coarse = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query: string) => (query === '(pointer: coarse)' ? Object.defineProperty(real(query), 'matches', { value: true }) : real(query)));
    await openFirstTx();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    expect(await screen.findByTestId('receipt-take-photo')).toBeTruthy();
    expect(screen.getByTestId('receipt-upload')).toBeTruthy();
    expect(screen.queryByTestId('receipt-webcam')).toBeNull();
    coarse.mockRestore();

    cleanup();
    await openFirstTx();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await screen.findByTestId('receipt-upload');
    expect(screen.queryByTestId('receipt-take-photo')).toBeNull();
    const file = new File(['x'], 'bon.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByTestId('receipt-upload-file'), { target: { files: [file] } });
    fireEvent.click(await screen.findByTestId('receipt-shots-done'));
    await screen.findByTestId('receipt-card', {}, { timeout: 5000 });
    expect((await screen.findByTestId('receipt-card-picture')).getAttribute('src')).toBe(FAKE_PHOTO);
  }, 20_000);

  it('in the native shell the rungs ride the Camera plugin (#496): Take photo opens the camera, Upload the photo library', async () => {
    const { LangProvider } = await import('@/i18n');
    const { ReceiptCaptureRungs } = await import('./ReceiptCapture');
    const getPhoto = vi.fn(() => Promise.resolve({ base64String: btoa('img'), format: 'jpeg' }));
    const shell = globalThis as { Capacitor?: unknown };
    shell.Capacitor = { isNativePlatform: () => true, Plugins: { Camera: { getPhoto } } };
    try {
      const onFile = vi.fn();
      render(
        <LangProvider>
          <ReceiptCaptureRungs testIdPrefix="native" busy={false} onFile={onFile} />
        </LangProvider>,
      );
      fireEvent.click(screen.getByTestId('native-take-photo'));
      await waitFor(() => expect(onFile).toHaveBeenCalledTimes(1));
      expect(getPhoto).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'CAMERA' }));
      fireEvent.click(screen.getByTestId('native-upload'));
      await waitFor(() => expect(onFile).toHaveBeenCalledTimes(2));
      expect(getPhoto).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'PHOTOS' }));
      expect((onFile.mock.calls[1][0] as File).type).toBe('image/jpeg');
      expect(screen.queryByTestId('native-webcam')).toBeNull();
    } finally {
      delete shell.Capacitor;
    }
  });

  it('the review card takes pictures too (#542, #722): its receipt row is always there, the pictures kept attach at once and the row names and shows it', async () => {
    await openFirstTx();
    const { db, repo } = await demoRepo();
    await repo.upsert('transaction', 'demo_space', 'rv-photo', { accountId: 'demo_main', date: '2020-01-02', amountCents: -1234, currency: 'EUR', merchant: 'Corner Bakery', catId: 'groceries', needsReview: 1 });
    db.close();
    cleanup();
    renderApp('/review');
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('Corner Bakery'), { timeout: 5000 });
    expect(screen.queryByTestId('review-receipt-look')).toBeNull();
    const part = (name: string) => new File([name], `${name}.jpg`, { type: 'image/jpeg' });

    // pictures not kept go with the sheet; the card stays as it was
    fireEvent.click(screen.getByTestId('review-receipt-row'));
    await screen.findByTestId('review-receipt-sheet');
    fireEvent.change(screen.getByTestId('review-receipt-upload-file'), { target: { files: [part('stray')] } });
    await screen.findByTestId('review-receipt-shot-0');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('review-receipt-shot-0')).toBeNull());
    expect(screen.getByTestId('review-card').textContent).toContain('Corner Bakery');
    expect(screen.queryByTestId('review-receipt-look')).toBeNull();

    fireEvent.click(screen.getByTestId('review-receipt-row'));
    fireEvent.change(screen.getByTestId('review-receipt-upload-file'), { target: { files: [part('top'), part('bottom')] } });
    await screen.findByTestId('review-receipt-shot-1');
    const done = screen.getByTestId('review-receipt-shots-done');
    expect(done.textContent).toBe('Keep receipt');
    fireEvent.click(done);
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Corner Bakery'), { timeout: 5000 });
    // #786: the row with a receipt on it shows that receipt, with the way to another one
    fireEvent.click(screen.getByTestId('review-receipt-row'));
    expect(await screen.findByTestId('review-receipt-look-change')).toBeTruthy();
    const { db: check } = await demoRepo();
    await waitFor(async () => {
      const link = (await check.receiptLinks.toArray()).find((l) => l.txId === 'rv-photo');
      const receipt = await check.receipts.get(link?.receiptId ?? '');
      expect(receipt).toMatchObject({ source: 'photo', spaceId: 'demo_space' });
      expect(receipt?.moreImageIds).toHaveLength(1);
    }, { timeout: 5000 });
    check.close();
  }, 25_000);

  it('a bulk recategorize walks the siblings’ receipts in turn (#495): a fit attached from its look, a proposal answered yes, one skipped — then the walk is done', async () => {
    await openFirstTx();
    // no app, no pass while the rows are set up
    cleanup();
    await (globalThis as { __munniSuggestPass?: Promise<unknown> }).__munniSuggestPass;
    const { db, repo } = await demoRepo();
    const FIT_B = 'rcp2:ah:demo_conn_ah:wb';
    const ASKED_C = 'rcp2:ah:demo_conn_ah:wc';
    const FIT_D = 'rcp2:ah:demo_conn_ah:wd';
    let feed = '';
    await repo.upsert('transaction', 'demo_space', 'walk-a', { accountId: 'demo_main', date: '2026-03-02', amountCents: -1250, currency: 'EUR', merchant: 'AH Walkshop', catId: 'groceries', needsReview: 1 });
    const siblings = [['walk-b', 2380, FIT_B], ['walk-c', 3100, ASKED_C], ['walk-d', 4410, FIT_D]] as const;
    for (const [id, cents, receiptId] of siblings) {
      await repo.upsert('transaction', 'demo_space', id, { accountId: 'demo_main', date: '2026-03-09', amountCents: -cents, currency: 'EUR', merchant: 'AH Walkshop', catId: 'groceries', needsReview: 0 });
      feed = await seedShopReceipt(repo, 'demo_conn_ah', 'ah', receiptId, { date: '2026-03-09', totalCents: cents, merchant: 'Albert Heijn' });
    }
    // reviewed before their receipts came: a waiting transaction would have taken its own, so only these are asked about
    // munni asks about another receipt for the first one than the one that fits it: the person picks the fit instead
    const ASKED_B = 'rcp2:ah:demo_conn_ah:wb2';
    await seedShopReceipt(repo, 'demo_conn_ah', 'ah', ASKED_B, { date: '2026-03-09', totalCents: 2400, merchant: 'Albert Heijn' });
    for (const [receiptId, txId] of [[ASKED_B, 'walk-b'], [ASKED_C, 'walk-c'], [FIT_D, 'walk-d']]) await seedLink(repo, receiptId, feed, { proposedTxId: txId });
    db.close();
    renderApp('/transactions/walk-a');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-hobby'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await screen.findByTestId('tx-detail-bulk-offer', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));

    const context = await screen.findByTestId('receipt-queue-context', {}, { timeout: 5000 });
    expect(context.textContent).toMatch(/walkshop/i);
    expect(context.textContent).toContain('1/3');
    await screen.findByTestId('receipt-queue-accept', {}, { timeout: 5000 });
    fireEvent.click(await screen.findByTestId(`receipt-queue-pick-${FIT_B}`, {}, { timeout: 5000 }));
    fireEvent.click(screen.getByTestId(`receipt-queue-pick-${FIT_B}-view`));
    fireEvent.click(await screen.findByTestId('receipt-queue-peek-attach'));
    await waitFor(() => expect(screen.getByTestId('receipt-queue-context').textContent).toContain('2/3'), { timeout: 5000 });
    fireEvent.click(await screen.findByTestId('receipt-queue-accept', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('receipt-queue-context').textContent).toContain('3/3'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('receipt-queue-skip'));
    await waitFor(() => expect(screen.queryByTestId('receipt-queue-context')).toBeNull(), { timeout: 5000 });
    const { db: check } = await demoRepo();
    await waitFor(async () => {
      const links = await check.receiptLinks.toArray();
      expect(links.find((l) => l.receiptId === FIT_B)?.txId).toBe('walk-b');
      expect(links.find((l) => l.receiptId === ASKED_C)?.txId).toBe('walk-c');
      expect(links.find((l) => l.receiptId === FIT_D)?.txId ?? null).toBeNull();
    }, { timeout: 5000 });
    check.close();
  }, 30_000);

  it('#842: a "no" to what munni asked that the device cannot store says so, and the question stands until it is stored', async () => {
    await openFirstTx();
    cleanup();
    await (globalThis as { __munniSuggestPass?: Promise<unknown> }).__munniSuggestPass;
    const { db, repo } = await demoRepo();
    const ASKED = 'rcp2:ah:demo_conn_ah:na';
    const payment = { accountId: 'demo_main', currency: 'EUR', merchant: 'AH Noshop', catId: 'groceries' } as const;
    await repo.upsert('transaction', 'demo_space', 'no-a', { ...payment, date: '2026-03-02', amountCents: -1250, needsReview: 1 });
    await repo.upsert('transaction', 'demo_space', 'no-b', { ...payment, date: '2026-03-09', amountCents: -3100, needsReview: 0 });
    const feed = await seedShopReceipt(repo, 'demo_conn_ah', 'ah', ASKED, { date: '2026-03-09', totalCents: 3100, merchant: 'Albert Heijn' });
    await seedLink(repo, ASKED, feed, { proposedTxId: 'no-b' });
    db.close();
    renderApp('/transactions/no-a');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-hobby'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await screen.findByTestId('tx-detail-bulk-offer', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));
    await screen.findByTestId('receipt-queue-context', {}, { timeout: 5000 });
    const { refuseWrites } = await import('@/test/refusedWrites');
    const mend = refuseWrites('receiptLink');
    fireEvent.click(await screen.findByTestId('receipt-queue-reject', {}, { timeout: 5000 }));
    expect((await screen.findByTestId('receipt-queue-reject-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(screen.getByTestId('receipt-queue-reject')).toBeTruthy();
    await mend();
    fireEvent.click(screen.getByTestId('receipt-queue-reject'));
    await waitFor(() => expect(screen.queryByTestId('receipt-queue-reject')).toBeNull(), { timeout: 5000 });
    expect(screen.queryByTestId('receipt-queue-reject-failed')).toBeNull();
  }, 30_000);

  it('#806: the bulk walk ticks several receipts and attaches them together, turning down what munni asked about', async () => {
    await openFirstTx();
    cleanup();
    await (globalThis as { __munniSuggestPass?: Promise<unknown> }).__munniSuggestPass;
    const { db, repo } = await demoRepo();
    const PART_1 = 'rcp2:ah:demo_conn_ah:x1';
    const PART_2 = 'rcp2:ah:demo_conn_ah:x2';
    const ASKED = 'rcp2:ah:demo_conn_ah:x3';
    await repo.upsert('transaction', 'demo_space', 'walk-a', { accountId: 'demo_main', date: '2026-03-02', amountCents: -1250, currency: 'EUR', merchant: 'AH Walkshop', catId: 'groceries', needsReview: 1 });
    await repo.upsert('transaction', 'demo_space', 'walk-x', { accountId: 'demo_main', date: '2026-03-09', amountCents: -5000, currency: 'EUR', merchant: 'AH Walkshop', catId: 'groceries', needsReview: 0 });
    const feed = await seedShopReceipt(repo, 'demo_conn_ah', 'ah', PART_1, { date: '2026-03-09', totalCents: 2000, merchant: 'Albert Heijn' });
    await seedShopReceipt(repo, 'demo_conn_ah', 'ah', PART_2, { date: '2026-03-09', totalCents: 3000, merchant: 'Albert Heijn' });
    await seedShopReceipt(repo, 'demo_conn_ah', 'ah', ASKED, { date: '2026-03-09', totalCents: 5100, merchant: 'Albert Heijn' });
    await seedLink(repo, ASKED, feed, { proposedTxId: 'walk-x' });
    db.close();
    renderApp('/transactions/walk-a');
    fireEvent.click(await screen.findByTestId('tx-detail-category-row'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-hobby'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await screen.findByTestId('tx-detail-bulk-offer', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('tx-detail-bulk-apply'));

    await screen.findByTestId('receipt-queue-context', {}, { timeout: 5000 });
    fireEvent.click(await screen.findByTestId(`receipt-queue-pick-${PART_1}`, {}, { timeout: 5000 }));
    fireEvent.click(screen.getByTestId(`receipt-queue-pick-${PART_2}`));
    expect(screen.getByTestId('receipt-queue-marked').textContent).toBe('2 receipts · €50.00, as paid');
    expect(screen.getByTestId('receipt-queue-confirm').textContent).toBe('Attach 2 receipts');
    fireEvent.click(screen.getByTestId('receipt-queue-confirm'));
    await waitFor(() => expect(screen.queryByTestId('receipt-queue-context')).toBeNull(), { timeout: 5000 });
    const { db: check } = await demoRepo();
    await waitFor(async () => {
      const links = await check.receiptLinks.toArray();
      expect(links.find((l) => l.receiptId === PART_1)?.txId).toBe('walk-x');
      expect(links.find((l) => l.receiptId === PART_2)?.txId).toBe('walk-x');
      const asked = links.find((l) => l.receiptId === ASKED);
      expect(asked?.proposedTxId ?? null).toBeNull();
      expect(asked?.rejectedTxIds).toEqual(['walk-x']);
    }, { timeout: 5000 });
    check.close();
  }, 30_000);

  it('the picker’s rules (#496, #542): suggestions skip receipts attached elsewhere or turned down here, three at most, an attached one first with one more; the bulk walk asks only where a review card would have (#495)', async () => {
    const { candidatesFor, suggestionsFor, receiptFilter } = await import('./receiptPick');
    const { receiptsToVerify } = await import('./receiptWalk');
    const r = (id: string, totalCents: number, source = 'ah') => ({ id, spaceId: 'feed', source, date: '2026-03-01', totalCents, deleted: 0 }) as ReceiptRow;
    const rows = [r('a', 1000), r('b', 1010), r('c', 990), r('d', 5000), r('e', 1005, 'bol')];
    const inventory = { rows, attachedTo: new Map([['d', ['other']]]), rejectedFor: new Map([['b', ['tx']]]), heldTxIds: new Set(['held']) };
    const tx = { id: 'tx', date: '2026-03-01', amountCents: -1000, merchant: 'Albert Heijn 1842' };
    // #650: the exact amount first, then the payment's own shop before another shop's nearer amount
    expect(candidatesFor(tx, inventory).map((x) => x.id)).toEqual(['a', 'c', 'e']);
    expect(candidatesFor(tx, inventory, 'a').map((x) => x.id)).toEqual(['c', 'e']);
    expect(candidatesFor(tx, undefined)).toEqual([]);
    expect(suggestionsFor([], rows).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(suggestionsFor([r('z', 1)], rows).map((x) => x.id)).toEqual(['z', 'a']);
    expect(suggestionsFor([rows[1]], rows).map((x) => x.id)).toEqual(['b', 'a']);
    // #806: every receipt the payment holds leads, with one more beside them
    expect(suggestionsFor([rows[1], rows[2]], rows).map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(rows.filter(receiptFilter('', 'bol')).map((x) => x.id)).toEqual(['e']);
    expect(rows.filter(receiptFilter('50,00', null)).map((x) => x.id)).toEqual(['d']);

    const sibling = (id: string, needsReview: 0 | 1, amountCents = -1000) => ({ id, date: '2026-03-02', amountCents, needsReview, merchant: 'Albert Heijn 1842' }) as SpaceTx;
    const proposals = [{ id: 'l', proposedTxId: 'asked' }] as ReceiptLinkRow[];
    const walk = receiptsToVerify([sibling('fresh', 1), sibling('reviewed', 0), sibling('asked', 0), sibling('held', 1), sibling('nofit', 1, -7777)], inventory, proposals);
    expect(walk.map((x) => x.id)).toEqual(['fresh', 'asked']);
    expect(receiptsToVerify([sibling('fresh', 1)], undefined, proposals)).toEqual([]);
  });

  it('S6-01: a cancelled order is no suggestion of a picker, alone or in a set; it stays on the list to be picked by hand', async () => {
    const { candidatesFor } = await import('./receiptPick');
    const { receiptsToVerify } = await import('./receiptWalk');
    const r = (id: string, orderState?: ReceiptRow['orderState']) => ({ id, spaceId: 'feed', source: 'ah', date: '2026-03-01', totalCents: 1000, deleted: 0, orderState }) as ReceiptRow;
    const inventory = (rows: ReceiptRow[]) => ({ rows, attachedTo: new Map(), rejectedFor: new Map(), heldTxIds: new Set<string>() });
    const tx = { id: 'tx', date: '2026-03-01', amountCents: -1000, merchant: 'Albert Heijn 1842', needsReview: 1 } as SpaceTx;
    const all = inventory([r('off', 'cancelled'), r('waits', 'pending'), r('back', 'refunded'), r('odd', 'unknown'), r('done'), r('cleared', null)]);
    expect(candidatesFor(tx, all).map((x) => x.id).sort()).toEqual(['back', 'cleared', 'done', 'odd', 'waits']);
    expect(all.rows).toHaveLength(6);
    expect(receiptsToVerify([tx], inventory([r('off', 'cancelled')]), [])).toEqual([]);
    expect(receiptsToVerify([tx], inventory([r('waits', 'pending')]), []).map((x) => x.id)).toEqual(['tx']);
  });

  it.each([
    ['en', ['Pending', 'Cancelled', 'Refunded', 'Status unknown']],
    ['nl', ['In behandeling', 'Geannuleerd', 'Terugbetaald', 'Status onbekend']],
    ['tr', ['Beklemede', 'İptal edildi', 'İade edildi', 'Durumu bilinmiyor']],
  ] as const)('S6-01: each state has its word in %s; a confirmed receipt has none', async (lang, words) => {
    const { receiptStateText } = await import('./ReceiptState');
    const dicts = { en: (await import('@/i18n/en')).en, nl: (await import('@/i18n/nl')).nl, tr: (await import('@/i18n/tr')).tr };
    const t: TFunc = (key) => dicts[lang][key] ?? '';
    expect((['pending', 'cancelled', 'refunded', 'unknown'] as const).map((state) => receiptStateText(state, t))).toEqual(words);
    expect(receiptStateText(undefined, t)).toBe('');
    expect(receiptStateText(null, t)).toBe('');
  });

  it('S6-01: the list, the receipt’s page and the match card say the state of an order; a cancelled one asks nothing and is linked by hand', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    const order = (id: string) => `rcp2:mediamarkt-nl:demo_conn_mm:${id}`;
    const put = (id: string, orderState?: ReceiptRow['orderState']) =>
      seedShopReceipt(repo, 'demo_conn_mm', 'mediamarkt-nl', order(id), { totalCents: 1250, merchant: 'MediaMarkt', orderState });
    const feed = await put('waits', 'pending');
    for (const [id, state] of [['off', 'cancelled'], ['back', 'refunded'], ['odd', 'unknown'], ['done', undefined]] as const) await put(id, state);
    const asks = await seedLink(repo, order('waits'), feed, { proposedTxId: txId });
    const asksOff = await seedLink(repo, order('off'), feed, { proposedTxId: txId });
    db.close();
    cleanup();
    renderApp('/receipts');
    expect((await screen.findByTestId(`receipt-state-${order('waits')}`, {}, { timeout: 5000 })).textContent).toBe('Pending');
    expect(screen.getByTestId(`receipt-state-${order('off')}`).textContent).toBe('Cancelled');
    expect(screen.getByTestId(`receipt-state-${order('back')}`).textContent).toBe('Refunded');
    expect(screen.getByTestId(`receipt-state-${order('odd')}`).textContent).toBe('Status unknown');
    // a line of its own in the row: beside the amount the longest word left the shop's name no room on a phone
    const longest = screen.getByTestId(`receipt-state-${order('odd')}`);
    expect(longest.parentElement).toBe(screen.getByTestId(`receipt-row-${order('odd')}`));
    expect(longest.className).toContain('basis-full');
    expect(screen.getByTestId(`receipt-row-${order('done')}`)).toBeTruthy();
    expect(screen.queryByTestId(`receipt-state-${order('done')}`)).toBeNull();
    expect((await screen.findByTestId(`receipt-proposal-open-${asks}`, {}, { timeout: 5000 })).textContent).toContain('Pending');
    // beside a state only the shop's name may be cut on that card: the line with the date wraps
    const cut = [...screen.getByTestId(`receipt-proposal-open-${asks}`).querySelectorAll('.truncate')].map((el) => el.textContent);
    expect(cut).toEqual(['MediaMarkt']);
    expect(screen.queryByTestId(`receipt-proposal-${asksOff}`)).toBeNull();

    cleanup();
    renderApp(`/receipts/${encodeURIComponent(order('off'))}`);
    expect((await screen.findByTestId('receipt-state', {}, { timeout: 5000 })).textContent).toBe('Cancelled');

    cleanup();
    renderApp(`/transactions/${txId}`);
    fireEvent.click(await screen.findByTestId('receipt-empty', {}, { timeout: 5000 }));
    // among the others, never among the suggestions
    const row = await screen.findByTestId(`receipt-pick-all-${order('off')}`, {}, { timeout: 5000 });
    expect(screen.queryByTestId(`receipt-pick-${order('off')}`)).toBeNull();
    expect(row.textContent).toContain('Cancelled');
    fireEvent.click(row);
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    await waitFor(() => expect(screen.getByTestId('receipt-card-state').textContent).toBe('Cancelled'), { timeout: 5000 });
  }, 30_000);

  it('S6-01: a receipt on a payment whose order is cancelled later stays on it and says so', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    const HELD = 'rcp2:mediamarkt-nl:demo_conn_mm:held';
    const feed = await seedShopReceipt(repo, 'demo_conn_mm', 'mediamarkt-nl', HELD, { totalCents: 1250, merchant: 'MediaMarkt' });
    await seedLink(repo, HELD, feed, { txId });
    await screen.findByTestId('receipt-card', {}, { timeout: 5000 });
    expect(screen.queryByTestId('receipt-card-state')).toBeNull();
    await repo.upsert('receipt', feed, HELD, { orderState: 'cancelled' });
    db.close();
    expect((await screen.findByTestId('receipt-card-state', {}, { timeout: 5000 })).textContent).toBe('Cancelled');
    expect(screen.getByTestId('receipt-card').getAttribute('data-receipt')).toBe(HELD);
  }, 20_000);

  it('a photographed receipt goes by its shop, or by the word for a photo in the language shown; the photos’ filter chip always says that word', async () => {
    const { receiptName, receiptParties } = await import('./receiptPick');
    const r = (id: string, source: string, merchant?: string) => ({ id, spaceId: 'feed', source, merchant, date: '2026-03-01', totalCents: 100, deleted: 0 }) as ReceiptRow;
    expect(receiptName(r('a', 'photo'), 'Foto')).toBe('Foto');
    expect(receiptName(r('b', 'photo', 'Corner bakery'), 'Foto')).toBe('Corner bakery');
    expect(receiptName(r('c', 'bol'), 'Foto')).toBe('Bol');
    // one photo's shop is not the name of every photo
    expect(receiptParties([r('b', 'photo', 'Corner bakery'), r('a', 'photo'), r('c', 'bol')], 'Foto')).toEqual([
      { source: 'bol', label: 'Bol' },
      { source: 'photo', label: 'Foto' },
    ]);
  });

  it('the viewer\'s helpers: zoom never goes under the width nor past 4×; a data URL yields its bytes', () => {
    expect(clampZoom(0.5)).toBe(1);
    expect(clampZoom(1.25)).toBe(1.25);
    expect(clampZoom(9)).toBe(4);
    expect(clampZoom(1.2345)).toBe(1.23);
    expect([...dataUrlBytes('data:application/pdf;base64,JVBERi0=')]).toEqual([37, 80, 68, 70, 45]);
    expect(dataUrlBytes('nonsense')).toHaveLength(0);
  });

  it('a proposed match asks on the transaction; yes attaches it (§5.7)', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    const P1 = 'rcp2:ah:demo_conn_ah:p1';
    const feed = await seedShopReceipt(repo, 'demo_conn_ah', 'ah', P1, { totalCents: 1250, merchant: 'Albert Heijn' });
    await seedLink(repo, P1, feed, { proposedTxId: txId });
    db.close();
    const proposal = await screen.findByTestId('receipt-proposal', {}, { timeout: 5000 });
    expect(proposal.textContent).toContain('Receipt to check');
    fireEvent.click(screen.getByTestId('receipt-proposal-accept'));
    await screen.findByTestId('receipt-card', {}, { timeout: 5000 });
    expect(screen.queryByTestId('receipt-proposal')).toBeNull();

    cleanup();
    renderApp('/receipts');
    await screen.findByTestId('screen-receipts');
    await waitFor(() => expect(document.querySelector('[data-testid^="receipt-row-"]')).toBeTruthy());
    expect(screen.queryByTestId('receipts-to-check')).toBeNull();
  }, 20_000);

  it('#712: a receipt in pounds is printed in pounds beside its euro payment — asking, and once attached', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    const GBP = 'rcp2:harbour:demo_conn_harbour:g1';
    const feed = await seedShopReceipt(repo, 'demo_conn_harbour', 'harbour', GBP, { totalCents: 2400, currency: 'GBP', merchant: 'Harbour Deli' });
    await seedLink(repo, GBP, feed, { proposedTxId: txId });
    db.close();
    await screen.findByTestId('receipt-proposal', {}, { timeout: 5000 });
    expect(screen.getByTestId('receipt-proposal-open').textContent).toContain('£24.00');
    fireEvent.click(screen.getByTestId('receipt-proposal-accept'));
    await screen.findByTestId('receipt-card', {}, { timeout: 5000 });
    expect(screen.getByTestId('receipt-card-total').textContent).toBe('£24.00');
  }, 20_000);

  it('a receipt that names no currency reads in the payment it is on everywhere, and one on no payment in the space’s', async () => {
    renderApp('/receipts');
    await screen.findByTestId('screen-receipts');
    const { db, repo } = await demoRepo();
    const { receiptLinkId } = await import('@/domain/feedIds');
    await repo.upsert('transaction', 'demo_space', 'usd-pay', { accountId: 'demo_main', date: '2026-07-03', amountCents: -1250, currency: 'USD', merchant: 'Corner Diner', catId: 'groceries', needsReview: 0 });
    await repo.upsert('receipt', 'demo_space', 'bare-on', { source: 'photo', date: '2026-07-03', totalCents: 1250 });
    await repo.upsert('receiptLink', 'demo_space', receiptLinkId('demo_space', 'bare-on'), { receiptId: 'bare-on', feedSpaceId: 'demo_space', txId: 'usd-pay', auto: 0 });
    await repo.upsert('receipt', 'demo_space', 'bare-alone', { source: 'photo', date: '2026-07-04', totalCents: 800 });
    db.close();
    await waitFor(() => expect(screen.getByTestId('receipt-total-bare-on').textContent).toBe('$12.50'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('receipt-total-bare-alone').textContent).toBe('€8.00'));
    cleanup();
    renderApp('/transactions/usd-pay');
    await waitFor(() => expect(screen.getByTestId('receipt-card-total').textContent).toBe('$12.50'), { timeout: 5000 });
    cleanup();
    renderApp('/receipts/bare-on');
    await waitFor(() => expect(screen.getByTestId('receipt-view-total').textContent).toContain('$12.50'), { timeout: 5000 });
  }, 20_000);

  it('#804: a receipt in lira on a euro payment is offered and kept in lira, and the payment keeps its euros', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    const LIRA = 'rcp2:bazaar:demo_conn_bazaar:t1';
    const feed = await seedShopReceipt(repo, 'demo_conn_bazaar', 'bazaar', LIRA, { totalCents: 45_000, currency: 'TRY', merchant: 'Harbour Bazaar' });
    await seedLink(repo, LIRA, feed, { proposedTxId: txId });
    const before = (await repo.store.get('transaction', txId))?.amountCents;
    db.close();
    await screen.findByTestId('receipt-proposal', {}, { timeout: 5000 });
    expect(screen.getByTestId('receipt-proposal-open').textContent).toMatch(/450[.,]00/);
    expect(screen.getByTestId('receipt-proposal-open').textContent).not.toContain('€');
    fireEvent.click(screen.getByTestId('receipt-proposal-accept'));
    await waitFor(() => expect(screen.getByTestId('receipt-card-total').textContent).toMatch(/450[.,]00/), { timeout: 5000 });
    expect(screen.getByTestId('receipt-card-total').textContent).not.toContain('€');
    const after = await demoRepo();
    expect((await after.repo.store.get('transaction', txId))?.amountCents).toBe(before);
    after.db.close();
  }, 20_000);

  it('#804: a receipt whose total is not known is still attached by hand, and its total reads as not known', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    await repo.upsert('receipt', 'demo_space', 'no-total', { source: 'photo', date: new Date().toISOString().slice(0, 10), totalCents: null, currency: 'EUR', merchant: 'Corner Kiosk' });
    db.close();
    cleanup();
    renderApp(`/transactions/${txId}`);
    fireEvent.click(await screen.findByTestId('receipt-empty', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId('receipt-pick-no-total', {}, { timeout: 5000 }));
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    await waitFor(() => expect(screen.getByTestId('receipt-card-total').getAttribute('data-figure')).toBe('missing'), { timeout: 5000 });
    const check = await demoRepo();
    await waitFor(async () => {
      const links = await check.db.receiptLinks.toArray();
      expect(links.find((l) => l.receiptId === 'no-total')?.txId).toBe(txId);
    }, { timeout: 5000 });
    check.db.close();
  }, 20_000);

  it('a match to check opens the receipt and the transaction it fits, so the answer is not a guess (user ss 2026-10-05)', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    const P2 = 'rcp2:ah:demo_conn_ah:p2';
    const feed = await seedShopReceipt(repo, 'demo_conn_ah', 'ah', P2, { totalCents: 1250, merchant: 'Albert Heijn' });
    const linkId = await seedLink(repo, P2, feed, { proposedTxId: txId });
    db.close();
    cleanup();
    renderApp('/receipts');
    await screen.findByTestId('receipts-to-check', {}, { timeout: 5000 });
    const txDoor = await screen.findByTestId(`receipt-proposal-tx-${linkId}`, {}, { timeout: 5000 });
    expect(txDoor.textContent).toMatch(/€[1-9]/);
    expect(screen.getByTestId(`receipt-proposal-open-${linkId}`).textContent).toContain('Albert Heijn');
    fireEvent.click(txDoor);
    await screen.findByTestId('tx-detail-amount', {}, { timeout: 5000 });
    cleanup();
    renderApp('/receipts');
    fireEvent.click(await screen.findByTestId(`receipt-proposal-open-${linkId}`, {}, { timeout: 5000 }));
    await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
    expect((await screen.findByTestId('receipt-view-total')).textContent).toMatch(/€[1-9]/);
  }, 20_000);

  it('an answered match folds away instead of vanishing (user 2026-10-09): the card is marked leaving, its buttons stand down, the write runs once', async () => {
    renderApp('/receipts');
    await screen.findByTestId('screen-receipts');
    const { db, repo } = await demoRepo();
    await repo.upsert('transaction', 'demo_space', 'pay-exit', { accountId: 'demo_main', date: '2026-07-03', amountCents: -1250, currency: 'EUR', merchant: 'Albert Heijn 1842', catId: 'groceries', needsReview: 0 });
    const X1 = 'rcp2:ah:demo_conn_ah:x1';
    const feed = await seedShopReceipt(repo, 'demo_conn_ah', 'ah', X1, { totalCents: 1250, merchant: 'Albert Heijn', items: [{ name: 'HALFVOLLE MELK', totalCents: 125 }] });
    const linkId = await seedLink(repo, X1, feed, { proposedTxId: 'pay-exit' });
    db.close();
    const card = await screen.findByTestId(`receipt-proposal-${linkId}`, {}, { timeout: 5000 });
    expect(screen.getByTestId(`receipt-proposal-open-${linkId}`).textContent).toContain('Receipt to check');
    expect(screen.getByTestId(`receipt-proposal-open-${linkId}`).textContent).toContain('1 item');
    // the transaction row waits for the transactions' own live query (a separate subscription that may land a beat later under load)
    const txRow = await screen.findByTestId(`receipt-proposal-tx-${linkId}`, {}, { timeout: 5000 });
    expect(txRow.textContent).toContain('Albert Heijn 1842');
    expect(txRow.textContent).toMatch(/€[1-9]/);
    expect(card.closest('[data-leaving]')).toBeNull();

    vi.mocked(acceptProposal).mockClear();
    const yes = screen.getByTestId(`receipt-proposal-accept-${linkId}`) as HTMLButtonElement;
    fireEvent.click(yes);
    expect(card.closest('[data-leaving]')).toBeTruthy();
    expect(yes.disabled).toBe(true);
    expect((screen.getByTestId(`receipt-proposal-reject-${linkId}`) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(yes);
    expect(acceptProposal).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId(`receipt-proposal-${linkId}`)).toBeNull(), { timeout: 5000 });
    const { db: check } = await demoRepo();
    await waitFor(async () => expect((await check.receiptLinks.get(linkId))?.txId).toBe('pay-exit'), { timeout: 5000 });
    check.close();
  }, 20_000);

  const AMAZON = 'rcp2:amazon-nl:demo_conn_amz:a1';
  const COOLBLUE = 'rcp2:coolblue:demo_conn_cb:c1';

  async function seedTwoShopReceipts() {
    const { db, repo } = await demoRepo();
    await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', AMAZON, {
      date: '2026-01-09', totalCents: 5956, merchant: 'Amazon.nl', items: [{ name: 'USB-C kabel', totalCents: 1299 }, { name: 'Muismat', totalCents: 4657 }],
    });
    await seedShopReceipt(repo, 'demo_conn_cb', 'coolblue', COOLBLUE, { date: '2026-01-06', totalCents: 5798, merchant: 'Coolblue' });
    db.close();
    await waitFor(() => expect(screen.getByTestId('receipt-candidate-count').textContent).toBe('2'), { timeout: 5000 });
  }

  it('the chosen row opens its receipt over the list without losing the flow (#496): the row is lit while the look is open, the search stays, Attach this one picks it', async () => {
    await openFirstTx();
    await seedTwoShopReceipts();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await screen.findByTestId('receipt-pick-sheet');
    fireEvent.change(screen.getByTestId('receipt-pick-search'), { target: { value: 'amazon' } });
    expect(screen.queryByTestId(`receipt-pick-${AMAZON}-view`)).toBeNull();
    fireEvent.click(screen.getByTestId(`receipt-pick-${AMAZON}`));
    fireEvent.click(screen.getByTestId(`receipt-pick-${AMAZON}-view`));
    await screen.findByTestId('receipt-pick-peek-items');
    expect(screen.getByTestId('receipt-pick-peek-head').textContent).toContain('Amazon.nl');
    expect(screen.getByTestId('receipt-pick-peek-items').textContent).toContain('USB-C kabel');
    expect(screen.getByTestId('receipt-pick-peek-view-total').textContent).toMatch(/€[1-9]/);
    expect(screen.getByTestId(`receipt-pick-${AMAZON}-row`).getAttribute('data-peeked')).toBe('1');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${AMAZON}-row`).getAttribute('data-peeked')).toBeNull());
    expect((screen.getByTestId('receipt-pick-search') as HTMLInputElement).value).toBe('amazon');
    expect(screen.queryByTestId(`receipt-pick-${COOLBLUE}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`receipt-pick-${AMAZON}-view`));
    fireEvent.click(await screen.findByTestId('receipt-pick-peek-attach'));
    const card = await screen.findByTestId('receipt-card', {}, { timeout: 5000 });
    expect(card.textContent).toContain('Amazon.nl');
  }, 20_000);

  it('the attach sheet (#542): the search and the parties’ chips stay on top, a new receipt opens over the suggestions, and the button at the foot attaches the chosen row', async () => {
    await openFirstTx();
    await seedTwoShopReceipts();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await screen.findByTestId('receipt-pick-sheet');
    expect(screen.queryByTestId('receipt-pick-none')).toBeNull();
    // the camera and the upload wait behind New receipt
    expect(screen.queryByTestId('receipt-upload')).toBeNull();
    fireEvent.click(screen.getByTestId('receipt-pick-new'));
    // #810: the jump has a place of its own beside the search, ahead of the shops and not one of their chips
    const order = ['receipt-pick-search', 'receipt-pick-jump', 'receipt-pick-parties', 'receipt-upload', 'receipt-pick-list', 'receipt-pick-count', 'receipt-pick-confirm'].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByTestId('receipt-pick-new'));
    expect(screen.queryByTestId('receipt-upload')).toBeNull();
    // both fit: each is a suggestion and none stands a second time below
    expect(screen.getByTestId('receipt-pick-list').textContent).toContain('Amazon.nl');
    expect(screen.getByTestId('receipt-pick-list').textContent).toContain('Coolblue');
    expect(screen.queryByTestId('receipt-pick-all-list')).toBeNull();
    expect(screen.getByTestId('receipt-pick-count').textContent).toBe('2 in library');
    expect((screen.getByTestId('receipt-pick-confirm') as HTMLButtonElement).disabled).toBe(true);
    // #811: with more shops than fit, the pressed one leads the row
    const shops = screen.getByTestId('receipt-pick-parties');
    Object.defineProperty(shops, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(shops, 'clientWidth', { value: 300, configurable: true });
    fireEvent.scroll(shops);
    expect(shops.dataset.pressedFirst).toBe('1');
    fireEvent.click(screen.getByTestId('receipt-pick-party-coolblue'));
    expect(screen.queryByTestId(`receipt-pick-${AMAZON}`)).toBeNull();
    fireEvent.change(screen.getByTestId('receipt-pick-search'), { target: { value: '57,98' } });
    fireEvent.click(screen.getByTestId(`receipt-pick-${COOLBLUE}`));
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    const card = await screen.findByTestId('receipt-card', {}, { timeout: 5000 });
    expect(card.textContent).toContain('Coolblue');
    expect(card.textContent).toMatch(/€[1-9]/);
  }, 20_000);

  it('a jump to the payment’s day (#542): a long library is laid out a hundred at a time, and one tap brings the list to the receipts of around then', async () => {
    const txId = await openFirstTx();
    const { db, repo } = await demoRepo();
    const paid = (await repo.store.get('transaction', txId))!.date.slice(0, 10);
    const day = (offset: number) => new Date(Date.parse(`${paid}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    // amounts far from any payment's, so which three are suggested does not move the days around
    for (let i = 1; i <= 110; i++) await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', `rcp2:amazon-nl:demo_conn_amz:n${i}`, { date: day(i), totalCents: 900_000 + i, merchant: `Later shop ${i}` });
    for (let i = 0; i < 8; i++) await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', `rcp2:amazon-nl:demo_conn_amz:o${i}`, { date: day(-i), totalCents: 800_000 + i, merchant: `Earlier shop ${i}` });
    db.close();
    await waitFor(() => expect(screen.getByTestId('receipt-candidate-count').textContent).toBe('3'), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await screen.findByTestId('receipt-pick-sheet');
    const list = () => screen.getByTestId('receipt-pick-all-list');
    const shown = () => [...list().querySelectorAll('[data-testid$="-row"]')];
    // the library is read apart from the suggestions: its last rows may land a moment after them
    await waitFor(() => expect(screen.getByTestId('receipt-pick-count').textContent).toBe('118 in library'), { timeout: 8000 });
    expect(shown()).toHaveLength(100);
    expect(screen.queryByTestId('receipt-pick-newer')).toBeNull();
    expect(screen.getByTestId('receipt-pick-older')).toBeTruthy();

    // #810: a tap of its own, named by the payment's day with its year, and no pressed-button among the shop filters
    const toDay = screen.getByTestId('receipt-pick-jump');
    expect(toDay.hasAttribute('aria-pressed')).toBe(false);
    expect(toDay.textContent).toMatch(/^Jump to \d{1,2} \w{3,4} \d{4}$/);
    fireEvent.click(toDay);
    const lit = await waitFor(() => {
      const row = list().querySelector('[data-peeked="1"]');
      expect(row).toBeTruthy();
      return row!;
    });
    // the first receipt of that day or before it, with newer ones still above it
    expect(lit.textContent).toContain('Earlier shop');
    const at = shown().indexOf(lit);
    expect(at).toBe(2);
    expect(shown()[at - 1].textContent).toContain('Later shop');
    expect(screen.queryByTestId('receipt-pick-older')).toBeNull();
    const before = shown().length;
    // the way back up comes a hundred at a time too
    fireEvent.click(screen.getByTestId('receipt-pick-newer'));
    expect(shown()).toHaveLength(before + 100);
    fireEvent.click(screen.getByTestId('receipt-pick-newer'));
    expect(shown()).toHaveLength(115);
    expect(screen.queryByTestId('receipt-pick-newer')).toBeNull();
    // a search starts from the top of what it finds
    fireEvent.change(screen.getByTestId('receipt-pick-search'), { target: { value: 'Later shop 11' } });
    expect(shown().length).toBeLessThan(5);
    expect(screen.getByTestId('receipt-pick-count').textContent).toMatch(/of 118$/);
  }, 40_000);

  it('Change (#496): the attached receipt leads with one more beside it and offers no second attach; a swap or No receipt lets it go for good — never suggested to this transaction again', async () => {
    const txId = await openFirstTx();
    await seedTwoShopReceipts();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    fireEvent.click(await screen.findByTestId(`receipt-pick-${AMAZON}`));
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    await waitFor(() => expect(screen.getByTestId('receipt-card').textContent).toContain('Amazon.nl'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('receipt-change'));
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${AMAZON}`).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId('receipt-pick-list').querySelectorAll('[data-testid$="-row"]')).toHaveLength(2);
    expect(screen.getByTestId('receipt-pick-none').textContent).toBe('No receipt');
    expect((screen.getByTestId('receipt-pick-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId(`receipt-pick-${AMAZON}-view`));
    await waitFor(() => expect(screen.getByTestId('receipt-pick-peek-head').textContent).toContain('Amazon.nl'));
    expect(screen.queryByTestId('receipt-pick-peek-attach')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    // #806: the rows are ticks: a swap unticks one and ticks the other
    fireEvent.click(screen.getByTestId(`receipt-pick-${AMAZON}`));
    fireEvent.click(screen.getByTestId(`receipt-pick-${COOLBLUE}`));
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    await waitFor(() => expect(screen.getByTestId('receipt-card').textContent).toContain('Coolblue'), { timeout: 5000 });

    const { db } = await demoRepo();
    await waitFor(async () => {
      const links = await db.receiptLinks.toArray();
      expect(links.find((l) => l.receiptId === COOLBLUE)?.txId).toBe(txId);
      const amazon = links.find((l) => l.receiptId === AMAZON);
      expect(amazon?.txId ?? null).toBeNull();
      expect(amazon?.rejectedTxIds).toEqual([txId]);
    }, { timeout: 5000 });
    db.close();
    fireEvent.click(screen.getByTestId('receipt-change'));
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${COOLBLUE}`).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.queryByTestId(`receipt-pick-${AMAZON}`)).toBeNull();
    expect(screen.getByTestId(`receipt-pick-all-${AMAZON}`)).toBeTruthy();

    fireEvent.click(screen.getByTestId('receipt-pick-none'));
    await screen.findByTestId('receipt-empty', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.queryByTestId('receipt-candidate-count')).toBeNull());

    cleanup();
    renderApp('/receipts');
    await screen.findByTestId(`receipt-row-${AMAZON}`, {}, { timeout: 5000 });
    expect(screen.getAllByTestId(`receipt-row-${AMAZON}`)).toHaveLength(1);
    expect(screen.getAllByTestId(`receipt-row-${COOLBLUE}`)).toHaveLength(1);
  }, 30_000);

  it('#806: the attach sheet marks several receipts; one press attaches them all; reopened they lead ticked, one taken off keeps the other and its picks, No receipt lets both go', async () => {
    const txId = await openFirstTx();
    await seedTwoShopReceipts();
    fireEvent.click(screen.getByTestId('receipt-empty'));
    fireEvent.click(await screen.findByTestId(`receipt-pick-${AMAZON}`));
    fireEvent.click(screen.getByTestId(`receipt-pick-${COOLBLUE}`));
    expect(screen.getByTestId(`receipt-pick-${AMAZON}`).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId(`receipt-pick-${COOLBLUE}`).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('receipt-pick-marked').textContent).toMatch(/^2 receipts · €117\.54/);
    expect(screen.getByTestId('receipt-pick-confirm').textContent).toBe('Attach 2 receipts');
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));

    const kept = [{ line: 0, catId: 'groceries', amountCents: 5798 }];
    {
      const { db, repo } = await demoRepo();
      await waitFor(async () => {
        const links = await db.receiptLinks.toArray();
        expect(links.find((l) => l.receiptId === AMAZON)?.txId).toBe(txId);
        expect(links.find((l) => l.receiptId === COOLBLUE)?.txId).toBe(txId);
      }, { timeout: 5000 });
      const { receiptLinkId } = await import('@/domain/feedIds');
      await repo.upsert('receiptLink', 'demo_space', receiptLinkId('demo_space', COOLBLUE), { picks: { [txId]: kept } });
      db.close();
    }

    fireEvent.click(await screen.findByTestId('receipt-change', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${AMAZON}`).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId(`receipt-pick-${COOLBLUE}`).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByTestId('receipt-pick-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId(`receipt-pick-${AMAZON}`));
    expect(screen.getByTestId('receipt-pick-confirm').textContent).toBe('Attach receipt');
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    {
      const { db } = await demoRepo();
      await waitFor(async () => {
        const links = await db.receiptLinks.toArray();
        const amazon = links.find((l) => l.receiptId === AMAZON);
        expect(amazon?.txId ?? null).toBeNull();
        expect(amazon?.rejectedTxIds).toEqual([txId]);
        expect(links.find((l) => l.receiptId === COOLBLUE)).toMatchObject({ txId, picks: { [txId]: kept } });
      }, { timeout: 5000 });
      db.close();
    }

    fireEvent.click(await screen.findByTestId('receipt-change'));
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${COOLBLUE}`).getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(screen.getByTestId('receipt-pick-none'));
    await screen.findByTestId('receipt-empty', {}, { timeout: 5000 });
    const { db } = await demoRepo();
    await waitFor(async () => {
      const coolblue = (await db.receiptLinks.toArray()).find((l) => l.receiptId === COOLBLUE);
      expect(coolblue?.txId ?? null).toBeNull();
      expect(coolblue?.rejectedTxIds).toEqual([txId]);
    }, { timeout: 5000 });
    db.close();
  }, 30_000);

  const ORDER_A = 'rcp2:amazon-nl:demo_conn_amz:o1';
  const ORDER_B = 'rcp2:amazon-nl:demo_conn_amz:o2';
  const ORDER_C = 'rcp2:amazon-nl:demo_conn_amz:o3';

  /** a payment the shop charged once for two of its invoices, and a third invoice of the shop that is no part of it */
  async function seedOrderInParts(): Promise<string> {
    const { db, repo } = await demoRepo();
    const feed = await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', ORDER_A, { date: '2026-05-27', totalCents: 4000, merchant: 'Amazon.nl' });
    await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', ORDER_B, { date: '2026-05-28', totalCents: 6000, merchant: 'Amazon.nl' });
    await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', ORDER_C, { date: '2026-05-26', totalCents: 2500, merchant: 'Amazon.nl' });
    await repo.upsert('transaction', 'demo_space', 'pay-order', { accountId: 'demo_main', date: '2026-05-29', amountCents: -10000, currency: 'EUR', merchant: 'AMZN Mktp NL', catId: 'shopping', needsReview: 0 });
    db.close();
    return feed;
  }

  it('#806: a payment holding two receipts shows a card for each, oldest first, then one door to add or change them', async () => {
    await openFirstTx();
    const feed = await seedOrderInParts();
    {
      const { db, repo } = await demoRepo();
      // the second as the receipt's own screen attaches it: a link of its own naming the same payment
      await seedLink(repo, ORDER_B, feed, { txId: 'pay-order' });
      await seedLink(repo, ORDER_A, feed, { txId: 'pay-order' });
      db.close();
    }
    cleanup();
    renderApp('/transactions/pay-order');
    await waitFor(() => expect(screen.getAllByTestId('receipt-card')).toHaveLength(2), { timeout: 5000 });
    expect(screen.getAllByTestId('receipt-card').map((card) => card.getAttribute('data-receipt'))).toEqual([ORDER_A, ORDER_B]);
    expect(screen.getAllByTestId('receipt-change')).toHaveLength(1);
    expect(screen.getByTestId('receipt-change').textContent).toBe('Add or change');
    expect(screen.queryByTestId('receipt-empty')).toBeNull();

    fireEvent.click(screen.getByTestId('receipt-change'));
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${ORDER_A}`).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId(`receipt-pick-${ORDER_B}`).getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(screen.getAllByTestId('receipt-card')[1]);
    await screen.findByTestId('screen-receipt');
    // the card opens its own receipt, which is on this one payment
    expect((await screen.findByTestId('receipt-delete')).textContent).toBe('Unlink receipt');
  }, 30_000);

  it('#806: the payment reached from one of its receipts on the receipt’s own screen shows every receipt it holds', async () => {
    await openFirstTx();
    const feed = await seedOrderInParts();
    {
      const { db, repo } = await demoRepo();
      await seedLink(repo, ORDER_A, feed, { txId: 'pay-order' });
      await seedLink(repo, ORDER_B, feed, { txId: 'pay-order' });
      db.close();
    }
    cleanup();
    renderApp('/receipts');
    fireEvent.click(await screen.findByTestId(`receipt-row-${ORDER_B}`, {}, { timeout: 5000 }));
    await screen.findByTestId('screen-receipt');
    const row = await screen.findByTestId('receipt-linked-pay-order', {}, { timeout: 5000 });
    fireEvent.click(row.querySelector('button') ?? row);
    await waitFor(() => expect(screen.getAllByTestId('receipt-card')).toHaveLength(2), { timeout: 5000 });
  }, 30_000);

  it('#806: Categorise by receipt files the payment by the lines of both its receipts and keeps the picks on each', async () => {
    await openFirstTx();
    const feed = await seedOrderInParts();
    {
      const { db, repo } = await demoRepo();
      await repo.upsert('receipt', feed, ORDER_A, { items: [{ name: 'Made-up lamp', totalCents: 4000 }] });
      await repo.upsert('receipt', feed, ORDER_B, { items: [{ name: 'Made-up mug', totalCents: 2500 }, { name: 'Made-up pen', totalCents: 3500 }] });
      await seedLink(repo, ORDER_A, feed, { txId: 'pay-order' });
      await seedLink(repo, ORDER_B, feed, { txId: 'pay-order' });
      db.close();
    }
    cleanup();
    renderApp('/transactions/pay-order');
    fireEvent.click(await screen.findByTestId('receipt-categorise', {}, { timeout: 5000 }));
    await screen.findByTestId('receiptcats-sheet');
    expect(screen.getAllByTestId('receiptcats-group')).toHaveLength(2);
    expect(screen.getByTestId('receiptcats-name-2').textContent).toBe('Made-up pen');
    fireEvent.click(screen.getByTestId('receiptcats-select-all'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(await screen.findByTestId('catpicker-sweets'));
    expect(screen.getByTestId('receiptcats-left').textContent).toBe('Fully categorised');
    fireEvent.click(screen.getByTestId('receiptcats-apply'));

    await waitFor(() => expect(screen.getByTestId('tx-detail-categories').textContent).toMatch(/Treats/), { timeout: 5000 });
    const { db, repo } = await demoRepo();
    const { receiptLinkId } = await import('@/domain/feedIds');
    await waitFor(async () => {
      expect((await repo.store.get('receiptLink', receiptLinkId('demo_space', ORDER_A)))?.picks).toEqual({ 'pay-order': [{ line: 0, catId: 'sweets', amountCents: 4000 }] });
      expect((await repo.store.get('receiptLink', receiptLinkId('demo_space', ORDER_B)))?.picks).toEqual({
        'pay-order': [
          { line: 0, catId: 'sweets', amountCents: 2500 },
          { line: 1, catId: 'sweets', amountCents: 3500 },
        ],
      });
    }, { timeout: 5000 });
    db.close();
  }, 30_000);

  it('#806: marked receipts that cannot be summed say why: a receipt without a total, or one in a currency without a rate', async () => {
    await openFirstTx();
    await seedOrderInParts();
    {
      const { db, repo } = await demoRepo();
      await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', 'rcp2:amazon-nl:demo_conn_amz:usd1', { date: '2026-05-28', totalCents: 3000, currency: 'USD', merchant: 'Dollar shop' });
      await seedShopReceipt(repo, 'demo_conn_amz', 'amazon-nl', 'rcp2:amazon-nl:demo_conn_amz:bare1', { date: '2026-05-28', totalCents: null, merchant: 'Bare shop' });
      db.close();
    }
    cleanup();
    renderApp('/transactions/pay-order');
    await waitFor(() => expect(screen.getByTestId('receipt-candidate-count')).toBeTruthy(), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${ORDER_A}`).getAttribute('aria-pressed')).toBe('true'));
    // every total is printed on its receipt: what is missing for a sum is the dollar's rate
    fireEvent.change(screen.getByTestId('receipt-pick-search'), { target: { value: 'Dollar shop' } });
    fireEvent.click(await screen.findByTestId('receipt-pick-all-rcp2:amazon-nl:demo_conn_amz:usd1'));
    await waitFor(() => expect(screen.getByTestId('receipt-pick-marked').textContent).toBe('3 receipts · no exchange rate for the total'));
    fireEvent.change(screen.getByTestId('receipt-pick-search'), { target: { value: 'Bare shop' } });
    fireEvent.click(await screen.findByTestId('receipt-pick-all-rcp2:amazon-nl:demo_conn_amz:bare1'));
    await waitFor(() => expect(screen.getByTestId('receipt-pick-marked').textContent).toBe('4 receipts · total not known'));
  }, 30_000);

  it('#806: two receipts of the shop that only together are the payment are suggested together and marked; one press attaches both', async () => {
    await openFirstTx();
    await seedOrderInParts();
    cleanup();
    renderApp('/transactions/pay-order');
    await waitFor(() => expect(screen.getByTestId('receipt-candidate-count').textContent).toBe('3'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('receipt-empty'));
    await waitFor(() => expect(screen.getByTestId(`receipt-pick-${ORDER_A}`).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByTestId(`receipt-pick-${ORDER_B}`).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId(`receipt-pick-${ORDER_C}`).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('receipt-pick-together').textContent).toBe('Together these 2 receipts add up to the payment.');
    const rows = [...screen.getByTestId('receipt-pick-list').querySelectorAll('[data-testid$="-row"]')].map((row) => row.getAttribute('data-receipt'));
    expect(rows.slice(0, 2).sort()).toEqual([ORDER_A, ORDER_B].sort());
    expect(screen.getByTestId('receipt-pick-marked').textContent).toBe('2 receipts · €100.00, as paid');
    // nothing is attached before the press
    {
      const { db } = await demoRepo();
      expect((await db.receiptLinks.toArray()).filter((l) => l.txId === 'pay-order')).toHaveLength(0);
      db.close();
    }
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    const { db } = await demoRepo();
    await waitFor(async () => {
      const held = (await db.receiptLinks.toArray()).filter((l) => l.txId === 'pay-order').map((l) => l.receiptId);
      expect(held.sort()).toEqual([ORDER_A, ORDER_B].sort());
    }, { timeout: 5000 });
    db.close();
  }, 30_000);

  const BOL = 'rcp2:bol:demo_conn_bol:b1';

  async function seedOneReceiptTwoPayments(linked: boolean) {
    const { db, repo } = await demoRepo();
    const feed = await seedShopReceipt(repo, 'demo_conn_bol', 'bol', BOL, { date: '2026-05-29', totalCents: 15733, merchant: 'bol.com' });
    await repo.upsert('transaction', 'demo_space', 'pay1', { accountId: 'demo_main', date: '2026-05-29', amountCents: -10000, currency: 'EUR', merchant: 'bol.com', catId: 'groceries', needsReview: 0 });
    await repo.upsert('transaction', 'demo_space', 'pay2', { accountId: 'demo_main', date: '2026-05-30', amountCents: -5733, currency: 'EUR', merchant: 'bol.com', catId: 'groceries', needsReview: 0 });
    if (linked) await seedLink(repo, BOL, feed, { txId: 'pay1', alsoTxIds: ['pay2'] });
    db.close();
  }

  it('one receipt, two payments (user 2026-10-08): the sheet says where a receipt already sits, picking it there too keeps it on both', async () => {
    await openFirstTx();
    await seedOneReceiptTwoPayments(false);
    cleanup();
    renderApp('/transactions/pay1');
    fireEvent.click(await screen.findByTestId('receipt-empty', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId(`receipt-pick-${BOL}`));
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    await waitFor(() => expect(screen.getByTestId('receipt-card').textContent).toContain('bol.com'), { timeout: 5000 });

    cleanup();
    renderApp('/transactions/pay2');
    fireEvent.click(await screen.findByTestId('receipt-empty', {}, { timeout: 5000 }));
    await screen.findByTestId('receipt-pick-sheet');
    expect(screen.queryByTestId(`receipt-pick-${BOL}`)).toBeNull();
    const note = await screen.findByTestId(`receipt-pick-all-${BOL}-attached`);
    expect(note.textContent).toContain('Attached to');
    expect(note.textContent).toContain('bol.com');
    expect(note.textContent).toMatch(/€[1-9]/);
    fireEvent.click(screen.getByTestId(`receipt-pick-all-${BOL}`));
    fireEvent.click(screen.getByTestId('receipt-pick-confirm'));
    await waitFor(() => expect(screen.getByTestId('receipt-card').textContent).toContain('bol.com'), { timeout: 5000 });

    const { db } = await demoRepo();
    await waitFor(async () => {
      const link = (await db.receiptLinks.toArray()).find((l) => l.receiptId === BOL);
      expect(link?.txId).toBe('pay1');
      expect(link?.alsoTxIds).toEqual(['pay2']);
    }, { timeout: 5000 });
    db.close();

    cleanup();
    renderApp('/receipts');
    await screen.findByTestId('screen-receipts');
    const several = await screen.findByTestId(`receipt-multi-${BOL}`, {}, { timeout: 5000 });
    expect(several.querySelector('[aria-hidden="true"]:not(i)')?.textContent).toBe('2');
    expect(several.querySelector('.sr-only')?.textContent).toBe('Attached to 2 transactions');
    fireEvent.click(screen.getByTestId(`receipt-row-${BOL}`));
    await screen.findByTestId('screen-receipt');
    await screen.findByTestId('receipt-linked-pay1', {}, { timeout: 5000 });
    expect(screen.getByTestId('receipt-linked-pay2')).toBeTruthy();
    expect(screen.getByTestId('receipt-delete').textContent).toBe('Unlink receipt');
  }, 30_000);

  it('opened from one of its payments, the receipt detaches from that one only — the other keeps it', async () => {
    await openFirstTx();
    await seedOneReceiptTwoPayments(true);
    cleanup();
    renderApp('/transactions/pay2');
    fireEvent.click(await screen.findByTestId('receipt-card', {}, { timeout: 5000 }));
    await screen.findByTestId('screen-receipt');
    await screen.findByTestId('receipt-linked-pay1', {}, { timeout: 5000 });
    expect(screen.queryByTestId('receipt-linked-pay2')).toBeNull();
    expect(screen.getByTestId('receipt-delete').textContent).toBe('Detach from this transaction');
    fireEvent.click(screen.getByTestId('receipt-delete'));
    fireEvent.click(screen.getByTestId('receipt-delete'));
    await screen.findByTestId('receipt-empty', {}, { timeout: 5000 });

    const { db } = await demoRepo();
    await waitFor(async () => {
      const link = (await db.receiptLinks.toArray()).find((l) => l.receiptId === BOL);
      expect(link?.deleted).toBe(0);
      expect(link?.txId).toBe('pay1');
      expect(link?.alsoTxIds ?? null).toBeNull();
    }, { timeout: 5000 });
    db.close();
  }, 25_000);

  it('#648: a receipt deleted where it lives says first how many transactions it is on, then goes from every one of them', async () => {
    await openFirstTx();
    await seedOneReceiptTwoPayments(true);
    cleanup();
    renderApp(`/connections/receipts/${BOL}`);
    await screen.findByTestId('receipt-view-total', {}, { timeout: 5000 });
    expect(screen.queryByTestId('receipt-delete-impact')).toBeNull();
    fireEvent.click(screen.getByTestId('receipt-delete'));
    expect((await screen.findByTestId('receipt-delete-impact')).textContent).toContain('2 transactions');
    fireEvent.click(screen.getByTestId('receipt-delete'));
    await screen.findByTestId('screen-connection-receipts', {}, { timeout: 5000 });

    const { db } = await demoRepo();
    await waitFor(async () => {
      expect((await db.receipts.get(BOL))?.deleted).toBe(1);
      expect((await db.receiptLinks.toArray()).find((l) => l.receiptId === BOL)?.deleted).toBe(1);
    }, { timeout: 5000 });
    db.close();
  }, 25_000);

  /** a photo on dm101 whose lines are known; answers the receipt's id and its picture's */
  async function readPhotoOnPayment() {
    const { router } = renderApp('/transactions/dm101');
    await screen.findByTestId('receipt-empty');
    await attachPhoto();
    const { db, repo } = await demoRepo();
    const link = (await repo.store.bySpace('receiptLink', 'demo_space')).find((l) => l.txId === 'dm101' && l.deleted === 0)!;
    const fileId = (await repo.store.get('receipt', link.receiptId))!.imageId!;
    await repo.upsert('receipt', 'demo_space', link.receiptId, {
      totalCents: 2310,
      items: [
        { name: 'Halfvolle melk', totalCents: 1000 },
        { name: 'Chocolade', totalCents: 800 },
        { name: 'Brood', totalCents: 760 },
        { name: 'Bonus', totalCents: -250, kind: 'discount' },
      ],
    });
    db.close();
    return { receiptId: link.receiptId, fileId, router };
  }

  it('#648: once a photo is read, its owner can delete the photo with two taps — the receipt and its lines stay, the picture is gone everywhere', async () => {
    const { receiptId, fileId } = await readPhotoOnPayment();
    fireEvent.click(await screen.findByTestId('receipt-card'));
    await screen.findByTestId('screen-receipt');
    const door = await screen.findByTestId('receipt-photo-delete', {}, { timeout: 5000 });
    expect(door.textContent).toBe('Delete the photo');
    expect(screen.queryByTestId('receipt-photo-gone')).toBeNull();
    fireEvent.click(door);
    expect(screen.getByTestId('receipt-photo-delete').textContent).toBe('Delete the photo for good');
    fireEvent.click(screen.getByTestId('receipt-photo-delete'));

    await screen.findByTestId('receipt-photo-gone', {}, { timeout: 5000 });
    expect(screen.queryByTestId('receipt-photo-cleanup')).toBeNull();
    expect(screen.getByText('Chocolade')).toBeTruthy();
    const { db, repo } = await demoRepo();
    await waitFor(async () => {
      const receipt = await repo.store.get('receipt', receiptId);
      expect(receipt).toMatchObject({ deleted: 0, totalCents: 2310 });
      expect(receipt?.items).toHaveLength(4);
      expect(receipt?.imageId ?? null).toBeNull();
      // emptied as well as removed: the picture leaves every device's copy, not only the list
      expect(await repo.store.get('receiptFile', fileId)).toMatchObject({ deleted: 1, dataUrl: '' });
    });
    db.close();
  }, 20_000);

  it('#648: with “delete it once I use the reading”, applying a photo’s lines to its payment deletes the photo; the lines and the categories stay', async () => {
    const { setReceiptPhotoCleanup } = await import('./receiptAi');
    setReceiptPhotoCleanup('verified');
    const { receiptId } = await readPhotoOnPayment();
    fireEvent.click(await screen.findByTestId('receipt-categorise'));
    await screen.findByTestId('receiptcats-sheet');
    fireEvent.click(screen.getByTestId('receiptcats-tick-1'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click(await screen.findByTestId('catpicker-sweets'));
    fireEvent.click(screen.getByTestId('receiptcats-apply'));

    await waitFor(() => expect(screen.getByTestId('tx-detail-categories').textContent).toMatch(/Treats.*7\.22/));
    const { db, repo } = await demoRepo();
    await waitFor(async () => {
      const receipt = await repo.store.get('receipt', receiptId);
      expect(receipt?.imageId ?? null).toBeNull();
      expect(receipt?.items).toHaveLength(4);
    });
    db.close();
  }, 20_000);

  it('#648: with “delete it when the reading adds up”, a reading whose lines make the printed total takes its photo by itself', async () => {
    const api = await import('@/lib/api');
    const receiptAi = await import('./receiptAi');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue({
      state: 'ok',
      until: null,
      receipt: {
        merchant: 'Albert Heijn',
        date: '2026-11-12',
        currency: 'EUR',
        totalCents: 328,
        reconciled: true,
        lines: [
          { name: 'Halfvolle melk', quantity: 1, unitCents: 129, totalCents: 129, kind: 'item', result: 'none', key: null },
          { name: 'Volkoren brood', quantity: 1, unitCents: 199, totalCents: 199, kind: 'item', result: 'none', key: null },
        ],
      },
    });
    receiptAi.setReceiptAiChoice('yes');
    receiptAi.setReceiptPhotoCleanup('certain');
    try {
      await openFirstTx();
      fireEvent.click(await attachPhoto());
      await screen.findByTestId('screen-receipt');
      fireEvent.click(await screen.findByTestId('receipt-ai-read'));
      await screen.findByText('Volkoren brood');
      await screen.findByTestId('receipt-photo-gone', {}, { timeout: 5000 });
      expect(screen.queryByTestId('receipt-photo-delete')).toBeNull();
    } finally {
      caps.mockRestore();
      read.mockRestore();
    }
  }, 20_000);

  it('#648: what a reading does to its photo follows the standing choice — only a reading that adds up, and only under “certain”, deletes it', async () => {
    const { keepRead } = await import('./keepRead');
    const { setReceiptPhotoCleanup } = await import('./receiptAi');
    const run = async (mode: 'off' | 'verified' | 'certain', reading: { reconciled: boolean; totalCents: number; items: ReceiptRow['items'] }) => {
      setReceiptPhotoCleanup(mode);
      const ops = { setRead: vi.fn(async () => undefined), removePhoto: vi.fn(async () => undefined) };
      const fileBy = vi.fn(async () => true);
      const entry = { kind: 'link', data: { id: 'r1', spaceId: 'demo_space' }, txIds: ['t1'] } as unknown as ReceiptEntry;
      await keepRead(ops as unknown as ReceiptOps, fileBy, entry, { ...reading, items: reading.items ?? [], lineCats: {} });
      expect(ops.setRead).toHaveBeenCalledTimes(1);
      expect(fileBy).toHaveBeenCalledWith('t1');
      return ops.removePhoto.mock.calls.length;
    };
    const items = [{ name: 'Melk', totalCents: 129 }];
    expect(await run('certain', { reconciled: true, totalCents: 129, items })).toBe(1);
    expect(await run('certain', { reconciled: false, totalCents: 129, items })).toBe(0);
    expect(await run('certain', { reconciled: true, totalCents: 0, items })).toBe(0);
    expect(await run('certain', { reconciled: true, totalCents: 129, items: [] })).toBe(0);
    expect(await run('verified', { reconciled: true, totalCents: 129, items })).toBe(0);
    expect(await run('off', { reconciled: true, totalCents: 129, items })).toBe(0);
  });

  it('#648: the app icon’s “Scan a receipt” lands on a scan screen; an uploaded picture becomes one of the person’s scans and its screen opens', async () => {
    renderApp('/scan');
    await screen.findByTestId('screen-receipt-scan');
    fireEvent.change(screen.getByTestId('receipt-scan-upload-file'), { target: { files: [new File(['x'], 'bon.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(await screen.findByTestId('receipt-scan-shots-done'));
    await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
    await screen.findByTestId('receipt-facts');

    const { db, repo } = await demoRepo();
    const { DEMO_SCANS_FEED_ID } = await import('@/application/storeFeed');
    const scans = (await repo.store.bySpace('receipt', DEMO_SCANS_FEED_ID)).filter((r) => r.deleted === 0);
    expect(scans).toHaveLength(1);
    // #797: its total is not known until it is typed or read — never a 0
    expect(scans[0]).toMatchObject({ source: 'photo', totalCents: null });
    // one picture is written as a receipt always was
    expect(scans[0].moreImageIds).toBeUndefined();
    expect((await repo.store.get('receiptFile', scans[0].imageId ?? ''))?.dataUrl).toBe(FAKE_PHOTO);
    db.close();
  }, 20_000);

  it('#748: a receipt opened straight from a scan offers the next one; the scan screen takes its place, and Done ends the run', async () => {
    const { downscaleImage } = await import('@/lib/image');
    vi.mocked(downscaleImage).mockImplementation(async (file) => `data:image/jpeg;base64,${btoa((file as File).name)}`);
    try {
      const { router } = renderApp('/scan');
      const scan = async (name: string) => {
        await screen.findByTestId('screen-receipt-scan');
        fireEvent.change(screen.getByTestId('receipt-scan-upload-file'), { target: { files: [new File(['x'], `${name}.jpg`, { type: 'image/jpeg' })] } });
        fireEvent.click(await screen.findByTestId('receipt-scan-shots-done'));
        await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
        return router.state.location.pathname;
      };
      const first = await scan('first');
      fireEvent.click(await screen.findByTestId('receipt-scan-next'));
      const second = await scan('second');
      expect(second).not.toBe(first);
      const { db, rows } = await liveScans();
      expect(rows).toHaveLength(2);
      db.close();

      fireEvent.click(await screen.findByTestId('receipt-scan-finish'));
      await screen.findByTestId('screen-receipts', {}, { timeout: 5000 });

      // a receipt opened from the list is no scan: it has no such bar
      void router.navigate({ to: '/receipts/$receiptId', params: { receiptId: rows[0].id } });
      await screen.findByTestId('receipt-facts', {}, { timeout: 5000 });
      expect(screen.queryByTestId('receipt-scan-bar')).toBeNull();
    } finally {
      vi.mocked(downscaleImage).mockImplementation(async () => FAKE_PHOTO);
    }
  }, 25_000);

  it('#722: a long receipt is gathered in parts — six at most, any can go again — and kept as ONE receipt with its pictures in order', async () => {
    const { downscaleImage } = await import('@/lib/image');
    const part = (name: string) => new File([name], `${name}.jpg`, { type: 'image/jpeg' });
    const stored = (name: string) => `data:image/jpeg;base64,${btoa(name)}`;
    vi.mocked(downscaleImage).mockImplementation(async (file) => stored((file as File).name.replace('.jpg', '')));
    try {
      renderApp('/scan');
      await screen.findByTestId('screen-receipt-scan');
      fireEvent.change(screen.getByTestId('receipt-scan-upload-file'), { target: { files: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map(part) } });
      await screen.findByTestId('receipt-scan-shot-5');
      expect(screen.queryByTestId('receipt-scan-shot-6')).toBeNull();
      expect(screen.getByTestId('receipt-scan-shots-hint').textContent).toContain('6 pictures at most');
      expect(screen.queryByTestId('receipt-scan-upload')).toBeNull();

      fireEvent.click(screen.getByTestId('receipt-scan-shot-remove-1'));
      await waitFor(() => expect(screen.queryByTestId('receipt-scan-shot-5')).toBeNull());
      expect(screen.getByTestId('receipt-scan-upload').textContent).toBe('Add another picture');
      // nothing is kept before the person says so
      const { db, repo } = await demoRepo();
      const { DEMO_SCANS_FEED_ID } = await import('@/application/storeFeed');
      expect((await repo.store.bySpace('receipt', DEMO_SCANS_FEED_ID)).filter((r) => r.deleted === 0)).toHaveLength(0);

      fireEvent.click(screen.getByTestId('receipt-scan-shots-done'));
      await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
      await screen.findByTestId('receipt-picture-4');
      const scans = (await repo.store.bySpace('receipt', DEMO_SCANS_FEED_ID)).filter((r) => r.deleted === 0);
      expect(scans).toHaveLength(1);
      const ids = [scans[0].imageId ?? '', ...(scans[0].moreImageIds ?? [])];
      const files = await Promise.all(ids.map((id) => repo.store.get('receiptFile', id)));
      expect(files.map((file) => file?.dataUrl)).toEqual(['p1', 'p3', 'p4', 'p5', 'p6'].map(stored));
      db.close();
    } finally {
      vi.mocked(downscaleImage).mockImplementation(async () => FAKE_PHOTO);
    }
  }, 20_000);

  it('#648: in the native shell the scan screen opens the camera by itself, and the photo taken becomes a scan', async () => {
    const getPhoto = vi.fn(() => Promise.resolve({ base64String: btoa('img'), format: 'jpeg' }));
    const shell = globalThis as { Capacitor?: unknown };
    shell.Capacitor = { isNativePlatform: () => true, Plugins: { Camera: { getPhoto } } };
    try {
      renderApp('/scan');
      // #722: the picture waits for more parts, or for the one tap that keeps it
      fireEvent.click(await screen.findByTestId('receipt-scan-shots-done', {}, { timeout: 8000 }));
      await screen.findByTestId('screen-receipt', {}, { timeout: 8000 });
      expect(getPhoto).toHaveBeenCalledTimes(1);
      expect(getPhoto).toHaveBeenCalledWith(expect.objectContaining({ source: 'CAMERA' }));
    } finally {
      delete shell.Capacitor;
    }
  }, 20_000);

  it('#723: the shortcut used again while the scan screen is still open opens the camera again', async () => {
    // the camera put away without a picture leaves the scan screen standing
    const getPhoto = vi.fn().mockRejectedValueOnce(new Error('cancelled')).mockResolvedValue({ base64String: btoa('img'), format: 'jpeg' });
    const shell = globalThis as { Capacitor?: unknown };
    shell.Capacitor = { isNativePlatform: () => true, Plugins: { Camera: { getPhoto } } };
    try {
      const { router } = renderApp('/scan?at=1');
      await screen.findByTestId('screen-receipt-scan');
      await waitFor(() => expect(getPhoto).toHaveBeenCalledTimes(1));
      void router.navigate({ to: '/scan', search: { at: '2' } });
      await screen.findByTestId('receipt-scan-shot-0', {}, { timeout: 8000 });
      expect(getPhoto).toHaveBeenCalledTimes(2);
    } finally {
      delete shell.Capacitor;
    }
  }, 20_000);

  it('#721: a picture is retaken — Back closes the sheet; the new picture takes the old one’s place on the same receipt, its lines and its payment stay', async () => {
    const { downscaleImage } = await import('@/lib/image');
    const stored = (name: string) => `data:image/jpeg;base64,${btoa(name)}`;
    vi.mocked(downscaleImage).mockImplementation(async (file) => stored((file as File).name.replace('.jpg', '')));
    try {
      const { router } = renderApp('/transactions/dm101');
      fireEvent.click(await screen.findByTestId('receipt-empty'));
      fireEvent.change(await screen.findByTestId('receipt-file'), { target: { files: [new File(['x'], 'old.jpg', { type: 'image/jpeg' })] } });
      fireEvent.click(await screen.findByTestId('receipt-shots-done'));
      fireEvent.click(await screen.findByTestId('receipt-card', {}, { timeout: 5000 }));
      await screen.findByTestId('screen-receipt');
      const { db, repo } = await demoRepo();
      const link = (await repo.store.bySpace('receiptLink', 'demo_space')).find((l) => l.txId === 'dm101' && l.deleted === 0)!;
      const oldFile = (await repo.store.get('receipt', link.receiptId))!.imageId!;
      await repo.upsert('receipt', 'demo_space', link.receiptId, { items: [{ name: 'Chocolade', totalCents: 800 }] });
      await screen.findByText('Chocolade');

      fireEvent.click(await screen.findByTestId('receipt-retake'));
      await screen.findByTestId('receipt-retake-sheet');
      expect(router.state.location.search).toMatchObject({ retake: '1' });
      router.history.back();
      await waitFor(() => expect(router.state.location.search).not.toHaveProperty('retake'));

      fireEvent.click(screen.getByTestId('receipt-retake'));
      fireEvent.change(await screen.findByTestId('receipt-retake-file'), { target: { files: [new File(['x'], 'new.jpg', { type: 'image/jpeg' })] } });
      const done = await screen.findByTestId('receipt-retake-shots-done');
      // no reader here: nothing is read, so nothing that was read is replaced
      expect(done.textContent).toBe('Replace the picture');
      fireEvent.click(done);

      await waitFor(() => expect(screen.getByTestId('receipt-picture').querySelector('img')?.getAttribute('src')).toBe(stored('new')), { timeout: 5000 });
      // the sheet's step is left the way Back leaves it
      await waitFor(() => expect(router.state.location.search).not.toHaveProperty('retake'));
      expect(screen.getByText('Chocolade')).toBeTruthy();
      const receipt = await repo.store.get('receipt', link.receiptId);
      expect(receipt).toMatchObject({ deleted: 0, items: [{ name: 'Chocolade', totalCents: 800 }] });
      expect(receipt?.imageId).not.toBe(oldFile);
      // the old picture is emptied as well as removed: it leaves every device and the server's log
      expect(await repo.store.get('receiptFile', oldFile)).toMatchObject({ deleted: 1, dataUrl: '' });
      expect((await repo.store.get('receiptLink', link.id))?.deleted).toBe(0);
      expect((await repo.store.bySpace('activity', 'demo_space')).some((row) => row.kind === 'receiptRetake')).toBe(true);
      db.close();
    } finally {
      vi.mocked(downscaleImage).mockImplementation(async () => FAKE_PHOTO);
    }
  }, 20_000);

  it('#721: with a reader, a retake on a read receipt asks first — Cancel keeps the old picture and its lines; Replace reads the new pictures, whose lines take the old ones’ place', async () => {
    const api = await import('@/lib/api');
    const receiptAi = await import('./receiptAi');
    const { downscaleImage } = await import('@/lib/image');
    const part = (name: string) => new File([name], `${name}.jpg`, { type: 'image/jpeg' });
    const stored = (name: string) => `data:image/jpeg;base64,${btoa(name)}`;
    vi.mocked(downscaleImage).mockImplementation(async (file) => stored((file as File).name.replace('.jpg', '')));
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue({
      state: 'ok',
      until: null,
      receipt: {
        merchant: null,
        date: null,
        currency: 'EUR',
        totalCents: 450,
        reconciled: true,
        lines: [{ name: 'Bruine bonen', quantity: 1, unitCents: 450, totalCents: 450, kind: 'item', result: 'none', key: null }],
      },
    });
    receiptAi.setReceiptAiChoice('yes');
    try {
      const { receiptId, fileId, router } = await readPhotoOnPayment();
      fireEvent.click(await screen.findByTestId('receipt-card'));
      await screen.findByTestId('screen-receipt');
      await screen.findByText('Chocolade');
      const retake = async () => {
        fireEvent.click(await screen.findByTestId('receipt-retake'));
        fireEvent.change(await screen.findByTestId('receipt-retake-upload-file'), { target: { files: [part('top'), part('bottom')] } });
        await screen.findByTestId('receipt-retake-shot-1');
        const done = screen.getByTestId('receipt-retake-shots-done');
        expect(done.textContent).toBe('Read receipt');
        fireEvent.click(done);
        return screen.findByTestId('receipt-retake-replace-ask');
      };

      expect((await retake()).textContent).toContain('corrections you made by hand go too');
      fireEvent.click(screen.getByTestId('receipt-retake-replace-no'));
      await waitFor(() => expect(router.state.location.search).not.toHaveProperty('retake'));
      const { db, repo } = await demoRepo();
      expect((await repo.store.get('receipt', receiptId))?.imageId).toBe(fileId);
      expect(read).not.toHaveBeenCalled();
      expect(screen.getByText('Chocolade')).toBeTruthy();

      await retake();
      fireEvent.click(screen.getByTestId('receipt-retake-replace-yes'));
      await screen.findByText('Bruine bonen', {}, { timeout: 5000 });
      expect(screen.queryByText('Chocolade')).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0][0]).toEqual([stored('top'), stored('bottom')]);
      const receipt = await repo.store.get('receipt', receiptId);
      expect(receipt).toMatchObject({ deleted: 0, totalCents: 450 });
      expect(receipt?.moreImageIds).toHaveLength(1);
      expect(await repo.store.get('receiptFile', fileId)).toMatchObject({ deleted: 1, dataUrl: '' });
      db.close();
    } finally {
      vi.mocked(downscaleImage).mockImplementation(async () => FAKE_PHOTO);
      caps.mockRestore();
      read.mockRestore();
    }
  }, 25_000);

  it('#725: the history names what a receipt went on — a scan is one line that names its shop once read; a photo on a payment and taking it off name the payment', async () => {
    const api = await import('@/lib/api');
    const receiptAi = await import('./receiptAi');
    const { scanActivityId } = await import('@/application/receipts');
    const { txTitle } = await import('@/lib/text');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue({
      state: 'ok',
      until: null,
      receipt: {
        merchant: 'Corner Shop',
        date: '2026-11-12',
        currency: 'EUR',
        totalCents: 450,
        reconciled: true,
        lines: [{ name: 'Bruine bonen', quantity: 1, unitCents: 450, totalCents: 450, kind: 'item', result: 'none', key: null }],
      },
    });
    receiptAi.setReceiptAiChoice('yes');
    try {
      // #726: two different pictures — the same one is kept once
      const { downscaleImage } = await import('@/lib/image');
      vi.mocked(downscaleImage).mockImplementation(async (file) => `data:image/jpeg;base64,${btoa((file as File).name)}`);
      renderApp('/scan');
      await screen.findByTestId('screen-receipt-scan');
      fireEvent.change(screen.getByTestId('receipt-scan-upload-file'), { target: { files: [new File(['x'], 'scan.jpg', { type: 'image/jpeg' })] } });
      fireEvent.click(await screen.findByTestId('receipt-scan-shots-done'));
      await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
      const { db, repo } = await demoRepo();
      const { DEMO_SCANS_FEED_ID } = await import('@/application/storeFeed');
      const [scan] = (await repo.store.bySpace('receipt', DEMO_SCANS_FEED_ID)).filter((r) => r.deleted === 0);
      const lineId = scanActivityId(scan.id);
      await waitFor(async () => expect(await repo.store.get('activity', lineId)).toMatchObject({ kind: 'receiptScan', deleted: 0 }));
      expect((await repo.store.get('activity', lineId))?.detail).toBeUndefined();

      fireEvent.click(await screen.findByTestId('receipt-ai-read'));
      await screen.findByText('Bruine bonen', {}, { timeout: 5000 });
      await waitFor(async () => expect((await repo.store.get('activity', lineId))?.detail).toBe('Corner Shop'));
      const lines = (await repo.store.bySpace('activity', 'demo_space')).filter((r) => r.deleted === 0 && r.kind.startsWith('receipt'));
      // one line per scan: the reading completes it, it adds none
      expect(lines.map((r) => r.kind)).toEqual(['receiptScan']);
      db.close();

      cleanup();
      renderApp('/transactions/dm101');
      await screen.findByTestId('receipt-empty');
      const card = await attachPhoto();
      const check = await demoRepo();
      const payment = (await check.repo.store.get('transaction', 'dm101'))!;
      const named = async (kind: string) => (await check.repo.store.bySpace('activity', 'demo_space')).find((r) => r.deleted === 0 && r.kind === kind)?.detail;
      await waitFor(async () => expect(await named('receiptAdd')).toBe(txTitle(payment)));

      fireEvent.click(card);
      fireEvent.click(await screen.findByTestId('receipt-delete'));
      fireEvent.click(screen.getByTestId('receipt-delete'));
      await screen.findByTestId('receipt-empty');
      await waitFor(async () => expect(await named('receiptRemove')).toBe(txTitle(payment)));
      check.db.close();
    } finally {
      const { downscaleImage } = await import('@/lib/image');
      vi.mocked(downscaleImage).mockImplementation(async () => FAKE_PHOTO);
      caps.mockRestore();
      read.mockRestore();
    }
  }, 25_000);

  /** #726: a reader that reads every picture as the same made-up receipt */
  async function readAs(over: { time?: string | null; number?: string | null; lines?: number[] } = {}) {
    const api = await import('@/lib/api');
    const receiptAi = await import('./receiptAi');
    const caps = vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true });
    const amounts = over.lines ?? [450];
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue({
      state: 'ok',
      until: null,
      receipt: {
        merchant: 'Corner Shop',
        date: '2026-11-12',
        time: over.time === undefined ? '14:32' : over.time,
        number: over.number === undefined ? '1187' : over.number,
        currency: 'EUR',
        totalCents: amounts.reduce((sum, cents) => sum + cents, 0),
        reconciled: true,
        lines: amounts.map((cents, index) => ({ name: `Line ${index + 1}`, quantity: 1, unitCents: cents, totalCents: cents, kind: 'item' as const, result: 'none' as const, key: null })),
      },
    });
    receiptAi.setReceiptAiChoice('yes');
    return () => {
      caps.mockRestore();
      read.mockRestore();
    };
  }

  /** a scan kept before: what an earlier reading made of it */
  async function seedKeptScan(fields: Partial<ReceiptRow>) {
    const { db, repo } = await demoRepo();
    const { DEMO_SCANS_FEED_ID } = await import('@/application/storeFeed');
    await repo.upsert('receipt', DEMO_SCANS_FEED_ID, 'scan-kept', { source: 'photo', date: '2026-11-12', merchant: 'Corner Shop', totalCents: 450, currency: 'EUR', ...fields });
    db.close();
  }

  async function liveScans() {
    const { db, repo } = await demoRepo();
    const { DEMO_SCANS_FEED_ID } = await import('@/application/storeFeed');
    const rows = (await repo.store.bySpace('receipt', DEMO_SCANS_FEED_ID)).filter((row) => row.deleted === 0);
    return { db, repo, rows };
  }

  /** a scan of a picture with this name, read on its own screen; answers the new scan's id */
  async function scanAndRead(name: string): Promise<string> {
    fireEvent.change(await screen.findByTestId('receipt-scan-upload-file'), { target: { files: [new File([name], `${name}.jpg`, { type: 'image/jpeg' })] } });
    fireEvent.click(await screen.findByTestId('receipt-scan-shots-done'));
    await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
    const { db, rows } = await liveScans();
    db.close();
    const fresh = rows.find((row) => row.id !== 'scan-kept' && !row.items?.length)!;
    fireEvent.click(await screen.findByTestId('receipt-ai-read'));
    return fresh.id;
  }

  it('#726: the same picture scanned twice is kept once — the second time says which receipt holds it and opens it', async () => {
    const { router } = renderApp('/scan');
    await screen.findByTestId('screen-receipt-scan');
    const scan = async () => {
      fireEvent.change(await screen.findByTestId('receipt-scan-upload-file'), { target: { files: [new File(['x'], 'bon.jpg', { type: 'image/jpeg' })] } });
      fireEvent.click(await screen.findByTestId('receipt-scan-shots-done'));
    };
    await scan();
    await screen.findByTestId('screen-receipt', {}, { timeout: 5000 });
    void router.navigate({ to: '/scan' });
    await screen.findByTestId('screen-receipt-scan');
    await scan();

    expect((await screen.findByTestId('receipt-scan-twin', {}, { timeout: 5000 })).textContent).toContain('Already scanned');
    // the step is ready for the next receipt
    expect(screen.queryByTestId('receipt-scan-shot-0')).toBeNull();
    const { db, rows } = await liveScans();
    expect(rows).toHaveLength(1);
    db.close();
    fireEvent.click(screen.getByTestId('receipt-scan-twin-open'));
    await screen.findByTestId('screen-receipt');
    expect(router.state.location.pathname).toBe(`/receipts/${rows[0].id}`);
  }, 20_000);

  it('#726: a picture already on one payment is not kept again for another — the sheet offers the receipt that holds it', async () => {
    const { router } = renderApp('/transactions/dm101');
    await screen.findByTestId('receipt-empty');
    await attachPhoto();
    const { db, repo } = await demoRepo();
    const first = (await repo.store.bySpace('receiptLink', 'demo_space')).find((l) => l.txId === 'dm101' && l.deleted === 0)!;
    const other = { id: 'dm6' };
    void router.navigate({ to: '/transactions/$txId', params: { txId: other.id } });
    fireEvent.click(await screen.findByTestId('receipt-empty'));
    await openNewReceipt();
    fireEvent.change(await screen.findByTestId('receipt-file'), { target: { files: [new File(['x'], 'bon.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(await screen.findByTestId('receipt-shots-done'));

    await screen.findByTestId('receipt-twin', {}, { timeout: 5000 });
    expect((await repo.store.allRows('receipt')).filter((row) => row.deleted === 0 && row.source === 'photo')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('receipt-twin-use'));
    await screen.findByTestId('receipt-card', {}, { timeout: 5000 });
    await waitFor(async () => {
      const link = await repo.store.get('receiptLink', first.id);
      expect([link?.txId, ...(link?.alsoTxIds ?? [])].sort()).toEqual(['dm101', other.id].sort());
    });
    db.close();
  }, 25_000);

  it('#726: a scan whose reading is a receipt already kept — its number says so — keeps nothing new and opens the one kept, which says so', async () => {
    const restore = await readAs();
    await seedKeptScan({ time: '14:32', number: '1187', reconciled: true, items: [{ name: 'Line 1', totalCents: 450 }] });
    try {
      renderApp('/scan');
      const fresh = await scanAndRead('second');
      expect((await screen.findByTestId('receipt-dup-note', {}, { timeout: 5000 })).getAttribute('data-state')).toBe('same');
      const { db, repo, rows } = await liveScans();
      expect(rows.map((row) => row.id)).toEqual(['scan-kept']);
      // one line per scan: the second scan's says what became of it
      expect(await repo.store.get('activity', `scan:${fresh}`)).toMatchObject({ kind: 'receiptRescan', detail: 'Corner Shop', deleted: 0 });
      db.close();
      fireEvent.click(screen.getByTestId('receipt-dup-note-close'));
      await waitFor(() => expect(screen.queryByTestId('receipt-dup-note')).toBeNull());
    } finally {
      restore();
    }
  }, 25_000);

  it('#748: a reading that lands after the person went on to the next scan goes into the receipt kept before, and leaves them on the scan screen', async () => {
    const restore = await readAs();
    const receiptAi = await import('./receiptAi');
    const reply = await receiptAi.readReceiptPhotos([], 'read-1');
    let land = () => {};
    vi.mocked(receiptAi.readReceiptPhotos).mockImplementation(
      () =>
        new Promise((resolve) => {
          land = () => resolve(reply);
        }),
    );
    await seedKeptScan({ time: '14:32', number: '1187', reconciled: true, items: [{ name: 'Line 1', totalCents: 450 }] });
    try {
      const { router } = renderApp('/scan');
      const before = vi.mocked(receiptAi.readReceiptPhotos).mock.calls.length;
      await scanAndRead('second');
      await waitFor(() => expect(vi.mocked(receiptAi.readReceiptPhotos).mock.calls).toHaveLength(before + 1));
      fireEvent.click(screen.getByTestId('receipt-scan-next'));
      await screen.findByTestId('screen-receipt-scan');
      land();
      await waitFor(
        async () => {
          const { db, rows } = await liveScans();
          db.close();
          expect(rows.map((row) => row.id)).toEqual(['scan-kept']);
        },
        { timeout: 5000 },
      );
      expect(router.state.location.pathname).toBe('/scan');
      expect(screen.getByTestId('screen-receipt-scan')).toBeTruthy();
    } finally {
      restore();
    }
  }, 25_000);

  it('#726: a better second reading — lines where the kept one had none — becomes the kept receipt’s, picture and all', async () => {
    const restore = await readAs({ lines: [129, 249, 72] });
    await seedKeptScan({ time: '14:32', number: '1187' });
    try {
      renderApp('/scan');
      await scanAndRead('better');
      expect((await screen.findByTestId('receipt-dup-note', {}, { timeout: 5000 })).getAttribute('data-state')).toBe('updated');
      await screen.findByText('Line 3');
      const { db, repo, rows } = await liveScans();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: 'scan-kept', time: '14:32', number: '1187', reconciled: true });
      expect(rows[0].items).toHaveLength(3);
      expect(await repo.store.get('receiptFile', rows[0].imageId ?? '')).toMatchObject({ dataUrl: FAKE_PHOTO, deleted: 0 });
      db.close();
    } finally {
      restore();
    }
  }, 25_000);

  it('#726: one shop, one day, one amount and no time or number is only "probably": the person keeps both, or says it is the same', async () => {
    const restore = await readAs({ time: null, number: null });
    await seedKeptScan({ reconciled: true, items: [{ name: 'Line 1', totalCents: 450 }] });
    const { downscaleImage } = await import('@/lib/image');
    vi.mocked(downscaleImage).mockImplementation(async (file) => `data:image/jpeg;base64,${btoa((file as File).name)}`);
    try {
      const { router } = renderApp('/scan');
      const both = await scanAndRead('first');
      expect((await screen.findByTestId('receipt-dup-ask', {}, { timeout: 5000 })).getAttribute('data-state')).toBe('probably');
      // #743: the kept receipt can be looked at first, and the question waits under the look
      fireEvent.click(screen.getByTestId('receipt-dup-look'));
      expect((await screen.findByTestId('receipt-dup-peek-items', {}, { timeout: 5000 })).textContent).toContain('Line 1');
      expect(screen.getByTestId('receipt-dup-peek-head').textContent).toContain('12 November 2026');
      expect(screen.queryByTestId('receipt-dup-peek-attach')).toBeNull();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.getByTestId('receipt-dup-ask')).toBeTruthy();
      fireEvent.click(screen.getByTestId('receipt-dup-both'));
      await waitFor(() => expect(screen.queryByTestId('receipt-dup-ask')).toBeNull());
      let scans = await liveScans();
      // kept both: the new one with its own reading
      expect(scans.rows.find((row) => row.id === both)?.items).toHaveLength(1);
      expect(scans.rows).toHaveLength(2);
      scans.db.close();

      void router.navigate({ to: '/scan' });
      await screen.findByTestId('screen-receipt-scan');
      const same = await scanAndRead('again');
      fireEvent.click(await screen.findByTestId('receipt-dup-same', {}, { timeout: 5000 }));
      expect((await screen.findByTestId('receipt-dup-note', {}, { timeout: 5000 })).getAttribute('data-state')).toBe('same');
      scans = await liveScans();
      expect(scans.rows.map((row) => row.id)).not.toContain(same);
      expect(scans.rows).toHaveLength(2);
      scans.db.close();
    } finally {
      vi.mocked(downscaleImage).mockImplementation(async () => FAKE_PHOTO);
      restore();
    }
  }, 30_000);
});

describe('A kept receipt’s typed total', () => {
  it('is shown and read in the receipt currency own decimals: yen, euro and dinar', async () => {
    const cases = [
      { currency: 'JPY', shown: '1234', typed: '2,500' },
      { currency: 'EUR', shown: '12.34', typed: '25,00' },
      { currency: 'KWD', shown: '1.234', typed: '2,5' },
    ];
    for (const { currency, shown, typed } of cases) {
      cleanup();
      const onSave = vi.fn(async () => undefined);
      render(
        <LangProvider>
          <ReceiptFacts receipt={{ id: 'r-made-up', date: '2026-01-05', totalCents: 1234, merchant: 'Corner shop' }} currency={currency} onSave={onSave} />
        </LangProvider>,
      );
      const amount = screen.getByTestId('receipt-facts-amount') as HTMLInputElement;
      expect(amount.value, currency).toBe(shown);
      fireEvent.change(amount, { target: { value: typed } });
      fireEvent.click(screen.getByTestId('receipt-facts-save'));
      await waitFor(() => expect(onSave, currency).toHaveBeenCalledWith({ date: '2026-01-05', totalCents: 2500, merchant: 'Corner shop' }));
    }
  });

  it('refuses a fraction of a yen', () => {
    cleanup();
    render(
      <LangProvider>
        <ReceiptFacts receipt={{ id: 'r-made-up', date: '2026-01-05', totalCents: 1234, merchant: 'Corner shop' }} currency="JPY" onSave={vi.fn(async () => undefined)} />
      </LangProvider>,
    );
    fireEvent.change(screen.getByTestId('receipt-facts-amount'), { target: { value: '12,5' } });
    expect((screen.getByTestId('receipt-facts-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('#832: a reading that ends while the person types keeps what was typed and fills in the rest; after a save the stored facts show', async () => {
    cleanup();
    const stored = { id: 'r-made-up', date: '2026-01-05', totalCents: null as number | null, merchant: '' };
    const onSave = vi.fn(async () => undefined);
    const shown = (receipt: typeof stored, currency = 'EUR') => (
      <LangProvider>
        <ReceiptFacts receipt={receipt} currency={currency} onSave={onSave} />
      </LangProvider>
    );
    const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
    const view = render(shown(stored));
    fireEvent.change(field('receipt-facts-shop'), { target: { value: 'Corner shop ' } });

    // the reading ends: it found a total and another date
    view.rerender(shown({ ...stored, totalCents: 1234, date: '2026-01-04', merchant: 'CORNER SHOP BV' }));
    expect(field('receipt-facts-shop').value).toBe('Corner shop ');
    expect(field('receipt-facts-amount').value).toBe('12.34');
    expect(field('receipt-facts-date').value).toBe('2026-01-04');

    // the space's currency arrives after the form: the untouched amount is written in it
    view.rerender(shown({ ...stored, totalCents: 1234, date: '2026-01-04', merchant: 'CORNER SHOP BV' }, 'JPY'));
    expect(field('receipt-facts-amount').value).toBe('1234');

    fireEvent.click(screen.getByTestId('receipt-facts-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ date: '2026-01-04', totalCents: 1234, merchant: 'Corner shop' }));
    view.rerender(shown({ ...stored, totalCents: 1234, date: '2026-01-04', merchant: 'Corner shop' }, 'JPY'));
    await waitFor(() => expect(field('receipt-facts-shop').value).toBe('Corner shop'));

    // another receipt in the same place starts afresh
    view.rerender(shown({ id: 'r-made-up-2', date: '2026-02-01', totalCents: 500, merchant: 'Bakery' }, 'JPY'));
    expect(field('receipt-facts-shop').value).toBe('Bakery');
    expect(field('receipt-facts-amount').value).toBe('500');
  });
});

describe('A receipt’s lines', () => {
  /** the reader's answer for a line, said of the line as it stands */
  const said = (item: ReceiptItem, rest: Omit<LineCat, 'of' | 'v'>): LineCat => ({ of: lineMark(item), v: 'c1', ...rest });
  const receiptOf = (items: ReceiptItem[], lineCats: Record<string, LineCat>): ReceiptRow =>
    ({ id: 'r-lines', spaceId: 'demo_space', source: 'mock', date: '2026-07-03', totalCents: 0, items, lineCats, deleted: 0, hlc: '', fieldVersions: {} }) as unknown as ReceiptRow;

  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('a quantity says what it is, in the language’s numbers: a weight or a volume with its unit, a count as 2×, one piece as nothing, a fraction without a unit bare', () => {
    const forms = (lang: Lang) =>
      [
        { qty: 0.75, unit: 'kg' as const },
        { qty: 250, unit: 'g' as const },
        { qty: 1.5, unit: 'l' as const },
        { qty: 330, unit: 'ml' as const },
        { qty: 1, unit: 'kg' as const },
        { qty: 1.23456, unit: 'kg' as const },
        { qty: 2 },
        { qty: 1 },
        { qty: 0.75 },
        {},
      ].map((item) => formatQty(item, lang));
    expect(forms('en')).toEqual(['0.75 kg', '250 g', '1.5 l', '330 ml', '1 kg', '1.235 kg', '2×', '', '0.75', '']);
    expect(forms('nl')).toEqual(['0,75 kg', '250 g', '1,5 l', '330 ml', '1 kg', '1,235 kg', '2×', '', '0,75', '']);
    expect(forms('tr')).toEqual(['0,75 kg', '250 g', '1,5 l', '330 ml', '1 kg', '1,235 kg', '2×', '', '0,75', '']);
  });

  it('a line the connector made itself is named in the app’s language; a shop’s own line keeps its words', async () => {
    const items: ReceiptItem[] = [
      { name: 'Desk lamp', totalCents: 2499 },
      { name: 'receipt.line.shipping', totalCents: 499, kind: 'fee' },
      { name: 'receipt.line.order_discount', totalCents: -300, kind: 'discount' },
      { name: 'receipt.line.unattributed', totalCents: 120, kind: 'unattributed' },
      { name: 'receipt.line.of.the.shop', totalCents: 100 },
    ];
    renderWithData(<ReceiptItems items={items} currency="EUR" />);
    expect((await screen.findByTestId('receipt-item-1')).textContent).toContain('Delivery');
    expect(screen.getByTestId('receipt-item-2').textContent).toContain('Discount on the order');
    expect(screen.getByTestId('receipt-item-3').textContent).toContain('Rest of the total');
    expect(screen.getByTestId('receipt-item-0').textContent).toContain('Desk lamp');
    expect(screen.getByTestId('receipt-item-4').textContent).toContain('receipt.line.of.the.shop');
    expect(screen.getByTestId('receipt-item-1').textContent).not.toContain('receipt.line');
  });

  it('a line’s category stands on a line of its own under its name — the space’s pick over the reader’s answer — and its quantity beside the amount', async () => {
    const items: ReceiptItem[] = [
      { name: 'Crumb tart', totalCents: 1299 },
      { name: 'Chickpeas 400g', qty: 2, unitCents: 89, totalCents: 178 },
      { name: 'Apples', qty: 0.75, unit: 'kg', unitCents: 300, totalCents: 225 },
    ];
    const receipt = receiptOf(items, {
      '0': said(items[0], { s: 'cat', k: 'grocerySnacks' }),
      '1': said(items[1], { s: 'cat', k: 'groceryVegetables' }),
      '2': said(items[2], { s: 'none' }),
    });
    // a pick naming a category this space does not have leaves the reader's answer standing
    const chosen = new Map([
      [0, 'sweets'],
      [1, 'c-gone'],
    ]);
    renderWithData(<ReceiptItems items={shownReceipt(receipt).items ?? []} lineCats={receipt.lineCats} chosen={chosen} currency="EUR" />);
    const path = await screen.findByTestId('receipt-item-cat-0');
    expect(path.textContent).toBe('Eating out › Treats');
    // under the name as a block of its own, never beside it however short both are
    expect(path.previousElementSibling?.textContent).toBe('Crumb tart');
    expect(path.className.split(' ')).toContain('flex');
    expect(path.className.split(' ')).not.toContain('inline-flex');
    expect(screen.getByTestId('receipt-item-cat-1').textContent).toBe('Groceries › Vegetables');
    expect(screen.getByTestId('receipt-item-qty-1').textContent).toBe('2×');
    expect(screen.getByTestId('receipt-item-qty-2').textContent).toBe('0.75 kg');
    expect(screen.queryByTestId('receipt-item-qty-0')).toBeNull();
    // no category: no empty second line
    expect(screen.getByTestId('receipt-item-2').querySelectorAll('[data-testid*="item-cat"], [data-testid*="item-spread"]')).toHaveLength(0);
  });

  it('a discount says what it comes off: its line’s category, its lines’ one category, “Spread over N lines”, or “Spread over the receipt”', async () => {
    const items: ReceiptItem[] = [
      { name: 'Crumb tart', totalCents: 1299 },
      { name: 'Cookies', totalCents: 249 },
      { name: 'Wafers', totalCents: 199 },
      { name: 'Chickpeas', totalCents: 89 },
      { name: 'Tea', totalCents: 199 },
      { name: 'Tart bonus', totalCents: -100, kind: 'discount' },
      { name: 'Biscuit deal', totalCents: -50, kind: 'discount' },
      { name: 'Mix deal', totalCents: -40, kind: 'discount' },
      { name: 'Member discount', totalCents: -30 },
      { name: 'Coupon', totalCents: -20, kind: 'discount' },
      { name: 'Bottles back', totalCents: -25, kind: 'deposit' },
      { name: 'Tea deal', totalCents: -10, kind: 'discount' },
    ];
    const receipt = receiptOf(items, {
      '0': said(items[0], { s: 'cat', k: 'grocerySnacks' }),
      '1': said(items[1], { s: 'cat', k: 'grocerySnacks' }),
      '2': said(items[2], { s: 'cat', k: 'grocerySnacks' }),
      '3': said(items[3], { s: 'cat', k: 'groceryVegetables' }),
      '5': said(items[5], { s: 'na', off: [0] }),
      '6': said(items[6], { s: 'na', off: [1, 2] }),
      '7': said(items[7], { s: 'na', off: [2, 3] }),
      '8': said(items[8], { s: 'na', off: 'r' }),
      '10': said(items[10], { s: 'na', off: [0] }),
      '11': said(items[11], { s: 'na', off: [4] }),
    });
    renderWithData(<ReceiptItems items={shownReceipt(receipt).items ?? []} lineCats={receipt.lineCats} chosen={new Map([[0, 'sweets']])} currency="EUR" />);
    // the line it comes off shows the space's pick, and so does the discount
    expect((await screen.findByTestId('receipt-item-cat-5')).textContent).toBe('Eating out › Treats');
    expect(screen.getByTestId('receipt-item-cat-6').textContent).toBe('Groceries › Snacks');
    expect(screen.getByTestId('receipt-item-spread-7').textContent).toBe('Spread over 2 lines');
    expect(screen.getByTestId('receipt-item-spread-8').textContent).toBe('Spread over the receipt');
    // nobody told which lines: the whole receipt, as its money is spread
    expect(screen.getByTestId('receipt-item-spread-9').textContent).toBe('Spread over the receipt');
    // bottles handed back lower what was paid, never one product
    expect(screen.getByTestId('receipt-item-spread-10').textContent).toBe('Spread over the receipt');
    // its one line has no category: nothing to say, as on that line
    expect(screen.queryByTestId('receipt-item-cat-11')).toBeNull();
    expect(screen.queryByTestId('receipt-item-spread-11')).toBeNull();
  });

  it('what a space filed stands for its lines only while the payment still holds what the picks placed', () => {
    const items: ReceiptItem[] = [
      { name: 'Crumb tart', totalCents: 1299 },
      { name: 'Tea', totalCents: 199 },
    ];
    const picks = [{ line: 0, catId: 'sweets', amountCents: 1299 }];
    const filed = { amountCents: -1498, catId: 'groceries', cats: [{ catId: 'sweets', amountCents: 1299 }, { catId: 'groceries', amountCents: 199 }] };
    expect(filedLines(picks, items, filed)).toEqual(new Map([[0, 'sweets']]));
    // moved to one category by hand: the lines read the reader's answers again, as the categorise sheet opens with them
    expect(filedLines(picks, items, { amountCents: -1498, catId: 'groceries' })).toBeUndefined();
    expect(filedLines(picks, items, undefined)).toBeUndefined();
    expect(filedLines(undefined, items, filed)).toBeUndefined();
  });

  it('the space’s pick shows on the transaction’s card, on the receipt’s screen and in its look from the picker; outside the space the reader’s answer', async () => {
    const RCP = 'rcp2:ah:demo_conn_ah:lines';
    const items: ReceiptItem[] = [
      { name: 'Crumb tart', totalCents: 1299 },
      { name: 'Chickpeas 400g', qty: 2, unitCents: 89, totalCents: 178 },
      { name: 'Tart bonus', totalCents: -100, kind: 'discount' },
    ];
    const lineCats = {
      '0': said(items[0], { s: 'cat', k: 'grocerySnacks' }),
      '1': said(items[1], { s: 'cat', k: 'groceryVegetables' }),
      '2': said(items[2], { s: 'na', off: [0] }),
    };
    const { db, repo } = await demoRepo();
    const feed = await seedShopReceipt(repo, 'demo_conn_ah', 'ah', RCP, { totalCents: 1377, merchant: 'Corner Shop', items, lineCats });
    await repo.upsert('transaction', 'demo_space', 'pay-lines', {
      accountId: 'demo_main',
      date: '2026-07-03',
      amountCents: -1377,
      currency: 'EUR',
      merchant: 'Corner Shop',
      catId: 'groceries',
      needsReview: 0,
      cats: [
        { catId: 'sweets', amountCents: 1199 },
        { catId: 'groceries', amountCents: 178 },
      ],
    });
    await seedLink(repo, RCP, feed, { txId: 'pay-lines', picks: { 'pay-lines': [{ line: 0, catId: 'sweets', amountCents: 1199 }] } });
    db.close();

    renderApp('/transactions/pay-lines');
    await screen.findByTestId('receipt-card-items', {}, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('receipt-card-item-cat-0').textContent).toBe('Eating out › Treats'));
    expect(screen.getByTestId('receipt-card-item-cat-1').textContent).toBe('Groceries › Vegetables');
    expect(screen.getByTestId('receipt-card-item-cat-2').textContent).toBe('Eating out › Treats');
    expect(screen.getByTestId('receipt-card-item-qty-1').textContent).toBe('2×');

    fireEvent.click(screen.getByTestId('receipt-card'));
    await screen.findByTestId('screen-receipt');
    await waitFor(() => expect(screen.getByTestId('receipt-item-cat-0').textContent).toBe('Eating out › Treats'));
    expect(screen.getByTestId('receipt-item-cat-2').textContent).toBe('Eating out › Treats');

    cleanup();
    renderApp('/transactions/pay-lines');
    fireEvent.click(await screen.findByTestId('receipt-change', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId(`receipt-pick-${RCP}-view`));
    await waitFor(() => expect(screen.getByTestId('receipt-pick-peek-item-cat-0').textContent).toBe('Eating out › Treats'));
    expect(screen.getByTestId('receipt-pick-peek-item-cat-1').textContent).toBe('Groceries › Vegetables');

    // the shop's own list knows no space: the reader's answers
    cleanup();
    renderApp(`/connections/receipts/${RCP}`);
    expect((await screen.findByTestId('receipt-item-cat-0', {}, { timeout: 5000 })).textContent).toBe('Groceries › Snacks');
    expect(screen.getByTestId('receipt-item-cat-2').textContent).toBe('Groceries › Snacks');
  }, 30_000);
});

describe('#797: a receipt’s figures as they are known', () => {
  const row = (id: string, fields: Partial<ReceiptRow>): ReceiptRow =>
    ({ id, spaceId: 'demo_space', source: 'mock', date: '2026-07-03', merchant: 'Made-up Market', deleted: 0, hlc: '', fieldVersions: {}, ...fields }) as unknown as ReceiptRow;
  const lines: ReceiptItem[] = [
    { name: 'Made-up loaf', totalCents: 250 },
    { name: 'Made-up olives', totalCents: null },
    { name: 'Made-up honey', qty: 2, unitCents: 225, totalCents: 450, sure: 'est' },
  ];

  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('a stated total as it is; a worked-out one with ≈ and why; one not known as a dash with words, never 0,00', async () => {
    renderWithData(<ReceiptBody receipt={shownReceipt(row('r-stated', { totalCents: 700 }))} currency="EUR" />);
    expect((await screen.findByTestId('receipt-view-total')).textContent).toBe('€7.00');

    cleanup();
    renderWithData(<ReceiptBody receipt={shownReceipt(row('r-est', { totalCents: 700, totalSure: 'est', reconciled: false, items: lines }))} currency="EUR" />);
    const estimated = await screen.findByTestId('receipt-view-total');
    expect(estimated.textContent).toMatch(/^≈ €7\.00/);
    expect(estimated.textContent).toContain('Worked out from the lines');
    // a total worked out was never checked against the lines: nothing to tell
    expect(screen.queryByTestId('receipt-unreconciled')).toBeNull();

    cleanup();
    renderWithData(<ReceiptBody receipt={shownReceipt(row('r-none', { totalCents: null, items: lines }))} currency="EUR" />);
    const missing = await screen.findByTestId('receipt-view-total');
    expect(missing.textContent).toContain('—');
    expect(missing.textContent).toContain('Not known');
    expect(missing.textContent).not.toMatch(/€/);
    expect(missing.className).not.toMatch(/danger|warning/);
  });

  it('a line without its price shows a dash with words; a worked-out price ≈ with why', async () => {
    renderWithData(<ReceiptItems items={lines} currency="EUR" />);
    const missing = await screen.findByTestId('receipt-item-amount-1');
    expect(missing.textContent).toBe('—Not known');
    expect(screen.getByTestId('receipt-item-amount-2').textContent).toBe('≈ €4.50, Worked out, not stated');
    expect(screen.getByTestId('receipt-item-amount-0').textContent).toBe('€2.50');
  });

  it('a reading writes the total it found with its mark, leaves the total alone when it found none, and a typed total is stated', async () => {
    const { useReceiptOps } = await import('@/application/receipts');
    const { useData } = await import('@/app/data');
    let ops: ReceiptOps | undefined;
    let data: ReturnType<typeof useData> | undefined;
    function Probe() {
      ops = useReceiptOps();
      data = useData();
      return null;
    }
    renderWithData(<Probe />);
    await waitFor(() => expect(ops && data).toBeTruthy());
    const at = { id: 'r-photo', spaceId: 'demo_space' };
    await data!.repo.upsert('receipt', 'demo_space', 'r-photo', { source: 'photo', date: '2026-07-03', totalCents: 1500 });
    const read = { lineCats: {}, reconciled: false };
    const stored = () => data!.store.get('receipt', 'r-photo');

    await ops!.setRead(at, { ...read, items: [{ name: 'Made-up figs', totalCents: 1400, sure: 'est' }], totalCents: 1400, totalSure: 'est' });
    expect(await stored()).toMatchObject({ totalCents: 1400, totalSure: 'est', items: [{ name: 'Made-up figs', totalCents: 1400, sure: 'est' }] });
    // a check never made is no failed check: the field is cleared
    expect([undefined, null]).toContain((await stored())?.reconciled);

    await ops!.setRead(at, { ...read, items: [{ name: 'Made-up figs', totalCents: null }], totalCents: null });
    expect(await stored()).toMatchObject({ totalCents: 1400, items: [{ name: 'Made-up figs', totalCents: null }] });

    await ops!.setRead(at, { lineCats: {}, reconciled: true, items: [{ name: 'Made-up figs', totalCents: 1450 }], totalCents: 1450 });
    expect(await stored()).toMatchObject({ totalCents: 1450, reconciled: true });
    expect([undefined, null]).toContain((await stored())?.totalSure);

    await data!.repo.upsert('receipt', 'demo_space', 'r-photo', { totalSure: 'est' });
    await ops!.setOwnFacts(at, { totalCents: 1475 });
    expect(await stored()).toMatchObject({ totalCents: 1475 });
    expect([undefined, null]).toContain((await stored())?.totalSure);
  });

  it('a scan kept before with 0 for “no amount yet” shows its total as not known, on its page and in the list', async () => {
    const scan = row('r-scan', { source: 'photo', totalCents: 0 });
    renderWithData(<ReceiptBody receipt={shownReceipt(scan)} currency="EUR" />);
    expect((await screen.findByTestId('receipt-view-total')).textContent).toContain('Not known');
    cleanup();
    renderWithData(<ReceiptList items={[{ receipt: scan }]} onOpen={() => undefined} empty={null} />);
    expect((await screen.findByTestId('receipt-total-r-scan')).textContent).toBe('—Not known');
  });

  it('in the list a total not known is a dash, and a search by an amount’s digits leaves it out', async () => {
    const items = [{ receipt: row('r-a', { totalCents: null }) }, { receipt: row('r-b', { totalCents: 1250, totalSure: 'est', date: '2026-07-02' }) }];
    renderWithData(<ReceiptList items={items} onOpen={() => undefined} empty={null} />);
    expect((await screen.findByTestId('receipt-total-r-a')).textContent).toContain('Not known');
    expect(screen.getByTestId('receipt-total-r-b').textContent).toMatch(/^≈ €12\.50/);
    fireEvent.change(screen.getByTestId('receipts-search'), { target: { value: '1250' } });
    await waitFor(() => expect(screen.queryByTestId('receipt-total-r-a')).toBeNull());
    expect(screen.getByTestId('receipt-total-r-b')).toBeTruthy();
  });
});

describe('Receipts (signed-in user, #648)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);
  });

  it('a scan opened in a space that does not read the person’s scans asks to share them; the server is asked, and the scan can then go on a payment', async () => {
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const { scansFeedId } = await import('@/domain/feedIds');
    const scans = scansFeedId(USER_TEST_SUB);
    const seed = new MunniDB(USER_TEST_DB);
    await new Repo(new DexieBackend(seed), new HlcClock('t'), { trackOutbox: false }).upsert('receipt', scans, 'scan-1', { source: 'photo', date: '2026-09-21', totalCents: 788, merchant: 'Corner Shop' });
    seed.close();
    const shared: unknown[] = [];
    renderAppAsUser('/receipts/scan-1', {
      api: {
        // the server grants the person's own scans feed: a device purges a feed the server does not list
        'GET /me/spaces': () => ['s-user', scans],
        'POST /feeds': () => ({ feedSpaceId: scans, owned: true }),
        'POST /spaces/s-user/stores': (body) => {
          shared.push(body);
          return {};
        },
      },
    });
    await screen.findByTestId('receipt-unshared', {}, { timeout: 5000 });
    expect(screen.queryByTestId('receipt-link-tx')).toBeNull();
    fireEvent.click(screen.getByTestId('receipt-share-scans'));
    await screen.findByTestId('receipt-link-tx', {}, { timeout: 5000 });
    expect(screen.queryByTestId('receipt-unshared')).toBeNull();
    expect(shared).toEqual([{ feedSpaceId: scans }]);
    const check = new MunniDB(USER_TEST_DB);
    expect((await check.storeConnLinks.toArray()).filter((l) => l.deleted === 0)).toMatchObject([{ spaceId: 's-user', instanceId: scans, store: 'photo', feedSpaceId: scans }]);
    check.close();
  }, 20_000);

  it('a scan taken while the person’s scans cannot be reached yet says so on the scan screen, and nothing is kept half-way', async () => {
    // no POST /feeds answer: the scans feed was never registered from this device
    renderAppAsUser('/scan');
    await screen.findByTestId('screen-receipt-scan', {}, { timeout: 5000 });
    fireEvent.change(screen.getByTestId('receipt-scan-upload-file'), { target: { files: [new File(['x'], 'bon.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(await screen.findByTestId('receipt-scan-shots-done'));
    await screen.findByTestId('receipt-scan-refused', {}, { timeout: 5000 });
    expect(screen.queryByTestId('screen-receipt')).toBeNull();
    const { MunniDB } = await import('@/db/schema');
    const check = new MunniDB(USER_TEST_DB);
    expect((await check.receipts.toArray()).filter((r) => r.deleted === 0)).toHaveLength(0);
    check.close();
  }, 20_000);
});
