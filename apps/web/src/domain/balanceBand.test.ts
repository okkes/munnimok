import { describe, expect, it } from 'vitest';
import { pickedFields, tickedFields } from '@/test/ticks';
import { BAND_ACCOUNTS_SET, bandEditable, bandEligible, bandIncludes, bandModeOf } from './balanceBand';
import type { AccountRow } from '@/db/types';
import { SPEND_ACCOUNTS_SET } from './safeToSpend';

const acct = (id: string, type: AccountRow['type']) => ({ id, type, deleted: 0 as const });

describe('balance band modes', () => {
  it('defaults to net worth (the pre-config behavior)', () => {
    expect(bandModeOf(undefined)).toBe('networth');
    expect(bandModeOf({})).toBe('networth');
    expect(bandModeOf({ balanceBandMode: 'cash' })).toBe('cash');
  });

  it('#142: the premade modes are fixed formulas', () => {
    expect(bandIncludes('cash', acct('a', 'checking'), {})).toBe(true);
    expect(bandIncludes('cash', acct('a', 'loan'), {})).toBe(false);
    expect(bandIncludes('networth', acct('l', 'loan'), {})).toBe(true);
  });

  it('#541: safe to spend highlights the accounts it sums — checking and cash, or the space’s own pick', () => {
    expect(bandIncludes('spendable', acct('a', 'checking'), {})).toBe(true);
    expect(bandIncludes('spendable', acct('s', 'savings'), {})).toBe(false);
    expect(bandIncludes('spendable', acct('s', 'savings'), pickedFields(SPEND_ACCOUNTS_SET, ['s']))).toBe(true);
    expect(bandIncludes('spendable', acct('a', 'checking'), pickedFields(SPEND_ACCOUNTS_SET, ['s']))).toBe(false);
    expect(bandEligible('spendable', acct('l', 'loan'))).toBe(false);
  });

  it('#142: only Picked accounts is editable, and it reads its explicit include list', () => {
    expect(bandEditable('networth')).toBe(false);
    expect(bandEditable('cash')).toBe(false);
    expect(bandEditable('spendable')).toBe(false);
    expect(bandEditable('custom')).toBe(true);
    expect(bandIncludes('custom', acct('a', 'checking'), {})).toBe(false);
    expect(bandIncludes('custom', acct('a', 'checking'), tickedFields(BAND_ACCOUNTS_SET, ['a']))).toBe(true);
  });
});
