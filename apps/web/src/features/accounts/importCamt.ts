import { v5 as uuidv5 } from 'uuid';
import {
  accountLinkId,
  canonicalAccountId,
  feedSpaceId,
  forkAccountId,
  forkTransactionId,
  importAccountId,
  txMetaId,
} from '@/domain/feedIds';
import type { ParsedStatement } from '@/lib/statements/parseStatement';
import { predictTx } from '@/domain/predictCategory';
import { cachedCatalog } from '@/sync/catalogSync';
import type { SpaceMemory } from '@/application/prediction';
import { buildSpaceMerchantMemory } from '@/application/prediction';
import { UNCATEGORIZED_ID, isMovementCat } from '@/domain/categories';
import { defaultFamilyFor } from '@/domain/defaultAccounts';
import { matchCounterAccount } from '@/domain/counterClue';
import type { ClueAccount } from '@/domain/counterClue';
import { movementCatFor } from '@/domain/txType';
import { settleSpaceReimbursements } from '@/application/catalogMaintenance';
import { walletForAutoLink } from '@/application/defaultAccounts';
import { visibleAccounts, writeTxTransform } from '@/db/joined';
import { DEFAULT_HISTORY_MONTHS, isoMonthsAgo } from '@/features/spaces/spaceDefaults';
import type { FileChoice, ImportSteer } from '@/domain/importRoute';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import type { AccountRow, AccountType, TransactionRow } from '@/db/types';
import { manualBalanceAt, manualBalanceCents, newestCorrectionDay } from '@/domain/manualBalance';
import { manualBalanceDate } from './accountTypes';
import { balanceAfterRollback, correctionToKeep, rememberImportBalance } from './importBalances';
import type { StatedBalance } from './importBalances';
import { heldRowFor } from '@/lib/camt053/sameEntry';
import { getCurrentLang } from '@/i18n';
import { en } from '@/i18n/en';
import { nl } from '@/i18n/nl';
import { tr } from '@/i18n/tr';

// fixed namespace: the same bank entry always yields the same tx id, so a re-import (or a second device) cannot duplicate
const IMPORT_NS = '5f3c9a70-0d3e-4e0f-9a57-6d2b3a1c8e42';

export interface ImportPlanAccount {
  iban: string;
  accountId: string;
  accountName: string;
  isNew: boolean;
  /** #204: whether this space already carries the account (imports never attach); absent on the merged offline path */
  attached?: boolean;
  /** #238: the name of the account this space shows for the same bank account — the file was kept beside it */
  besideName?: string;
  /** whether the Accounts merge offer can take this file's rows: it pairs rows by the parser's own references */
  mergeable?: boolean;
  /** the file's older history went into the bank's account; its rows from `cutOver` on were left to the bank */
  olderHistory?: { cutOver: string; left: number };
  /** the person keeps the file's account apart from the bank's on purpose */
  keptApart?: boolean;
  /** a hand-kept account the statement's closing balance corrected: what it showed before and shows now */
  balanceAdjusted?: { fromCents: number; toCents: number };
  txCount: number;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  accounts: ImportPlanAccount[];
}

const normalizeIban = (iban: string) => iban.replace(/\s/g, '').toUpperCase();

/** both statement balances and manual edits are dated, the newer wins; an undated balance loses to a dated statement */
export function statementBalanceWins(
  account: { balanceAsOf?: string },
  stmt: { closingBalanceCents: number | null; balanceAsOf?: string | null },
): boolean {
  if (stmt.closingBalanceCents === null) return false;
  if (!account.balanceAsOf) return true;
  return !!stmt.balanceAsOf && stmt.balanceAsOf >= account.balanceAsOf;
}

type KeptByHand = AccountRow & { openingCents: number };

/** a hand-kept account the move to an opening has reached: its balance is its rows', no stored total a file could set */
const keptByHand = (account: AccountRow | undefined): account is KeptByHand =>
  account?.source === 'manual' && account.openingCents !== undefined && account.openingCents !== null;

const CORRECTION_LABELS = { en, nl, tr } as const;

/** a hand-kept account reaches the statement's closing balance through a correction row of the same import, which
 *  taking the import back removes with its rows. A balance the person typed for a later day keeps the last word */
