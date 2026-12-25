import { readSessionIdentity } from '@/app/session';
import type { StorageBackend } from '@/db/backend';
import { apiFetch } from '@/lib/api';

type Meta = Pick<StorageBackend, 'metaGet' | 'metaPut' | 'metaDelete'>;

export const PROFILE_META_KEY = 'profile';
/** a profile edit the account has not taken yet: kept on the device across restarts until it has */
export const PROFILE_PENDING_KEY = 'profilePending';

export interface LocalProfile {
  name?: string;
  picture?: string;
  /** ISO country of use — tunes category prediction */
  country?: string;
  /** ISO 4217 display currency (currency plan CD3); absent = as recorded */
  displayCurrency?: string;
}

/** the body of PUT /me: a field left out is left alone by the server, displayCurrency '' clears it */
export interface ProfileWrite {
  displayName: string;
  picture?: string;
  country?: string;
  displayCurrency?: string;
}

export interface MeAnswer {
  userId: string;
  displayName: string | null;
  picture: string | null;
  country?: string | null;
  displayCurrency?: string | null;
}

/** saved: kept here and, for an account, taken by it; local: kept here, sent when back online; refused: the account
 *  will not take it; failed: this device could not keep it */
export type ProfileSaveState = 'saved' | 'local' | 'refused' | 'failed';

async function readPending(store: Meta): Promise<ProfileWrite | null> {
  const value = (await store.metaGet(PROFILE_PENDING_KEY))?.value as ProfileWrite | undefined;
  return value && typeof value.displayName === 'string' ? value : null;
}

/** the Settings-header copy of a /me payload; null when there is nothing worth storing */
export function profileMetaCopy(me: Omit<MeAnswer, 'userId'>): LocalProfile | null {
  if (!me.displayName && !me.picture) return null;
  return {
    name: me.displayName ?? '',
    picture: me.picture ?? undefined,
    // country and display currency ride along: the refresh once overwrote the copy without them
    country: me.country ?? undefined,
    displayCurrency: me.displayCurrency ?? undefined,
  };
}

function withPending(me: MeAnswer, pending: ProfileWrite | null): MeAnswer {
  if (!pending) return me;
  return {
    ...me,
    displayName: pending.displayName,
    picture: pending.picture ?? me.picture,
    country: pending.country ?? me.country ?? null,
    displayCurrency: pending.displayCurrency === undefined ? (me.displayCurrency ?? null) : pending.displayCurrency || null,
  };
}

/** writes what the account holds into the device copy; a field with an unsent edit keeps the edit. Returns what stands */
export async function adoptServerProfile(store: Meta, me: MeAnswer): Promise<MeAnswer> {
  const standing = withPending(me, await readPending(store));
  const copy = profileMetaCopy(standing);
  if (copy) await store.metaPut(PROFILE_META_KEY, copy);
  return standing;
}

type Outcome = { kind: 'taken'; me: MeAnswer | null } | { kind: 'later' } | { kind: 'refused' };

// a 401 waits for a sign-in, 408/429 for a quieter moment and 426 for an updated app: each is worth sending again
const SENT_AGAIN = new Set([401, 408, 426, 429]);

async function send(body: ProfileWrite): Promise<Outcome> {
  const res = await apiFetch('/me', { method: 'PUT', body: JSON.stringify(body) }).catch(() => null);
  if (!res) return { kind: 'later' };
  if (res.ok) return { kind: 'taken', me: (await res.json().catch(() => null)) as MeAnswer | null };
  if (res.status >= 500 || SENT_AGAIN.has(res.status)) return { kind: 'later' };
  return { kind: 'refused' };
}

async function settle(store: Meta, sent: ProfileWrite, outcome: Outcome, before: LocalProfile | undefined): Promise<ProfileSaveState> {
  if (outcome.kind === 'later') return 'local';
  // an edit made while this one was out stays pending: only the mark of what was sent goes
  const same = JSON.stringify(await readPending(store)) === JSON.stringify(sent);
  if (same) await store.metaDelete(PROFILE_PENDING_KEY);
  if (outcome.kind === 'taken') {
    if (outcome.me) await adoptServerProfile(store, outcome.me);
    return 'saved';
  }
  // a refusal is not sent again: the device goes back to what the account holds
  if (same) {
    const res = await apiFetch('/me').catch(() => null);
    const me = res?.ok ? ((await res.json().catch(() => null)) as MeAnswer | null) : null;
    if (me) await adoptServerProfile(store, me);
    else if (before) await store.metaPut(PROFILE_META_KEY, before);
    else await store.metaDelete(PROFILE_META_KEY);
  }
  return 'refused';
}

function within(answer: Promise<ProfileSaveState>, ms: number): Promise<ProfileSaveState> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('local'), ms);
    void answer.then((state) => {
      clearTimeout(timer);
      resolve(state);
    });
  });
}

/** keeps a profile edit on this device first, marked as still to send when `send`, then offers it to the account.
 *  `waitMs`: past it the answer is 'local' and the request finishes on its own */
export async function saveProfile(
  store: Meta,
  edit: ProfileWrite,
  opts: { send: boolean; waitMs?: number },
): Promise<ProfileSaveState> {
  let before: LocalProfile | undefined;
  let body: ProfileWrite = edit;
  try {
    before = (await store.metaGet(PROFILE_META_KEY))?.value as LocalProfile | undefined;
    const copy: LocalProfile = {
      ...before,
      name: edit.displayName,
      ...(edit.picture === undefined ? {} : { picture: edit.picture }),
      ...(edit.country === undefined ? {} : { country: edit.country }),
      ...(edit.displayCurrency === undefined ? {} : { displayCurrency: edit.displayCurrency || undefined }),
    };
    await store.metaPut(PROFILE_META_KEY, copy);
    if (opts.send) {
      // an earlier unsent edit of another field goes out with this one
      body = { ...(await readPending(store)), ...edit };
      try {
        await store.metaPut(PROFILE_PENDING_KEY, body);
      } catch (err) {
        await store.metaPut(PROFILE_META_KEY, before).catch(() => undefined);
        throw err;
      }
    }
  } catch {
    return 'failed';
  }
  if (!opts.send) return 'saved';
  const answer = send(body)
    .then((outcome) => settle(store, body, outcome, before))
    .catch((): ProfileSaveState => 'local');
  return opts.waitMs === undefined ? answer : within(answer, opts.waitMs);
}

/** offers an unsent profile edit to the account again; its mark goes once the account took or refused it */
export async function resendPendingProfile(store: Meta): Promise<ProfileSaveState | null> {
  if (readSessionIdentity()?.kind !== 'user') return null;
  const pending = await readPending(store);
  if (!pending) return null;
  return settle(store, pending, await send(pending), undefined);
}
