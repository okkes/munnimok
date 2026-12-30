import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ReceiptEntry } from '@/application/receiptLinks';
import type { ReceiptOps } from '@/application/receipts';
import { correctionsOf } from '@/domain/linePreferences';
import type { LineReading } from '@/domain/linePreferences';
import { leftoverCat, picksSpread, picksStandAll, receiptLines, suggestedPicks, txMoneyOf, unpricedLines } from '@/domain/receiptCats';
import type { TxMoney } from '@/domain/receiptCats';
import { foreignTotal, inOtherCurrency, knownTotal } from '@/domain/storeReceipts';
import { withCats } from '@/domain/reviewDraft';
import type { ReviewDraft } from '@/domain/reviewDraft';
import type { ReceiptPick, ReceiptRow, TxSplitCat } from '@/db/types';
import { useLang } from '@/i18n';
import type { Catalog } from '@/features/categories/useCategories';
import { ReceiptCatsSheet } from '@/features/shopping/ReceiptCatsSheet';
import type { CatsPicks, CatsReceipt } from '@/features/shopping/ReceiptCatsSheet';
import { photoGoes, receiptWho } from '@/features/shopping/ReceiptSection';
import { useLineReading } from '@/features/shopping/useLineReading';
import { Icon } from '@/ui/Icon';
import type { ReceiptFiled } from './useReceiptFiled';

/** the lines' filing stands while its receipts are on the card: those shown, or — between the card's two reads while they
 *  change hands — those the card holds; a person's pick of other receipts, or of none, lets it go */
export const keepsFiling = (filedOn: readonly string[], receipts: readonly Pick<ReceiptRow, 'id'>[], holds: (receiptId: string) => boolean): boolean =>
  receipts.length > 0
    ? receipts.length === filedOn.length && receipts.every((receipt) => filedOn.includes(receipt.id))
    : filedOn.every((receiptId) => holds(receiptId));

const largest = (entries: readonly TxSplitCat[]): TxSplitCat => entries.reduce((best, e) => (e.amountCents > best.amountCents ? e : best), entries[0]);

const suggestionsOf = (receipt: ReceiptRow, reading: LineReading): Map<number, string> => new Map(suggestedPicks(receipt, reading).map((pick) => [pick.line, pick.catId]));

/** mounted only while open: the card need not keep the sheet's state */
function LinesSheet({
  shown,
  currency,
  money,
  initialOf,
  reading,
  onClose,
  onApply,
}: Readonly<{
  shown: readonly ReceiptRow[];
  currency: string;
  money: TxMoney;
  initialOf: (receiptId: string) => readonly ReceiptPick[];
  reading: LineReading;
  onClose: () => void;
  onApply: (groups: CatsPicks[]) => void;
}>) {
  const { t } = useLang();
  const receipts = useMemo((): CatsReceipt[] => {
    return shown.map((receipt) => ({
      key: receipt.id,
      header: { who: receiptWho(receipt, t), date: receipt.date, totalCents: knownTotal(receipt), totalSure: receipt.totalSure },
      items: receipt.items,
      lineCats: receipt.lineCats,
      receiptCents: foreignTotal(receipt, currency),
      initial: initialOf(receipt.id),
      suggestions: suggestionsOf(receipt, reading),
    }));
    // initialOf is read as it stands when the sheet mounts: the sheet owns its lines while open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, reading, currency, t]);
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
  /** #806: the receipts the card holds once confirmed as it stands */
  receipts: readonly ReceiptRow[];
  /** the receipts attached now, with the picks each holds for this payment */
  entries: readonly ReceiptEntry[];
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
  const { tx, receipts, entries } = args;
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const reading = useLineReading(args.cats);
  // the draft the lines refined stays with them: reopened, the sheet leaves the rest where it left it the first time
  const [filedState, setFiledState] = useState<{ filed: ReceiptFiled; base: ReviewDraft; receipts: readonly ReceiptRow[] } | null>(null);

  const kept = !args.staged && filedState && keepsFiling(filedState.filed.sets.map((set) => set.receiptId), receipts, args.holds) ? filedState : null;
  const handFiled = kept?.filed ?? null;
  // receipts changing hands (suggested, then attached) are still the ones the lines were picked on
  const shown = receipts.length > 0 ? receipts : (kept?.receipts ?? []);
  const base = kept ? kept.base : args.base;
  const money = useMemo(() => txMoneyOf({ amountCents: tx?.amountCents ?? 0, catId: base?.catId, cats: base?.cats }), [tx?.amountCents, base?.catId, base?.cats]);
  const storedOf = (receiptId: string) => entries.find((one) => one.data.id === receiptId)?.picks?.[tx?.id ?? ''];
  const stand = picksStandAll(shown.map((receipt) => ({ picks: storedOf(receipt.id), items: receipt.items })), money.held);
  const filedSets = handFiled?.sets ?? args.autoFiled?.sets;
  const initialOf = (receiptId: string): readonly ReceiptPick[] => {
    if (filedSets) return filedSets.find((set) => set.receiptId === receiptId)?.picks ?? [];
    return stand ? (storedOf(receiptId) ?? []) : [];
  };
  // a line without its price counts: it takes a typed amount
  const lineCount = useMemo(() => shown.reduce((sum, receipt) => sum + receiptLines(receipt.items).length + unpricedLines(receipt.items).length, 0), [shown]);
  // several receipts are read together only in the payment's own currency
  const oneMoney = shown.length === 1 || shown.every((receipt) => !inOtherCurrency(receipt, tx?.currency));
  const files =
    !!reading && args.mayFile && !args.base?.splits?.length && !!tx && !!base && shown.length > 0 && oneMoney && tx.amountCents < 0 && base.txType === 'expense' &&
    !base.linkedAccountId && lineCount > 0 && money.netCents > 0;

  const apply = (groups: CatsPicks[]) => {
    if (!base || !reading || shown.length === 0) return;
    const picks = groups.flatMap((group) => group.picks);
    const spread = picksSpread(picks, money.netCents, leftoverCat(picks, args.cats));
    if (spread.length === 0) return;
    const full = args.settledEntry ? [...spread, args.settledEntry] : spread;
    const sets = groups.map((group) => ({ receiptId: group.key, picks: group.picks }));
    // against what the payment held before the card: a correction made on it stands when its sheet is opened once more
    const corrections = shown.flatMap((receipt) =>
      correctionsOf(receipt, sets.find((set) => set.receiptId === receipt.id)?.picks ?? [], stand ? (storedOf(receipt.id) ?? []) : [], suggestionsOf(receipt, reading)),
    );
    setFiledState({ filed: { draft: { ...withCats(base, full), catId: largest(spread).catId }, sets, corrections }, base, receipts: shown });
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
      <span className="text-[11px] text-ink-3" data-testid="review-receipt-categorise-lines">
        {lineCount === 1 ? t('receiptcats.lineOne') : t('receiptcats.lineN', { n: lineCount })}
      </span>
      <Icon name="pencil-outline" size={13} color="var(--m-ink-3)" />
    </button>
  ) : null;

  const sheet =
    open && files && tx && reading ? (
      <LinesSheet shown={shown} currency={tx.currency} money={money} initialOf={initialOf} reading={reading} onClose={() => setOpen(false)} onApply={apply} />
    ) : null;

  return {
    filed: handFiled ?? args.autoFiled,
    door,
    sheet,
    settlePhoto: async () => {
      if (!handFiled) return;
      for (const receipt of shown) if (photoGoes(receipt, args.ops)) await args.ops.removePhoto(receipt);
    },
  };
}
