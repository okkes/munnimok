import { describe, expect, it } from 'vitest';
import { isImportedRow, isLinkedRow, reconcilePlan } from './reconcile';
import type { TransactionRow } from '@/db/types';

let n = 0;
const row = (over: Partial<TransactionRow>): TransactionRow =>
  ({
    id: `t${++n}`,
    spaceId: 'feed',
    accountId: 'a1',
    date: '2026-06-01',
    amountCents: -1000,
    currency: 'EUR',
    merchant: 'SHOP',
    txType: 'expense',
    needsReview: 0,
    deleted: 0,
    ...over,
  }) as TransactionRow;

describe('reconcilePlan (linked is the truth, in-between dates only)', () => {
  it('classifies provenance by reference shape', () => {
    expect(isImportedRow(row({ importRef: 'ing:2026:abc:1' }))).toBe(true);
    expect(isImportedRow(row({ importRef: 'paypal:TX1' }))).toBe(true);
    expect(isLinkedRow(row({ importRef: 'BANKREF123' }))).toBe(true);
    expect(isLinkedRow(row({ importRef: 'ing:2026:abc:1' }))).toBe(false);
    expect(isImportedRow(row({ importRef: undefined }))).toBe(false);
  });

  it('matches same-amount rows, judges only inside the coverage, keeps older history', () => {
    const linked = [
      row({ importRef: 'REF-A', date: '2026-06-01', amountCents: -2500, merchant: 'ALBERT HEIJN' }),
      row({ importRef: 'REF-B', date: '2026-06-10', amountCents: -1200, merchant: 'SHELL' }),
      row({ importRef: 'REF-C', date: '2026-06-20', amountCents: 90_000, merchant: 'EMPLOYER' }),
    ];
    const imported = [
      row({ importRef: 'ing:x:1', date: '2026-06-10', amountCents: -1200, merchant: 'Shell Station' }),
      row({ importRef: 'ing:x:2', date: '2026-06-12', amountCents: -999, merchant: 'GHOST' }),
      // 2023 history the connection never saw → kept (in-between rule)
      row({ importRef: 'ing:x:3', date: '2023-01-05', amountCents: -700, merchant: 'OLD SHOP' }),
      // ON the coverage edge → not judged, kept
      row({ importRef: 'ing:x:4', date: '2026-06-01', amountCents: -2500, merchant: 'ALBERT HEIJN' }),
    ];
    const plan = reconcilePlan([...linked, ...imported]);

    expect(plan.coverage).toEqual({ from: '2026-06-01', to: '2026-06-20' });
    expect(plan.matches).toHaveLength(1);
    expect(plan.matches[0].imported.importRef).toBe('ing:x:1');
    expect(plan.matches[0].linked.importRef).toBe('REF-B');
    expect(plan.mismatched.map((r) => r.importRef)).toEqual(['ing:x:2']);
    expect(plan.kept.map((r) => r.importRef)).toEqual(['ing:x:3', 'ing:x:4']);
  });

  it('a linked row vouches for at most one import; the closer name wins', () => {
    const plan = reconcilePlan([
      row({ importRef: 'REF-1', date: '2026-05-01', amountCents: -100 }),
      row({ importRef: 'REF-2', date: '2026-06-05', amountCents: -1500, merchant: 'JUMBO UTRECHT' }),
      row({ importRef: 'REF-3', date: '2026-07-01', amountCents: -100 }),
      row({ importRef: 'ing:a', date: '2026-06-05', amountCents: -1500, merchant: 'Jumbo' }),
      row({ importRef: 'ing:b', date: '2026-06-05', amountCents: -1500, merchant: 'UNRELATED' }),
    ]);
    expect(plan.matches).toHaveLength(1);
    expect(plan.matches[0].imported.importRef).toBe('ing:a');
    expect(plan.mismatched.map((r) => r.importRef)).toEqual(['ing:b']);
  });

  it('the shared rule: a bank that dates a payment up to three days off still pairs it; a tie the names cannot break pairs nothing', () => {
    const flank = [row({ importRef: 'REF-0', date: '2026-05-01', amountCents: -1 }), row({ importRef: 'REF-9', date: '2026-07-01', amountCents: -1 })];
    const shifted = reconcilePlan([
      ...flank,
      row({ importRef: 'REF-S', date: '2026-06-08', amountCents: -1500, merchant: 'JUMBO' }),
      row({ importRef: 'ing:s', date: '2026-06-05', amountCents: -1500, merchant: 'Jumbo' }),
    ]);
    expect(shifted.matches.map((m) => [m.imported.importRef, m.linked.importRef])).toEqual([['ing:s', 'REF-S']]);

    const tied = reconcilePlan([
      ...flank,
      row({ importRef: 'REF-A', date: '2026-06-05', amountCents: -1500, merchant: 'SHOP NORTH' }),
      row({ importRef: 'REF-B', date: '2026-06-05', amountCents: -1500, merchant: 'SHOP SOUTH' }),
      row({ importRef: 'ing:t', date: '2026-06-05', amountCents: -1500, merchant: 'Shop' }),
    ]);
    expect(tied.matches).toEqual([]);
    expect(tied.mismatched.map((r) => r.importRef)).toEqual(['ing:t']);
  });

  it('identical payments pair as many as the file holds: two file rows against three alike bank rows keep both stories', () => {
    const flank = [row({ importRef: 'REF-0', date: '2026-05-01', amountCents: -1 }), row({ importRef: 'REF-9', date: '2026-07-01', amountCents: -1 })];
    const alike = (id: string, importRef: string) => row({ id, importRef, date: '2026-06-05', amountCents: -350, merchant: 'PARKING' });
    const plan = reconcilePlan([...flank, alike('b3', 'REF-P3'), alike('b1', 'REF-P1'), alike('b2', 'REF-P2'), alike('f2', 'ing:p2'), alike('f1', 'ing:p1')]);
    expect(plan.matches.map((m) => [m.imported.id, m.linked.id])).toEqual([['f2', 'b2'], ['f1', 'b1']]);
    expect(plan.mismatched).toEqual([]);
  });

  it('an ING card’s rows may lie two weeks apart', () => {
    const rows = [
      row({ importRef: 'REF-0', date: '2026-05-01', amountCents: -1 }),
      row({ importRef: 'REF-9', date: '2026-07-01', amountCents: -1 }),
      row({ importRef: 'REF-C', date: '2026-06-15', amountCents: -4999, merchant: 'WEBSHOP' }),
      row({ importRef: 'ing:c', date: '2026-06-03', amountCents: -4999, merchant: 'Webshop' }),
    ];
    expect(reconcilePlan(rows).matches).toEqual([]);
    expect(reconcilePlan(rows, { wide: () => true }).matches.map((m) => m.imported.importRef)).toEqual(['ing:c']);
  });

  it('no linked rows → nothing is judged, everything imported is kept', () => {
    const plan = reconcilePlan([row({ importRef: 'ing:only', date: '2026-06-01' })]);
    expect(plan.coverage).toBeNull();
    expect(plan.kept).toHaveLength(1);
    expect(plan.mismatched).toHaveLength(0);
  });
});
