import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { historyTransactions, writeTxTransform } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { AccountLinkRow, ReceiptLinkRow, TransactionRow, TxMetaRow } from '@/db/types';
import { txMetaId } from '@/domain/feedIds';
import { reconcilePlan } from '@/domain/reconcile';
import type { ReconcileMatch, ReconcilePlan } from '@/domain/reconcile';
import { moveServerAttachment } from './accountAttach';
import { repointAccountReferences } from './accountRelease';
import { logActivity } from './activity';
import { isLinkedTo, linkedTxIds } from './receiptLinks';
import { handStoryOver } from './reservedCarry';

// the connection is the truth: matched imports hand their edits to the truth row (unless opted out),
// then every judged import inside the coverage is deleted; pre-coverage history survives

export async function buildReconcilePlan(
  store: StorageBackend,
  accountId: string,
): Promise<ReconcilePlan | null> {
  const rows = (await store.allRows('transaction')).filter((t) => t.deleted === 0 && t.accountId === accountId);
  if (rows.length === 0) return null;
  return reconcilePlan(rows);
}

/** spans both accounts of the pair; the classifier splits the union by row provenance */
export async function buildMergePlan(
  store: StorageBackend,
  importedAccountId: string,
  bankAccountId: string,
): Promise<ReconcilePlan | null> {
  const rows = (await store.allRows('transaction')).filter(
    (t) => t.deleted === 0 && (t.accountId === importedAccountId || t.accountId === bankAccountId),
  );
  if (rows.length === 0) return null;
  return reconcilePlan(rows);
}

/** what a space holds on a row: the row itself when it is the space's own, else its overlay */
async function storyIn(store: StorageBackend, spaceId: string, row: TransactionRow): Promise<TxMetaRow | TransactionRow | undefined> {
  if (row.spaceId === spaceId) return row;
  const meta = await store.get('txMeta', txMetaId(spaceId, row.id));
  return meta?.deleted === 0 ? meta : undefined;
}

type SpaceViews = (spaceId: string) => Promise<SpaceTx[]>;

// the whole history, not the dated view: a pair or a refund before the space's start still names the import
function spaceViews(store: StorageBackend): SpaceViews {
  const views = new Map<string, Promise<SpaceTx[]>>();
  return (spaceId) => {
    let view = views.get(spaceId);
    if (!view) {
      view = historyTransactions(store, spaceId);
      views.set(spaceId, view);
    }
    return view;
  };
}

// #238: the shared hand-over moves the story with its counter legs, pairs and references (a raw copy lost them)
async function migrateMatch(store: StorageBackend, repo: Repo, match: ReconcileMatch, spaceIds: string[], views: SpaceViews): Promise<void> {
  const { imported, linked } = match;
  for (const spaceId of spaceIds) {
    // before the hand-over: a receipt naming both rows keeps one of them
    for (const link of (await store.bySpace('receiptLink', spaceId)).filter((l) => l.deleted === 0 && isLinkedTo(l, imported.id))) {
      await repo.upsert('receiptLink', spaceId, link.id, repointedLink(link, imported.id, linked.id));
    }
    const story = await storyIn(store, spaceId, imported);
    const before = await storyIn(store, spaceId, linked);
    // the import's review verdict travels: an import never reviewed (no overlay, an explicit 1, or one silent about review)
    // must not come out reviewed because the bank row wore a prediction overlay claiming 0; the category may stay (#311)
    const needsReview = story?.needsReview === 0 ? 0 : 1;
    const toFeedSpaceId = linked.spaceId === spaceId ? undefined : linked.spaceId;
    await handStoryOver(store, repo, spaceId, { from: imported, story, to: linked, toFeedSpaceId, needsReview }, await views(spaceId));
    const after = await storyIn(store, spaceId, linked);
    if ((story || before?.needsReview === 0) && (after?.needsReview ?? 1) !== needsReview) {
      await writeTxTransform(repo, { id: linked.id, spaceId, feedSpaceId: toFeedSpaceId, needsReview }, { needsReview });
    }
  }
}

function repointedLink(link: ReceiptLinkRow, from: string, to: string): Pick<ReceiptLinkRow, 'txId' | 'alsoTxIds'> {
  const [txId, ...alsoTxIds] = [...new Set(linkedTxIds(link).map((id) => (id === from ? to : id)))];
  return { txId, alsoTxIds: alsoTxIds.length > 0 ? alsoTxIds : (null as never) };
}

type ReimbLink = { txId: string; amountCents: number };

function rewriteLinks(
  links: ReimbLink[] | undefined,
  replacements: ReadonlyMap<string, string | null>,
): ReimbLink[] | undefined {
  if (!links?.some((l) => replacements.has(l.txId))) return undefined;
  const next: ReimbLink[] = [];
  for (const link of links) {
    if (!replacements.has(link.txId)) {
      next.push(link);
      continue;
    }
    const target = replacements.get(link.txId);
    if (target) next.push({ ...link, txId: target });
  }
  return next;
}

