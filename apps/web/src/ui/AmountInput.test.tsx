// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LangProvider } from '@/i18n';
import { AmountInput } from '@/ui/AmountInput';
import type { AmountEntry } from '@/lib/amountTyping';

function Harness({ entry, start = 'EUR', initial = '', placeholder }: Readonly<{ entry: AmountEntry; start?: string; initial?: string; placeholder?: string }>) {
  const [currency, setCurrency] = useState(start);
  const [text, setText] = useState(initial);
  return (
    <LangProvider>
      <AmountInput testId="amount" label="Amount" entry={entry} currency={currency} value={text} onValue={setText} placeholder={placeholder} />
      <button type="button" data-testid="to-jpy" onClick={() => setCurrency('JPY')} />
      <button type="button" data-testid="to-eur" onClick={() => setCurrency('EUR')} />
      <button type="button" data-testid="to-kwd" onClick={() => setCurrency('KWD')} />
      <output data-testid="held">{text}</output>
    </LangProvider>
  );
}

const field = () => screen.getByTestId('amount') as HTMLInputElement;
const typeKey = (key: string) => fireEvent.change(field(), { target: { value: field().value + key } });
const typeKeys = (keys: string) => {
  for (const key of keys) typeKey(key);
};

describe('AmountInput', () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem('munni_lang');
  });

  it('names the currency with the field, beside it at all times, and asks for the decimal keypad', () => {
    render(<Harness entry="decimal" start="JPY" initial="1200" />);
    expect(screen.getByRole('textbox', { name: 'Amount (JPY)' })).toBe(field());
    expect(screen.getByTestId('currency-of-amount').textContent).toBe('JPY');
    expect(field().inputMode).toBe('decimal');
    expect(field().type).toBe('text');
  });

  it('prints no code for an amount whose bank stated no currency, and names none with the field', () => {
    render(<Harness entry="plain" start="XXX" initial="81.25" />);
    expect(screen.getByRole('textbox', { name: 'Amount' })).toBe(field());
    expect(screen.queryByTestId('currency-of-amount')).toBeNull();
    expect(field().value).toBe('81.25');
  });

  it.each([
    ['EUR', '125', '125', '125.00'],
    ['EUR', '1.255', '1.25', '1.25'],
    ['JPY', '1.5', '15', '15'],
    ['KWD', '1.2345', '1.234', '1.234'],
  ])('%s: typed %s stands as %s, and as %s once the field is left', (currency, keys, text, left) => {
    render(<Harness entry="decimal" start={currency} />);
    typeKeys(keys);
    expect(field().value).toBe(text);
    fireEvent.blur(field());
    expect(field().value).toBe(left);
  });

  it('takes the decimal mark of the language, in the field and in its hint: a comma in Dutch', () => {
    localStorage.setItem('munni_lang', 'nl');
    render(<Harness entry="decimal" start="EUR" />);
    expect(field().placeholder).toBe('0,00');
    typeKeys('5,5');
    expect(field().value).toBe('5,5');
    fireEvent.blur(field());
    expect(field().value).toBe('5,50');
  });

  it('the other mark, which a phone may offer alone, is put in the language’s form as the field is left', () => {
    localStorage.setItem('munni_lang', 'nl');
    render(<Harness entry="decimal" start="EUR" />);
    typeKeys('12.5');
    fireEvent.blur(field());
    expect(field().value).toBe('12,50');
  });

  it('typed over whole, an amount reads the same digits as an empty field does', () => {
    render(<Harness entry="decimal" start="EUR" initial="99.95" />);
    fireEvent.change(field(), { target: { value: '1' } });
    typeKeys('25');
    expect(field().value).toBe('125');
  });

  it('a text nobody typed in is not rewritten as the field is left', () => {
    render(<Harness entry="decimal" start="EUR" initial="200" />);
    fireEvent.focus(field());
    fireEvent.blur(field());
    expect(field().value).toBe('200');
  });

  it('a refused key leaves the caret where it was typed', async () => {
    render(<Harness entry="decimal" start="EUR" initial="12.50" />);
    field().focus();
    fireEvent.change(field(), { target: { value: '12.950', selectionStart: 4, selectionEnd: 4 } });
    expect(field().value).toBe('12.50');
    await waitFor(() => expect(field().selectionStart).toBe(3));
  });

  it('hints an empty field with the currency decimals in the mark of the language, unless the screen names its own hint', () => {
    render(<Harness entry="decimal" start="EUR" />);
    expect(field().placeholder).toBe('0.00');
    cleanup();
    render(<Harness entry="decimal" start="KWD" />);
    expect(field().placeholder).toBe('0.000');
    cleanup();
    render(<Harness entry="decimal" start="JPY" />);
    expect(field().placeholder).toBe('0');
    cleanup();
    render(<Harness entry="decimal" start="EUR" placeholder="Price" />);
    expect(field().placeholder).toBe('Price');
  });

  it('shows a fraction the currency cannot hold as invalid and keeps it as typed', () => {
    render(<Harness entry="decimal" start="EUR" />);
    fireEvent.change(field(), { target: { value: '0,125' } });
    expect(field().value).toBe('0,125');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().className).toContain('ring-negative');
    expect(screen.getByTestId('decimals-amount').textContent).toBe('EUR has at most 2 decimals.');
    fireEvent.change(field(), { target: { value: '0,12' } });
    expect(field().getAttribute('aria-invalid')).toBe('false');
    expect(field().className).not.toContain('ring-negative');
    expect(screen.queryByTestId('decimals-amount')).toBeNull();
  });

  it('says so itself when the digits make no number, and never for a text without a digit or a sum', () => {
    render(<Harness entry="decimal" start="EUR" />);
    fireEvent.change(field(), { target: { value: '1.2.3' } });
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().className).toContain('ring-negative');
    expect(screen.getByTestId('unreadable-amount').textContent).toBe("This can't be read as an amount.");
    expect(field().getAttribute('aria-describedby')).toBe(screen.getByTestId('unreadable-amount').id);
    expect(screen.queryByTestId('decimals-amount')).toBeNull();
    fireEvent.change(field(), { target: { value: '1.23' } });
    expect(screen.queryByTestId('unreadable-amount')).toBeNull();
    expect(field().getAttribute('aria-invalid')).toBe('false');
    fireEvent.change(field(), { target: { value: ',' } });
    expect(screen.queryByTestId('unreadable-amount')).toBeNull();
    cleanup();
    render(<Harness entry="sum" />);
    fireEvent.change(field(), { target: { value: '10+' } });
    expect(screen.queryByTestId('unreadable-amount')).toBeNull();
  });

  it('an amount typed key by key with its thousands mark ends as the number meant, in the form of the language', () => {
    render(<Harness entry="decimal" start="EUR" />);
    typeKeys('1,234.56');
    expect(field().value).toBe('1,234.56');
    fireEvent.blur(field());
    expect(field().value).toBe('1234.56');
    expect(field().getAttribute('aria-invalid')).toBe('false');
    expect(screen.queryByTestId('unreadable-amount')).toBeNull();
  });

  it('a pasted text that reads two ways follows the language: too fine in English, a thousand in Dutch', () => {
    render(<Harness entry="decimal" start="EUR" />);
    fireEvent.change(field(), { target: { value: '1.234' } });
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('decimals-amount').textContent).toBe('EUR has at most 2 decimals.');
    fireEvent.change(field(), { target: { value: '1,234' } });
    expect(screen.queryByTestId('decimals-amount')).toBeNull();
    cleanup();
    localStorage.setItem('munni_lang', 'nl');
    render(<Harness entry="decimal" start="EUR" />);
    fireEvent.change(field(), { target: { value: '1.234' } });
    expect(field().getAttribute('aria-invalid')).toBe('false');
    fireEvent.change(field(), { target: { value: '' } });
    fireEvent.change(field(), { target: { value: '1,234' } });
    expect(field().getAttribute('aria-invalid')).toBe('true');
  });

  it.each([
    ['en', 'EUR', '1,234', '€1,234.00', '1234.00'],
    ['en', 'EUR', '1.000', '€1.00', '1.00'],
    ['nl', 'EUR', '1.234', '€ 1.234,00', '1234,00'],
    ['tr', 'JPY', '1.234', '¥1.234', '1234'],
  ])('%s, %s: %s says what it was read as, while it stands and after the field is left', (lang, currency, text, amount, left) => {
    localStorage.setItem('munni_lang', lang);
    render(<Harness entry="decimal" start={currency} />);
    fireEvent.change(field(), { target: { value: text } });
    const said = () => screen.getByTestId('read-as-amount').textContent?.replaceAll(/\s/gu, ' ');
    expect(said()).toContain(amount);
    expect(field().getAttribute('aria-describedby')).toBe(screen.getByTestId('read-as-amount').id);
    fireEvent.blur(field());
    expect(field().value).toBe(left);
    expect(said()).toContain(amount);
    fireEvent.change(field(), { target: { value: '7' } });
    expect(screen.queryByTestId('read-as-amount')).toBeNull();
  });

  it('an amount only one way of writing fits says nothing of how it was read', () => {
    render(<Harness entry="decimal" start="KWD" />);
    for (const text of ['1.234', '1234', '1,234.500', '12,5']) {
      fireEvent.change(field(), { target: { value: text } });
      expect(screen.queryByTestId('read-as-amount'), text).toBeNull();
      expect(field().getAttribute('aria-invalid'), text).toBe('false');
    }
  });

  it.each([
    ['en', '1,234', 'fraction', 'KWD 1.234', '1.234'],
    ['en', '1,234', 'grouped', 'KWD 1,234.000', '1234.000'],
    ['nl', '1.234', 'fraction', 'KWD 1,234', '1,234'],
    ['tr', '1.234', 'grouped', 'KWD 1.234,000', '1234,000'],
  ])('%s: %s dinar is asked about, and picking the %s writes it out', (lang, text, way, amount, written) => {
    localStorage.setItem('munni_lang', lang);
    render(<Harness entry="decimal" start="KWD" />);
    typeKeys(text);
    fireEvent.blur(field());
    expect(field().value).toBe(text);
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByTestId('unreadable-amount')).toBeNull();
    const pick = screen.getByTestId(`two-ways-amount-${way}`);
    expect(pick.textContent?.replaceAll(/\s/gu, ' ')).toBe(amount);
    fireEvent.click(pick);
    expect(field().value).toBe(written);
    expect(field().getAttribute('aria-invalid')).toBe('false');
    expect(screen.queryByTestId('two-ways-amount')).toBeNull();
  });

  it('a sum with an amount to settle keeps the rest of the sum when one is picked', () => {
    render(<Harness entry="sum" start="KWD" />);
    typeKeys('10+1,234');
    fireEvent.click(screen.getByTestId('two-ways-amount-fraction'));
    expect(field().value).toBe('10+1.234');
  });

  it('EUR to JPY under a typed amount: the text stays, notes say so, and what follows is the person’s to mend', () => {
    render(<Harness entry="decimal" start="EUR" />);
    typeKeys('5.5');
    fireEvent.click(screen.getByTestId('to-jpy'));
    expect(field().value).toBe('5.5');
    expect(screen.getByRole('textbox', { name: 'Amount (JPY)' })).toBe(field());
    expect(screen.getByTestId('switched-amount').textContent).toBe('The amount is now in JPY.');
    expect(screen.getByTestId('decimals-amount').textContent).toBe('JPY has no decimals.');
    fireEvent.change(field(), { target: { value: '5' } });
    typeKey('1');
    expect(field().value).toBe('51');
    expect(screen.queryByTestId('switched-amount')).toBeNull();
    expect(screen.queryByTestId('decimals-amount')).toBeNull();
  });

  it('JPY to EUR: 550 stays 550, and the next digit is one more whole unit', () => {
    render(<Harness entry="decimal" start="JPY" />);
    typeKeys('550');
    fireEvent.click(screen.getByTestId('to-eur'));
    expect(screen.getByTestId('held').textContent).toBe('550');
    expect(screen.getByTestId('switched-amount').textContent).toBe('The amount is now in EUR.');
    typeKey('1');
    expect(field().value).toBe('5501');
  });

  it('EUR to JPY and back: the text is never rescaled, only read in the currency shown', () => {
    render(<Harness entry="decimal" start="EUR" />);
    fireEvent.change(field(), { target: { value: '5,50' } });
    fireEvent.click(screen.getByTestId('to-jpy'));
    expect(field().value).toBe('5,50');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('switched-amount').textContent).toBe('The amount is now in JPY.');
    fireEvent.change(field(), { target: { value: '550' } });
    expect(screen.queryByTestId('switched-amount')).toBeNull();
    fireEvent.click(screen.getByTestId('to-eur'));
    expect(field().value).toBe('550');
    expect(field().getAttribute('aria-invalid')).toBe('false');
    expect(screen.getByTestId('switched-amount').textContent).toBe('The amount is now in EUR.');
  });

  it('an empty field changes currency without a note', () => {
    render(<Harness entry="decimal" start="EUR" />);
    fireEvent.click(screen.getByTestId('to-kwd'));
    expect(screen.queryByTestId('switched-amount')).toBeNull();
    expect(screen.getByTestId('currency-of-amount').textContent).toBe('KWD');
  });

  it('a sum field keeps its operators, a decimal field drops what is no number, a plain one keeps the text as typed', () => {
    render(<Harness entry="sum" />);
    fireEvent.change(field(), { target: { value: '10+2,50 euro' } });
    expect(field().value).toBe('10+2,50 ');
    cleanup();
    render(<Harness entry="decimal" />);
    fireEvent.change(field(), { target: { value: '10+2,50' } });
    expect(field().value).toBe('102,50');
    cleanup();
    render(<Harness entry="plain" />);
    fireEvent.change(field(), { target: { value: '4500 or so' } });
    expect(field().value).toBe('4500 or so');
  });
});
