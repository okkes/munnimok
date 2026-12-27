import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { localDate } from '@/domain/periods';
import { LOCALES, useLang } from '@/i18n';
import { Icon } from '@/ui/Icon';
import { Chip } from '@/ui/primitives';
import { SearchField } from '@/ui/SearchField';
import type { ReceiptRow } from '@/db/types';
import { knownTotal } from '@/domain/storeReceipts';
import { ReceiptFigure } from './ReceiptFigure';
import { ReceiptState } from './ReceiptState';
import { itemCount, receiptFilter, receiptName, receiptParties } from './receiptPick';
import { useReceiptCurrencyOf } from './useReceiptCurrency';

/** the source a photo carries; its chip reads "Scanned" */
export const PHOTO_SOURCE = 'photo';

export interface ReceiptListItem {
  receipt: ReceiptRow;
  /** a space's list: the transactions holding the receipt — absent where linking is not this list's business */
  txIds?: readonly string[];
  /** #648: a space's list says where each receipt lives — in the space itself, or in a feed shared with it */
  scope?: 'space' | 'global';
}

const MARK_TONES = {
  plain: 'text-ink-3',
  warning: 'text-warning',
  accent: 'text-accent-deep',
} as const;

// a word per mark left a Dutch shop's name a few letters on a phone: the icon shows it, the word stays for a screen
// reader and for a pointer that rests on it
function RowMark({
  icon,
  label,
  tone = 'plain',
  testId,
  scope,
  children,
}: Readonly<{ icon: string; label: string; tone?: keyof typeof MARK_TONES; testId: string; scope?: string; children?: ReactNode }>) {
  return (
    <span className={`flex shrink-0 items-center gap-0.5 ${MARK_TONES[tone]}`} title={label} data-testid={testId} data-scope={scope}>
      <Icon name={icon} size={16} />
      {children}
      <span className="sr-only">{label}</span>
    </span>
  );
}

const byDay = (items: readonly ReceiptListItem[]): [string, ReceiptListItem[]][] => {
  const days = new Map<string, ReceiptListItem[]>();
  for (const item of items) {
    const day = item.receipt.date.slice(0, 10);
    const list = days.get(day) ?? [];
    list.push(item);
    days.set(day, list);
  }
  return [...days.entries()].sort(([a], [b]) => b.localeCompare(a));
};

