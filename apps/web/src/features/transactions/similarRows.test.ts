import { describe, expect, it } from 'vitest';
import type { SpaceTx } from '@/application/transactions';
import { catBulkTargets, linkWalkTargets, writeCatsBulk } from './similarRows';

const row = (id: string, over: Partial<SpaceTx> = {}): SpaceTx =>
  ({
    id,
    spaceId: 's1',
    accountId: 'a1',
    date: '2026-03-10',
    amountCents: 5_000,
    currency: 'EUR',
    merchant: 'Sam Example',
    catId: 'uncategorized',
    txType: 'income',
    needsReview: 0,
    deleted: 0,
    ...over,
  }) as SpaceTx;

describe('#814: the rows a link made on money that came in is offered for', () => {
  it('money from the same sender that pays nothing back yet, oldest first', () => {
    const anchor = row('in-1');
    const rows = [
      anchor,
      row('in-3', { date: '2026-05-02' }),
      row('in-2', { date: '2026-04-02' }),
      row('other', { merchant: 'Somebody Else' }),
      row('paid', { amountCents: -5_000, txType: 'expense' }),
    ];
    expect(linkWalkTargets(rows, anchor).map((item) => item.id)).toEqual(['in-2', 'in-3']);
  });

  it('a row that already pays a payment back, and one split in parts, are left out', () => {
    const anchor = row('in-1');
    const rows = [
      anchor,
      row('in-linked'),
      row('in-parts', {
        splits: [
          { id: 'p1', catId: 'reimburse', amountCents: 3_000 },
          { id: 'p2', catId: 'gifts', amountCents: 2_000 },
        ],
      }),
      row('in-open'),
      row('dinner', { merchant: 'Dinner Place', amountCents: -5_000, txType: 'expense', reimbursements: [{ txId: 'in-linked', amountCents: 5_000 }] }),
    ];
    expect(linkWalkTargets(rows, anchor).map((item) => item.id)).toEqual(['in-open']);
  });

  it('a payment offers nothing: every other purchase at the same shop would come up', () => {
    const anchor = row('pay-1', { amountCents: -2_000, txType: 'expense', merchant: 'Example Webshop' });
    const rows = [anchor, row('pay-2', { amountCents: -3_000, txType: 'expense', merchant: 'Example Webshop' })];
    expect(linkWalkTargets(rows, anchor)).toEqual([]);
  });
});

describe('a movement repeated on similar rows', () => {
  it('reaches rows on the same kind of ledger only, never one on the account it names', () => {
    const accounts = [
      { id: 'pot', type: 'savings' as const },
      { id: 'pot2', type: 'savings' as const },
      { id: 'chk', type: 'checking' as const },
      { id: 'owed', type: 'loan' as const },
    ];
    const anchor = row('anchor', { accountId: 'pot' });
    const rows = [anchor, ...accounts.map((account) => row(`on-${account.id}`, { accountId: account.id }))];
    const ids = (offer: Parameters<typeof catBulkTargets>[2]) => catBulkTargets(rows, anchor, offer, accounts).map((item) => item.id);
    expect(ids({ catId: 'savingDeposit', link: { accountId: 'chk' } })).toEqual(['on-pot', 'on-pot2']);
    expect(ids({ catId: 'savingDeposit', link: { accountId: 'pot2' } })).toEqual(['on-pot']);
    expect(ids({ catId: 'giftReceived' })).toEqual(['on-pot', 'on-pot2', 'on-chk', 'on-owed']);
  });
});

describe('#814: a spread copied onto similar rows', () => {
  it('a row that named an account lets it go, as the payment the spread was made on does', async () => {
    const writes: { id: string; fields: object }[] = [];
    const written = await writeCatsBulk(
      async (item, fields) => {
        writes.push({ id: item.id, fields });
      },
      [
        { catId: 'groceries', amountCents: 3_000 },
        { catId: 'hobby', amountCents: 2_000 },
      ],
      [row('moved', { amountCents: -5_000, linkedAccountId: 'acct-other' }), row('plain', { amountCents: -5_000 })],
    );
    expect(written).toBe(2);
    expect(writes[0]).toMatchObject({ id: 'moved', fields: { catId: 'groceries', linkedAccountId: null } });
    expect(Object.hasOwn(writes[1].fields, 'linkedAccountId')).toBe(false);
  });
});
