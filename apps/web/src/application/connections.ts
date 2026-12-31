import { useEffect, useRef } from 'react';
import { localToday } from './recurring';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { readSessionIdentity } from '@/app/session';
import { pullConnections, pushAllConnections, removeConnectionCipher } from './connectionSync';
import { ensureReceiptFeed, ensureScansFeed, ensureStoreFeed, myReceiptFeedId, myReceiptFeeds, myScansFeedId, SCANS_STORE, shareFeed, unshareFeed } from './storeFeed';
import { reevaluateSpace, useReceiptMatchTriggers } from './receiptMatching';
import { paymentsHolding, removeLinksTo } from './receiptLinks';
import { attachableReceiptsOf } from './receiptLinkRows';
import type { AttachableReceipts } from './receiptLinkRows';

import { logActivity } from './activity';
import { heldConnections, noteHeld } from './heldConnections';
import { dropRemoval, queueRemoval, relayAnswered, sendRemovals } from './connectionRemovals';
import { deleteReceipt } from './receiptFiles';
import type { PendingRemoval } from './connectionRemovals';
import { storeConnLinkId } from '@/domain/feedIds';
import { standsByOnly } from '@/domain/accountSources';
import { connectorApi } from '@/features/connectors/api';
import { forgetConnection, keepBundle, readBundle } from '@/features/connectors/bundles';
import { sayAllStored, shareAndSayStored } from '@/features/connectors/signInStored';
import { handOverCustody, settleQuestion, syncConnection } from '@/features/connectors/connectorSync';
import type { SyncOptions, SyncReport } from '@/features/connectors/connectorSync';
import type { ProviderManifest, SessionView } from '@/features/connectors/types';
import { fetchMyFeedIds } from '@/features/accounts/feedGateway';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import type { AccountRow, ConnectorConnRow, ReceiptRow, StoreConnLinkRow, StoreConnRow } from '@/db/types';

export { attachableReceiptsOf } from './receiptLinkRows';
export type { AttachableReceipts } from './receiptLinkRows';

// storeConn (synced, secret-free) + per-space storeConnLink + a DEVICE-ONLY connectorConn row holding the bundle;
// the relay keys receipts by connection id, so the id outlives re-logins (#367)
// #648: a connection's receipts are a feed of their own, a person's scans another; a space that includes a feed reads it

/** connections are a signed-in-user feature: demo/offline make zero network calls */
export const connectorsAvailable = (): boolean => readSessionIdentity()?.kind === 'user';

export interface ConnectionView {
  meta: StoreConnRow;
  /** this device's row — absent when the connection was made elsewhere */
  device?: ConnectorConnRow;
  hasBundle: boolean;
}

export function useConnectorConns(): ConnectorConnRow[] | undefined {
  const { store } = useData();
  return useQuery(store, async () => store.connectorConnAll(), []);
}

export const isEnded = (meta: Pick<StoreConnRow, 'status'>): boolean => meta.status === 'ended';

/** the connections that still import: an ended one only keeps its receipts */
const liveMetas = async (store: StorageBackend): Promise<StoreConnRow[]> =>
  (await store.allRows('storeConn')).filter((c) => c.deleted === 0 && !isEnded(c));

export function useStoreConnMetas(): StoreConnRow[] | undefined {
  const { store } = useData();
  return useQuery(store, () => liveMetas(store), []);
}

/** shops disconnected with their receipts kept: those can still be deleted */
export function useEndedConnections(): StoreConnRow[] | undefined {
  const { store } = useData();
  return useQuery(store, async () => (await store.allRows('storeConn')).filter((c) => c.deleted === 0 && isEnded(c)), []);
}

/** #445: the ids of the connections that still exist — what an account's `connectionId` is read against */
export function useLiveConnectionIds(): ReadonlySet<string> | undefined {
  const { store } = useData();
  return useQuery(
    store,
    async () => new Set((await liveMetas(store)).map((c) => c.id)),
    [],
  );
}

// ownership source for coverage (#445) and the shared badge (#305): /me/feeds when signed in
// (undefined offline: tell nothing rather than wrong); a demo/offline device holds nobody else's rows
export function useMyFeedIds(): ReadonlySet<string> | undefined {
  const { store } = useData();
  const syncing = connectorsAvailable();
  return useQuery(
    store,
    async () => {
      if (syncing) return fetchMyFeedIds().catch(() => undefined);
      return new Set((await store.allRows('account')).map((account) => account.spaceId));
    },
    [syncing],
  );
}

