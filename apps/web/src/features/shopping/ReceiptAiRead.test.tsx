// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/lib/api';
import type { ReceiptRow } from '@/db/types';
import { renderWithData } from '@/test/harness';
import { ReceiptAiRead } from './ReceiptAiRead';
import { ReceiptBody } from './ReceiptBody';
import { ReceiptItems } from './ReceiptItems';
import * as receiptAi from './receiptAi';
import * as categoriser from './useCategoriser';
import type { ReadReceipt, ReceiptReadReply } from './receiptAi';

const PHOTO = 'data:image/jpeg;base64,ZmFrZQ==';
const receipt = (over: Partial<ReadReceipt> = {}): ReadReceipt => ({
  merchant: 'Albert Heijn',
  date: '2026-11-12',
  currency: 'EUR',
  totalCents: 879,
  reconciled: true,
  lines: [
    { name: 'Melk', quantity: 1, unitCents: 129, totalCents: 129, kind: 'item', categoryId: 'groceries' },
    { name: 'Appels', quantity: 0.75, unitCents: 1200, totalCents: 900, kind: 'item', categoryId: null },
    { name: 'Bonus', quantity: 1, unitCents: 150, totalCents: -150, kind: 'discount', categoryId: null },
  ],
  ...over,
});
const reply = (over: Partial<ReceiptReadReply>): ReceiptReadReply => ({ state: 'ok', receipt: receipt(), until: null, ...over });

