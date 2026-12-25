import { afterEach, describe, expect, it } from 'vitest';
import {
  FOREIGN_OVER,
  FOREIGN_UNDER,
  bestMatch,
  candidateLadder,
  compareFits,
  expensesByCost,
  foreignReceiptDays,
  foreignTotal,
  inOtherCurrency,
  knownTotal,
  matchCandidates,
  parseReceiptText,
  rateDaysOf,
  receiptAsk,
  receiptCurrency,
  receiptFit,
  receiptParty,
  receiptSetFor,
  setCatalogStorePatterns,
} from './storeReceipts';
import type { ConvertOnDay, MatchableReceipt } from './storeReceipts';
import type { TxView } from '@/db/types';

const tx = (partial: Partial<TxView>): TxView =>
  ({
    id: Math.random().toString(36).slice(2),
    spaceId: 's1',
    accountId: 'a1',
    date: '2026-07-05',
    amountCents: -2350,
    currency: 'EUR',
    merchant: 'Albert Heijn',
    txType: 'expense',
    needsReview: 0,
    deleted: 0,
    ...partial,
  }) as TxView;

const receipt: MatchableReceipt = { id: 'r1', source: 'ah', date: '2026-07-05', totalCents: 2350 };

describe('receipt ↔ transaction matching', () => {
  afterEach(() => setCatalogStorePatterns([])); // catalog overrides never leak between tests

  it('amount ±2c and date ±2d bound the candidates', () => {
    const txs = [
      tx({ id: 'hit' }),
      tx({ id: 'wrong-amount', amountCents: -2500 }),
      tx({ id: 'wrong-date', date: '2026-07-01' }),
      tx({ id: 'near-amount', amountCents: -2351 }),
    ];
    const ids = matchCandidates(receipt, txs).map((t) => t.id);
    expect(ids).toContain('hit');
    expect(ids).toContain('near-amount');
    expect(ids).not.toContain('wrong-amount');
    expect(ids).not.toContain('wrong-date');
  });

  it('the cost lookup hands a receipt exactly the payments the amount rule lets through', () => {
    const txs = [
      tx({ id: 'exact' }),
      tx({ id: 'two-up', amountCents: -2352 }),
      tx({ id: 'two-down', amountCents: -2348 }),
      tx({ id: 'three-up', amountCents: -2353 }),
      tx({ id: 'other-day', date: '2026-01-01' }), // the date rule is matchCandidates' to apply
      tx({ id: 'income', amountCents: 2350, txType: 'income' }),
      tx({ id: 'gone', deleted: 1 }),
      tx({ id: 'moved', txType: 'transfer' }),
    ];
    const near = expensesByCost(txs);
    expect(near(receipt).map((t) => t.id).sort()).toEqual(['exact', 'other-day', 'two-down', 'two-up']);
    for (const totalCents of [2347, 2350.5, 2355, 10]) {
      const walked = txs.filter((t) => t.deleted === 0 && t.txType === 'expense' && Math.abs(-t.amountCents - totalCents) <= 2);
      expect(near({ ...receipt, totalCents }).map((t) => t.id).sort(), String(totalCents)).toEqual(walked.map((t) => t.id).sort());
    }
    expect(bestMatch(receipt, near(receipt), new Set())).toBe(bestMatch(receipt, txs, new Set()));
  });

  it('auto-attaches only an unambiguous winner', () => {
    const clear = [tx({ id: 'only' })];
    expect(bestMatch(receipt, clear, new Set())).toBe('only');

    const twins = [tx({ id: 'a' }), tx({ id: 'b' })];
    expect(bestMatch(receipt, twins, new Set())).toBeNull();

    const tied = [tx({ id: 'ah-one' }), tx({ id: 'other', merchant: 'Snackbar' })];
    expect(bestMatch(receipt, tied, new Set())).toBe('ah-one');

    expect(bestMatch(receipt, clear, new Set(['only']))).toBeNull();

    expect(bestMatch(receipt, [tx({ id: 'near', amountCents: -2351 })], new Set())).toBeNull();
    expect(bestMatch(receipt, [tx({ id: 'foreign', merchant: 'Snackbar' })], new Set())).toBeNull();
  });

  it('a photo is told by its shop’s name — and by amount and day alone while nobody named it (#567)', () => {
    const photo: MatchableReceipt = { id: 'p1', source: 'photo', date: '2026-07-05', totalCents: 2350 };
    expect(bestMatch(photo, [tx({ id: 'only', merchant: 'Snackbar' })], new Set())).toBe('only');
    expect(bestMatch(photo, [tx({ id: 'a', merchant: 'Snackbar' }), tx({ id: 'b', merchant: 'Bakker' })], new Set())).toBeNull();
    const named = { ...photo, merchant: 'Bakker Bart' };
    expect(bestMatch(named, [tx({ id: 'a', merchant: 'Snackbar' }), tx({ id: 'b', merchant: 'BAKKER BART UTRECHT' })], new Set())).toBe('b');
    expect(bestMatch(named, [tx({ id: 'a', merchant: 'Snackbar' })], new Set())).toBeNull();
    expect(bestMatch(photo, [tx({ id: 'near', amountCents: -2351 })], new Set())).toBeNull();
    expect(bestMatch(photo, [tx({ id: 'late', date: '2026-07-09' })], new Set())).toBeNull();
  });

  it('#650: whose shop a payment went to is read from the bank’s title and description', () => {
    expect(receiptParty({ source: 'ah' }, { merchant: 'Albert Heijn 1842' })).toBe('same');
    expect(receiptParty({ source: 'ah' }, { merchant: 'CCV*5812', description: 'AH to go Den Haag' })).toBe('same');
    expect(receiptParty({ source: 'ah' }, { merchant: 'WWW.AMAZON.* H40FC73G5' })).toBe('other');
    expect(receiptParty({ source: 'amazon-nl' }, { merchant: 'AMZN Mktp NL*2K4' })).toBe('same');
    // a connector nobody wrote a fingerprint for goes by the name on its receipts, or names nobody
    expect(receiptParty({ source: 'newshop', merchant: 'Hema' }, { merchant: 'HEMA EV 123 DEN HAAG' })).toBe('same');
    expect(receiptParty({ source: 'newshop' }, { merchant: 'Hema' })).toBe('other');
    expect(receiptParty({ source: 'photo' }, { merchant: 'Hema' })).toBe('unknown');
    expect(receiptParty({ source: 'photo', merchant: 'Bakkerij van Dam' }, { merchant: 'Slagerij van Leeuwen' })).toBe('other');
  });

  it('#650: fits rank by the amount to the cent, then the shop, then how near amount and day are', () => {
    const pay = { date: '2026-07-05', amountCents: -2350, merchant: 'Albert Heijn' };
    const fit = (source: string, totalCents: number, date = '2026-07-05') => receiptFit({ source, totalCents, date }, pay);
    expect(fit('ah', 2350)).toEqual({ gapCents: 0, days: 0, party: 'same', fits: true, converted: false });
    const ranked = [fit('bol', 2352), fit('ah', 2400), fit('bol', 2350), fit('ah', 2350, '2026-07-07'), fit('ah', 2350)].sort(compareFits);
    expect(ranked.map((f) => `${f.party}:${f.gapCents}:${f.days}`)).toEqual(['same:0:0', 'same:0:2', 'other:0:0', 'same:50:0', 'other:2:0']);
  });

  it('payment tails constrain matching when a candidate account matches (R5)', () => {
    const paid: MatchableReceipt = { ...receipt, payment: { method: 'PINNEN', accountTail: '4321' } };
    const txs = [tx({ id: 'right-card' }), tx({ id: 'other-card' })];
    const tails: Record<string, string> = { 'right-card': 'NL0012344321', 'other-card': 'NL0099998888' };
    const tailOf = (row: TxView) => tails[row.id];
    expect(bestMatch(paid, txs, new Set(), tailOf)).toBe('right-card');
    // no candidate matches the tail (store card ≠ IBAN): nobody is excluded
    const strangers = [tx({ id: 'only' })];
    expect(bestMatch({ ...receipt, payment: { accountTail: '0000' } }, strangers, new Set(), tailOf)).toBe('only');
  });

  it('operator store patterns from the catalog override the bundled fingerprint (R9)', () => {
    setCatalogStorePatterns([{ id: 'ah', patterns: ['appie market'] }]);
    const custom = [tx({ id: 'custom', merchant: 'APPIE MARKET AMSTERDAM' }), tx({ id: 'other', merchant: 'Snackbar' })];
    expect(bestMatch(receipt, custom, new Set())).toBe('custom');
    // a broken operator regex never breaks matching — bundled rules return
    setCatalogStorePatterns([{ id: 'ah', patterns: ['('] }]);
    expect(bestMatch(receipt, [tx({ id: 'ah-again' })], new Set())).toBe('ah-again');
  });

  it('the picker ladder widens on demand: near matches, same price, latest', () => {
    const txs = [
      tx({ id: 'near', date: '2026-07-05' }),
      tx({ id: 'same-price-far', date: '2026-06-01' }),
      tx({ id: 'other-latest', date: '2026-07-04', amountCents: -999 }),
      tx({ id: 'income', txType: 'income', amountCents: 2350 }),
    ];
    const ladder = candidateLadder(receipt, txs);
    expect(ladder.primary.map((t) => t.id)).toEqual(['near']);
    expect(ladder.more.map((t) => t.id)).toEqual(['same-price-far', 'other-latest']);
  });
});

