import { describe, expect, it } from 'vitest';
import type { ReceiptLinkRow } from '@/db/types';
import { attachedFields, firstTxId, isLinkedTo, linkedTxIds } from './receiptLink';

const link = (fields: Partial<ReceiptLinkRow>): ReceiptLinkRow => fields as ReceiptLinkRow;

describe('the payments a receipt is on', () => {
  it('the named one leads, with or without a tick of its own, the others follow by id; nothing named and nothing ticked is on no payment', () => {
    expect(linkedTxIds(link({ txId: 'm', 'on/z': 1, 'on/a': 1, 'on/m': 1, 'on/gone': 0 }))).toEqual(['m', 'a', 'z']);
    expect(linkedTxIds(link({ txId: 'm' }))).toEqual(['m']);
    expect(linkedTxIds(link({}))).toEqual([]);
    expect(linkedTxIds(link({ txId: null as never }))).toEqual([]);
    expect(isLinkedTo(link({ txId: 'm', 'on/a': 1 }), 'a')).toBe(true);
    expect(isLinkedTo(link({ txId: 'm' }), 'a')).toBe(false);
  });

  it('one is still first where the named one was taken off on another device, or none is named', () => {
    expect(firstTxId(link({ txId: 'm', 'on/m': 0, 'on/z': 1, 'on/a': 1 }))).toBe('a');
    expect(firstTxId(link({ txId: null as never, 'on/z': 1 }))).toBe('z');
    expect(firstTxId(link({ txId: 'm', 'on/m': 0 }))).toBeUndefined();
  });

  it('a change names what changes, and gives a payment that no longer leads the tick it did without', () => {
    expect(attachedFields(undefined, ['a'])).toEqual({ txId: 'a', 'on/a': 1 });
    expect(attachedFields(undefined, [])).toEqual({});
    const one = link({ txId: 'm' });
    expect(attachedFields(one, ['m'])).toEqual({});
    expect(attachedFields(one, ['m', 'a'])).toEqual({ 'on/a': 1 });
    expect(attachedFields(one, ['a', 'm'])).toEqual({ txId: 'a', 'on/a': 1, 'on/m': 1 });
    expect(attachedFields(one, [])).toEqual({ txId: null, 'on/m': 0 });
    const two = link({ txId: 'm', 'on/a': 1 });
    expect(attachedFields(two, ['a'])).toEqual({ txId: 'a', 'on/m': 0 });
    expect(attachedFields(two, ['m'])).toEqual({ 'on/a': 0 });
  });

  it('put back on the payment it still names after it was taken off', () => {
    const left = link({ txId: 'm', 'on/m': 0 });
    expect(attachedFields(left, ['m'])).toEqual({ 'on/m': 1 });
  });
});
