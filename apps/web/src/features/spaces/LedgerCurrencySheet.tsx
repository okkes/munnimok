import type { ReactNode } from 'react';
import { CURRENCIES } from '@/domain/countries';
import { useLang } from '@/i18n';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';

// "ledger" is deliberate: it anchors budgets, goals and period totals for every member; display currency is on Profile
export function LedgerCurrencySheet({
  open,
  onOpenChange,
  value,
  onPick,
  testIdPrefix,
  disabled = false,
  note,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: string | undefined;
  onPick: (currency: string) => void;
  testIdPrefix: string;
  disabled?: boolean;
  note?: ReactNode;
}>) {
  const { t } = useLang();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('space.ledgerCurrency')} size="form" dragHandle>
      <div className="flex flex-col gap-3 pt-1">
        <p className="text-[12px] text-ink-3">{t('space.ledgerCurrencyInfo')}</p>
        {note}
        <div className="flex flex-wrap gap-2">
          {CURRENCIES.map((c) => (
            <Chip
              key={c}
              className="font-mono"
              testId={`${testIdPrefix}-${c}`}
              disabled={disabled}
              selected={value === c}
              onClick={() => {
                onPick(c);
                onOpenChange(false);
              }}
            >
              {c}
            </Chip>
          ))}
        </div>
      </div>
    </Sheet>
  );
}