describe('#712: a receipt in another currency', () => {
  /** a made-up day's rate: a pound is 1.20 euro, nothing else is known */
  const POUND: ConvertOnDay = (cents, from, to) => (from === 'GBP' && to === 'EUR' ? Math.round((cents * 120) / 100) : null);
  // £23.50 is €28.20 by it: a payment from €27.64 (2% under) to €29.61 (5% over) fits
  const deli: MatchableReceipt = { id: 'r-gbp', source: 'photo', date: '2026-07-05', totalCents: 2350, currency: 'GBP', merchant: 'Harbour Deli' };
  const abroad = (partial: Partial<TxView>) => tx({ merchant: 'HARBOUR DELI LONDON', amountCents: -2850, ...partial });
  /** `null`: no rate known */
  const pick = (payments: TxView[], convert: ConvertOnDay | null = POUND, taken: string[] = []) =>
    bestMatch(deli, payments, new Set(taken), undefined, convert ?? undefined);

  it('asks for its total at the day’s rate inside a band; nothing without a rate; its own currency, or none, asks the cent', () => {
    expect(receiptAsk(deli, 'EUR', POUND)).toEqual({ cents: 2820, low: 2764, high: 2961, converted: true });
    expect(receiptAsk(deli, 'EUR')).toBeNull();
    expect(receiptAsk(deli, 'USD', POUND)).toBeNull();
    expect(receiptAsk(deli, 'GBP', POUND)).toEqual({ cents: 2350, low: 2348, high: 2352, converted: false });
    // the band in a receipt's own currency is two hundredths of its major unit, and at least one minor unit
    expect(receiptAsk({ ...deli, currency: 'JPY', totalCents: 1500 }, 'JPY')).toEqual({ cents: 1500, low: 1499, high: 1501, converted: false });
    expect(receiptAsk({ ...deli, currency: 'KWD', totalCents: 2350 }, 'KWD')).toEqual({ cents: 2350, low: 2330, high: 2370, converted: false });
    expect(receiptAsk({ ...deli, currency: undefined }, 'EUR', POUND)).toMatchObject({ cents: 2350, converted: false });
    expect(inOtherCurrency(deli, 'EUR')).toBe(true);
    expect(inOtherCurrency(deli, '')).toBe(false);
    expect(inOtherCurrency({}, 'EUR')).toBe(false);
    expect([FOREIGN_UNDER, FOREIGN_OVER]).toEqual([0.02, 0.05]);
  });

  it('the one payment inside the band is proposed: 2% under to 5% over, two days either side, the shop named', () => {
    expect(pick([abroad({ id: 'pay' })])).toBe('pay');
    expect(pick([abroad({ id: 'low', amountCents: -2764 })])).toBe('low');
    expect(pick([abroad({ id: 'high', amountCents: -2961 })])).toBe('high');
    expect(pick([abroad({ id: 'under', amountCents: -2763 })])).toBeNull();
    expect(pick([abroad({ id: 'over', amountCents: -2962 })])).toBeNull();
    expect(pick([abroad({ id: 'booked-later', date: '2026-07-07' })])).toBe('booked-later');
    expect(pick([abroad({ id: 'too-late', date: '2026-07-08' })])).toBeNull();
    expect(pick([abroad({ id: 'other-shop', merchant: 'Snackbar' })])).toBeNull();
    expect(pick([abroad({ id: 'no-rate' })], null)).toBeNull();
  });

  it('never by the bare number; two payments in the band are the person’s to tell apart, one holding a receipt is out of it', () => {
    expect(pick([abroad({ id: 'bare', amountCents: -2350 })])).toBeNull();
    expect(pick([abroad({ id: 'bare', amountCents: -2350 })], null)).toBeNull();
    expect(pick([abroad({ id: 'a' }), abroad({ id: 'b', amountCents: -2900 })])).toBeNull();
    expect(pick([abroad({ id: 'a' }), abroad({ id: 'b', amountCents: -2900 })], POUND, ['a'])).toBe('b');
  });

  it('a payment in the receipt’s own currency goes first: to the cent it is the one, a cent off leaves both to the person', () => {
    expect(pick([abroad({ id: 'eur' }), abroad({ id: 'gbp', currency: 'GBP', amountCents: -2350 })])).toBe('gbp');
    expect(pick([abroad({ id: 'eur' }), abroad({ id: 'gbp-near', currency: 'GBP', amountCents: -2351 })])).toBeNull();
  });

  it('the cost lookup serves every currency the payments come in, exactly as the amount rule does', () => {
    const txs = [
      abroad({ id: 'eur' }),
      abroad({ id: 'eur-cheap', amountCents: -2000 }),
      abroad({ id: 'bare', amountCents: -2350 }),
      abroad({ id: 'gbp', currency: 'GBP', amountCents: -2351 }),
    ];
    const near = expensesByCost(txs);
    expect(near(deli, POUND).map((t) => t.id).sort()).toEqual(['eur', 'gbp']);
    expect(matchCandidates(deli, txs, undefined, POUND).map((t) => t.id).sort()).toEqual(['eur', 'gbp']);
    expect(near(deli).map((t) => t.id)).toEqual(['gbp']);
  });

  it('a fit through a rate says how far the payment is from the converted total; with no rate it fits nothing and ranks behind', () => {
    expect(receiptFit(deli, abroad({}), POUND)).toEqual({ gapCents: 30, days: 0, party: 'same', fits: true, converted: true });
    expect(receiptFit(deli, abroad({}))).toMatchObject({ gapCents: Number.MAX_SAFE_INTEGER, fits: false, converted: false });
    expect(receiptFit(deli, abroad({ amountCents: -2350 }), POUND).fits).toBe(false);
    const own = receiptFit({ ...deli, currency: 'EUR', totalCents: 2850 }, abroad({}), POUND);
    expect([receiptFit(deli, abroad({}), POUND), own].sort(compareFits)[0]).toBe(own);
  });

  it('only the days of receipts near a payment in another currency want a rate', () => {
    const receipts = [deli, { date: '2026-07-20', currency: 'GBP' }, { date: '2026-07-05' }];
    const payments = [abroad({ date: '2026-07-06' }), abroad({ date: '2026-07-20', currency: 'GBP' }), abroad({ date: '2026-07-20', amountCents: 2000 })];
    expect(foreignReceiptDays(receipts, payments, 2)).toEqual(['2026-07-05']);
    expect(foreignReceiptDays(receipts, payments, 0)).toEqual([]);
    expect(foreignReceiptDays([{ date: '2026-07-05' }], payments, 2)).toEqual([]);
  });

  it('the picker’s same-price rung reads it through the rate too', () => {
    const txs = [abroad({ id: 'near' }), abroad({ id: 'far-band', date: '2026-06-01', amountCents: -2900 }), abroad({ id: 'far-bare', date: '2026-06-02', amountCents: -2350 })];
    const ladder = candidateLadder(deli, txs, POUND);
    expect(ladder.primary.map((t) => t.id)).toEqual(['near']);
    expect(ladder.more.map((t) => t.id)).toEqual(['far-band', 'far-bare']);
  });

  it('only a receipt in another currency needs its day’s rate, and only it has a total to carry over', () => {
    const pounds = { date: '2026-11-14', totalCents: 2350, currency: 'GBP' };
    expect(rateDaysOf(pounds, 'EUR')).toEqual(['2026-11-14']);
    expect(rateDaysOf(pounds, 'GBP')).toEqual([]);
    expect(rateDaysOf(pounds, 'EUR', false)).toEqual([]);
    expect(rateDaysOf({ date: '2026-11-14' }, 'EUR')).toEqual([]);
    expect(rateDaysOf(null, 'EUR')).toEqual([]);
    expect(foreignTotal(pounds, 'EUR')).toBe(2350);
    expect(foreignTotal(pounds, 'GBP')).toBeUndefined();
    expect(foreignTotal(null, 'EUR')).toBeUndefined();
  });
});

