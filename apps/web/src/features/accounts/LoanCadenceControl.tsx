import { useState, type ReactNode } from 'react';
import { useLang } from '@/i18n';
import type { AccountType, RecurringEvery } from '@/db/types';
import { everyUnitKey } from '@/features/recurring/everyUnit';
import { Chip } from '@/ui/primitives';

export interface LoanCadence {
  every: RecurringEvery;
  everyN: number;
}

export const isCustomCadence = (every: RecurringEvery | undefined, everyN: number | undefined): boolean =>
  every === 'week' || (everyN ?? 1) > 1;

export const parsedDueDay = (raw: string): number | undefined => {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 && n <= 31 ? n : undefined;
};

/** no anchor date: the payoff projection only needs payments-per-year */
export function LoanCadenceControl({
  value,
  custom,
  onChange,
  offersFlexible = false,
  flexible = false,
  onFlexible,
  amount,
  dueDay,
  onDueDay,
  testIdPrefix,
}: Readonly<{
  value: LoanCadence;
  custom: boolean;
  onChange: (next: LoanCadence, custom: boolean) => void;
  /** #683: "paid back whenever" is one of the rhythms; not offered where a minimum is due by nature */
  offersFlexible?: boolean;
  flexible?: boolean;
  onFlexible?: (next: boolean) => void;
  /** the amount field sits under the rhythm: choosing "Flexible" then takes nothing away above the finger */
  amount: ReactNode;
  /** #377: the due day is asked AFTER the rhythm, like the recurring form — weekly plans have none */
  dueDay: string;
  onDueDay: (raw: string) => void;
  testIdPrefix: string;
}>) {
  const { t } = useLang();
  // only what is being typed: a number that arrives for the stored rhythm shows by itself
  const [typed, setTyped] = useState<string | null>(null);
  const nText = typed ?? String(value.everyN);
  const whenever = offersFlexible && flexible;
  const pick = (next: LoanCadence, isCustom: boolean) => {
    if (whenever) onFlexible?.(false);
    onChange(next, isCustom);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="text-[12px] text-ink-3">{t('debts.rhythm')}</div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip
          testId={`${testIdPrefix}-every-month`}
          selected={!whenever && !custom && value.every === 'month'}
          onClick={() => pick({ every: 'month', everyN: 1 }, false)}
        >
          {t('recurring.everyMonth')}
        </Chip>
        <Chip
          testId={`${testIdPrefix}-every-year`}
          selected={!whenever && !custom && value.every === 'year'}
          onClick={() => pick({ every: 'year', everyN: 1 }, false)}
        >
          {t('recurring.everyYear')}
        </Chip>
        <Chip testId={`${testIdPrefix}-every-custom`} selected={!whenever && custom} onClick={() => pick(value, true)}>
          {t('recurring.everyCustom')}
        </Chip>
        {offersFlexible && (
          <Chip testId={`${testIdPrefix}-every-flexible`} selected={whenever} onClick={() => onFlexible?.(true)}>
            {t('debts.everyFlexible')}
          </Chip>
        )}
      </div>
      {whenever ? (
        <p data-testid={`${testIdPrefix}-flexible-note`} className="px-1 text-[12px] leading-snug text-ink-3">
          {t('debts.noFixedPaymentOption')}
        </p>
      ) : (
        <>
          {custom && (
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              {t('recurring.everyLabel')}
              <input
                data-testid={`${testIdPrefix}-everyn`}
                type="number"
                inputMode="numeric"
                min={1}
                max={99}
                value={nText}
                onChange={(e) => setTyped(e.target.value)}
                onBlur={() => {
                  if (typed === null) return;
                  const clamped = Math.min(99, Math.max(1, Math.round(Number(nText)) || 1));
                  setTyped(null);
                  onChange({ ...value, everyN: clamped }, true);
                }}
                className="h-10 w-16 rounded-input border border-line bg-surface px-3 text-center text-[14px] text-ink outline-none"
              />
              <select
                data-testid={`${testIdPrefix}-every-unit`}
                value={value.every}
                onChange={(e) => onChange({ ...value, every: e.target.value as RecurringEvery }, true)}
                className="h-10 rounded-input border border-line bg-surface px-2 text-[13px] text-ink"
              >
                <option value="week">{t(everyUnitKey('week', nText))}</option>
                <option value="month">{t(everyUnitKey('month', nText))}</option>
                <option value="year">{t(everyUnitKey('year', nText))}</option>
              </select>
            </label>
          )}
          {amount}
          {value.every !== 'week' && (
            <label className="flex items-center gap-3 text-[13px] text-ink-2">
              {t('recurring.dueDay')}
              <input
                data-testid={`${testIdPrefix}-payday`}
                type="number"
                inputMode="numeric"
                min={1}
                max={31}
                value={dueDay}
                onChange={(e) => onDueDay(e.target.value)}
                placeholder="—"
                className="h-10 w-20 rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none placeholder:text-ink-3"
              />
            </label>
          )}
        </>
      )}
    </div>
  );
}

/** #683: a card has a minimum by nature; a loan or mortgage may be paid back whenever */
export const offersNoPlan = (type: AccountType | null | undefined): boolean => type === 'loan' || type === 'mortgage';