export function useSpaceStoreConnLinks(): StoreConnLinkRow[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => (await store.bySpace('storeConnLink', spaceId)).filter((l) => l.deleted === 0),
    [spaceId],
  );
}

export function useConnections(): ConnectionView[] | undefined {
  const { store } = useData();
  return useQuery(
    store,
    async () => {
      const metas = await liveMetas(store);
      const devices = new Map((await store.connectorConnAll()).map((d) => [d.id, d]));
      const views: ConnectionView[] = [];
      for (const meta of metas) {
        views.push({ meta, device: devices.get(meta.id), hasBundle: !!(await readBundle(store, meta.id)) });
      }
      return views.sort((a, b) => a.meta.displayName.localeCompare(b.meta.displayName));
    },
    [],
  );
}

const NONE_HELD: ReadonlySet<string> = new Set();

/** the person's own connections that wait for their word after a restore, as this device last heard it */
export function useHeldConnections(): ReadonlySet<string> {
  const { store } = useData();
  const signedIn = connectorsAvailable();
  return useQuery(store, async () => (signedIn ? heldConnections(store) : NONE_HELD), [signedIn], NONE_HELD);
}

export interface ConnectorAccountView {
  account: AccountRow;
  /** attachedBy: whose connection feeds it */
  attachedTo: { spaceId: string; name: string; attachedBy?: string }[];
}

export function useConnectorAccounts(): ConnectorAccountView[] | undefined {
  const { store } = useData();
  return useQuery(
    store,
    async () => {
      const accounts = (await store.allRows('account')).filter((a) => a.deleted === 0 && a.source === 'connector' && !a.archived);
      if (accounts.length === 0) return [];
      const spaces = new Map((await store.allRows('space')).filter((s) => s.deleted === 0).map((s) => [s.id, s.name]));
      const links = (await store.allRows('accountLink')).filter((l) => l.deleted === 0 && !l.archived);
      return accounts
        .map((account) => ({
          account,
          attachedTo: links
            .filter((l) => l.accountId === account.id && spaces.has(l.spaceId))
            .map((l) => ({ spaceId: l.spaceId, name: spaces.get(l.spaceId)!, attachedBy: l.attachedBy })),
        }))
        .sort((a, b) => a.account.name.localeCompare(b.account.name));
    },
    [],
  );
}

// several payments can share one receipt: the picker lists it under each and says where it already sits
export function useAttachableReceipts(): AttachableReceipts | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => attachableReceiptsOf(store, spaceId),
    [spaceId],
  );
}

/** #648: the spaces that read this identity's own scans */
export function useScansSpaces(): string[] | undefined {
  const { store } = useData();
  return useQuery(
    store,
    async () => {
      const feedId = myScansFeedId();
      if (!feedId) return [];
      return (await store.allRows('storeConnLink')).filter((l) => l.deleted === 0 && l.feedSpaceId === feedId).map((l) => l.spaceId);
    },
    [],
  );
}

export function useGlobalReceipts(): ReceiptRow[] | undefined {
  const { store } = useData();
  return useQuery(
    store,
    async () => {
      // #648: what the shops handed over and what the person scanned are one list
      const rows: ReceiptRow[] = [];
      for (const feedId of await myReceiptFeeds(store)) rows.push(...(await store.bySpace('receipt', feedId)).filter((r) => r.deleted === 0));
      rows.sort((a, b) => b.date.localeCompare(a.date));
      return rows;
    },
    [],
  );
}

export interface FetchedRange {
  count: number;
  /** yyyy-mm-dd, the oldest row */
  from: string;
  /** yyyy-mm-dd, the newest row */
  to: string;
}

const widen = (ranges: Record<string, FetchedRange>, connectionId: string, date: string) => {
  const day = date.slice(0, 10);
  const current = ranges[connectionId];
  if (!current) {
    ranges[connectionId] = { count: 1, from: day, to: day };
    return;
  }
  current.count += 1;
  if (day < current.from) current.from = day;
  if (day > current.to) current.to = day;
};

