import { describe, expect, it } from 'vitest';
import { isMintedLeg, isOwnMint, legacyMintId, mintId, partMirrorSourceId } from './feedIds';

describe('the id of the entry munni makes for a payment on a hand-kept account', () => {
  // the same values as the server's ImportIdsTests: its one-time move gives an entry the id the app looks under
  it('is what the server derives', () => {
    expect(legacyMintId('tx-fixture')).toBe('b924403a-22ad-55e8-b7a6-be36d37eea86');
    expect(mintId('tx-fixture', 'acct-fixture')).toBe('79b0d229-5a3b-5521-a27d-0d6fd2d3c0d1');
    expect(partMirrorSourceId('tx-fixture', 'part-1')).toBe('tx-fixture:part-1');
    expect(legacyMintId(partMirrorSourceId('tx-fixture', 'part-1'))).toBe('3cf06677-64ad-534b-aefd-219c2ad76ed4');
    expect(mintId(partMirrorSourceId('tx-fixture', 'part-1'), 'acct-fixture')).toBe('c484c23a-5ccf-507f-a929-95d8f7f523c3');
  });

  it('names the account, so one payment has an entry of its own on each account that it names', () => {
    expect(mintId('tx-1', 'wallet-a')).not.toBe(mintId('tx-1', 'wallet-b'));
    expect(mintId('tx-1', 'wallet-a')).toBe(mintId('tx-1', 'wallet-a'));
  });

  it("is recognised as munni's own under the id of today and under the one from before ids named the account", () => {
    expect(isOwnMint(mintId('tx-1', 'wallet-a'), 'tx-1', 'wallet-a')).toBe(true);
    expect(isOwnMint(legacyMintId('tx-1'), 'tx-1', 'wallet-a')).toBe(true);
    expect(isOwnMint(legacyMintId('tx-1'), 'tx-1', undefined)).toBe(true);
    // the entry of another account, a row somebody picked, and no row at all
    expect(isOwnMint(mintId('tx-1', 'wallet-b'), 'tx-1', 'wallet-a')).toBe(false);
    expect(isOwnMint('row-picked', 'tx-1', 'wallet-a')).toBe(false);
    expect(isOwnMint(undefined, 'tx-1', 'wallet-a')).toBe(false);
    expect(isOwnMint(null, 'tx-1', 'wallet-a')).toBe(false);
  });

  it('is told from a row of the bank or one a person made by the row alone', () => {
    expect(isMintedLeg({ id: mintId('tx-1', 'wallet-a'), accountId: 'wallet-a', transferPeerId: 'tx-1' })).toBe(true);
    expect(isMintedLeg({ id: legacyMintId('tx-1'), accountId: 'wallet-a', transferPeerId: 'tx-1' })).toBe(true);
    // the same id read on another account is not that account's entry
    expect(isMintedLeg({ id: mintId('tx-1', 'wallet-a'), accountId: 'wallet-b', transferPeerId: 'tx-1' })).toBe(false);
    expect(isMintedLeg({ id: 'row-bank', accountId: 'wallet-a', transferPeerId: 'tx-1' })).toBe(false);
    expect(isMintedLeg({ id: 'row-bank', accountId: 'wallet-a' })).toBe(false);
  });
});
