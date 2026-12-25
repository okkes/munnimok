import { describe, expect, it } from 'vitest';
import type { ReceiptRow } from '@/db/types';
import { autoReceiptFor, stageOf } from './reviewReceipt';

const receipt = (id: string, partial: Partial<ReceiptRow>): ReceiptRow =>
  ({ id, spaceId: 'feed', source: 'ah', date: '2026-11-14', totalCents: 9776, deleted: 0, ...partial }) as ReceiptRow;

const payment = (partial: { amountCents?: number; merchant?: string; date?: string; description?: string } = {}) => ({
  date: '2026-11-15',
  amountCents: -9776,
  merchant: 'Albert Heijn 1842',
  ...partial,
});

describe('#806: the receipts a review card stages', () => {
  it('stand oldest first, then by id: the order the payment holds them in once confirmed', () => {
    const staged = stageOf([receipt('b', { date: '2026-11-14' }), receipt('c', { date: '2026-11-12' }), receipt('a', { date: '2026-11-14' })]);
    expect(staged.kind === 'picked' && staged.receipts.map((row) => row.id)).toEqual(['c', 'a', 'b']);
    expect(stageOf([])).toEqual({ kind: 'none' });
  });
});

describe('the receipt a review card picks by itself (#650)', () => {
  it('user 2026-11-18: a supermarket receipt is not picked for an Amazon payment that cost nearly the same', () => {
    const amazon = payment({ amountCents: -9724, merchant: 'WWW.AMAZON.* H40FC73G5', description: 'WWW.AMAZON.* H40FC73G5 LUXEMBOURG LUX' });
    expect(autoReceiptFor(amazon, [receipt('ah', { merchant: 'Albert Heijn' })])).toBeNull();
    // not even to the cent: the payment names another shop
    expect(autoReceiptFor({ ...amazon, amountCents: -9776 }, [receipt('ah', {})])).toBeNull();
  });

  it('the amount to the cent at the shop the payment names is picked — an order charged days later too', () => {
    expect(autoReceiptFor(payment(), [receipt('ah', {})])?.id).toBe('ah');
    expect(autoReceiptFor(payment({ date: '2026-11-27' }), [receipt('ah', {})])?.id).toBe('ah');
    expect(autoReceiptFor(payment({ date: '2026-11-30' }), [receipt('ah', {})])).toBeNull();
    // the shop is read from the bank's description too
    expect(autoReceiptFor(payment({ merchant: 'CCV*5812', description: 'Albert Heijn 1842 Den Haag' }), [receipt('ah', {})])?.id).toBe('ah');
  });

  it('a cent off is the person’s to pick, whatever the shop', () => {
    expect(autoReceiptFor(payment({ amountCents: -9777 }), [receipt('ah', {})])).toBeNull();
  });

  it('a photo nobody named goes by the amount and the day alone; a named one by its shop', () => {
    const photo = receipt('p', { source: 'photo' });
    expect(autoReceiptFor(payment({ merchant: 'Snackbar' }), [photo])?.id).toBe('p');
    expect(autoReceiptFor(payment({ merchant: 'Snackbar', date: '2026-11-19' }), [photo])).toBeNull();
    const named = receipt('p', { source: 'photo', merchant: 'Bakkerij van Dam' });
    expect(autoReceiptFor(payment({ merchant: 'BAKKERIJ VAN DAM UTRECHT' }), [named])?.id).toBe('p');
    // one shared word names nobody
    expect(autoReceiptFor(payment({ merchant: 'Slagerij van Leeuwen' }), [named])).toBeNull();
    // a photo of a known shop is told by that shop's fingerprint: the bank writes "AH", the receipt "Albert Heijn"
    expect(autoReceiptFor(payment({ merchant: 'AH to go 5812' }), [receipt('p', { source: 'photo', merchant: 'Albert Heijn' })])?.id).toBe('p');
  });

  it('two receipts that fit alike are the person’s to tell apart; the nearer day decides between unequal ones', () => {
    expect(autoReceiptFor(payment(), [receipt('a', {}), receipt('b', {})])).toBeNull();
    expect(autoReceiptFor(payment(), [receipt('far', { date: '2026-11-08' }), receipt('near', {})])?.id).toBe('near');
  });

  it('money that came in gets no receipt by itself', () => {
    expect(autoReceiptFor(payment({ amountCents: 9776 }), [receipt('ah', {})])).toBeNull();
  });
});

describe('#712: a receipt in another currency on a review card', () => {
  /** a made-up day's rate: a pound is 1.20 euro; £23.50 is €28.20, a payment from €27.64 to €29.61 fits */
  const convert = (cents: number, from: string, to: string) => (from === 'GBP' && to === 'EUR' ? Math.round((cents * 120) / 100) : null);
  const deli = (id: string, partial: Partial<ReceiptRow> = {}) =>
    receipt(id, { source: 'photo', merchant: 'Harbour Deli', totalCents: 2350, currency: 'GBP', date: '2026-11-14', ...partial });
  const paid = (id: string, amountCents = -2850, date = '2026-11-15') => ({ id, date, amountCents, currency: 'EUR', merchant: 'HARBOUR DELI LONDON' });
  /** the space's payments the receipt could fit: here the card's own, and whatever else is named */
  const foreign = (...others: ReturnType<typeof paid>[]) => ({ convert, paymentsNear: () => [paid('card'), ...others] });

  it('is picked through its day’s rate when it is the one receipt and the card the one payment it fits', () => {
    expect(autoReceiptFor(paid('card'), [deli('r')], foreign())?.id).toBe('r');
    // no rate known: nothing to tell it by
    expect(autoReceiptFor(paid('card'), [deli('r')])).toBeNull();
    expect(autoReceiptFor(paid('card'), [deli('r')], { ...foreign(), convert: () => null })).toBeNull();
  });

  it('never by its bare number, and never where a second payment or a second receipt fits as well', () => {
    expect(autoReceiptFor(paid('card', -2350), [deli('r')], foreign())).toBeNull();
    expect(autoReceiptFor(paid('card'), [deli('r')], foreign(paid('other', -2900, '2026-11-16')))).toBeNull();
    // a payment out of the window is no rival
    expect(autoReceiptFor(paid('card'), [deli('r')], foreign(paid('other', -2900, '2026-12-20')))?.id).toBe('r');
    expect(autoReceiptFor(paid('card'), [deli('a'), deli('b', { totalCents: 2400 })], foreign())).toBeNull();
  });

  it('a receipt in the payment’s own currency, or in none, goes by the cent as ever — and before one through a rate', () => {
    const own = receipt('own', { source: 'photo', merchant: 'Harbour Deli', totalCents: 2850, currency: 'EUR', date: '2026-11-14' });
    expect(autoReceiptFor(paid('card'), [deli('r'), own], foreign())?.id).toBe('own');
    expect(autoReceiptFor(paid('card'), [{ ...own, currency: undefined }], foreign())?.id).toBe('own');
    // also where only the foreign one names the shop: to the cent is told apart from a band, so the photo is picked as ever
    const unnamed = receipt('unnamed', { source: 'photo', totalCents: 2850, currency: 'EUR', date: '2026-11-15' });
    expect(autoReceiptFor(paid('card'), [deli('r'), unnamed], foreign())?.id).toBe('unnamed');
  });
});
