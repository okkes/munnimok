// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/api';
import type { LineCat, ReceiptItem, ReceiptRow } from '@/db/types';
import { shownReceipt } from '@/application/receiptLinks';
import { useSession } from '@/app/session';
import { lineMark } from '@/domain/receiptLineCats';
import { renderWithData } from '@/test/harness';
import { ReceiptAiRead } from './ReceiptAiRead';
import { ReceiptBody } from './ReceiptBody';
import { ReceiptItems } from './ReceiptItems';
import * as receiptAi from './receiptAi';
import type { ReadReceipt, ReceiptReadReply } from './receiptAi';

const PHOTO = 'data:image/jpeg;base64,ZmFrZQ==';
const receipt = (over: Partial<ReadReceipt> = {}): ReadReceipt => ({
  merchant: 'Albert Heijn',
  date: '2026-11-12',
  currency: 'EUR',
  totalCents: 879,
  reconciled: true,
  catalog: 'c1',
  lines: [
    { name: 'Melk', quantity: 1, unitCents: 129, totalCents: 129, kind: 'item', result: 'cat', key: 'groceries' },
    { name: 'Appels', quantity: 0.75, unit: 'kg', unitCents: 1200, totalCents: 900, kind: 'item', result: 'none', key: null },
    { name: 'Bonus', quantity: 1, unitCents: 150, totalCents: -150, kind: 'discount', result: 'na', key: null, offLines: [1], offReceipt: false },
  ],
  ...over,
});
const said = (item: ReceiptItem, rest: Omit<LineCat, 'of'>): LineCat => ({ of: lineMark(item), ...rest });
const reply = (over: Partial<ReceiptReadReply>): ReceiptReadReply => ({ state: 'ok', receipt: receipt(), until: null, ...over });

