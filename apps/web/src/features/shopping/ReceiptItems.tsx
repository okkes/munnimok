import { useState } from 'react';
import type { ReactNode } from 'react';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { picksStand, txMoneyOf } from '@/domain/receiptCats';
import { lineCatOf, resolvedCat } from '@/domain/receiptLineCats';
import type { LineCatsOf } from '@/domain/receiptLineCats';
import { catParts, useCategories } from '@/features/categories/useCategories';
import { fmtCents } from '@/lib/money';
import { Icon } from '@/ui/Icon';
import { lineLabel } from './lineLabel';
import { ReceiptFigure } from './ReceiptFigure';
import type { ReceiptItem, ReceiptPick, ShownItem } from '@/db/types';

/** #648: a sub's name alone reads as another main's often enough ("Other", "Drinks"): the main stands before it,
 *  with the sub's own icon; a main's Other is the main */
export function useCatPath(): (catId: string) => { icon: string; color: string; label: string } {
  const { t } = useLang();
  const cats = useCategories();
  return (catId) => {
    const cat = cats.byId(catId);
    const parent = cat.parentId ? cats.byId(cat.parentId) : undefined;
    const said = catParts(cat, cats, t);
    return { icon: cat.icon, color: cat.color ?? parent?.color ?? 'var(--m-ink-3)', label: said.main ? `${said.main} › ${said.name}` : said.name };
  };
}

export function CatPath({
  catId,
  testId,
  className = '',
  block = false,
}: Readonly<{
  catId: string;
  testId?: string;
  className?: string;
  /** a line of its own: a short path must not slip up beside the text before it */
  block?: boolean;
}>) {
  const path = useCatPath()(catId);
  return (
    <span className={`${block ? 'flex' : 'inline-flex'} min-w-0 items-center gap-1 ${className}`} data-testid={testId}>
      <Icon name={path.icon} size={12} color={path.color} />
      <span className="truncate">{path.label}</span>
    </span>
  );
}

/** a quantity as what it measures: a weight or a volume with its unit, a count as "2×", one piece as nothing. A
 *  fraction nobody named a unit for stays a bare number: with "×" it would read as pieces */
export function formatQty(item: Pick<ReceiptItem, 'qty' | 'unit'>, lang: Lang): string {
  const { qty, unit } = item;
  if (qty === undefined || !Number.isFinite(qty)) return '';
  const number = new Intl.NumberFormat(LOCALES[lang], { maximumFractionDigits: 3 }).format(qty);
  if (unit) return `${number} ${unit}`;
  if (!Number.isInteger(qty)) return number;
  return qty === 1 ? '' : `${number}×`;
}

/** what a space filed each line under on one payment — only while the payment still holds what the picks placed there,
 *  the rule the categorise sheet opens with, so the lines and the sheet never tell two stories */
export function filedLines(
  picks: readonly ReceiptPick[] | undefined,
  items: readonly ReceiptItem[] | undefined,
  payment: Parameters<typeof txMoneyOf>[0] | undefined,
): ReadonlyMap<number, string> | undefined {
  if (!picks?.length || !payment || !picksStand(picks, items, txMoneyOf(payment).held)) return undefined;
  return new Map(picks.map((pick) => [pick.line, pick.catId]));
}

/** what stands under a line's name: its category, or for a discount what it comes off */
type Under = { catId: string } | { lines: number } | 'receipt' | undefined;

// a product whose price is not known is still a product a discount can come off
const isProduct = (item: ReceiptItem | undefined): boolean => !!item && !item.kind && (item.totalCents === null || item.totalCents > 0);

// a deposit or fee handed back lowers what was paid, never one product; a discount nobody tied to lines is the receipt's
function discountTargets(receipt: LineCatsOf & { items: readonly ReceiptItem[] }, index: number): number[] {
  const { kind } = receipt.items[index];
  const off = kind === 'deposit' || kind === 'fee' ? undefined : lineCatOf(receipt, index)?.off;
  return Array.isArray(off) ? [...new Set(off)].filter((at) => isProduct(receipt.items[at])) : [];
}

function discountUnder(targets: readonly number[], catOf: (index: number) => string | undefined): Under {
  if (targets.length === 0) return 'receipt';
  const shared = new Set(targets.map(catOf));
  const [only] = shared;
  if (shared.size === 1 && only) return { catId: only };
  // a single line without a category shows none, as that line itself does
  return targets.length > 1 ? { lines: targets.length } : undefined;
}

