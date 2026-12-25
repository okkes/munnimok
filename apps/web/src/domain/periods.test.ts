import { afterEach, describe, expect, it } from 'vitest';
import { localDate, periodMonthsLabel } from './periods';

describe('localDate', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('reads a yyyy-mm-dd as that calendar day', () => {
    const d = localDate('2026-03-05');
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 2, 5]);
  });

  it.each(['America/Los_Angeles', 'America/New_York', 'Europe/Amsterdam', 'Europe/Istanbul', 'Pacific/Auckland'])(
    'shows the day a payment is dated on, in %s too',
    (tz) => {
      process.env.TZ = tz;
      const shown = (iso: string) => localDate(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
      expect(shown('2026-12-22')).toBe('22 Dec 2026');
      // a month's and a year's first and last day stay in their own month and year
      expect(shown('2026-01-01')).toBe('1 Jan 2026');
      expect(shown('2026-12-31')).toBe('31 Dec 2026');
      expect(shown('2028-02-29')).toBe('29 Feb 2028');
    },
  );

  it('reads a full timestamp as the moment it is', () => {
    expect(localDate('2026-12-22T10:30:00Z').getTime()).toBe(Date.UTC(2026, 11, 22, 10, 30));
  });

  it('names a period by its own months west of Greenwich', () => {
    process.env.TZ = 'America/New_York';
    expect(periodMonthsLabel({ start: '2026-07-01', end: '2026-07-31' }, 'en-GB')).toBe('Jul');
  });
});
