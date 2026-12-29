import { apiFetch } from '@/lib/api';
import { sendChange } from '@/lib/serverChange';
import type { ChangeOutcome } from '@/lib/serverChange';

export type FriendRequestOutcome = ChangeOutcome | 'notFound';

/** #291: one sender for both request surfaces; the server's 404 (id points at nobody) becomes a field error */
export async function postFriendRequest(
  body: { toUserId: string; spaceId?: string; role?: string; spaceName?: string },
  key: string,
): Promise<FriendRequestOutcome> {
  const { outcome, response } = await sendChange('/friends/requests', { method: 'POST', body: JSON.stringify(body) }, key);
  // ToUserId is a Guid server-side, so a malformed id gets 400/422 before the 404; the user can't act differently on it,
  // so both get the same field error
  return response && [400, 404, 422].includes(response.status) ? 'notFound' : outcome;
}

interface Edges {
  friends: { userId: string }[];
  sentPending?: { toUserId: string }[];
  receivedPending?: { fromUserId: string }[];
}

/** who the server ties this person to, asked afresh; null when it gave no answer */
export async function friendEdges(): Promise<Record<'friends' | 'asked' | 'asking', ReadonlySet<string>> | null> {
  const res = await apiFetch('/friends', { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return null;
  const body = (await res.json()) as Edges;
  return {
    friends: new Set(body.friends.map((f) => f.userId)),
    asked: new Set((body.sentPending ?? []).map((r) => r.toUserId)),
    asking: new Set((body.receivedPending ?? []).map((r) => r.fromUserId)),
  };
}

/** a request to them stands, or they are a friend by now */
export async function friendAsked(userId: string): Promise<boolean | null> {
  const edges = await friendEdges();
  return edges && (edges.friends.has(userId) || edges.asked.has(userId));
}
