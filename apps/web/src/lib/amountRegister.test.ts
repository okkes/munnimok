import { describe, expect, it } from 'vitest';
import { focusEntryMode, modeAfterSwitch, nextAmountEntry } from './amountRegister';
import type { AmountEntry } from './amountRegister';

function typeKeys(keys: string): AmountEntry {
  let entry: AmountEntry = { mode: 'register', text: '' };
  for (const key of keys) {
    entry = nextAmountEntry(entry.mode, entry.text, entry.text + key, undefined, 'nl');
  }
  return entry;
}

describe('nextAmountEntry — register style (user spec 2026-08-06)', () => {
  it('digits fill cents from the right: 5 → 0,05 → 0,55 → 5,50', () => {
    expect(typeKeys('5').text).toBe('0,05');
    expect(typeKeys('55').text).toBe('0,55');
    expect(typeKeys('550').text).toBe('5,50');
  });

  it('the spelled-out comma path still works: 0 , 0 5 → 0,05', () => {
    expect(typeKeys('0').text).toBe('0,00');
    expect(typeKeys('0,05')).toEqual({ mode: 'free', text: '0,05' });
  });

  it('a comma promotes typed digits to euros: 1 2 , 5 0 → 12,50', () => {
    expect(typeKeys('12').text).toBe('0,12');
    expect(typeKeys('12,').text).toBe('12,');
    expect(typeKeys('12,50').text).toBe('12,50');
  });

  it('a dot promotes the same way (either notation typed)', () => {
    expect(typeKeys('7.').text).toBe('7,');
  });

  it('backspace shifts right until the field empties', () => {
    let entry = typeKeys('550');
    entry = nextAmountEntry(entry.mode, entry.text, entry.text.slice(0, -1), undefined, 'nl');
    expect(entry.text).toBe('0,55');
    entry = nextAmountEntry(entry.mode, entry.text, entry.text.slice(0, -1), undefined, 'nl');
    expect(entry.text).toBe('0,05');
    entry = nextAmountEntry(entry.mode, entry.text, entry.text.slice(0, -1), undefined, 'nl');
    expect(entry).toEqual({ mode: 'register', text: '' });
  });

  it('arithmetic survives: 8 7 , 4 0 - 2 5 stays a free expression', () => {
    const entry = typeKeys('87,40-25');
    expect(entry).toEqual({ mode: 'free', text: '87,40-25' });
  });

  it('an operator right after register digits frees the field as shown', () => {
    expect(typeKeys('87-').text).toBe('0,87-');
  });

  it('paste and mid-caret edits fall back to free typing untouched', () => {
    expect(nextAmountEntry('register', '0,05', '12,34', undefined, 'nl')).toEqual({ mode: 'free', text: '12,34' });
    expect(nextAmountEntry('register', '0,55', '0,5', undefined, 'nl')).toEqual({ mode: 'register', text: '0,05' });
    expect(nextAmountEntry('register', '0,55', 'x0,55', undefined, 'nl')).toEqual({ mode: 'free', text: 'x0,55' });
  });

  it('clearing re-arms the register even from free mode', () => {
    expect(nextAmountEntry('free', '12,50', '', undefined, 'nl')).toEqual({ mode: 'register', text: '' });
  });

  it('ignores digits past any sane price', () => {
    expect(typeKeys('1234567890').text).toBe('1234567,89');
  });

  it('free mode never reinterprets keys', () => {
    expect(nextAmountEntry('free', '12,5', '12,50', undefined, 'nl')).toEqual({ mode: 'free', text: '12,50' });
  });
});

describe('focusEntryMode', () => {
  it('empty and register-shaped values re-enter register style', () => {
    expect(focusEntryMode('')).toBe('register');
    expect(focusEntryMode('12,50')).toBe('register');
  });

  it('mid-edit text stays free', () => {
    expect(focusEntryMode('12,5')).toBe('free');
    expect(focusEntryMode('87,40-25')).toBe('free');
  });
});

function typeIn(currency: string, keys: string): AmountEntry {
  let entry: AmountEntry = { mode: 'register', text: '' };
  for (const key of keys) {
    entry = nextAmountEntry(entry.mode, entry.text, entry.text + key, currency, 'nl');
  }
  return entry;
}

function backspace(entry: AmountEntry, currency: string): AmountEntry {
  return nextAmountEntry(entry.mode, entry.text, entry.text.slice(0, -1), currency, 'nl');
}

