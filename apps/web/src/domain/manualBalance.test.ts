import { describe, expect, it } from 'vitest';
import { manualBalanceCents, openingToKeep } from './manualBalance';
import type { BalanceRow, ManualOpening } from './manualBalance';

const wallet: ManualOpening = { id: 'wallet', openingCents: 10_000, openingDate: '2026-06-10' };

let seq = 0;
const row = (partial: Partial<BalanceRow>): BalanceRow => ({
  id: `r${++seq}`,
  accountId: 'wallet',
  date: '2026-06-12',
  amountCents: -1_000,
  deleted: 0,
  ...partial,
});

describe('manualBalanceCents', () => {
  it('is the opening balance while the account holds no rows', () => {
    expect(manualBalanceCents(wallet, [])).toBe(10_000);
  });

  it('adds every own row from the opening date on, that day included', () => {
    const rows = [row({ date: '2026-06-10', amountCents: -2_000 }), row({ date: '2026-07-01', amountCents: 500 })];
    expect(manualBalanceCents(wallet, rows)).toBe(8_500);
  });

  it('leaves out a row dated before the opening date: the opening balance holds it already', () => {
    const rows = [row({ date: '2026-06-09', amountCents: -2_000 }), row({ date: '2026-06-11', amountCents: -300 })];
    expect(manualBalanceCents(wallet, rows)).toBe(9_700);
  });

  it('adds every own row when the opening carries no date', () => {
    const rows = [row({ date: '2001-01-01', amountCents: -2_000 }), row({ date: '2026-06-11', amountCents: -300 })];
    expect(manualBalanceCents({ ...wallet, openingDate: undefined }, rows)).toBe(7_700);
  });

  it('leaves out a deleted row and one another row took the place of', () => {
    const rows = [row({ deleted: 1, amountCents: -2_000 }), row({ replacedBy: 'other', amountCents: -400 }), row({ amountCents: -100 })];
    expect(manualBalanceCents(wallet, rows)).toBe(9_900);
  });

  it('counts a transfer between own accounts once, by the leg on this account and never by the payment that names it', () => {
    const payment = row({ id: 'pay', accountId: 'checking', amountCents: -5_000, linkedAccountId: 'wallet', transferPeerId: 'leg' });
    const leg = row({ id: 'leg', accountId: 'wallet', amountCents: 5_000, linkedAccountId: 'checking', transferPeerId: 'pay' });
    expect(manualBalanceCents(wallet, [payment, leg])).toBe(15_000);
  });

  it('counts a split row by its whole amount once, and the leg one of its parts minted by that leg', () => {
    const split = row({ amountCents: -3_000, splits: [{ catId: 'food', amountCents: 2_000 }, { catId: 'home', amountCents: 1_000 }] });
    const partLeg = row({ id: 'part-leg', amountCents: 1_000, transferPeerId: 'source:1' });
    expect(manualBalanceCents(wallet, [split, partLeg])).toBe(8_000);
  });

  it('counts an adjustment row like any other row', () => {
    expect(manualBalanceCents(wallet, [row({ amountCents: 2_500, adjustment: 1 })])).toBe(12_500);
  });
});

describe('openingToKeep', () => {
  it('finds the opening that, with the counted rows, gives the stored balance', () => {
    const rows = [
      row({ date: '2026-06-09', amountCents: -2_000 }),
      row({ date: '2026-06-11', amountCents: -300 }),
      row({ deleted: 1, amountCents: -9_999 }),
      row({ accountId: 'checking', amountCents: 4_000 }),
    ];
    const opening = openingToKeep({ id: 'wallet', openingDate: '2026-06-10' }, rows, 12_345);
    expect(opening).toBe(12_645);
    expect(manualBalanceCents({ id: 'wallet', openingDate: '2026-06-10', openingCents: opening }, rows)).toBe(12_345);
  });

  it('reads a missing stored balance as zero', () => {
    expect(openingToKeep({ id: 'wallet' }, [row({ amountCents: -300 })], undefined)).toBe(300);
  });
});
