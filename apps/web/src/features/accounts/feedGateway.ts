import { apiFetch } from '@/lib/api';
import { ServerSaidNo } from '@/lib/serverChange';
import type { AccountType } from '@/db/types';
import type { FeedGateway } from './importCamt';

// the server names the feed an import writes into: the IBAN's own, or the caller's copy when someone else holds the
// account — an IBAN proves nothing, and the answer never says which it is
export function apiFeedGateway(): FeedGateway {
  return {
    async register(accountRef) {
      const res = await apiFetch('/feeds', { method: 'POST', body: JSON.stringify({ accountRef }) });
      if (!res.ok) throw new Error(`feed registration failed (${res.status})`);
      const { feedSpaceId } = (await res.json()) as { feedSpaceId: string };
      return feedSpaceId;
    },
    async attach(spaceId, feedSpaceId, accountId, historyFrom, type) {
      await attachAccount(spaceId, feedSpaceId, accountId, historyFrom, type);
    },
  };
}

/** ownership source of truth */
export async function fetchMyFeedIds(): Promise<ReadonlySet<string>> {
  return (await fetchKnownFeedIds()) ?? new Set();
}

/** the same list, or undefined when the server gave none: a question that hangs on it must not read "holds nothing" */
export async function fetchKnownFeedIds(): Promise<ReadonlySet<string> | undefined> {
  const res = await apiFetch('/me/feeds');
  if (!res.ok) return undefined;
  const feeds = (await res.json()) as { feedSpaceId: string }[];
  return new Set(feeds.map((f) => f.feedSpaceId));
}

/** the accounts whose source this person brought (a file they imported, a connection of theirs); null: a server that
 *  does not say */
export async function fetchBroughtAccountIds(): Promise<ReadonlySet<string> | null> {
  const res = await apiFetch('/me/feeds');
  if (!res.ok) return null;
  const feeds = (await res.json()) as { brought?: string[] }[];
  if (feeds.some((feed) => !Array.isArray(feed.brought))) return null;
  return new Set(feeds.flatMap((feed) => feed.brought ?? []));
}

/** the server's answer to an attach it did not take */
export class AttachRefused extends Error {
  constructor(readonly status: number) {
    super(`attach failed (${status})`);
    this.name = 'AttachRefused';
  }
}

/** server first; the link keeps the gate and the space's account type and answers them on every later read */
export async function attachAccount(
  spaceId: string,
  feedSpaceId: string,
  accountId: string,
  historyFrom?: string,
  type?: AccountType,
): Promise<void> {
  const res = await apiFetch(`/spaces/${spaceId}/accounts`, {
    method: 'POST',
    body: JSON.stringify({ feedSpaceId, accountId, historyFrom: historyFrom || undefined, type }),
  });
  if (!res.ok) throw new AttachRefused(res.status);
}

// "later" is no fact about the links: read as "there is none", a detach took the account's rows here and left the space
// reading it on the server
const isLater = (status: number): boolean => status >= 500 || status === 408 || status === 429;

/** false when the server refused it: the space keeps the account. Throws when the server could not say */
export async function detachAccount(spaceId: string, serverLinkId: string): Promise<boolean> {
  const res = await apiFetch(`/spaces/${spaceId}/accounts/${serverLinkId}`, { method: 'DELETE' });
  if (isLater(res.status)) throw new Error(`detach failed (${res.status})`);
  return res.status !== 403;
}

/** q8: whether someone else still covers my account, so deleting it removes only my own connection; undefined: not known */
export async function othersHoldFeed(feedSpaceId: string): Promise<boolean | undefined> {
  const res = await apiFetch('/me/feeds').catch(() => null);
  if (!res?.ok) return undefined;
  const feeds = (await res.json()) as { feedSpaceId: string; othersHold?: boolean }[];
  return feeds.find((f) => f.feedSpaceId === feedSpaceId)?.othersHold;
}

/** my bank consent always goes; the feed itself is erased only when nobody else still covers it. `again`: an earlier
 *  ask got no answer, so a feed that is not mine any more is that ask's work. Whether it was erased is not said then: the
 *  spaces that showed it learn that from the server, as they do for an account someone else keeps */
export async function deleteFeedAccount(feedSpaceId: string, again = false): Promise<{ erased: boolean }> {
  const res = await apiFetch(`/me/feeds/${feedSpaceId}`, { method: 'DELETE' });
  if (again && res.status === 404) return { erased: false };
  if (!res.ok) throw new ServerSaidNo('account deletion', res.status);
  return (await res.json()) as { erased: boolean };
}

export interface ServerSpaceLink {
  id: string;
  feedSpaceId: string;
  accountId: string;
  /** the server settles gate and type on every link; the reconcile mirror copies them, never re-guesses
   *  (#305: a boot-minted historyFrom out-HLC'd the real attach and ratcheted the gate forward) */
  historyFrom: string;
  type: AccountType;
  attachedByName?: string | null;
  archived?: boolean;
}

/** none for a space the caller may not ask about. Throws when the server could not say */
export async function fetchSpaceLinks(spaceId: string): Promise<ServerSpaceLink[]> {
  const res = await apiFetch(`/spaces/${spaceId}/accounts`);
  if (isLater(res.status)) throw new Error(`the space's links could not be read (${res.status})`);
  return res.ok ? ((await res.json()) as ServerSpaceLink[]) : [];
}