describe('reading a receipt photo', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
    // the consent belongs to whoever is signed in: the demo, as renderWithData starts it
    useSession.setState({ identity: { kind: 'demo' } });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('asks once where the photo may go; no is remembered and nothing is sent; yes sends the photos and nothing else', async () => {
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead receiptId="r1" images={[PHOTO]} hasItems={false} onRead={onRead} />);

    fireEvent.click(await screen.findByTestId('receipt-ai-read'));
    expect((await screen.findByTestId('receipt-ai-ask')).textContent).toContain('Claude, by Anthropic');
    fireEvent.click(screen.getByTestId('receipt-ai-no'));
    expect(receiptAi.receiptAiChoice()).toBe('no');
    expect(read).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('receipt-ai-read'));
    fireEvent.click(screen.getByTestId('receipt-ai-yes'));
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
    expect(receiptAi.receiptAiChoice()).toBe('yes');
    // no space's categories, no person's language: the reader answers from munni's own list
    expect(read.mock.calls[0]).toEqual([[PHOTO], expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    const items: ReceiptItem[] = [
      { name: 'Melk', totalCents: 129 },
      { name: 'Appels', qty: 0.75, unitCents: 1200, unit: 'kg', totalCents: 900 },
      { name: 'Bonus', totalCents: -150, kind: 'discount' },
    ];
    expect(onRead).toHaveBeenCalledWith({
      reconciled: true,
      totalCents: 879,
      currency: 'EUR',
      merchant: 'Albert Heijn',
      date: '2026-11-12',
      items,
      // each answer said of the line as it is stored, so it holds until the line changes
      lineCats: {
        '0': said(items[0], { s: 'cat', k: 'groceries', v: 'c1' }),
        '1': said(items[1], { s: 'none', v: 'c1' }),
        '2': said(items[2], { s: 'na', off: [1], v: 'c1' }),
      },
    });
  });

  it('a line the reader gave no valid answer for is failed — asked again later, never "none fits"; a discount for the whole receipt says so', () => {
    const at = '2026-11-12T10:00:00.000Z';
    const read = receipt({
      catalog: null,
      lines: [
        { name: 'Melk', quantity: 1, unitCents: 129, totalCents: 129, kind: 'item', result: 'failed', key: null },
        { name: 'Brood', quantity: 1, unitCents: 199, totalCents: 199, kind: 'item', result: 'cat', key: null },
        { name: 'Korting', quantity: 1, unitCents: 50, totalCents: -50, kind: 'discount', result: 'na', key: null, offReceipt: true },
        { name: 'Statiegeld', quantity: 1, unitCents: 15, totalCents: 15, kind: 'deposit', result: 'na', key: null },
      ],
    });

    const { items, lineCats } = receiptAi.itemsFromRead(read, at);

    expect(items.map((item) => item.kind)).toEqual([undefined, undefined, 'discount', 'deposit']);
    // a reply without its list's version counts as said against none: what it says is asked again once
    expect(lineCats).toEqual({
      '0': said(items[0], { s: 'failed', v: '0', n: 1, at }),
      '1': said(items[1], { s: 'failed', v: '0', n: 1, at }),
      '2': said(items[2], { s: 'na', off: 'r', v: '0' }),
      '3': said(items[3], { s: 'na', v: '0' }),
    });
  });

  it('#797: a figure the reader could not read stays unknown, one it worked out keeps its mark; neither is a reading that adds up', async () => {
    receiptAi.setReceiptAiChoice('yes');
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos');
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead receiptId="r1" images={[PHOTO]} hasItems={false} onRead={onRead} />);
    const lines = [
      { name: 'Made-up plums', quantity: 1, unitCents: 0, totalCents: null, kind: 'item' as const, result: 'none' as const, key: null },
      { name: 'Made-up pears', quantity: 2, unitCents: 150, totalCents: 300, sure: 'est' as const, kind: 'item' as const, result: 'none' as const, key: null },
      { name: 'Made-up fuel', quantity: 41.237, unit: 'l' as const, unitCents: 186, unitExact: '1.859', totalCents: 7666, sure: 'est' as const, kind: 'item' as const, result: 'none' as const, key: null },
    ];
    read.mockResolvedValueOnce(reply({ receipt: receipt({ totalCents: 300, totalSure: 'est', reconciled: null, lines }) }));
    fireEvent.click(await screen.findByTestId('receipt-ai-read'));
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
    expect(onRead.mock.calls[0]).toEqual([
      expect.objectContaining({
        totalCents: 300,
        totalSure: 'est',
        items: [
          { name: 'Made-up plums', totalCents: null },
          { name: 'Made-up pears', qty: 2, unitCents: 150, totalCents: 300, sure: 'est' },
          // a price finer than a cent keeps its digits, and the quantity every one it was printed with
          { name: 'Made-up fuel', qty: 41.237, unit: 'l', unitCents: 186, unitExact: '1.859', totalCents: 7666, sure: 'est' },
        ],
      }),
    ]);
    read.mockResolvedValueOnce(reply({ receipt: receipt({ totalCents: null, totalSure: null, reconciled: false, lines: [{ ...lines[0] }] }) }));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('receipt-ai-read').disabled).toBe(false));
    fireEvent.click(screen.getByTestId('receipt-ai-read'));
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(2));
    expect(onRead.mock.calls[1]).toEqual([expect.objectContaining({ totalCents: null })]);
    expect(onRead.mock.calls[1]).not.toEqual([expect.objectContaining({ totalSure: expect.anything() })]);
    const items = [{ name: 'Made-up pears', totalCents: 300 }];
    expect(receiptAi.readingAddsUp({ reconciled: true, totalCents: 300, items })).toBe(true);
    expect(receiptAi.readingAddsUp({ reconciled: true, totalCents: 300, totalSure: 'est', items })).toBe(false);
    expect(receiptAi.readingAddsUp({ reconciled: true, totalCents: null, items })).toBe(false);
  });

  it('a reading’s amounts are kept as the reader gave them, in minor units of the currency it read', async () => {
    receiptAi.setReceiptAiChoice('yes');
    const line = { name: 'Test Tea', quantity: 1, unitCents: 1234, totalCents: 1234, kind: 'item' as const, result: 'none' as const, key: null };
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos');
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead receiptId="r1" images={[PHOTO]} hasItems={false} onRead={onRead} />);
    for (const [index, currency] of ['JPY', 'EUR', 'KWD'].entries()) {
      read.mockResolvedValueOnce(reply({ receipt: receipt({ currency, totalCents: 1234, lines: [line] }) }));
      await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('receipt-ai-read').disabled).toBe(false));
      fireEvent.click(screen.getByTestId('receipt-ai-read'));
      await waitFor(() => expect(onRead).toHaveBeenCalledTimes(index + 1));
      expect(onRead.mock.calls[index]).toEqual([expect.objectContaining({ currency, totalCents: 1234, items: [{ name: 'Test Tea', totalCents: 1234 }] })]);
    }
  });

  it('once agreed, a tap reads straight away — and every way it can come to nothing says what happened', async () => {
    receiptAi.setReceiptAiChoice('yes');
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos');
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead receiptId="r1" images={[PHOTO]} hasItems onRead={onRead} />);
    const button = await screen.findByTestId('receipt-ai-read');
    expect(button.textContent).toBe('Read again');

    const outcomes: [Partial<ReceiptReadReply>, RegExp][] = [
      [{ state: 'limited', receipt: null, until: '2026-11-13T00:00:00Z' }, /today’s receipts.*back on .*November/],
      [{ state: 'capped', receipt: null, until: '2026-12-01T00:00:00Z' }, /This month’s receipts.*December/],
      [{ state: 'unreadable', receipt: null }, /No receipt could be read/],
      [{ state: 'unavailable', receipt: null }, /not available right now/],
    ];
    for (const [answer, text] of outcomes) {
      read.mockResolvedValueOnce(reply(answer));
      fireEvent.click(button);
      fireEvent.click(await screen.findByTestId('receipt-ai-again-yes'));
      await waitFor(() => expect(screen.getByTestId('receipt-ai-note').getAttribute('data-state')).toBe(answer.state));
      expect(screen.getByTestId('receipt-ai-note').textContent).toMatch(text);
    }
    expect(screen.queryByTestId('receipt-ai-ask')).toBeNull();
    expect(onRead).not.toHaveBeenCalled();

    expect(screen.getByTestId('receipt-ai-on').textContent).toContain('Claude, by Anthropic');
    fireEvent.click(screen.getByTestId('receipt-ai-off'));
    expect(receiptAi.receiptAiChoice()).toBe('no');
    expect(screen.queryByTestId('receipt-ai-on')).toBeNull();
    const reads = read.mock.calls.length;
    fireEvent.click(button);
    fireEvent.click(await screen.findByTestId('receipt-ai-again-yes'));
    expect(await screen.findByTestId('receipt-ai-ask')).toBeTruthy();
    expect(read.mock.calls).toHaveLength(reads);
  });

  it('a reading that could not be written on the receipt is asked for again under the same id', async () => {
    receiptAi.setReceiptAiChoice('yes');
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    const onRead = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('the device is full'));
    renderWithData(<ReceiptAiRead receiptId="r1" images={[PHOTO]} hasItems={false} onRead={onRead} />);
    fireEvent.click(await screen.findByTestId('receipt-ai-read'));
    expect((await screen.findByTestId('receipt-ai-note')).getAttribute('data-state')).toBe('lost');
    fireEvent.click(screen.getByTestId('receipt-ai-read'));
    await waitFor(() => expect(screen.queryByTestId('receipt-ai-note')).toBeNull());
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(2));
    expect(read.mock.calls[1][1]).toBe(read.mock.calls[0][1]);

    // answered and stored: reading again on purpose is a read of its own
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('receipt-ai-read').disabled).toBe(false));
    fireEvent.click(screen.getByTestId('receipt-ai-read'));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(read.mock.calls[2][1]).not.toBe(read.mock.calls[0][1]);
  });

  it('the API is asked with the photos and the read’s id alone; no answer is "lost" and a refusal "not available", never an error', async () => {
    const apiFetch = vi.spyOn(api, 'apiFetch').mockResolvedValue(new Response(JSON.stringify(reply({})), { status: 200 }));
    const answer = await receiptAi.readReceiptPhotos([PHOTO], 'read-1');
    expect(answer.state).toBe('ok');
    const [path, init] = apiFetch.mock.calls[0];
    expect(path).toBe('/receipts/read');
    expect(JSON.parse(String(init?.body))).toEqual({ images: [PHOTO], readId: 'read-1' });

    for (const status of [502, 503, 401, 429]) {
      apiFetch.mockResolvedValue(new Response(null, { status }));
      expect((await receiptAi.readReceiptPhotos([PHOTO], 'read-1')).state).toBe('lost');
    }
    // the line was cut inside the answer
    apiFetch.mockResolvedValue(new Response('{"state":"ok","rec', { status: 200 }));
    expect((await receiptAi.readReceiptPhotos([PHOTO], 'read-1')).state).toBe('lost');
    apiFetch.mockRejectedValue(new Error('offline'));
    expect(await receiptAi.readReceiptPhotos([PHOTO], 'read-1')).toEqual({ state: 'lost', receipt: null, until: null });
    for (const status of [400, 404, 410]) {
      apiFetch.mockResolvedValue(new Response(null, { status }));
      expect((await receiptAi.readReceiptPhotos([PHOTO], 'read-1')).state).toBe('unavailable');
    }
  });

  it('the lines of a stored receipt are asked by the receipt’s place alone; no answer at all is nothing to keep', async () => {
    const answer = { state: 'ok', catalog: 'c1', lines: [{ line: 0, result: 'cat', key: 'groceryDairy', offLines: null, offReceipt: false, cached: false }], more: false, until: null, spent: true };
    const apiFetch = vi.spyOn(api, 'apiFetch').mockImplementation(async () => new Response(JSON.stringify(answer), { status: 200 }));
    expect(await receiptAi.askLines('feed-1', 'r1', [0, 2], false, null)).toEqual(answer);
    const [path, init] = apiFetch.mock.calls[0];
    expect(path).toBe('/receipts/lines');
    expect(JSON.parse(String(init?.body))).toEqual({ spaceId: 'feed-1', receiptId: 'r1', lines: [0, 2], ai: false });
    await receiptAi.askLines('feed-1', 'r1', [0], true, 'read-1');
    expect(JSON.parse(String(apiFetch.mock.calls[1][1]?.body))).toMatchObject({ ai: true, readId: 'read-1' });

    // a receipt the server does not hold is told from a server that is away, which the same read is asked of again
    apiFetch.mockResolvedValue(new Response(null, { status: 404 }));
    expect(await receiptAi.askLines('feed-1', 'r1', [0], true, 'read-1')).toBe('missing');
    apiFetch.mockResolvedValue(new Response(null, { status: 503 }));
    expect(await receiptAi.askLines('feed-1', 'r1', [0], true, 'read-1')).toBeNull();
    apiFetch.mockRejectedValue(new Error('offline'));
    expect(await receiptAi.askLines('feed-1', 'r1', [0], true, 'read-1')).toBeNull();
  });

  it('the receipt shows the reader’s answer under a line, two identical lines as two, and says when the lines do not add up', async () => {
    vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({});
    const items: ReceiptItem[] = [
      { name: 'Lavazza', totalCents: 199 },
      { name: 'Lavazza', totalCents: 199 },
    ];
    const row = {
      id: 'r1',
      spaceId: 'demo_space',
      source: 'photo',
      date: '2026-11-12',
      totalCents: 500,
      merchant: 'Shop',
      reconciled: false,
      items,
      lineCats: { '0': said(items[0], { s: 'cat', k: 'coffee', v: 'c1' }) },
      hlc: '',
      deleted: 0,
      fieldVersions: {},
    } as unknown as ReceiptRow;
    renderWithData(<ReceiptBody receipt={shownReceipt(row)} currency="EUR" />);
    const first = await screen.findByTestId(/item-cat-0$/);
    expect(first.textContent).toBe('Eating out › Coffee & Cafés');
    expect(screen.queryByTestId(/item-cat-1$/)).toBeNull();
    expect(screen.getAllByText('Lavazza')).toHaveLength(2);
    expect(screen.getByTestId(/unreconciled$/)).toBeTruthy();

    // #642: a total that is the lines' own sum carries the same mark from the party and says nothing
    cleanup();
    renderWithData(<ReceiptBody receipt={shownReceipt({ ...row, totalCents: 398 })} currency="EUR" />);
    await screen.findByTestId(/item-cat-0$/);
    expect(screen.queryByTestId(/unreconciled$/)).toBeNull();
  });

  it('under its lines a receipt tells what no category fits, what got no answer yet and what no longer will', async () => {
    vi.spyOn(api, 'getApiCapabilities').mockResolvedValue({ receiptAi: true, receiptAiCatalog: 'c1' });
    const items: ReceiptItem[] = [
      { name: 'Steak Pack', totalCents: 499 },
      { name: 'Gift Card', totalCents: 1000 },
      { name: 'Stamps', totalCents: 799 },
      { name: 'Bean Jar', totalCents: 199 },
      { name: 'Crumb Tart', totalCents: 699 },
    ];
    const row = {
      id: 'r2',
      spaceId: 'demo_space',
      source: 'mock',
      date: '2026-11-12',
      totalCents: 3196,
      merchant: 'Shop',
      items,
      lineCats: {
        '0': said(items[0], { s: 'cat', k: 'c-other-space', v: 'c1' }),
        '1': said(items[1], { s: 'none', v: 'c1' }),
        '2': said(items[2], { s: 'none', v: 'c0' }),
        '3': said(items[3], { s: 'failed', v: 'c1', n: 2, at: '2026-11-12T10:00:00Z' }),
        '4': said(items[4], { s: 'failed', v: 'c1', n: 6, at: '2026-11-12T10:00:00Z' }),
      },
      deleted: 0,
      fieldVersions: {},
    } as unknown as ReceiptRow;
    renderWithData(<ReceiptBody receipt={shownReceipt(row)} currency="EUR" />);
    expect((await screen.findByTestId('receipt-none-fits')).textContent).toBe('No category fits 2 lines. Pick one for them with Categorise by receipt on the transaction.');
    expect(screen.getByTestId('receipt-lines-failed').textContent).toBe('The reader gave no answer for 1 line. It can be asked again.');
    await waitFor(() => expect(screen.getByTestId('receipt-lines-stopped').textContent).toBe('1 line could not be categorised. Pick a category for it with Categorise by receipt on the transaction.'));
    // a key no category of this space stands for shows none, never "Uncategorized"
    expect(screen.queryByTestId('receipt-item-cat-0')).toBeNull();

    // the hard stop said against an older list is asked again under this one
    cleanup();
    vi.mocked(api.getApiCapabilities).mockResolvedValue({ receiptAi: true, receiptAiCatalog: 'c2' });
    renderWithData(<ReceiptBody receipt={shownReceipt(row)} currency="EUR" />);
    await waitFor(() => expect(screen.getByTestId('receipt-lines-failed').textContent).toBe('The reader gave no answer for 2 lines. They can be asked again.'));
    expect(screen.queryByTestId('receipt-lines-stopped')).toBeNull();
  });

  it('#648: the standing order reads a photo taken a moment ago without the button, once; a no to the reader ends the order', async () => {
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    const onRead = vi.fn(async () => undefined);
    const door = () => renderWithData(<ReceiptAiRead receiptId="r1" variant="row" testIdPrefix="card" images={[PHOTO]} hasItems={false} freshId="r1" onRead={onRead} />);

    // no order: a new photo waits for the button
    receiptAi.markFreshPhoto('r1');
    expect(receiptAi.takeFreshPhoto('r1')).toBe(false);
    // the order alone sends nothing: the reader's own yes comes first
    receiptAi.setReceiptAutoRead(true);
    expect(receiptAi.receiptAutoRead()).toBe(false);
    receiptAi.setReceiptAiChoice('yes');
    expect(receiptAi.receiptAutoRead()).toBe(true);

    receiptAi.markFreshPhoto('r1');
    door();
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
    expect(read).toHaveBeenCalledTimes(1);
    cleanup();
    door();
    expect((await screen.findByTestId('card-read')).textContent).toBe('Read this receipt');
    expect(read).toHaveBeenCalledTimes(1);

    receiptAi.setReceiptAiChoice('no');
    expect(receiptAi.receiptAutoRead()).toBe(false);
    receiptAi.setReceiptAiChoice('yes');
    expect(receiptAi.receiptAutoRead()).toBe(false);
  });

  it('#648: a reading that came to nothing says so under the card’s door', async () => {
    vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({ state: 'unreadable', receipt: null }));
    receiptAi.setReceiptAiChoice('yes');
    renderWithData(<ReceiptAiRead receiptId="r1" variant="row" testIdPrefix="card" images={[PHOTO]} hasItems={false} onRead={async () => undefined} />);
    fireEvent.click(await screen.findByTestId('card-read'));
    expect((await screen.findByTestId('card-note')).getAttribute('data-state')).toBe('unreadable');
    expect(screen.queryByTestId('receipt-ai-on')).toBeNull();
  });

  it('#721: reading again says first that it replaces the lines and what was corrected by hand; Cancel sends nothing', async () => {
    receiptAi.setReceiptAiChoice('yes');
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead receiptId="r1" variant="row" testIdPrefix="card" images={[PHOTO]} hasItems onRead={onRead} />);

    fireEvent.click(await screen.findByTestId('card-read'));
    expect(screen.getByTestId('card-again-ask').textContent).toMatch(/Replace what was read\?.*corrections you made by hand go too/);
    fireEvent.click(screen.getByTestId('card-again-no'));
    expect(screen.queryByTestId('card-again-ask')).toBeNull();
    expect(read).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('card-read'));
    fireEvent.click(screen.getByTestId('card-again-yes'));
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
    expect(read.mock.calls[0][0]).toEqual([PHOTO]);
    expect(screen.queryByTestId('card-again-ask')).toBeNull();
  });

  it('#648: a long receipt folds inside a transaction: the first lines, then all of them on a tap', async () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ name: `Line ${index}`, totalCents: 100 + index }));
    renderWithData(<ReceiptItems items={items} currency="EUR" testIdPrefix="card" limit={8} />);
    await screen.findByText('Line 7');
    expect(screen.queryByText('Line 8')).toBeNull();
    const all = screen.getByTestId('card-items-all');
    expect(all.textContent).toBe('Show all 10 items');
    fireEvent.click(all);
    expect(screen.getByText('Line 9')).toBeTruthy();
    expect(screen.queryByTestId('card-items-all')).toBeNull();
  });

  it('a consent is the person’s own: the next one on a shared device is asked again before any photo goes out', async () => {
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    useSession.getState().login({ kind: 'user', sub: 'ana' });
    receiptAi.setReceiptAiChoice('yes');
    receiptAi.setReceiptAutoRead(true);
    receiptAi.setReceiptAutoCategorise(true, '2026-12-01');
    expect(receiptAi.receiptAutoRead()).toBe(true);
    useSession.getState().logout();
    expect(Object.keys(localStorage).filter((key) => key.startsWith('munni_receipt_'))).toEqual([]);

    useSession.getState().login({ kind: 'user', sub: 'ben' });
    expect(receiptAi.receiptAiChoice()).toBeNull();
    expect(receiptAi.receiptAutoRead()).toBe(false);
    expect(receiptAi.receiptAutoCategoriseFrom()).toBeNull();
    receiptAi.markFreshPhoto('r1');
    expect(receiptAi.takeFreshPhoto('r1')).toBe(false);
    useSession.getState().logout();

    renderWithData(<ReceiptAiRead receiptId="r1" images={[PHOTO]} hasItems={false} onRead={vi.fn(async () => undefined)} />);
    fireEvent.click(await screen.findByTestId('receipt-ai-read'));
    expect((await screen.findByTestId('receipt-ai-ask')).textContent).toContain('Claude, by Anthropic');
    expect(read).not.toHaveBeenCalled();
  });

  it('an offline profile keeps its consent through the others who use the device', () => {
    useSession.getState().login({ kind: 'offline', profileId: 'p1' });
    receiptAi.setReceiptAiChoice('yes');
    receiptAi.setReceiptPhotoCleanup('verified');
    useSession.getState().logout();
    useSession.getState().login({ kind: 'user', sub: 'ben' });
    expect(receiptAi.receiptAiChoice()).toBeNull();
    expect(receiptAi.receiptPhotoCleanup()).toBe('off');
    useSession.getState().logout();
    useSession.getState().login({ kind: 'offline', profileId: 'p1' });
    expect(receiptAi.receiptAiChoice()).toBe('yes');
    expect(receiptAi.receiptPhotoCleanup()).toBe('verified');
    useSession.getState().logout();
  });
});