async function settleStatedBalance(
  repo: Repo,
  store: StorageBackend,
  account: KeptByHand,
  stmt: ParsedStatement,
  batchId: string,
): Promise<ImportPlanAccount['balanceAdjusted']> {
  if (!statementBalanceWins(account, stmt)) return undefined;
  const opening = { id: account.id, currency: account.currency, openingCents: account.openingCents, openingDate: account.openingDate ?? undefined };
  const rows = await store.bySpace('transaction', account.spaceId);
  const day = stmt.balanceAsOf ?? manualBalanceDate();
  const typed = newestCorrectionDay(opening, rows);
  if (typed && typed > day) return undefined;
  const delta = stmt.closingBalanceCents! - manualBalanceAt(opening, rows, day);
  await repo.atomic(async (tx) => {
    if (delta !== 0) {
      await tx.upsert('transaction', account.spaceId, tx.newId(), {
        accountId: account.id,
        // a row before the opening day would not count
        date: opening.openingDate && day < opening.openingDate ? opening.openingDate : day,
        amountCents: delta,
        currency: account.currency,
        merchant: CORRECTION_LABELS[getCurrentLang()]['cat.balanceAdjustment'],
        adjustment: 1,
        catId: 'balanceAdjustment',
        needsReview: 0,
        importBatchId: batchId,
      });
    }
    if (stmt.balanceAsOf) await tx.upsert('account', account.spaceId, account.id, { balanceAsOf: stmt.balanceAsOf });
  });
  if (delta === 0) return undefined;
  const fromCents = manualBalanceCents(opening, rows);
  return { fromCents, toCents: fromCents + delta };
}

const statedOf = (stmt: ParsedStatement, balanceCents: number): StatedBalance => ({
  balanceCents,
  ...(stmt.balanceAsOf ? { balanceAsOf: stmt.balanceAsOf } : {}),
});

/** a statement account takes the file's closing balance; the import remembers what it replaced */
async function takeStatedBalance(
  repo: Repo,
  account: Pick<AccountRow, 'id' | 'spaceId' | 'balanceCents' | 'balanceAsOf'>,
  stmt: ParsedStatement,
  batchId: string,
): Promise<void> {
  const wrote = statedOf(stmt, stmt.closingBalanceCents!);
  await repo.upsert('account', account.spaceId, account.id, wrote);
  const before = { balanceCents: account.balanceCents, ...(account.balanceAsOf ? { balanceAsOf: account.balanceAsOf } : {}) };
  await rememberImportBalance(repo.store, batchId, { accountId: account.id, before, wrote });
}

async function createStatementAccount(
  repo: Repo,
  spaceId: string,
  accountId: string,
  stmt: ParsedStatement,
  iban: string,
  batchId: string,
  keptApart = false,
): Promise<void> {
  await rememberImportBalance(repo.store, batchId, { accountId, wrote: statedOf(stmt, stmt.closingBalanceCents ?? 0) });
  await repo.upsert('account', spaceId, accountId, {
    name: stmt.accountName ?? `Bank · ${iban.slice(-4)}`,
    // ING CSVs know their account kind; CAMT statements default to checking
    type: stmt.accountType ?? 'checking',
    source: 'camt053',
    currency: stmt.currency,
    balanceCents: stmt.closingBalanceCents ?? 0,
    ...(stmt.balanceAsOf ? { balanceAsOf: stmt.balanceAsOf } : {}),
    iban: stmt.iban,
    lastSyncedAt: new Date().toISOString(),
    ...(keptApart ? { keptApart: 1 as const } : {}),
  });
}

function predictEntry(
  memory: SpaceMemory,
  entry: ParsedStatement['entries'][number],
  keywordRules?: readonly { catId: string; keywords: string[] }[],
  sourceAccountType?: AccountType,
): { catId: string; needsReview: 0 | 1 } {
  const prediction = predictTx({
    memory,
    merchant: entry.counterpartyName ?? entry.description.slice(0, 40),
    description: entry.description,
    amountCents: entry.amountCents,
    keywordRules,
    sourceAccountType,
  });
  return {
    catId: prediction?.catId ?? UNCATEGORIZED_ID,
    // every imported row waits in the review with its prediction prefilled, however sure the history is
    needsReview: 1,
  };
}