describe('nextAmountEntry — in the currency of the field', () => {
  it('two decimals fill as without a currency', () => {
    expect(typeIn('EUR', '550').text).toBe('5,50');
    expect(typeIn('EUR', '12,').text).toBe('12,');
    expect(backspace(typeIn('EUR', '550'), 'EUR').text).toBe('0,55');
    expect(nextAmountEntry('register', '0,05', '12,34', 'EUR', 'nl')).toEqual({ mode: 'free', text: '12,34' });
  });

  it('three decimals fill three places: 5 → 0,005 → 0,055 → 5,500', () => {
    expect(typeIn('KWD', '5').text).toBe('0,005');
    expect(typeIn('KWD', '55').text).toBe('0,055');
    expect(typeIn('KWD', '5500').text).toBe('5,500');
    expect(typeIn('KWD', '0').text).toBe('0,000');
  });

  it('three decimals: backspace shifts right, a comma promotes, paste stays free', () => {
    let entry = typeIn('KWD', '5500');
    entry = backspace(entry, 'KWD');
    expect(entry.text).toBe('0,550');
    entry = backspace(entry, 'KWD');
    expect(entry.text).toBe('0,055');
    expect(typeIn('KWD', '12,').text).toBe('12,');
    expect(typeIn('KWD', '12,125')).toEqual({ mode: 'free', text: '12,125' });
    expect(nextAmountEntry('register', '0,005', '1,234', 'KWD', 'nl')).toEqual({ mode: 'free', text: '1,234' });
  });

  it('no decimals: the digits are the amount', () => {
    expect(typeIn('JPY', '5').text).toBe('5');
    expect(typeIn('JPY', '55').text).toBe('55');
    expect(typeIn('JPY', '0').text).toBe('0');
    expect(typeIn('JPY', '05').text).toBe('5');
  });

  it('no decimals: backspace drops the last digit until the field empties', () => {
    let entry = typeIn('JPY', '550');
    entry = backspace(entry, 'JPY');
    expect(entry.text).toBe('55');
    entry = backspace(entry, 'JPY');
    entry = backspace(entry, 'JPY');
    expect(entry).toEqual({ mode: 'register', text: '' });
  });

  it('no decimals: a typed comma or point is refused, the digits stay', () => {
    expect(typeIn('JPY', '12,')).toEqual({ mode: 'register', text: '12' });
    expect(typeIn('JPY', '12.5')).toEqual({ mode: 'register', text: '125' });
  });

  it('no decimals: paste and operators stay free', () => {
    expect(nextAmountEntry('register', '5', '1.234', 'JPY', 'nl')).toEqual({ mode: 'free', text: '1.234' });
    expect(typeIn('JPY', '87-25')).toEqual({ mode: 'free', text: '87-25' });
  });
});

describe('focusEntryMode — in the currency of the field', () => {
  it('a value with the currency’s decimals re-enters register style', () => {
    expect(focusEntryMode('12,50', 'EUR')).toBe('register');
    expect(focusEntryMode('12,500', 'KWD')).toBe('register');
    expect(focusEntryMode('1250', 'JPY')).toBe('register');
  });

  it('a value with other decimals stays free', () => {
    expect(focusEntryMode('12,50', 'KWD')).toBe('free');
    expect(focusEntryMode('12,500', 'EUR')).toBe('free');
    expect(focusEntryMode('12,5', 'JPY')).toBe('free');
  });
});

