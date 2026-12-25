import { describe, expect, it } from 'vitest';
import { eventFileId, eventScopeId, eventSpaceId, eventSplitId, eventTxId, isScopeShaped, unitKey, unitKeyCents } from './eventIds';

// the server's EventScopeTests pins the same values: a device and the server name one row alike
const E = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('event scope ids', () => {
  it('an event id the server route takes is the scope id after the prefix; any other is hashed', () => {
    expect(eventScopeId(E)).toBe('ev-0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b');
    expect(eventScopeId('trip:2026.summer')).toBe('ev-ee1770d7-2999-5934-af76-e91cf8a0da13');
    expect(eventScopeId('a'.repeat(61))).toBe(`ev-${'a'.repeat(61)}`);
    expect(eventScopeId('a'.repeat(62))).toBe('ev-09935994-4bfc-57ed-96ea-5c2a9a45919e');
  });

  it('the link, the claim, its picture and the Splitser bond have the server’s ids', () => {
    expect(eventSpaceId(E, 'space-family')).toBe('a1fb92df-1b7f-5fb9-800b-9ae264afaaf6');
    const claim = eventTxId(E, 'tx-0001', unitKey(1250, 0), 'space-family');
    expect(claim).toBe('cc8c254e-159b-5746-a1ac-ca91841d0a00');
    expect(eventFileId(claim, 'image')).toBe('72864481-5a2d-5dc5-9447-14658daf3dfe');
    expect(eventSplitId(E, 'split-0001')).toBe('533bb7a1-cbd2-5fe7-99e9-b35a98aa0871');
  });

  it('a unit key counts hundredths of the major unit in every currency, so a claim keeps its key and id for good', () => {
    expect(unitKey(unitKeyCents(1_250, 'EUR'), 0)).toBe('1250#0');
    expect(unitKey(unitKeyCents(1_234, 'JPY'), 0)).toBe('123400#0');
    expect(unitKey(unitKeyCents(1_234, 'KWD'), 1)).toBe('123#1');
    expect(eventTxId(E, 'tx-0001', unitKey(unitKeyCents(1_250, 'EUR'), 0), 'space-family')).toBe('cc8c254e-159b-5746-a1ac-ca91841d0a00');
  });

  it('the prefix alone makes an id scope-shaped', () => {
    expect(isScopeShaped(eventScopeId(E))).toBe(true);
    expect(isScopeShaped('space-family')).toBe(false);
  });
});