interface EntryContext {
  repo: Repo;
  store: StorageBackend;
  spaceId: string;
  accountId: string;
  iban: string;
  memory: SpaceMemory;
  keywordRules?: readonly { catId: string; keywords: string[] }[];
  /** #228 r3: the space's tracked accounts — the transfer clue-matcher's pool */
  counterCandidates: readonly ClueAccount[];
  /** one id per statement per run: rollback's unit */
  batchId: string;
  /** uploader display name, frozen at import time */
  importedBy?: string;
  /** the feed of the person's own copy of the account: its rows' ids carry it */
  forkFeedId?: string;
  seen: StatementSeen;
}

/** one statement's run: the ids its own entries map to, and the account's rows another route holds, each taken once */
interface StatementSeen {
  own: ReadonlySet<string>;
  taken: Set<string>;
  rows?: Promise<TransactionRow[]>;
}

type Entry = ParsedStatement['entries'][number];

/** the row id of an entry in its account: in the person's own copy the id carries the copy's feed */
const entryTxId = (target: { iban: string; forkFeedId?: string }, ref: string): string =>
  target.forkFeedId ? forkTransactionId(target.iban, target.forkFeedId, ref) : uuidv5(`tx:${target.iban}:${ref}`, IMPORT_NS);

const statementSeen = (target: { iban: string; forkFeedId?: string }, entries: readonly Entry[]): StatementSeen => ({
  own: new Set(entries.map((entry) => entryTxId(target, entry.ref))),
  taken: new Set(),
});

/** a CAMT entry its account already holds from another route is that row: nothing new, only what the row left empty is
 *  filled (docs/connectors/camt053.md, "One payment, two routes") */
async function heldElsewhere(ctx: EntryContext, feedId: string, entry: Entry): Promise<boolean> {
  if (!entry.bankRefs) return false;
  const { seen } = ctx;
  seen.rows ??= ctx.store.bySpace('transaction', feedId).then((rows) => rows.filter((row) => row.accountId === ctx.accountId));
  const row = heldRowFor({ ...entry, bankRefs: entry.bankRefs }, await seen.rows, seen.taken, seen.own);
  if (!row) return false;
  seen.taken.add(row.id);
  const fill = {
    ...(!row.counterIban && entry.counterpartyIban ? { counterIban: normalizeIban(entry.counterpartyIban) } : {}),
    ...(!row.description && entry.description ? { description: entry.description } : {}),
  };
  if (Object.keys(fill).length > 0) await ctx.repo.upsert('transaction', row.spaceId, row.id, fill);
  return true;
}

async function uploaderName(store: StorageBackend): Promise<string | undefined> {
  return ((await store.metaGet('profile'))?.value as { name?: string } | undefined)?.name;
}

// a movement prediction links its counterparty through the write choke: the mirror leg mints, a wrong guess retires it
// #228: a transfer links only a clue-matched account; #546: the ATM pair takes the cash wallet, pot families no default
async function linkPredictedMovement(
  ctx: EntryContext,
  txId: string,
  predicted: { catId: string; needsReview: 0 | 1 },
  feedId: string | undefined,
  matchedId?: string,
): Promise<void> {
  if (!isMovementCat(predicted.catId)) return;
  const family = defaultFamilyFor(predicted.catId);
  if (!family) return;
  const targetId = matchedId ?? (family === 'cash' ? await walletForAutoLink(ctx.store, ctx.repo, ctx.spaceId) : null);
  if (!targetId) return;
  await writeTxTransform(
    ctx.repo,
    { id: txId, spaceId: ctx.spaceId, feedSpaceId: feedId, needsReview: predicted.needsReview },
    { linkedAccountId: targetId },
  ).catch(() => undefined);
}