describe('#804: a receipt in lira on a euro card payment', () => {
  // made-up day's rate: 36 lira to the euro, so 450 lira is 12.50 euro
  const LIRA: ConvertOnDay = (cents, from, to) => (from === 'TRY' && to === 'EUR' ? Math.round(cents / 36) : null);
  const bazaar: MatchableReceipt = { id: 'r-try', source: 'photo', date: '2026-07-05', totalCents: 45_000, currency: 'TRY', merchant: 'Harbour Bazaar' };

  it('is matched through the rate of its day, never by its own figure, and keeps its lira total', () => {
    const card = tx({ id: 'card', merchant: 'HARBOUR BAZAAR', amountCents: -1_290 });
    expect(bestMatch(bazaar, [card], new Set(), undefined, LIRA)).toBe('card');
    expect(bestMatch(bazaar, [card], new Set())).toBeNull();
    expect(receiptAsk(bazaar, 'EUR', LIRA)).toMatchObject({ cents: 1_250, converted: true });
    expect(receiptCurrency(bazaar, 'EUR', 'EUR')).toBe('TRY');
  });
});

describe('which currency a receipt is in', () => {
  it('its own; one that names none is in the payment it is on, else in the space’s', () => {
    expect(receiptCurrency({ currency: 'TRY' }, 'EUR', 'EUR')).toBe('TRY');
    expect(receiptCurrency({}, 'USD', 'EUR')).toBe('USD');
    expect(receiptCurrency({}, undefined, 'EUR')).toBe('EUR');
  });
});

