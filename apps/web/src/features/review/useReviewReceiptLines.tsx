import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ReceiptEntry } from '@/application/receiptLinks';
import type { ReceiptOps } from '@/application/receipts';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { leftoverCat, picksSpread, picksStand, receiptLines, suggestedPicks, txMoneyOf, unpricedLines } from '@/domain/receiptCats';
import type { TxMoney } from '@/domain/receiptCats';
import { foreignTotal } from '@/domain/storeReceipts';
import { withCats } from '@/domain/reviewDraft';
import type { ReviewDraft } from '@/domain/reviewDraft';
import type { ReceiptPick, ReceiptRow, TxSplitCat } from '@/db/types';
import { useLang } from '@/i18n';
import type { Catalog } from '@/features/categories/useCategories';
import { ReceiptCatsSheet } from '@/features/shopping/ReceiptCatsSheet';
import type { CatsReceipt } from '@/features/shopping/ReceiptCatsSheet';
import { photoGoes } from '@/features/shopping/ReceiptSection';
import { Icon } from '@/ui/Icon';
import type { ReceiptFiled } from './useReceiptFiled';

/** the lines' filing stands while its receipt is on the card: the one shown, or — between the card's two reads while it
 *  changes hands — the one the card holds; a person's pick of another receipt, or of none, lets it go */
export const keepsFiling = (filedOn: string, receipt: Pick<ReceiptRow, 'id'> | null, holds: (receiptId: string) => boolean): boolean =>
  receipt ? receipt.id === filedOn : holds(filedOn);

const largest = (entries: readonly TxSplitCat[]): TxSplitCat => entries.reduce((best, e) => (e.amountCents > best.amountCents ? e : best), entries[0]);

/** mounted only while open: the card need not keep the sheet's state */
function LinesSheet({
  receipt,
  currency,
  money,
  initial,
  cats,
  onClose,
  onApply,
}: Readonly<{
  receipt: ReceiptRow;
  currency: string;
  money: TxMoney;
  initial: readonly ReceiptPick[];
  cats: Catalog;
  onClose: () => void;
  onApply: (picks: ReceiptPick[]) => void;
}>) {
  const receipts = useMemo((): CatsReceipt[] => {
    const known = (catId: string) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId;
    const suggestions = new Map(suggestedPicks(receipt, known).map((pick) => [pick.line, pick.catId]));
    return [{ key: receipt.id, items: receipt.items, lineCats: receipt.lineCats, receiptCents: foreignTotal(receipt, currency), initial, suggestions }];
  }, [receipt, cats, currency, initial]);
  return (
    <ReceiptCatsSheet
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      receipts={receipts}
      currency={currency}
      netCents={money.netCents}
      settledCents={money.settledCents}
      onApply={([group]) => onApply(group?.picks ?? [])}
    />
  );
}

export interface ReviewReceiptLines {
  /** the card filed by its receipt's lines: by hand while nothing staged since outranks it, else because the receipt says the card's own amount */
  filed: ReceiptFiled | null;
  /** the door under the card's categories; nothing where the lines cannot file this card */
  door: ReactNode;
  sheet: ReactNode;
  /** after the confirm kept the picks: using a photo's lines says its reading is right */
  settlePhoto: () => Promise<void>;
}

