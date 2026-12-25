// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { normalizeDate, parseCsv } from './csv';
import { detectStatementKind, parseStatement } from './parseStatement';

// sanitized single-row samples of the three real ING export shapes
const ING_CURRENT = `"Datum","Naam / Omschrijving","Rekening","Tegenrekening","Code","Af Bij","Bedrag (EUR)","Mutatiesoort","Mededelingen"
"20260701","Mw A Voorbeeld","NL20INGB0001234567","NL36INGB0007654321","GT","Af","1,85","Online bankieren","Naam: Mw A Voorbeeld Omschrijving: Flowers IBAN: NL36INGB0007654321"
"20260701","Rente ING Rood Staan","NL20INGB0001234567","","DV","Af","8,09","Diversen","Periode 01-06-2026"
"20260630","Werkgever BV","NL20INGB0001234567","NL00WERK0000000001","GT","Bij","2.200,00","Online bankieren","SALARIS JUNI"
"20260630","Albert Heijn","NL20INGB0001234567","","BA","Af","12,50","Betaalautomaat","AH 1350"
"20260630","Albert Heijn","NL20INGB0001234567","","BA","Af","12,50","Betaalautomaat","AH 1350"`;

const ING_SAVINGS = `"Datum";"Omschrijving";"Rekening";"Rekening naam";"Tegenrekening";"Af Bij";"Bedrag";"Valuta";"Mutatiesoort";"Mededelingen";"Saldo na mutatie"
"2026-01-01";"Rente";"V 123-45678";"Oranje Spaarrekening";"";"Bij";"9,20";"EUR";"Rente";"";"1509,20"
"2025-06-11";"Overboeking naar betaalrekening NL20INGB0001234567";"V 123-45678";"Oranje Spaarrekening";"NL20INGB0001234567";"Af";"1500,00";"EUR";"Opname";"";"0,00"`;

const ING_CREDIT = `"Datum";"Naam / Omschrijving";"Mutatiesoort";"Af Bij";"Bedrag (EUR)";"Mededelingen";"Kaartnummer"
"2026-07-06";"IKEA s Gravenhage";"Betaling";"Af";"249,18";"Transactiedatum: 05-07-2026";"5248 **** **** 7201"
"2026-07-04";"AFLOSSING";"Incasso";"Bij";"1.878,52";"";""`;

