import { describe, expect, it } from 'vitest';
import { COUNTRIES } from './countries';

describe('countries data integrity', () => {
  it('codes are unique two-letter uppercase', () => {
    expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(COUNTRIES.length);
    for (const c of COUNTRIES) expect(c.code).toMatch(/^[A-Z]{2}$/);
  });

  it('every country has all three display names', () => {
    for (const c of COUNTRIES) {
      expect(c.en, c.code).toBeTruthy();
      expect(c.nl, c.code).toBeTruthy();
      expect(c.tr, c.code).toBeTruthy();
    }
  });
});
