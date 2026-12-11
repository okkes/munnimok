import type { AccountRow, StoreConnRow } from '@/db/types';
import { UNCOVERED_AFTER_MS } from './accountCoverage';

/** what a person decided for a statement file of an account a bank connection feeds */
export type FileChoice = 'older' | 'apart';

/** the bank-fed account of a statement's IBAN, as this device holds it */
export interface BankTwin {
  accountId: string;
  feedSpaceId: string;
  name: string;
  /** the party that feeds it, for the words */
  provider?: string;
  /** yyyy-mm-dd of the bank's own first row in the account; null while none has landed */
  firstDate: string | null;
  /** the person holds the account through a connection of their own, so a file may add to its history */
  holder: boolean;
  remembered?: FileChoice;
}

/** the account a separate import of the IBAN lands in, where the device already holds one */
export interface ApartTwin {
  accountId: string;
  name: string;
  keptApart: boolean;
}

export type ImportRoute =
  /** nothing to decide: the import runs as it always did */
  | { kind: 'plain' }
  /** every row predates the bank's own: all of it becomes the bank account's older history */
  | { kind: 'older'; bank: BankTwin; cutOver: string; older: number }
  /** only a separate account can take it: someone else's connection feeds the account */
  | { kind: 'apart'; bank: BankTwin }
  | { kind: 'ask'; bank: BankTwin; cutOver: string; older: number; newer: number; apart?: ApartTwin; preselect?: FileChoice };

/** how a statement is steered into the feeds once the route is settled */
export type ImportSteer =
  | { choice: 'older'; bankAccountId: string; cutOver: string }
  /** bankAccountId: the bank's account remembers the choice, written only by someone who holds it */
  | { choice: 'apart'; bankAccountId?: string };

export const isKeptApart = (account: Pick<AccountRow, 'keptApart'> | undefined): boolean => account?.keptApart === 1;

/** a party-fed account something still feeds: a connection of the person's own fetches it, or it was fetched this week */
export function feedsLive(
  account: Pick<AccountRow, 'source' | 'connectionId' | 'lastSyncedAt'>,
  myConnections: readonly Pick<StoreConnRow, 'id' | 'status'>[],
  now = Date.now(),
): boolean {
  if (account.source !== 'connector') return false;
  if (account.connectionId && myConnections.some((c) => c.id === account.connectionId && c.status !== 'expired')) return true;
  return !!account.lastSyncedAt && now - Date.parse(account.lastSyncedAt) <= UNCOVERED_AFTER_MS;
}

// the bank's rows are the facts from its first one on: a file can only add what came before. Asked only when the file
// holds rows on both sides of that day, or when a separate account the person keeps apart could take it as well
export function importRouteOf(dates: readonly string[], bank: BankTwin | undefined, apart?: ApartTwin): ImportRoute {
  if (!bank) return { kind: 'plain' };
  if (!bank.holder) return { kind: 'apart', bank };
  if (!bank.firstDate) return { kind: 'plain' };
  const cutOver = bank.firstDate;
  const older = dates.filter((date) => date < cutOver).length;
  const newer = dates.length - older;
  if (older === 0) return { kind: 'plain' };
  if (newer === 0 && !apart?.keptApart) return { kind: 'older', bank, cutOver, older };
  const preselect = bank.remembered ?? (apart?.keptApart ? 'apart' : undefined);
  return { kind: 'ask', bank, cutOver, older, newer, ...(apart ? { apart } : {}), ...(preselect ? { preselect } : {}) };
}

export function steerOf(route: ImportRoute, choice: FileChoice | undefined): ImportSteer | undefined {
  switch (route.kind) {
    case 'older':
      return { choice: 'older', bankAccountId: route.bank.accountId, cutOver: route.cutOver };
    case 'apart':
      return { choice: 'apart' };
    case 'ask':
      if (choice === 'older') return { choice: 'older', bankAccountId: route.bank.accountId, cutOver: route.cutOver };
      return choice === 'apart' ? { choice: 'apart', bankAccountId: route.bank.accountId } : undefined;
    default:
      return undefined;
  }
}
