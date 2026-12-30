// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '@/test/harness';
import { useSession } from '@/app/session';
import { DEMO_SPACE_ID } from '@/db/seed';
import { HlcClock } from '@/sync/hlc';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { writeTxTransform } from '@/db/joined';
import { mintId, partMirrorSourceId } from '@/domain/feedIds';
import { lineMark } from '@/domain/receiptLineCats';
import { saveEvent } from '@/application/eventStore';
import { setReviewReturn } from './reviewReturn';
import { shownBalance } from '@/test/balances';

/** #786: a receipt on the row is shown first; the list is behind Change receipt on its sheet */
async function openReceiptList(): Promise<void> {
  fireEvent.click(screen.getByTestId('review-receipt-row'));
  await waitFor(() => expect(screen.queryByTestId('review-receipt-look-change') ?? screen.queryByTestId('review-receipt-sheet')).toBeTruthy());
  const change = screen.queryByTestId('review-receipt-look-change');
  if (change) fireEvent.click(change);
  await screen.findByTestId('review-receipt-sheet');
}

describe('ReviewScreen (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  // #330: the demo cards wear their seeded category, so the split door warns on the first press: walk through to the editor
  const openSplitEditor = async () => {
    fireEvent.click(await screen.findByTestId('review-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue', {}, { timeout: 10_000 }));
    await screen.findByTestId('split-editor');
  };

  it('walks the queue with progress: confirm clears the flag and advances', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    expect(screen.getByText('1 / 3')).toBeTruthy();

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(() => expect(screen.getByText('2 / 3')).toBeTruthy(), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(() => expect(screen.getByText('3 / 3')).toBeTruthy(), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    expect(await screen.findByTestId('review-empty')).toBeTruthy();
  }, 15_000);

  it('#666: beside the sidebar the buttons stand under the room of a full card, not under whatever this card holds', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const room = screen.getByTestId('review-card-room');
    // the card and its bulk strip live inside the kept room; the buttons come after it, so neither moves them
    expect(room.contains(screen.getByTestId('review-card'))).toBe(true);
    expect(room.contains(screen.getByTestId('review-confirm-btn'))).toBe(false);
    expect(room.className).toMatch(/md:min-h-\[\d+px\]/);
    expect(room.nextElementSibling?.contains(screen.getByTestId('review-skip-btn'))).toBe(true);
  });

  it('the outgoing card flies out WITH the next card, never before it (user ss 2026-10-06: the slide played twice on a phone)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const first = screen.getByTestId('review-card').textContent;
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    expect(document.querySelector('.m-card-out')).toBeNull();
    await waitFor(() => expect(screen.getByText('2 / 3')).toBeTruthy(), { timeout: 5000 });
    await waitFor(() => expect(document.querySelector('.m-card-out')).toBeTruthy());
    expect(screen.getByTestId('review-card').textContent).not.toBe(first);
    await waitFor(() => expect(document.querySelector('.m-card-out')).toBeNull(), { timeout: 2000 });
  }, 15_000);

  it('#133 C: no kind row — a ◆ pick asks the counterparty; #228: the card\'s own Counterparty row carries it', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    expect(screen.queryByTestId('review-kind-row')).toBeNull();
    expect(screen.getByTestId('review-counter-row').textContent).toContain('No counter account');

    fireEvent.click(screen.getByTestId('review-category-chip'));
    await screen.findByTestId('part-cats-editor');
    expect(screen.queryByTestId('split-counter-row')).toBeNull();
    expect(screen.queryByTestId('split-type-row')).toBeNull();
    fireEvent.click(screen.getByTestId('part-cat-0'));
    await screen.findByTestId('speccat-savingDeposit');
    // #133: a regular account's outgoing row sees exactly one saving sub; Take out and Fees live on the pot's own ledger
    expect(screen.queryByTestId('catpicker-savingWithdraw')).toBeNull();
    expect(screen.queryByTestId('catpicker-savingFees')).toBeNull();
    expect(screen.queryByTestId('catpicker-savingInterest')).toBeNull();
    fireEvent.click(screen.getByTestId('catpicker-savingDeposit'));

    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Demo Savings'));
    expect(screen.queryByTestId('review-cat-counter-savingDeposit')).toBeNull();
  }, 15_000);

  it('#268: a row-level pick keeps bulk — confirm walks each sibling through its own counter queue', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revpick'), { trackOutbox: false });
    // dated OLDEST so they lead the queue; no category is predicted, so the counterparty may come first (#565)
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rv1', {
      accountId: 'demo_main', date: '2026-01-02', amountCents: -500, currency: 'EUR',
      merchant: 'Weekgeld Sam', needsReview: 1,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rv2', {
      accountId: 'demo_main', date: '2026-01-03', amountCents: -500, currency: 'EUR',
      merchant: 'Weekgeld Sam', needsReview: 1,
    });
    // the pot's twin in another currency: the card's row wears the leg's currency
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rvc', {
      accountId: 'demo_save', date: '2026-01-02', amountCents: 500, currency: 'USD',
      merchant: 'Pot side', catId: 'uncategorized', needsReview: 0,
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rvc2', {
      accountId: 'demo_save', date: '2026-01-03', amountCents: 500, currency: 'EUR',
      merchant: 'Pot side two', catId: 'uncategorized', needsReview: 0,
    });
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await screen.findByTestId('review-bulk');

    fireEvent.click(screen.getByTestId('review-counter-row'));
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Demo Savings'));
    const counterTxRow = await screen.findByTestId('review-countertx-row');
    expect(counterTxRow.textContent).toContain('created on confirm');
    fireEvent.click(counterTxRow);
    // #268: picking the pot's twin neither warns nor silences the bulk; the siblings queue for their own counters
    fireEvent.click((await screen.findByTestId('counter-dup-rvc')).querySelector('button')!);
    await waitFor(() => expect(screen.getByTestId('review-countertx-row').textContent).toContain('Pot side'));
    expect(screen.getByTestId('review-countertx-row').textContent).toContain('$');
    expect(screen.getByTestId('review-countertx-row').textContent).not.toContain('€5');
    expect(screen.queryByTestId('review-pick-warn')).toBeNull();
    expect(screen.getByTestId('review-bulk')).toBeTruthy();
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const context = await screen.findByTestId('counter-queue-context', undefined, { timeout: 10_000 });
    expect(context.textContent).toContain('Weekgeld Sam');
    expect(context.textContent).toContain('1/1');
    // #268: the deck holds behind the queue: the confirmed card stays frozen (no advance, no exit flight)
    expect(screen.getByTestId('review-card').getAttribute('data-held')).toBe('1');
    const heldMeta = screen.getByTestId('review-card-meta').textContent;
    expect(heldMeta).toContain('2 January'); // rv1's own face, not rv2's
    fireEvent.click(screen.getByTestId('counter-queue-why-toggle'));
    expect((await screen.findByTestId('counter-queue-why')).textContent).toContain('needs its own');
    fireEvent.click(screen.getByTestId('counter-queue-why-toggle'));
    expect(screen.queryByTestId('counter-queue-why')).toBeNull();
    // the sibling picks ITS OWN twin (rv1's pick is spoken for)
    fireEvent.click((await screen.findByTestId('counter-dup-rvc2')).querySelector('button')!);
    await waitFor(() => expect(screen.queryByTestId('counter-queue-context')).toBeNull(), { timeout: 10_000 });
    await waitFor(() => {
      expect(screen.getByTestId('review-card').getAttribute('data-held')).toBeNull();
      expect(screen.getByTestId('review-card-meta').textContent).not.toBe(heldMeta);
    }, { timeout: 10_000 });

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const source = await db.transactions.get('rv1');
      expect(source?.needsReview).toBe(0);
      expect(source?.linkedAccountId).toBe('demo_save');
      expect(source?.transferPeerId).toBe('rvc');
      expect((await db.transactions.get('rvc'))?.transferPeerId).toBe('rv1');
      const sibling = await db.transactions.get('rv2');
      expect(sibling?.needsReview).toBe(0);
      expect(sibling?.linkedAccountId).toBe('demo_save');
      expect(sibling?.transferPeerId).toBe('rvc2');
      expect((await db.transactions.get('rvc2'))?.transferPeerId).toBe('rv2');
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('#802: a sibling’s counter pick that fails to save says so on the queue, which stays on that sibling until it lands', async () => {
    // the fill pass would write beside the queue: held off, so the one write that fails is the queue's own
    vi.doMock('@/application/autoFill', async (original) => ({
      ...(await original<typeof import('@/application/autoFill')>()),
      autoFillSpaces: () => Promise.resolve(0),
    }));
    try {
      renderApp('/home');
      await screen.findByTestId('screen-home');
      await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
      const seed = new MunniDB('munni_demo');
      const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revqfail'), { trackOutbox: false });
      for (const [id, date] of [['rq1', '2026-01-02'], ['rq2', '2026-01-03']]) {
        await seedRepo.upsert('transaction', DEMO_SPACE_ID, id, { accountId: 'demo_main', date, amountCents: -700, currency: 'EUR', merchant: 'Pocket money Kim', needsReview: 1 });
      }
      for (const [id, date] of [['rqc1', '2026-01-02'], ['rqc2', '2026-01-03']]) {
        await seedRepo.upsert('transaction', DEMO_SPACE_ID, id, { accountId: 'demo_save', date, amountCents: 700, currency: 'EUR', merchant: `Pot side ${id}`, catId: 'uncategorized', needsReview: 0 });
      }
      seed.close();
      cleanup();
      renderApp('/review');
      await screen.findByTestId('review-card');
      await screen.findByTestId('review-bulk');
      fireEvent.click(screen.getByTestId('review-counter-row'));
      fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
      await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Demo Savings'));
      fireEvent.click(await screen.findByTestId('review-countertx-row'));
      fireEvent.click((await screen.findByTestId('counter-dup-rqc1')).querySelector('button')!);
      await waitFor(() => expect(screen.getByTestId('review-countertx-row').textContent).toContain('Pot side'));
      fireEvent.click(screen.getByTestId('review-bulk-toggle'));
      fireEvent.click(screen.getByTestId('review-confirm-btn'));
      await screen.findByTestId('counter-queue-context', undefined, { timeout: 10_000 });

      const failing = vi.spyOn(Repo.prototype, 'atomic').mockRejectedValueOnce(new Error('the store refused the write'));
      fireEvent.click((await screen.findByTestId('counter-dup-rqc2')).querySelector('button')!);
      expect((await screen.findByTestId('counter-queue-failed')).textContent).toContain('Not saved');
      expect(screen.getByTestId('counter-queue-context').textContent).toContain('1/1');
      failing.mockRestore();

      fireEvent.click((await screen.findByTestId('counter-dup-rqc2')).querySelector('button')!);
      await waitFor(() => expect(screen.queryByTestId('counter-queue-context')).toBeNull(), { timeout: 10_000 });
      const db = new MunniDB('munni_demo');
      await waitFor(async () => {
        const sibling = await db.transactions.get('rq2');
        expect(sibling?.needsReview).toBe(0);
        expect(sibling?.transferPeerId).toBe('rqc2');
      }, { timeout: 8000 });
      db.close();
    } finally {
      vi.doUnmock('@/application/autoFill');
    }
  }, 30_000);

  // #745: seeds a wallet and its rows — a payment there that is the bank row's own purchase (same sign, same cents)
  const seedCounterTwins = async (rows: Record<string, { accountId: string; date: string; merchant: string; review?: boolean }>, counter = 'demo_wallet') => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revauto'), { trackOutbox: false });
    await seedRepo.upsert('account', DEMO_SPACE_ID, 'demo_wallet', { name: 'PayPal', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    for (const [id, row] of Object.entries(rows)) {
      await seedRepo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: row.accountId, date: row.date, amountCents: -1234, currency: 'EUR', merchant: row.merchant,
        ...(row.review ? { needsReview: 1 } : { needsReview: 0, catId: 'groceries' }),
      });
    }
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    fireEvent.click(screen.getByTestId('review-counter-row'));
    fireEvent.click(await screen.findByTestId(`counter-pick-${counter}`));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain(counter === 'demo_wallet' ? 'PayPal' : 'Demo Savings'));
  };

  it('#745: a counter row that is plainly the other side is linked without asking, for the card and for a similar row filed with it', async () => {
    await seedCounterTwins({
      ra1: { accountId: 'demo_main', date: '2026-01-02', merchant: 'Wallet payment', review: true },
      ra2: { accountId: 'demo_main', date: '2026-01-09', merchant: 'Wallet payment', review: true },
      rac: { accountId: 'demo_wallet', date: '2026-01-01', merchant: 'Corner shop' },
      rac2: { accountId: 'demo_wallet', date: '2026-01-10', merchant: 'Book shop' },
    });
    await waitFor(() => expect(screen.getByTestId('review-countertx-row').textContent).toContain('Corner shop'));
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const card = await db.transactions.get('ra1');
      expect(card?.needsReview).toBe(0);
      expect(card?.linkedAccountId).toBe('demo_wallet');
      expect(card?.transferPeerId).toBe('rac');
      expect((await db.transactions.get('rac'))?.transferPeerId).toBe('ra1');
      const sibling = await db.transactions.get('ra2');
      expect(sibling?.needsReview).toBe(0);
      expect(sibling?.transferPeerId).toBe('rac2');
      expect((await db.transactions.get('rac2'))?.transferPeerId).toBe('ra2');
    }, { timeout: 8000 });
    // each row found its own: no sibling was asked, the purchase keeps its category and no new counter row was made
    expect(screen.queryByTestId('counter-queue-context')).toBeNull();
    expect((await db.transactions.get('rac'))?.catId).toBe('groceries');
    const walletRows = (await db.transactions.toArray()).filter((row) => row.accountId === 'demo_wallet' && Math.abs(row.amountCents) === 1234);
    expect(walletRows.map((row) => row.id).sort((a, b) => a.localeCompare(b))).toEqual(['rac', 'rac2']);
    db.close();
  }, 25_000);

  it('#745: the picker\'s own door takes the automatic link off again', async () => {
    await seedCounterTwins({
      rb1: { accountId: 'demo_main', date: '2026-01-02', merchant: 'Wallet payment', review: true },
      rbc: { accountId: 'demo_wallet', date: '2026-01-01', merchant: 'Corner shop' },
    });
    await waitFor(() => expect(screen.getByTestId('review-countertx-row').textContent).toContain('Corner shop'));
    fireEvent.click(screen.getByTestId('review-countertx-row'));
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getByTestId('review-countertx-row').textContent).toContain('created on confirm'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const card = await db.transactions.get('rb1');
      expect(card?.needsReview).toBe(0);
      expect(card?.transferPeerId).toBeTruthy();
      expect(card?.transferPeerId).not.toBe('rbc');
    }, { timeout: 8000 });
    expect((await db.transactions.get('rbc'))?.transferPeerId ?? null).toBeNull();
    db.close();
  }, 25_000);

  it('#745: on an account that is no wallet a payment of the same amount is not taken for the other side', async () => {
    await seedCounterTwins({
      rs1: { accountId: 'demo_main', date: '2026-01-02', merchant: 'Pot top-up', review: true },
      rsc: { accountId: 'demo_save', date: '2026-01-01', merchant: 'Pot fee' },
    }, 'demo_save');
    const row = await screen.findByTestId('review-countertx-row');
    await waitFor(() => expect(row.textContent).toContain('created on confirm'));
    expect(row.textContent).not.toContain('Pot fee');
  }, 25_000);

  it('#268 r2: the bulk list holds only LATER unreviewed siblings — reviewed, current and skipped rows drop out', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revwalk'), { trackOutbox: false });
    // three same-merchant unreviewed rows, oldest first; categorized so Confirm is live
    const base = { accountId: 'demo_main', currency: 'EUR', merchant: 'Metro Market', catId: 'groceries', needsReview: 1 as const };
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rw1', { ...base, date: '2026-01-02', amountCents: -500 });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rw2', { ...base, date: '2026-01-03', amountCents: -600 });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rw3', { ...base, date: '2026-01-04', amountCents: -700 });
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card', undefined, { timeout: 10_000 });

    await waitFor(() => expect(screen.getByTestId('review-bulk-toggle').getAttribute('aria-label')).toContain('2 similar'), { timeout: 10_000 });
    fireEvent.click(screen.getByTestId('review-bulk-expand'));
    await screen.findByTestId('review-bulk-list');
    expect(screen.queryByTestId('review-bulk-rw1')).toBeNull();
    expect(screen.getByTestId('review-bulk-rw2')).toBeTruthy();
    expect(screen.getByTestId('review-bulk-rw3')).toBeTruthy();

    // nothing ticked: the confirm files this card alone
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card-meta').textContent).toContain('3 January'), { timeout: 10_000 });
    await waitFor(() => expect(screen.getByTestId('review-bulk-toggle').getAttribute('aria-label')).toContain('1 similar'), { timeout: 10_000 });
    fireEvent.click(screen.getByTestId('review-bulk-expand'));
    await screen.findByTestId('review-bulk-list', undefined, { timeout: 10_000 });
    expect(screen.queryByTestId('review-bulk-rw1')).toBeNull(); // reviewed — must never ride again
    expect(screen.queryByTestId('review-bulk-rw2')).toBeNull();
    expect(screen.getByTestId('review-bulk-rw3')).toBeTruthy();

    // a skipped card left the deck on purpose: the last card has nobody left to offer, so the bulk row stands down
    fireEvent.click(screen.getByTestId('review-skip-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card-meta').textContent).toContain('4 January'), { timeout: 10_000 });
    await waitFor(() => expect(screen.queryByTestId('review-bulk')).toBeNull(), { timeout: 10_000 });
  }, 30_000);

  it('a row that REMEMBERS its counterparty wears the movement category, and its stored pair is the person\'s to release from the card (user ss 2026-10-05)', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revpair'), { trackOutbox: false });
    // the oldest card: counterparty and pair survived (the memory, another device) but its category did not
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rp1', {
      accountId: 'demo_main', date: '2026-01-01', amountCents: -2500, currency: 'EUR',
      merchant: 'Pot top-up', catId: 'uncategorized', needsReview: 1, linkedAccountId: 'demo_save', transferPeerId: 'rp1peer',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rp1peer', {
      accountId: 'demo_save', date: '2026-01-01', amountCents: 2500, currency: 'EUR',
      merchant: 'Pot side', catId: 'savingDeposit', needsReview: 0, linkedAccountId: 'demo_main', transferPeerId: 'rp1',
    });
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Demo Savings'));
    expect(screen.getByTestId('review-category-chip').textContent).toContain('Set aside');
    const counterTxRow = await screen.findByTestId('review-countertx-row');
    expect(counterTxRow.textContent).toContain('Pot side');
    expect((counterTxRow as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(counterTxRow);
    // the pot is manual: the create door releases the stored pair
    fireEvent.click(await screen.findByTestId('counter-fork-create'));
    await waitFor(() => expect(screen.getByTestId('review-countertx-row').textContent).toContain('created on confirm'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await db.transactions.get('rp1');
      expect(row?.needsReview).toBe(0);
      expect(row?.catId).toBe('savingDeposit');
      expect(row?.transferPeerId ?? null).toBeNull();
      expect((await db.transactions.get('rp1peer'))?.transferPeerId ?? null).toBeNull();
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('dropping the counterparty on the card releases the stored pair on confirm (user ss 2026-10-05)', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revdrop'), { trackOutbox: false });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rp2', {
      accountId: 'demo_main', date: '2026-01-01', amountCents: -1800, currency: 'EUR',
      merchant: 'Mislabelled shop', catId: 'uncategorized', needsReview: 1, linkedAccountId: 'demo_save', transferPeerId: 'rp2peer',
    });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rp2peer', {
      accountId: 'demo_save', date: '2026-01-01', amountCents: 1800, currency: 'EUR',
      merchant: 'Pot side', catId: 'savingDeposit', needsReview: 0, linkedAccountId: 'demo_main', transferPeerId: 'rp2',
    });
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Demo Savings'));
    // not a transfer after all: the counter-transaction row stands empty (#565: disabled, never hidden)
    fireEvent.click(screen.getByTestId('review-counter-row'));
    fireEvent.click(await screen.findByTestId('counter-detach'));
    await waitFor(() => expect((screen.getByTestId('review-countertx-row') as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId('review-countertx-row').textContent).toContain('None');
    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-groceries'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toBe('Groceries'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await db.transactions.get('rp2');
      expect(row?.catId).toBe('groceries');
      expect(row?.linkedAccountId ?? null).toBeNull();
      expect(row?.transferPeerId ?? null).toBeNull();
      expect((await db.transactions.get('rp2peer'))?.transferPeerId ?? null).toBeNull();
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  it('a receipt that fits the card asks on the card — yes attaches it, and the Receipts screen has nothing left to check (user ss 2026-10-05)', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revrcpt'), { trackOutbox: false });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rr1', {
      accountId: 'demo_main', date: '2026-01-01', amountCents: -1316, currency: 'EUR', merchant: 'Albert Heijn 1842', needsReview: 1,
    });
    // the receipt lives in the shop's own feed, which the demo space reads
    const { demoReceiptFeedId } = await import('@/application/storeFeed');
    const { receiptLinkId, storeConnLinkId } = await import('@/domain/feedIds');
    const feed = demoReceiptFeedId('demo_conn_ah');
    const RV = 'rcp2:ah:demo_conn_ah:rv';
    await seedRepo.upsert('storeConnLink', DEMO_SPACE_ID, storeConnLinkId(DEMO_SPACE_ID, 'demo_conn_ah'), { instanceId: 'demo_conn_ah', store: 'ah', displayName: 'Albert Heijn', feedSpaceId: feed });
    await seedRepo.upsert('receipt', feed, RV, { source: 'ah', instanceId: 'demo_conn_ah', date: '2026-01-01', totalCents: 1316, merchant: 'Albert Heijn' });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, RV), { receiptId: RV, feedSpaceId: feed, auto: 0, proposedTxId: 'rr1' });
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    const row = await screen.findByTestId('review-receipt-row');
    expect(row.textContent).toContain('Receipt to check');
    await openReceiptList();
    await screen.findByTestId('review-receipt-proposal');
    fireEvent.click(screen.getByTestId('review-receipt-accept'));
    // both in one wait: between "to check" and attached the row reads nothing for a moment
    await waitFor(() => {
      const text = screen.getByTestId('review-receipt-row').textContent ?? '';
      expect(text).toContain('Albert Heijn');
      expect(text).not.toContain('Receipt to check');
    });
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const link = await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, RV));
      expect(link?.txId).toBe('rr1');
      expect(link?.proposedTxId ?? null).toBeNull();
    });
    db.close();
  }, 20_000);

  it('S6-01: the card says the state of the order it asks about, and asks nothing once that order is cancelled', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revstate'), { trackOutbox: false });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rs1', {
      accountId: 'demo_main', date: '2026-01-01', amountCents: -20_06, currency: 'EUR', merchant: 'MediaMarkt Utrecht', needsReview: 1,
    });
    const { demoReceiptFeedId } = await import('@/application/storeFeed');
    const { receiptLinkId, storeConnLinkId } = await import('@/domain/feedIds');
    const feed = demoReceiptFeedId('demo_conn_mm');
    const ORDER = 'rcp2:mediamarkt-nl:demo_conn_mm:rs';
    await seedRepo.upsert('storeConnLink', DEMO_SPACE_ID, storeConnLinkId(DEMO_SPACE_ID, 'demo_conn_mm'), { instanceId: 'demo_conn_mm', store: 'mediamarkt-nl', displayName: 'MediaMarkt', feedSpaceId: feed });
    await seedRepo.upsert('receipt', feed, ORDER, { source: 'mediamarkt-nl', instanceId: 'demo_conn_mm', date: '2026-01-01', totalCents: 20_06, merchant: 'MediaMarkt', orderState: 'pending' });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, ORDER), { receiptId: ORDER, feedSpaceId: feed, auto: 0, proposedTxId: 'rs1' });
    cleanup();
    renderApp('/review');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toMatch(/MediaMarkt · €20[.,]06 · Pending/), { timeout: 5000 });
    // the line wraps before the state and cuts no fact: a phone in Dutch showed half the word
    const whole = [...screen.getByTestId('review-receipt-row').querySelectorAll('.whitespace-nowrap')].map((el) => el.textContent ?? '');
    expect(whole.some((fact) => fact.startsWith('Pending'))).toBe(true);
    expect(screen.getByTestId('review-receipt-row').querySelector('.truncate')).toBeNull();

    await seedRepo.upsert('receipt', feed, ORDER, { orderState: 'cancelled' });
    seed.close();
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).not.toContain('MediaMarkt'), { timeout: 5000 });
    const link = new MunniDB('munni_demo');
    expect((await link.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, ORDER)))?.txId ?? null).toBeNull();
    link.close();
  }, 20_000);

  it('#712: a receipt in pounds asks on a euro card in pounds', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revgbp'), { trackOutbox: false });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rg1', {
      accountId: 'demo_main', date: '2026-01-01', amountCents: -3060, currency: 'EUR', merchant: 'HARBOUR DELI LONDON', needsReview: 1,
    });
    const { demoReceiptFeedId } = await import('@/application/storeFeed');
    const { receiptLinkId, storeConnLinkId } = await import('@/domain/feedIds');
    const feed = demoReceiptFeedId('demo_conn_harbour');
    const RG = 'rcp2:harbour:demo_conn_harbour:rg';
    await seedRepo.upsert('storeConnLink', DEMO_SPACE_ID, storeConnLinkId(DEMO_SPACE_ID, 'demo_conn_harbour'), { instanceId: 'demo_conn_harbour', store: 'harbour', displayName: 'Harbour Deli', feedSpaceId: feed });
    await seedRepo.upsert('receipt', feed, RG, { source: 'harbour', instanceId: 'demo_conn_harbour', date: '2026-01-01', totalCents: 2400, currency: 'GBP', merchant: 'Harbour Deli' });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, RG), { receiptId: RG, feedSpaceId: feed, auto: 0, proposedTxId: 'rg1' });
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('£24.00'), { timeout: 5000 });
  }, 20_000);

  it('#228 feedback: counter-FIRST from the card row — the pick fills the special category by itself', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revfirst'), { trackOutbox: false });
    // the oldest card wears no category: the counterparty may come first
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'cf1', {
      accountId: 'demo_main', date: '2026-01-01', amountCents: -2500, currency: 'EUR', merchant: 'Onbekende overboeking', catId: 'uncategorized', needsReview: 1,
    });
    seed.close();
    cleanup();
    renderApp('/review');
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('Onbekende overboeking'));
    fireEvent.click(screen.getByTestId('review-counter-row'));
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Demo Savings'));
    expect(screen.getByTestId('review-category-chip').textContent).toContain('Set aside');
    expect(screen.getByTestId('review-countertx-row').textContent).toContain('created on confirm');
  }, 15_000);

  it('#133 C: a loan-family pick creates its loan through the ask and the debt row takes over', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    expect(screen.getByTestId('review-recurring-row')).toBeTruthy();

    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-loanRepayment'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(screen.getByTestId('counter-full-setup'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-loan'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Car loan' } });
    // v2: a loan account's current value is required (it IS the debt)
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '5000' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBeTruthy(), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Car loan'), { timeout: 5000 });

    // #236: no separate debt row, the Counterparty row names the loan
    // a payoff is no recurring cost, so that row stands disabled
    await waitFor(() => expect((screen.getByTestId('review-recurring-row') as HTMLButtonElement).disabled).toBe(true), { timeout: 5000 });
    expect(screen.queryByTestId('review-debt-row')).toBeNull();
  }, 15_000);

  it('#133 E+r5: a ◆ Transfer pick stages nothing until the mandatory ask answers — REGULAR accounts only, no default', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const chipBefore = screen.getByTestId('review-category-chip').textContent;

    // #546: no default bank account answers the mandatory ask; #133: the pot is off the real list
    // the demo has no other regular account
    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-transferOut'));
    await screen.findByTestId('counter-accounts');
    expect(screen.queryByTestId('counter-default')).toBeNull();
    expect(screen.queryByTestId('counter-pick-demo_save')).toBeNull(); // the pot is not a transfer counter (#133)
    await screen.findByTestId('counter-empty');
    fireEvent.keyDown(window, { key: 'Escape' });
    // dismissed: the entry rolls back, an unlinked transfer is unrepresentable
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toBe(chipBefore));

    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click((await screen.findAllByTestId('catpicker-transferOut')).at(-1)!);
    fireEvent.click(await screen.findByTestId('counter-full-setup'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-checking'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Second checking' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    // the account is written first; only then is the ask answered and the form gone
    await waitFor(() => expect(screen.queryByTestId('chooser-acctform-save')).toBeNull(), { timeout: 5000 });
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Transfer Out'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Second checking'));
  }, 15_000);

  it('#133 C/#309: a bare ◆ Confirm REFUSES with the red counterparty field — naming the account answers it', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    // walking away keeps the bare story staged, but it can no longer confirm bare (#309)
    await screen.findByTestId('counter-accounts');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Set aside'));
    expect(screen.getByTestId('review-counter-row').textContent).toContain('No counter account');
    expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false);

    // #309: the click marks the field red instead of silently linking the default
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    expect((await screen.findByTestId('review-counter-required')).textContent).toContain('Counterparty required');
    expect(screen.getByTestId('review-counter-row').className).toContain('ring-negative');
    // #316: the ring draws inset: the row spans the card's full width and the card's overflow-hidden clips a box-edge ring
    expect(screen.getByTestId('review-counter-row').className).toContain('ring-inset');
    expect(screen.getByTestId('review-card')).toBeTruthy();

    fireEvent.click(screen.getByTestId('review-counter-row'));
    // the card's own ask stacks above the editor's (a closed sheet keeps its children)
    fireEvent.click((await screen.findAllByTestId('counter-pick-demo_save')).at(-1)!);
    await waitFor(() => expect(screen.queryByTestId('review-counter-required')).toBeNull());

    // the seed's own savings transfers already name the pot, so only the card's row can tell
    const cardId = screen.getByTestId('review-card').closest('[data-card-id]')!.getAttribute('data-card-id')!;
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await db.transactions.get(cardId);
      expect(row).toMatchObject({ catId: 'savingDeposit', linkedAccountId: 'demo_save', needsReview: 0 });
      const leg = row?.transferPeerId ? await db.transactions.get(row.transferPeerId) : undefined;
      expect(leg?.accountId).toBe('demo_save');
    }, { timeout: 8000 });
    db.close();
  }, 20_000);

  const seedR3 = async (over: { id: string; merchant: string; description?: string; counterIban?: string; withPaypalAccount?: boolean }) => {
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('r3-seed'), { trackOutbox: false });
    if (over.withPaypalAccount) {
      await seedRepo.upsert('account', DEMO_SPACE_ID, 'demo_pp', {
        name: 'PayPal v.oorbeeld@example.nl', type: 'checking', source: 'camt053', currency: 'EUR', balanceCents: 0,
      });
    }
    // a server-style prediction: Transfer Out stamped, no counterparty; oldest date so the queue leads with it
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, over.id, {
      accountId: 'demo_main', date: '2026-01-05', amountCents: -799, currency: 'EUR',
      merchant: over.merchant, description: over.description, counterIban: over.counterIban,
      catId: 'transferOut', needsReview: 1,
    });
    seed.close();
  };

  it('#228 r3: a predicted transfer whose text names a tracked account opens LINKED to it — and confirms without the default', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    await seedR3({
      id: 'tx-r3a',
      merchant: 'PayPal Europe S.a.r.l. et Cie S.C.A',
      description: 'Incasso · Naam: PayPal Europe S.a.r.l. et Cie S.C.A Omschrijving: 1051635911097/PAYPAL',
      counterIban: 'LU89751000135104200E',
      withPaypalAccount: true,
    });
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('PayPal'), { timeout: 5000 });
    expect(screen.getByTestId('review-category-chip').textContent).toContain('Transfer Out');
    expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await db.transactions.get('tx-r3a');
      expect(row).toMatchObject({ catId: 'transferOut', linkedAccountId: 'demo_pp', needsReview: 0 });
    }, { timeout: 8000 });
    db.close();
  }, 15_000);

  it('#228 r3: a predicted transfer with NO nameable account stands down to Uncategorized — the default is not an answer', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    await seedR3({ id: 'tx-r3b', merchant: 'Verzamelbetaling batch 42' });
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Pick a category'), { timeout: 5000 });
    expect(screen.getByTestId('review-category-chip').textContent).not.toContain('Transfer');
    expect(screen.getByTestId('review-counter-row').textContent).toContain('No counter account');
    // Confirm waits for a human decision: no one-tap default link for bare transfers (#228)
    // the tap names the missing category (#410)
    expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await screen.findByTestId('review-cat-required');
  }, 15_000);

  it('a picked category is staged and written on confirm', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const db = new MunniDB('munni_demo');
    const current = (await db.transactions.filter((t) => t.needsReview === 1).toArray())
      .sort((a, b) => a.date.localeCompare(b.date))[0];

    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Coffee'));
    expect((await db.transactions.get(current.id))?.catId).not.toBe('coffee');

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(
      async () => {
        expect(await db.transactions.get(current.id)).toMatchObject({ catId: 'coffee', needsReview: 0 });
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('bulk confirm reaches the other flagged items of the same merchant', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    // bulk1 (2020) becomes the CURRENT card; bulk2 and the demo row are its similar companions
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-rev'), { trackOutbox: false });
    const first = (await db.transactions.filter((t) => t.needsReview === 1).toArray())
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    for (const [id, date] of [['bulk1', '2020-01-15'], ['bulk2', '2020-02-15']] as const) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: first.accountId,
        date,
        amountCents: first.amountCents,
        currency: 'EUR',
        merchant: first.merchant,
        catId: first.catId, // bulk1 IS the card — it needs a ready draft
        needsReview: 1,
      });
    }

    await waitFor(
      () => expect(screen.getByTestId('review-bulk-toggle').getAttribute('aria-label')).toContain('2 similar'),
      { timeout: 5000 },
    );
    fireEvent.click(screen.getByTestId('review-bulk-expand'));
    const bulkList = await screen.findByTestId('review-bulk-list');
    expect(bulkList.className).toContain('overflow-y-auto');
    // nothing comes ticked: the sibling is ticked by hand
    expect(screen.getByTestId('review-bulk').textContent).toContain('none selected');
    fireEvent.click(screen.getByTestId('review-bulk-bulk2'));
    await waitFor(() => expect(screen.getByTestId('review-bulk').textContent).toContain('Also apply to 1 similar'));
    fireEvent.click(screen.getByTestId('tx-row-bulk2'));
    await screen.findByTestId('review-bulk-detail');
    expect(screen.getByTestId('review-bulk-select-all')).toBeTruthy();
    // the async prediction arms the confirm — wait before clicking
    await waitFor(() =>
      expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(
      async () => {
        expect((await db.transactions.get('bulk1'))?.needsReview).toBe(0);
        expect((await db.transactions.get('bulk2'))?.needsReview).toBe(0);
      },
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('a payment a recurring cost counts is not confirmed as a debt payment until it is taken out of the cost', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('rec-debt'), { trackOutbox: false });
    await repo.upsert('account', DEMO_SPACE_ID, 'car', { name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -50_000, openingCents: -50_000 });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-car', { name: 'Car monthly', kind: 'subscription', amountCents: 2_500, every: 'month', dueDay: 7, active: 1 });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'car-pay', {
      accountId: 'demo_main', date: '2020-03-01', amountCents: -2_500, currency: 'EUR', merchant: 'Car people', catId: 'uncategorized', recurringId: 'rec-car', needsReview: 1,
    });
    cleanup();
    renderApp('/review');
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).toContain('Car monthly'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('review-counter-row'));
    fireEvent.click(await screen.findByTestId('counter-pick-car'));
    expect((await screen.findByTestId('review-recurring-held-says')).textContent).toContain('Car monthly');
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    expect(await db.transactions.get('car-pay')).toMatchObject({ recurringId: 'rec-car', needsReview: 1 });

    fireEvent.click(screen.getByTestId('review-recurring-take-out'));
    await waitFor(() => expect(screen.queryByTestId('review-recurring-held')).toBeNull());
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => expect((await db.transactions.get('car-pay'))?.needsReview).toBe(0), { timeout: 5000 });
    expect((await db.transactions.get('car-pay'))?.recurringId ?? null).toBeNull();
    db.close();
  }, 25_000);

  it('a matching recurring cost offers itself and confirm links the payment', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-link'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-nfx', {
      name: 'Netflix',
      kind: 'subscription',
      amountCents: 1399,
      every: 'month',
      dueDay: 7,
      active: 1,
      merchantKey: 'netflix com',
    });
    const iso = '2020-03-01'; // oldest-first queue: an old date makes this the CURRENT card
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-nfx', {
      accountId: 'demo_main',
      date: iso,
      amountCents: -1399,
      currency: 'EUR',
      merchant: 'NETFLIX.COM',
      catId: 'subs',
      needsReview: 1,
    });
    // last month's charge, reviewed long ago and never linked
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-nfx-feb', {
      accountId: 'demo_main',
      date: '2020-02-01',
      amountCents: -1399,
      currency: 'EUR',
      merchant: 'NETFLIX.COM',
      catId: 'subs',
      needsReview: 0,
    });

    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('NETFLIX.COM'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).toContain('Netflix'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(
      async () => expect((await db.transactions.get('tx-nfx'))?.recurringId).toBe('rec-nfx'),
      { timeout: 5000 },
    );
    // the link reaches the other billing cycles once the deck has moved on
    await waitFor(
      async () => expect((await db.transactions.get('tx-nfx-feb'))?.recurringId).toBe('rec-nfx'),
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('the manual picker clears again via "no link", and ArrowRight skips by keyboard', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-manual-2'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-spotify', {
      name: 'Spotify',
      kind: 'subscription',
      amountCents: 1099,
      every: 'month',
      dueDay: 5,
      active: 1,
      merchantKey: 'spotify',
    });
    db.close();

    fireEvent.click(await screen.findByTestId('review-recurring-row', {}, { timeout: 5000 }));
    await screen.findByTestId('recpick-list');
    fireEvent.click(await screen.findByTestId('recpick-rec-spotify', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).toContain('Spotify'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-recurring-row'));
    fireEvent.click(await screen.findByTestId('recpick-none'));
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).not.toContain('Spotify'), { timeout: 5000 });
  }, 15_000);

  it.each(['JPY', 'KWD', 'EUR'])('the recurring picker on a card in %s lists each cost in its own currency, one that names none in the space\'s', async (currency) => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revcur'), { trackOutbox: false });
    // dated OLDEST so it leads the queue
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rv-cur', {
      accountId: 'demo_main', date: '2026-01-01', amountCents: -1234, currency, merchant: 'Hostel', needsReview: 1,
    });
    await seedRepo.upsert('recurring', DEMO_SPACE_ID, 'rec-cur', {
      name: 'Gym', kind: 'subscription', amountCents: 2499, every: 'month', dueDay: 5, active: 1,
    });
    await seedRepo.upsert('recurring', DEMO_SPACE_ID, 'rec-usd', {
      name: 'Cloud', kind: 'subscription', amountCents: 1500, currency: 'USD', every: 'month', dueDay: 6, active: 1,
    });
    seed.close();
    cleanup();
    renderApp('/review');
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('Hostel'), { timeout: 8000 });

    fireEvent.click(await screen.findByTestId('review-recurring-row', {}, { timeout: 5000 }));
    const offered = await screen.findByTestId('recpick-rec-cur', {}, { timeout: 5000 });
    expect(offered.textContent).toContain('€24.99');
    expect(screen.getByTestId('recpick-rec-usd').textContent).toContain('$15.00');
  }, 20_000);

  it('ArrowRight skips the current card from the keyboard', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const before = screen.getByTestId('review-card').textContent;
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).not.toBe(before), { timeout: 5000 });
  }, 15_000);

  it('an event is staged on the card and confirm carries EVERYTHING to the bulk siblings', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-event'), { trackOutbox: false });
    await saveEvent(repo, DEMO_SPACE_ID, 'ev-trip', { name: 'Ski trip', icon: 'party-popper' });
    for (const [id, day] of [['evt-a', '01'], ['evt-b', '02']] as const) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main', date: `2020-01-${day}`, amountCents: -2000, currency: 'EUR',
        merchant: 'APRES SKI BAR', catId: 'entertainment', needsReview: 1,
      });
    }
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('APRES SKI BAR'), { timeout: 5000 });
    await screen.findByTestId('review-bulk');
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));

    fireEvent.click(screen.getByTestId('review-event-row'));
    fireEvent.click(await screen.findByTestId('review-event-ev-trip'));
    await waitFor(() => expect(screen.getByTestId('review-event-row').textContent).toContain('Ski trip'));
    expect((await db.transactions.get('evt-a'))?.eventId).toBeUndefined();

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      expect((await db.transactions.get('evt-a'))?.eventId).toBe('ev-trip');
      expect((await db.transactions.get('evt-b'))?.eventId).toBe('ev-trip');
      expect((await db.transactions.get('evt-b'))?.needsReview).toBe(0);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('a confirm with similar payments ticked lands on all of them or on none', async () => {
    // the fill pass writes beside the person whenever it gets there: held off, so the only writes are the confirm's
    vi.doMock('@/application/autoFill', async (original) => ({
      ...(await original<typeof import('@/application/autoFill')>()),
      autoFillSpaces: () => Promise.resolve(0),
    }));
    try {
      renderApp('/review');
      await screen.findByTestId('review-card');
      const db = new MunniDB('munni_demo');
      const repo = new Repo(new DexieBackend(db), new HlcClock('seed-whole'), { trackOutbox: false });
      for (const [id, day] of [['whole-a', '01'], ['whole-b', '02']] as const) {
        await repo.upsert('transaction', DEMO_SPACE_ID, id, {
          accountId: 'demo_main', date: `2020-01-${day}`, amountCents: -2000, currency: 'EUR',
          merchant: 'CORNER BAKERY', catId: 'groceries', needsReview: 1,
        });
      }
      await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('CORNER BAKERY'), { timeout: 5000 });
      await screen.findByTestId('review-bulk');
      fireEvent.click(screen.getByTestId('review-bulk-toggle'));
      await waitFor(() => expect(screen.getByTestId('review-bulk').textContent).toContain('Also apply to 1 similar'));

      const upsert = Repo.prototype.upsert;
      let refused = 0;
      const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
        if (args[2] !== 'whole-b') return upsert.apply(this, args);
        refused += 1;
        return Promise.reject(new Error('the device is full'));
      } as typeof upsert);
      try {
        fireEvent.click(screen.getByTestId('review-confirm-btn'));
        await waitFor(() => expect(refused).toBe(1), { timeout: 5000 });
        // a write of its own takes its turn after the confirm's
        await db.transaction('rw', db.transactions, async () => undefined);
      } finally {
        failing.mockRestore();
      }
      expect((await db.transactions.get('whole-a'))?.needsReview).toBe(1);
      expect((await db.transactions.get('whole-b'))?.needsReview).toBe(1);
      // said on the card, which stays up; a second confirm lands on both and the deck moves on
      expect((await screen.findByTestId('review-confirm-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
      expect(screen.getByTestId('review-card').textContent).toContain('CORNER BAKERY');
      fireEvent.click(screen.getByTestId('review-confirm-btn'));
      await waitFor(async () => {
        expect((await db.transactions.get('whole-a'))?.needsReview).toBe(0);
        expect((await db.transactions.get('whole-b'))?.needsReview).toBe(0);
      }, { timeout: 5000 });
      await waitFor(() => expect(screen.getByTestId('review-card').textContent).not.toContain('CORNER BAKERY'), { timeout: 5000 });
      expect(screen.queryByTestId('review-confirm-failed')).toBeNull();
      db.close();
    } finally {
      vi.doUnmock('@/application/autoFill');
    }
  }, 20_000);

  it('no auto-match: the manual chip opens the picker and confirm links the choice', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-manual'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-gym', {
      name: 'Gym',
      kind: 'fixed',
      amountCents: 2999,
      every: 'month',
      dueDay: 1,
      active: 1,
      merchantKey: 'basic fit',
    });
    const current = (await db.transactions.filter((t) => t.needsReview === 1).toArray())
      .sort((a, b) => a.date.localeCompare(b.date))[0];

    fireEvent.click(await screen.findByTestId('review-recurring-row'));
    fireEvent.click(await screen.findByTestId('recpick-rec-gym', {}, { timeout: 5000 }));
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).toContain('Gym'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(
      async () => expect((await db.transactions.get(current.id))?.recurringId).toBe('rec-gym'),
      { timeout: 5000 },
    );
    db.close();
  }, 15_000);

  it('the split door opens the VALUES editor — pure money, no category rows (#126 v2)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    await screen.findByTestId('split-label-0');
    expect(screen.queryByTestId('split-cat-0')).toBeNull();
    expect(screen.getByTestId('split-mode-pct')).toBeTruthy();
  });

  it('the part deck: one card expanded, tap to toggle, per-part category staged in place (#126 v2)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    await openSplitEditor();
    fireEvent.click(screen.getByTestId('split-add-row'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '6,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(await screen.findByTestId('split-remainder'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));

    await screen.findByTestId('review-part-deck');
    await screen.findByTestId('deck-cat-0');
    expect(screen.queryByTestId('deck-cat-1')).toBeNull();
    fireEvent.click(screen.getByTestId('deck-part-1'));
    await screen.findByTestId('deck-cat-1');
    expect(screen.queryByTestId('deck-cat-0')).toBeNull();

    fireEvent.click(screen.getByTestId('deck-cat-1'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('deck-cat-1').textContent).toContain('Coffee'));

    fireEvent.change(screen.getByTestId('deck-label-1'), { target: { value: 'Office snacks' } });
    await waitFor(() => expect((screen.getByTestId('deck-label-1') as HTMLInputElement).value).toBe('Office snacks'));

    expect(screen.queryByTestId('deck-kind-row-1')).toBeNull();
    expect(screen.getByTestId('deck-counter-1').textContent).toContain('No counter account');

    fireEvent.click(screen.getByTestId('deck-event-1'));
    await screen.findByTestId('deck-event-list');
    expect(screen.getByTestId('deck-event-create')).toBeTruthy();
    fireEvent.click(screen.getByTestId('deck-event-none'));

    fireEvent.click(screen.getByTestId('deck-rec-1'));
    await screen.findByTestId('deck-rec-list');
    expect(screen.getByTestId('deck-rec-create')).toBeTruthy();
    fireEvent.click(screen.getByTestId('deck-rec-none'));
    expect(screen.getByTestId('deck-rec-1').textContent).toContain('None');

    // each part keeps its own note; blur trims what was typed
    const note = screen.getByTestId('deck-notes-1') as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: ' for the team ' } });
    fireEvent.blur(note);
    await waitFor(() => expect((screen.getByTestId('deck-notes-1') as HTMLTextAreaElement).value).toBe('for the team'));
    fireEvent.click(screen.getByTestId('deck-part-0'));
    await waitFor(() => expect((screen.getByTestId('deck-notes-0') as HTMLTextAreaElement).value).toBe(''));
  }, 15_000);

  it('#251: creating a recurring from a part links THAT part, prefilled from the part', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    // part 1 labeled: the label must seed the form's name
    await openSplitEditor();
    fireEvent.click(screen.getByTestId('split-add-row'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '6,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(await screen.findByTestId('split-remainder'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));
    await screen.findByTestId('review-part-deck');
    fireEvent.click(screen.getByTestId('deck-part-1'));
    fireEvent.change(await screen.findByTestId('deck-label-1'), { target: { value: 'Gym half' } });
    // #331: the part's category rides into the form
    fireEvent.click(screen.getByTestId('deck-cat-1'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('deck-cat-1').textContent).toContain('Coffee'));

    fireEvent.click(screen.getByTestId('deck-rec-1'));
    await screen.findByTestId('deck-rec-list');
    fireEvent.click(screen.getByTestId('deck-rec-create'));
    const name = (await screen.findByTestId('recform-name')) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('Gym half'));
    expect(screen.getByTestId('recform-cat').textContent).toContain('Coffee');
    fireEvent.click(screen.getByTestId('recform-save'));

    await waitFor(() => expect(screen.getByTestId('deck-rec-1').textContent).toContain('Gym half'));
  }, 15_000);

  it('#331: a category picked upfront rides into the quick-created recurring form', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    fireEvent.click(screen.getByTestId('review-category-chip'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Coffee'));

    fireEvent.click(screen.getByTestId('review-recurring-row'));
    await screen.findByTestId('recpick-list');
    fireEvent.click(screen.getByTestId('recpick-create'));
    await screen.findByTestId('recform-name');
    await waitFor(() => expect(screen.getByTestId('recform-cat').textContent).toContain('Coffee'));
  }, 15_000);

  it('#333: the picked recurring\'s own visual replaces the generic circle-arrow on the card row', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-recvis'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-logo', {
      name: 'Spotify', kind: 'subscription', amountCents: 1099, every: 'month', dueDay: 5, active: 1,
      merchantKey: 'spotify', logo: 'data:image/png;base64,abc',
    });
    db.close();
    expect(screen.queryByTestId('review-recurring-visual')).toBeNull();
    fireEvent.click(await screen.findByTestId('review-recurring-row', {}, { timeout: 10_000 }));
    await screen.findByTestId('recpick-list');
    fireEvent.click(await screen.findByTestId('recpick-rec-logo', {}, { timeout: 10_000 }));
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).toContain('Spotify'), { timeout: 10_000 });
    const visual = await screen.findByTestId('review-recurring-visual');
    expect(visual.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,abc');
    fireEvent.click(screen.getByTestId('review-recurring-row'));
    fireEvent.click(await screen.findByTestId('recpick-none'));
    await waitFor(() => expect(screen.queryByTestId('review-recurring-visual')).toBeNull(), { timeout: 10_000 });
  }, 15_000);

  it('#324: a typed note lands with the confirm — and the bulk update carries it to the siblings', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-notes'), { trackOutbox: false });
    // two same-merchant cards, dated oldest so they lead the queue
    for (const [id, day] of [['note-a', '01'], ['note-b', '02']] as const) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, {
        accountId: 'demo_main', date: `2020-02-${day}`, amountCents: -1500, currency: 'EUR',
        merchant: 'PADEL CLUB', catId: 'entertainment', needsReview: 1,
      });
    }
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('PADEL CLUB'), { timeout: 10_000 });
    await screen.findByTestId('review-bulk');
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));

    fireEvent.change(screen.getByTestId('review-notes'), { target: { value: 'Court 4, with Jan' } });
    expect((await db.transactions.get('note-a'))?.notes).toBeUndefined();

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      expect((await db.transactions.get('note-a'))?.notes).toBe('Court 4, with Jan');
      expect((await db.transactions.get('note-b'))?.notes).toBe('Court 4, with Jan');
      expect((await db.transactions.get('note-b'))?.needsReview).toBe(0);
    }, { timeout: 8000 });
    db.close();
  }, 15_000);

  it('a split in percent with a part spread over two categories is filed on a similar payment of another amount too', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-pct'), { trackOutbox: false });
    const row = { accountId: 'demo_main', currency: 'EUR', merchant: 'MADE-UP GARDEN CENTRE', needsReview: 1 as const };
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pct-card', {
      ...row,
      date: '2020-03-01',
      amountCents: -5000,
      catId: 'groceries',
      splits: [
        { id: 'p1', catId: 'groceries', amountCents: 2500, pct: 50, cats: [{ catId: 'groceries', amountCents: 1500 }, { catId: 'coffee', amountCents: 1000 }] },
        { id: 'p2', catId: 'entertainment', amountCents: 2500, pct: 50 },
      ],
    });
    await repo.upsert('transaction', DEMO_SPACE_ID, 'pct-similar', { ...row, date: '2020-03-02', amountCents: -8000, catId: 'groceries' });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('MADE-UP GARDEN CENTRE'), { timeout: 10_000 });
    await screen.findByTestId('review-bulk');
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));
    await waitFor(() => expect(screen.getByTestId('review-bulk').textContent).toContain('Also apply to 1 similar'), { timeout: 10_000 });

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => expect((await db.transactions.get('pct-similar'))?.needsReview).toBe(0), { timeout: 8000 });
    const similar = await db.transactions.get('pct-similar');
    expect(similar?.splits?.map((part) => [part.amountCents, part.pct])).toEqual([
      [4000, 50],
      [4000, 50],
    ]);
    expect(similar?.splits?.[0].cats).toEqual([
      { catId: 'groceries', amountCents: 2400 },
      { catId: 'coffee', amountCents: 1600 },
    ]);
    expect((await db.transactions.get('pct-card'))?.needsReview).toBe(0);
    db.close();
  }, 20_000);

  it('#325, #732: nothing ticked reads as the short none-selected line, never a zero count; a tick and an untick move between them', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-none'), { trackOutbox: false });
    const first = (await db.transactions.filter((t) => t.needsReview === 1).toArray())
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    await repo.upsert('transaction', DEMO_SPACE_ID, 'none-1', {
      accountId: first.accountId, date: '2030-01-01', amountCents: first.amountCents, currency: 'EUR',
      merchant: first.merchant, catId: first.catId, needsReview: 1,
    });
    db.close();
    await waitFor(() => expect(screen.getByTestId('review-bulk').textContent).toContain('Similar found — none selected'), { timeout: 10_000 });
    expect(screen.getByTestId('review-bulk').textContent).not.toContain('0 similar');

    fireEvent.click(screen.getByTestId('review-bulk-toggle'));
    await waitFor(() => expect(screen.getByTestId('review-bulk').textContent).toContain('Also apply to 1 similar'), { timeout: 10_000 });
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));
    await waitFor(() => expect(screen.getByTestId('review-bulk').textContent).toContain('Similar found — none selected'), { timeout: 10_000 });
  }, 15_000);

  it('#732: a card comes up with none of its similar payments ticked; a tick holds on that card only and files just that one', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revtick'), { trackOutbox: false });
    const base = { accountId: 'demo_main', currency: 'EUR', merchant: 'Corner Bakery', catId: 'groceries', needsReview: 1 as const };
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'tk1', { ...base, date: '2026-01-02', amountCents: -310 });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'tk2', { ...base, date: '2026-01-03', amountCents: -320 });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'tk3', { ...base, date: '2026-01-04', amountCents: -330 });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'tk4', { ...base, date: '2026-01-05', amountCents: -340 });
    seed.close();
    cleanup();
    renderApp('/review');
    await waitFor(() => expect(screen.getByTestId('review-bulk-toggle').getAttribute('aria-label')).toContain('3 similar'), { timeout: 10_000 });
    expect(screen.getByTestId('review-bulk').textContent).toContain('none selected');

    fireEvent.click(screen.getByTestId('review-bulk-expand'));
    await screen.findByTestId('review-bulk-list');
    for (const id of ['tk2', 'tk3', 'tk4']) expect(screen.getByTestId(`review-bulk-${id}`).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('review-bulk-toggle').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('review-bulk-tk3'));
    await waitFor(() => expect(screen.getByTestId('review-bulk').textContent).toContain('Also apply to 1 similar'));
    expect(screen.getByTestId('review-bulk-tk3').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card-meta').textContent).toContain('3 January'), { timeout: 10_000 });
    // the next card's own similar payment is not ticked, whatever was ticked on the card before it
    await waitFor(() => expect(screen.getByTestId('review-bulk-toggle').getAttribute('aria-label')).toContain('1 similar'), { timeout: 10_000 });
    expect(screen.getByTestId('review-bulk').textContent).toContain('none selected');
    const db = new MunniDB('munni_demo');
    expect((await db.transactions.get('tk3'))?.needsReview).toBe(0);
    expect((await db.transactions.get('tk4'))?.needsReview).toBe(1);
    db.close();
  }, 30_000);

  it('NO restrictions on a split: even the same special kind twice lands (#126 r7)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    fireEvent.click(screen.getByTestId('split-add-row'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '6,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(await screen.findByTestId('split-remainder'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));

    await screen.findByTestId('review-part-deck');
    fireEvent.click(screen.getByTestId('deck-part-1'));
    fireEvent.click(await screen.findByTestId('deck-cat-1'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await screen.findByTestId('counter-accounts');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.getByTestId('deck-cat-1').textContent).toContain('Set aside'));

    // the same pick on part 0: a repeat is allowed, no warning
    fireEvent.click(screen.getByTestId('deck-part-0'));
    fireEvent.click(await screen.findByTestId('deck-cat-0'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click((await screen.findAllByTestId('catpicker-savingDeposit')).at(-1)!);
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.getByTestId('deck-cat-0').textContent).toContain('Set aside'));
    await waitFor(() => expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false));
  }, 15_000);

  it('a split holds MORE than two parts: pct rows seed the leftover, Done stays armed, the stepper walks the stack (#126 r6)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '50' } });
    fireEvent.blur(amount0);
    // every added row seeds the remaining PERCENTAGE, not a '0,00' euro text
    fireEvent.click(screen.getByTestId('split-add-row'));
    await waitFor(() => expect((screen.getByTestId('split-amount-1') as HTMLInputElement).value).toBe('50'));
    const amount1 = screen.getByTestId('split-amount-1') as HTMLInputElement;
    fireEvent.focus(amount1);
    fireEvent.change(amount1, { target: { value: '30' } });
    fireEvent.blur(amount1);
    fireEvent.click(screen.getByTestId('split-add-row'));
    await waitFor(() => expect((screen.getByTestId('split-amount-2') as HTMLInputElement).value).toBe('20'));
    // three parts, two uncategorized: the shared placeholder must not jam Done
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));

    await screen.findByTestId('review-part-deck');
    await screen.findByTestId('deck-label-0');
    fireEvent.click(screen.getByTestId('deck-part-2'));
    await screen.findByTestId('deck-label-2');
    fireEvent.click(screen.getByTestId('deck-part-1'));
    await screen.findByTestId('deck-label-1');

    // Confirm stays tappable while parts are uncategorized: the tap writes nothing and marks the offenders
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await screen.findByTestId('deck-attention');
    await screen.findByTestId('deck-attn-1');
    await screen.findByTestId('deck-attn-2');
    expect(screen.queryByTestId('deck-attn-0')).toBeNull();
    await screen.findByTestId('review-card');

    fireEvent.click(await screen.findByTestId('deck-cat-1'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.queryByTestId('deck-attn-1')).toBeNull());

    fireEvent.click(screen.getByTestId('deck-part-2'));
    await screen.findByTestId('deck-label-2');
    fireEvent.click(screen.getByTestId('deck-cat-2'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false));
  }, 15_000);

  it('a part spreads its own money across several categories from the deck (#126 r6)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '6,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(screen.getByTestId('split-add-row'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));

    await screen.findByTestId('review-part-deck');
    fireEvent.click(await screen.findByTestId('deck-cat-0'));
    await screen.findByTestId('part-cats-editor');

    // a full-owning row converts between euros and percentages round-trip without drift
    fireEvent.click(screen.getByTestId('part-cat-mode-pct'));
    await waitFor(() => expect((screen.getByTestId('part-cat-amount-0') as HTMLInputElement).value).toBe('100'));
    fireEvent.click(screen.getByTestId('part-cat-mode-amount'));
    await waitFor(() => expect((screen.getByTestId('part-cat-amount-0') as HTMLInputElement).value).toBe('6.00'));

    fireEvent.click(screen.getByTestId('part-cat-add'));
    fireEvent.click(await screen.findByTestId('part-cat-1'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    const spread0 = screen.getByTestId('part-cat-amount-0') as HTMLInputElement;
    fireEvent.focus(spread0);
    fireEvent.change(spread0, { target: { value: '2,00' } });
    fireEvent.blur(spread0);
    fireEvent.click(await screen.findByTestId('part-cat-remainder'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    // #217: the deck shows each category as its own row, value included
    await waitFor(() => expect(screen.getByTestId('deck-cat-0-1').textContent).toContain('Coffee'));
    expect(screen.getByTestId('deck-cat-0-1').textContent).toMatch(/4[.,]00/);
    expect(screen.getByTestId('deck-cat-0').textContent).toMatch(/2[.,]00/);
  }, 15_000);

  it('#133 r3: a ◆ Transfer pick on a PART stages nothing until its mandatory ask answers; dismissal rolls back', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '6,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(screen.getByTestId('split-add-row'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));
    await screen.findByTestId('review-part-deck');
    const catBefore = screen.getByTestId('deck-cat-0').textContent;

    // the mandatory ask opens on the pick, nothing patched; #546: no default account answers; walking away rolls the entry back
    fireEvent.click(await screen.findByTestId('deck-cat-0'));
    fireEvent.click((await screen.findAllByTestId('part-cat-0')).at(-1)!);
    fireEvent.click((await screen.findAllByTestId('catpicker-transferOut')).at(-1)!);
    await screen.findByTestId('counter-accounts');
    expect(screen.queryByTestId('counter-default')).toBeNull();
    expect(screen.queryByTestId('counter-pick-demo_save')).toBeNull(); // the pot is not a transfer counter (#133)
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(() => expect(screen.getByTestId('deck-cat-0').textContent).toBe(catBefore));

    fireEvent.click(screen.getByTestId('deck-cat-0'));
    fireEvent.click(screen.getAllByTestId('part-cat-0').at(-1)!);
    fireEvent.click((await screen.findAllByTestId('catpicker-transferOut')).at(-1)!);
    fireEvent.click(await screen.findByTestId('counter-full-setup'));
    fireEvent.click(await screen.findByTestId('chooser-manual'));
    fireEvent.click(await screen.findByTestId('chooser-accttype-checking'));
    fireEvent.change(await screen.findByTestId('chooser-acctform-name'), { target: { value: 'Second checking' } });
    fireEvent.change(screen.getByTestId('chooser-acctform-balance'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('chooser-acctform-save'));
    // the account is written first; only then is the ask answered and the form gone
    await waitFor(() => expect(screen.queryByTestId('chooser-acctform-save')).toBeNull(), { timeout: 5000 });
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(() => expect(screen.getByTestId('deck-cat-0').textContent).toContain('Transfer Out'));
    await waitFor(() => expect(screen.getByTestId('deck-counter-0').textContent).toContain('Second checking'));
    expect(screen.queryByTestId('deck-cat-counter-0-0')).toBeNull();
    // #133: the row's door asks within the transfer's account types
    // sheets stay mounted in tests, so the door's list is the one the tap adds
    const asked = new Set(screen.getAllByTestId('counter-accounts'));
    fireEvent.click(screen.getByTestId('deck-counter-0'));
    await waitFor(() => expect(screen.getAllByTestId('counter-accounts')).toHaveLength(asked.size + 1));
    const door = screen.getAllByTestId('counter-accounts').find((list) => !asked.has(list))!;
    await waitFor(() => expect(door.textContent).toContain('Second checking'));
    expect(door.querySelector('[data-testid="counter-pick-demo_save"]')).toBeNull();
  }, 15_000);

  it('splitting warns first — the reset waits for the editor\'s Done; cancelling keeps the staged picks (#126 r7, #330)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-splitreset'), { trackOutbox: false });
    await repo.upsert('recurring', DEMO_SPACE_ID, 'rec-yoga', {
      name: 'Yoga studio', kind: 'subscription', amountCents: 2500, every: 'month', dueDay: 3, active: 1, merchantKey: 'yoga',
    });
    db.close();
    fireEvent.click(await screen.findByTestId('review-category-chip'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Coffee'));
    fireEvent.click(screen.getByTestId('review-recurring-row'));
    fireEvent.click(await screen.findByTestId('recpick-rec-yoga', {}, { timeout: 10_000 }));
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).toContain('Yoga studio'));

    fireEvent.click(screen.getByTestId('review-split-row'));
    await screen.findByTestId('split-reset-continue');
    fireEvent.click(screen.getByTestId('split-reset-cancel'));
    expect(screen.queryByTestId('split-label-0')).toBeNull();

    // #330: the reset waits for Done: Escape keeps category and recurring as staged
    // test sheets stay mounted, so the card's rows are the signal
    fireEvent.click(screen.getByTestId('review-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue'));
    await screen.findByTestId('split-label-0');
    expect(screen.getByTestId('review-category-chip').textContent).toContain('Coffee');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('review-category-chip').textContent).toContain('Coffee');
    expect(screen.getByTestId('review-recurring-row').textContent).toContain('Yoga studio');
    expect(screen.queryByTestId('review-part-deck')).toBeNull();

    fireEvent.click(screen.getByTestId('review-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue'));
    await screen.findByTestId('split-label-0');
    fireEvent.click(screen.getByTestId('split-save'));
    // the seeded category stays as the collapse's shape while the staged recurring link is reversed
    await waitFor(() => expect(screen.getByTestId('review-recurring-row').textContent).not.toContain('Yoga studio'));
    expect(screen.getByTestId('review-category-chip').textContent).toContain('Coffee');

    // the collapse left a staged category, so the warning asks once more; the arm rides through to this Done
    fireEvent.click(screen.getByTestId('review-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue'));
    fireEvent.click(await screen.findByTestId('split-add-row'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '6,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(await screen.findByTestId('split-remainder'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));
    await screen.findByTestId('review-part-deck');
  }, 20_000);

  it('#330 r2 (user): the FIRST split press warns when the card only wears its ROW category — and stays silent on a bare card', async () => {
    // #330: the category came with the ROW (imported/predicted fill), nothing user-staged: the first press must warn
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('splitwarn'), { trackOutbox: false });
    // a story-less card dated OLDEST: uncategorized, no counterparty, no note, the one shape that opens directly
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'bare-split', {
      accountId: 'demo_main', date: '2020-01-01', amountCents: -1000, currency: 'EUR',
      merchant: 'Storyless Stall', catId: 'uncategorized', needsReview: 1,
    });
    seed.close();
    cleanup();
    renderApp('/review');
    await screen.findByTestId('review-card');

    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('Storyless Stall'), { timeout: 10_000 });
    fireEvent.click(await screen.findByTestId('review-split-row'));
    await screen.findByTestId('split-editor');
    expect(screen.queryByTestId('split-reset-continue')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(screen.getByTestId('review-skip-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).not.toContain('Storyless Stall'), { timeout: 10_000 });

    // the earlier card's editor stays mounted in tests, so the warning sheet's own button is the signal
    fireEvent.click(screen.getByTestId('review-split-row'));
    await screen.findByTestId('split-reset-continue', {}, { timeout: 10_000 });

    fireEvent.click(screen.getByTestId('split-reset-cancel'));
    expect(screen.getByTestId('review-category-chip').textContent).toContain('Hobby');
  }, 25_000);

  it('the pill fills the FOCUSED field even though its blur restores the stash first (#130 r2)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    fireEvent.click(screen.getByTestId('split-add-row'));
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    const amount1 = (await screen.findByTestId('split-amount-1')) as HTMLInputElement;
    fireEvent.focus(amount1);
    fireEvent.change(amount1, { target: { value: '50' } });
    fireEvent.blur(amount1);
    // focusing row 0 empties it (stash holds 100); pointerdown arms the pill, blur restores 100
    // the click must still fill THIS row (#130)
    const amount0 = screen.getByTestId('split-amount-0') as HTMLInputElement;
    fireEvent.focus(amount0);
    // the empty-for-typing lands one frame after focus (#134 iOS fix)
    await waitFor(() => expect(amount0.value).toBe(''));
    const pill = await screen.findByTestId('split-remainder');
    fireEvent.pointerDown(pill);
    fireEvent.blur(amount0);
    expect(amount0.value).toBe('100'); // the stash restore — the old trap
    fireEvent.click(pill);
    await waitFor(() => expect((screen.getByTestId('split-amount-0') as HTMLInputElement).value).toBe('50'));
    expect((screen.getByTestId('split-amount-1') as HTMLInputElement).value).toBe('50');
  });

  it('the left-to-assign pill fills the EMPTY row, not the last one (#130)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    fireEvent.click(screen.getByTestId('split-add-row'));
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '0' } });
    fireEvent.blur(amount0);
    const amount1 = (await screen.findByTestId('split-amount-1')) as HTMLInputElement;
    fireEvent.focus(amount1);
    fireEvent.change(amount1, { target: { value: '50' } });
    fireEvent.blur(amount1);
    fireEvent.click(await screen.findByTestId('split-remainder'));
    await waitFor(() => expect((screen.getByTestId('split-amount-0') as HTMLInputElement).value).toBe('50'));
    expect((screen.getByTestId('split-amount-1') as HTMLInputElement).value).toBe('50');
    expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a lone 50% row holds Done — the partition must always add up (#126 r3)', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await openSplitEditor();
    fireEvent.click(screen.getByTestId('split-mode-pct'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '50' } });
    fireEvent.blur(amount0);
    // #195: Done stays tappable, the tap refuses in place
    fireEvent.click(screen.getByTestId('split-save'));
    expect(screen.getByTestId('split-editor')).toBeTruthy();
    expect(screen.getByTestId('split-save').getAttribute('aria-invalid')).toBe('true');
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '100' } });
    fireEvent.blur(amount0);
    await waitFor(() => expect(screen.getByTestId('split-save').getAttribute('aria-invalid')).toBe('false'));
  });

  it('splitting stays on the card; amounts clear on focus and restore on blur', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-split'), { trackOutbox: false });
    const iso = '2020-03-01'; // oldest-first queue: an old date makes this the CURRENT card
    await repo.upsert('transaction', DEMO_SPACE_ID, 'tx-split', {
      accountId: 'demo_main',
      date: iso,
      amountCents: -1000,
      currency: 'EUR',
      merchant: 'SPLITCAFE',
      description: 'A very long remittance line that identifies this charge beyond two clamped lines of text',
      catId: 'groceries',
      needsReview: 1,
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('SPLITCAFE'), { timeout: 5000 });

    // the clamp lives on the inner span: display on the button itself killed -webkit-box
    const desc = screen.getByTestId('review-description');
    expect(screen.getByTestId('review-description-text').className).toContain('line-clamp-2');
    fireEvent.click(desc);
    // waitFor: under coverage instrumentation the expand re-render can lag the click
    await waitFor(() => expect(screen.getByTestId('review-description-text').className).not.toContain('line-clamp-2'));

    fireEvent.click(screen.getByTestId('review-category-chip'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(await screen.findByTestId('part-cat-add'));
    // the fresh entry is uncategorized + 0: no third until it is done
    await screen.findByTestId('part-cat-amount-1');
    expect((screen.getByTestId('part-cat-add') as HTMLButtonElement).disabled).toBe(true);
    const amount0 = (await screen.findByTestId('part-cat-amount-0')) as HTMLInputElement;
    expect(amount0.value).toBe('10.00');

    // focus empties the field one frame later (#134 iOS fix); a blank blur restores
    fireEvent.focus(amount0);
    await waitFor(() => expect(amount0.value).toBe(''));
    fireEvent.blur(amount0);
    expect(amount0.value).toBe('10.00');

    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '6,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(await screen.findByTestId('part-cat-remainder'));
    fireEvent.click(screen.getByTestId('part-cat-1'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    fireEvent.click(screen.getByTestId('part-cat-save'));

    // the spread stages: one row per category, no part deck (not a split), recurring/event affordances stay
    await waitFor(() => expect(screen.getByTestId('review-cat-coffee')).toBeTruthy());
    expect(screen.getByTestId('review-cat-groceries')).toBeTruthy();
    expect(screen.queryByTestId('review-part-deck')).toBeNull();
    expect(screen.getByTestId('review-event-row')).toBeTruthy();
    expect(screen.getByTestId('review-card').textContent).toContain('SPLITCAFE');
    expect((await db.transactions.get('tx-split'))?.cats).toBeUndefined();

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      const row = await db.transactions.get('tx-split');
      expect(row?.cats).toEqual([
        { catId: 'groceries', amountCents: 600 },
        { catId: 'coffee', amountCents: 400 },
      ]);
      expect(row?.splits ?? undefined).toBeUndefined();
      expect(row?.catId).toBe('groceries');
      expect(row?.needsReview).toBe(0);
    }, { timeout: 5000 });
    db.close();
  }, 15_000);

  it('#133 r4: a ◆ pick answered with a REAL pot keeps its family category — the link tells the movement', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');

    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-coffee'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Coffee'));
    expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false);

    // the person's category stays the story; the link makes it a movement
    // the view derives transfer from the real counterparty
    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-savingDeposit'));
    await screen.findByTestId('counter-accounts');
    fireEvent.click(await screen.findByTestId('counter-pick-demo_save'));
    await waitFor(() => expect(screen.getAllByTestId('part-cats-editor').at(-1)!.getAttribute('data-counter')).toBe('demo_save'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Set aside'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Demo Savings'));
    expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false);
  }, 15_000);

  it('#275: back from creating a category, the walk keeps its skipped card and reopens the editor on the card it left', async () => {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const db = new MunniDB('munni_demo');
    const deck = (await db.transactions.filter((row) => row.needsReview === 1 && row.spaceId === DEMO_SPACE_ID).toArray())
      .sort((a, b) => a.date.localeCompare(b.date));
    db.close();
    expect(deck.length).toBeGreaterThan(1);
    setReviewReturn({ skippedIds: [deck[0].id], txId: deck[1].id, reopenCats: true });
    cleanup();
    renderApp('/review');
    await screen.findByTestId('part-cats-editor', {}, { timeout: 10_000 });
    expect(screen.getByTestId('review-card-title').textContent).toContain(deck[1].merchant);
  }, 15_000);

  it('skip moves on and the skipped pile can be revisited', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    const firstMerchant = screen.getByTestId('review-card').textContent;

    fireEvent.click(screen.getByTestId('review-skip-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).not.toBe(firstMerchant));

    fireEvent.click(screen.getByTestId('review-skip-btn'));
    fireEvent.click(screen.getByTestId('review-skip-btn'));
    const note = await screen.findByTestId('review-skipped-note');
    expect(note.textContent).toContain('3');
    fireEvent.click(screen.getByTestId('review-reset-skipped'));
    expect(await screen.findByTestId('review-card')).toBeTruthy();

    // leaving review and coming back starts the deck from the top: skips are per-visit, not per-session
    fireEvent.click(screen.getByTestId('review-skip-btn'));
    cleanup();
    renderApp('/review');
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toBe(firstMerchant));
  }, 15_000);
});

