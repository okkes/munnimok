import { describe, expect, it } from 'vitest';
import { feedsLive, importRouteOf, isKeptApart, steerOf } from './importRoute';
import type { BankTwin } from './importRoute';

const bank = (over: Partial<BankTwin> = {}): BankTwin => ({
  accountId: 'bank-1',
  feedSpaceId: 'feed-1',
  name: 'Betaal',
  firstDate: '2026-03-01',
  holder: true,
  ...over,
});

const DATES = ['2026-01-10', '2026-02-20', '2026-03-01', '2026-03-15'];

describe('importRouteOf', () => {
  it('asks when the file holds rows on both sides of the bank’s first row, counting each side', () => {
    expect(importRouteOf(DATES, bank())).toEqual({ kind: 'ask', bank: bank(), cutOver: '2026-03-01', older: 2, newer: 2 });
  });

  it('nothing to decide: no live bank, nothing landed from the bank yet, or no row older than the bank’s own', () => {
    expect(importRouteOf(DATES, undefined)).toEqual({ kind: 'plain' });
    expect(importRouteOf(DATES, bank({ firstDate: null }))).toEqual({ kind: 'plain' });
    expect(importRouteOf(['2026-03-01', '2026-04-02'], bank())).toEqual({ kind: 'plain' });
  });

  it('a file wholly older than the bank becomes its older history without a question', () => {
    expect(importRouteOf(['2025-12-01', '2026-02-28'], bank())).toEqual({ kind: 'older', bank: bank(), cutOver: '2026-03-01', older: 2 });
  });

  it('someone who does not hold the account through a connection of their own only keeps the file apart', () => {
    expect(importRouteOf(['2025-12-01'], bank({ holder: false, firstDate: null }))).toEqual({ kind: 'apart', bank: bank({ holder: false, firstDate: null }) });
  });

  it('an account kept apart before asks which of the two takes even a wholly older file, preselecting the separate one', () => {
    const apart = { accountId: 'file-1', name: 'Export', keptApart: true };
    expect(importRouteOf(['2025-12-01'], bank(), apart)).toMatchObject({ kind: 'ask', older: 1, newer: 0, apart, preselect: 'apart' });
  });

  it('the bank account’s remembered choice is preselected, still a question', () => {
    const apart = { accountId: 'file-1', name: 'Export', keptApart: true };
    expect(importRouteOf(DATES, bank({ remembered: 'older' }), apart)).toMatchObject({ kind: 'ask', preselect: 'older' });
    expect(importRouteOf(DATES, bank({ remembered: 'apart' }))).toMatchObject({ kind: 'ask', preselect: 'apart' });
  });
});

describe('steerOf', () => {
  const ask = importRouteOf(DATES, bank());

  it('the older history goes to the bank’s account from its route or the person’s choice', () => {
    expect(steerOf(importRouteOf(['2025-01-01'], bank()), undefined)).toEqual({ choice: 'older', bankAccountId: 'bank-1', cutOver: '2026-03-01' });
    expect(steerOf(ask, 'older')).toEqual({ choice: 'older', bankAccountId: 'bank-1', cutOver: '2026-03-01' });
  });

  it('apart remembers on the bank’s account only when the person holds it', () => {
    expect(steerOf(ask, 'apart')).toEqual({ choice: 'apart', bankAccountId: 'bank-1' });
    expect(steerOf(importRouteOf(DATES, bank({ holder: false })), undefined)).toEqual({ choice: 'apart' });
  });

  it('an unanswered question and a plain import steer nothing', () => {
    expect(steerOf(ask, undefined)).toBeUndefined();
    expect(steerOf({ kind: 'plain' }, 'older')).toBeUndefined();
  });
});

describe('feedsLive', () => {
  const now = Date.parse('2026-03-20T12:00:00Z');
  const fed = { source: 'connector' as const, connectionId: 'conn-1', lastSyncedAt: '2026-01-02T00:00:00Z' };

  it('a connection of the person’s own that has not ended keeps it live, however long ago it fetched', () => {
    expect(feedsLive(fed, [{ id: 'conn-1', status: 'ok' }], now)).toBe(true);
    expect(feedsLive(fed, [{ id: 'conn-1', status: 'expired' }], now)).toBe(false);
  });

  it('someone else’s connection counts while it fetched within the week', () => {
    expect(feedsLive({ ...fed, lastSyncedAt: '2026-03-15T00:00:00Z' }, [], now)).toBe(true);
    expect(feedsLive(fed, [], now)).toBe(false);
  });

  it('a file or a hand-kept account is no live source', () => {
    expect(feedsLive({ ...fed, source: 'camt053' }, [{ id: 'conn-1', status: 'ok' }], now)).toBe(false);
  });
});

it('isKeptApart reads the flag only', () => {
  expect(isKeptApart({ keptApart: 1 })).toBe(true);
  expect(isKeptApart({ keptApart: 0 })).toBe(false);
  expect(isKeptApart(undefined)).toBe(false);
});
