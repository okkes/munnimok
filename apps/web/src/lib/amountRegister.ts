// register-style entry: plain digits fill the currency's minor units from the right (5 → 0,05 → 5,50 in euro, 0,005 in a
// three-decimal currency, plain 5 in yen); a typed comma promotes them to whole units, and where the currency has no
// decimals the comma is refused as the amount parser refuses a fraction there
// operators (arithmetic fields), paste and mid-caret edits fall back to free typing; EU notation, comma decimals
import { minorUnits } from '@/domain/currency';

// restart: the currency changed under a typed amount; the next digit begins a new one, so no buffer is read in other decimals
export type AmountEntryMode = 'register' | 'free' | 'restart';

export interface AmountEntry {
  mode: AmountEntryMode;
  text: string;
}

/** more digits than any sane price — further register keys are ignored */
const MAX_DIGITS = 9;

/** the register's digit buffer behind a displayed text: significant
 *  digits only ("0,05" → "5", "0,00" → "", "5,50" → "550") */
const bufferOf = (text: string): string => text.replaceAll(/\D/gu, '').replace(/^0+/u, '');

const registerText = (buffer: string, decimals: number): string => {
  if (buffer.length === 0) return '';
  if (decimals === 0) return buffer;
  const padded = buffer.padStart(decimals + 1, '0');
  return `${padded.slice(0, -decimals)},${padded.slice(-decimals)}`;
};

const registerShaped = (text: string, decimals: number): boolean =>
  (decimals === 0 ? /^\d+$/u : new RegExp(String.raw`^\d+,\d{${decimals}}$`, 'u')).test(text);

export const focusEntryMode = (text: string, currency?: string): AmountEntryMode =>
  text === '' || registerShaped(text, minorUnits(currency)) ? 'register' : 'free';

function registerKey(prevText: string, key: string, decimals: number): AmountEntry {
  if (/\d/u.test(key)) {
    const buffer = bufferOf(prevText) + key;
    if (buffer.length > MAX_DIGITS) return { mode: 'register', text: prevText };
    return { mode: 'register', text: registerText(buffer.replace(/^0+/u, '') || '0', decimals) };
  }
  if (key === ',' || key === '.') {
    if (decimals === 0) return { mode: 'register', text: prevText };
    return { mode: 'free', text: `${bufferOf(prevText) || '0'},` };
  }
  return { mode: 'free', text: prevText + key };
}

/** the mode once the field's currency changed: what the register built (or could have) starts over on the next digit */
export function modeAfterSwitch(mode: AmountEntryMode, text: string, previousCurrency: string): AmountEntryMode {
  if (text === '') return 'register';
  return mode === 'free' && !registerShaped(text, minorUnits(previousCurrency)) ? 'free' : 'restart';
}

export function nextAmountEntry(mode: AmountEntryMode, prevText: string, raw: string, currency?: string): AmountEntry {
  if (raw === '') return { mode: 'register', text: '' };
  if (mode === 'free') return { mode: 'free', text: raw };
  const decimals = minorUnits(currency);
  const appended = raw.length === prevText.length + 1 && raw.startsWith(prevText);
  if (mode === 'restart') return appended && /\d/u.test(raw.slice(-1)) ? registerKey('', raw.slice(-1), decimals) : { mode: 'free', text: raw };
  if (appended) return registerKey(prevText, raw.slice(-1), decimals);
  const shortened = prevText.length === raw.length + 1 && prevText.startsWith(raw);
  if (shortened) {
    return { mode: 'register', text: registerText(bufferOf(prevText).slice(0, -1), decimals) };
  }
  return { mode: 'free', text: raw };
}
