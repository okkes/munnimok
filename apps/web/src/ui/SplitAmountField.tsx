import type { FocusEvent } from 'react';
import { AmountInput } from '@/ui/AmountInput';
import { DecimalInput } from '@/ui/DecimalInput';

const FACE = 'h-11 rounded-input border border-line bg-surface px-3 text-right text-[14px] text-ink outline-none';

/** what a part or a category takes of the whole: money, a little sum included, or a percentage */
export function SplitAmountField({
  testId,
  pct,
  currency,
  label,
  value,
  onValue,
  placeholder,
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
  onFocus?: (e: FocusEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
}>) {
  const shared = { value, onValue, placeholder, onFocus, onBlur };
  if (pct) return <DecimalInput {...shared} data-testid={testId} aria-label={`${label} (%)`} className={`${FACE} w-32 shrink-0`} />;
  return <AmountInput {...shared} testId={testId} entry="sum" currency={currency} label={label} wrapClassName="w-32 shrink-0" className={`${FACE} w-full`} />;
}
