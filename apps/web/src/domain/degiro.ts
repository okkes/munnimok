import type { AssetClass } from '@/db/types';
import { toMinor } from './currency';

// DEGIRO export parsing (I3): Portfolio.csv + Transactions.csv, on-device; deterministic ids make a re-import a no-op

/** a figure as the export writes it, with the currency the file states beside it */
export interface StatedMoney {
  /** major units, as written */
  amount: number;
  /** null when the file states none or a cell that is not a currency code: never a default */
  currency: string | null;
  /** minor units of `currency`; null while the currency is not known */
  cents: number | null;
}

export interface ParsedHolding {
  /** deterministic: hold:{isin || name-slug} scoped by the caller */
  key: string;
  name: string;
  isin?: string;
  assetClass: AssetClass;
  quantity?: number;
  /** the currency its cost was booked in, as the file states it; null when the file does not say */
  currency: string | null;
}

export interface ParsedLot {
  /** deterministic: DEGIRO order id, else a content hash */
  key: string;
  holdingKey: string;
  kind: 'buy' | 'sell' | 'fee';
  date: string;
  quantity?: number;
  /** what the lot booked to the account: the value of a trade, the cost of a fee */
  amount: StatedMoney;
  /** a trade's price and value in the market's own currency, and its total with costs */
  trade?: { price: StatedMoney | null; local: StatedMoney | null; total: StatedMoney | null };
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ''));
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const holdingKeyOf = (isin: string | undefined, name: string): string => `hold:${isin || slug(name)}`;

const toIsoDate = (dmy: string): string | null => {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(dmy.trim());
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
};

/** DEGIRO numbers arrive in NL or EN notation depending on account language */
export const parseDegiroNumber = (raw: string): number | null => {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const normalized = cleaned.includes(',') && !cleaned.includes('.')
    ? cleaned.replace(',', '.')
    : cleaned.replace(/,(?=\d{3}\b)/g, '');
  const n = Number.parseFloat(normalized);
  return Number.isFinite(n) ? n : null;
};

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const CURRENCY = /^[A-Z]{3}$/;

const statedCurrency = (raw: string | undefined): string | null => {
  const code = (raw ?? '').trim();
  return CURRENCY.test(code) ? code : null;
};

/** the figure in `row[at]` with the currency in `row[currencyAt]`; null when the cell holds no number */
function statedMoney(row: readonly string[], at: number, currencyAt: number): StatedMoney | null {
  if (at < 0) return null;
  const amount = parseDegiroNumber(row[at] ?? '');
  if (amount === null) return null;
  const currency = currencyAt >= 0 ? statedCurrency(row[currencyAt]) : null;
  return { amount, currency, cents: currency === null ? null : toMinor(amount, currency) };
}

/** ETF heuristics good enough for classing an import; editable after */
const looksLikeEtf = (name: string): boolean => /\b(etf|ucits|ishares|vanguard|vaneck|amundi|xtrackers|spdr)\b/i.test(name);

/** case-insensitive header lookup across DEGIRO's NL/EN exports */
function headerIndex(header: readonly string[], ...names: string[]): number {
  return header.findIndex((h) => names.includes(h.trim().toLowerCase()));
}

/** the broker puts a money column's currency in the unnamed column right after it */
const currencyColumn = (header: readonly string[], at: number): number => (at >= 0 && header[at + 1]?.trim() === '' ? at + 1 : -1);

/** "Waarde in EUR" names the currency the positions are valued in, the account's own */
function portfolioCurrency(header: readonly string[]): string | null {
  for (const h of header) {
    const match = /^(?:waarde|value) in ([a-z]{3})$/.exec(h.trim());
    if (match) return match[1].toUpperCase();
  }
  return null;
}

/** cash rows (EUR, CASH & CASH FUND…) are skipped: they belong to the brokerage account balance, not to holdings */
export function parseDegiroPortfolio(text: string): ParsedHolding[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.toLowerCase());
  const product = headerIndex(header, 'product');
  const symbol = headerIndex(header, 'symbool/isin', 'symbol/isin', 'symbool', 'symbol');
  const amount = headerIndex(header, 'aantal', 'amount', 'quantity');
  if (product === -1) return [];
  const currency = portfolioCurrency(header);

  const holdings: ParsedHolding[] = [];
  for (const row of rows.slice(1)) {
    const name = row[product]?.trim();
    if (!name || /cash/i.test(name)) continue;
    const rawSymbol = symbol >= 0 ? row[symbol]?.trim() : '';
    const isin = ISIN.test(rawSymbol) ? rawSymbol : undefined;
    const quantity = amount >= 0 ? (parseDegiroNumber(row[amount] ?? '') ?? undefined) : undefined;
    holdings.push({
      key: holdingKeyOf(isin, name),
      name,
      isin,
      assetClass: looksLikeEtf(name) ? 'etf' : 'stock',
      quantity,
      currency,
    });
  }
  return holdings;
}

