import { v5 as uuidv5 } from 'uuid';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { isShownRow } from '@/db/joined';
import type { AccountRow, AccountSourceEntry, SourceSwitch, TransactionRow } from '@/db/types';
import { isAutomatic, switchOf } from '@/domain/accountSources';
import { isIngCardRow, matchRows } from '@/domain/rowMatch';
import { partyName } from '@/features/connectors/logos';
import { apiFetch } from '@/lib/api';
import { outcomeOfError } from '@/lib/serverChange';
import { logActivityAs } from './activity';
import { appendNotification } from './notifications';
import { settleReplacedRows } from './rowReplace';

// when an account's primary connection changes, the server lets the new one's rows count from a fortnight before the
// old one stopped; the days the two overlap are paired here by the one matcher, the old row replaced by the new one's
// record (its work carried), and everyone who sees the account is told once

const EVENT_NS = '5b0c7e1a-9d42-4f3e-a8c6-2e7f1b9d4a60';
/** a switch is looked after for this long: the new primary's first fetches bring the overlap's rows */
const WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
const TOLD_KEY = 'sourceSwitchesTold';
const TOLD_CAP = 200;

const switchEventId = (spaceId: string, accountId: string, at: string): string => uuidv5(`switch:${spaceId}:${accountId}:${at}`, EVENT_NS);

const recent = (at: string): boolean => Date.now() - Date.parse(at) <= WINDOW_DAYS * DAY_MS;

/** a bank's own row of the account: not a reserved one the bank may still withdraw, not an entry typed by hand, not a file's */
const bankRow = (row: TransactionRow): boolean => isShownRow(row) && !row.pending && !row.enteredAt && !row.importBatchId;

/** the old source's rows of the overlap that the new primary's rows tell again: marked replaced, in the feed */
async function pairAround(store: StorageBackend, repo: Repo, account: AccountRow, change: SourceSwitch): Promise<number> {
  if (!repo.canWrite(account.spaceId)) return 0;
  const from = change.countsFrom ?? change.at.slice(0, 10);
  const rows = (await store.bySpace('transaction', account.spaceId)).filter((row) => row.deleted === 0 && row.accountId === account.id);
  const replacing = new Set(rows.map((row) => row.replacedBy).filter((id): id is string => !!id));
  const fresh = rows.filter((row) => bankRow(row) && row.fetchedBy === change.to.connectionId && row.date >= from && !replacing.has(row.id));
  if (fresh.length === 0) return 0;
  const old = rows.filter((row) => bankRow(row) && row.fetchedBy !== change.to.connectionId && row.date >= from);
  const { pairs } = matchRows(old, fresh, { wide: (row) => isIngCardRow(row, account) });
  for (const { left, right } of pairs) await repo.upsert('transaction', left.spaceId, left.id, { replacedBy: right.id });
  return pairs.length;
}

async function readTold(store: StorageBackend): Promise<string[]> {
  const value = (await store.metaGet(TOLD_KEY))?.value;
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [];
}

async function remember(store: StorageBackend, key: string): Promise<void> {
  const told = await readTold(store);
  if (!told.includes(key)) await store.metaPut(TOLD_KEY, [key, ...told].slice(0, TOLD_CAP));
}

/** the spaces that show the account, with the name each gives it */
async function showingSpaces(store: StorageBackend, account: AccountRow): Promise<{ spaceId: string; name: string }[]> {
  const links = (await store.allRows('accountLink')).filter((link) => link.deleted === 0 && !link.archived && link.accountId === account.id);
  return links.map((link) => ({ spaceId: link.spaceId, name: link.displayName || account.name }));
}

/** a connection by the name the person gave it, where it is theirs; else by its party */
export async function connectionLabel(store: StorageBackend, end: { provider: string; connectionId?: string } | undefined): Promise<string> {
  if (!end) return '';
  const own = end.connectionId ? (await store.allRows('storeConn')).find((meta) => meta.id === end.connectionId && meta.deleted === 0) : undefined;
  return own?.displayName || partyName(end.provider);
}

// a switch the person chose was said by their own device when they chose it; one munni made is told here, once per
// device, and written to each space's history under one id whichever of its writers' devices writes it
async function announce(store: StorageBackend, repo: Repo, account: AccountRow, change: SourceSwitch): Promise<void> {
  const key = `${account.id}@${change.at}`;
  if ((await readTold(store)).includes(key)) return;
  if (isAutomatic(change.reason)) {
    const names = { from: await connectionLabel(store, change.from), to: await connectionLabel(store, change.to), reason: change.reason };
    const spaces = await showingSpaces(store, account);
    for (const { spaceId, name } of spaces) {
      if (repo.canWrite(spaceId)) await logActivityAs(store, repo, spaceId, switchEventId(spaceId, account.id, change.at), 'sourceSwitch', name, { detail2: partyName(change.to.provider) });
      await appendNotification(store, 'sourceSwitched', { spaceId, account: name, ...names }, `${spaceId}:${key}`);
    }
    if (spaces.length === 0) await appendNotification(store, 'sourceSwitched', { account: account.name, ...names }, key);
  }
  await remember(store, key);
}

/** after a sync cycle: every recent switch of primary pairs the overlap's rows and is told, once */
export async function settleSourceSwitches(store: StorageBackend, repo: Repo): Promise<number> {
  const derived = repo.derived();
  let paired = 0;
  for (const account of await store.allRows('account')) {
    const change = account.deleted === 0 ? switchOf(account) : undefined;
    if (!change || !recent(change.at)) continue;
    paired += await pairAround(store, derived, account, change);
    await announce(store, repo, account, change);
  }
  if (paired > 0) await settleReplacedRows(store, repo);
  return paired;
}

export type PrimaryOutcome = 'ok' | 'offline' | 'unconfirmed' | 'refused' | 'serverError' | 'notLive' | 'unverified';

/** server first: the server decides which connection's rows the account takes. The history line is written under the
 *  switch's own id, in every space that shows the account and this identity may write */
export async function makePrimary(store: StorageBackend, repo: Repo, account: AccountRow, source: AccountSourceEntry): Promise<PrimaryOutcome> {
  let response: Response;
  try {
    response = await apiFetch(`/feeds/${account.spaceId}/accounts/${account.id}/primary`, {
      method: 'POST',
      body: JSON.stringify({ sourceId: source.id }),
    });
  } catch (err) {
    // choosing the same connection again changes nothing, so asking twice is harmless
    return outcomeOfError(err) === 'unknown' ? 'unconfirmed' : 'offline';
  }
  if (response.status === 409) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    return body.error === 'source_unverified' ? 'unverified' : 'notLive';
  }
  // an answer is never "offline": the server said no, or failed itself
  if (!response.ok) return response.status >= 500 ? 'serverError' : 'refused';
  const { since } = (await response.json().catch(() => ({}))) as { since?: string | null };
  const at = since ?? new Date().toISOString();
  const label = await connectionLabel(store, source);
  for (const { spaceId, name } of await showingSpaces(store, account)) {
    if (repo.canWrite(spaceId)) await logActivityAs(store, repo, spaceId, switchEventId(spaceId, account.id, at), 'sourcePrimary', name, { detail2: label });
  }
  await remember(store, `${account.id}@${at}`);
  return 'ok';
}