async function repointIn(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  entity: 'txMeta' | 'transaction',
  replacements: ReadonlyMap<string, string | null>,
): Promise<void> {
  for (const row of await store.bySpace(entity, spaceId)) {
    if (row.deleted !== 0) continue;
    const next = rewriteLinks(row.reimbursements, replacements);
    if (next) await repo.upsert(entity, spaceId, row.id, { reimbursements: next });
  }
}

async function repointReimbursements(
  store: StorageBackend,
  repo: Repo,
  spaceIds: string[],
  replacements: ReadonlyMap<string, string | null>,
): Promise<void> {
  for (const spaceId of spaceIds) {
    await repointIn(store, repo, spaceId, 'txMeta', replacements);
    await repointIn(store, repo, spaceId, 'transaction', replacements);
  }
}

export interface ReconcileResult {
  migrated: number;
  removed: number;
}

/** the live spaces whose rows this identity may move — one it only reads keeps its own, for its writers to settle */
const writableSpaceIds = async (store: StorageBackend, repo: Repo): Promise<string[]> =>
  (await store.allRows('space')).filter((s) => s.deleted === 0 && repo.canWrite(s.id)).map((s) => s.id);

export async function applyReconcile(
  store: StorageBackend,
  repo: Repo,
  activeSpaceId: string,
  plan: ReconcilePlan,
  ignoredImportedIds: ReadonlySet<string>,
  onProgress?: (done: number, total: number) => void,
): Promise<ReconcileResult> {
  const spaceIds = await writableSpaceIds(store, repo);
  const toDelete = [...plan.matches.map((m) => m.imported), ...plan.mismatched];
  const total = plan.matches.length + 1 + toDelete.length;
  let done = 0;
  const step = () => onProgress?.(++done, total);

  const replacements = new Map<string, string | null>();
  const views = spaceViews(store);
  let migrated = 0;
  for (const match of plan.matches) {
    if (!ignoredImportedIds.has(match.imported.id)) {
      await migrateMatch(store, repo, match, spaceIds, views);
      migrated++;
    }
    replacements.set(match.imported.id, match.linked.id);
    step();
  }
  for (const row of plan.mismatched) replacements.set(row.id, null);
  await repointReimbursements(store, repo, spaceIds, replacements);
  step();

  // ignoring a match only skips the edit migration; the duplicate still falls
  for (const row of toDelete) {
    await repo.remove('transaction', row.spaceId, row.id);
    step();
  }

  void logActivity(store, repo, activeSpaceId, 'reconcile', `${migrated}/${toDelete.length}`);
  return { migrated, removed: toDelete.length };
}

export interface MergeResult extends ReconcileResult {
  moved: number;
}

export interface MergeOptions {
  onProgress?: (done: number, total: number) => void;
  /** an identity whose spaces the server attaches accounts to */
  syncing?: boolean;
}

/** the server could not move a space's attachment over: nothing was merged */
export class MergeNeedsConnection extends Error {
  constructor(cause: unknown) {
    super('the merge needs the server', { cause });
    this.name = 'MergeNeedsConnection';
  }
}

async function linksNaming(store: StorageBackend, spaceIds: readonly string[], accountId: string): Promise<AccountLinkRow[]> {
  const links: AccountLinkRow[] = [];
  for (const spaceId of spaceIds) {
    links.push(...(await store.bySpace('accountLink', spaceId)).filter((l) => l.deleted === 0 && l.accountId === accountId));
  }
  return links;
}

/** explicit MERGE of a statement-imported account into its bank twin (#311): surviving pre-coverage history MOVES,
 *  space links repoint, the imported account retires */
export async function applyMerge(
  store: StorageBackend,
  repo: Repo,
  activeSpaceId: string,
  pair: { importedAccountId: string; bankAccountId: string },
  plan: ReconcilePlan,
  ignoredImportedIds: ReadonlySet<string>,
  { onProgress, syncing = false }: MergeOptions = {},
): Promise<MergeResult> {
  const spaceIds = await writableSpaceIds(store, repo);
  const links = await linksNaming(store, spaceIds, pair.importedAccountId);
  // #238: every start reads a space's attachment back from the server, so it moves there first: offline, nothing changes
  if (syncing) {
    try {
      for (const link of links) await moveServerAttachment(store, link, pair.bankAccountId);
    } catch (err) {
      throw new MergeNeedsConnection(err);
    }
  }
  const result = await applyReconcile(store, repo, activeSpaceId, plan, ignoredImportedIds, onProgress);
  let moved = 0;
  for (const row of plan.kept) {
    await repo.upsert('transaction', row.spaceId, row.id, { accountId: pair.bankAccountId });
    moved++;
  }
  // a pair, a split part or a recurring naming the imported account would be let go (and sent back to review) once it is gone
  for (const spaceId of spaceIds) await repointAccountReferences(store, repo, spaceId, pair.importedAccountId, pair.bankAccountId);
  // links share their id across the pair; only the accountId fact changes hands
  for (const link of links) {
    await repo.upsert('accountLink', link.spaceId, link.id, { accountId: pair.bankAccountId });
  }
  const imported = await store.get('account', pair.importedAccountId);
  if (imported?.deleted === 0) await repo.remove('account', imported.spaceId, imported.id);
  return { ...result, moved };
}
