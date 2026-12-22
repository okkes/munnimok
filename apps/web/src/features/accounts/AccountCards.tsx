import type { TransactionRow } from '@/db/types';
import { useLang } from '@/i18n';
import { fmtCents } from '@/lib/money';
import { cleanBankText } from '@/lib/text';

export function TxLine({ tx }: Readonly<{ tx: TransactionRow }>) {
  const { lang } = useLang();
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-ink">{cleanBankText(tx.merchant)}</span>
        <span className="block text-[11px] text-ink-4">{tx.date}</span>
      </span>
      <span className="m-num shrink-0 text-[13px] font-semibold text-ink">{fmtCents(tx.amountCents, tx.currency, lang, { sign: true })}</span>
    </span>
  );
}

/** one side of a pair of accounts that may be the same real account */
export function AccountSideCard({
  label,
  name,
  kind,
  number,
  testId,
}: Readonly<{ label: string; name: string; kind: string; number: string | undefined; testId: string }>) {
  return (
    <div className="min-w-0 flex-1 rounded-card border border-line bg-surface px-4 py-3" data-testid={testId}>
      <span className="m-cap block text-[10px] text-ink-4">{label}</span>
      <span className="block truncate text-[14px] font-semibold text-ink">{name}</span>
      <span className="block truncate text-[11px] text-ink-3">
        {kind}
        {number ? ` · ${number}` : ''}
      </span>
    </div>
  );
}