describe('csv primitives', () => {
  it('handles quoted fields, doubled quotes and both delimiters', () => {
    expect(parseCsv('"a";"b;c";"say ""hi"""\n"1";"2";"3"', ';')).toEqual([
      ['a', 'b;c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
  });

  it('parses both date shapes', () => {
    expect(normalizeDate('20260701')).toBe('2026-07-01');
    expect(normalizeDate('2026-07-01')).toBe('2026-07-01');
    expect(normalizeDate('01-07-2026')).toBeNull();
  });
});

describe('parseStatement — ING current account', () => {
  it('detects the format and maps signs, ibans and descriptions', () => {
    const [stmt] = parseStatement(ING_CURRENT);
    expect(stmt.iban).toBe('NL20INGB0001234567');
    expect(stmt.accountType).toBe('checking');
    expect(stmt.entries).toHaveLength(5);

    const salary = stmt.entries.find((e) => e.counterpartyName === 'Werkgever BV')!;
    expect(salary.amountCents).toBe(220_000);
    expect(salary.date).toBe('2026-06-30');
    expect(salary.counterpartyIban).toBe('NL00WERK0000000001');

    const flowers = stmt.entries.find((e) => e.counterpartyName === 'Mw A Voorbeeld')!;
    expect(flowers.amountCents).toBe(-185);
    expect(flowers.description).toContain('Online bankieren');
  });

  it('identical same-day rows get distinct, deterministic refs', () => {
    const [a] = parseStatement(ING_CURRENT);
    const [b] = parseStatement(ING_CURRENT);
    const dupes = a.entries.filter((e) => e.counterpartyName === 'Albert Heijn');
    expect(dupes).toHaveLength(2);
    expect(dupes[0].ref).not.toBe(dupes[1].ref);
    expect(a.entries.map((e) => e.ref)).toEqual(b.entries.map((e) => e.ref));
  });
});

describe('parseStatement — ING savings', () => {
  it('takes the newest running balance (with its date) and the account name', () => {
    const [stmt] = parseStatement(ING_SAVINGS);
    expect(stmt.accountType).toBe('savings');
    expect(stmt.accountName).toBe('Oranje Spaarrekening');
    expect(stmt.iban).toBe('V 123-45678');
    expect(stmt.closingBalanceCents).toBe(150_920);
    expect(stmt.balanceAsOf).toBe('2026-01-01');
    const withdrawal = stmt.entries.find((e) => e.amountCents < 0)!;
    expect(withdrawal.amountCents).toBe(-150_000);
    expect(withdrawal.counterpartyIban).toBe('NL20INGB0001234567');
  });
});

describe('parseStatement — ING current account with balance column', () => {
  // newer ING exports append "Saldo na mutatie" (and "Tag") to the current-account CSV
  const WITH_BALANCE = `"Datum","Naam / Omschrijving","Rekening","Tegenrekening","Code","Af Bij","Bedrag (EUR)","Mutatiesoort","Mededelingen","Saldo na mutatie","Tag"
"20260702","Bakker","NL20INGB0001234567","","BA","Af","3,50","Betaalautomaat","BROOD","996,50",""
"20260701","Werkgever BV","NL20INGB0001234567","NL00WERK0000000001","GT","Bij","1.000,00","Online bankieren","SALARIS","1.000,00",""`;

  it('still routes to the current-account parser and picks the newest balance', () => {
    const [stmt] = parseStatement(WITH_BALANCE);
    expect(stmt.accountType).toBe('checking'); // NOT mis-detected as savings
    expect(stmt.iban).toBe('NL20INGB0001234567');
    expect(stmt.closingBalanceCents).toBe(99_650);
    expect(stmt.balanceAsOf).toBe('2026-07-02');
  });

  it('exports without the balance column yield no balance', () => {
    const [stmt] = parseStatement(ING_CURRENT);
    expect(stmt.closingBalanceCents).toBeNull();
    expect(stmt.balanceAsOf).toBeNull();
  });
});

describe('parseStatement — ING credit card', () => {
  it('keys the account on the masked card number; charges negative', () => {
    const [stmt] = parseStatement(ING_CREDIT, 'Creditcard_900012345678_x.csv');
    expect(stmt.accountType).toBe('credit');
    expect(stmt.iban).toBe('52487201');
    const charge = stmt.entries.find((e) => e.counterpartyName === 'IKEA s Gravenhage')!;
    expect(charge.amountCents).toBe(-24_918);
    const repayment = stmt.entries.find((e) => e.counterpartyName === 'AFLOSSING')!;
    expect(repayment.amountCents).toBe(187_852);
  });

  it('falls back to the file name when no row carries the card number', () => {
    const noCard = ING_CREDIT.split('\n').slice(0, 2).join('\n').replace('"5248 **** **** 7201"', '""');
    const [stmt] = parseStatement(noCard, 'Creditcard_900012345678_01-05-2025.csv');
    expect(stmt.iban).toBe('900012345678');
  });
});

describe('parseStatement — detection', () => {
  it('XML routes to CAMT.053, unknown content throws', () => {
    expect(() => parseStatement('name,amount\nfoo,12')).toThrow('Unsupported statement format');
    expect(() => parseStatement('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"></Document>')).toThrow(); // camt validates deeper
  });
});

describe('detectStatementKind (#226 r2)', () => {
  it('names every format family without parsing', () => {
    expect(detectStatementKind(ING_CURRENT)).toBe('ing');
    expect(detectStatementKind(ING_SAVINGS)).toBe('ing');
    expect(detectStatementKind(ING_CREDIT, 'Creditcard_900012345678_x.csv')).toBe('ing');
    expect(detectStatementKind('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"></Document>')).toBe('camt');
    expect(detectStatementKind('"Date","Time","TimeZone","Name","Type","Status","Currency","Gross","Fee","Net"')).toBe('paypal');
    expect(detectStatementKind('name,amount\nfoo,12')).toBe('unknown');
  });
});

describe('parseStatement — English variants + balance files (real 2026 exports)', () => {
  const enCurrent = [
    '"Date";"Name / Description";"Account";"Counterparty";"Code";"Debit/credit";"Amount (EUR)";"Transaction type";"Notifications";"Resulting balance";"Tag"',
    '"20260722";"123 3D B.V.";"NL20INGB0001234567";"NL42RABO0300012345";"IW";"Debit";"9,75";"iDEAL | Wero";"Name: 123 3D B.V.";"-1922,25";""',
    '"20260720";"OHRA";"NL20INGB0001234567";"NL39INGB0002223334";"VZ";"Credit";"3,40";"Batch payment";"Name: OHRA";"-1912,50";""',
  ].join(String.fromCharCode(10));

  it('parses the ENGLISH current-account export identically to the Dutch one', () => {
    const [stmt] = parseStatement(enCurrent);
    expect(stmt.accountType).toBe('checking');
    expect(stmt.iban).toBe('NL20INGB0001234567');
    expect(stmt.entries).toHaveLength(2);
    expect(stmt.entries.find((e) => e.counterpartyName === '123 3D B.V.')!.amountCents).toBe(-975);
    expect(stmt.entries.find((e) => e.counterpartyName === 'OHRA')!.amountCents).toBe(340);
    expect(stmt.closingBalanceCents).toBe(-192225);
    expect(stmt.balanceAsOf).toBe('2026-07-22');
  });

  it('NL and EN twins of the same rows produce IDENTICAL dedupe refs', () => {
    // same facts, different header language — re-importing the other
    // language must skip everything
    const nl = [
      '"Datum";"Naam / Omschrijving";"Rekening";"Tegenrekening";"Code";"Af Bij";"Bedrag (EUR)";"Mutatiesoort";"Mededelingen";"Saldo na mutatie";"Tag"',
      '"20260722";"123 3D B.V.";"NL20INGB0001234567";"NL42RABO0300012345";"IW";"Af";"9,75";"iDEAL | Wero";"Name: 123 3D B.V.";"-1922,25";""',
    ].join(String.fromCharCode(10));
    const en = [
      '"Date";"Name / Description";"Account";"Counterparty";"Code";"Debit/credit";"Amount (EUR)";"Transaction type";"Notifications";"Resulting balance";"Tag"',
      '"20260722";"123 3D B.V.";"NL20INGB0001234567";"NL42RABO0300012345";"IW";"Debit";"9,75";"iDEAL | Wero";"Name: 123 3D B.V.";"-1922,25";""',
    ].join(String.fromCharCode(10));
    expect(parseStatement(nl)[0].entries[0].ref).toBe(parseStatement(en)[0].entries[0].ref);
  });

  it('parses the ENGLISH credit card (DOT decimals) and the Dutch twin the same', () => {
    const en = [
      '"Date";"Name / Description";"Transaction type";"Debit/credit";"Amount (EUR)";"Notifications";"Card number"',
      '"2026-07-22";"Albert Heijn 1842";"Debit";"Debit";"26.44";"Transaction date: 21/07/2026";"5248 **** **** 7201"',
    ].join(String.fromCharCode(10));
    const [stmt] = parseStatement(en, 'CreditCard_900012345678_x.csv');
    expect(stmt.accountType).toBe('credit');
    expect(stmt.iban).toBe('52487201');
    expect(stmt.entries[0].amountCents).toBe(-2644);
  });

  it('reads an amount of a thousand or more in the English file as in the Dutch one', () => {
    const head = '"Date";"Name / Description";"Transaction type";"Debit/credit";"Amount (EUR)";"Notifications";"Card number"';
    const row = (amount: string) => `"2026-07-22";"AFLOSSING";"Credit";"Credit";"${amount}";"Transaction date: 21/07/2026";"5248 **** **** 7201"`;
    const amountOf = (amount: string) => parseStatement([head, row(amount)].join(String.fromCharCode(10)), 'CreditCard_900012345678_x.csv')[0].entries[0].amountCents;
    expect(amountOf('1,878.52')).toBe(187852);
    expect(amountOf('1.878,52')).toBe(187852);
    expect(amountOf('1878.52')).toBe(187852);
    expect(amountOf('1878,52')).toBe(187852);
  });

  it('balance-history exports (both kinds) import as zero-entry balance updates', () => {
    const current = [
      '"Date";"Account";"Currency";"Book balance";"Value balance"',
      '"2026-07-22";"NL20INGB0001234567";"EUR";"-1922,25";"-1922,25"',
      '"2026-07-21";"NL20INGB0001234567";"EUR";"-1912,50";"-1912,50"',
    ].join(String.fromCharCode(10));
    const [cur] = parseStatement(current);
    expect(cur.entries).toHaveLength(0);
    expect(cur.accountType).toBe('checking');
    expect(cur.closingBalanceCents).toBe(-192225);
    expect(cur.balanceAsOf).toBe('2026-07-22');

    const savings = [
      '"Datum";"Rekening";"Rekening naam";"Valuta";"Boeksaldo"',
      '"2026-07-22";"V12345678";"Oranje Spaarrekening";"EUR";"9,20"',
    ].join(String.fromCharCode(10));
    const [sav] = parseStatement(savings);
    expect(sav.accountType).toBe('savings');
    expect(sav.accountName).toBe('Oranje Spaarrekening');
    expect(sav.closingBalanceCents).toBe(920);
  });

  it('a header-only export parses to an importable-nothing statement', () => {
    const empty = '"Date";"Description";"Account";"Account name";"Counterparty";"Debit/credit";"Amount";"Currency";"Transaction type";"Notifications";"Resulting balance"';
    const [stmt] = parseStatement(empty);
    expect(stmt.entries).toHaveLength(0);
    expect(stmt.closingBalanceCents).toBeNull();
    expect(stmt.iban).toBe('');
  });
});

describe('parseStatement — PayPal activity export', () => {
  const HDR =
    '"Date","Time","TimeZone","Name","Type","Status","Currency","Gross","Fee","Net","From Email Address","To Email Address","Transaction ID","Shipping Address","Address Status","Item Title","Item ID","Shipping and Handling Amount","Insurance Amount","Sales Tax","Option 1 Name","Option 1 Value","Option 2 Name","Option 2 Value","Reference Txn ID","Invoice Number","Custom Number","Quantity","Receipt ID","Balance","Address Line 1","Address Line 2/District/Neighborhood","Town/City","State/Province/Region/County/Territory/Prefecture/Republic","Zip/Postal Code","Country","Contact Phone Number","Subject","Note","Country Code","Balance Impact"';
  const row = (
    date: string,
    name: string,
    type: string,
    status: string,
    currency: string,
    net: string,
    from: string,
    to: string,
    tx: string,
    balance: string,
    impact: string,
    item = '',
  ) =>
    `"${date}","12:00:00","CET","${name}","${type}","${status}","${currency}","${net}","0,00","${net}","${from}","${to}","${tx}","","","${item}","","","","","","","","","","","","","","${balance}","","","","","","","","","","","${impact}"`;

  const ME = 'me@example.com';
  const PAYPAL = [
    HDR,
    row('06/01/2026', 'Acme Music', 'PreApproved Payment Bill User Payment', 'Completed', 'EUR', '-23,00', ME, 'billing@acme.example', 'TX1', '-23,00', 'Debit', 'Music Plus'),
    // the funding leg that tops the balance back up — never a transaction
    row('06/01/2026', '', 'Bank Deposit to PP Account ', 'Pending', 'EUR', '23,00', '', '', 'TX2', '0,00', 'Credit'),
    // an authorization hold: Memo rows are not money moving
    row('16/02/2026', 'Card Corp', 'General Authorization', 'Pending', 'EUR', '-34,99', ME, 'pay@card.example', 'TX3', '0,00', 'Memo'),
    // a USD charge settles through a same-day EUR conversion leg
    row('19/06/2026', 'Octo Devtools', 'PreApproved Payment Bill User Payment', 'Completed', 'USD', '-48,00', ME, 'billing@octo.example', 'TX4', '-48,00', 'Debit'),
    row('19/06/2026', '', 'Bank Deposit to PP Account ', 'Pending', 'EUR', '43,67', '', '', 'TX5', '43,67', 'Credit'),
    row('19/06/2026', '', 'General Currency Conversion', 'Completed', 'EUR', '-43,67', '', '', 'TX6', '0,00', 'Debit'),
    row('19/06/2026', '', 'General Currency Conversion', 'Completed', 'USD', '48,00', '', '', 'TX7', '0,00', 'Credit'),
    row('24/06/2026', 'A Friend', 'General Payment', 'Completed', 'EUR', '12,50', 'friend@example.com', ME, 'TX8', '12,50', 'Credit'),
  ].join('\n');

  it('imports only real payments, converts foreign charges, keys one synthetic account', () => {
    const [stmt] = parseStatement(PAYPAL);
    expect(stmt.iban).toBe('PAYPALMEEXAMPLECOM');
    expect(stmt.accountName).toBe(`PayPal ${ME}`);
    expect(stmt.currency).toBe('EUR');

    expect(stmt.entries.map((e) => e.ref)).toEqual(['paypal:TX1', 'paypal:TX4', 'paypal:TX8']);
    const [music, octo, friend] = stmt.entries;
    expect(music.amountCents).toBe(-2300);
    expect(music.counterpartyName).toBe('Acme Music');
    expect(music.description).toContain('Music Plus');
    expect(octo.amountCents).toBe(-4367);
    expect(octo.currency).toBe('EUR');
    expect(octo.description).toContain('48.00 USD');
    expect(friend.amountCents).toBe(1250);
    expect(friend.counterpartyName).toBe('A Friend');

    expect(stmt.closingBalanceCents).toBe(1250);
    expect(stmt.balanceAsOf).toBe('2026-06-24');
  });

  it('reads each row in minor units of its own currency', () => {
    const yen = [
      HDR,
      row('02/03/2026', 'Test Shop', 'General Payment', 'Completed', 'JPY', '-1.234', ME, 'shop@example.com', 'TJ1', '-1.234', 'Debit'),
      row('03/03/2026', 'Test Friend', 'General Payment', 'Completed', 'JPY', '5.000', 'pal@example.com', ME, 'TJ2', '3.766', 'Credit'),
    ].join('\n');
    const [jpy] = parseStatement(yen);
    expect(jpy.currency).toBe('JPY');
    expect(jpy.entries.map((e) => [e.amountCents, e.currency])).toEqual([[-1234, 'JPY'], [5000, 'JPY']]);
    expect(jpy.closingBalanceCents).toBe(3766);

    const dinar = [
      HDR,
      row('02/03/2026', 'Test Shop', 'General Payment', 'Completed', 'KWD', '-1,234', ME, 'shop@example.com', 'TK1', '-1,234', 'Debit'),
      row('03/03/2026', 'Test Friend', 'General Payment', 'Completed', 'KWD', '2.000,500', 'pal@example.com', ME, 'TK2', '1.999,266', 'Credit'),
    ].join('\n');
    const [kwd] = parseStatement(dinar);
    expect(kwd.entries.map((e) => [e.amountCents, e.currency])).toEqual([[-1234, 'KWD'], [2_000_500, 'KWD']]);
    expect(kwd.closingBalanceCents).toBe(1_999_266);
  });

  it('names a converted charge in its own currency', () => {
    const converted = [
      HDR,
      row('19/06/2026', 'Test Shop', 'General Payment', 'Completed', 'JPY', '-1.234', ME, 'shop@example.com', 'TC1', '-1.234', 'Debit'),
      row('19/06/2026', '', 'General Currency Conversion', 'Completed', 'EUR', '-7,65', '', '', 'TC2', '0,00', 'Debit'),
      row('19/06/2026', '', 'General Currency Conversion', 'Completed', 'JPY', '1.234', '', '', 'TC3', '0', 'Credit'),
      row('20/06/2026', 'Test Friend', 'General Payment', 'Completed', 'EUR', '5,00', 'pal@example.com', ME, 'TC4', '5,00', 'Credit'),
      row('21/06/2026', 'Test Friend', 'General Payment', 'Completed', 'EUR', '2,00', 'pal@example.com', ME, 'TC5', '7,00', 'Credit'),
    ].join('\n');
    const [stmt] = parseStatement(converted);
    expect(stmt.entries[0]).toMatchObject({ amountCents: -765, currency: 'EUR', ref: 'paypal:TC1' });
    expect(stmt.entries[0].description).toContain('(1234 JPY)');
  });
});

describe('parseStatement — ING amounts in their own currency', () => {
  const savingsIn = (currency: string, amount: string, balance: string) =>
    [
      '"Datum";"Omschrijving";"Rekening";"Rekening naam";"Tegenrekening";"Af Bij";"Bedrag";"Valuta";"Mutatiesoort";"Mededelingen";"Saldo na mutatie"',
      `"2026-03-02";"Test opname";"T 000-00001";"Test Spaarrekening";"";"Af";"${amount}";"${currency}";"Opname";"";"${balance}"`,
    ].join(String.fromCharCode(10));

  it('reads a yen, a euro and a dinar savings file in minor units of its currency', () => {
    const [jpy] = parseStatement(savingsIn('JPY', '1.234', '5.000'));
    expect(jpy.currency).toBe('JPY');
    expect(jpy.entries[0]).toMatchObject({ amountCents: -1234, currency: 'JPY' });
    expect(jpy.closingBalanceCents).toBe(5000);

    const [eur] = parseStatement(savingsIn('EUR', '12,34', '50,00'));
    expect(eur.entries[0]).toMatchObject({ amountCents: -1234, currency: 'EUR' });
    expect(eur.closingBalanceCents).toBe(5000);

    const [kwd] = parseStatement(savingsIn('KWD', '1,234', '5,000'));
    expect(kwd.entries[0]).toMatchObject({ amountCents: -1234, currency: 'KWD' });
    expect(kwd.closingBalanceCents).toBe(5000);
  });

  it('reads a dinar balance file with three decimals', () => {
    const balance = ['"Datum";"Rekening";"Rekening naam";"Valuta";"Boeksaldo"', '"2026-03-02";"T00000001";"Test Spaarrekening";"KWD";"2,500"'].join(
      String.fromCharCode(10),
    );
    expect(parseStatement(balance)[0].closingBalanceCents).toBe(2500);
  });

  // pinned from the reader as it was before amounts followed their currency: a file imported again keeps its refs
  it('keeps every reference in hundredths of the major unit', () => {
    expect(parseStatement(savingsIn('JPY', '1.234', '5.000'))[0].entries[0].ref).toBe('ing:2026-03-02:-123400:sar675:1');
    expect(parseStatement(savingsIn('EUR', '12,34', '50,00'))[0].entries[0].ref).toBe('ing:2026-03-02:-1234:sar675:1');
    expect(parseStatement(savingsIn('KWD', '1.234,560', '5.000,000'))[0].entries[0].ref).toBe('ing:2026-03-02:-123456:sar675:1');
  });
});