// derived from the rows themselves, so a card's "from … to …" is never a claim
async function receiptRanges(store: StorageBackend, ranges: Record<string, FetchedRange>): Promise<void> {
  for (const feedId of await myReceiptFeeds(store)) {
    for (const receipt of await store.bySpace('receipt', feedId)) {
      if (receipt.deleted === 0 && receipt.instanceId) widen(ranges, receipt.instanceId, receipt.date);
    }
  }
}

export const accountRangeKey = (accountId: string): string => `account:${accountId}`;

// per account: crediting every connection of a party with all its accounts put ING and ASN history under PayPal (#524)
async function bankRanges(store: StorageBackend, ranges: Record<string, FetchedRange>): Promise<void> {
  const accounts = (await store.allRows('account')).filter((a) => a.deleted === 0 && a.source === 'connector');
  for (const feed of new Set(accounts.map((a) => a.spaceId))) {
    const ids = new Set(accounts.filter((a) => a.spaceId === feed).map((a) => a.id));
    for (const tx of await store.bySpace('transaction', feed)) {
      if (tx.deleted === 0 && ids.has(tx.accountId)) widen(ranges, accountRangeKey(tx.accountId), tx.date);
    }
  }
}

export function mergedRange(ranges: Readonly<Record<string, FetchedRange>> | undefined, accountIds: readonly string[]): FetchedRange | undefined {
  let merged: FetchedRange | undefined;
  for (const id of accountIds) {
    const range = ranges?.[accountRangeKey(id)];
    if (!range) continue;
    merged = merged
      ? { count: merged.count + range.count, from: range.from < merged.from ? range.from : merged.from, to: range.to > merged.to ? range.to : merged.to }
      : { ...range };
  }
  return merged;
}

export function useFetchedRanges(): Record<string, FetchedRange> | undefined {
  const { store } = useData();
  return useQuery(
    store,
    async () => {
      const ranges: Record<string, FetchedRange> = {};
      await receiptRanges(store, ranges);
      await bankRanges(store, ranges);
      return ranges;
    },
    [],
  );
}

export interface AdoptArgs {
  manifest: ProviderManifest;
  /** the settled session view — its bundle is kept, its account tells duplicates */
  view: SessionView;
  connectionId: string;
  reconnect: boolean;
  label?: string;
}

export interface AdoptResult {
  connectionId: string;
  /** an existing connection looks like the SAME party account (warning) */
  duplicateOf?: string;
}

export interface ConnectionOps {
  /** no space inclusion: that is picked afterwards */
  adopt: (args: AdoptArgs) => Promise<AdoptResult>;
  rename: (connectionId: string, displayName: string) => Promise<void>;
  setIcon: (connectionId: string, icon: string | null) => Promise<void>;
  /** #648: its receipts go with it, from every payment they were on; with `keepReceipts` (#795) the connection only
   *  ends and stops importing, its receipts stay where they are */
  remove: (connectionId: string, options?: { keepReceipts?: boolean }) => Promise<void>;
  /** the owner still wants a connection that was on hold, and the server has it: the change log's line, and nothing waits here */
  noteKept: (connection: Pick<StoreConnRow, 'id' | 'displayName'>) => void;
  syncNow: (connectionId: string, options?: Pick<SyncOptions, 'onChallenge' | 'onProgress'>) => Promise<SyncReport>;
  /** server first: its grant is what lets a space's members read the connection's receipts — so it needs a network */
  setIncludedSpaces: (connectionId: string, spaceIds: string[]) => Promise<void>;
  /** #648: the spaces that read this person's own scans, picked the way a connection's are */
  setScansSpaces: (spaceIds: string[]) => Promise<void>;
  /** #648: how many payments lose their receipt when the connection goes, or (with spaces) when those spaces stop reading it */
  paymentsOn: (connectionId: string, spaceIds?: readonly string[]) => Promise<number>;
  /** #441 L1: yes keeps the failure picture for the people who run munni, no deletes it */
  answerReport: (connectionId: string, jobId: string, share: boolean) => Promise<void>;
  setReportFailures: (connectionId: string, always: boolean) => Promise<void>;
  /** older history that waits: the next sync fetches it instead of new transactions (on), or stays a regular one (off) */
  setOlderFirst: (connectionId: string, on: boolean) => Promise<void>;
}

