// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { todayKey } from './overBudget';

describe('todayKey: the day a "go past the pool" answer counts for', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('is the new day just after midnight in Amsterdam, while the UTC day is still yesterday', () => {
    process.env.TZ = 'Europe/Amsterdam';
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-09T23:30:00Z') });
    expect(todayKey()).toBe('2026-11-10');
  });

  it('is still the old year late on New Year\'s Eve in New York, while the UTC day is already the first', () => {
    process.env.TZ = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T03:30:00Z') });
    expect(todayKey()).toBe('2026-12-31');
  });
});
