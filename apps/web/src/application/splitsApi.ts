import { apiFetch } from '@/lib/api';
import { sendChange } from '@/lib/serverChange';
import type { ChangeOutcome } from '@/lib/serverChange';

// split events live on the server only (#538): roles, link uses, the queue and "settled" are one place's rules
// a read answers null when it could not be asked or was refused; a change says what became of it

export type SplitStatus = 'open' | 'settled' | 'archived';
export type SplitRole = 'owner' | 'contributor';
export type SplitMemberState = 'active' | 'left' | 'removed';
export type SplitShareMode = 'equal' | 'exact' | 'percent';

export interface SplitSummary {
  id: string;
  name: string;
  currency: string;
  status: SplitStatus;
  role: SplitRole;
  /** the caller's own standing: always active, since someone who left or was taken out is answered 404 */
  state: SplitMemberState;
  picture: string | null;
  startDate: string | null;
  endDate: string | null;
  attachedSpaceId: string | null;
  attachedEventId: string | null;
  memberCount: number;
  entryCount: number;
  /** what the event cost: its expenses together, in its currency */
  totalCents: number;
  /** where the caller stands: owed (+) or owing (−) */
  myBalanceCents: number;
  /** set while a deletion counts down */
  deleteAt: string | null;
}

export interface SplitMember {
  userId: string;
  role: SplitRole;
  state: SplitMemberState;
  displayName: string | null;
  picture: string | null;
  isMe: boolean;
}

export interface SplitShare {
  userId: string;
  cents: number;
  pct?: number | null;
}

export interface SplitEntry {
  id: string;
  /** an expense somebody paid for the group, or a payment one member made to another */
  kind: 'expense' | 'settlement';
  paidByUserId: string;
  description: string;
  amountCents: number;
  date: string;
  shareMode: SplitShareMode;
  shares: SplitShare[];
  originalCurrency: string | null;
  originalCents: number | null;
  hasReceipt: boolean;
  /** the adder's private backlink — the server hands it to them alone */
  sourceTxId: string | null;
  sourceSpaceId: string | null;
  createdBy: string;
  canEdit: boolean;
}

export interface SplitPayment {
  id: string;
  fromUserId: string;
  toUserId: string;
  amountCents: number;
  paidAt: string | null;
}

export interface SplitJoinRequest {
  id: string;
  userId: string;
  displayName: string | null;
  picture: string | null;
  createdAt: string;
}

export interface SplitFriendInvite {
  id: string;
  toUserId: string;
  displayName: string | null;
  picture: string | null;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: string;
}

export interface SplitDetail {
  split: SplitSummary;
  members: SplitMember[];
  entries: SplitEntry[];
  payments: SplitPayment[];
  /** owners only */
  requests: SplitJoinRequest[] | null;
  friendInvites: SplitFriendInvite[] | null;
}

export interface SplitLink {
  token: string | null;
  expiresAt: string | null;
  /** 0 = any number of people */
  maxUses: number;
  uses: number;
  needsApproval: boolean;
}

export interface SplitLinkOptions {
  maxUses?: number;
  needsApproval?: boolean;
  /** 0 or absent = no end date */
  validDays?: number;
}

export interface SplitPeek {
  splitName: string;
  currency: string;
  picture: string | null;
  inviterName: string | null;
  mine: boolean;
  member: boolean;
  splitId: string | null;
  needsApproval: boolean;
  waiting: boolean;
  removed: boolean;
}

export interface SplitInvitation {
  id: string;
  splitId: string;
  splitName: string;
  picture: string | null;
  fromName: string | null;
  createdAt: string;
}

export interface SplitFacts {
  name: string;
  currency: string;
  picture: string | null;
  startDate: string | null;
  endDate: string | null;
}

export interface SplitEntryDraft {
  id: string;
  kind: 'expense' | 'settlement';
  paidByUserId: string;
  description: string;
  amountCents: number;
  date: string;
  shareMode: SplitShareMode;
  shares: { userId: string; cents?: number; pct?: number }[];
  originalCurrency?: string | null;
  originalCents?: number | null;
  /** a picture sets or replaces the photo, an empty text takes it off, absent leaves it */
  receipt?: string;
  sourceTxId?: string | null;
  sourceSpaceId?: string | null;
}

