import { useEffect, useId, useRef } from 'react';
import type { InputHTMLAttributes } from 'react';
import { useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { statesNoCurrency } from '@/domain/currency';
import { amountPlaceholder } from '@/lib/money';
import { UNIT_PRICE_DECIMALS, fmtUnitPrice, readUnitPrice, unitPriceToInput } from '@/lib/unitPrice';
import type { TypedUnitPrice } from '@/lib/unitPrice';
import { TwoWays } from '@/ui/AmountInput';
import type { TwoWaysChoice } from '@/ui/AmountInput';
import { DecimalInput } from '@/ui/DecimalInput';
import { blockerRing } from '@/ui/FormBlockerNote';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'inputMode' | 'value' | 'onChange' | 'step' | 'min' | 'max' | 'aria-label' | 'aria-invalid' | 'aria-describedby'> & {
  value: string;
  onValue: (text: string) => void;
  currency: string;
  label: string;
  testId: string;
  /** a save was tried and this price stopped it */
  invalid?: boolean;
  wrapClassName?: string;
};

const priceWays = (open: TypedUnitPrice['open'], currency: string, lang: Lang): TwoWaysChoice[] =>
  open
    ? (['fraction', 'grouped'] as const).map((way) => ({ way, label: fmtUnitPrice({ text: open[way], currency }, lang), text: unitPriceToInput(open[way], currency, lang) }))
    : [];

/**
 * The field a price per piece is typed in: like an amount's (`AmountInput`), but with the decimals the price is quoted
 * with instead of the ones its currency has.
 */
export function UnitPriceInput({ value, onValue, currency, label, testId, invalid = false, wrapClassName = '', className = '', placeholder, onBlur, ...rest }: Readonly<Props>) {
  const { t, lang } = useLang();
  const code = currency.trim().toUpperCase();
  const named = !statesNoCurrency(code);
  const noteId = useId();
  const typed = useRef(false);
  const { price, problem, open } = readUnitPrice(value, code, lang);
  const refused = problem === 'tooFine' || problem === 'twoWays' || (problem === 'unreadable' && (invalid || /\d/u.test(value)));
  const refusal = useRef<HTMLDivElement>(null);
  const stoppedSave = invalid && refused;
  // the save that was refused brings what refused it into view, as an amount does
  useEffect(() => {
    if (stoppedSave) refusal.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [stoppedSave]);
  const says = problem === 'tooFine' ? t('form.priceMaxDecimals', { n: UNIT_PRICE_DECIMALS }) : t('form.amountUnreadable');
  return (
    <div className={wrapClassName}>
      <div className="relative">
        <DecimalInput
          {...rest}
          data-testid={testId}
          value={value}
          onValue={(next) => {
            typed.current = true;
            onValue(next);
          }}
          placeholder={placeholder ?? amountPlaceholder(code, lang)}
          aria-label={named ? `${label} (${code})` : label}
          aria-invalid={invalid || refused}
          aria-describedby={refused ? noteId : undefined}
          onBlur={(e) => {
            if (typed.current && price !== null) onValue(unitPriceToInput(price, code, lang));
            typed.current = false;
            onBlur?.(e);
          }}
          className={`${className}${named ? ' pr-14' : ''}${refused && !invalid ? blockerRing(true) : ''}`}
        />
        {named && (
          <span aria-hidden="true" data-testid={`currency-of-${testId}`} className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-[12px] text-ink-3">
            {code}
          </span>
        )}
      </div>
      <div ref={refusal}>
        {refused && problem !== 'twoWays' && (
          <p id={noteId} data-testid={`${problem === 'tooFine' ? 'decimals' : 'unreadable'}-${testId}`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
            {says}
          </p>
        )}
        {open && <TwoWays id={noteId} choices={priceWays(open, code, lang)} testId={testId} onPick={onValue} />}
      </div>
    </div>
  );
}
