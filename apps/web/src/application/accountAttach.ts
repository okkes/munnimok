import { accountLinkId, normalizeIban } from '@/domain/feedIds';
import { releaseAccountReferences } from './accountRelease';
import { logActivity } from './activity';
import { DEFAULT_HISTORY_MONTHS, isoMonthsAgo } from '@/features/spaces/spaceDefaults';
import { AttachRefused, attachAccount, detachAccount, fetchSpaceLinks } from '@/features/accounts/feedGateway';
import type { ServerSpaceLink } from '@/features/accounts/feedGateway';
import { FOLD_DEPTH, partyTypeOf } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import type { AccountLinkRow, AccountRow, AccountType } from '@/db/types';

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

// a space made moments ago is still on its way to the server, which refuses an attach into a space it has not heard of
// (403): the round that carries the space is waited for, then the attach is asked once more
export async function attachOnceSpaceArrived(
  engine: { catchUp(): Promise<boolean> } | null,
  attach: () => Promise<void>,
  onWait: () => void,
): Promise<void> {
  try {
    await attach();
  } catch (error) {
    if (!engine || !(error instanceof AttachRefused) || error.status !== 403) throw error;
    onWait();
    if (!(await engine.catchUp())) throw error;
    await attach();
  }
}

/** #238: the server's attachment of a space moves to another account of the same feed, with the link's gate and type */
export async function moveServerAttachment(store: StorageBackend, link: AccountLinkRow, toAccountId: string): Promise<void> {
  const from = link.historyFrom || (await store.get('space', link.spaceId))?.historyStartDate || isoMonthsAgo(DEFAULT_HISTORY_MONTHS);
  await attachAccount(link.spaceId, link.feedSpaceId, toAccountId, from, partyTypeOf(await store.get('account', toAccountId)) ?? link.type);
  for (const stale of await fetchSpaceLinks(link.spaceId)) {
    if (stale.feedSpaceId === link.feedSpaceId && stale.accountId === link.accountId) await detachAccount(link.spaceId, stale.id);
  }
}

// #238: a merge that never reached the server left a start to put the link back on the deleted import account; the live
// account of the same feed and IBAN takes it again (the bank's first). The server follows at the next start's mirror
export async function reattachMergedAccounts(store: StorageBackend, repo: Repo): Promise<number> {
  let reattached = 0;
  for (const space of (await store.allRows('space')).filter((s) => s.deleted === 0 && !!s.kind && repo.canWrite(s.id))) {
    for (const link of await store.bySpace('accountLink', space.id)) {
      if (link.deleted !== 0) continue;
      const twin = await liveTwinOf(store, link);
      if (!twin) continue;
      await repo.upsert('accountLink', space.id, link.id, { accountId: twin.id });
      reattached++;
    }
  }
  return reattached;
}

async function liveTwinOf(store: StorageBackend, link: AccountLinkRow): Promise<AccountRow | undefined> {
  const gone = await store.get('account', link.accountId);
  if (!gone || gone.deleted === 0 || !gone.iban) return undefined;
  const iban = normalizeIban(gone.iban);
  const live = (await store.bySpace('account', link.feedSpaceId)).filter(
    (a) => a.deleted === 0 && a.id !== gone.id && !!a.iban && normalizeIban(a.iban) === iban,
  );
  return live.find((a) => a.source !== 'camt053') ?? (live.length === 1 ? live[0] : undefined);
}

/** the account's merges lead to one the space shows, however many merges on */
async function mergedIntoShown(store: StorageBackend, account: AccountRow, shown: ReadonlySet<string>): Promise<boolean> {
  let next = account.mergedInto ?? undefined;
  for (let step = 0; next && step < FOLD_DEPTH; step++) {
    if (shown.has(next)) return true;
    next = (await store.get('account', next))?.mergedInto ?? undefined;
  }
  return false;
}

/** a live account a bank connection feeds, one not synced here yet, a live statement import, a deleted one */
async function linkRank(store: StorageBackend, link: ServerSpaceLink, shown: ReadonlySet<string>): Promise<number> {
  const account = await store.get('account', link.accountId);
  if (!account) return 1;
  if (account.deleted !== 0) return 3;
  // the space already shows the account this one was merged into: it is a merge ahead of the server, not a link to mirror
  if (await mergedIntoShown(store, account, shown)) return 3;
  return account.source === 'camt053' ? 2 : 0;
}

// #238: the server keeps a link per account, a space shows one account per feed: two links for one feed (a statement
// import beside the bank's account) settle on one, else every start flipped the space between them
async function linkShownFor(store: StorageBackend, links: readonly ServerSpaceLink[], local: readonly AccountLinkRow[]): Promise<ServerSpaceLink | null> {
  const shown = new Set(local.map((l) => l.accountId));
  const ranked = await Promise.all(links.map(async (link) => ({ link, rank: await linkRank(store, link, shown) })));
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(shown.has(b.link.accountId)) - Number(shown.has(a.link.accountId)) ||
      a.link.accountId.localeCompare(b.link.accountId),
  );
  // an account the device knows is deleted, or merged into the one the space shows, shows nothing: the space keeps what it has
  return ranked[0] && ranked[0].rank < 3 ? ranked[0].link : null;
}

// #238: a merge that never reached the server left it only the deleted account's links: the live account the space shows
// takes their place there, or a fresh device would mirror a dead link back. A feed's non-owner is refused, which is fine
async function takeDeadLinksOver(store: StorageBackend, spaceId: string, dead: readonly ServerSpaceLink[], localOfFeed: readonly AccountLinkRow[]): Promise<void> {
  const shown = localOfFeed[0];
  const account = shown ? await store.get('account', shown.accountId) : undefined;
  if (!shown || account?.deleted !== 0 || account.spaceId !== shown.feedSpaceId) return;
  await attachAccount(spaceId, shown.feedSpaceId, account.id, shown.historyFrom || dead[0].historyFrom, partyTypeOf(account) ?? shown.type ?? dead[0].type);
  for (const link of dead) await detachAccount(spaceId, link.id);
}

// a merge across two feeds leaves the server to attach the staying account beside the old one's link; a device that got
// the merge by sync alone asks for it, or the space's other members never read that account. A feed's non-owner is refused
async function attachMergedInto(store: StorageBackend, spaceId: string, server: readonly ServerSpaceLink[], local: readonly AccountLinkRow[]): Promise<void> {
  const onServer = new Set(server.map((link) => link.accountId));
  for (const link of server) {
    const old = await store.get('account', link.accountId);
    if (old?.deleted !== 0 || !old.mergedInto) continue;
    for (const shown of local.filter((l) => l.feedSpaceId !== link.feedSpaceId && !onServer.has(l.accountId))) {
      const stay = await store.get('account', shown.accountId);
      if (stay?.deleted !== 0 || !(await mergedIntoShown(store, old, new Set([stay.id])))) continue;
      await attachAccount(spaceId, shown.feedSpaceId, stay.id, shown.historyFrom || link.historyFrom, partyTypeOf(stay) ?? shown.type ?? link.type);
      onServer.add(stay.id);
    }
  }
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
    if (!link) await takeDeadLinksOver(store, spaceId, links, localOfFeed).catch(() => undefined);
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
  await attachMergedInto(store, spaceId, server, local).catch(() => undefined);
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
  // the synced row goes only with the server's link: alone it would hide from everyone an account the space still reads
  if (serverLink && !(await detachAccount(spaceId, serverLink.id))) throw new Error('detach refused');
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
