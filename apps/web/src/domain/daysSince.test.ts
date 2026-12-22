import { describe, expect, it } from 'vitest';
import { daysSince } from './daysSince';

describe('daysSince', () => {
  const now = Date.UTC(2026, 11, 15, 12);

  it('counts whole days from a date to now', () => {
    expect(daysSince('2026-12-01', now)).toBe(14);
    expect(daysSince('2026-12-15', now)).toBe(0);
  });

  it('reads an absent date as no days at all', () => {
    expect(daysSince(undefined, now)).toBe(0);
    expect(daysSince(null, now)).toBe(0);
  });
});