/** #228: a transfer prediction is real only when the entry names a tracked account; no match stands down to Uncategorized */
function resolveEntryPrediction(
  ctx: EntryContext,
  entry: ParsedStatement['entries'][number],
): { predicted: { catId: string; needsReview: 0 | 1 }; matchedId?: string } {
  // #564: the imported account's type decides the side a suggested movement reads from
  const predicted = predictEntry(ctx.memory, entry, ctx.keywordRules, ctx.counterCandidates.find((a) => a.id === ctx.accountId)?.type);
  if (defaultFamilyFor(predicted.catId) !== 'transfer') return { predicted };
  const match = matchCounterAccount(
    {
      merchant: entry.counterpartyName ?? entry.description.slice(0, 40),
      description: entry.description,
      ...(entry.counterpartyIban ? { counterIban: normalizeIban(entry.counterpartyIban) } : {}),
    },
    ctx.counterCandidates,
    ctx.accountId,
  );
  if (match) {
    return {
      predicted: {
        catId: movementCatFor(match.type, entry.amountCents),
        needsReview: predicted.needsReview,
      },
      matchedId: match.id,
    };
  }
  return {
    predicted: { catId: UNCATEGORIZED_ID, needsReview: 1 },
  };
}

async function importEntry(ctx: EntryContext, entry: ParsedStatement['entries'][number]): Promise<boolean> {
  const txId = entryTxId(ctx, entry.ref);
  if (await ctx.store.get('transaction', txId)) return false;
  if (await heldElsewhere(ctx, ctx.spaceId, entry)) return false;

  const { predicted, matchedId } = resolveEntryPrediction(ctx, entry);
  await ctx.repo.upsert('transaction', ctx.spaceId, txId, {
    accountId: ctx.accountId,
    date: entry.date,
    amountCents: entry.amountCents,
    currency: entry.currency,
    merchant: entry.counterpartyName ?? entry.description.slice(0, 40),
    description: entry.description,
    ...(entry.counterpartyIban ? { counterIban: normalizeIban(entry.counterpartyIban) } : {}),
    ...predicted,
    importRef: entry.ref,
    importBatchId: ctx.batchId,
    ...(ctx.importedBy ? { importedBy: ctx.importedBy } : {}),
  });
  await linkPredictedMovement(ctx, txId, predicted, undefined, matchedId);
  return true;
}

/** injected so the importer stays unit-testable and demo/offline identities can pass nothing */
export interface FeedGateway {
  /** the feed the server names for the account: the IBAN's own while the caller holds it or nobody does, else the
   *  caller's own copy — the answer never says which, and the import follows it */
  register(accountRef: string): Promise<string>;
  attach(spaceId: string, feedSpaceId: string, accountId: string, historyFrom?: string, type?: AccountType): Promise<void>;
}

export type ImportProgress = (done: number) => void;

/** steers: per statement (same order), what the person decided for an account a bank connection already feeds */
export async function importCamtStatements(
  repo: Repo,
  store: StorageBackend,
  spaceId: string,
  statements: ParsedStatement[],
  feeds?: FeedGateway,
  onProgress?: ImportProgress,
  steers?: readonly (ImportSteer | undefined)[],
): Promise<ImportResult> {
  // demo/offline identities never sync: raw and transformation stay merged in the current space
  return feeds
    ? importIntoFeeds({ repo, store, spaceId, feeds, onProgress }, statements, steers ?? [])
    : importMerged(repo, store, spaceId, statements, onProgress);
}

/** header-only exports (real ING files include one) parse to an empty statement: never an account */
const emptyStatement = (stmt: ParsedStatement): boolean =>
  !stmt.iban.trim() || (stmt.entries.length === 0 && stmt.closingBalanceCents === null);

/** newest date a statement covers (null for balance-only files): an old export imports fine and leaves a hole after it */
export function statementCoverageEnd(stmt: Pick<ParsedStatement, 'entries' | 'balanceAsOf'>): string | null {
  let end = stmt.balanceAsOf ?? null;
  for (const entry of stmt.entries) {
    if (!end || entry.date > end) end = entry.date;
  }
  return end;
}

async function stampCoverage(
  repo: Repo,
  spaceId: string,
  accountId: string,
  existing: { dataThroughDate?: string } | undefined,
  stmt: ParsedStatement,
): Promise<void> {
  const end = statementCoverageEnd(stmt);
  await repo.upsert('account', spaceId, accountId, {
    lastSyncedAt: new Date().toISOString(),
    // coverage only moves FORWARD: re-importing an old export must not
    // shrink what a newer one already established
    ...(end && (!existing?.dataThroughDate || end > existing.dataThroughDate) ? { dataThroughDate: end } : {}),
  });
}