// eslint-disable-next-line vitest/no-identical-title -- separate identity
describe('ReviewScreen (user identity, split settlements)', () => {
  it('an incoming amount matching an open settlement offers the transfer chip (SP5)', async () => {
    const { USER_TEST_DB, renderAppAsUser } = await import('@/test/harness');
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);

    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('transaction', 's-user', 'tx-in', {
      accountId: 'a1', date: '2026-07-16', amountCents: 1500, currency: 'EUR',
      merchant: 'A. FRIEND', needsReview: 1,
    });
    db.close();

    const ME = '11111111-1111-1111-1111-111111111111';
    const ANNA = '22222222-2222-2222-2222-222222222222';
    renderAppAsUser('/review', {
      api: {
        'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }),
        'GET /splits': () => [
          { id: 'split-1', name: 'Barcelona', currency: 'EUR', status: 'open', role: 'owner', state: 'active', memberCount: 2, entryCount: 1 },
        ],
        'GET /splits/split-1': () => ({
          split: { id: 'split-1', name: 'Barcelona', currency: 'EUR', status: 'open', role: 'owner', state: 'active' },
          members: [
            { userId: ME, role: 'owner', state: 'active', displayName: 'Me', isMe: true },
            { userId: ANNA, role: 'contributor', state: 'active', displayName: 'Anna', isMe: false },
          ],
          entries: [{
            id: 'e-settle', kind: 'settlement', paidByUserId: ANNA, description: 'settlement',
            amountCents: 1500, date: '2026-07-16', shareMode: 'exact',
            shares: [{ userId: ME, cents: 1500 }], createdBy: ANNA,
          }],
          payments: [],
          requests: null,
          friendInvites: null,
        }),
      },
    });

    const chip = await screen.findByTestId('review-settle-match');
    expect(chip.textContent).toContain('Anna');
    expect(chip.textContent).toContain('Barcelona');

    fireEvent.click(chip);
    // a settlement is money from a person and transfer is strictly account-to-account (R2)
    // so the chip stages received reimbursement
    await waitFor(() =>
      expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      const check = new MunniDB(USER_TEST_DB);
      const tx = await check.transactions.get('tx-in');
      check.close();
      expect(tx).toMatchObject({ catId: 'reimburse', needsReview: 0 });
    });
  }, 15_000);
});

