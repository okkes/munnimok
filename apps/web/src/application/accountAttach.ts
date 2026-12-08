import { accountLinkId } from '@/domain/feedIds';
import { releaseAccountReferences } from './accountRelease';
import { logActivity } from './activity';
import { DEFAULT_HISTORY_MONTHS, isoMonthsAgo } from '@/features/spaces/spaceDefaults';
import { attachAccount, detachAccount, fetchSpaceLinks } from '@/features/accounts/feedGateway';
import type { ServerSpaceLink } from '@/features/accounts/feedGateway';
import { partyTypeOf } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import type { AccountLinkRow, AccountType } from '@/db/types';

// server first (access control lives there), then the synced accountLink mirror so offline devices render the change

export async function attachFeedToSpace(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  feedSpaceId: string,
  accountId: string,
  historyFrom?: string,
  /** #152: the SPACE-level type; absent keeps the account row's value */
  type?: AccountType,
): Promise<void> {
  // the override, then the space's history start, then the app default: never silently unlimited
  const from =
    historyFrom || (await store.get('space', spaceId))?.historyStartDate || isoMonthsAgo(DEFAULT_HISTORY_MONTHS);
  // #536: a type the feeding party states is nobody's to pick — whichever door attaches the account
  const linkType = partyTypeOf(await store.get('account', accountId)) ?? type;
  await attachAccount(spaceId, feedSpaceId, accountId, from, linkType);
  await repo.upsert('accountLink', spaceId, accountLinkId(spaceId, feedSpaceId), {
    feedSpaceId,
    accountId,
    historyFrom: from,
    archived: 0,
    ...(linkType ? { type: linkType } : {}),
  });
  void logActivity(store, repo, spaceId, 'attach', (await store.get('account', accountId))?.name);
}

/** a live account a bank connection feeds, one not synced here yet, a live statement import, a deleted one */
async function linkRank(store: StorageBackend, link: ServerSpaceLink): Promise<number> {
  const account = await store.get('account', link.accountId);
  if (!account) return 1;
  if (account.deleted !== 0) return 3;
  return account.source === 'camt053' ? 2 : 0;
}

// #238: the server keeps a link per account, a space shows one account per feed: two links for one feed (a statement
// import beside the bank's account) settle on one, else every start flipped the space between them
async function linkShownFor(store: StorageBackend, links: readonly ServerSpaceLink[], local: readonly AccountLinkRow[]): Promise<ServerSpaceLink | null> {
  const shown = new Set(local.map((l) => l.accountId));
  const ranked = await Promise.all(links.map(async (link) => ({ link, rank: await linkRank(store, link) })));
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(shown.has(b.link.accountId)) - Number(shown.has(a.link.accountId)) ||
      a.link.accountId.localeCompare(b.link.accountId),
  );
  // an account the device knows is deleted shows nothing: the space keeps what it has
  return ranked[0] && ranked[0].rank < 3 ? ranked[0].link : null;
}

// server links → local mirrors for attachments this client never saw: the bank-connect completion runs anonymously on
// the hosted page, so the server attaches but no device wrote the mirror and the account showed nowhere
export async function reconcileSpaceLinks(store: StorageBackend, repo: Repo, spaceId: string): Promise<number> {
  const server = await fetchSpaceLinks(spaceId);
  if (server.length === 0) return 0;
  const local = (await store.bySpace('accountLink', spaceId)).filter((l) => l.deleted === 0);
  const byFeed = new Map<string, ServerSpaceLink[]>();
  for (const link of server) byFeed.set(link.feedSpaceId, [...(byFeed.get(link.feedSpaceId) ?? []), link]);
  let mirrored = 0;
  for (const [feedSpaceId, links] of byFeed) {
    const localOfFeed = local.filter((l) => l.feedSpaceId === feedSpaceId);
    const link = await linkShownFor(store, links, localOfFeed);
    if (!link || localOfFeed.some((l) => l.accountId === link.accountId)) continue;
    // #305: copy the SERVER link's gate and type; minting a fresh historyFrom out-HLC'd the real attach op and ratcheted
    // the gate forward, hiding older shared transactions
    await repo.upsert('accountLink', spaceId, accountLinkId(spaceId, link.feedSpaceId), {
      feedSpaceId: link.feedSpaceId,
      accountId: link.accountId,
      historyFrom: link.historyFrom,
      type: link.type,
      ...(link.attachedByName ? { attachedByName: link.attachedByName } : {}),
      archived: link.archived ? (1 as const) : (0 as const),
    });
    mirrored++;
  }
  return mirrored;
}

export async function detachFeedFromSpace(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  feedSpaceId: string,
  accountId: string,
): Promise<void> {
  const serverLinks = await fetchSpaceLinks(spaceId);
  const serverLink = serverLinks.find((l) => l.feedSpaceId === feedSpaceId && l.accountId === accountId);
  if (serverLink) await detachAccount(spaceId, serverLink.id);
  const local = (await store.bySpace('accountLink', spaceId)).find(
    (l) => l.deleted === 0 && l.accountId === accountId && l.feedSpaceId === feedSpaceId,
  );
  if (local) await repo.remove('accountLink', spaceId, local.id);
  // #547: detaching takes the manual entries typed on the account: they were this space's alone
  for (const row of await store.bySpace('transaction', spaceId)) {
    if (row.deleted === 0 && row.accountId === accountId && !!row.enteredAt) await repo.remove('transaction', spaceId, row.id);
  }
  await releaseAccountReferences(store, repo, spaceId, accountId);
  void logActivity(store, repo, spaceId, 'detach', (await store.get('account', accountId))?.name);
}