/** the statement's account where everything stays in one space: made when none carries its IBAN; one a statement
 *  fills takes the newer closing balance, a hand-kept one holds no stored total to take it */
async function keepMergedAccount(
  repo: Repo,
  spaceId: string,
  accountId: string,
  match: AccountRow | undefined,
  stmt: ParsedStatement,
  batchId: string,
): Promise<void> {
  if (!match) await createStatementAccount(repo, spaceId, accountId, stmt, normalizeIban(stmt.iban), batchId);
  else if (!keptByHand(match) && statementBalanceWins(match, stmt)) await takeStatedBalance(repo, match, stmt, batchId);
  await stampCoverage(repo, spaceId, accountId, match, stmt);
}

async function importMerged(
  repo: Repo,
  store: StorageBackend,
  spaceId: string,
  statements: ParsedStatement[],
  onProgress?: ImportProgress,
): Promise<ImportResult> {
  const memory = await buildSpaceMerchantMemory(store, spaceId);
  const importedBy = await uploaderName(store);
  const keywordRules = (await cachedCatalog(store))?.keywords;
  const counterCandidates = await visibleAccounts(store, spaceId);
  const existing = (await store.bySpace('account', spaceId)).filter((a) => a.deleted === 0);
  const byIban = new Map(existing.flatMap((a) => (a.iban ? [[normalizeIban(a.iban), a] as const] : [])));

  let imported = 0;
  let skipped = 0;
  const accounts: ImportPlanAccount[] = [];

  for (const stmt of statements) {
    if (emptyStatement(stmt)) continue;
    const iban = normalizeIban(stmt.iban);
    const match = byIban.get(iban);
    const accountId = match?.id ?? uuidv5(`acct:${iban}`, IMPORT_NS);
    const batchId = crypto.randomUUID();
    await keepMergedAccount(repo, spaceId, accountId, match, stmt, batchId);

    let txCount = 0;
    const seen = statementSeen({ iban }, stmt.entries);
    for (const entry of stmt.entries) {
      if (await importEntry({ repo, store, spaceId, accountId, iban, memory, keywordRules, counterCandidates, batchId, importedBy, seen }, entry)) {
        imported++;
        txCount++;
      } else {
        skipped++;
      }
      onProgress?.(imported + skipped);
    }
    const balanceAdjusted = keptByHand(match) ? await settleStatedBalance(repo, store, match, stmt, batchId) : undefined;

    accounts.push({
      iban: stmt.iban,
      accountId,
      accountName: match?.name ?? `Bank · ${iban.slice(-4)}`,
      isNew: !match,
      ...(balanceAdjusted ? { balanceAdjusted } : {}),
      txCount,
    });
  }

  return { imported, skipped, accounts };
}

type Attachment = Pick<ImportPlanAccount, 'attached' | 'besideName'>;

// #204: importing never attaches: joining a space is an explicit step; only an already attached account refreshes its link
// #238: a space shows one account per bank account — a link naming another one (the bank's) is never taken over
async function refreshExistingAttachment(
  repo: Repo,
  store: StorageBackend,
  feeds: FeedGateway,
  spaceId: string,
  feedId: string,
  accountId: string,
  iban: string,
): Promise<Attachment> {
  const linkId = accountLinkId(spaceId, feedId);
  const existingLink = await store.get('accountLink', linkId);
  if (existingLink?.deleted !== 0) return { attached: false };
  if (existingLink.accountId !== accountId) {
    const shown = await store.get('account', existingLink.accountId);
    return { attached: false, besideName: existingLink.displayName || shown?.name || `Bank · ${iban.slice(-4)}` };
  }
  if (existingLink.archived) return { attached: false };
  const historyFrom =
    existingLink.historyFrom ?? (await store.get('space', spaceId))?.historyStartDate ?? isoMonthsAgo(DEFAULT_HISTORY_MONTHS);
  // the link's own type, else the account row's: the server keeps a type on every link
  const type = existingLink.type ?? (await store.get('account', accountId))?.type;
  await feeds.attach(spaceId, feedId, accountId, historyFrom, type);
  await repo.upsert('accountLink', spaceId, linkId, {
    feedSpaceId: feedId,
    accountId,
    historyFrom,
    ...(type ? { type } : {}),
  });
  return { attached: true };
}