describe('ReviewScreen (own-account transfers)', () => {
  it('a counterparty IBAN that is MY OWN account pre-marks the card as transfer', async () => {
    const { USER_TEST_DB, renderAppAsUser } = await import('@/test/harness');
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);

    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('account', 's-user', 'acct-cc', {
      name: 'Credit card', type: 'credit', source: 'manual', currency: 'EUR',
      iban: 'NL91 ABNA 0417 1643 00',
    });
    await repo.upsert('transaction', 's-user', 'tx-topup', {
      accountId: 'acct-main', date: '2026-07-16', amountCents: -50000, currency: 'EUR',
      merchant: 'CREDITCARD TOPUP', needsReview: 1,
      counterIban: 'NL91ABNA0417164300', // same IBAN, bank formatting differs
    });
    db.close();

    renderAppAsUser('/review', {
      api: { 'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }) },
    });

    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Credit card'));
    expect(screen.queryByTestId('review-own-transfer')).toBeNull();
    expect(screen.queryByTestId('review-cat-counter-transferOut')).toBeNull();

    await waitFor(() =>
      expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      const check = new MunniDB(USER_TEST_DB);
      const tx = await check.transactions.get('tx-topup');
      check.close();
      // a credit counter-account makes a transfer between own accounts
      expect(tx).toMatchObject({ linkedAccountId: 'acct-cc', needsReview: 0 });
    });
  }, 15_000);

  it('#218: the DETACH door opts back out of the auto-transfer — and frees the category choice', async () => {
    const { USER_TEST_DB, renderAppAsUser } = await import('@/test/harness');
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase(USER_TEST_DB);

    const db = new MunniDB(USER_TEST_DB);
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed'), { trackOutbox: false });
    await repo.upsert('account', 's-user', 'acct-cc', {
      name: 'Credit card', type: 'credit', source: 'manual', currency: 'EUR', iban: 'NL91ABNA0417164300',
    });
    await repo.upsert('transaction', 's-user', 'tx-topup', {
      accountId: 'acct-main', date: '2026-07-16', amountCents: -50000, currency: 'EUR',
      merchant: 'CREDITCARD TOPUP', needsReview: 1, counterIban: 'NL91ABNA0417164300',
    });
    db.close();

    renderAppAsUser('/review', {
      api: { 'GET /health': () => ({ status: 'ok', capabilities: {}, protocol: CLIENT_PROTOCOL, minClientProtocol: 1 }) },
    });

    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Credit card'));
    fireEvent.click(screen.getByTestId('review-category-chip'));
    await screen.findByTestId('part-cats-editor');
    // #218: with a credit counter attached the picker narrows to transfer or debt payment
    fireEvent.click(screen.getByTestId('part-cat-0'));
    await screen.findByTestId('catpicker-loanRepayment');
    expect(screen.queryByTestId('catpicker-groceries')).toBeNull();
    fireEvent.click(screen.getByTestId('catpicker-loanRepayment'));
    await waitFor(() => expect(screen.getByTestId('part-cat-0').textContent).toContain('Repaid'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('Credit card'));
    // removing the counterparty resets the category and frees the full picker (#228)
    fireEvent.click(screen.getByTestId('review-counter-row'));
    fireEvent.click(await screen.findByTestId('counter-detach'));
    await waitFor(() => expect(screen.getByTestId('review-counter-row').textContent).toContain('No counter account'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).not.toContain('Repaid'));
    fireEvent.click(screen.getByTestId('review-category-chip'));
    fireEvent.click(await screen.findByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-groceries'));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toBe('Groceries'));
  }, 15_000);
});

describe('the receipt on the review card (user 2026-10-06)', () => {
  /** a card's groups and their rows, top to bottom */
  const rowsIn = (testId: string) =>
    [...screen.getByTestId(testId).querySelectorAll<HTMLElement>('[data-testid*="-group-"], button[data-testid], textarea[data-testid]')]
      .map((el) => el.dataset.testid)
      .filter((id) => !id?.endsWith('-look'));

  const AMAZON = 'rcp2:amazon-nl:demo_conn_amz:a1';
  const COOLBLUE = 'rcp2:coolblue:demo_conn_cb:c1';
  // each shop's receipts live in that connection's own feed
  const AMZ_FEED = 'demo_store_feed:demo_conn_amz';
  const CB_FEED = 'demo_store_feed:demo_conn_cb';
  /** #802: a test that lets the fill pass run drives it: it hears when the pass would write and says when it may */
  let fillPass: ((write: () => Promise<number>) => Promise<number>) | null = null;
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    // the photo setting belongs to whoever is signed in: set before the app starts, it is the demo's
    useSession.setState({ identity: { kind: 'demo' } });
    // the fill pass (#565) writes munni's guess into a waiting row beside the person, whenever it gets there: these
    // tests are about the card before it did, so the pass is held off unless a test drives it
    vi.doMock('@/application/autoFill', async (original) => {
      const real = await original<typeof import('@/application/autoFill')>();
      return {
        ...real,
        autoFillSpaces: (...args: Parameters<typeof real.autoFillSpaces>) => (fillPass ? fillPass(() => real.autoFillSpaces(...args)) : Promise.resolve(0)),
      };
    });
  });
  afterEach(() => {
    fillPass = null;
    vi.doUnmock('@/application/autoFill');
  });

  /** asks for a pass over the demo space and lets it write at once; resolves once it has written */
  async function runFillPass(): Promise<void> {
    let wrote!: () => void;
    const written = new Promise<void>((resolve) => {
      wrote = resolve;
    });
    fillPass = async (write) => {
      const count = await write();
      wrote();
      return count;
    };
    const { requestReviewSuggestions } = await import('@/application/reviewSuggestions');
    requestReviewSuggestions(DEMO_SPACE_ID);
    await written;
    fillPass = null;
  }

  /** files the card by its receipt's first line under Coffee, as a person does on the card */
  async function fileFirstLineAsCoffee(): Promise<void> {
    fireEvent.click(await screen.findByTestId('review-receipt-categorise'));
    await screen.findByTestId('receiptcats-sheet');
    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click((await screen.findAllByTestId('catpicker-coffee')).at(-1)!);
    await waitFor(() => expect(screen.getByTestId('receiptcats-cat-0').textContent).toContain('Coffee'));
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee/));
  }

  async function seedShopsAndCard() {
    renderApp('/home');
    await screen.findByTestId('screen-home');
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revauto'), { trackOutbox: false });
    const { storeConnLinkId } = await import('@/domain/feedIds');
    await seedRepo.upsert('storeConnLink', DEMO_SPACE_ID, storeConnLinkId(DEMO_SPACE_ID, 'demo_conn_amz'), { instanceId: 'demo_conn_amz', store: 'amazon-nl', displayName: 'Amazon', feedSpaceId: AMZ_FEED });
    await seedRepo.upsert('storeConnLink', DEMO_SPACE_ID, storeConnLinkId(DEMO_SPACE_ID, 'demo_conn_cb'), { instanceId: 'demo_conn_cb', store: 'coolblue', displayName: 'Coolblue', feedSpaceId: CB_FEED });
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, { source: 'amazon-nl', instanceId: 'demo_conn_amz', date: '2026-01-09', totalCents: 5956, merchant: 'Amazon.nl' });
    await seedRepo.upsert('receipt', CB_FEED, COOLBLUE, { source: 'coolblue', instanceId: 'demo_conn_cb', date: '2026-01-06', totalCents: 5798, merchant: 'Coolblue' });
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'ra1', {
      accountId: 'demo_main', date: '2026-01-10', amountCents: -5956, currency: 'EUR', merchant: 'Amzn Mktp NL', catId: 'groceries', needsReview: 1,
    });
    seed.close();
    cleanup();
  }

  it('the best-matching receipt is suggested on the card and attached on confirm; the sheet searches every receipt and a pick replaces it', async () => {
    await seedShopsAndCard();
    renderApp('/review');
    await screen.findByTestId('review-card');
    // the oldest card first: the one the Amazon receipt fits to the cent, a day apart
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });
    expect(screen.getByTestId('review-receipt-row').textContent).toContain('suggested');

    await openReceiptList();
    expect(screen.getByTestId(`review-receipt-pick-${AMAZON}`).getAttribute('aria-pressed')).toBe('true');
    // #542: a suggestion is not listed a second time below, and the count is the library's
    expect(screen.getByTestId('review-receipt-pick-list').textContent).toContain('Coolblue');
    expect(screen.queryByTestId(`review-receipt-all-${COOLBLUE}`)).toBeNull();
    expect(screen.getByTestId('review-receipt-count').textContent).toBe('2 in library');
    expect((screen.getByTestId('review-receipt-confirm') as HTMLButtonElement).disabled).toBe(false);
    // #806: the rows are ticks: the suggestion is unticked before another one is ticked in its place
    fireEvent.click(screen.getByTestId(`review-receipt-pick-${AMAZON}`));
    expect((screen.getByTestId('review-receipt-confirm') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('review-receipt-party-coolblue'));
    expect(screen.queryByTestId(`review-receipt-pick-${AMAZON}`)).toBeNull();
    expect(screen.getByTestId('review-receipt-count').textContent).toBe('1 of 2');
    fireEvent.change(screen.getByTestId('review-receipt-search'), { target: { value: '57,98' } });
    // #542: a row is chosen, the button at the foot attaches it
    fireEvent.click(screen.getByTestId(`review-receipt-pick-${COOLBLUE}`));
    expect((screen.getByTestId('review-receipt-confirm') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId(`review-receipt-pick-${COOLBLUE}`).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('review-receipt-confirm'));
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Coolblue'));
    expect(screen.getByTestId('review-receipt-row').textContent).not.toContain('suggested');

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const links = await db.receiptLinks.toArray();
      expect(links.find((l) => l.txId === 'ra1')?.receiptId).toBe(COOLBLUE);
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('#733: a search and a shop chip set in the receipt sheet are gone on the next card — after Skip and after Confirm', async () => {
    await seedShopsAndCard();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });
    const narrowAndClose = async () => {
      await openReceiptList();
      fireEvent.click(screen.getByTestId('review-receipt-party-coolblue'));
      fireEvent.change(screen.getByTestId('review-receipt-search'), { target: { value: 'cool' } });
      expect(screen.getByTestId('review-receipt-party-coolblue').getAttribute('aria-pressed')).toBe('true');
      fireEvent.keyDown(window, { key: 'Escape' });
    };
    const expectUnfiltered = async () => {
      await openReceiptList();
      expect((screen.getByTestId('review-receipt-search') as HTMLInputElement).value).toBe('');
      expect(screen.getByTestId('review-receipt-party-all').getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByTestId('review-receipt-party-coolblue').getAttribute('aria-pressed')).toBe('false');
      fireEvent.keyDown(window, { key: 'Escape' });
    };

    await narrowAndClose();
    const first = screen.getByTestId('review-card-meta').textContent;
    fireEvent.click(screen.getByTestId('review-skip-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card-meta').textContent).not.toBe(first), { timeout: 10_000 });
    await expectUnfiltered();

    await narrowAndClose();
    const second = screen.getByTestId('review-card-meta').textContent;
    await waitFor(() => expect((screen.getByTestId('review-confirm-btn') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card-meta').textContent).not.toBe(second), { timeout: 10_000 });
    await expectUnfiltered();
  }, 30_000);

  it('left alone, the suggestion is attached by the confirm; "No receipt" leaves the card without one', async () => {
    await seedShopsAndCard();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('suggested'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const links = await db.receiptLinks.toArray();
      expect(links.find((l) => l.txId === 'ra1')?.receiptId).toBe(AMAZON);
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('a receipt that says the card’s own amount files it by its lines (#567): the card shows the split before the confirm, the confirm writes it and keeps the lines with the receipt', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revfile'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    // the Amazon receipt's lines, the reader's answer on the beans
    const beans = { name: 'Koffiebonen 1 kg', totalCents: 4000 };
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, {
      items: [beans, { name: 'USB-C kabel', totalCents: 1956 }],
      lineCats: { '0': { of: lineMark(beans), s: 'cat', k: 'coffee', v: 'c1' } },
    });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('suggested'), { timeout: 5000 });
    // the beans as the reader answered, the cable under what the card suggested anyway
    // #711: each row says its main too, and the rest under Groceries › Other reads as Groceries
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee & Cafés · Eating out/));
    expect(screen.getByTestId('review-cats').textContent).toMatch(/Groceries/);
    expect(screen.getByTestId('review-cats').textContent).not.toMatch(/Other/);

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const tx = await db.transactions.get('ra1');
      expect(tx?.needsReview).toBe(0);
      expect(tx?.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
        { catId: 'coffee', amountCents: 4000 },
        { catId: 'groceries', amountCents: 1956 },
      ]);
      const link = await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, AMAZON));
      expect(link?.txId).toBe('ra1');
      expect(link?.picks).toEqual({ ra1: [{ line: 0, catId: 'coffee', amountCents: 4000 }] });
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('#806: two receipts marked on the card are named by count and sum; Confirm writes both links and the filing by their lines in one set, and a write that fails leaves neither', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revtwo'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    // one payment the two shops' receipts make together
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'ra1', { amountCents: -11_754 });
    const cable = { name: 'Made-up cable', totalCents: 5956 };
    const kettle = { name: 'Made-up kettle', totalCents: 5798 };
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, { items: [cable], lineCats: { '0': { of: lineMark(cable), s: 'cat', k: 'coffee', v: 'c1' } } });
    await seedRepo.upsert('receipt', CB_FEED, COOLBLUE, { items: [kettle], lineCats: { '0': { of: lineMark(kettle), s: 'cat', k: 'sweets', v: 'c1' } } });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('117.54'), { timeout: 5000 });
    await openReceiptList();
    fireEvent.click(await screen.findByTestId(`review-receipt-pick-${AMAZON}`));
    fireEvent.click(screen.getByTestId(`review-receipt-pick-${COOLBLUE}`));
    expect(screen.getByTestId('review-receipt-marked').textContent).toBe('2 receipts · €117.54, as paid');
    fireEvent.click(screen.getByTestId('review-receipt-confirm'));
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('2 receipts · €117.54'));
    // filed by the lines of both before the confirm
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee/));
    expect(screen.getByTestId('review-cats').textContent).toMatch(/Treats/);

    const db = new MunniDB('munni_demo');
    const upsert = Repo.prototype.upsert;
    let refused = 0;
    const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
      if (args[0] !== 'receiptLink' || args[2] !== receiptLinkId(DEMO_SPACE_ID, COOLBLUE)) return upsert.apply(this, args);
      refused += 1;
      return Promise.reject(new Error('the device is full'));
    } as typeof upsert);
    try {
      fireEvent.click(screen.getByTestId('review-confirm-btn'));
      await waitFor(() => expect(refused).toBeGreaterThan(0), { timeout: 5000 });
      await db.transaction('rw', db.transactions, async () => undefined);
    } finally {
      failing.mockRestore();
    }
    expect((await db.transactions.get('ra1'))?.needsReview).toBe(1);
    expect((await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, AMAZON)))?.txId ?? null).toBeNull();
    expect(await screen.findByTestId('review-confirm-failed')).toBeTruthy();

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      const tx = await db.transactions.get('ra1');
      expect(tx?.needsReview).toBe(0);
      const filed = (tx?.cats ?? []).map(({ catId, amountCents }) => ({ catId, amountCents }));
      filed.sort((a, b) => a.catId.localeCompare(b.catId));
      expect(filed).toEqual([
        { catId: 'coffee', amountCents: 5956 },
        { catId: 'sweets', amountCents: 5798 },
      ]);
      expect(await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, AMAZON))).toMatchObject({ txId: 'ra1', picks: { ra1: [{ line: 0, catId: 'coffee', amountCents: 5956 }] } });
      expect(await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, COOLBLUE))).toMatchObject({ txId: 'ra1', picks: { ra1: [{ line: 0, catId: 'sweets', amountCents: 5798 }] } });
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('"No receipt" on such a card leaves the filing out with the receipt (#567): the card’s own category is confirmed', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revfile2'), { trackOutbox: false });
    const beans = { name: 'Koffiebonen 1 kg', totalCents: 5956 };
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, { items: [beans], lineCats: { '0': { of: lineMark(beans), s: 'cat', k: 'coffee', v: 'c1' } } });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee/), { timeout: 5000 });
    expect(screen.getByTestId('review-receipt-categorise-lines').textContent).toBe('1 line');
    await openReceiptList();
    fireEvent.click(screen.getByTestId('review-receipt-none'));
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).not.toMatch(/Coffee/));
    expect(screen.getByTestId('review-cats').textContent).toMatch(/Groceries/);
  }, 25_000);

  it('the card is filed by its receipt’s lines by hand, as on the transaction page: staged on the card, reopened on the picks, written by the confirm', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revlines'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    // lines nobody filed before: nothing files the card by itself
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, { items: [{ name: 'Bureaulamp', totalCents: 3956 }, { name: 'Notitieboek', totalCents: 2000 }] });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('suggested'), { timeout: 5000 });
    expect(screen.getByTestId('review-cats').textContent).not.toMatch(/Coffee/);

    // #718: a row of the card's own, right under its categories, naming how many lines the receipt has
    const door = await screen.findByTestId('review-receipt-categorise');
    expect(door.textContent).toContain('Categorise by receipt');
    expect(screen.getByTestId('review-receipt-categorise-lines').textContent).toBe('2 lines');
    expect(rowsIn('review-cats')).toEqual([
      'review-group-cats', 'review-category-chip', 'review-receipt-categorise',
      'review-group-actions', 'review-split-row', 'review-counter-row', 'review-countertx-row', 'review-recurring-row', 'review-event-row', 'review-receipt-row', 'review-reimb-row',
      'review-group-note', 'review-notes',
    ]);
    fireEvent.click(door);
    await screen.findByTestId('receiptcats-sheet');
    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click((await screen.findAllByTestId('catpicker-coffee')).at(-1)!);
    await waitFor(() => expect(screen.getByTestId('receiptcats-cat-0').textContent).toContain('Coffee'));
    fireEvent.click(screen.getByTestId('receiptcats-apply'));
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee/));
    // #718: the rest joins the Other of the one main the filed line belongs to
    expect(screen.getByTestId('review-cats').textContent).toMatch(/Eating out/);

    fireEvent.click(screen.getByTestId('review-receipt-categorise'));
    await waitFor(() => expect(screen.getByTestId('receiptcats-cat-0').textContent).toContain('Coffee'));
    fireEvent.keyDown(window, { key: 'Escape' });

    const db = new MunniDB('munni_demo');
    expect((await db.transactions.get('ra1'))?.cats ?? null).toBeNull();
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      const tx = await db.transactions.get('ra1');
      expect(tx?.needsReview).toBe(0);
      expect(tx?.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
        { catId: 'coffee', amountCents: 3956 },
        { catId: 'consumptionOther', amountCents: 2000 },
      ]);
      const link = await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, AMAZON));
      expect(link?.txId).toBe('ra1');
      expect(link?.picks).toEqual({ ra1: [{ line: 0, catId: 'coffee', amountCents: 3956 }] });
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('a line put elsewhere than the reader said is remembered for the space with the confirm, not before; the reader’s answer stays', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revlearn'), { trackOutbox: false });
    const items = [{ name: 'Desk lamp', totalCents: 3956 }, { name: 'Notebook', totalCents: 2000 }];
    const lineCats = Object.fromEntries(items.map((item, index) => [String(index), { of: lineMark(item), s: 'cat' as const, k: 'sweets', v: 'c1' }]));
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, { items, lineCats });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Treats/), { timeout: 5000 });
    await fileFirstLineAsCoffee();
    // looked at once more: what was corrected on this card is still a correction
    fireEvent.click(screen.getByTestId('review-receipt-categorise'));
    await waitFor(() => expect(screen.getByTestId('receiptcats-cat-0').textContent).toContain('Coffee'));
    const apply = screen.getByTestId<HTMLButtonElement>('receiptcats-apply');
    if (!apply.disabled) fireEvent.click(apply);

    const db = new MunniDB('munni_demo');
    expect(await db.linePreferences.count()).toBe(0);
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee/));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => expect((await db.transactions.get('ra1'))?.needsReview).toBe(0), { timeout: 8000 });
    expect((await db.linePreferences.toArray()).map(({ spaceId, item, catId }) => ({ spaceId, item, catId }))).toEqual([{ spaceId: DEMO_SPACE_ID, item: 'Desk lamp', catId: 'coffee' }]);
    expect((await db.receipts.get(AMAZON))?.lineCats).toEqual(lineCats);
    db.close();
  }, 30_000);

  it('#802: a filing by the receipt’s lines stays when the fill pass attaches that receipt meanwhile; the confirm writes it, the receipt and its picks in one go', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revhands'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, { items: [{ name: 'Desk lamp', totalCents: 3956 }, { name: 'Notebook', totalCents: 2000 }] });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('suggested'), { timeout: 5000 });
    await fileFirstLineAsCoffee();

    // the pass puts the suggested receipt on the payment: suggested, then attached, and the person's filing stays
    await runFillPass();
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, AMAZON)))?.txId).toBe('ra1'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).not.toContain('suggested'), { timeout: 5000 });
    expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee/);

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      const tx = await db.transactions.get('ra1');
      expect(tx?.needsReview).toBe(0);
      expect(tx?.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
        { catId: 'coffee', amountCents: 3956 },
        { catId: 'consumptionOther', amountCents: 2000 },
      ]);
      const link = await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, AMAZON));
      expect(link?.txId).toBe('ra1');
      expect(link?.picks).toEqual({ ra1: [{ line: 0, catId: 'coffee', amountCents: 3956 }] });
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('#802: a Confirm while the fill pass is on its way: the pass finds the card confirmed and leaves it as the person said', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revmeet'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    await seedRepo.upsert('receipt', AMZ_FEED, AMAZON, { items: [{ name: 'Desk lamp', totalCents: 3956 }, { name: 'Notebook', totalCents: 2000 }] });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('suggested'), { timeout: 5000 });
    await fileFirstLineAsCoffee();

    // the pass has read the rows and waits to write; the person confirms; then the pass writes from what it read
    let atWrite!: () => void;
    const reached = new Promise<void>((resolve) => {
      atWrite = resolve;
    });
    let mayWrite!: () => void;
    const go = new Promise<void>((resolve) => {
      mayWrite = resolve;
    });
    let passDone!: (count: number) => void;
    const passed = new Promise<number>((resolve) => {
      passDone = resolve;
    });
    fillPass = async (write) => {
      atWrite();
      await go;
      const count = await write();
      passDone(count);
      return count;
    };
    const { requestReviewSuggestions } = await import('@/application/reviewSuggestions');
    requestReviewSuggestions(DEMO_SPACE_ID);
    await reached;
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.transactions.get('ra1'))?.needsReview).toBe(0), { timeout: 8000 });
    mayWrite();
    await passed;
    await waitFor(async () => {
      const tx = await db.transactions.get('ra1');
      expect(tx?.needsReview).toBe(0);
      expect(tx?.autoFill ?? null).toBeNull();
      expect(tx?.cats?.map(({ catId, amountCents }) => ({ catId, amountCents }))).toEqual([
        { catId: 'coffee', amountCents: 3956 },
        { catId: 'consumptionOther', amountCents: 2000 },
      ]);
      const link = await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, AMAZON));
      expect(link?.txId).toBe('ra1');
      expect(link?.auto ?? 0).toBe(0);
      expect(link?.picks).toEqual({ ra1: [{ line: 0, catId: 'coffee', amountCents: 3956 }] });
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('a photo whose lines filed the card goes with the confirm where the person asked for that, as on the transaction page', async () => {
    await seedShopsAndCard();
    const { setReceiptPhotoCleanup } = await import('@/features/shopping/receiptAi');
    setReceiptPhotoCleanup('verified');
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revphoto'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    await seedRepo.upsert('receiptFile', DEMO_SPACE_ID, 'file-ra1', { dataUrl: 'data:image/png;base64,AAAA' });
    await seedRepo.upsert('receipt', DEMO_SPACE_ID, 'photo-ra1', {
      source: 'photo', date: '2026-01-10', totalCents: 5956, imageId: 'file-ra1',
      items: [{ name: 'Koffiebonen', totalCents: 3956 }, { name: 'Brood', totalCents: 2000 }],
    });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, 'photo-ra1'), { receiptId: 'photo-ra1', feedSpaceId: DEMO_SPACE_ID, txId: 'ra1', auto: 0 });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    fireEvent.click(await screen.findByTestId('review-receipt-categorise', {}, { timeout: 5000 }));
    await screen.findByTestId('receiptcats-sheet');
    fireEvent.click(screen.getByTestId('receiptcats-tick-0'));
    fireEvent.click(screen.getByTestId('receiptcats-categorise'));
    fireEvent.click((await screen.findAllByTestId('catpicker-coffee')).at(-1)!);
    fireEvent.click(await screen.findByTestId('receiptcats-apply'));
    await waitFor(() => expect(screen.getByTestId('review-cats').textContent).toMatch(/Coffee/));

    const db = new MunniDB('munni_demo');
    expect((await db.receipts.get('photo-ra1'))?.imageId).toBe('file-ra1');
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      expect((await db.transactions.get('ra1'))?.needsReview).toBe(0);
      expect((await db.receipts.get('photo-ra1'))?.imageId ?? null).toBeNull();
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  async function attachAmazonToCard() {
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revatt'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, AMAZON), { receiptId: AMAZON, feedSpaceId: AMZ_FEED, txId: 'ra1', auto: 0 });
    seed.close();
  }

  it('an attached receipt on the card (#496, #786): the row shows it first; Change receipt opens the list with it first and one more, and a pick there swaps it on confirm', async () => {
    await seedShopsAndCard();
    await attachAmazonToCard();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-receipt-row'));
    await waitFor(() => expect(screen.getByTestId('review-receipt-look-head').textContent).toContain('Amazon.nl'));
    expect(screen.getByTestId('review-receipt-look-view-total').textContent).toMatch(/€[1-9]/);
    expect(screen.queryByTestId('review-receipt-look-attach')).toBeNull();
    expect(screen.queryByTestId('review-receipt-sheet')).toBeNull();

    fireEvent.click(screen.getByTestId('review-receipt-look-change'));
    await screen.findByTestId('review-receipt-sheet');
    const suggestions = screen.getByTestId('review-receipt-pick-list').querySelectorAll('[data-testid$="-row"]');
    expect(suggestions).toHaveLength(2);
    expect(suggestions[0].getAttribute('data-testid')).toBe(`review-receipt-pick-${AMAZON}-row`);
    expect(screen.getByTestId(`review-receipt-pick-${AMAZON}`).getAttribute('aria-pressed')).toBe('true');
    // the attached one is marked and has nothing to attach; the chosen row offers its look, which attaches too
    expect((screen.getByTestId('review-receipt-confirm') as HTMLButtonElement).disabled).toBe(true);
    // #806: the rows are ticks: a swap unticks the attached one and ticks the other
    fireEvent.click(screen.getByTestId(`review-receipt-pick-${AMAZON}`));
    fireEvent.click(screen.getByTestId(`review-receipt-pick-${COOLBLUE}`));
    expect((screen.getByTestId('review-receipt-confirm') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId(`review-receipt-pick-${COOLBLUE}-view`));
    fireEvent.click(await screen.findByTestId('review-receipt-peek-attach'));
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Coolblue'));

    // staged until the confirm, which swaps: Amazon is free again but never offered back to this payment
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const links = await db.receiptLinks.toArray();
      expect(links.find((l) => l.receiptId === COOLBLUE)?.txId).toBe('ra1');
      const amazon = links.find((l) => l.receiptId === AMAZON);
      expect(amazon?.txId ?? null).toBeNull();
      expect(amazon?.rejectedTxIds).toEqual(['ra1']);
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('a split card shows the payment’s one receipt on every part; the confirm keeps it on the payment beside each part’s own note', async () => {
    await seedShopsAndCard();
    await attachAmazonToCard();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue', {}, { timeout: 10_000 }));
    fireEvent.click(await screen.findByTestId('split-add-row'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '20,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(await screen.findByTestId('split-remainder'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));

    await screen.findByTestId('review-part-deck');
    expect(screen.queryByTestId('review-receipt-row')).toBeNull();
    const part0Receipt = await screen.findByTestId('deck-receipt-0-row');
    // #718: a part stands in the card's order
    expect(rowsIn('deck-part-0')).toEqual([
      'deck-group-cats-0', 'deck-cat-0',
      'deck-group-actions-0', 'deck-counter-0', 'deck-countertx-0', 'deck-rec-0', 'deck-event-0', 'deck-receipt-0-row', 'deck-reimb-0-row',
      'deck-group-note-0', 'deck-notes-0',
    ]);
    expect(part0Receipt.textContent).toContain('Amazon.nl');
    expect(part0Receipt.textContent).toContain('all parts');
    fireEvent.change(screen.getByTestId('deck-notes-0'), { target: { value: 'Desk cable' } });
    fireEvent.click(screen.getByTestId('deck-cat-0'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click((await screen.findAllByTestId('catpicker-coffee')).at(-1)!);
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('deck-cat-0').textContent).toContain('Coffee'));

    fireEvent.click(screen.getByTestId('deck-part-1'));
    await waitFor(() => expect(screen.getByTestId('deck-receipt-1-row').textContent).toContain('Amazon.nl'));
    fireEvent.click(screen.getByTestId('deck-cat-1'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getAllByTestId('part-cat-0').at(-1)!);
    fireEvent.click((await screen.findAllByTestId('catpicker-groceries')).at(-1)!);
    await waitFor(() => expect((screen.getAllByTestId('part-cat-save').at(-1) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    await waitFor(() => expect(screen.getByTestId('deck-cat-1').textContent).toContain('Groceries'));

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const row = await db.transactions.get('ra1');
      expect(row?.needsReview).toBe(0);
      expect(row?.splits?.map((s) => [s.catId, s.amountCents, s.notes])).toEqual([
        ['coffee', 2000, 'Desk cable'],
        ['groceries', 3956, undefined],
      ]);
      expect((await db.receiptLinks.toArray()).find((l) => l.receiptId === AMAZON)?.txId).toBe('ra1');
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('"No receipt" on a card with an attached receipt lets it go on confirm (#496)', async () => {
    await seedShopsAndCard();
    await attachAmazonToCard();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });
    await openReceiptList();
    fireEvent.click(screen.getByTestId('review-receipt-none'));
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('None'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const amazon = (await db.receiptLinks.toArray()).find((l) => l.receiptId === AMAZON);
      expect(amazon?.txId ?? null).toBeNull();
      expect(amazon?.rejectedTxIds).toEqual(['ra1']);
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('a bulk confirm walks the siblings’ receipts in turn (#495), the deck held until the walk is done', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revwalk'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    // a newer payment of the same shop, with a receipt of that shop munni only asks about: one it is sure of would be on the payment already
    const SECOND = 'rcp2:amazon-nl:demo_conn_amz:a2';
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'ra2', {
      accountId: 'demo_main', date: '2026-01-11', amountCents: -5798, currency: 'EUR', merchant: 'Amzn Mktp NL', catId: 'groceries', needsReview: 1,
    });
    await seedRepo.upsert('receipt', AMZ_FEED, SECOND, { source: 'amazon-nl', instanceId: 'demo_conn_amz', date: '2026-01-11', totalCents: 6100, merchant: 'Amazon.nl' });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, SECOND), { receiptId: SECOND, feedSpaceId: AMZ_FEED, proposedTxId: 'ra2', auto: 1 });
    seed.close();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });
    await screen.findByTestId('review-bulk', {}, { timeout: 5000 });
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));

    const context = await screen.findByTestId('receipt-queue-context', {}, { timeout: 8000 });
    expect(context.textContent).toContain('1/1');
    expect(screen.getByTestId('review-card').getAttribute('data-held')).toBe('1');
    // the receipts on offer are read apart from the queue's header: they may land a moment after it
    fireEvent.click(await screen.findByTestId('receipt-queue-accept', {}, { timeout: 8000 }));
    await waitFor(() => expect(screen.queryByTestId('receipt-queue-context')).toBeNull(), { timeout: 5000 });
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const links = await db.receiptLinks.toArray();
      expect(links.find((l) => l.receiptId === AMAZON)?.txId).toBe('ra1');
      expect(links.find((l) => l.receiptId === SECOND)?.txId).toBe('ra2');
    }, { timeout: 8000 });
    db.close();
  }, 30_000);

  it('#802: a bulk confirm still asks about a sibling’s receipt the fill pass took from its proposal a moment before', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revwalk2'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    const SECOND = 'rcp2:amazon-nl:demo_conn_amz:a2';
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'ra2', {
      accountId: 'demo_main', date: '2026-01-11', amountCents: -5798, currency: 'EUR', merchant: 'Amzn Mktp NL', catId: 'groceries', needsReview: 1,
    });
    await seedRepo.upsert('receipt', AMZ_FEED, SECOND, { source: 'amazon-nl', instanceId: 'demo_conn_amz', date: '2026-01-11', totalCents: 6100, merchant: 'Amazon.nl' });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, SECOND), { receiptId: SECOND, feedSpaceId: AMZ_FEED, proposedTxId: 'ra2', auto: 1 });
    seed.close();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });
    await screen.findByTestId('review-bulk', {}, { timeout: 5000 });

    // the pass takes the sibling's proposal as munni's guess, the instant before the person confirms in bulk
    await runFillPass();
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, SECOND)))?.txId).toBe('ra2'), { timeout: 5000 });
    // the same pass put the card's own receipt on it: once the card shows that, the screen knows what the pass did
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).not.toContain('suggested'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));

    const context = await screen.findByTestId('receipt-queue-context', {}, { timeout: 8000 });
    expect(context.textContent).toContain('1/1');
    expect(context.textContent).toContain('Amzn Mktp NL');
    fireEvent.click(screen.getByTestId('receipt-queue-skip'));
    await waitFor(() => expect(screen.queryByTestId('receipt-queue-context')).toBeNull(), { timeout: 5000 });
    expect((await db.transactions.get('ra2'))?.needsReview).toBe(0);
    db.close();
  }, 30_000);

  it('the walk shows a sibling’s own receipt marked: it can stay as it is, and only "No receipt" takes it off', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revwalk3'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    const SECOND = 'rcp2:amazon-nl:demo_conn_amz:a2';
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'ra2', {
      accountId: 'demo_main', date: '2026-01-11', amountCents: -5798, currency: 'EUR', merchant: 'Amzn Mktp NL', catId: 'groceries', needsReview: 1,
    });
    await seedRepo.upsert('receipt', AMZ_FEED, SECOND, { source: 'amazon-nl', instanceId: 'demo_conn_amz', date: '2026-01-11', totalCents: 6100, merchant: 'Amazon.nl' });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, SECOND), { receiptId: SECOND, feedSpaceId: AMZ_FEED, proposedTxId: 'ra2', auto: 1 });
    seed.close();
    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });
    await screen.findByTestId('review-bulk', {}, { timeout: 5000 });
    await runFillPass();
    const db = new MunniDB('munni_demo');
    await waitFor(async () => expect((await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, SECOND)))?.txId).toBe('ra2'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).not.toContain('suggested'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('review-bulk-toggle'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));

    await screen.findByTestId('receipt-queue-context', {}, { timeout: 8000 });
    // an unmarked row reads as "not on this payment", and the way on would then take the receipt off unseen
    await waitFor(() => expect(screen.getByTestId(`receipt-queue-pick-${SECOND}`).getAttribute('aria-pressed')).toBe('true'), { timeout: 8000 });
    expect(screen.getByTestId('receipt-queue-none').textContent).toBe('No receipt');
    const keep = screen.getByTestId('receipt-queue-confirm') as HTMLButtonElement;
    expect(keep.textContent).toBe('Keep receipt');
    expect(keep.disabled).toBe(false);
    fireEvent.click(keep);
    await waitFor(() => expect(screen.queryByTestId('receipt-queue-context')).toBeNull(), { timeout: 5000 });
    const link = await db.receiptLinks.get(receiptLinkId(DEMO_SPACE_ID, SECOND));
    expect(link?.txId).toBe('ra2');
    expect(link?.deleted).toBe(0);
    db.close();
  }, 30_000);

  it('a receipt attached to another payment stays on the list and says where it sits (user 2026-10-08: several payments, one receipt)', async () => {
    await seedShopsAndCard();
    const seed = new MunniDB('munni_demo');
    const seedRepo = new Repo(new DexieBackend(seed), new HlcClock('revmulti'), { trackOutbox: false });
    const { receiptLinkId } = await import('@/domain/feedIds');
    // a reviewed payment already holds the Coolblue receipt
    await seedRepo.upsert('transaction', DEMO_SPACE_ID, 'rx0', { accountId: 'demo_main', date: '2026-01-06', amountCents: -5798, currency: 'EUR', merchant: 'Coolblue', catId: 'groceries', needsReview: 0 });
    await seedRepo.upsert('receiptLink', DEMO_SPACE_ID, receiptLinkId(DEMO_SPACE_ID, COOLBLUE), { receiptId: COOLBLUE, feedSpaceId: CB_FEED, txId: 'rx0', auto: 0 });
    seed.close();

    renderApp('/review');
    await screen.findByTestId('review-card');
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Amazon.nl'), { timeout: 5000 });
    await openReceiptList();
    // an attached receipt is no suggestion but stays in the whole list with a note, still pickable for this card
    expect(screen.queryByTestId(`review-receipt-pick-${COOLBLUE}`)).toBeNull();
    const note = await screen.findByTestId(`review-receipt-all-${COOLBLUE}-attached`);
    expect(note.textContent).toContain('Attached to');
    expect(note.textContent).toContain('Coolblue');
    fireEvent.click(screen.getByTestId(`review-receipt-pick-${AMAZON}`));
    fireEvent.click(screen.getByTestId(`review-receipt-all-${COOLBLUE}`));
    fireEvent.click(screen.getByTestId('review-receipt-confirm'));
    await waitFor(() => expect(screen.getByTestId('review-receipt-row').textContent).toContain('Coolblue'));
  }, 25_000);

  it('the confirm’s receipt rules (#496, #806): a pick of another set replaces what is attached, None lets it go, untouched it stays; with none attached a proposal is accepted (its own receipt picked alone) or turned down when passed over', async () => {
    const { AUTO_STAGE, markedReceiptIds, receiptSettlement } = await import('./reviewReceipt');
    const r = (id: string) => ({ id, spaceId: 's', source: 'ah', date: '2026-01-01', totalCents: 100, deleted: 0 }) as import('@/db/types').ReceiptRow;
    const proposal = { id: 'link-p', receiptId: 'p', proposedTxId: 't' } as import('@/db/types').LinkedReceipt;
    const picked = (...ids: string[]) => ({ kind: 'picked' as const, receipts: ids.map(r) });
    expect(receiptSettlement(AUTO_STAGE, [r('a')], undefined, null)).toEqual({ kind: 'keep' });
    expect(receiptSettlement(picked('b'), [r('a')], undefined, null)).toEqual({ kind: 'pick', receipts: [r('b')] });
    expect(receiptSettlement(picked('a', 'b'), [r('a')], undefined, null)).toEqual({ kind: 'pick', receipts: [r('a'), r('b')] });
    expect(receiptSettlement(picked('a'), [r('a')], undefined, null)).toEqual({ kind: 'keep' });
    expect(receiptSettlement(picked('b', 'a'), [r('a'), r('b')], undefined, null)).toEqual({ kind: 'keep' });
    expect(receiptSettlement({ kind: 'none' }, [r('a'), r('b')], undefined, null)).toEqual({ kind: 'pick', receipts: [] });
    expect(receiptSettlement(AUTO_STAGE, [], proposal, null)).toEqual({ kind: 'accept', proposal });
    expect(receiptSettlement(picked('p'), [], proposal, null)).toEqual({ kind: 'accept', proposal });
    expect(receiptSettlement(picked('b'), [], proposal, null)).toEqual({ kind: 'pick', receipts: [r('b')], reject: proposal });
    expect(receiptSettlement(picked('p', 'b'), [], proposal, null)).toEqual({ kind: 'pick', receipts: [r('p'), r('b')] });
    expect(receiptSettlement({ kind: 'none' }, [], proposal, null)).toEqual({ kind: 'reject', proposal });
    expect(receiptSettlement({ kind: 'none' }, [], undefined, r('c'))).toEqual({ kind: 'keep' });
    expect(receiptSettlement(AUTO_STAGE, [], undefined, r('c'))).toEqual({ kind: 'pick', receipts: [r('c')] });
    expect(receiptSettlement(AUTO_STAGE, [], undefined, null)).toEqual({ kind: 'keep' });
    expect(markedReceiptIds(picked('b', 'd'), ['a'], 'c')).toEqual(['b', 'd']);
    expect(markedReceiptIds({ kind: 'none' }, ['a'], 'c')).toEqual([]);
    expect(markedReceiptIds(AUTO_STAGE, ['a', 'e'], 'c')).toEqual(['a', 'e']);
    expect(markedReceiptIds(AUTO_STAGE, [], 'c')).toEqual(['c']);
    expect(markedReceiptIds(AUTO_STAGE, [], null)).toEqual([]);
  });
});

