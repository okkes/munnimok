import { LOCALES, useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';

// a person knows their data by what it is, not by the store's tables: related tables share one name
const KIND_KEYS: Readonly<Record<string, TranslationKey>> = {
  space: 'sync.kind.space',
  graph: 'sync.kind.space',
  account: 'sync.kind.account',
  accountLink: 'sync.kind.account',
  category: 'sync.kind.category',
  transaction: 'sync.kind.transaction',
  txMeta: 'sync.kind.transaction',
  txSeen: 'sync.kind.transaction',
  recurring: 'sync.kind.recurring',
  recurringDismiss: 'sync.kind.recurring',
  budget: 'sync.kind.budget',
  plan: 'sync.kind.budget',
  planSubject: 'sync.kind.budget',
  event: 'sync.kind.event',
  eventInfo: 'sync.kind.event',
  eventSpace: 'sync.kind.event',
  eventTx: 'sync.kind.event',
  eventFile: 'sync.kind.event',
  eventSplit: 'sync.kind.event',
  goal: 'sync.kind.goal',
  goalContribution: 'sync.kind.goal',
  receipt: 'sync.kind.receipt',
  receiptLink: 'sync.kind.receipt',
  receiptFile: 'sync.kind.receipt',
  linePreference: 'sync.kind.receipt',
  storeConn: 'sync.kind.receipt',
  storeConnLink: 'sync.kind.receipt',
  holding: 'sync.kind.investment',
  lot: 'sync.kind.investment',
};

export const changeKindKey = (entity: string): TranslationKey => KIND_KEYS[entity] ?? 'sync.kind.other';

export function useWhen(): (ms: number) => string {
  const { lang } = useLang();
  return (ms) => new Date(ms).toLocaleString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
