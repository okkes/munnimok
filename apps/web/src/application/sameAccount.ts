import { readSessionIdentity } from '@/app/session';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow } from '@/db/types';
import { couldBeOne, mayBeAsked, pairKeyOf, sameAccountEvidence } from '@/domain/sameAccount';
import type { AccountSide, PartyNaming, SameAccountEvidence } from '@/domain/sameAccount';
import { bornAtMs, sameAccountAnswerId, userStateSpaceId } from '@/domain/userState';
import { accountRows } from './accountMerge';

// "Is this the same account as …?" (q7): asked once per pair, never answered by munni. The answer is the person's own and
// follows them to every device: a row in their private state space; a device without an account keeps it here only

export type SameAccountAnswer = 'no' | 'later';

const ANSWERS_META = 'sameAccountAnswers';
/** when this device began asking: an account that arrived later is asked about as it lands, an older pair on All accounts */
const SINCE_META = 'sameAccountSince';
const INSIGHT_PREFIX = 'sameAccount:';

const stateSpaceId = (): string | null => {
  const identity = readSessionIdentity();
  return identity?.kind === 'user' ? userStateSpaceId(identity.sub) : null;
};

/** every pair the person answered */
export async function readSameAccountAnswers(store: StorageBackend): Promise<Map<string, SameAccountAnswer>> {
  const space = stateSpaceId();
  if (!space) {
    const kept = (await store.metaGet(ANSWERS_META))?.value as Record<string, SameAccountAnswer> | undefined;
    return new Map(Object.entries(kept ?? {}));
  }
  const out = new Map<string, SameAccountAnswer>();
  for (const row of await store.bySpace('insightDismiss', space)) {
    if (row.deleted === 0 && row.insightId.startsWith(INSIGHT_PREFIX)) out.set(row.insightId.slice(INSIGHT_PREFIX.length), row.answer ?? 'no');
  }
  return out;
}

export async function answerSameAccount(store: StorageBackend, repo: Repo, pairKey: string, answer: SameAccountAnswer): Promise<void> {
  const space = stateSpaceId();
  if (space) {
    await repo.upsert('insightDismiss', space, sameAccountAnswerId(pairKey), { insightId: `${INSIGHT_PREFIX}${pairKey}`, answer });
    return;
  }
  const kept = ((await store.metaGet(ANSWERS_META))?.value as Record<string, SameAccountAnswer> | undefined) ?? {};
  await store.metaPut(ANSWERS_META, { ...kept, [pairKey]: answer });
}

/** the first look on this device starts the clock; pairs older than it are asked on All accounts, never as they land */
export async function startAskingSince(store: StorageBackend, now = Date.now()): Promise<void> {
  if ((await store.metaGet(SINCE_META)) === undefined) await store.metaPut(SINCE_META, now);
}

export interface SameAccountQuestion {
  key: string;
  /** the account that arrived later: "is this the same account as `other`?" */
  account: AccountRow;
  other: AccountRow;
  evidence: SameAccountEvidence;
  /** asked before, and to be asked once more from the account's sheet */
  later: boolean;
  /** arrived after this device began asking: asked as it lands, not on the list */
  fresh: boolean;
}

const bornOf = (account: AccountRow): number => bornAtMs(account.fieldVersions);

/** newer first: the account a second source just brought is the one asked about */
function ordered(a: AccountRow, b: AccountRow): [AccountRow, AccountRow] {
  const order = bornOf(a) - bornOf(b) || a.id.localeCompare(b.id);
  return order >= 0 ? [a, b] : [b, a];
}

/** the pairs of `held` — accounts this person holds — that look like one account and were not answered "no" */
export async function sameAccountQuestions(store: StorageBackend, held: readonly AccountRow[], naming: PartyNaming): Promise<SameAccountQuestion[]> {
  const askable = held.filter(mayBeAsked);
  if (askable.length < 2) return [];
  const answers = await readSameAccountAnswers(store);
  const since = (await store.metaGet(SINCE_META))?.value as number | undefined;
  const sides = new Map<string, AccountSide>();
  const sideOf = async (account: AccountRow): Promise<AccountSide> => {
    const known = sides.get(account.id);
    if (known) return known;
    const side = { account, rows: await accountRows(store, account) };
    sides.set(account.id, side);
    return side;
  };
  const out: SameAccountQuestion[] = [];
  for (const [i, first] of askable.entries()) {
    for (const second of askable.slice(i + 1)) {
      const key = pairKeyOf(first.id, second.id);
      if (answers.get(key) === 'no' || !couldBeOne(first, second)) continue;
      const [account, other] = ordered(first, second);
      const evidence = sameAccountEvidence(await sideOf(account), await sideOf(other), naming);
      if (!evidence) continue;
      out.push({ key, account, other, evidence, later: answers.get(key) === 'later', fresh: since !== undefined && bornOf(account) > since });
    }
  }
  return out;
}
