import type { AccountRow } from '@/db/types';
import { useLang } from '@/i18n';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { loanFacts } from './loanFacts';

/** #780: a loan's terms where an account's facts are read: the sheets of All accounts and of a space's accounts */
export function LoanFactsCard({ account, testId, className }: Readonly<{ account: AccountRow; testId: string; className?: string }>) {
  const { t, lang } = useLang();
  const { fmtSensitive } = useDisplayMoney();
  const facts = loanFacts(account, t, lang, (cents) => fmtSensitive(cents, account.currency, { asRecorded: true }));
  if (facts.length === 0) return null;
  return (
    <div data-testid={testId} className={className}>
      <div className="m-cap px-1 pb-1.5">{t('debts.loanDetails')}</div>
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        {facts.map((fact) => (
          <div
            key={fact.key}
            data-testid={`${testId}-${fact.key}`}
            className="flex items-center justify-between gap-3 border-b border-line-2 px-4 py-3 text-[13px] last:border-0"
          >
            <span className="text-ink-3">{fact.label}</span>
            <span className="min-w-0 truncate text-right font-mono text-[12px] text-ink">{fact.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
