import { afterEach, describe, expect, it } from 'vitest';
import { uncoveredDateText } from './coverage';

describe('uncoveredDateText', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it.each(['America/Los_Angeles', 'Europe/Amsterdam', 'Pacific/Auckland'])('names the day the history starts on, in %s too', (tz) => {
    process.env.TZ = tz;
    expect(uncoveredDateText('2026-03-01', 'en')).toBe('1 Mar 2026');
    expect(uncoveredDateText('2026-12-31', 'en')).toBe('31 Dec 2026');
  });

  it('shows a dash where no day is known', () => {
    expect(uncoveredDateText('', 'en')).toBe('—');
  });
});
