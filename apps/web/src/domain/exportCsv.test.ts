import { describe, expect, it } from 'vitest';
import { buildCatalog } from './catalog';
import { CSV_COLUMNS, delimiterForLang, exportWindow, serializeCsv, toCsvRows } from './exportCsv';
import type { ExportContext } from './exportCsv';
import type { AccountRow, TxView } from '@/db/types';

const account = { id: 'a1', name: 'Main; "Checking"', currency: 'EUR' } as AccountRow;

const tx = (over: Partial<TxView>): TxView => ({
  id: 't1',
  spaceId: 's1',
  accountId: 'a1',
  date: '2026-07-01',
  amountCents: -1250,
  currency: 'EUR',
  merchant: 'Albert Heijn',
  txType: 'expense',
  needsReview: 0,
  fieldVersions: {},
  deleted: 0,
  ...over,
});

const ctx: ExportContext = {
  accounts: [account],
  catalog: buildCatalog([], false),
  catName: (cat) => cat.nameKey ?? cat.name ?? cat.id,
  typeName: (t) => t,
  spaceId: 's-export',
};

describe('toCsvRows', () => {
  it('emits a header plus one row per transaction, oldest first', () => {
    const rows = toCsvRows(
      [tx({ id: 'b', date: '2026-07-02' }), tx({ id: 'a', date: '2026-07-01', time: '09:30' })],
      ctx,
    );
    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows[1][0]).toBe('2026-07-01');
    expect(rows[1][1]).toBe('09:30');
    expect(rows[2][0]).toBe('2026-07-02');
    expect(rows).toHaveLength(3);
  });

  it('fills amounts, account, category, status and cleans bank markup', () => {
    const rows = toCsvRows(
      [tx({ catId: 'groceries', needsReview: 1, description: 'AH<br>BONUS', notes: 'x' })],
      ctx,
    );
    const row = Object.fromEntries(CSV_COLUMNS.map((c, i) => [c, rows[1][i]]));
    expect(row).toMatchObject({
      account: 'Main; "Checking"',
      amount: '-12.50',
      net_amount: '-12.50',
      category: 'cat.groceries',
      main_category: 'cat.grocery',
      status: 'unreviewed',
      description: 'AH · BONUS',
      notes: 'x',
    });
  });

  it.each([
    ['JPY', -1250, '-1250', 300, '300'],
    ['EUR', -1250, '-12.50', 300, '3.00'],
    ['KWD', -1250, '-1.250', 300, '0.300'],
  ])('writes a %s amount and its parts with that currency’s own decimals', (currency, amountCents, amount, partCents, part) => {
    const rows = toCsvRows([tx({ currency, amountCents, splits: [{ catId: 'groceries', amountCents: partCents }] })], ctx);
    const row = Object.fromEntries(CSV_COLUMNS.map((c, i) => [c, rows[1][i]]));
    expect(row).toMatchObject({ amount, net_amount: amount, currency });
    expect(rows[2][CSV_COLUMNS.indexOf('amount')]).toBe(`-${part}`);
  });

  it('net amounts reflect reimbursements on both sides', () => {
    const rows = toCsvRows(
      [
        tx({ id: 'exp', amountCents: -1000, reimbursements: [{ txId: 'inc', amountCents: 400 }] }),
        tx({ id: 'inc', amountCents: 400, txType: 'income', date: '2026-07-02' }),
      ],
      ctx,
    );
    expect(rows[1][CSV_COLUMNS.indexOf('net_amount')]).toBe('-6.00');
    expect(rows[2][CSV_COLUMNS.indexOf('net_amount')]).toBe('0.00');
  });

  it('net amounts across two currencies take each side in its own currency; amounts to confirm net nothing', () => {
    const rows = toCsvRows(
      [
        tx({ id: 'exp', amountCents: -1000, reimbursements: [{ txId: 'usd', amountCents: 400, creditCents: 440, creditCurrency: 'USD' }] }),
        tx({ id: 'usd', amountCents: 1000, currency: 'USD', txType: 'income', date: '2026-07-02' }),
        tx({ id: 'old', amountCents: -800, date: '2026-07-03', reimbursements: [{ txId: 'jpy', amountCents: 300 }] }),
        tx({ id: 'jpy', amountCents: 5000, currency: 'JPY', txType: 'income', date: '2026-07-04' }),
      ],
      ctx,
    );
    const net = (i: number) => rows[i][CSV_COLUMNS.indexOf('net_amount')];
    expect([net(1), net(2), net(3), net(4)]).toEqual(['-6.00', '5.60', '-8.00', '5000']);
  });

  it('splits fan out as part rows with the parent sign', () => {
    const rows = toCsvRows(
      [tx({ splits: [{ catId: 'alcohol', amountCents: 500 }, { catId: 'groceries', amountCents: 750 }] })],
      ctx,
    );
    expect(rows).toHaveLength(4);
    expect(rows[2][CSV_COLUMNS.indexOf('split')]).toBe('part');
    expect(rows[2][CSV_COLUMNS.indexOf('amount')]).toBe('-5.00');
    expect(rows[3][CSV_COLUMNS.indexOf('amount')]).toBe('-7.50');
  });

  it('every row ends with its ids: a part names its parent transaction and its own category (#498)', () => {
    const rows = toCsvRows(
      [tx({ catId: 'groceries', splits: [{ catId: 'alcohol', amountCents: 500 }, { catId: 'groceries', amountCents: 750 }] })],
      ctx,
    );
    expect(rows[0].slice(-4)).toEqual(['tx_id', 'account_id', 'category_id', 'space_id']);
    // the space is the one being exported: a bank row can live in another space's feed
    expect(rows[1].slice(-4)).toEqual(['t1', 'a1', 'groceries', 's-export']);
    expect(rows[2].slice(-4)).toEqual(['t1', 'a1', 'alcohol', 's-export']);
  });

  it('multi-space exports lead with the space column', () => {
    const rows = toCsvRows([tx({})], { ...ctx, spaceName: 'Household' });
    expect(rows[0][0]).toBe('space');
    expect(rows[1][0]).toBe('Household');
  });
});

