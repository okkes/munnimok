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
import { photoGoes } from '@/features/shopping/ReceiptSection';
import { Icon } from '@/ui/Icon';
import type { ReceiptFiled } from './useReceiptFiled';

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
  const suggestions = useMemo(() => {
    const known = (catId: string) => catId !== UNCATEGORIZED_ID && cats.byId(catId).id === catId;
    return new Map(suggestedPicks(receipt, known).map((pick) => [pick.line, pick.catId]));
  }, [receipt, cats]);
  return (
    <ReceiptCatsSheet
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      items={receipt.items}
      lineCats={receipt.lineCats}
      receiptCents={foreignTotal(receipt, currency)}
      currency={currency}
      netCents={money.netCents}
      settledCents={money.settledCents}
      initial={initial}
      suggestions={suggestions}
      onApply={onApply}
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
  const [filedState, setFiledState] = useState<{ filed: ReceiptFiled; base: ReviewDraft } | null>(null);

  const handFiled = !args.staged && filedState && filedState.filed.receiptId === receipt?.id ? filedState.filed : null;
  const base = handFiled && filedState ? filedState.base : args.base;
  const money = useMemo(() => txMoneyOf({ amountCents: tx?.amountCents ?? 0, catId: base?.catId, cats: base?.cats }), [tx?.amountCents, base?.catId, base?.cats]);
  const storedPicks = entry?.data.id === receipt?.id ? entry?.picks?.[tx?.id ?? ''] : undefined;
  const initial = handFiled?.picks ?? args.autoFiled?.picks ?? (picksStand(storedPicks, receipt?.items, money.held) ? (storedPicks ?? []) : []);
  // a line without its price counts: it takes a typed amount
  const lineCount = useMemo(() => receiptLines(receipt?.items).length + unpricedLines(receipt?.items).length, [receipt?.items]);
  const files =
    args.mayFile && !args.base?.splits?.length && !!tx && !!base && !!receipt && tx.amountCents < 0 && base.txType === 'expense' && !base.linkedAccountId &&
    lineCount > 0 && money.netCents > 0;

  const apply = (picks: ReceiptPick[]) => {
    if (!base || !receipt) return;
    const entries = picksSpread(picks, money.netCents, leftoverCat(picks, args.cats));
    if (entries.length === 0) return;
    const full = args.settledEntry ? [...entries, args.settledEntry] : entries;
    setFiledState({ filed: { draft: { ...withCats(base, full), catId: largest(entries).catId }, picks, receiptId: receipt.id }, base });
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
    open && files && tx && receipt ? (
      <LinesSheet receipt={receipt} currency={tx.currency} money={money} initial={initial} cats={args.cats} onClose={() => setOpen(false)} onApply={apply} />
    ) : null;

  return {
    filed: handFiled ?? args.autoFiled,
    door,
    sheet,
    settlePhoto: async () => {
      if (handFiled && receipt && photoGoes(receipt, args.ops)) await args.ops.removePhoto(receipt);
    },
  };
}