/** the transaction page's "Categorise by receipt", staged on the card until its Confirm like every other choice there */
export function useReviewReceiptLines(args: {
  tx: { id: string; amountCents: number; currency: string } | undefined;
  /** what the lines refine: the person's staged draft, else the card's own */
  base: ReviewDraft | null;
  staged: ReviewDraft | null;
  receipt: ReceiptRow | null;
  /** the receipt attached now, with the picks it holds for this payment */
  entry: ReceiptEntry | null | undefined;
  /** #802: the receipt is this card's — suggested, being attached or attached — even while the card's own read of it
   *  has not caught up: a filing made on it stays */
  holds: (receiptId: string) => boolean;
  autoFiled: ReceiptFiled | null;
  /** the settled slice a spread keeps aside, re-attached on stage */
  settledEntry: TxSplitCat | undefined;
  /** the card's categories are the person's to edit; a split card is never filed by the payment's lines, whoever asks */
  mayFile: boolean;
  cats: Catalog;
  ops: Pick<ReceiptOps, 'canEdit' | 'removePhoto'>;
  /** the filing replaces what was staged by hand before it */
  onFiled: () => void;
}): ReviewReceiptLines {
  const { tx, receipt, entry } = args;
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  // the draft the lines refined stays with them: reopened, the sheet leaves the rest where it left it the first time
  const [filedState, setFiledState] = useState<{ filed: ReceiptFiled; base: ReviewDraft; receipt: ReceiptRow } | null>(null);

  const kept = !args.staged && filedState && keepsFiling(filedState.filed.receiptId, receipt, args.holds) ? filedState : null;
  const handFiled = kept?.filed ?? null;
  // a receipt changing hands (suggested, then attached) is still the one the lines were picked on
  const shown = receipt ?? kept?.receipt ?? null;
  const base = kept ? kept.base : args.base;
  const money = useMemo(() => txMoneyOf({ amountCents: tx?.amountCents ?? 0, catId: base?.catId, cats: base?.cats }), [tx?.amountCents, base?.catId, base?.cats]);
  const storedPicks = entry?.data.id === shown?.id ? entry?.picks?.[tx?.id ?? ''] : undefined;
  const initial = handFiled?.picks ?? args.autoFiled?.picks ?? (picksStand(storedPicks, shown?.items, money.held) ? (storedPicks ?? []) : []);
  // a line without its price counts: it takes a typed amount
  const lineCount = useMemo(() => receiptLines(shown?.items).length + unpricedLines(shown?.items).length, [shown?.items]);
  const files =
    args.mayFile && !args.base?.splits?.length && !!tx && !!base && !!shown && tx.amountCents < 0 && base.txType === 'expense' && !base.linkedAccountId &&
    lineCount > 0 && money.netCents > 0;

  const apply = (picks: ReceiptPick[]) => {
    if (!base || !shown) return;
    const entries = picksSpread(picks, money.netCents, leftoverCat(picks, args.cats));
    if (entries.length === 0) return;
    const full = args.settledEntry ? [...entries, args.settledEntry] : entries;
    setFiledState({ filed: { draft: { ...withCats(base, full), catId: largest(entries).catId }, picks, receiptId: shown.id }, base, receipt: shown });
    args.onFiled();
  };

  const door = files ? (
    <button
      data-testid="review-receipt-categorise"
      onClick={() => setOpen(true)}
      className="m-tap flex w-full items-center gap-2.5 border-none bg-transparent px-4 py-2.5 text-left text-[14px] text-ink"
    >
      <Icon name="shape-outline" size={18} color="var(--m-ink-3)" />
      <span className="min-w-0 flex-1 truncate">{t('receiptcats.door')}</span>
      <span className="text-[11px] text-ink-4" data-testid="review-receipt-categorise-lines">
        {lineCount === 1 ? t('receiptcats.lineOne') : t('receiptcats.lineN', { n: lineCount })}
      </span>
      <Icon name="pencil-outline" size={13} color="var(--m-ink-4)" />
    </button>
  ) : null;

  const sheet =
    open && files && tx && shown ? (
      <LinesSheet receipt={shown} currency={tx.currency} money={money} initial={initial} cats={args.cats} onClose={() => setOpen(false)} onApply={apply} />
    ) : null;

  return {
    filed: handFiled ?? args.autoFiled,
    door,
    sheet,
    settlePhoto: async () => {
      if (handFiled && shown && photoGoes(shown, args.ops)) await args.ops.removePhoto(shown);
    },
  };
}