describe('#797: a receipt whose total is estimated or not known', () => {
  const estimated: MatchableReceipt = { ...receipt, id: 'r-est' };
  const unknown: MatchableReceipt = { ...receipt, id: 'r-none', totalCents: null };

  it('an estimated total is matched as a stated one: it is the best figure there is', () => {
    const txs = [tx({ id: 'exact' })];
    expect(matchCandidates(estimated, txs).map((t) => t.id)).toEqual(['exact']);
    expect(bestMatch(estimated, txs, new Set())).toBe('exact');
  });

  it('a total not known asks no amount: no candidate by amount, never attached by itself', () => {
    const txs = [tx({ id: 'same-day' }), tx({ id: 'zero', amountCents: 0 })];
    expect(receiptAsk(unknown, 'EUR')).toBeNull();
    expect(matchCandidates(unknown, txs)).toEqual([]);
    expect(expensesByCost(txs)(unknown)).toEqual([]);
    expect(bestMatch(unknown, txs, new Set())).toBeNull();
  });

  it('it still fits by shop and day, as the weakest of its shop, and the picker lists it among the latest payments', () => {
    const payment = tx({ id: 'p' });
    const fit = receiptFit(unknown, payment);
    expect(fit).toMatchObject({ fits: false, party: 'same', days: 0, converted: false });
    expect(compareFits(receiptFit(receipt, payment), fit)).toBeLessThan(0);
    expect(compareFits(receiptFit({ ...receipt, totalCents: 9999 }, payment), fit)).toBeLessThan(0);
    const ladder = candidateLadder(unknown, [payment]);
    expect(ladder.primary).toEqual([]);
    expect(ladder.more.map((t) => t.id)).toEqual(['p']);
  });

  it('a total is known unless it is null, or the 0 a photo of before kept for “nobody gave an amount yet”', () => {
    expect(knownTotal({ source: 'ah', totalCents: 1200 })).toBe(1200);
    expect(knownTotal({ source: 'ah', totalCents: null })).toBeNull();
    expect(knownTotal({ source: 'photo', totalCents: 0 })).toBeNull();
    expect(knownTotal({ source: 'photo', totalCents: 450 })).toBe(450);
    // a row that came without the field at all
    const bare = { id: 'r-bare', source: 'ah', date: '2026-07-05' } as MatchableReceipt;
    expect(knownTotal(bare)).toBeNull();
    expect(receiptAsk(bare, 'EUR')).toBeNull();
  });

  it('in another currency with no total its lines carry over by themselves', () => {
    expect(foreignTotal({ totalCents: null, currency: 'GBP' }, 'EUR')).toBeNull();
    expect(foreignTotal({ totalCents: null, currency: 'EUR' }, 'EUR')).toBeUndefined();
  });
});

