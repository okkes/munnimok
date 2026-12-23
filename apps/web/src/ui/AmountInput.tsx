import { useId, useState } from 'react';
import type { InputHTMLAttributes } from 'react';
import { useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import { minorUnits } from '@/domain/currency';
import { focusEntryMode, modeAfterSwitch, nextAmountEntry } from '@/lib/amountRegister';
import type { AmountEntryMode } from '@/lib/amountRegister';
import { finerThanCurrency } from '@/lib/money';
import { decimalText } from '@/ui/DecimalInput';

/** register: digits fill the minor units from the right; decimal: a plain amount; sum: a little sum the screen works out */
export type AmountInputEntry = 'register' | 'decimal' | 'sum';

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
  /** layout of the whole field (width, margin); className styles the input itself */
  wrapClassName?: string;
};

const sumText = (raw: string): string => raw.replaceAll(/[^\d.,+\-*/() ]/gu, '');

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
  wrapClassName = '',
  className = '',
  onFocus,
  ...rest
}: Readonly<Props>) {
  const { t } = useLang();
  const code = currency.trim().toUpperCase();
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
  const tooFine = finerThanCurrency(value, code);

  const change = (raw: string) => {
    setSwitchedTo(null);
    if (entry === 'register') {
      const next = nextAmountEntry(mode, value, raw, code);
      setMode(next.mode);
      onValue(next.text);
      return;
    }
    onValue(entry === 'sum' ? sumText(raw) : decimalText(raw));
  };

  const notes = [switchedTo ? `${noteId}-switched` : '', tooFine ? `${noteId}-decimals` : ''].filter(Boolean).join(' ');
  return (
    <div className={wrapClassName}>
      <div className="relative">
        <input
          {...rest}
          data-testid={testId}
          type="text"
          inputMode="decimal"
          value={value}
          aria-label={`${label} (${code})`}
          aria-invalid={invalid || tooFine}
          aria-describedby={notes || undefined}
          onFocus={(e) => {
            if (entry === 'register' && mode !== 'restart') setMode(focusEntryMode(value, code));
            onFocus?.(e);
          }}
          onChange={(e) => change(e.target.value)}
          className={`${className} pr-14`}
        />
        <span
          aria-hidden="true"
          data-testid={`${testId}-currency`}
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-[12px] text-ink-3"
        >
          {code}
        </span>
      </div>
      {switchedTo && (
        <p id={`${noteId}-switched`} role="status" data-testid={`${testId}-switched`} className="px-1 pt-1 text-[12px] leading-snug text-ink-3">
          {t('form.amountNowIn', { currency: switchedTo })}
        </p>
      )}
      {tooFine && (
        <p id={`${noteId}-decimals`} data-testid={`${testId}-decimals`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
          {decimalsNote(t, code)}
        </p>
      )}
    </div>
  );
}