export interface SplitTransfer {
  fromUserId: string;
  toUserId: string;
  amountCents: number;
}

export interface SplitAnswer<T> {
  ok: boolean;
  status: number;
  body: T | null;
}

async function ask<T>(path: string, method = 'GET', body?: unknown): Promise<SplitAnswer<T> | null> {
  const res = await apiFetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(() => null);
  if (!res) return null;
  const parsed = res.ok ? ((await res.json().catch(() => null)) as T | null) : null;
  return { ok: res.ok, status: res.status, body: parsed };
}

const got = async <T>(call: Promise<SplitAnswer<T> | null>): Promise<T | null> => {
  const answer = await call;
  return answer?.ok ? answer.body : null;
};

/** `key`: for a change that is not harmless to do twice */
async function tell(path: string, method: string, body?: unknown, key?: string): Promise<ChangeOutcome> {
  return (await sendChange(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, key)).outcome;
}

export interface SplitsApi {
  list(): Promise<SplitSummary[] | null>;
  /** the event; 'gone' when it does not exist for the caller (deleted, or never theirs) */
  get(splitId: string): Promise<SplitDetail | 'gone' | null>;
  create(id: string, facts: SplitFacts, spaceId: string): Promise<ChangeOutcome>;
  update(splitId: string, facts: SplitFacts): Promise<ChangeOutcome>;
  attach(splitId: string, wiring: { spaceId?: string; eventId?: string | null }): Promise<ChangeOutcome>;
  leave(splitId: string, key: string): Promise<ChangeOutcome>;
  promote(splitId: string, userId: string): Promise<ChangeOutcome>;
  removeMember(splitId: string, userId: string, key: string): Promise<ChangeOutcome>;
  link(splitId: string): Promise<SplitLink | null>;
  newLink(splitId: string, options: SplitLinkOptions, key: string): Promise<{ outcome: ChangeOutcome; link: SplitLink | null }>;
  endLink(splitId: string): Promise<ChangeOutcome>;
  /** null = could not ask; 'gone' = the link does not work (any more) */
  peek(token: string): Promise<SplitPeek | 'gone' | null>;
  /** the caller's place after using a link; 'removed' = an owner took them out before */
  accept(token: string, spaceId: string): Promise<{ splitId: string | null; state: 'joined' | 'member' | 'waiting' } | 'gone' | 'removed' | null>;
  answerRequest(splitId: string, requestId: string, approve: boolean): Promise<ChangeOutcome>;
  inviteFriend(splitId: string, userId: string, key: string): Promise<ChangeOutcome>;
  cancelFriendInvite(splitId: string, inviteId: string): Promise<ChangeOutcome>;
  invitations(): Promise<SplitInvitation[] | null>;
  answerInvitation(inviteId: string, accept: boolean, key: string): Promise<ChangeOutcome>;
  addEntry(splitId: string, entry: SplitEntryDraft): Promise<ChangeOutcome>;
  changeEntry(splitId: string, entry: SplitEntryDraft): Promise<ChangeOutcome>;
  deleteEntry(splitId: string, entryId: string): Promise<ChangeOutcome>;
  receipt(splitId: string, entryId: string): Promise<string | null>;
  preview(splitId: string): Promise<SplitTransfer[] | null>;
  settle(splitId: string): Promise<ChangeOutcome>;
  reopen(splitId: string, key: string): Promise<ChangeOutcome>;
  paid(splitId: string, paymentId: string, paid: boolean): Promise<ChangeOutcome>;
  archive(splitId: string): Promise<ChangeOutcome>;
  /** `gone`: the event went at once (nobody else in it); else a countdown started */
  deleteEvent(splitId: string, key: string): Promise<{ outcome: ChangeOutcome; gone: boolean }>;
  keep(splitId: string): Promise<ChangeOutcome>;
}

const at = (splitId: string) => `/splits/${encodeURIComponent(splitId)}`;

