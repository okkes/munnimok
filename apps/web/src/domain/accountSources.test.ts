import { describe, expect, it } from 'vitest';
import type { AccountRow } from '@/db/types';
import { hasStandby, primaryOf, roleOf, sourcesOf, standsByOnly, switchOf } from './accountSources';

const source = (connectionId: string, role: 'primary' | 'standby') => ({ id: `s-${connectionId}`, kind: 'aggregator', provider: 'enablebanking', connectionId, role });
const account = (sources: unknown, deleted: 0 | 1 = 0) => ({ sources, deleted }) as Pick<AccountRow, 'sources' | 'deleted'>;

describe('which connections feed an account, as the server tells it', () => {
  it('lists the primary first, skips what does not read whole, and says each connection’s part', () => {
    const fed = account([source('conn-b', 'standby'), { id: 'x', role: 'primary' }, source('conn-a', 'primary'), source('conn-c', 'boss' as never)]);
    expect(sourcesOf(fed).map((s) => s.connectionId)).toEqual(['conn-a', 'conn-b']);
    expect(primaryOf(fed)?.connectionId).toBe('conn-a');
    expect(roleOf(fed, 'conn-b')).toBe('standby');
    expect(roleOf(fed, 'conn-z')).toBeUndefined();
    expect(hasStandby(fed)).toBe(true);
    expect(hasStandby(account([source('conn-a', 'primary')]))).toBe(false);
    expect(sourcesOf(account('not a list'))).toEqual([]);
    expect(sourcesOf(undefined)).toEqual([]);
  });

  it('a connection stands by only where every live account it feeds takes its rows from another', () => {
    const lead = account([source('conn-a', 'primary'), source('conn-b', 'standby')]);
    const other = account([source('conn-b', 'primary')]);
    expect(standsByOnly('conn-b', [lead])).toBe(true);
    expect(standsByOnly('conn-b', [lead, other])).toBe(false);
    expect(standsByOnly('conn-b', [lead, account([source('conn-b', 'primary')], 1)])).toBe(true);
    expect(standsByOnly('conn-a', [lead])).toBe(false);
    // a connection no account names says nothing: it is synced as before
    expect(standsByOnly('conn-new', [lead])).toBe(false);
  });

  it('a switch reads only when it names when, why and to which connection', () => {
    const at = '2026-03-02T03:00:00+00:00';
    const to = { provider: 'gocardless', connectionId: 'conn-b' };
    expect(switchOf({ sourceSwitch: { at, reason: 'ended', to } })?.to.connectionId).toBe('conn-b');
    expect(switchOf({ sourceSwitch: { at, reason: 'whim' as never, to } })).toBeUndefined();
    expect(switchOf({ sourceSwitch: { at, reason: 'ended', to: { provider: 'gocardless' } as never } })).toBeUndefined();
    expect(switchOf({ sourceSwitch: null })).toBeUndefined();
  });
});