/** a money column and the column that states its currency (-1 where the file has none) */
interface MoneyColumn {
  at: number;
  currencyAt: number;
}

/** positive Aantal = buy, negative = sell; the fee column becomes its own lot so costs stay honest */
interface TxColumns {
  date: number;
  product: number;
  isin: number;
  amount: number;
  price: MoneyColumn;
  local: MoneyColumn;
  value: MoneyColumn;
  fee: MoneyColumn;
  total: MoneyColumn;
  orderId: number;
}

const moneyAt = (row: readonly string[], column: MoneyColumn): StatedMoney | null => statedMoney(row, column.at, column.currencyAt);

function parseTransactionRow(row: readonly string[], index: number, cols: TxColumns): { holding: ParsedHolding; lots: ParsedLot[] } | null {
  const iso = toIsoDate(row[cols.date] ?? '');
  const name = row[cols.product]?.trim();
  const qty = parseDegiroNumber(row[cols.amount] ?? '');
  const value = moneyAt(row, cols.value);
  if (!iso || !name || qty === null || value === null || qty === 0) return null;
  const total = value.amount;

  const isin = cols.isin >= 0 && ISIN.test(row[cols.isin]?.trim() ?? '') ? row[cols.isin].trim() : undefined;
  const holdingKey = holdingKeyOf(isin, name);
  const order = cols.orderId >= 0 ? row[cols.orderId]?.trim() : '';
  const lotKey = order || `${iso}:${holdingKey}:${qty}:${total}:${index}`;

  const lots: ParsedLot[] = [
    {
      key: `deg:${lotKey}`,
      holdingKey,
      kind: qty > 0 ? 'buy' : 'sell',
      date: iso,
      quantity: Math.abs(qty),
      amount: value,
      trade: { price: moneyAt(row, cols.price), local: moneyAt(row, cols.local), total: moneyAt(row, cols.total) },
    },
  ];
  const fee = moneyAt(row, cols.fee);
  if (fee && fee.amount !== 0) {
    lots.push({ key: `deg:${lotKey}:fee`, holdingKey, kind: 'fee', date: iso, amount: fee });
  }
  const holding: ParsedHolding = { key: holdingKey, name, isin, assetClass: looksLikeEtf(name) ? 'etf' : 'stock', currency: value.currency };
  return { holding, lots };
}

function moneyColumn(header: readonly string[], at: number): MoneyColumn {
  return { at, currencyAt: currencyColumn(header, at) };
}

function transactionColumns(header: readonly string[]): TxColumns {
  return {
    date: headerIndex(header, 'datum', 'date'),
    product: headerIndex(header, 'product'),
    isin: headerIndex(header, 'isin'),
    amount: headerIndex(header, 'aantal', 'quantity', 'number'),
    price: moneyColumn(header, headerIndex(header, 'koers', 'price')),
    local: moneyColumn(header, headerIndex(header, 'lokale waarde', 'local value')),
    value: moneyColumn(header, headerIndex(header, 'waarde', 'value')),
    fee: moneyColumn(header, header.findIndex((h) => h.includes('transactiekosten') || h.includes('transaction and/or') || h.includes('transaction costs'))),
    total: moneyColumn(header, headerIndex(header, 'totaal', 'total')),
    orderId: headerIndex(header, 'order id', 'order-id'),
  };
}

/** every figure keeps the currency the file states beside it; a holding is in the currency its first booked value names */
export function parseDegiroTransactions(text: string): { holdings: ParsedHolding[]; lots: ParsedLot[] } {
  const rows = parseCsv(text);
  if (rows.length < 2) return { holdings: [], lots: [] };
  const cols = transactionColumns(rows[0].map((h) => h.toLowerCase()));
  if (cols.date === -1 || cols.product === -1 || cols.amount === -1 || cols.value.at === -1) return { holdings: [], lots: [] };

  const holdings = new Map<string, ParsedHolding>();
  const lots: ParsedLot[] = [];
  for (const [index, row] of rows.slice(1).entries()) {
    const parsed = parseTransactionRow(row, index, cols);
    if (!parsed) continue;
    const known = holdings.get(parsed.holding.key);
    if (!known) holdings.set(parsed.holding.key, parsed.holding);
    else if (known.currency === null) known.currency = parsed.holding.currency;
    lots.push(...parsed.lots);
  }
  return { holdings: [...holdings.values()], lots };
}