function UnderName({ under, rowId }: Readonly<{ under: Under; rowId: (what: string) => string }>) {
  const { t } = useLang();
  if (under === undefined) return null;
  if (under === 'receipt' || 'lines' in under) {
    return (
      <span className="block text-[11px] text-ink-4" data-testid={rowId('item-spread')}>
        {under === 'receipt' ? t('receipt.spreadReceipt') : t('receipt.spreadLines', { n: under.lines })}
      </span>
    );
  }
  return <CatPath block catId={under.catId} testId={rowId('item-cat')} className="text-[11px] text-ink-4" />;
}

function ItemRow({
  name,
  under,
  discount,
  qty,
  amount,
  rowId,
}: Readonly<{ name: string; under: Under; discount: string; qty: string; amount: ReactNode; rowId: (what: string) => string }>) {
  return (
    // the amount column never wraps or gives way: a long name wraps in its own column instead
    <div className="flex items-baseline gap-2 border-b border-line-2 py-2.5 text-[13px] last:border-0" data-testid={rowId('item')}>
      <div className="min-w-0 flex-1">
        <span className="block break-words text-ink">{name}</span>
        <UnderName under={under} rowId={rowId} />
        {discount && (
          <span className="block text-[11px] text-ink-4" data-testid={rowId('item-discount')}>
            {discount}
          </span>
        )}
      </div>
      {qty && (
        <span className="shrink-0 text-[11px] whitespace-nowrap text-ink-4" data-testid={rowId('item-qty')}>
          {qty}
        </span>
      )}
      <span className="m-num shrink-0 whitespace-nowrap text-ink">{amount}</span>
    </div>
  );
}

// the lines of a receipt as rows: the receipt's own screen frames them, a transaction shows them inside its receipt card
export function ReceiptItems({
  items,
  currency,
  lineCats,
  chosen,
  testIdPrefix = 'receipt',
  limit,
}: Readonly<{
  items: readonly ShownItem[];
  currency: string;
  /** the reader's answers: which lines a discount comes off */
  lineCats?: NonNullable<LineCatsOf['lineCats']>;
  /** what the space filed each line under (by its place), where it is looked at from a space that did */
  chosen?: ReadonlyMap<number, string>;
  testIdPrefix?: string;
  /** more lines than this fold behind "Show all" — a long receipt must not bury the transaction under it */
  limit?: number;
}>) {
  const { t, lang } = useLang();
  // a receipt is seen from every space that reads its feed: a line shows only a category this space has
  const cats = useCategories();
  const [all, setAll] = useState(false);
  const money = (cents: number) => fmtCents(cents, currency, lang);
  const id = (suffix: string): string => `${testIdPrefix}-${suffix}`;
  const folded = !all && limit !== undefined && items.length > limit;
  const shown = folded ? items.slice(0, limit) : items;
  // the space's own pick wins: the reader's answer is a suggestion, what was filed is the space's word
  const catOf = (index: number): string | undefined => resolvedCat(chosen?.get(index), cats) ?? resolvedCat(items[index]?.catId, cats);
  const underOf = (item: ReceiptItem, index: number): Under => {
    if (item.totalCents !== null && item.totalCents < 0) return discountUnder(discountTargets({ items, lineCats }, index), catOf);
    const catId = catOf(index);
    return catId ? { catId } : undefined;
  };
  return (
    <>
      {shown.map((item, index) => (
        // two identical lines on one receipt are two lines: the position keeps them apart
        <ItemRow
          key={`${index}-${item.name}-${item.totalCents}`}
          name={lineLabel(item.name, t)}
          under={underOf(item, index)}
          discount={item.discountCents ? [money(item.discountCents), item.discountLabel].filter(Boolean).join(' · ') : ''}
          qty={formatQty(item, lang)}
          amount={<ReceiptFigure cents={item.totalCents} sure={item.sure} currency={currency} testId={id(`item-amount-${index}`)} />}
          rowId={(what) => id(`${what}-${index}`)}
        />
      ))}
      {folded && (
        <button
          data-testid={id('items-all')}
          onClick={() => setAll(true)}
          className="m-tap flex w-full items-center justify-center gap-1 border-none bg-transparent py-2.5 text-[12px] font-medium text-accent-deep"
        >
          {t('receipt.itemsAll', { n: items.length })}
          <Icon name="chevron-down" size={14} />
        </button>
      )}
    </>
  );
}
