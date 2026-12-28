import { LOCALES, useLang } from '@/i18n';
import { localDate } from '@/domain/periods';
import type { RateSource } from '@/domain/fx';
import { AmountInput } from '@/ui/AmountInput';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { amountPlaceholder } from '@/lib/money';

/** where a suggested figure came from, as the field says it */
export interface CounterEstimate {
  rate: string;
  on: string;
  source: RateSource;
}

/**
 * The other side of an amount, in that side's own currency. A figure a rate suggested says so with its rate, day and
 * source until the person types over it; with no rate the field stays empty and says it must be typed.
 */
export function CounterAmountField({
  testId,
  currency,
  value,
  onValue,
  estimate,
  noRate,
  invalid,
  blocker,
  hint,
  className = '',
}: Readonly<{
  testId: string;
  currency: string;
  value: string;
  onValue: (text: string) => void;
  estimate: CounterEstimate | null;
  noRate: boolean;
  invalid: boolean;
  /** what the screen says of an amount the field itself finds nothing wrong with (`amountSays`); '' for nothing */
  blocker: string;
  /** a short line beside the field, such as the most it can take */
  hint?: string;
  className?: string;
}>) {
  const { t, lang } = useLang();
  const day = (iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <div className={`flex flex-col gap-1 ${className}`.trim()} data-testid={`${testId}-field`}>
      <div className="flex items-center gap-2">
        <AmountInput
          testId={testId}
          entry="decimal"
          currency={currency}
          label={t('reimb.counterLabel')}
          value={value}
          onValue={onValue}
          invalid={invalid}
          placeholder={amountPlaceholder(currency, lang)}
          wrapClassName="w-32"
          className={`h-9 w-full rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none${blockerRing(invalid)}`}
        />
        {hint && <span className="text-[11px] text-ink-3">{hint}</span>}
      </div>
      <FormBlockerNote show={invalid} text={blocker} testId={`${testId}-blocker`} />
      {estimate && (
        <p className="text-[11px] leading-snug text-ink-3" data-testid={`${testId}-estimate`}>
          {t('reimb.estimateNote', {
            rate: estimate.rate,
            day: day(estimate.on),
            source: estimate.source === 'manual' ? t('reimb.sourceManual') : estimate.source,
          })}
        </p>
      )}
      {!estimate && noRate && (
        <p className="text-[11px] leading-snug text-ink-3" data-testid={`${testId}-norate`}>
          {t('reimb.noRateNote', { currency })}
        </p>
      )}
    </div>
  );
}