const hashIdentity = async (provider: string, identity: string): Promise<string> => {
  const bytes = new TextEncoder().encode(`${provider}:${identity}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

const defaultName = (metas: readonly StoreConnRow[], base: string): string => {
  const taken = new Set(metas.filter((m) => m.deleted === 0).map((m) => m.displayName));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
  }
};

const metaOf = async (storage: StorageBackend, connectionId: string): Promise<StoreConnRow | undefined> =>
  (await storage.allRows('storeConn')).find((c) => c.id === connectionId && c.deleted === 0);

// one adoption per connection at a time: the relay hands a bundle to one reader and crossing reads must not
// overwrite each other's device row
const adopting = new Map<string, Promise<unknown>>();

function inTurn<T>(connectionId: string, work: () => Promise<T>): Promise<T> {
  const mine = (adopting.get(connectionId) ?? Promise.resolve()).catch(() => undefined).then(work);
  adopting.set(connectionId, mine);
  const done = () => {
    if (adopting.get(connectionId) === mine) adopting.delete(connectionId);
  };
  mine.then(done, done);
  return mine;
}

async function keepDeviceRow(storage: StorageBackend, connectionId: string, provider: string, view: SessionView): Promise<void> {
  const existing = await storage.connectorConnGet(connectionId);
  // #430: the same sign-in answered again leaves the row alone; rewriting it dropped the bundle the first answer brought
  if (existing?.sessionId === view.sessionId && existing.state === view.state) {
    if (view.credentialBundle && view.credentialBundle !== existing.credentialBundle) {
      await storage.connectorConnPut({ ...existing, credentialBundle: view.credentialBundle });
    }
    if (view.bundle) await keepBundle(storage, connectionId, { bundle: view.bundle, number: view.bundleNumber });
    return;
  }
  await storage.connectorConnPut({
    id: connectionId,
    provider,
    credentialBundle: view.credentialBundle ?? existing?.credentialBundle,
    sessionId: view.sessionId,
    state: view.state,
    refreshedAt: new Date().toISOString(),
    lastSyncAt: existing?.lastSyncAt,
    // the days still to fetch are the connection's, not the session's
    backfill: existing?.backfill,
    // the standing answer outlives the session (a re-login wiped it and the question came back); the old error and job do not
    reportFailures: existing?.reportFailures,
  });
  if (view.bundle) await keepBundle(storage, connectionId, { bundle: view.bundle, number: view.bundleNumber });
}

/** a sync whose answer tells whether the connection is on hold: refused for it, or let through */
async function syncAndHear(storage: StorageBackend, repo: Repo, connectionId: string, options: SyncOptions): Promise<SyncReport> {
  const report = await syncConnection(storage, repo, connectionId, options);
  if (report.status === 'held' || report.status === 'ok') await noteHeld(storage, connectionId, report.status === 'held').catch(() => undefined);
  return report;
}

export function useConnectionOps(): ConnectionOps {
  const { store: storage, repo, spaceId, engine } = useData();

  const allLinksOf = async (connectionId: string) =>
    (await storage.allRows('storeConnLink')).filter((l) => l.deleted === 0 && l.instanceId === connectionId);

  /** the spaces that read a feed become exactly these; a space this identity only reads keeps what it has (#505) */
  const setFeedSpaces = async (feedId: string, instanceId: string, spaceIds: readonly string[], shown: Pick<StoreConnLinkRow, 'store' | 'displayName' | 'icon'>) => {
    const current = await allLinksOf(instanceId);
    const currentIds = new Set(current.map((l) => l.spaceId));
    for (const id of spaceIds.filter((id) => !currentIds.has(id))) {
      await shareFeed(id, feedId);
      await repo.upsert('storeConnLink', id, storeConnLinkId(id, instanceId), { instanceId, ...shown, feedSpaceId: feedId });
      await reevaluateSpace(storage, repo, id, feedId);
      void logActivity(storage, repo, id, 'storeAttach', shown.displayName);
    }
    for (const link of current.filter((l) => !spaceIds.includes(l.spaceId))) {
      if (!repo.canWrite(link.spaceId)) continue;
      await unshareFeed(link.spaceId, feedId);
      // nothing of a receipt stays in a space that no longer reads it (#648); the server writes the same removals
      await removeLinksTo(repo, (held) => held.spaceId === link.spaceId && held.feedSpaceId === feedId);
      await repo.remove('storeConnLink', link.spaceId, link.id);
      void logActivity(storage, repo, link.spaceId, 'storeDetach', shown.displayName);
    }
  };

  const firstSync = (connectionId: string) => {
    void syncAndHear(storage, repo, connectionId, { engine }).catch(() => undefined);
  };

  const adoptOne = async ({ manifest, view, connectionId, reconnect, label }: AdoptArgs): Promise<AdoptResult> => {
    await keepDeviceRow(storage, connectionId, manifest.id, view);
    void shareAndSayStored(storage, connectionId);
    const known = await metaOf(storage, connectionId);
    // a connection that exists is signed in again — also when a new one's sign-in is answered a second time:
    // naming it afresh would call it "… 2" and report it as a duplicate of itself
    if (reconnect || known) {
      if (known) await repo.upsert('storeConn', known.spaceId, connectionId, { status: 'ok' });
      // an ended shop taken up again: its old binding must not be ended after the new one stands
      await dropRemoval(storage, connectionId);
      // a sign-in that went through is the owner's word on a connection that was on hold
      if (view.state === 'active') await noteHeld(storage, connectionId, false).catch(() => undefined);
      firstSync(connectionId);
      return { connectionId };
    }
    const feedId = await ensureStoreFeed(storage);
    if (!feedId) throw new Error('the store feed could not be registered');
    const metas = await liveMetas(storage);
    const externalId = view.providerAccount?.externalId;
    const providerAccountHash = externalId ? await hashIdentity(manifest.id, externalId) : undefined;
    const duplicateOf = providerAccountHash
      ? metas.find((m) => m.store === manifest.id && m.providerAccountHash === providerAccountHash)?.id
      : undefined;
    const displayName = label?.trim() || defaultName(metas, manifest.name);
    await repo.upsert('storeConn', feedId, connectionId, {
      store: manifest.id,
      kind: manifest.kind,
      displayName,
      providerAccountHash,
      connectedAt: localToday(),
      status: 'ok',
    });
    // a connection is the person's, not a space's: nothing joins a space by itself; a shop's spaces are picked after naming,
    // a bank's accounts are attached one by one on the space's accounts screen
    void logActivity(storage, repo, spaceId, 'storeConnect', displayName);
    firstSync(connectionId);
    return { connectionId, duplicateOf };
  };

  return {
    adopt: (args) => inTurn(args.connectionId, () => adoptOne(args)),
    rename: async (connectionId, displayName) => {
      const meta = await metaOf(storage, connectionId);
      const named = displayName.trim();
      if (!meta || !named) return;
      const links = await allLinksOf(connectionId);
      // one set: the line under the field says of a failed rename that nothing was changed
      await repo.together(async (tx) => {
        await tx.upsert('storeConn', meta.spaceId, connectionId, { displayName: named });
        // members render the snapshot on the link rows; #505: a space the person only reads keeps its snapshot
        for (const link of links) await tx.upkeep().upsert('storeConnLink', link.spaceId, link.id, { displayName: named });
      });
      void logActivity(storage, repo, spaceId, 'storeEdit', named);
    },
    setIcon: async (connectionId, icon) => {
      const meta = await metaOf(storage, connectionId);
      if (!meta) return;
      await repo.upsert('storeConn', meta.spaceId, connectionId, { icon: icon ?? (null as never) });
      for (const link of await allLinksOf(connectionId)) {
        await repo.upkeep().upsert('storeConnLink', link.spaceId, link.id, { icon: icon ?? (null as never) });
      }
      void logActivity(storage, repo, spaceId, 'storeEdit', meta.displayName);
    },
    remove: async (connectionId, options) => {
      const relay = await endAtRelay(storage, connectionId);
      await noteHeld(storage, connectionId, false).catch(() => undefined);
      // #648: the receipts live in the connection's own feed and go with it — off every payment they were on, in
      // every space; the server erases the feed and tells the other members' devices
      const meta = await metaOf(storage, connectionId);
      if (options?.keepReceipts && meta) {
        await endConnection(storage, repo, meta, relay);
        void logActivity(storage, repo, spaceId, 'storeEnd', meta.displayName);
        return;
      }
      const feedId = myReceiptFeedId(connectionId);
      if (feedId) await dropFeedReceipts(storage, repo, feedId);
      if (meta) await repo.remove('storeConn', meta.spaceId, connectionId);
      for (const link of await allLinksOf(connectionId)) {
        await repo.upkeep().remove('storeConnLink', link.spaceId, link.id);
      }
      // queued once the receipts' removals are: the feed is erased only after those reached the server
      if (relay || feedId) await queueRemoval(storage, { connectionId, ...(relay ? { relay } : {}), ...(feedId ? { feedId } : {}) });
      void (engine?.syncAll() ?? Promise.resolve()).catch(() => undefined).then(() => sendRemovals(storage)).catch(() => undefined);
      await forgetConnection(storage, connectionId);
      void removeConnectionCipher(storage, connectionId).catch(() => undefined);
      void logActivity(storage, repo, spaceId, (meta?.kind ?? 'store') === 'store' ? 'storeDelete' : 'storeRemove', meta?.displayName);
    },
    noteKept: ({ id, displayName }) => {
      void noteHeld(storage, id, false).catch(() => undefined);
      void logActivity(storage, repo, spaceId, 'storeKeep', displayName);
    },
    syncNow: (connectionId, options) => syncAndHear(storage, repo, connectionId, { engine, ...options }),
    answerReport: async (connectionId, jobId, share) => {
      const row = await storage.connectorConnGet(connectionId);
      const provider = row?.provider ?? (await metaOf(storage, connectionId))?.store;
      if (!provider) return;
      // a question the relay no longer holds has lapsed by itself: nothing to say about that
      await (share ? connectorApi.shareArtifacts(provider, jobId) : connectorApi.declineArtifacts(provider, jobId)).catch(() => undefined);
      await settleQuestion(storage, connectionId, jobId);
    },
    setReportFailures: async (connectionId, always) => {
      const row = await storage.connectorConnGet(connectionId);
      if (row) await storage.connectorConnPut({ ...row, reportFailures: always || undefined });
    },
    setOlderFirst: async (connectionId, on) => {
      const row = await storage.connectorConnGet(connectionId);
      if (!row?.backfill) return;
      const { first: _was, ...rest } = row.backfill;
      await storage.connectorConnPut({ ...row, backfill: on ? { ...rest, first: true } : rest });
    },
    setIncludedSpaces: async (connectionId, spaceIds) => {
      const meta = await metaOf(storage, connectionId);
      const feedId = meta ? await ensureReceiptFeed(storage, connectionId) : null;
      if (!meta || !feedId) return;
      await setFeedSpaces(feedId, connectionId, spaceIds, { store: meta.store, displayName: meta.displayName, icon: meta.icon });
    },
    setScansSpaces: async (spaceIds) => {
      const feedId = await ensureScansFeed(storage);
      if (feedId) await setFeedSpaces(feedId, feedId, spaceIds, { store: SCANS_STORE, displayName: '' });
    },
    paymentsOn: async (connectionId, spaceIds) => {
      const feedId = myReceiptFeedId(connectionId);
      if (!feedId) return 0;
      return paymentsHolding(storage, (link) => link.feedSpaceId === feedId && (!spaceIds || spaceIds.includes(link.spaceId)));
    },
  };
}

const KEEP_ALIVE_MS = 12 * 60 * 60 * 1000;
/** post-bank-sync receipt pull, at most once per connection per interval (R4) */
const AUTO_SYNC_MS = 15 * 60 * 1000;

// the connection stays in its feed as ended: its receipts stay readable through the spaces' links, nothing imports
// it, and the sign-in is gone here; the relay's binding is ended as a removal's is
/** ends the connection at the relay and gives what is still owed there: nothing once it answered */
async function endAtRelay(storage: StorageBackend, connectionId: string): Promise<PendingRemoval['relay']> {
  const device = await storage.connectorConnGet(connectionId);
  if (device?.sessionId) {
    // the first try signs out at the party with the bundle; one that does not get through is sent again without it
    const bundle = await readBundle(storage, connectionId);
    const ended = await connectorApi.disconnect(device.provider, device.sessionId, bundle, connectionId).then(() => true, relayAnswered);
    return ended ? undefined : { provider: device.provider, sessionId: device.sessionId };
  }
  // made on another device: the relay's binding is ended by connection id, without a bundle (that custody is not ours to hand over)
  return connectorsAvailable() ? 'lookup' : undefined;
}

/** a feed's receipts go off every payment they were on, with their files */
async function dropFeedReceipts(storage: StorageBackend, repo: Repo, feedId: string): Promise<void> {
  await removeLinksTo(repo, (link) => link.feedSpaceId === feedId);
  for (const receipt of await storage.bySpace('receipt', feedId)) {
    if (receipt.deleted === 0) await deleteReceipt(repo, receipt);
  }
}

async function endConnection(storage: StorageBackend, repo: Repo, meta: StoreConnRow, relay: PendingRemoval['relay']): Promise<void> {
  await repo.upsert('storeConn', meta.spaceId, meta.id, { status: 'ended' });
  if (relay) await queueRemoval(storage, { connectionId: meta.id, relay });
  await forgetConnection(storage, meta.id);
  void removeConnectionCipher(storage, meta.id).catch(() => undefined);
  void sendRemovals(storage).catch(() => undefined);
}

/** a connection ended on another device: this one forgets its own sign-in for it */
async function forgetEnded(storage: StorageBackend): Promise<void> {
  const ended = new Set((await storage.allRows('storeConn')).filter((c) => c.deleted === 0 && isEnded(c)).map((c) => c.id));
  for (const row of await storage.connectorConnAll()) {
    if (!ended.has(row.id)) continue;
    await forgetConnection(storage, row.id);
    await removeConnectionCipher(storage, row.id).catch(() => undefined);
  }
}

async function syncDue(storage: StorageBackend, repo: Repo, dueMs: number, options: SyncOptions): Promise<void> {
  await forgetEnded(storage);
  const accounts = await storage.allRows('account');
  for (const row of await storage.connectorConnAll()) {
    if (row.state !== 'active') continue;
    // a job accepted earlier and never collected is due now, whatever the clock says
    if (row.lastSyncAt && !row.pendingJob && Date.now() - Date.parse(row.lastSyncAt) < dueMs) continue;
    // a connection that only stands by keeps none of its rows: a sync would cost the bank a fetch for nothing
    if (standsByOnly(row.id, accounts)) continue;
    if (!(await readBundle(storage, row.id))) continue;
    await syncAndHear(storage, repo, row.id, options).catch(() => undefined);
  }
}

// R4: receipts follow the bank: once per app open, then after each clean sync cycle, due connections re-pull;
// a question a party asks meanwhile waits for the hub
export function useConnectionKeepAlive(): void {
  const { store: storage, repo, engine } = useData();
  const ran = useRef(false);
  const lastAuto = useRef(0);
  // a sync cycle that brought new rows asks the matcher for a pass, so proposals stand before the review opens
  useReceiptMatchTriggers();

  useEffect(() => {
    if (ran.current || !connectorsAvailable() || !navigator.onLine) return;
    ran.current = true;
    void (async () => {
      // E2EE sync (opt-in): adopt fresher sibling bundles first, publish what this device rotated afterwards
      await pullConnections(storage).catch(() => undefined);
      await handOverCustody(storage).catch(() => undefined);
      await syncDue(storage, repo, KEEP_ALIVE_MS, { engine });
      await pushAllConnections(storage).catch(() => undefined);
      // what this device stored just before it was closed, and could not say any more
      await sayAllStored(storage).catch(() => undefined);
    })().catch(() => undefined); // best-effort: a closed db or offline hop must not throw
  }, [storage, repo, engine]);

  // a removed connection's requests that did not get through are sent again after every clean round
  useEffect(() => {
    if (!engine) return;
    void sendRemovals(storage).catch(() => undefined);
    return engine.onStatus((status) => {
      if (status === 'idle') void sendRemovals(storage).catch(() => undefined);
    });
  }, [engine, storage]);

  useEffect(() => {
    if (!engine || !connectorsAvailable()) return;
    return engine.onStatus((status) => {
      // 'idle' = a sync cycle just finished cleanly (fresh bank txs in)
      if (status !== 'idle') return;
      if (Date.now() - lastAuto.current < AUTO_SYNC_MS) return;
      lastAuto.current = Date.now();
      void syncDue(storage, repo, AUTO_SYNC_MS, { engine }).catch(() => undefined);
    });
  }, [engine, storage, repo]);
}
