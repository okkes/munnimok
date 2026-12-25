import { afterEach, describe, expect, it } from 'vitest';
import { freshnessKeys, uncoveredDateText } from './coverage';

describe('freshnessKeys', () => {
  it('says synced for an account a connection feeds', () => {
    expect(freshnessKeys({ source: 'connector' })).toEqual({ line: 'acct.lastSynced', label: 'acct.lastSyncedLabel' });
  });

  it('says imported for an account whose figures came from a file', () => {
    expect(freshnessKeys({ source: 'camt053' })).toEqual({ line: 'acct.lastImported', label: 'acct.lastImportedLabel' });
  });
});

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