describe('reading a receipt photo', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('asks once where the photo may go; no is remembered and nothing is sent; yes reads with the person’s categories', async () => {
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead images={[PHOTO]} hasItems={false} onRead={onRead} />);

    fireEvent.click(await screen.findByTestId('receipt-ai-read'));
    expect((await screen.findByTestId('receipt-ai-ask')).textContent).toContain('Claude, by Anthropic');
    fireEvent.click(screen.getByTestId('receipt-ai-no'));
    expect(receiptAi.receiptAiChoice()).toBe('no');
    expect(read).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('receipt-ai-read'));
    fireEvent.click(screen.getByTestId('receipt-ai-yes'));
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
    expect(receiptAi.receiptAiChoice()).toBe('yes');
    const [images, categories] = read.mock.calls[0];
    expect(images).toEqual([PHOTO]);
    // every sub under its main, so the reader can tell a grocery from a restaurant; a main as a whole by its own name
    const named = (id: string) => categories.find((c) => c.id === id)?.name;
    expect(named('groceryMeat')).toBe('Groceries › Meat');
    expect(named('groceries')).toBe('Groceries');
    expect(onRead).toHaveBeenCalledWith({
      reconciled: true,
      totalCents: 879,
      currency: 'EUR',
      merchant: 'Albert Heijn',
      date: '2026-11-12',
      items: [
        { name: 'Melk', totalCents: 129, catId: 'groceries' },
        { name: 'Appels', qty: 0.75, unitCents: 1200, totalCents: 900 },
        { name: 'Bonus', totalCents: -150, kind: 'discount' },
      ],
    });
  });

  it('once agreed, a tap reads straight away — and every way it can come to nothing says what happened', async () => {
    receiptAi.setReceiptAiChoice('yes');
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos');
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead images={[PHOTO]} hasItems onRead={onRead} />);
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

  it('the API is asked with the photos and the categories; no answer is "not available", never an error', async () => {
    const apiFetch = vi.spyOn(api, 'apiFetch').mockResolvedValue(new Response(JSON.stringify(reply({})), { status: 200 }));
    const answer = await receiptAi.readReceiptPhotos([PHOTO], [{ id: 'groceries', name: 'Groceries' }]);
    expect(answer.state).toBe('ok');
    const [path, init] = apiFetch.mock.calls[0];
    expect(path).toBe('/receipts/read');
    expect(JSON.parse(String(init?.body))).toEqual({ images: [PHOTO], categories: [{ id: 'groceries', name: 'Groceries' }] });

    apiFetch.mockResolvedValue(new Response(null, { status: 502 }));
    expect((await receiptAi.readReceiptPhotos([PHOTO], [])).state).toBe('unavailable');
    apiFetch.mockRejectedValue(new Error('offline'));
    expect(await receiptAi.readReceiptPhotos([PHOTO], [])).toEqual({ state: 'unavailable', receipt: null, until: null });
  });

  it('the receipt shows the reader’s suggestion under a line, two identical lines as two, and says when the lines do not add up', async () => {
    const row = {
      id: 'r1',
      spaceId: 'demo_space',
      source: 'photo',
      date: '2026-11-12',
      totalCents: 500,
      merchant: 'Shop',
      reconciled: false,
      items: [
        { name: 'Lavazza', totalCents: 199, catId: 'coffee' },
        { name: 'Lavazza', totalCents: 199 },
      ],
      hlc: '',
      deleted: 0,
      fieldVersions: {},
    } as unknown as ReceiptRow;
    renderWithData(<ReceiptBody receipt={row} currency="EUR" />);
    const first = await screen.findByTestId(/item-cat-0$/);
    expect(first.textContent).toBe('Eating out › Coffee & Cafés');
    expect(screen.queryByTestId(/item-cat-1$/)).toBeNull();
    expect(screen.getAllByText('Lavazza')).toHaveLength(2);
    expect(screen.getByTestId(/unreconciled$/)).toBeTruthy();

    // #642: a total that is the lines' own sum carries the same mark from the party and says nothing
    cleanup();
    renderWithData(<ReceiptBody receipt={{ ...row, totalCents: 398 }} currency="EUR" />);
    await screen.findByTestId(/item-cat-0$/);
    expect(screen.queryByTestId(/unreconciled$/)).toBeNull();
  });

  it('#724: lines the reader found no category for are told apart under the receipt, with where to pick one', async () => {
    vi.spyOn(categoriser, 'useReadListKey').mockReturnValue('list-a');
    const row = {
      id: 'r2',
      spaceId: 'demo_space',
      source: 'mock',
      date: '2026-11-12',
      totalCents: 1397,
      merchant: 'Shop',
      items: [
        { name: 'Steak Pack', totalCents: 499, catId: 'groceryMeat' },
        { name: 'Bean Jar', totalCents: 199 },
        { name: 'Crumb Tart', totalCents: 799 },
        { name: 'Tart Bonus', totalCents: -100 },
      ],
      itemCats: { 'steak pack': 'groceryMeat', 'bean jar': '', 'crumb tart': '' },
      itemCatsFor: ['list-a'],
      deleted: 0,
      fieldVersions: {},
    } as unknown as ReceiptRow;
    renderWithData(<ReceiptBody receipt={row} currency="EUR" />);
    expect((await screen.findByTestId('receipt-none-fits')).textContent).toBe('No category fits 2 lines. Pick one for them under Apply categories on the transaction.');

    cleanup();
    renderWithData(<ReceiptBody receipt={{ ...row, itemCats: { 'steak pack': 'groceryMeat', 'bean jar': '', 'crumb tart': 'groceries' } }} currency="EUR" />);
    expect((await screen.findByTestId('receipt-none-fits')).textContent).toBe('No category fits 1 line. Pick one for it under Apply categories on the transaction.');

    // a category of another space's own is not this space's: the line shows none, never "Uncategorized"
    cleanup();
    const elsewhere = { ...row, items: [{ name: 'Steak Pack', totalCents: 499, catId: 'c-other-space' }, ...row.items!.slice(1)] } as ReceiptRow;
    renderWithData(<ReceiptBody receipt={elsewhere} currency="EUR" />);
    await screen.findByTestId('receipt-none-fits');
    expect(screen.queryByTestId('receipt-item-cat-0')).toBeNull();

    // said for another list: it is asked again, so nothing is told yet
    cleanup();
    renderWithData(<ReceiptBody receipt={{ ...row, itemCatsFor: ['list-b'] }} currency="EUR" />);
    await screen.findByTestId('receipt-item-cat-0');
    expect(screen.queryByTestId('receipt-none-fits')).toBeNull();
  });

  it('#648: the standing order reads a photo taken a moment ago without the button, once; a no to the reader ends the order', async () => {
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    const onRead = vi.fn(async () => undefined);
    const door = () => renderWithData(<ReceiptAiRead variant="row" testIdPrefix="card" images={[PHOTO]} hasItems={false} freshId="r1" onRead={onRead} />);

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
    renderWithData(<ReceiptAiRead variant="row" testIdPrefix="card" images={[PHOTO]} hasItems={false} onRead={async () => undefined} />);
    fireEvent.click(await screen.findByTestId('card-read'));
    expect((await screen.findByTestId('card-note')).getAttribute('data-state')).toBe('unreadable');
    expect(screen.queryByTestId('receipt-ai-on')).toBeNull();
  });

  it('#721: reading again says first that it replaces the lines and what was corrected by hand; Cancel sends nothing', async () => {
    receiptAi.setReceiptAiChoice('yes');
    const read = vi.spyOn(receiptAi, 'readReceiptPhotos').mockResolvedValue(reply({}));
    const onRead = vi.fn(async () => undefined);
    renderWithData(<ReceiptAiRead variant="row" testIdPrefix="card" images={[PHOTO]} hasItems onRead={onRead} />);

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
});
