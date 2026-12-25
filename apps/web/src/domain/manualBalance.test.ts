import { describe, expect, it } from 'vitest';
import { manualBalanceAt, manualBalanceCents, newestCorrectionDay, openingMove, openingToKeep, shownBalanceCents } from './manualBalance';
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

describe.each([
  ['JPY', 'EUR'],
  ['EUR', 'JPY'],
  ['KWD', 'EUR'],
])('a %s account holding a row in %s', (currency, other) => {
  const account: ManualOpening = { ...wallet, currency };
  const rows = [row({ amountCents: -1_000, currency }), row({ amountCents: -500, currency: other }), row({ amountCents: -200 })];

  it('adds its own currency’s rows and rows without one, never the other currency’s', () => {
    expect(manualBalanceCents(account, rows)).toBe(10_000 - 1_000 - 200);
    expect(manualBalanceAt(account, rows, '2026-06-30')).toBe(10_000 - 1_000 - 200);
    expect(shownBalanceCents({ id: 'wallet', source: 'manual', currency, balanceCents: 0, openingCents: 10_000, openingDate: '2026-06-10' }, rows)).toBe(8_800);
  });

  it('an opening found for it adds up to the balance with the same rows', () => {
    const opening = openingToKeep(account, rows, 5_000);
    expect(manualBalanceCents({ ...account, openingCents: opening }, rows)).toBe(5_000);
  });

  it('the move to an opening counts every row, as the server’s does', () => {
    const move = openingMove({ id: 'wallet', balanceCents: 5_000, balanceAsOf: '2026-06-10' }, false, rows);
    expect(move.fields.openingCents).toBe(5_000 + 1_000 + 500 + 200);
  });
});

