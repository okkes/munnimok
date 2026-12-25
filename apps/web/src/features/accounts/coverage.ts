import { LOCALES } from '@/i18n';
import { localDate } from '@/domain/periods';
import type { Lang } from '@/i18n';
import type { AccountRow } from '@/db/types';

export const uncoveredDateText = (since: string, lang: Lang): string =>
  since ? localDate(since).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

// a statement file stamps lastSyncedAt when it is read in: that moment is an import, "synced" is a connection's word
export const freshnessKeys = (account: Pick<AccountRow, 'source'>) =>
  account.source === 'connector'
    ? ({ line: 'acct.lastSynced', label: 'acct.lastSyncedLabel' } as const)
    : ({ line: 'acct.lastImported', label: 'acct.lastImportedLabel' } as const);
