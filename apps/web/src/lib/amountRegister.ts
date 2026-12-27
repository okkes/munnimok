// register-style entry: plain digits fill the currency's minor units from the right (5 → 0,05 → 5,50 in euro, 0,005 in a
// three-decimal currency, plain 5 in yen); a typed comma promotes them to whole units, and where the currency has no
// decimals the comma is refused as the amount parser refuses a fraction there
// operators (arithmetic fields), paste and mid-caret edits fall back to free typing; the mark it writes is the language's
import { minorUnits } from '@/domain/currency';
import type { Lang } from '@/i18n';
import { decimalMark } from '@/lib/money';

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

const registerText = (buffer: string, decimals: number, mark: string): string => {
  if (buffer.length === 0) return '';
  if (decimals === 0) return buffer;
  const padded = buffer.padStart(decimals + 1, '0');
  return `${padded.slice(0, -decimals)}${mark}${padded.slice(-decimals)}`;
};

// either mark: an amount filled in before a language change still goes on as a register
const registerShaped = (text: string, decimals: number): boolean =>
  (decimals === 0 ? /^\d+$/u : new RegExp(String.raw`^\d+[.,]\d{${decimals}}$`, 'u')).test(text);

export const focusEntryMode = (text: string, currency?: string): AmountEntryMode =>
  text === '' || registerShaped(text, minorUnits(currency)) ? 'register' : 'free';

function registerKey(prevText: string, key: string, decimals: number, mark: string): AmountEntry {
  if (/\d/u.test(key)) {
    const buffer = bufferOf(prevText) + key;
    if (buffer.length > MAX_DIGITS) return { mode: 'register', text: prevText };
    return { mode: 'register', text: registerText(buffer.replace(/^0+/u, '') || '0', decimals, mark) };
  }
  if (key === ',' || key === '.') {
    if (decimals === 0) return { mode: 'register', text: prevText };
    return { mode: 'free', text: `${bufferOf(prevText) || '0'}${mark}` };
  }
  return { mode: 'free', text: prevText + key };
}

// a mark typed after one that is already there: where exactly three digits follow that one it grouped thousands, and
// the new mark is the decimal one ("1.234" then a mark goes on as 1234 and its decimals); anywhere else two marks
// make no number, so the key is refused. The first mark typed was already rewritten, so which key it was is unknown
const GROUPED = /^[1-9]\d*(?:[.,]\d{3})+$/u;

function freeText(prevText: string, raw: string, mark: string): string {
  const key = raw.slice(-1);
  const appended = raw.length === prevText.length + 1 && raw.startsWith(prevText);
  const marked = /[.,]/u.test(prevText) && /^[\d.,]+$/u.test(prevText);
  if (!appended || (key !== ',' && key !== '.') || !marked) return raw;
  return GROUPED.test(prevText) ? `${prevText.replaceAll(/\D/gu, '')}${mark}` : prevText;
}

/** the mode once the field's currency changed: what the register built (or could have) starts over on the next digit */
export function modeAfterSwitch(mode: AmountEntryMode, text: string, previousCurrency: string): AmountEntryMode {
  if (text === '') return 'register';
  return mode === 'free' && !registerShaped(text, minorUnits(previousCurrency)) ? 'free' : 'restart';
}

export function nextAmountEntry(mode: AmountEntryMode, prevText: string, raw: string, currency: string | undefined, lang: Lang): AmountEntry {
  if (raw === '') return { mode: 'register', text: '' };
  const mark = decimalMark(lang);
  if (mode === 'free') return { mode: 'free', text: freeText(prevText, raw, mark) };
  const decimals = minorUnits(currency);
  const appended = raw.length === prevText.length + 1 && raw.startsWith(prevText);
  if (mode === 'restart') return appended && /\d/u.test(raw.slice(-1)) ? registerKey('', raw.slice(-1), decimals, mark) : { mode: 'free', text: raw };
  if (appended) return registerKey(prevText, raw.slice(-1), decimals, mark);
  const shortened = prevText.length === raw.length + 1 && prevText.startsWith(raw);
  if (shortened) {
    return { mode: 'register', text: registerText(bufferOf(prevText).slice(0, -1), decimals, mark) };
  }
  return { mode: 'free', text: raw };
}
