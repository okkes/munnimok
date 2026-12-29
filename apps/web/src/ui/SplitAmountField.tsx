import type { FocusEvent } from 'react';
import { AmountInput } from '@/ui/AmountInput';
import { DecimalInput } from '@/ui/DecimalInput';
import { statesNoCurrency } from '@/domain/currency';
import type { TFunc } from '@/i18n';

const FACE = 'h-11 rounded-input border border-line bg-surface px-3 text-right text-[14px] text-ink outline-none';

/** the choice beside "Percentages (%)" names the payment's currency, so the fields under it need not repeat it */
export const amountsChoice = (t: TFunc, currency: string): string =>
  statesNoCurrency(currency) ? t('split.modeAmountBare') : t('split.modeAmount', { currency: currency.trim().toUpperCase() });

/** what a part or a category takes of the whole: money, a little sum included, or a percentage */
export function SplitAmountField({
  testId,
  pct,
  currency,
  label,
  value,
  onValue,
  placeholder,
  showCode,
  onFocus,
  onBlur,
}: Readonly<{
  testId: string;
  pct: boolean;
  currency: string;
  label: string;
  value: string;
  onValue: (text: string) => void;
  placeholder?: string;
  /** false where the sheet's own choice of amounts names the currency */
  showCode?: boolean;
  onFocus?: (e: FocusEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
}>) {
  const shared = { value, onValue, placeholder, onFocus, onBlur };
  if (pct) return <DecimalInput {...shared} data-testid={testId} aria-label={`${label} (%)`} className={`${FACE} w-32 shrink-0`} />;
  return <AmountInput {...shared} testId={testId} entry="sum" currency={currency} label={label} showCode={showCode} wrapClassName="w-32 shrink-0" className={`${FACE} w-full`} />;
}
