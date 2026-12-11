import { useState } from 'react';
import type { ReactNode } from 'react';
import { LOCALES, useLang } from '@/i18n';
import { Icon } from './Icon';

const MONTH = /^(\d{4})-(\d{2})$/;
/** as far ahead as a payoff plan looks */
const YEARS_AHEAD = 50;
const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));

interface Parts {
  month: string;
  year: string;
}

const partsOf = (value: string): Parts => {
  const found = MONTH.exec(value);
  return found ? { year: found[1], month: found[2] } : { year: '', month: '' };
};

function Pick({ testId, label, value, onChange, children }: Readonly<{ testId: string; label: string; value: string; onChange: (value: string) => void; children: ReactNode }>) {
  return (
    <span className="relative block min-w-0">
      <select
        data-testid={testId}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`h-12 w-full min-w-0 appearance-none rounded-input border border-line bg-surface pr-9 pl-4 text-[14px] outline-none ${value ? 'text-ink' : 'text-ink-4'}`}
      >
        {children}
      </select>
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-ink-3">
        <Icon name="chevron-down" size={18} />
      </span>
    </span>
  );
}

/**
 * A month to pick, as `yyyy-mm` ('' while none is picked). The browser's own month input is a plain text box in
 * desktop Safari and desktop Firefox, so the month and the year are two lists, which every browser has (#513).
 */
export function MonthField({ value, min, label, onPick, testId }: Readonly<{ value: string; min: string; label: string; onPick: (month: string) => void; testId: string }>) {
  const { t, lang } = useLang();
  const [seen, setSeen] = useState(value);
  const [parts, setParts] = useState(() => partsOf(value));
  // a value from outside (cleared by an amount set by hand) replaces what the lists hold; a half-made pick of the person's own stays
  if (value !== seen) {
    setSeen(value);
    setParts(partsOf(value));
  }
  const first = partsOf(min);
  const firstYear = Number(first.year);
  const change = (next: Parts) => {
    const picked = next.month && next.year ? `${next.year}-${next.month}` : '';
    setParts(next);
    setSeen(picked);
    if (picked !== value) onPick(picked);
  };
  return (
    <fieldset data-testid={testId} className="m-0 mt-1 min-w-0 border-0 p-0">
      <legend className="sr-only">{label}</legend>
      {/* the grid sits inside: a fieldset is not a grid container in every engine */}
      <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-2">
        <Pick testId={`${testId}-month`} label={t('common.month')} value={parts.month} onChange={(month) => change({ ...parts, month })}>
          <option value="">{t('common.month')}</option>
          {MONTHS.map((month, i) => (
            <option key={month} value={month} disabled={parts.year === first.year && month < first.month} className="text-ink">
              {new Date(2026, i, 1).toLocaleDateString(LOCALES[lang], { month: 'long' })}
            </option>
          ))}
        </Pick>
        <Pick testId={`${testId}-year`} label={t('common.year')} value={parts.year} onChange={(year) => change({ ...parts, year })}>
          <option value="">{t('common.year')}</option>
          {Array.from({ length: YEARS_AHEAD + 1 }, (_, i) => String(firstYear + i)).map((year) => (
            <option key={year} value={year} className="text-ink">
              {year}
            </option>
          ))}
        </Pick>
      </div>
    </fieldset>
  );
}
