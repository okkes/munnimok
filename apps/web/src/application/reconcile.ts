import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { historyTransactions, isShownRow } from '@/db/joined';
import type { SpaceTx } from '@/db/joined';
import type { AccountLinkRow, AccountRow, ReceiptLinkRow, TransactionRow, TxMetaRow } from '@/db/types';
import { opinionBeforeFill } from '@/domain/autoFill';
import { mirrorTxId } from '@/domain/feedIds';
import { reconcilePlan } from '@/domain/reconcile';
import type { ReconcileMatch, ReconcilePlan } from '@/domain/reconcile';
import { isIngCardRow } from '@/domain/rowMatch';
import { moveServerAttachment } from './accountAttach';
import { repointAccountReferences } from './accountRelease';
import { logActivity } from './activity';
import { isLinkedTo, linkedTxIds } from './receiptLinks';
import { carry, storyIn } from './rowCarry';

// the connection is the truth: matched imports hand their edits to the truth row (unless opted out),
// then every judged import inside the coverage is deleted; pre-coverage history survives

async function rowsOf(store: StorageBackend, accountIds: readonly string[]): Promise<TransactionRow[]> {
  const ids = new Set(accountIds);
  return (await store.allRows('transaction')).filter((t) => isShownRow(t) && ids.has(t.accountId));
}

type Worked = Pick<TxMetaRow, 'catId' | 'cats' | 'linkedAccountId' | 'recurringId' | 'eventId' | 'autoFill' | 'notes' | 'titleOverride' | 'splits' | 'reimbursements' | 'splitRef' | 'transferPeerId'>;

/** a person's work, not munni's: what a fill wrote while it still stands, and the counter leg a link minted, are neither */
function holdsWork(story: Worked, rowId: string): boolean {
  const own = opinionBeforeFill(story);
  if (own.catId || own.cats || own.linkedAccountId || own.recurringId || own.eventId) return true;
  const paired = !!story.transferPeerId && story.transferPeerId !== mirrorTxId(rowId);
  return paired || !!(story.notes || story.titleOverride || story.splits?.length || story.reimbursements?.length || story.splitRef);
}

async function refundedIds(store: StorageBackend, ids: ReadonlySet<string>): Promise<string[]> {
  const named: string[] = [];
  for (const entity of ['txMeta', 'transaction'] as const) {
    for (const row of await store.allRows(entity)) {
      if (row.deleted === 0) named.push(...(row.reimbursements ?? []).map((link) => link.txId).filter((id) => ids.has(id)));
    }
  }
  return named;
}

/** the rows somebody worked on in any space: an own row holds its work itself, a feed row in each space's overlay;
 *  a receipt on it or a refund naming it counts too */
export async function rowsWithWork(store: StorageBackend, rows: readonly TransactionRow[]): Promise<Set<string>> {
  const ids = new Set(rows.map((row) => row.id));
  const worked = new Set(rows.filter((row) => holdsWork(row, row.id)).map((row) => row.id));
  for (const meta of await store.allRows('txMeta')) {
    if (meta.deleted === 0 && ids.has(meta.txId) && holdsWork(meta, meta.txId)) worked.add(meta.txId);
  }
  for (const link of await store.allRows('receiptLink')) {
    if (link.deleted === 0) for (const id of linkedTxIds(link)) if (ids.has(id)) worked.add(id);
  }
  for (const id of await refundedIds(store, ids)) worked.add(id);
  return worked;
}

async function planOf(store: StorageBackend, accountIds: readonly string[], rows: readonly TransactionRow[]): Promise<ReconcilePlan> {
  const accounts = new Map<string, AccountRow | undefined>();
  for (const id of new Set(accountIds)) accounts.set(id, await store.get('account', id));
  const plan = reconcilePlan(rows, { wide: (row) => isIngCardRow(row, accounts.get(row.accountId)) });
  // a row the bank does not have but somebody worked on is not the bank's to drop
  const worked = await rowsWithWork(store, plan.mismatched);
  return { ...plan, mismatched: plan.mismatched.filter((row) => !worked.has(row.id)), guarded: plan.mismatched.filter((row) => worked.has(row.id)) };
}

/** one plan across every involved account: a same-IBAN pair feeds both accounts' rows in */
export async function planAccounts(store: StorageBackend, accountIds: readonly string[]): Promise<ReconcilePlan> {
  return planOf(store, accountIds, await rowsOf(store, accountIds));
}

export async function buildReconcilePlan(store: StorageBackend, accountId: string): Promise<ReconcilePlan | null> {
  const rows = await rowsOf(store, [accountId]);
  return rows.length === 0 ? null : planOf(store, [accountId], rows);
}

/** spans both accounts of the pair; the classifier splits the union by row provenance */
export async function buildMergePlan(store: StorageBackend, importedAccountId: string, bankAccountId: string): Promise<ReconcilePlan | null> {
  const ids = [importedAccountId, bankAccountId];
  const rows = await rowsOf(store, ids);
  return rows.length === 0 ? null : planOf(store, ids, rows);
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

// the shared carry moves the story with its counter legs, pairs and references (a raw copy lost them)
async function migrateMatch(store: StorageBackend, repo: Repo, match: ReconcileMatch, spaceIds: string[], views: SpaceViews): Promise<void> {
  const { imported, linked } = match;
  for (const spaceId of spaceIds) {
    // before the hand-over: a receipt naming both rows keeps one of them
    for (const link of (await store.bySpace('receiptLink', spaceId)).filter((l) => l.deleted === 0 && isLinkedTo(l, imported.id))) {
      await repo.upsert('receiptLink', spaceId, link.id, repointedLink(link, imported.id, linked.id));
    }
    // the import's review verdict travels: an import never reviewed (no overlay, an explicit 1, or one silent about review)
    // must not come out reviewed because the bank row wore a prediction overlay claiming 0; the category may stay
    const needsReview = (await storyIn(store, spaceId, imported))?.needsReview === 0 ? 0 : 1;
    await carry(store, repo, spaceId, { from: imported, to: linked }, await views(spaceId), { needsReview });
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
  /** unmatched rows kept because somebody worked on them */
  guarded: number;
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
  // asked again: work done since the plan was read is kept too
  const worked = await rowsWithWork(store, plan.mismatched);
  const dropped = plan.mismatched.filter((row) => !worked.has(row.id));
  const toDelete = [...plan.matches.map((m) => m.imported), ...dropped];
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
  for (const row of dropped) replacements.set(row.id, null);
  await repointReimbursements(store, repo, spaceIds, replacements);
  step();

  // ignoring a match only skips the edit migration; the duplicate still falls
  for (const row of toDelete) {
    await repo.remove('transaction', row.spaceId, row.id);
    step();
  }

  void logActivity(store, repo, activeSpaceId, 'reconcile', `${migrated}/${toDelete.length}`);
  return { migrated, removed: toDelete.length, guarded: plan.guarded.length + worked.size };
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
  // a row kept for somebody's work stays on the imported account: the account stays while it holds one
  const imported = await store.get('account', pair.importedAccountId);
  const holdsRows = (await rowsOf(store, [pair.importedAccountId])).length > 0;
  if (imported?.deleted === 0 && !holdsRows) await repo.remove('account', imported.spaceId, imported.id);
  return { ...result, moved };
}