export const serverSplits: SplitsApi = {
  list: () => got(ask<SplitSummary[]>('/splits')),
  get: async (splitId) => {
    const answer = await ask<SplitDetail>(at(splitId));
    if (answer?.status === 404) return 'gone';
    return answer?.ok ? answer.body : null;
  },
  create: (id, facts, spaceId) => tell('/splits', 'POST', { id, ...facts, spaceId }),
  update: (splitId, facts) => tell(at(splitId), 'PUT', facts),
  attach: (splitId, wiring) => tell(`${at(splitId)}/attach`, 'POST', wiring),
  leave: (splitId, key) => tell(`${at(splitId)}/leave`, 'POST', undefined, key),
  promote: (splitId, userId) => tell(`${at(splitId)}/members/${userId}/promote`, 'POST'),
  removeMember: (splitId, userId, key) => tell(`${at(splitId)}/members/${userId}`, 'DELETE', undefined, key),
  link: (splitId) => got(ask<SplitLink>(`${at(splitId)}/invites`)),
  newLink: async (splitId, options, key) => {
    const { outcome, response } = await sendChange(`${at(splitId)}/invites`, { method: 'POST', body: JSON.stringify(options) }, key);
    return { outcome, link: outcome === 'done' ? ((await response?.json()) as SplitLink) : null };
  },
  endLink: (splitId) => tell(`${at(splitId)}/invites`, 'DELETE'),
  peek: async (token) => {
    const answer = await ask<SplitPeek>(`/splits/invites/${encodeURIComponent(token)}`);
    if (answer?.status === 404) return 'gone';
    return answer?.ok ? answer.body : null;
  },
  accept: async (token, spaceId) => {
    const answer = await ask<{ splitId: string | null; state: 'joined' | 'member' | 'waiting' }>(`/splits/invites/${encodeURIComponent(token)}/accept`, 'POST', { spaceId });
    if (answer?.status === 404) return 'gone';
    if (answer?.status === 403) return 'removed';
    return answer?.ok ? answer.body : null;
  },
  answerRequest: (splitId, requestId, approve) => tell(`${at(splitId)}/requests/${requestId}/${approve ? 'approve' : 'refuse'}`, 'POST'),
  inviteFriend: (splitId, userId, key) => tell(`${at(splitId)}/friend-invites`, 'POST', { toUserId: userId }, key),
  cancelFriendInvite: (splitId, inviteId) => tell(`${at(splitId)}/friend-invites/${inviteId}`, 'DELETE'),
  invitations: () => got(ask<SplitInvitation[]>('/splits/friend-invites')),
  answerInvitation: (inviteId, accept, key) => tell(`/splits/friend-invites/${inviteId}/${accept ? 'accept' : 'decline'}`, 'POST', undefined, key),
  addEntry: (splitId, entry) => tell(`${at(splitId)}/entries`, 'POST', entry),
  changeEntry: (splitId, entry) => tell(`${at(splitId)}/entries/${encodeURIComponent(entry.id)}`, 'PUT', entry),
  deleteEntry: (splitId, entryId) => tell(`${at(splitId)}/entries/${encodeURIComponent(entryId)}`, 'DELETE'),
  receipt: async (splitId, entryId) => (await got(ask<{ image: string }>(`${at(splitId)}/entries/${encodeURIComponent(entryId)}/receipt`)))?.image ?? null,
  preview: (splitId) => got(ask<SplitTransfer[]>(`${at(splitId)}/settlement`)),
  settle: (splitId) => tell(`${at(splitId)}/settle`, 'POST'),
  reopen: (splitId, key) => tell(`${at(splitId)}/reopen`, 'POST', undefined, key),
  paid: (splitId, paymentId, paid) => tell(`${at(splitId)}/payments/${paymentId}/paid`, 'POST', { paid }),
  archive: (splitId) => tell(`${at(splitId)}/archive`, 'POST'),
  deleteEvent: async (splitId, key) => {
    const { outcome, response } = await sendChange(`${at(splitId)}/delete`, { method: 'POST' }, key);
    return { outcome, gone: outcome === 'done' && ((await response?.json()) as { deleted: boolean }).deleted };
  },
  keep: (splitId) => tell(`${at(splitId)}/delete`, 'DELETE'),
};
