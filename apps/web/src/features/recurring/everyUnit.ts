import type { RecurringEvery } from '@/db/types';
import type { TranslationKey } from '@/i18n';

const UNIT_KEYS: Readonly<Record<RecurringEvery, readonly [TranslationKey, TranslationKey]>> = {
  week: ['recurring.unitWeek', 'recurring.unitWeeks'],
  month: ['recurring.unitMonth', 'recurring.unitMonths'],
  year: ['recurring.unitYear', 'recurring.unitYears'],
};

/** the unit as it reads behind the count typed before it: "every 1 month", "every 2 months" */
export const everyUnitKey = (unit: RecurringEvery, typedCount: string): TranslationKey => UNIT_KEYS[unit][Number(typedCount) === 1 ? 0 : 1];