describe('#806: receipts that only together are a payment', () => {
  const pay = { date: '2026-07-05', amountCents: -5000, currency: 'EUR', merchant: 'AMZN Mktp NL*2K4' };
  const shop = (id: string, totalCents: number | null, extra: Partial<MatchableReceipt> & { totalSure?: 'est' } = {}) =>
    ({ id, source: 'amazon-nl', date: '2026-07-03', totalCents, currency: 'EUR', ...extra });

  it('the one set of two to four of the shop’s receipts that adds up to the payment to the cent, while none does alone', () => {
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', 3000), shop('c', 1250)], 14)).toEqual(['a', 'b']);
    expect(receiptSetFor(pay, [shop('a', 1000), shop('b', 1500), shop('c', 2500), shop('d', 999)], 14)).toEqual(['a', 'b', 'c']);
    expect(receiptSetFor(pay, [shop('a', 1000), shop('b', 1000), shop('c', 1500), shop('d', 1500)], 14)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('nothing when one receipt alone is the payment, when two sets fit, or when none does', () => {
    expect(receiptSetFor(pay, [shop('a', 5000), shop('b', 2000), shop('c', 3000)], 14)).toBeNull();
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', 3000), shop('c', 2000)], 14)).toBeNull();
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', 2999)], 14)).toBeNull();
    // five would be needed: more than a suggestion goes by
    expect(receiptSetFor(pay, ['a', 'b', 'c', 'd', 'e'].map((id) => shop(id, 1000)), 14)).toBeNull();
  });

  it('only the shop’s receipts of the payment’s currency, near its day, with a stated total', () => {
    const fits = [shop('a', 2000), shop('b', 3000)];
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', 3000, { source: 'bol' })], 14)).toBeNull();
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', 3000, { currency: 'GBP' })], 14)).toBeNull();
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', 3000, { date: '2026-06-01' })], 14)).toBeNull();
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', 3000, { totalSure: 'est' })], 14)).toBeNull();
    expect(receiptSetFor(pay, [shop('a', 2000), shop('b', null), shop('c', 3000)], 14)).toEqual(['a', 'c']);
    expect(receiptSetFor(pay, fits, 14)).toEqual(['a', 'b']);
  });
});

describe('OCR text parsing', () => {
  it('extracts item lines and skips register noise', () => {
    const items = parseReceiptText(
      ['AH BANANEN 1,89', '2 x KAAS JONG 7,98', 'SUBTOTAAL 9,87', 'BONUSKAART 0,50-', 'TOTAAL 9,37', 'PINNEN 9,37'].join('\n'),
    );
    expect(items).toEqual([
      { name: 'AH BANANEN', qty: undefined, totalCents: 189 },
      { name: 'KAAS JONG', qty: 2, totalCents: 798 },
    ]);
  });

  it('a line that ends in a minus lowers the receipt: it is a discount, never a product that costs', () => {
    const items = parseReceiptText(['AH BANANEN 1,89', 'PRIJSVOORDEEL 0,50-', 'ACTIE 2E HALVE PRIJS 1.15 -', 'GRATIS 0,00-'].join('\n'));
    expect(items).toEqual([
      { name: 'AH BANANEN', qty: undefined, totalCents: 189 },
      { name: 'PRIJSVOORDEEL', qty: undefined, totalCents: -50, kind: 'discount' },
      { name: 'ACTIE 2E HALVE PRIJS', qty: undefined, totalCents: -115, kind: 'discount' },
    ]);
  });

  it('reads the prices in the receipt currency: yen, euro and dinar', () => {
    const text = ['BANANEN 1,89', 'KAAS 7,00'].join('\n');
    const totals = (currency: string) => parseReceiptText(text, currency).map((item) => item.totalCents);
    expect(totals('JPY')).toEqual([7]);
    expect(totals('EUR')).toEqual([189, 700]);
    expect(totals('KWD')).toEqual([1890, 7000]);
  });

  it('garbage in, nothing out', () => {
    expect(parseReceiptText('')).toEqual([]);
    expect(parseReceiptText('welkom bij albert heijn\nfijne dag')).toEqual([]);
  });
});

describe('a published catalogue in a shape the app does not expect', () => {
  it('is skipped rule by rule: the start of the app and the matching of receipts go on', () => {
    const odd = [{ id: 'no-patterns' }, null, { id: 'not-text', patterns: [7, null] }, { id: 'bad', patterns: ['(('] }, { id: 'good', patterns: [' corner shop '] }];
    expect(() => setCatalogStorePatterns(odd as never)).not.toThrow();
    expect(() => setCatalogStorePatterns({ stores: 'none' } as never)).not.toThrow();
    setCatalogStorePatterns([]);
  });
});

