import { describe, expect, it } from 'vitest';
import {
  addDays,
  canBeRecurringCost,
  computeRange,
  costsTotal,
  cycleKeyOf,
  cycleMonths,
  effectiveAmountCents,
  isDueWithin,
  monthlyRecurringSeries,
  nextDueDate,
  occurrencesBetween,
  previousDueDate,
  recurringsInScope,
  recurringAmountMatches,
  recurringCurrency,
  summarize,
} from './recurring';
import { detectRecurring } from './detectRecurring';
import type { RecurringRow } from '@/db/types';
import type { RateBook } from './fx';
import { NO_RATE_BOOK } from './spaceLens';

/** dollars per euro, on any day asked */
const usdBook = (usdPerEur: number): RateBook => ({
  between: (from, to, on) => {
    if (from === 'USD' && to === 'EUR') return { rate: 1 / usdPerEur, on, source: 'ECB' };
    if (from === 'EUR' && to === 'USD') return { rate: usdPerEur, on, source: 'ECB' };
    return null;
  },
});
const EURO_SPACE = { currency: 'EUR', book: NO_RATE_BOOK };
const pay = (date: string, amountCents: number, currency = 'EUR', id = date) => ({ id, date, amountCents, currency });

const rec = (over: Partial<RecurringRow>): RecurringRow =>
  ({
    id: 'r1',
    spaceId: 's1',
    name: 'Netflix',
    kind: 'subscription',
    amountCents: 1399,
    every: 'month',
    dueDay: 7,
    active: 1,
    deleted: 0,
    fieldVersions: {},
    ...over,
  }) as RecurringRow;

