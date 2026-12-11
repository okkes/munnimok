import type { AccountRow, AccountSourceEntry, SourceSwitch, SwitchReason } from '@/db/types';

// the server tells on the account row which connections feed it and which one is its primary; a row written before it
// did, or one no connection feeds, tells nothing and every reader stays quiet about roles

const ROLES: ReadonlySet<string> = new Set(['primary', 'standby']);
const REASONS: ReadonlySet<string> = new Set(['chosen', 'ended', 'removed', 'stronger']);

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function isEntry(value: unknown): value is AccountSourceEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return isText(entry.id) && isText(entry.provider) && isText(entry.connectionId) && isText(entry.role) && ROLES.has(entry.role);
}

/** the connections that feed the account, primary first */
export function sourcesOf(account: Pick<AccountRow, 'sources'> | undefined): AccountSourceEntry[] {
  const listed = Array.isArray(account?.sources) ? account.sources.filter(isEntry) : [];
  return [...listed].sort((a, b) => Number(b.role === 'primary') - Number(a.role === 'primary'));
}

export const primaryOf = (account: Pick<AccountRow, 'sources'> | undefined): AccountSourceEntry | undefined =>
  sourcesOf(account).find((source) => source.role === 'primary');

/** the part a connection plays for the account; undefined where it does not feed it */
export const roleOf = (account: Pick<AccountRow, 'sources'> | undefined, connectionId: string): AccountSourceEntry['role'] | undefined =>
  sourcesOf(account).find((source) => source.connectionId === connectionId)?.role;

/** roles are worth telling only where there is a choice: a single connection is simply the account's */
export const hasStandby = (account: Pick<AccountRow, 'sources'> | undefined): boolean => sourcesOf(account).some((source) => source.role === 'standby');

/** a connection that only waits beside others: every account it feeds takes its rows from another one, so a sync of
 *  it would cost the bank a fetch for nothing */
export function standsByOnly(connectionId: string, accounts: readonly Pick<AccountRow, 'sources' | 'deleted'>[]): boolean {
  const roles = accounts.filter((account) => account.deleted === 0).map((account) => roleOf(account, connectionId)).filter((role) => role !== undefined);
  return roles.length > 0 && roles.every((role) => role === 'standby');
}

/** the account's last switch of primary, when the server's word for it reads whole */
export function switchOf(account: Pick<AccountRow, 'sourceSwitch'> | undefined): SourceSwitch | undefined {
  const value = account?.sourceSwitch;
  if (!value || typeof value !== 'object') return undefined;
  if (!isText(value.at) || !REASONS.has(value.reason) || !isText(value.to?.connectionId) || !isText(value.to?.provider)) return undefined;
  return value;
}

export const isAutomatic = (reason: SwitchReason): boolean => reason !== 'chosen';
