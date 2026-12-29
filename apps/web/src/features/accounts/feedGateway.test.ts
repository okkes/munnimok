// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { feedSpaceId, personalFeedSpaceId } from '@/domain/feedIds';
import { apiFetch } from '@/lib/api';
import { apiFeedGateway, attachAccount, deleteFeedAccount, detachAccount, fetchBroughtAccountIds, fetchMyFeedIds, fetchSpaceLinks } from './feedGateway';

vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }));
const apiFetchMock = vi.mocked(apiFetch);

const respond = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const IBAN = 'NL00TEST0123456789';

describe('apiFeedGateway.register', () => {
  beforeEach(() => apiFetchMock.mockReset());

  it('sends only the account reference and follows the feed the server names', async () => {
    const own = personalFeedSpaceId(IBAN, 'sub-a');
    apiFetchMock.mockResolvedValueOnce(respond(200, { feedSpaceId: own, owned: true }));
    expect(await apiFeedGateway().register(IBAN)).toBe(own);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(apiFetchMock.mock.calls[0][1]!.body as string)).toEqual({ accountRef: IBAN });

    apiFetchMock.mockResolvedValueOnce(respond(200, { feedSpaceId: feedSpaceId(IBAN), owned: true }));
    expect(await apiFeedGateway().register(IBAN)).toBe(feedSpaceId(IBAN));
  });

  it('a failed registration throws — the import must not proceed on a broken registration', async () => {
    apiFetchMock.mockResolvedValueOnce(respond(500));
    await expect(apiFeedGateway().register(IBAN)).rejects.toThrow('500');
  });

  it('attach posts the link and surfaces failure', async () => {
    apiFetchMock.mockResolvedValueOnce(respond(200));
    await apiFeedGateway().attach('space1', 'feed1', 'acct1');
    expect(apiFetchMock).toHaveBeenCalledWith('/spaces/space1/accounts', expect.objectContaining({ method: 'POST' }));
    apiFetchMock.mockResolvedValueOnce(respond(403));
    await expect(apiFeedGateway().attach('space1', 'feed1', 'acct1')).rejects.toThrow('403');
  });
});

describe('feed helpers', () => {
  beforeEach(() => apiFetchMock.mockReset());

  it('fetchMyFeedIds returns the owned set, empty on failure', async () => {
    apiFetchMock.mockResolvedValueOnce(respond(200, [{ feedSpaceId: 'f1' }, { feedSpaceId: 'f2' }]));
    expect([...(await fetchMyFeedIds())]).toEqual(['f1', 'f2']);
    apiFetchMock.mockResolvedValueOnce(respond(401));
    expect((await fetchMyFeedIds()).size).toBe(0);
  });

  it('an account deletion asked again after a lost answer reads "not yours" as its own work; asked once it is a refusal', async () => {
    apiFetchMock.mockImplementation(async () => respond(404));
    await expect(deleteFeedAccount('f1')).rejects.toMatchObject({ status: 404 });
    // whether it was erased is not known: nothing is taken out of the spaces on a guess
    expect(await deleteFeedAccount('f1', true)).toEqual({ erased: false });
  });

  it('the accounts whose source this person brought, across their feeds; a server that does not say answers null', async () => {
    apiFetchMock.mockResolvedValueOnce(respond(200, [{ feedSpaceId: 'f1', brought: ['a1'] }, { feedSpaceId: 'f2', brought: [] }]));
    expect([...(await fetchBroughtAccountIds())!]).toEqual(['a1']);
    apiFetchMock.mockResolvedValueOnce(respond(200, [{ feedSpaceId: 'f1' }]));
    expect(await fetchBroughtAccountIds()).toBeNull();
    apiFetchMock.mockResolvedValueOnce(respond(401));
    expect(await fetchBroughtAccountIds()).toBeNull();
  });

  it('attachAccount sends historyFrom only when set, and the space\'s type for the account', async () => {
    apiFetchMock.mockResolvedValue(respond(200));
    await attachAccount('s1', 'f1', 'a1', '2026-01-01', 'savings');
    expect(JSON.parse(apiFetchMock.mock.calls[0][1]!.body as string)).toMatchObject({ historyFrom: '2026-01-01', type: 'savings' });
    await attachAccount('s1', 'f1', 'a1');
    expect(JSON.parse(apiFetchMock.mock.calls[1][1]!.body as string).historyFrom).toBeUndefined();
    apiFetchMock.mockResolvedValueOnce(respond(403));
    // the status travels with the refusal: the attach sheet tells "not there yet" from every other failure by it
    await expect(attachAccount('s1', 'f1', 'a1')).rejects.toMatchObject({ name: 'AttachRefused', status: 403 });
  });

  it('detachAccount deletes the server link; fetchSpaceLinks lists them; a server that says "later" is neither gone nor empty', async () => {
    apiFetchMock.mockResolvedValueOnce(respond(200));
    expect(await detachAccount('s1', 'link9')).toBe(true);
    expect(apiFetchMock).toHaveBeenCalledWith('/spaces/s1/accounts/link9', { method: 'DELETE' });
    // someone else's account in a space I only contribute to stays
    apiFetchMock.mockResolvedValueOnce(respond(403));
    expect(await detachAccount('s1', 'link9')).toBe(false);
    apiFetchMock.mockResolvedValueOnce(respond(200, [{ id: 'l1', feedSpaceId: 'f1', accountId: 'a1' }]));
    expect(await fetchSpaceLinks('s1')).toHaveLength(1);
    apiFetchMock.mockResolvedValueOnce(respond(403));
    expect(await fetchSpaceLinks('s1')).toEqual([]);
    apiFetchMock.mockResolvedValue(respond(503));
    await expect(fetchSpaceLinks('s1')).rejects.toThrow('503');
    await expect(detachAccount('s1', 'link9')).rejects.toThrow('503');
  });
});