describe('recurring occurrences', () => {
  it('monthly occurrences clamp the due day to shorter months', () => {
    expect(occurrencesBetween(rec({ dueDay: 31 }), '2026-01-01', '2026-03-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
  });

  it('yearly costs occur once, in their due month', () => {
    const yearly = rec({ every: 'year', dueMonth: 3, dueDay: 15 });
    expect(occurrencesBetween(yearly, '2026-01-01', '2026-12-31')).toEqual(['2026-03-15']);
    expect(occurrencesBetween(yearly, '2026-04-01', '2026-12-31')).toEqual([]);
  });

  it('since/until bound the lifetime', () => {
    const bounded = rec({ since: '2026-02-01', until: '2026-03-31' });
    expect(occurrencesBetween(bounded, '2026-01-01', '2026-12-31')).toEqual(['2026-02-07', '2026-03-07']);
  });

  it('nextDueDate finds the next occurrence and respects active/until', () => {
    expect(nextDueDate(rec({}), '2026-07-08')).toBe('2026-08-07');
    expect(nextDueDate(rec({}), '2026-07-07')).toBe('2026-07-07'); // due today counts
    expect(nextDueDate(rec({ active: 0 }), '2026-07-01')).toBeNull();
    expect(nextDueDate(rec({ until: '2026-07-31' }), '2026-07-10')).toBeNull();
  });

  it('isDueWithin covers the home "upcoming week" block', () => {
    expect(isDueWithin(rec({ dueDay: 12 }), '2026-07-08', 7)).toBe(true);
    expect(isDueWithin(rec({ dueDay: 20 }), '2026-07-08', 7)).toBe(false);
    expect(addDays('2026-07-28', 7)).toBe('2026-08-04');
  });
});

describe('every-N and weekly cadences', () => {
  it('every 3 months anchors its cycle on `since`', () => {
    const quarterly = rec({ everyN: 3, since: '2026-02-10', dueDay: 10 });
    expect(occurrencesBetween(quarterly, '2026-01-01', '2026-12-31')).toEqual([
      '2026-02-10',
      '2026-05-10',
      '2026-08-10',
      '2026-11-10',
    ]);
    expect(nextDueDate(quarterly, '2026-07-09')).toBe('2026-08-10');
  });

  it('every 2 years skips the odd years', () => {
    const biennial = rec({ every: 'year', everyN: 2, since: '2024-06-01', dueMonth: 6, dueDay: 1 });
    expect(occurrencesBetween(biennial, '2024-01-01', '2028-12-31')).toEqual(['2024-06-01', '2026-06-01', '2028-06-01']);
    expect(occurrencesBetween(biennial, '2025-01-01', '2025-12-31')).toEqual([]);
    // next cycle can be years out — the scan horizon must reach it
    expect(nextDueDate(rec({ every: 'year', everyN: 5, since: '2024-03-01', dueMonth: 3, dueDay: 1 }), '2026-07-09')).toBe(
      '2029-03-01',
    );
  });

  it('weekly cadences step in 7×N-day strides from the anchor', () => {
    const biweekly = rec({ every: 'week', everyN: 2, since: '2026-07-03' });
    expect(occurrencesBetween(biweekly, '2026-07-01', '2026-08-31')).toEqual([
      '2026-07-03',
      '2026-07-17',
      '2026-07-31',
      '2026-08-14',
      '2026-08-28',
    ]);
    expect(nextDueDate(biweekly, '2026-07-09')).toBe('2026-07-17');
    expect(nextDueDate(biweekly, '2026-07-17')).toBe('2026-07-17');
    expect(occurrencesBetween(rec({ every: 'week' }), '2026-07-01', '2026-08-31')).toEqual([]);
    expect(
      occurrencesBetween(rec({ every: 'week', since: '2026-07-03', until: '2026-07-15' }), '2026-07-01', '2026-08-31'),
    ).toEqual(['2026-07-03', '2026-07-10']);
  });

  it('cycleKeyOf buckets payments into one slot per billing cycle', () => {
    const quarterly = rec({ everyN: 3, since: '2026-02-10' });
    expect(cycleKeyOf(quarterly, '2026-02-12')).toBe(cycleKeyOf(quarterly, '2026-04-30'));
    expect(cycleKeyOf(quarterly, '2026-05-01')).not.toBe(cycleKeyOf(quarterly, '2026-04-30'));

    const biweekly = rec({ every: 'week', everyN: 2, since: '2026-07-03' });
    expect(cycleKeyOf(biweekly, '2026-07-04')).toBe(cycleKeyOf(biweekly, '2026-07-16'));
    expect(cycleKeyOf(biweekly, '2026-07-17')).not.toBe(cycleKeyOf(biweekly, '2026-07-16'));

    expect(cycleKeyOf(rec({}), '2026-07-15')).toBe('2026-07');
    expect(cycleKeyOf(rec({ every: 'year' }), '2026-07-15')).toBe('2026');
  });

  it('previousDueDate steps one cycle back from a due date, across a year’s end and into a shorter month', () => {
    expect(previousDueDate(rec({ every: 'year', dueDay: 20, dueMonth: 5 }), '2027-05-20')).toBe('2026-05-20');
    expect(previousDueDate(rec({ every: 'year', everyN: 2, dueDay: 20, dueMonth: 5 }), '2027-05-20')).toBe('2025-05-20');
    expect(previousDueDate(rec({ dueDay: 15 }), '2026-01-15')).toBe('2025-12-15');
    // a quarterly cost due on the 31st: its November date is the 30th
    expect(previousDueDate(rec({ everyN: 3, dueDay: 31 }), '2026-02-28')).toBe('2025-11-30');
    expect(previousDueDate(rec({ every: 'week', everyN: 2 }), '2026-07-17')).toBe('2026-07-03');
  });

  it('#690: a graph’s scope leaves in the kinds, the luxury side and the main categories it names — and everything where it names nothing', () => {
    const costs = [
      rec({ id: 'rent', kind: 'fixed', catId: 'housingRent' }),
      rec({ id: 'box', kind: 'subscription', luxury: 1, catId: 'restaurants' }),
      rec({ id: 'club', kind: 'subscription', catId: 'coffee' }),
      rec({ id: 'loose', kind: 'fixed', luxury: 1, catId: undefined }),
    ];
    const mainOf = (catId: string | undefined) => ({ housingRent: 'housing', restaurants: 'consumption', coffee: 'consumption' })[catId ?? ''] ?? '';
    const ids = (scope: Parameters<typeof recurringsInScope>[1]) => recurringsInScope(costs, scope, mainOf).map((cost) => cost.id);
    expect(ids({})).toEqual(['rent', 'box', 'club', 'loose']);
    expect(ids({ kinds: ['subscription'] })).toEqual(['box', 'club']);
    expect(ids({ luxury: 'only' })).toEqual(['box', 'loose']);
    expect(ids({ luxury: 'without' })).toEqual(['rent', 'club']);
    expect(ids({ catIds: ['consumption'] })).toEqual(['box', 'club']);
    // a cost without a category answers to the empty id
    expect(ids({ catIds: ['', 'housing'] })).toEqual(['rent', 'loose']);
    expect(ids({ kinds: ['subscription'], luxury: 'without', catIds: ['consumption'] })).toEqual(['club']);
    expect(ids({ kinds: [] })).toEqual([]);
  });

  it('cycleMonths monthlyizes any cadence for insights', () => {
    expect(cycleMonths(rec({}))).toBe(1);
    expect(cycleMonths(rec({ everyN: 3 }))).toBe(3);
    expect(cycleMonths(rec({ every: 'year' }))).toBe(12);
    expect(cycleMonths(rec({ every: 'week' }))).toBeCloseTo(0.23, 1);
  });
});

describe('recurring amounts and summaries', () => {
  it('#649: a payment near the estimate matches; the same amount coming in never does', () => {
    const rec = { amountCents: 6_973, currency: 'EUR' };
    expect(recurringAmountMatches(rec, pay('2026-07-01', -6_973), null)).toBe(true);
    expect(recurringAmountMatches(rec, pay('2026-07-01', -8_000), null)).toBe(true);
    expect(recurringAmountMatches(rec, pay('2026-07-01', -9_000), null)).toBe(false);
    expect(recurringAmountMatches(rec, pay('2026-07-01', 6_973), null)).toBe(false);
    expect(canBeRecurringCost(0)).toBe(false);
  });

  it('a small cost may lie one major unit off whatever its currency: one euro, one yen, one dinar', () => {
    const match = (cents: number, paid: number, currency: string) =>
      recurringAmountMatches({ amountCents: cents, currency }, pay('2026-07-01', paid, currency), null);
    expect(match(200, -300, 'EUR')).toBe(true);
    expect(match(100, -125, 'JPY')).toBe(true);
    expect(match(100, -150, 'JPY')).toBe(false);
    expect(match(2, -3, 'JPY')).toBe(true);
    expect(match(2_000, -3_000, 'KWD')).toBe(true);
    expect(match(2_000, -3_001, 'KWD')).toBe(false);
  });

  it('a dollar cost is matched by dollar payments in dollars, and never by a euro payment of the same figure on its own', () => {
    const cost = { amountCents: 999, currency: 'USD' };
    expect(recurringAmountMatches(cost, pay('2026-07-09', -999, 'USD'), null)).toBe(true);
    expect(recurringAmountMatches(cost, pay('2026-07-09', -999, 'EUR'), null)).toBe(false);
    // where a person confirms, a payment in another currency is weighed converted at its own date
    expect(recurringAmountMatches(cost, pay('2026-07-09', -800, 'EUR'), usdBook(1.25))).toBe(true);
    expect(recurringAmountMatches(cost, pay('2026-07-09', -400, 'EUR'), usdBook(1.25))).toBe(false);
    // and without a rate it is not weighed at all
    expect(recurringAmountMatches(cost, pay('2026-07-09', -800, 'EUR'), NO_RATE_BOOK)).toBe(false);
  });

  it('a yen cost beside a euro space weighs one yen as its small step, not one euro', () => {
    const cost = { amountCents: 3, currency: 'JPY' };
    expect(recurringAmountMatches(cost, pay('2026-07-09', -4, 'JPY'), null)).toBe(true);
    expect(recurringAmountMatches(cost, pay('2026-07-09', -100, 'JPY'), null)).toBe(false);
  });

  it('the amount is the USER value — linked actuals never rewrite it (2026-07-24 ruling)', () => {
    // drift is surfaced via detectPriceChange + a one-tap update instead
    expect(effectiveAmountCents(rec({ amountCents: 1000 }))).toBe(1000);
    expect(effectiveAmountCents(rec({ amountCents: -1000 }))).toBe(1000);
  });

  it('computeRange + summarize produce period totals, paid and remaining', () => {
    const rent = rec({ id: 'rent', name: 'Rent', kind: 'fixed', amountCents: 74000, dueDay: 1 });
    const netflix = rec({ id: 'nfx', luxury: 1 });
    const linked = new Map([['rent', [pay('2026-07-01', -74000)]]]);

    const computed = computeRange([rent, netflix], linked, { from: '2026-07-01', to: '2026-07-31', today: '2026-07-08' }, EURO_SPACE);
    const rentRow = computed.find((c) => c.rec.id === 'rent')!;
    expect(rentRow).toMatchObject({ expectedCents: 74000, paidCents: 74000, paid: true, currency: 'EUR', paidEstimated: false, paidMissing: [] });
    const nfxRow = computed.find((c) => c.rec.id === 'nfx')!;
    expect(nfxRow).toMatchObject({ expectedCents: 1399, paidCents: 0, paid: false });

    expect(summarize(computed, EURO_SPACE)).toEqual({
      totalCents: 75399,
      paidCents: 74000,
      remainingCents: 1399,
      luxuryCents: 1399,
      estimated: false,
      notCounted: 0,
    });
  });

  it('a total of costs in two currencies counts each cost at the newest rate as an estimate, or leaves it out and says so', () => {
    const rent = rec({ id: 'rent', name: 'Rent', kind: 'fixed', amountCents: 74000, dueDay: 1 });
    const gym = rec({ id: 'gym', amountCents: 1_000, currency: 'USD', luxury: 1 });
    const july = { from: '2026-07-01', to: '2026-07-31', today: '2026-07-20' };
    const linked = new Map([['gym', [pay('2026-07-07', -1_000, 'USD')]]]);
    const withRate = { currency: 'EUR', book: usdBook(1.25) };
    expect(summarize(computeRange([rent, gym], linked, july, withRate), withRate)).toEqual({
      totalCents: 74_800, paidCents: 800, remainingCents: 74_000, luxuryCents: 800, estimated: true, notCounted: 0,
    });
    expect(summarize(computeRange([rent, gym], linked, july, EURO_SPACE), EURO_SPACE)).toEqual({
      totalCents: 74_000, paidCents: 0, remainingCents: 74_000, luxuryCents: 0, estimated: false, notCounted: 1,
    });
    // yen and dinar costs convert from their own minor units: 1,000 yen at 100 a euro, 1.000 dinar at 0.5
    const book: RateBook = { between: (from, to, on) => (to === 'EUR' ? { rate: from === 'JPY' ? 0.01 : 2, on, source: 'ECB' } : null) };
    const yen = rec({ id: 'yen', amountCents: 1_000, currency: 'JPY' });
    const dinar = rec({ id: 'kwd', amountCents: 1_000, currency: 'KWD' });
    expect(summarize(computeRange([yen, dinar], new Map(), july, { currency: 'EUR', book }), { currency: 'EUR', book }).totalCents).toBe(1_000 + 200);
  });

  it('a year of several costs in two currencies is one figure in the space’s currency', () => {
    const total = costsTotal([{ rec: rec({}), cents: 1_200 }, { rec: rec({ currency: 'USD' }), cents: 1_000 }], { currency: 'EUR', book: usdBook(2) });
    expect(total).toEqual({ cents: 1_700, estimated: true, missing: [] });
    expect(costsTotal([{ rec: rec({ currency: 'USD' }), cents: 1_000 }], EURO_SPACE)).toEqual({ cents: 0, estimated: false, missing: [{ cents: 1_000, currency: 'USD' }] });
  });

  it('a whole year multiplies monthly costs by twelve', () => {
    const computed = computeRange([rec({})], new Map(), { from: '2026-01-01', to: '2026-12-31', today: '2026-07-08' }, EURO_SPACE);
    expect(computed[0].expectedCents).toBe(12 * 1399);
  });

  it('a dollar cost counts its dollar payments in dollars; a payment in another currency counts converted at its date, or is named as left out', () => {
    const gym = rec({ id: 'gym', amountCents: 999, currency: 'USD' });
    const july = { from: '2026-07-01', to: '2026-07-31', today: '2026-07-20' };
    const inDollars = computeRange([gym], new Map([['gym', [pay('2026-07-07', -999, 'USD')]]]), july, EURO_SPACE);
    expect(inDollars[0]).toMatchObject({ currency: 'USD', expectedCents: 999, paidCents: 999, paidEstimated: false, paidMissing: [] });

    const mixed = new Map([['gym', [pay('2026-07-07', -999, 'USD', 'a'), pay('2026-07-14', -800, 'EUR', 'b')]]]);
    expect(computeRange([gym], mixed, july, { currency: 'EUR', book: usdBook(1.25) })[0]).toMatchObject({ paidCents: 1999, paidEstimated: true, paidMissing: [] });
    expect(computeRange([gym], mixed, july, EURO_SPACE)[0]).toMatchObject({ paidCents: 999, paidEstimated: false, paidMissing: ['b'] });
  });

  it('#168: the year chart buckets estimate and payments per month', () => {
    const linked = new Map([
      ['r1', [
        pay('2026-02-07', -1399),
        pay('2026-03-09', -1499),
      ]],
    ]);
    const { expected, paid } = monthlyRecurringSeries([rec({})], linked, { year: 2026, today: '2026-07-08' }, EURO_SPACE);
    expect(expected).toHaveLength(12);
    expect(paid).toHaveLength(12);
    expect(expected.every((c) => c === 1399)).toBe(true);
    expect(paid[1]).toBe(1399);
    expect(paid[2]).toBe(1499);
    expect(paid[0]).toBe(0);
    const off = monthlyRecurringSeries([rec({ active: 0 })], linked, { year: 2026, today: '2026-07-08' }, EURO_SPACE);
    expect(off.expected.every((c) => c === 0)).toBe(true);
    // the floor mutes pre-start months (#189 semantics carried over)
    const floored = monthlyRecurringSeries([rec({})], new Map(), { year: 2026, today: '2026-07-08', floor: '2026-06-01' }, EURO_SPACE);
    expect(floored.expected.slice(0, 5).every((c) => c === 0)).toBe(true);
    expect(floored.expected[5]).toBe(1399);
  });
});

describe('the currency of a recurring cost', () => {
  it('is its own when it names one, and the space’s when it names none, as every cost from before', () => {
    expect(recurringCurrency(rec({ currency: 'USD' }), 'EUR')).toBe('USD');
    expect(recurringCurrency(rec({}), 'EUR')).toBe('EUR');
    expect(recurringCurrency(rec({}), 'JPY')).toBe('JPY');
  });
});

describe('detectRecurring', () => {
  const monthly = (dates: string[], amountCents = -1399, merchant = 'NETFLIX.COM', currency = 'EUR') =>
    dates.map((date) => ({ merchant, date, amountCents, currency, txType: 'expense' as const }));

  it('never puts payments of two currencies in one cost: the same figure in euro and in dollars is two, each in its own', () => {
    const dates = ['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07'];
    const euro = monthly(dates, -999, 'STREAMBOX', 'EUR').map((t) => ({ ...t, accountId: 'wallet' }));
    const dollar = monthly(dates, -999, 'STREAMBOX', 'USD').map((t) => ({ ...t, accountId: 'wallet', date: t.date.replace(/07$/, '09') }));
    const found = detectRecurring([...euro, ...dollar], { today: '2026-07-10' });
    expect(found.map((s) => s.currency).sort((a, b) => a.localeCompare(b))).toEqual(['EUR', 'USD']);
    expect(found.every((s) => s.amountCents === 999 && s.count === 4)).toBe(true);
    // on two accounts the same figure in two currencies is no echo of one another either
    const onCard = monthly(dates, -999, 'STREAMBOX', 'USD').map((t) => ({ ...t, accountId: 'card' }));
    expect(detectRecurring([...euro, ...onCard], { today: '2026-07-10' })).toHaveLength(2);
  });

  it('a cost found in yen or dinar payments carries their currency and their minor units', () => {
    const dates = ['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07'];
    const [yen] = detectRecurring(monthly(dates, -1_500, 'GYMHALL', 'JPY'), { today: '2026-07-10' });
    expect(yen).toMatchObject({ currency: 'JPY', amountCents: 1_500 });
    const [dinar] = detectRecurring(monthly(dates, -12_345, 'GYMHALL', 'KWD'), { today: '2026-07-10' });
    expect(dinar).toMatchObject({ currency: 'KWD', amountCents: 12_345 });
  });

  it('detects a stable monthly pattern with confidence', () => {
    const [s] = detectRecurring(monthly(['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07']), {
      today: '2026-07-08',
    });
    expect(s).toMatchObject({ every: 'month', dueDay: 7, count: 4, amountCents: 1399 });
    expect(s.confidence).toBeGreaterThanOrEqual(85);
  });

  it('ignores irregular spending, dead subscriptions and excluded keys', () => {
    expect(detectRecurring(monthly(['2026-05-01', '2026-05-04', '2026-07-02']), { today: '2026-07-08' })).toEqual([]);
    expect(detectRecurring(monthly(['2026-01-07', '2026-02-07', '2026-03-07']), { today: '2026-07-08' })).toEqual([]);
    expect(
      detectRecurring(monthly(['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07']), {
        today: '2026-07-08',
        excludeKeys: new Set(['netflix com']),
      }),
    ).toEqual([]);
  });

  it('ignores income and already-linked transactions', () => {
    const linked = monthly(['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07']).map((t) => ({
      ...t,
      recurringId: 'r1',
    }));
    expect(detectRecurring(linked, { today: '2026-07-08' })).toEqual([]);
  });

  it('#346: exact amount tiers under one provider stay apart even inside each other\'s wide band', () => {
    const dates = ['2026-04-03', '2026-05-03', '2026-06-03', '2026-07-03'];
    const txs = [...monthly(dates, -6324, 'KPN'), ...monthly(dates, -5520, 'KPN'), ...monthly(dates, -44197, 'KPN')];
    const found = detectRecurring(txs, { today: '2026-07-22' });
    // 55.20 and 63.24 sit within 20% of each other — separate plans all the same
    expect(found.map((s) => s.amountCents).sort((a, b) => a - b)).toEqual([5520, 6324, 44197]);
    expect(found.every((s) => s.count === 4)).toBe(true);
  });

  it('#346: a skipped month and a few days of drift keep the rhythm; the legal form behind the name is no second merchant', () => {
    const txs = [
      ...monthly(['2026-03-05', '2026-04-08'], -3200, 'ODIDO NEDERLAND B.V.'),
      ...monthly(['2026-06-06', '2026-07-03'], -3200, 'Odido Nederland BV'),
    ];
    const [s] = detectRecurring(txs, { today: '2026-07-10' });
    expect(s).toMatchObject({ every: 'month', count: 4, merchantKey: 'odido nederland' });
  });

  it('#346: a varying bill without exact tiers still clusters as ONE series', () => {
    const txs = [-3401, -3388, -3450, -3395].map((amountCents, i) => ({
      merchant: 'ENECO',
      date: `2026-0${4 + i}-10`,
      amountCents,
      currency: 'EUR',
      txType: 'expense' as const,
    }));
    expect(detectRecurring(txs, { today: '2026-07-12' })).toHaveLength(1);
  });

  it('#346: one merchant with several steady amounts yields one pattern PER amount', () => {
    const txs = [
      ...monthly(['2026-04-03', '2026-05-03', '2026-06-03', '2026-07-03'], -3200, 'ODIDO'),
      ...monthly(['2026-04-15', '2026-05-15', '2026-06-16', '2026-07-15'], -8912, 'ODIDO'),
      ...monthly(['2026-04-20', '2026-05-21', '2026-06-20', '2026-07-20'], -2500, 'ODIDO'),
    ];
    const found = detectRecurring(txs, { today: '2026-07-22' });
    expect(found.map((s) => s.amountCents).sort((a, b) => a - b)).toEqual([2500, 3200, 8912]);
    // mixed amounts used to poison the single median and detect NOTHING
    expect(new Set(found.map((s) => s.key)).size).toBe(3);
  });

  it('#346: dismissing one amount tier leaves the siblings standing; a bare merchant key still kills all', () => {
    const txs = [
      ...monthly(['2026-04-03', '2026-05-03', '2026-06-03', '2026-07-03'], -3200, 'ODIDO'),
      ...monthly(['2026-04-15', '2026-05-15', '2026-06-15', '2026-07-15'], -8912, 'ODIDO'),
    ];
    const one = detectRecurring(txs, { today: '2026-07-16', excludeKeys: new Set(['odido@3200']) });
    expect(one.map((s) => s.amountCents)).toEqual([8912]);
    expect(detectRecurring(txs, { today: '2026-07-16', excludeKeys: new Set(['odido']) })).toEqual([]);
  });

  it('a dismissal stands for one figure in one currency, and one written before the currency was named for that figure in any', () => {
    const dates = ['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07'];
    const euro = monthly(dates, -999, 'STREAMBOX', 'EUR').map((t) => ({ ...t, accountId: 'wallet' }));
    const dollar = monthly(dates, -999, 'STREAMBOX', 'USD').map((t) => ({ ...t, accountId: 'wallet', date: t.date.replace(/07$/, '09') }));
    const both = detectRecurring([...euro, ...dollar], { today: '2026-07-10' });
    expect(new Set(both.map((s) => s.key)).size).toBe(2);
    const dollarKey = both.find((s) => s.currency === 'USD')!.key;
    expect(detectRecurring([...euro, ...dollar], { today: '2026-07-10', excludeKeys: new Set([dollarKey]) }).map((s) => s.currency)).toEqual(['EUR']);
    expect(detectRecurring([...euro, ...dollar], { today: '2026-07-10', excludeKeys: new Set(['streambox@999']) })).toEqual([]);
  });

  it('a dismissal remembers its figure in hundredths, whatever the currency: a yen cost dismissed before stays dismissed', () => {
    const yen = monthly(['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07'], -1234, 'DENKI', 'JPY');
    const [found] = detectRecurring(yen, { today: '2026-07-10' });
    expect(found).toMatchObject({ amountCents: 1234, currency: 'JPY', key: `${found.merchantKey}@123400~JPY` });
    expect(detectRecurring(yen, { today: '2026-07-10', excludeKeys: new Set([`${found.merchantKey}@123400`]) })).toEqual([]);
    expect(detectRecurring(yen, { today: '2026-07-10', excludeKeys: new Set([`${found.merchantKey}@1234`]) })).toHaveLength(1);
  });

  it('#345: patterns live on ONE account, and a cross-account echo suggests once (stronger series wins)', () => {
    const onMain = monthly(['2026-04-07', '2026-05-07', '2026-06-07', '2026-07-07'], -2500, 'PAYPAL').map((t) => ({
      ...t,
      accountId: 'main',
    }));
    const onPaypal = monthly(['2026-05-08', '2026-06-08', '2026-07-08'], -2500, 'PAYPAL').map((t) => ({
      ...t,
      accountId: 'paypal',
    }));
    const found = detectRecurring([...onMain, ...onPaypal], { today: '2026-07-10' });
    expect(found).toHaveLength(1);
    expect(found[0].accountId).toBe('main');
    // a rhythm never forms ACROSS accounts: two half-series on two accounts stay silent
    const altA = monthly(['2026-03-07', '2026-05-07', '2026-07-07'], -1399, 'SPLITSUB').map((t) => ({ ...t, accountId: 'a' }));
    const altB = monthly(['2026-04-07', '2026-06-07'], -1399, 'SPLITSUB').map((t) => ({ ...t, accountId: 'b' }));
    expect(detectRecurring([...altA, ...altB], { today: '2026-07-08' })).toEqual([]);
  });
});
