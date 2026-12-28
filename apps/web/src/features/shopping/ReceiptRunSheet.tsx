import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { useRateBook } from '@/application/fxBook';
import { outlookOf } from '@/application/receiptRun';
import type { RunOutlook, RunPlan } from '@/application/receiptRun';
import { majorValue } from '@/domain/currency';
import { convert } from '@/domain/fx';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { fmtCents } from '@/lib/money';
import { Button } from '@/ui/Button';
import { Sheet } from '@/ui/Sheet';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { askAllowance } from './receiptAi';

/** the day reading is back, as the person writes a date */
export const backOn = (iso: string, lang: Lang): string => new Date(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'long' });

/** in the person's display currency where munni has a rate, else in the one the reader is paid in, named by its code */
function useCostText(): (cost: NonNullable<RunOutlook['cost']>) => string {
  const { lang } = useLang();
  const { displayCurrency } = useDisplayMoney();
  const book = useRateBook();
  return ({ currency, cents }) => {
    if (displayCurrency) {
      const out = convert({ cents, currency }, displayCurrency, 'latest', book);
      if (out.kind !== 'noRate') return fmtCents(Math.max(1, out.cents), displayCurrency, lang);
    }
    return new Intl.NumberFormat(LOCALES[lang], { style: 'currency', currency, currencyDisplay: 'code' }).format(majorValue(cents, currency));
  };
}

function Fact({ label, testId, children }: Readonly<{ label: string; testId: string; children: ReactNode }>) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line-2 px-4 py-2.5 last:border-0">
      <dt className="min-w-0 text-[13px] leading-snug text-ink-2">{label}</dt>
      <dd className="shrink-0 text-right text-[13px] font-medium text-ink" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

function Outlook({ outlook }: Readonly<{ outlook: RunOutlook }>) {
  const { t, lang } = useLang();
  const costText = useCostText();
  const { now, later, left, cost } = outlook;
  const when = backOn(outlook.back, lang);
  const parts = now === 0 ? t('receipts.run.planLater', { when }) : t('receipts.run.planParts', { now, later, when });
  return (
    <>
      <dl className="overflow-hidden rounded-card border border-line bg-surface">
        <Fact label={t('receipts.run.receipts')} testId="receipt-run-receipts">
          {outlook.receipts}
        </Fact>
        <Fact label={t('receipts.run.reads')} testId="receipt-run-reads">
          {t('receipts.run.atMost', { n: outlook.reads })}
        </Fact>
        <Fact label={t(outlook.by === 'month' ? 'receipts.run.leftMonth' : 'receipts.run.leftDay')} testId="receipt-run-left">
          {left ?? t('receipts.run.noLimit')}
        </Fact>
        <Fact label={t('receipts.run.cost')} testId="receipt-run-cost">
          {cost ? t('receipts.run.costAbout', { amount: costText(cost) }) : t('receipts.run.costUnknown')}
        </Fact>
      </dl>
      <p className="px-1 text-[13px] leading-snug text-ink" data-testid="receipt-run-plan">
        {later === 0 ? t('receipts.run.planAll') : parts}
      </p>
      <p className="px-1 text-[12px] leading-snug text-ink-3">
        {t('receipts.run.background')} {t(cost ? 'receipts.run.costNote' : 'receipts.run.knownNote')}
      </p>
    </>
  );
}

/** What reading every due receipt comes to, before a single one is read: from the device's own count and the server's */
export function ReceiptRunSheet({
  plan,
  open,
  onOpenChange,
  onGo,
}: Readonly<{ plan: RunPlan | null; open: boolean; onOpenChange: (open: boolean) => void; onGo: (plan: RunPlan) => Promise<unknown> }>) {
  const { t } = useLang();
  const [outlook, setOutlook] = useState<RunOutlook | 'unknown' | null>(null);
  const [starting, setStarting] = useState(false);
  const start = useWriteFailure('receipts.run');

  const look = useCallback(async (of: RunPlan): Promise<RunOutlook | 'unknown'> => {
    const allowance = await askAllowance();
    return allowance ? outlookOf(of, allowance) : 'unknown';
  }, []);
  useEffect(() => {
    if (!open || !plan) return;
    let current = true;
    setOutlook(null);
    void look(plan).then((found) => current && setOutlook(found));
    return () => {
      current = false;
    };
  }, [open, plan, look]);

  const retry = async () => {
    if (!plan) return;
    setOutlook(null);
    setOutlook(await look(plan));
  };
  const go = async () => {
    if (!plan) return;
    setStarting(true);
    const kept = await start.run(() => onGo(plan));
    setStarting(false);
    if (kept) onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('receipts.run.title')} size="form">
      <div className="flex flex-col gap-3 pt-1" data-testid="receipt-run-sheet">
        {outlook === null && (
          <output className="px-1 text-[13px] text-ink-3" data-testid="receipt-run-counting">
            {t('receipts.run.counting')}
          </output>
        )}
        {outlook === 'unknown' && (
          <>
            <p className="px-1 text-[13px] leading-snug text-ink-2" role="alert" data-testid="receipt-run-unknown">
              {t('receipts.run.unknown')}
            </p>
            <Button variant="outline" data-testid="receipt-run-retry" onClick={() => void retry()}>
              {t('receipts.run.retry')}
            </Button>
          </>
        )}
        {outlook !== null && outlook !== 'unknown' && (
          <>
            <Outlook outlook={outlook} />
            <WriteFailedNote show={start.failed} testId="receipt-run-failed" />
            <Button data-testid="receipt-run-go" disabled={starting} onClick={() => void go()}>
              {t('receipts.run.go')}
            </Button>
          </>
        )}
        <Button variant="outline" data-testid="receipt-run-not-now" onClick={() => onOpenChange(false)}>
          {t('receipts.run.notNow')}
        </Button>
      </div>
    </Sheet>
  );
}