/** #311: a bank-fed row owning the canonical `acct:{iban}` id makes the import keep its own account; in the person's
 *  own copy the ids carry the copy's feed, unless the copy already holds the canonical row from before they did */
async function importTargetAccountId(store: StorageBackend, feedId: string, iban: string): Promise<string> {
  const canonicalId = canonicalAccountId(iban);
  const canonical = await store.get('account', canonicalId);
  if (feedId !== feedSpaceId(iban)) return canonical?.spaceId === feedId ? canonicalId : forkAccountId(iban, feedId);
  const bankOwnsCanonical = canonical?.spaceId === feedId && canonical.deleted === 0 && canonical.source === 'connector';
  return bankOwnsCanonical ? importAccountId(iban) : canonicalId;
}

/** the statement's account in its feed: made when the feed has none, its balance moved when the statement's is the newer */
async function keepFeedAccount(
  repo: Repo,
  feedId: string,
  kept: { accountId: string; account: AccountRow | undefined; stmt: ParsedStatement; iban: string; keptApart: boolean; batchId: string },
): Promise<void> {
  const { accountId, account, stmt, iban, keptApart, batchId } = kept;
  if (account?.spaceId !== feedId) await createStatementAccount(repo, feedId, accountId, stmt, iban, batchId, keptApart);
  else {
    if (keptApart && account.keptApart !== 1) await repo.upsert('account', feedId, accountId, { keptApart: 1 });
    if (statementBalanceWins(account, stmt)) await takeStatedBalance(repo, account, stmt, batchId);
  }
  // coverage only moves forward, so a just-recreated row is safe here
  await stampCoverage(repo, feedId, accountId, account, stmt);
}

/** a file kept beside the bank's account: All accounts offers to merge the two, whatever the file's kind; one kept
 *  apart on purpose is never offered */
const withMergeOffer = (attachment: Attachment, keptApart: boolean): Attachment & Pick<ImportPlanAccount, 'mergeable'> =>
  attachment.besideName === undefined || keptApart ? attachment : { ...attachment, mergeable: true };

interface FeedRunBase {
  repo: Repo;
  store: StorageBackend;
  spaceId: string;
  feeds: FeedGateway;
  onProgress?: ImportProgress;
}

interface FeedRun extends FeedRunBase {
  memory: SpaceMemory;
  keywordRules?: readonly { catId: string; keywords: string[] }[];
  counterCandidates: readonly ClueAccount[];
  importedBy?: string;
  /** rows written, rows already there, rows left to the bank: all three move the progress count */
  tally: { imported: number; skipped: number; left: number };
}

type ApartSteer = Extract<ImportSteer, { choice: 'apart' }>;

interface EntryTarget {
  feedId: string;
  accountId: string;
  iban: string;
  forkFeedId?: string;
}

async function importEntries(run: FeedRun, target: EntryTarget, entries: ParsedStatement['entries'], batchId: string): Promise<number> {
  const { repo, store, spaceId, memory, keywordRules, counterCandidates, importedBy, tally } = run;
  const ctx = { repo, store, spaceId, memory, keywordRules, counterCandidates, importedBy, ...target, batchId, seen: statementSeen(target, entries) };
  let txCount = 0;
  for (const entry of entries) {
    if (await importFeedEntry(ctx, target.feedId, entry)) {
      tally.imported++;
      txCount++;
    } else {
      tally.skipped++;
    }
    run.onProgress?.(tally.imported + tally.skipped + tally.left);
  }
  return txCount;
}

/** the bank's account remembers the last file's choice; written only into the feed the server named for this import */
async function rememberChoice(run: FeedRun, feedId: string, bankAccountId: string, choice: FileChoice): Promise<void> {
  const bank = await run.store.get('account', bankAccountId);
  if (bank?.deleted === 0 && bank.spaceId === feedId && bank.fileChoice !== choice) {
    await run.repo.upsert('account', feedId, bankAccountId, { fileChoice: choice });
  }
}

