import { useLang } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import type { FigureSure } from '@/db/types';
import { fmtCents } from '@/lib/money';

// #797: a figure the receipt does not state is never shown as 0, and one worked out is never shown as if printed

/** the figure as one line of text says it: the amount, "≈ amount" when worked out, the words for one not known */
export function receiptFigureText(cents: number | null, sure: FigureSure | undefined, currency: string, lang: Lang, t: TFunc): string {
  if (typeof cents !== 'number') return t('receipt.figure.missing');
  const money = fmtCents(cents, currency, lang);
  return sure === 'est' ? `≈ ${money}` : money;
}

/** `hint`: the room for the words under the figure (the receipt's own page); elsewhere they are its tooltip and a
 *  screen reader's */
export function ReceiptFigure({
  cents,
  sure,
  currency,
  total = false,
  hint = false,
  testId,
  className = '',
}: Readonly<{
  cents: number | null;
  sure?: FigureSure;
  currency: string;
  /** a receipt's total, worked out from its lines (a line's own price is worked out otherwise) */
  total?: boolean;
  hint?: boolean;
  testId?: string;
  className?: string;
}>) {
  const { t, lang } = useLang();
  if (typeof cents !== 'number') {
    const words = t('receipt.figure.missing');
    return (
      <span className={className} data-testid={testId} data-figure="missing" title={words}>
        <span aria-hidden="true" className="text-ink-4">
          —
        </span>
        <span className="sr-only">{words}</span>
        {hint && <span className="block text-[11px] font-normal text-ink-4" aria-hidden="true">{words}</span>}
      </span>
    );
  }
  const money = fmtCents(cents, currency, lang);
  if (sure !== 'est') {
    return (
      <span className={className} data-testid={testId}>
        {money}
      </span>
    );
  }
  const words = t(total ? 'receipt.figure.estTotal' : 'receipt.figure.est');
  return (
    <span className={className} data-testid={testId} data-figure="est" title={words}>
      <span aria-hidden="true">≈ </span>
      {money}
      <span className="sr-only">{`, ${words}`}</span>
      {hint && <span className="block text-[11px] font-normal text-ink-4" aria-hidden="true">{words}</span>}
    </span>
  );
}
