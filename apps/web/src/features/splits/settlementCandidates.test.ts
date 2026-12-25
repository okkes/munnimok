import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverSplits } from '@/application/splitsApi';
import type { SplitDetail, SplitSummary } from '@/application/splitsApi';
import { fetchSettlementCandidates, settlementFor } from './settlementCandidates';

const member = (userId: string, isMe: boolean) => ({ userId, role: 'contributor' as const, state: 'active' as const, displayName: isMe ? 'Me' : 'Sam', picture: null, isMe });

const detail = (currency: string): SplitDetail => ({
  split: { id: `split-${currency}`, name: `Trip ${currency}`, currency, status: 'open', role: 'contributor' } as SplitSummary,
  members: [member('me', true), member('sam', false)],
  entries: [],
  payments: [{ id: 'p1', fromUserId: 'sam', toUserId: 'me', amountCents: 2500, paidAt: null }],
  requests: null,
  friendInvites: null,
});

describe('the money a split says is coming my way', () => {
  afterEach(() => vi.restoreAllMocks());

  it('each candidate names the currency of its split, so a payment is only matched in that currency', async () => {
    vi.spyOn(serverSplits, 'list').mockResolvedValue([detail('EUR').split, detail('JPY').split]);
    vi.spyOn(serverSplits, 'get').mockImplementation(async (id) => (id === 'split-EUR' ? detail('EUR') : detail('JPY')));
    const candidates = await fetchSettlementCandidates();
    expect(candidates.map((c) => [c.splitName, c.cents, c.currency])).toEqual([
      ['Trip EUR', 2500, 'EUR'],
      ['Trip JPY', 2500, 'JPY'],
    ]);
  });

  it('money that came in settles a split only when the figure is in the split\'s own currency', () => {
    const coming = [
      { cents: 2500, currency: 'JPY', splitId: 'split-JPY', splitName: 'Trip JPY', fromName: 'Sam' },
      { cents: 2500, currency: 'EUR', splitId: 'split-EUR', splitName: 'Trip EUR', fromName: 'Sam' },
    ];
    expect(settlementFor(coming, { amountCents: 2500, currency: 'EUR' })?.splitId).toBe('split-EUR');
    expect(settlementFor(coming.slice(0, 1), { amountCents: 2500, currency: 'EUR' })).toBeUndefined();
    expect(settlementFor(coming, { amountCents: -2500, currency: 'EUR' })).toBeUndefined();
  });
});