/** the statement's own account in the feed the server named, kept apart on purpose when the person said so */
async function importStatement(run: FeedRun, stmt: ParsedStatement, feedId: string, apart: ApartSteer | undefined): Promise<ImportPlanAccount> {
  const { repo, store, spaceId, feeds } = run;
  const iban = normalizeIban(stmt.iban);
  const accountId = await importTargetAccountId(store, feedId, iban);
  const forkFeedId = accountId === forkAccountId(iban, feedId) ? feedId : undefined;
  const keptApart = apart !== undefined;
  const account = await store.get('account', accountId);
  const batchId = crypto.randomUUID();
  await keepFeedAccount(repo, feedId, { accountId, account, stmt, iban, keptApart, batchId });
  if (apart?.bankAccountId) await rememberChoice(run, feedId, apart.bankAccountId, 'apart');

  const txCount = await importEntries(run, { feedId, accountId, iban, forkFeedId }, stmt.entries, batchId);
  const attachment = await refreshExistingAttachment(repo, store, feeds, spaceId, feedId, accountId, iban);
  return {
    iban: stmt.iban,
    accountId,
    accountName: account?.name ?? `Bank · ${iban.slice(-4)}`,
    isNew: !account,
    ...withMergeOffer(attachment, keptApart),
    ...(keptApart ? { keptApart } : {}),
    txCount,
  };
}

// the bank's rows are the facts from its first one on: only the file's rows before that day join its account, and the
// bank's balance and dates stay its own
async function importOlderHistory(run: FeedRun, stmt: ParsedStatement, bank: AccountRow, cutOver: string): Promise<ImportPlanAccount> {
  const older = stmt.entries.filter((entry) => entry.date < cutOver);
  const left = stmt.entries.length - older.length;
  const txCount = await importEntries(run, { feedId: bank.spaceId, accountId: bank.id, iban: normalizeIban(stmt.iban) }, older, crypto.randomUUID());
  run.tally.left += left;
  run.onProgress?.(run.tally.imported + run.tally.skipped + run.tally.left);
  await rememberChoice(run, bank.spaceId, bank.id, 'older');
  const link = await run.store.get('accountLink', accountLinkId(run.spaceId, bank.spaceId));
  const shown = link?.deleted === 0 && link.accountId === bank.id;
  return {
    iban: stmt.iban,
    accountId: bank.id,
    accountName: (shown && link.displayName) || bank.name,
    isNew: false,
    attached: shown && !link.archived,
    olderHistory: { cutOver, left },
    txCount,
  };
}

/** the bank's account an older-history steer may write: only in the IBAN's own feed, and only where the server named it */
async function olderHistoryTarget(store: StorageBackend, steer: ImportSteer | undefined, feedId: string, iban: string): Promise<AccountRow | undefined> {
  if (steer?.choice !== 'older' || feedId !== feedSpaceId(iban)) return undefined;
  const bank = await store.get('account', steer.bankAccountId);
  return bank?.deleted === 0 && bank.spaceId === feedId ? bank : undefined;
}

// raw facts go once into the account's feed space; the space gets the txMeta overlay, an accountLink only if attached (#204)
async function importIntoFeeds(base: FeedRunBase, statements: ParsedStatement[], steers: readonly (ImportSteer | undefined)[]): Promise<ImportResult> {
  const { store, spaceId } = base;
  const run: FeedRun = {
    ...base,
    memory: await buildSpaceMerchantMemory(store, spaceId),
    importedBy: await uploaderName(store),
    keywordRules: (await cachedCatalog(store))?.keywords,
    counterCandidates: await visibleAccounts(store, spaceId),
    tally: { imported: 0, skipped: 0, left: 0 },
  };
  const accounts: ImportPlanAccount[] = [];

  for (const [index, stmt] of statements.entries()) {
    if (emptyStatement(stmt)) continue;
    const iban = normalizeIban(stmt.iban);
    const feedId = await base.feeds.register(iban);
    const steer = steers[index];
    // a server that names another feed than the bank's has the last word: the file then lands as it always did
    const bank = await olderHistoryTarget(store, steer, feedId, iban);
    if (bank && steer?.choice === 'older') accounts.push(await importOlderHistory(run, stmt, bank, steer.cutOver));
    else accounts.push(await importStatement(run, stmt, feedId, steer?.choice === 'apart' ? steer : undefined));
  }

  return { imported: run.tally.imported, skipped: run.tally.skipped, accounts };
}