describe('a currency that changes under a typed amount', () => {
  const key = (entry: AmountEntry, k: string, currency: string): AmountEntry => nextAmountEntry(entry.mode, entry.text, entry.text + k, currency, 'nl');
  const switched = (entry: AmountEntry, from: string): AmountEntry => ({ ...entry, mode: modeAfterSwitch(entry.mode, entry.text, from) });

  it('5,50 typed in euro, then one key in yen, starts a new amount instead of reading 5501', () => {
    const entry = switched(typeIn('EUR', '550'), 'EUR');
    expect(entry.text).toBe('5,50');
    expect(key(entry, '1', 'JPY')).toEqual({ mode: 'register', text: '1' });
  });

  it('550 typed in yen, then one key in euro, starts a new amount instead of reading 55,01', () => {
    const entry = switched(typeIn('JPY', '550'), 'JPY');
    expect(entry.text).toBe('550');
    expect(key(entry, '1', 'EUR')).toEqual({ mode: 'register', text: '0,01' });
  });

  it('an amount spelled out with its comma restarts as well', () => {
    const entry = switched(typeIn('EUR', '5,50'), 'EUR');
    expect(entry.mode).toBe('restart');
    expect(key(entry, '7', 'JPY').text).toBe('7');
  });

  it('a deletion or a pasted text after the change is taken as typed, never rescaled', () => {
    const entry = switched(typeIn('EUR', '550'), 'EUR');
    expect(nextAmountEntry(entry.mode, entry.text, '5,5', 'JPY', 'nl')).toEqual({ mode: 'free', text: '5,5' });
    expect(nextAmountEntry(entry.mode, entry.text, '1200', 'JPY', 'nl')).toEqual({ mode: 'free', text: '1200' });
    expect(nextAmountEntry(entry.mode, entry.text, '', 'JPY', 'nl')).toEqual({ mode: 'register', text: '' });
  });

  it('free text that the register did not build stays free, and an empty field stays a register', () => {
    expect(modeAfterSwitch('free', '12,5', 'EUR')).toBe('free');
    expect(modeAfterSwitch('free', '', 'EUR')).toBe('register');
    expect(modeAfterSwitch('restart', '5,50', 'JPY')).toBe('restart');
  });
});

describe('the register writes the decimal mark of the language', () => {
  const typeAs = (lang: 'en' | 'nl' | 'tr', currency: string, keys: string): AmountEntry => {
    let entry: AmountEntry = { mode: 'register', text: '' };
    for (const k of keys) entry = nextAmountEntry(entry.mode, entry.text, entry.text + k, currency, lang);
    return entry;
  };

  it('a point in English, a comma in Dutch and Turkish', () => {
    expect(typeAs('en', 'EUR', '550').text).toBe('5.50');
    expect(typeAs('nl', 'EUR', '550').text).toBe('5,50');
    expect(typeAs('tr', 'EUR', '550').text).toBe('5,50');
    expect(typeAs('en', 'KWD', '5500').text).toBe('5.500');
    expect(typeAs('en', 'JPY', '550').text).toBe('550');
  });

  it('either typed mark promotes the digits, written with the language mark', () => {
    expect(typeAs('en', 'EUR', '12,').text).toBe('12.');
    expect(typeAs('nl', 'EUR', '12.').text).toBe('12,');
  });

  it('an amount typed with its thousands mark is read as written: the second mark is the decimal one', () => {
    expect(typeAs('en', 'EUR', '1,234.56').text).toBe('1234.56');
    expect(typeAs('nl', 'EUR', '1.234,56').text).toBe('1234,56');
    expect(typeAs('tr', 'EUR', '1.234.567,89').text).toBe('1234567,89');
    expect(typeAs('en', 'KWD', '1,234.500').text).toBe('1234.500');
  });

  it('a second mark that can group nothing is refused: the text stays a number', () => {
    expect(typeAs('en', 'EUR', '12,5.').text).toBe('12.5');
    expect(typeAs('nl', 'EUR', '12,,').text).toBe('12,');
    expect(typeAs('en', 'KWD', '0,125.').text).toBe('0.125');
  });

  it('a pasted text goes on as typed: its grouping is kept until a mark follows it', () => {
    expect(nextAmountEntry('free', '1.234.567', '1.234.567,', 'EUR', 'nl')).toEqual({ mode: 'free', text: '1234567,' });
    expect(nextAmountEntry('free', '12', '12,', 'EUR', 'en')).toEqual({ mode: 'free', text: '12,' });
    expect(nextAmountEntry('free', '12+3.5', '12+3.5.', 'EUR', 'en')).toEqual({ mode: 'free', text: '12+3.5.' });
  });

  it('backspace keeps the language mark', () => {
    const entry = typeAs('en', 'EUR', '550');
    expect(nextAmountEntry(entry.mode, entry.text, entry.text.slice(0, -1), 'EUR', 'en').text).toBe('0.55');
  });

  it('a prefilled amount in either mark goes on as a register', () => {
    expect(focusEntryMode('12.50', 'EUR')).toBe('register');
    expect(focusEntryMode('12,50', 'EUR')).toBe('register');
    expect(focusEntryMode('1.250', 'KWD')).toBe('register');
    expect(nextAmountEntry('register', '12.34', '12.345', 'EUR', 'en')).toEqual({ mode: 'register', text: '123.45' });
    expect(nextAmountEntry('register', '12,34', '12,345', 'EUR', 'nl')).toEqual({ mode: 'register', text: '123,45' });
  });
});
