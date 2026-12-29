import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, InputHTMLAttributes } from 'react';
import { useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import { minorUnits, statesNoCurrency } from '@/domain/currency';
import { leaveAmount, typeAmount } from '@/lib/amountTyping';
import type { AmountEntry } from '@/lib/amountTyping';
import { amountProblem } from '@/lib/amountProblem';
import { amountPlaceholder } from '@/lib/money';
import { blockerRing } from '@/ui/FormBlockerNote';

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'inputMode' | 'value' | 'onChange' | 'step' | 'min' | 'max' | 'aria-label' | 'aria-invalid' | 'aria-describedby'
> & {
  value: string;
  onValue: (text: string) => void;
  currency: string;
  entry: AmountEntry;
  /** the field's name: the currency code is part of it, so a screen reader hears both */
  label: string;
  testId: string;
  /** a save was tried and this amount stopped it: what is wrong stands under the field, or is the form's to say (`amountSays`) */
  invalid?: boolean;
  /** hidden like a password while the person hides their amounts */
  masked?: boolean;
  /** false where the screen shows the currency in its own way; the field's accessible name keeps it */
  showCode?: boolean;
  /** layout of the whole field (width, margin); className styles the input itself */
  wrapClassName?: string;
};

/** a refused key puts the old text back, which sends the caret to the end: it goes back to where the key was typed */
function keepCaret(field: HTMLInputElement): void {
  const fromEnd = field.value.length - (field.selectionStart ?? field.value.length);
  queueMicrotask(() => {
    const at = Math.max(0, field.value.length - fromEnd);
    if (document.activeElement === field) field.setSelectionRange(at, at);
  });
}

const decimalsNote = (t: TFunc, code: string): string => {
  const decimals = minorUnits(code);
  return decimals === 0 ? t('form.amountNoDecimals', { currency: code }) : t('form.amountMaxDecimals', { currency: code, n: decimals });
};

/**
 * The one field a money amount is typed in, the same way everywhere (`lib/amountTyping`). A currency that changes under a typed amount keeps the text as typed and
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
  showCode = true,
  wrapClassName = '',
  className = '',
  placeholder,
  onBlur,
  ...rest
}: Readonly<Props>) {
  const { t, lang } = useLang();
  const code = currency.trim().toUpperCase();
  // the bank's word for "no currency" is nothing a person reads: such an amount stands without a code
  const named = !statesNoCurrency(code);
  const codeShown = named && showCode;
  const noteId = useId();
  const [shown, setShown] = useState(code);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  // what the person typed is put in the language's form as they leave the field; a text they only looked at stays
  const typed = useRef(false);
  // adjusted while rendering, so the note comes with the very render that shows the new code
  if (shown !== code) {
    setShown(code);
    setSwitchedTo(value === '' ? null : code);
  }
  const problem = amountProblem(value, { currency: code, lang, entry, allows: () => true });
  const tooFine = problem === 'tooFine';
  // said while typing only of digits that make no number: a sum, a sign or a lone mark may still become one
  const unreadable = problem === 'unreadable' && (invalid || (entry === 'decimal' && /\d/u.test(value)));

  const change = (e: ChangeEvent<HTMLInputElement>) => {
    setSwitchedTo(null);
    const next = typeAmount(entry, value, e.target.value, code, lang);
    if (next !== e.target.value) keepCaret(e.target);
    if (next === value) return;
    typed.current = true;
    onValue(next);
  };
  const leave = () => {
    if (!typed.current) return;
    typed.current = false;
    const next = leaveAmount(entry, value, code, lang);
    if (next !== value) onValue(next);
  };

  const refused = tooFine || unreadable;
  const refusal = useRef<HTMLParagraphElement>(null);
  const stoppedSave = invalid && refused;
  // #195: the save that was refused brings what refused it into view
  useEffect(() => {
    if (stoppedSave) refusal.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [stoppedSave]);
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
          onChange={change}
          onBlur={(e) => {
            leave();
            onBlur?.(e);
          }}
          className={`${className}${codeShown ? ' pr-14' : ''}${refused && !invalid ? blockerRing(true) : ''}`}
        />
        {/* the field's own id stays a prefix of nothing else, so a query for its rows finds the field alone */}
        {codeShown && (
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
        <p ref={refusal} id={`${noteId}-decimals`} data-testid={`decimals-${testId}`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
          {decimalsNote(t, code)}
        </p>
      )}
      {unreadable && (
        <p ref={refusal} id={`${noteId}-unreadable`} data-testid={`unreadable-${testId}`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
          {t('form.amountUnreadable')}
        </p>
      )}
    </div>
  );
}