// #648: one list for a space's receipts and the person's own: by day like the transactions, a chip per shop and one
// for the scanned ones, the transactions' search rule (a name, an item or an amount's digits)
export function ReceiptList({
  items,
  linkState = false,
  onOpen,
  empty,
  children,
}: Readonly<{
  /** undefined while the rows are read */
  items: readonly ReceiptListItem[] | undefined;
  /** a space's list says which receipts hold no transaction yet and offers them as a filter */
  linkState?: boolean;
  onOpen: (receipt: ReceiptRow) => void;
  empty: ReactNode;
  /** stands between the filters and the days (a space's matches to check) */
  children?: ReactNode;
}>) {
  const { t, lang } = useLang();
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<string | null>(null);
  const [unlinkedOnly, setUnlinkedOnly] = useState(false);

  const all = useMemo(() => items ?? [], [items]);
  const shops = useMemo(() => receiptParties(all.map((item) => item.receipt).filter((r) => r.source !== PHOTO_SOURCE), t('receipt.sourcePhoto')), [all, t]);
  const scanned = all.some((item) => item.receipt.source === PHOTO_SOURCE);
  const unlinkedCount = linkState ? all.filter((item) => !item.txIds?.length).length : 0;
  const receipts = useMemo(() => all.map((item) => item.receipt), [all]);
  const currencyOf = useReceiptCurrencyOf(receipts, undefined);

  const days = useMemo(() => {
    const matches = receiptFilter(query, source);
    return byDay(all.filter((item) => (!unlinkedOnly || !item.txIds?.length) && matches(item.receipt)));
  }, [all, query, source, unlinkedOnly]);

  const fmtDay = (iso: string) =>
    new Intl.DateTimeFormat(LOCALES[lang], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(localDate(iso));
  const pick = (next: string) => setSource((current) => (current === next ? null : next));

  const renderRow = ({ receipt, txIds, scope }: ReceiptListItem) => {
    const shownIn = currencyOf(receipt);
    const photo = receipt.source === PHOTO_SOURCE;
    const holders = txIds?.length ?? 0;
    const facts = [receipt.items?.length ? itemCount(receipt.items.length, t) : '', photo && receipt.merchant ? t('receipts.scanned') : ''].filter(Boolean);
    return (
      <button
        key={receipt.id}
        data-testid={`receipt-row-${receipt.id}`}
        onClick={() => onOpen(receipt)}
        className="m-tap flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-line-2 px-4 py-3 text-left last:border-0"
      >
        <Icon name={photo ? 'camera-outline' : 'storefront-outline'} size={18} color="var(--m-ink-3)" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-ink">{receiptName(receipt, t('receipt.sourcePhoto'))}</span>
          {facts.length > 0 && <span className="block text-[11px] text-ink-3">{facts.join(' · ')}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {!!receipt.documents?.length && <RowMark icon="file-pdf-box" label={t('receipts.invoice')} testId={`receipt-invoice-${receipt.id}`} />}
          {scope && (
            <RowMark
              icon={scope === 'space' ? 'account-group-outline' : 'earth'}
              label={t(scope === 'space' ? 'receipts.markSpace' : 'receipts.markGlobal')}
              testId={`receipt-scope-${receipt.id}`}
              scope={scope}
            />
          )}
          {linkState && holders === 0 && <RowMark icon="link-off" label={t('receipts.unmatched')} tone="warning" testId={`receipt-unmatched-${receipt.id}`} />}
          {holders > 1 && (
            <RowMark icon="link-variant" label={t('receipt.attachedToN', { n: holders })} tone="accent" testId={`receipt-multi-${receipt.id}`}>
              <span aria-hidden="true" className="m-num text-[11px] font-semibold">
                {holders}
              </span>
            </RowMark>
          )}
        </span>
        <span className="shrink-0 text-right">
          {shownIn && (
            <ReceiptFigure
              cents={knownTotal(receipt)}
              sure={receipt.totalSure}
              currency={shownIn}
              total
              testId={`receipt-total-${receipt.id}`}
              className="m-num text-[13px] font-semibold text-ink"
            />
          )}
        </span>
        <ReceiptState state={receipt.orderState} testId={`receipt-state-${receipt.id}`} ownLine />
      </button>
    );
  };

  return (
    <>
      <SearchField testId="receipts-search" value={query} onChange={setQuery} placeholder={t('receipts.searchPlaceholder')} className="mb-2" />
      {(unlinkedCount > 0 || scanned || shops.length > 0) && (
        <div className="mb-2 flex flex-wrap gap-1.5" data-testid="receipts-filters">
          {unlinkedCount > 0 && (
            <Chip testId="receipts-filter-unlinked" selected={unlinkedOnly} onClick={() => setUnlinkedOnly((v) => !v)}>
              {/* the rows' own mark, beside the words it stands for */}
              <Icon name="link-off" size={14} />
              {t('receipts.unlinkedOnly', { n: unlinkedCount })}
            </Chip>
          )}
          {scanned && (
            <Chip testId="receipts-filter-scanned" selected={source === PHOTO_SOURCE} onClick={() => pick(PHOTO_SOURCE)}>
              {t('receipts.scanned')}
            </Chip>
          )}
          {shops.map((shop) => (
            <Chip key={shop.source} testId={`receipts-filter-${shop.source}`} selected={source === shop.source} onClick={() => pick(shop.source)}>
              {shop.label}
            </Chip>
          ))}
        </div>
      )}
      {children}
      {days.map(([day, rows]) => (
        <div key={day} data-testid={`receipts-day-${day}`}>
          <div className="m-cap sticky top-0 z-10 -mx-1 mt-4 mb-1 bg-bg px-2 py-1">{fmtDay(day)}</div>
          <div className="overflow-hidden rounded-card border border-line bg-surface">{rows.map(renderRow)}</div>
        </div>
      ))}
      {items && days.length === 0 && (all.length === 0 ? empty : <p className="px-6 pt-10 text-center text-[13px] text-ink-3" data-testid="receipts-none-found">{t('receipts.noneFound')}</p>)}
    </>
  );
}