describe('#802: the card’s filing by receipt lines while its receipt changes hands', () => {
  it('stays on the receipt shown, and between the card’s two reads on the one the list says is this card’s; a pick of another receipt or of none lets it go', async () => {
    const { keepsFiling } = await import('./useReviewReceiptLines');
    // suggested, then attached: the same receipt is on show
    expect(keepsFiling(['r1'], [{ id: 'r1' }], () => false)).toBe(true);
    // the list of receipts already has it on this payment, the card's own read of it has not landed yet
    expect(keepsFiling(['r1'], [], (id) => id === 'r1')).toBe(true);
    // the person picked another receipt, or none, or it went to another payment
    expect(keepsFiling(['r1'], [{ id: 'r2' }], () => true)).toBe(false);
    expect(keepsFiling(['r1'], [], () => false)).toBe(false);
    // #806: filed by two receipts, it stays while the card shows both, and goes when one is let go
    expect(keepsFiling(['r1', 'r2'], [{ id: 'r2' }, { id: 'r1' }], () => false)).toBe(true);
    expect(keepsFiling(['r1', 'r2'], [{ id: 'r1' }], () => true)).toBe(false);
  });
});

describe('reimbursements on the review card', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  /** oldest-first queue: an old date makes the first row the CURRENT card */
  async function seedRows(rows: Record<string, { date: string; amountCents: number; merchant: string; catId: string; needsReview: 0 | 1; currency?: string; linkedAccountId?: string; reimbursements?: { txId: string; amountCents: number }[] }>) {
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('seed-reimb'), { trackOutbox: false });
    for (const [id, row] of Object.entries(rows)) {
      await repo.upsert('transaction', DEMO_SPACE_ID, id, { accountId: 'demo_main', currency: 'EUR', ...row });
    }
    db.close();
  }

  async function pickInPicker(rowId: string, query: string) {
    await screen.findByTestId('reimb-link-list', {}, { timeout: 5000 });
    fireEvent.change(screen.getByTestId('reimb-link-search'), { target: { value: query } });
    fireEvent.click((await screen.findAllByTestId(new RegExp(`^reimb-(pick|suggest)-${rowId}-check$`), {}, { timeout: 5000 }))[0]);
    fireEvent.click(screen.getByTestId('reimb-save'));
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
  }

  it('an expense card picks its reimbursement in the detail’s picker over the card; back keeps the card, Confirm links both sides', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'rb-exp': { date: '2020-03-01', amountCents: -2000, merchant: 'TEAMLUNCH', catId: 'restaurants', needsReview: 1 },
      'rb-cred': { date: '2020-03-04', amountCents: 1200, merchant: 'SAMPAYSBACK', catId: 'uncategorized', needsReview: 0 },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('TEAMLUNCH'), { timeout: 5000 });
    expect(screen.getByTestId('review-reimb-row').textContent).toContain('Link a reimbursement');

    fireEvent.click(screen.getByTestId('review-reimb-row'));
    expect((await screen.findByTestId('reimb-link-anchor', {}, { timeout: 5000 })).textContent).toContain('TEAMLUNCH');
    // #744: the row being linked names its day too
    expect(screen.getByTestId('reimb-link-anchor').textContent).toContain('1 Mar 2020');
    expect(screen.getByTestId('screen-review').className).toContain('hidden');
    fireEvent.click(screen.getByTestId('reimb-link-back'));
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('review-card').textContent).toContain('TEAMLUNCH');

    fireEvent.click(screen.getByTestId('review-reimb-row'));
    await pickInPicker('rb-cred', 'SAMPAYSBACK');
    expect(screen.getByTestId('review-reimb-row').textContent).toContain('1 picked');
    expect(screen.getByTestId('review-reimb-row').textContent).toContain('linked when you confirm');
    expect(screen.getByTestId('review-reimb-staged-rb-cred').textContent).toMatch(/€12\.00/);
    // #717: the pick names its day, and the card's amount already reads what the pick makes of it
    expect(screen.getByTestId('review-reimb-staged-day-rb-cred').textContent).toBe('Wed 4 Mar');
    expect(screen.getByTestId('review-card-amount').firstChild?.textContent).toBe('-€8.00');
    expect(screen.getByTestId('review-card-gross').textContent).toBe('-€20.00');
    const db = new MunniDB('munni_demo');
    expect((await db.transactions.get('rb-exp'))?.reimbursements ?? null).toBeNull();

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    await waitFor(async () => {
      const expense = await db.transactions.get('rb-exp');
      expect(expense?.needsReview).toBe(0);
      expect(expense?.reimbursements?.map(({ txId, amountCents }) => ({ txId, amountCents }))).toEqual([{ txId: 'rb-cred', amountCents: 1200 }]);
      expect(expense?.cats?.find((c) => c.catId === 'reimbursed')?.amountCents).toBe(1200);
      expect((await db.transactions.get('rb-cred'))?.catId).toBe('reimbursed');
      expect((await db.activities.toArray()).some((a) => a.kind === 'reimburse' && /teamlunch/i.test(a.detail ?? ''))).toBe(true);
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('a confirm whose paid-back link cannot be written keeps nothing: the card stays, and a second confirm links both sides', async () => {
    // the fill pass writes beside the person whenever it gets there: held off, so the only writes are the confirm's
    vi.doMock('@/application/autoFill', async (original) => ({
      ...(await original<typeof import('@/application/autoFill')>()),
      autoFillSpaces: () => Promise.resolve(0),
    }));
    try {
      renderApp('/review');
      await screen.findByTestId('review-card');
      await seedRows({
        'rf-exp': { date: '2020-03-01', amountCents: -2000, merchant: 'OFFICELUNCH', catId: 'restaurants', needsReview: 1 },
        'rf-cred': { date: '2020-03-04', amountCents: 1200, merchant: 'PAYSBACKLATER', catId: 'uncategorized', needsReview: 0 },
      });
      await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('OFFICELUNCH'), { timeout: 5000 });
      fireEvent.click(screen.getByTestId('review-reimb-row'));
      await pickInPicker('rf-cred', 'PAYSBACKLATER');
      expect(screen.getByTestId('review-reimb-row').textContent).toContain('1 picked');

      const db = new MunniDB('munni_demo');
      const upsert = Repo.prototype.upsert;
      let refused = 0;
      const failing = vi.spyOn(Repo.prototype, 'upsert').mockImplementation(function (this: Repo, ...args: Parameters<typeof upsert>) {
        if (args[2] !== 'rf-cred') return upsert.apply(this, args);
        refused += 1;
        return Promise.reject(new Error('the device is full'));
      } as typeof upsert);
      try {
        fireEvent.click(screen.getByTestId('review-confirm-btn'));
        await waitFor(() => expect(refused).toBe(1), { timeout: 5000 });
        // a write of its own takes its turn after the confirm's
        await db.transaction('rw', db.transactions, async () => undefined);
      } finally {
        failing.mockRestore();
      }
      const kept = await db.transactions.get('rf-exp');
      expect(kept?.needsReview).toBe(1);
      expect(kept?.reimbursements ?? null).toBeNull();
      expect((await db.transactions.get('rf-cred'))?.catId).toBe('uncategorized');
      expect((await screen.findByTestId('review-confirm-failed')).textContent).toContain('Not saved');
      expect(screen.getByTestId('review-card').textContent).toContain('OFFICELUNCH');

      fireEvent.click(screen.getByTestId('review-confirm-btn'));
      await waitFor(async () => {
        const expense = await db.transactions.get('rf-exp');
        expect(expense?.needsReview).toBe(0);
        expect(expense?.reimbursements?.map(({ txId, amountCents }) => ({ txId, amountCents }))).toEqual([{ txId: 'rf-cred', amountCents: 1200 }]);
        expect((await db.transactions.get('rf-cred'))?.catId).toBe('reimbursed');
      }, { timeout: 8000 });
      db.close();
    } finally {
      vi.doUnmock('@/application/autoFill');
    }
  }, 25_000);

  it('a credit card picks the expense it pays back: the card files it as a received reimbursement; × takes a pick out and Skip writes nothing', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'rc-cred': { date: '2020-03-01', amountCents: 1500, merchant: 'TIKKIESAM', catId: 'uncategorized', needsReview: 1 },
      'rc-exp': { date: '2020-02-27', amountCents: -3000, merchant: 'CONCERTTICKETS', catId: 'restaurants', needsReview: 0 },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('TIKKIESAM'), { timeout: 5000 });
    expect(screen.getByTestId('review-reimb-row').textContent).toContain('Link the expense it pays back');
    expect(screen.getByTestId('review-reimb-row').textContent).toContain('Reimburses');

    fireEvent.click(screen.getByTestId('review-reimb-row'));
    await pickInPicker('rc-exp', 'CONCERTTICKETS');
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Received reimbursement'));
    expect(screen.getByTestId('review-reimb-staged-rc-exp').textContent).toMatch(/€15\.00/);
    // #717: money that pays an expense back in full reads nothing left on its card the moment it is picked
    expect(screen.getByTestId('review-reimb-staged-day-rc-exp').textContent).toBe('Thu 27 Feb');
    expect(screen.getByTestId('review-card-amount').firstChild?.textContent).toBe('€0.00');
    expect(screen.getByTestId('review-card-gross').textContent).toBe('+€15.00');

    fireEvent.click(screen.getByTestId('review-reimb-unstage-rc-exp'));
    await waitFor(() => expect(screen.queryByTestId('review-reimb-staged-rc-exp')).toBeNull());
    expect(screen.getByTestId('review-reimb-row').textContent).toContain('Link the expense it pays back');
    expect(screen.getByTestId('review-card-amount').textContent).toBe('+€15.00');
    expect(screen.queryByTestId('review-card-gross')).toBeNull();

    fireEvent.click(screen.getByTestId('review-reimb-row'));
    await pickInPicker('rc-exp', 'CONCERTTICKETS');
    await screen.findByTestId('review-reimb-staged-rc-exp');
    fireEvent.click(screen.getByTestId('review-skip-btn'));
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).not.toContain('TIKKIESAM'), { timeout: 10_000 });
    expect(screen.queryByTestId('review-reimb-staged-rc-exp')).toBeNull();
    const db = new MunniDB('munni_demo');
    expect((await db.transactions.get('rc-exp'))?.reimbursements ?? null).toBeNull();
    expect((await db.transactions.get('rc-cred'))?.needsReview).toBe(1);
    db.close();
  }, 25_000);

  it('#717: the card reads what its pick makes of it before Confirm — 20.00 back on a 50.00 expense leaves 30.00, an incoming 20.00 paying back 20.00 leaves 0.00; nothing is written', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'rn-exp': { date: '2020-04-01', amountCents: -5000, merchant: 'BIKESHOP', catId: 'restaurants', needsReview: 1 },
      'rn-cred': { date: '2020-04-02', amountCents: 2000, merchant: 'KIMPAYSBACK', catId: 'uncategorized', needsReview: 1 },
      'rn-old': { date: '2020-03-20', amountCents: -2000, merchant: 'CONCERTDUO', catId: 'restaurants', needsReview: 0 },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('BIKESHOP'), { timeout: 5000 });
    expect(screen.getByTestId('review-card-amount').textContent).toBe('-€50.00');

    fireEvent.click(screen.getByTestId('review-reimb-row'));
    await pickInPicker('rn-cred', 'KIMPAYSBACK');
    await waitFor(() => expect(screen.getByTestId('review-card-amount').firstChild?.textContent).toBe('-€30.00'));
    expect(screen.getByTestId('review-card-gross').textContent).toBe('-€50.00');
    fireEvent.click(screen.getByTestId('review-skip-btn'));

    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('KIMPAYSBACK'), { timeout: 10_000 });
    expect(screen.getByTestId('review-card-amount').textContent).toBe('+€20.00');
    fireEvent.click(screen.getByTestId('review-reimb-row'));
    await pickInPicker('rn-old', 'CONCERTDUO');
    await waitFor(() => expect(screen.getByTestId('review-card-amount').firstChild?.textContent).toBe('€0.00'));
    expect(screen.getByTestId('review-card-gross').textContent).toBe('+€20.00');

    const db = new MunniDB('munni_demo');
    expect((await db.transactions.get('rn-old'))?.reimbursements ?? null).toBeNull();
    expect((await db.transactions.get('rn-exp'))?.reimbursements ?? null).toBeNull();
    db.close();
  }, 25_000);

  it('a dollar card named by an older euro link says its amounts are to confirm and counts nothing as linked', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'rx-cred': { date: '2020-03-01', amountCents: 1500, currency: 'USD', merchant: 'DOLLARBACK', catId: 'uncategorized', needsReview: 1 },
      'rx-exp': { date: '2020-02-27', amountCents: -3000, merchant: 'EUROTICKETS', catId: 'restaurants', needsReview: 0, reimbursements: [{ txId: 'rx-cred', amountCents: 1500 }] },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('DOLLARBACK'), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('review-reimb-row').textContent).toContain('Amounts to confirm'));
    expect(screen.getByTestId('review-card-amount').textContent).toBe('+$15.00');
  }, 25_000);

  it('a split card links a reimbursement to one part: the confirm writes it on that part', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'rp-exp': { date: '2020-03-01', amountCents: -3000, merchant: 'DINNERCLUB', catId: 'restaurants', needsReview: 1 },
      'rp-cred': { date: '2020-03-03', amountCents: 1000, merchant: 'ALEXPAYSBACK', catId: 'uncategorized', needsReview: 0 },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('DINNERCLUB'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-split-row'));
    fireEvent.click(await screen.findByTestId('split-reset-continue', {}, { timeout: 10_000 }));
    fireEvent.click(await screen.findByTestId('split-add-row'));
    const amount0 = (await screen.findByTestId('split-amount-0')) as HTMLInputElement;
    fireEvent.focus(amount0);
    fireEvent.change(amount0, { target: { value: '20,00' } });
    fireEvent.blur(amount0);
    fireEvent.click(await screen.findByTestId('split-remainder'));
    await waitFor(() => expect((screen.getByTestId('split-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('split-save'));
    await screen.findByTestId('review-part-deck');
    expect(screen.queryByTestId('review-reimb-row')).toBeNull();

    for (const [index, catId] of [[0, 'coffee'], [1, 'groceries']] as const) {
      fireEvent.click(screen.getByTestId(`deck-part-${index}`));
      fireEvent.click(await screen.findByTestId(`deck-cat-${index}`));
      await screen.findByTestId('part-cats-editor');
      fireEvent.click(screen.getAllByTestId('part-cat-0').at(-1)!);
      fireEvent.click((await screen.findAllByTestId(`catpicker-${catId}`)).at(-1)!);
      await waitFor(() => expect((screen.getAllByTestId('part-cat-save').at(-1) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getAllByTestId('part-cat-save').at(-1)!);
    }
    await waitFor(() => expect(screen.getByTestId('deck-cat-1').textContent).toContain('Groceries'));

    fireEvent.click(screen.getByTestId('deck-reimb-1-row'));
    await pickInPicker('rp-cred', 'ALEXPAYSBACK');
    await waitFor(() => expect(screen.getByTestId('deck-reimb-1-row').textContent).toContain('1 picked'));
    expect(screen.getByTestId('review-card').textContent).toContain('DINNERCLUB');
    // #717: the part reads what the pick leaves of it, and the card the sum of its parts, as the list will
    expect(screen.getByTestId('deck-amount-1').firstChild?.textContent).toBe('€0.00');
    expect(screen.getByTestId('deck-amount-1').textContent).toContain('€10.00');
    expect(screen.getByTestId('review-card-amount').firstChild?.textContent).toBe('-€20.00');
    expect(screen.getByTestId('review-card-gross').textContent).toBe('-€30.00');

    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const expense = await db.transactions.get('rp-exp');
      expect(expense?.needsReview).toBe(0);
      const partId = expense?.splits?.[1]?.id;
      expect(partId).toBeTruthy();
      expect(expense?.reimbursements).toEqual([expect.objectContaining({ txId: 'rp-cred', amountCents: 1000, partId })]);
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('#814: a category without an account, confirmed for similar rows too, ends the account such a row named as its other side', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'ga-1': { date: '2020-03-01', amountCents: 1500, merchant: 'PAYBACK ROBIN', catId: 'uncategorized', needsReview: 1 },
      'ga-2': { date: '2020-03-08', amountCents: 2500, merchant: 'PAYBACK ROBIN', catId: 'uncategorized', needsReview: 1, linkedAccountId: 'demo_save' },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('PAYBACK ROBIN'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-category-chip'));
    await screen.findByTestId('part-cats-editor');
    fireEvent.click(screen.getByTestId('part-cat-0'));
    fireEvent.click(await screen.findByTestId('catpicker-reimburse'));
    await waitFor(() => expect((screen.getByTestId('part-cat-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('part-cat-save'));
    await waitFor(() => expect(screen.getByTestId('review-category-chip').textContent).toContain('Received reimbursement'));
    fireEvent.click(await screen.findByTestId('review-bulk-toggle'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));

    const db = new MunniDB('munni_demo');
    await waitFor(async () => {
      const sibling = await db.transactions.get('ga-2');
      expect(sibling?.needsReview).toBe(0);
      expect(sibling?.catId).toBe('reimburse');
      expect(sibling?.linkedAccountId ?? null).toBeNull();
    }, { timeout: 8000 });
    db.close();
  }, 25_000);

  it('#814: a Confirm that links money that came in brings its ticked similar rows up one by one, to be linked or skipped', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'gw-1': { date: '2020-03-01', amountCents: 1500, merchant: 'PAYBACK ROBIN', catId: 'uncategorized', needsReview: 1 },
      'gw-2': { date: '2020-03-08', amountCents: 2500, merchant: 'PAYBACK ROBIN', catId: 'uncategorized', needsReview: 1 },
      'gw-3': { date: '2020-03-15', amountCents: 1000, merchant: 'PAYBACK ROBIN', catId: 'uncategorized', needsReview: 1 },
      'gw-dinner': { date: '2020-02-27', amountCents: -3000, merchant: 'HARBOURDINNER', catId: 'restaurants', needsReview: 0 },
      'gw-taxi': { date: '2020-03-05', amountCents: -5000, merchant: 'NIGHTTAXI', catId: 'restaurants', needsReview: 0 },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('PAYBACK ROBIN'), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('review-reimb-row'));
    await pickInPicker('gw-dinner', 'HARBOURDINNER');
    await screen.findByTestId('review-reimb-staged-gw-dinner');
    fireEvent.click(await screen.findByTestId('review-bulk-toggle'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));

    // the older similar row first, in the same picker, with its place in the walk
    const first = await screen.findByTestId('reimb-walk', {}, { timeout: 10_000 });
    expect(first.textContent).toContain('1 of 2');
    expect(screen.getByTestId('reimb-link-anchor').textContent).toContain('€25.00');
    fireEvent.change(screen.getByTestId('reimb-link-search'), { target: { value: 'NIGHTTAXI' } });
    fireEvent.click((await screen.findAllByTestId(/^reimb-(pick|suggest)-gw-taxi-check$/, {}, { timeout: 5000 }))[0]);
    fireEvent.click(screen.getByTestId('reimb-save'));

    await waitFor(() => expect(screen.getByTestId('reimb-walk').textContent).toContain('2 of 2'), { timeout: 5000 });
    expect(screen.getByTestId('reimb-link-anchor').textContent).toContain('€10.00');
    // nothing picked for the row before rides along
    expect((screen.getByTestId('reimb-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('reimb-walk-skip'));

    // the walk over, the deck moves on to the next payment
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).not.toContain('PAYBACK ROBIN'), { timeout: 10_000 });
    const db = new MunniDB('munni_demo');
    const links = async (id: string) => ((await db.transactions.get(id))?.reimbursements ?? []).map(({ txId, amountCents }) => ({ txId, amountCents }));
    expect(await links('gw-dinner')).toEqual([{ txId: 'gw-1', amountCents: 1500 }]);
    expect(await links('gw-taxi')).toEqual([{ txId: 'gw-2', amountCents: 2500 }]);
    for (const id of ['gw-1', 'gw-2', 'gw-3']) expect((await db.transactions.get(id))?.needsReview).toBe(0);
    expect((await db.transactions.get('gw-3'))?.catId).toBe('reimburse');
    db.close();
  }, 40_000);

  it('#814: going back out of the walk ends it, and the deck moves on', async () => {
    renderApp('/review');
    await screen.findByTestId('review-card');
    await seedRows({
      'gb-1': { date: '2020-03-01', amountCents: 1500, merchant: 'PAYBACK ROBIN', catId: 'uncategorized', needsReview: 1 },
      'gb-2': { date: '2020-03-08', amountCents: 2500, merchant: 'PAYBACK ROBIN', catId: 'uncategorized', needsReview: 1 },
      'gb-dinner': { date: '2020-02-27', amountCents: -3000, merchant: 'HARBOURDINNER', catId: 'restaurants', needsReview: 0 },
    });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).toContain('PAYBACK ROBIN'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('review-reimb-row'));
    await pickInPicker('gb-dinner', 'HARBOURDINNER');
    await screen.findByTestId('review-reimb-staged-gb-dinner');
    fireEvent.click(await screen.findByTestId('review-bulk-toggle'));
    fireEvent.click(screen.getByTestId('review-confirm-btn'));
    expect((await screen.findByTestId('reimb-walk', {}, { timeout: 10_000 })).textContent).toContain('1 of 1');

    fireEvent.click(screen.getByTestId('reimb-link-back'));
    await waitFor(() => expect(screen.queryByTestId('screen-reimb-link')).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('review-card').textContent).not.toContain('PAYBACK ROBIN'), { timeout: 10_000 });
    const db = new MunniDB('munni_demo');
    expect((await db.transactions.get('gb-2'))?.needsReview).toBe(0);
    expect((await db.transactions.get('gb-dinner'))?.reimbursements?.map((link) => link.txId)).toEqual(['gb-1']);
    db.close();
  }, 40_000);
});

describe('a split confirmed on the review card: the pot holds what the parts say', () => {
  it('a -100.00 payment linked to the pot, confirmed as 60.00 to the pot and 40.00 groceries, leaves the pot exactly +60.00', async () => {
    const dbName = 'munni_f412_review';
    indexedDB.deleteDatabase(dbName);
    const db = new MunniDB(dbName);
    const repo = new Repo(new DexieBackend(db), new HlcClock('f412r'), { trackOutbox: false });
    await repo.upsert('space', 'priv', 'priv', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 'priv', 'chk', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('account', 'priv', 'pot', { name: 'Pot', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0 });
    await repo.upsert('transaction', 'priv', 'rv', {
      accountId: 'chk', date: '2026-08-01', amountCents: -10_000, currency: 'EUR', merchant: 'To the pot', catId: 'savingDeposit', needsReview: 1,
    });
    const tx = { id: 'rv', spaceId: 'priv', feedSpaceId: undefined, needsReview: 1 as const };
    await writeTxTransform(repo, tx, { linkedAccountId: 'pot' });
    expect((await shownBalance(db, 'pot'))).toBe(10_000);

    // the card's draft keeps the row's counter account beside the parts, and Confirm writes both
    await writeTxTransform(repo, tx, {
      catId: 'savingDeposit', needsReview: 0, cats: null as never, linkedAccountId: 'pot',
      splits: [
        { id: 'rp1', catId: 'savingDeposit', amountCents: 6000, txType: 'saving', linkedAccountId: 'pot' },
        { id: 'rp2', catId: 'groceries', amountCents: 4000 },
      ],
    });
    const legs = (await db.transactions.toArray()).filter((row) => row.deleted === 0 && row.accountId === 'pot');
    expect(legs.map((row) => [row.id, row.amountCents])).toEqual([[mintId(partMirrorSourceId('rv', 'rp1'), 'pot'), 6000]]);
    expect((await shownBalance(db, 'pot'))).toBe(6000);
    expect((await db.transactions.get('rv'))?.linkedAccountId ?? undefined).toBeUndefined();
    db.close();
  });
});