async function importFeedEntry(
  ctx: EntryContext,
  feedId: string,
  entry: ParsedStatement['entries'][number],
): Promise<boolean> {
  const txId = entryTxId(ctx, entry.ref);
  if (await ctx.store.get('transaction', txId)) return false;
  if (await heldElsewhere(ctx, feedId, entry)) return false;

  await ctx.repo.upsert('transaction', feedId, txId, {
    accountId: ctx.accountId,
    date: entry.date,
    amountCents: entry.amountCents,
    currency: entry.currency,
    merchant: entry.counterpartyName ?? entry.description.slice(0, 40),
    description: entry.description,
    ...(entry.counterpartyIban ? { counterIban: normalizeIban(entry.counterpartyIban) } : {}),
    importRef: entry.ref,
    importBatchId: ctx.batchId,
    ...(ctx.importedBy ? { importedBy: ctx.importedBy } : {}),
  });

  const { predicted, matchedId } = resolveEntryPrediction(ctx, entry);
  await ctx.repo.upsert('txMeta', ctx.spaceId, txMetaId(ctx.spaceId, txId), {
    txId,
    ...predicted,
  });
  await linkPredictedMovement(ctx, txId, predicted, feedId, matchedId);
  return true;
}

/** an import taken back as one set: the rows its batch created go, and a refund that named one of them is none any
 *  more. Rows an upload merely met again keep their first batch id, so they stay */
export async function rollbackImportBatch(repo: Repo, spaceId: string, batchId: string): Promise<number> {
  // read before the set: what an import replaced is kept on the device, outside the rows the set writes
  const balances = await statedAfterRollback(repo.store, batchId);
  return repo.atomic(async (tx) => {
    const rows = await tx.store.allRows('transaction');
    const corrections = await correctionsAfterRollback(tx.store, rows, batchId);
    let count = 0;
    for (const row of rows) {
      if (row.deleted !== 0 || row.importBatchId !== batchId) continue;
      await tx.remove('transaction', row.spaceId, row.id);
      // the correction a statement brought is no row of the file
      if (row.adjustment !== 1) count += 1;
    }
    for (const { row, amountCents } of corrections) await tx.upsert('transaction', row.spaceId, row.id, { amountCents });
    for (const { account, stated } of balances) {
      await tx.upsert('account', account.spaceId, account.id, { balanceCents: stated.balanceCents, balanceAsOf: stated.balanceAsOf ?? (null as never) });
    }
    // #617: settled with the removal, so neither side waits for the next start
    await settleSpaceReimbursements(tx.store, tx, spaceId).catch(() => undefined);
    return count;
  });
}

const accountsOfBatch = (rows: readonly TransactionRow[], batchId: string): string[] => [
  ...new Set(rows.filter((row) => row.deleted === 0 && row.importBatchId === batchId).map((row) => row.accountId)),
];

/** each statement account the batch's balance stands on, and the balance it shows without the batch */
async function statedAfterRollback(store: StorageBackend, batchId: string): Promise<{ account: AccountRow; stated: StatedBalance }[]> {
  const rows = await store.allRows('transaction');
  const out: { account: AccountRow; stated: StatedBalance }[] = [];
  for (const accountId of accountsOfBatch(rows, batchId)) {
    const account = await store.get('account', accountId);
    if (account?.deleted !== 0) continue;
    const live = new Set(rows.filter((row) => row.deleted === 0 && row.accountId === accountId && row.importBatchId).map((row) => row.importBatchId!));
    const stated = await balanceAfterRollback(store, account, batchId, live);
    if (stated) out.push({ account, stated });
  }
  return out;
}

/** a hand-kept account keeps the balance its newest remaining statement stated on its day */
async function correctionsAfterRollback(store: StorageBackend, rows: readonly TransactionRow[], batchId: string) {
  const out: { row: TransactionRow; amountCents: number }[] = [];
  for (const accountId of accountsOfBatch(rows, batchId)) {
    const account = await store.get('account', accountId);
    if (!keptByHand(account) || account.deleted !== 0) continue;
    const keep = correctionToKeep(account, rows, batchId);
    if (keep) out.push(keep);
  }
  return out;
}