describe('exportWindow', () => {
  it('"this period" is the space\'s own period; the other ranges are the same for every space (#498)', () => {
    const custom = { from: '2026-01-05', to: '2026-02-05' };
    expect(exportWindow('all', {}, '2026-07-15', custom)).toBeNull();
    expect(exportWindow('year', {}, '2026-07-15', custom)).toEqual({ from: '2026-01-01', to: '2026-07-15' });
    expect(exportWindow('custom', {}, '2026-07-15', custom)).toEqual(custom);
    expect(exportWindow('period', { periodType: 'month', periodDay: 1 }, '2026-07-15', custom)?.from.slice(8)).toBe('01');
    expect(exportWindow('period', { periodType: 'month', periodDay: 10 }, '2026-07-15', custom)?.from.slice(8)).toBe('10');
  });
});

describe('serializeCsv', () => {
  it('quotes fields containing the delimiter, quotes and newlines', () => {
    const out = serializeCsv([['a;b', 'he said "hi"', 'line\nbreak', 'plain']], ';');
    expect(out).toContain('"a;b";"he said ""hi""";"line\nbreak";plain');
    expect(out.startsWith('﻿')).toBe(true); // BOM for Excel
    expect(out.endsWith('\r\n')).toBe(true);
  });

  it('a cell a spreadsheet would run as a formula is written as text; an amount stays a number', () => {
    const out = serializeCsv(
      [['=HYPERLINK("https://example.test";"Refund")', '+31 6', '-minus words', '@handle', '\tTabbed', '-12.50', '-0.01', '1250.00', 'Albert Heijn', '']],
      ';',
    );
    expect(out).toContain(
      `"'=HYPERLINK(""https://example.test"";""Refund"")";'+31 6;'-minus words;'@handle;'\tTabbed;-12.50;-0.01;1250.00;Albert Heijn;`,
    );
  });

  it('the text of a payment that starts like a formula leaves the export as text', () => {
    const rows = toCsvRows([tx({ merchant: '=1+1', description: '@SUM(A1:A9)', notes: '-2+3', amountCents: -1250 })], ctx);
    const out = serializeCsv(rows, ',');
    expect(out).toContain(`,'=1+1,'@SUM(A1:A9),-12.50,`);
    expect(out).toContain(`,'-2+3,`);
  });

  it('picks the delimiter by language', () => {
    expect(delimiterForLang('en')).toBe(',');
    expect(delimiterForLang('nl')).toBe(';');
    expect(delimiterForLang('tr')).toBe(';');
  });
});
