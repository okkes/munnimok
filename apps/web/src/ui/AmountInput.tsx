import { useId, useState } from 'react';
import type { InputHTMLAttributes } from 'react';
import { useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import { minorUnits, statesNoCurrency } from '@/domain/currency';
import { focusEntryMode, modeAfterSwitch, nextAmountEntry } from '@/lib/amountRegister';
import type { AmountEntryMode } from '@/lib/amountRegister';
import { amountPlaceholder, finerThanCurrency, parseCents } from '@/lib/money';
import { decimalText } from '@/ui/DecimalInput';
import { blockerRing } from '@/ui/FormBlockerNote';

/** register: digits fill the minor units from the right; decimal: digits and marks only; sum: a little sum the screen
 *  works out; plain: the text as typed, for a screen that marks what it cannot read rather than refuse the key */
export type AmountInputEntry = 'register' | 'decimal' | 'sum' | 'plain';

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'inputMode' | 'value' | 'onChange' | 'step' | 'min' | 'max' | 'aria-label' | 'aria-invalid' | 'aria-describedby'
> & {
  value: string;
  onValue: (text: string) => void;
  currency: string;
  entry: AmountInputEntry;
  /** the field's name: the currency code is part of it, so a screen reader hears both */
  label: string;
  testId: string;
  invalid?: boolean;
  /** hidden like a password while the person hides their amounts */
  masked?: boolean;
  /** layout of the whole field (width, margin); className styles the input itself */
  wrapClassName?: string;
};

const sumText = (raw: string): string => raw.replaceAll(/[^\d.,+\-*/() ]/gu, '');

function typedText(entry: Exclude<AmountInputEntry, 'register'>, raw: string): string {
  if (entry === 'sum') return sumText(raw);
  return entry === 'decimal' ? decimalText(raw) : raw;
}

const decimalsNote = (t: TFunc, code: string): string => {
  const decimals = minorUnits(code);
  return decimals === 0 ? t('form.amountNoDecimals', { currency: code }) : t('form.amountMaxDecimals', { currency: code, n: decimals });
};

/**
 * The one field a money amount is typed in. A currency that changes under a typed amount keeps the text as typed and
 * says so: the text is read in the currency shown beside it, never rescaled, and a fraction it cannot hold stays visible
 * as invalid instead of being cut.
 */
export function AmountInput({
  value,
  onValue,
  currency,
  entry,
  label,
  testId,
  invalid = false,
  masked = false,
  wrapClassName = '',
  className = '',
  placeholder,
  onFocus,
  ...rest
}: Readonly<Props>) {
  const { t, lang } = useLang();
  const code = currency.trim().toUpperCase();
  // the bank's word for "no currency" is nothing a person reads: such an amount stands without a code
  const named = !statesNoCurrency(code);
  const noteId = useId();
  const [mode, setMode] = useState<AmountEntryMode>('register');
  const [shown, setShown] = useState(code);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  // adjusted while rendering, so the note and the register's fresh start come with the very render that shows the new code
  if (shown !== code) {
    setShown(code);
    setSwitchedTo(value === '' ? null : code);
    setMode(modeAfterSwitch(mode, value, shown));
  }
  const tooFine = finerThanCurrency(value, code, lang);
  // digits that make no number (two marks that group nothing, a letter among them): the field says so itself, since a
  // screen's own note can only ask for an amount, and one seems to be there. A sum or a plain text is its screen's to read
  const unreadable = (entry === 'register' || entry === 'decimal') && !tooFine && /\d/u.test(value) && parseCents(value, code, lang) === null;

  const change = (raw: string) => {
    setSwitchedTo(null);
    if (entry === 'register') {
      const next = nextAmountEntry(mode, value, raw, code, lang);
      setMode(next.mode);
      onValue(next.text);
      return;
    }
    onValue(typedText(entry, raw));
  };

  const refused = tooFine || unreadable;
  const notes = [switchedTo ? `${noteId}-switched` : '', tooFine ? `${noteId}-decimals` : '', unreadable ? `${noteId}-unreadable` : ''].filter(Boolean).join(' ');
  return (
    <div className={wrapClassName}>
      <div className="relative">
        <input
          {...rest}
          data-testid={testId}
          type={masked ? 'password' : 'text'}
          inputMode="decimal"
          value={value}
          placeholder={placeholder ?? amountPlaceholder(code, lang)}
          aria-label={named ? `${label} (${code})` : label}
          aria-invalid={invalid || refused}
          aria-describedby={notes || undefined}
          onFocus={(e) => {
            if (entry === 'register' && mode !== 'restart') setMode(focusEntryMode(value, code));
            onFocus?.(e);
          }}
          onChange={(e) => change(e.target.value)}
          className={`${className}${named ? ' pr-14' : ''}${refused && !invalid ? blockerRing(true) : ''}`}
        />
        {/* the field's own id stays a prefix of nothing else, so a query for its rows finds the field alone */}
        {named && (
          <span
            aria-hidden="true"
            data-testid={`currency-of-${testId}`}
            className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-[12px] text-ink-3"
          >
            {code}
          </span>
        )}
      </div>
      {switchedTo && (
        <output id={`${noteId}-switched`} data-testid={`switched-${testId}`} className="block px-1 pt-1 text-[12px] leading-snug text-ink-3">
          {t('form.amountNowIn', { currency: switchedTo })}
        </output>
      )}
      {tooFine && (
        <p id={`${noteId}-decimals`} data-testid={`decimals-${testId}`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
          {decimalsNote(t, code)}
        </p>
      )}
      {unreadable && (
        <p id={`${noteId}-unreadable`} data-testid={`unreadable-${testId}`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
          {t('form.amountUnreadable')}
        </p>
      )}
    </div>
  );
}