describe('an account without a currency', () => {
  it('adds every row, whatever currency it is in', () => {
    expect(manualBalanceCents(wallet, [row({ amountCents: -1_000, currency: 'EUR' }), row({ amountCents: -500, currency: 'JPY' })])).toBe(8_500);
  });

  it('"XXX", a bank\'s code for no currency, is no currency either: the account adds every row and a row marked so joins any account', () => {
    expect(manualBalanceCents({ ...wallet, currency: 'XXX' }, [row({ amountCents: -1_000, currency: 'EUR' }), row({ amountCents: -500, currency: 'USD' })])).toBe(8_500);
    expect(manualBalanceCents({ ...wallet, currency: 'EUR' }, [row({ amountCents: -1_000, currency: 'XXX' }), row({ amountCents: -500, currency: 'USD' })])).toBe(9_000);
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

  it('knows what the account held at the end of a day, and the day of the newest stated balance', () => {
    const account = { id: 'acct', openingCents: 10_000, openingDate: '2026-06-01' };
    const row = (date: string, amountCents: number, more: object = {}) => ({ id: date, accountId: 'acct', date, amountCents, deleted: 0 as const, ...more });
    const rows = [row('2026-05-20', -900), row('2026-06-03', -500, { adjustment: 1 as const }), row('2026-06-10', 2_000), row('2026-06-12', 700, { adjustment: 1 as const, deleted: 1 as const })];
    expect(manualBalanceAt(account, rows, '2026-06-09')).toBe(9_500);
    expect(manualBalanceAt(account, rows, '2026-06-10')).toBe(11_500);
    expect(newestCorrectionDay(account, rows)).toBe('2026-06-03');
    expect(newestCorrectionDay(account, [row('2026-05-20', -900, { adjustment: 1 as const })])).toBeUndefined();
  });

  it('reads a missing stored balance as zero', () => {
    expect(openingToKeep({ id: 'wallet' }, [row({ amountCents: -300 })], undefined)).toBe(300);
  });
});

// the server's ManualOpeningFoldTests read the same fixture and expect the same numbers
describe('openingMove', () => {
  const stamp = '0001781000000000-0000-fixture';
  const loan = { id: 'acct-fixture-loan', balanceCents: -1_000_000, balanceAsOf: '2026-06-01', fieldVersions: { balanceCents: stamp } };
  const fixture: BalanceRow[] = [
    { id: 'r1', accountId: loan.id, date: '2026-05-15', amountCents: 50_000, deleted: 0 },
    { id: 'r2', accountId: loan.id, date: '2026-06-01', amountCents: 20_000, deleted: 0 },
    { id: 'r3', accountId: loan.id, date: '2026-06-02', amountCents: 30_000, deleted: 0 },
    { id: 'r4', accountId: loan.id, date: '2026-07-01', amountCents: -5_000, deleted: 1 },
    { id: 'r5', accountId: loan.id, date: '2026-07-02', amountCents: 10_000, deleted: 0, replacedBy: 'r6' },
    { id: 'r6', accountId: loan.id, date: '2026-07-02', amountCents: 12_000, deleted: 0 },
    { id: 'r7', accountId: loan.id, date: '2026-05-01', amountCents: 7_000, deleted: 0, loanCounted: 1 },
    { id: 'r8', accountId: 'other', date: '2026-07-01', amountCents: 99_999, deleted: 0 },
  ];

  it('gives a loan the day after its known date and the opening that keeps its balance, under the pinned id and stamp', () => {
    const move = openingMove(loan, true, fixture);
    expect(move).toEqual({
      opId: '2245cc50-7c99-544d-baac-a52213d47fd9',
      hlc: `${stamp}~254dc303`,
      fields: { openingCents: -1_049_000, openingDate: '2026-06-02' },
    });
    expect(manualBalanceCents({ id: loan.id, ...move.fields }, fixture)).toBe(-1_000_000);
  });

  it('gives an asset its known date itself, and an account without one no date at all', () => {
    expect(openingMove(loan, false, fixture).fields).toEqual({ openingCents: -1_000_000 - 69_000, openingDate: '2026-06-01' });
    expect(openingMove({ ...loan, balanceAsOf: undefined }, false, fixture).fields).toEqual({ openingCents: -1_000_000 - 119_000 });
  });

  it('stands behind a balance a derived write stamped, and behind nothing at all, inside the server\'s room for a stamp', () => {
    const clock = `0mxa00000-0000-${'d'.repeat(36)}`;
    const derived = openingMove({ ...loan, fieldVersions: { balanceCents: `${clock}~abc1234` } }, true, fixture);
    expect(derived.hlc).toBe(`${clock}~~254dc303`);
    // carried six times over: the digest gives way, the stamp still fits
    const deep = openingMove({ ...loan, fieldVersions: { balanceCents: `${clock}~~~~~~abc1234` } }, true, fixture);
    expect(deep.hlc).toBe(`${clock}~~~~~~~254dc3`);
    expect(deep.hlc).toHaveLength(64);
    expect(openingMove({ ...loan, fieldVersions: {} }, true, fixture).hlc).toBe('000000000-0000-derived~254dc303');
  });

  it('leaves a row in another currency out of the opening, as the balance leaves it out: the same id, stamp and opening', () => {
    const euro = { ...loan, currency: 'EUR' };
    const rows: BalanceRow[] = [...fixture.map((row) => ({ ...row, currency: 'EUR' })), { id: 'r9', accountId: loan.id, date: '2026-07-03', amountCents: 4_000, currency: 'USD', deleted: 0 }];
    const move = openingMove(euro, true, rows);
    expect(move).toEqual(openingMove(loan, true, fixture));
    expect(manualBalanceCents({ id: loan.id, currency: 'EUR', ...move.fields }, rows)).toBe(-1_000_000);
  });

  it('writes under another id and stamp when the writer holds other rows, so the copies settle on one', () => {
    const fewer = openingMove(loan, true, fixture.filter((r) => r.id !== 'r6'));
    const all = openingMove(loan, true, fixture);
    expect(fewer.opId).not.toBe(all.opId);
    expect(fewer.hlc).not.toBe(all.hlc);
    expect(fewer.hlc.startsWith(`${stamp}~`)).toBe(true);
  });
});
