import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { useStoreConnMetas } from '@/application/connections';
import { useSpaceTransactions } from '@/application/transactions';
import { receiptLinkId } from '@/domain/feedIds';
import { firstTxId } from '@/domain/receiptLink';
import type { ReceiptRow } from '@/db/types';
import { Button } from '@/ui/Button';
import { Sheet } from '@/ui/Sheet';
import { ReceiptBody, receiptTitle } from './ReceiptBody';
import { filedLines } from './ReceiptItems';
import { useReceiptCurrencyOf } from './useReceiptCurrency';

/** what the space filed the receipt's lines under, on the first payment it put the receipt on; read only while the look
 *  is open, as the picker holds the sheet the whole time */
function useFiledHere(receipt: ReceiptRow | null, open: boolean): ReadonlyMap<number, string> | undefined {
  const { store, spaceId } = useData();
  const receiptId = open ? receipt?.id : undefined;
  const link = useQuery(store, async () => (receiptId ? store.get('receiptLink', receiptLinkId(spaceId, receiptId)) : undefined), [spaceId, receiptId]);
  const txId = link?.deleted === 0 ? firstTxId(link) : undefined;
  const txs = useSpaceTransactions(!!txId);
  return txId ? filedLines(link?.picks?.[txId], receipt?.items, txs?.find((tx) => tx.id === txId)) : undefined;
}

// a look at a receipt without leaving the flow: the picker keeps its search, party chip and scroll
// full height: the PDF wants every pixel
export function ReceiptPeekSheet({
  open,
  onOpenChange,
  receipt,
  currency,
  onPick,
  onChange,
  testIdPrefix = 'receipt-peek',
}: Readonly<{
  open: boolean;
  onOpenChange: (next: boolean) => void;
  /** the receipt on show — kept through the close animation, so the body never empties mid-slide */
  receipt: ReceiptRow | null;
  /** the payment's currency where the receipt is looked at for one; undefined where it is not */
  currency: string | undefined;
  /** "Attach this one": the receipt is picked and the host closes both sheets; absent = a look only */
  onPick?: (receipt: ReceiptRow) => void;
  /** #786: the look comes first and the way to another receipt is on it */
  onChange?: () => void;
  testIdPrefix?: string;
}>) {
  const { t } = useLang();
  const metas = useStoreConnMetas();
  const connection = receipt?.instanceId ? metas?.find((m) => m.id === receipt.instanceId) : undefined;
  const chosen = useFiledHere(receipt, open);
  const currencyOf = useReceiptCurrencyOf([receipt], currency);
  const shownIn = receipt ? currencyOf(receipt) : undefined;
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={receipt ? receiptTitle(receipt, t) : t('receipt.title')}
      size="full"
      wide
      footer={
        receipt && (onPick || onChange) ? (
          <div className="flex gap-2">
            {onChange && (
              <Button className="flex-1" variant="outline" data-testid={`${testIdPrefix}-change`} onClick={onChange}>
                {t('receipt.changeReceipt')}
              </Button>
            )}
            {onPick && (
              <Button className="flex-1" data-testid={`${testIdPrefix}-attach`} onClick={() => onPick(receipt)}>
                {t('receipt.peekAttach')}
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      {/* the body owns the pull: a finger on the picture or the items scrolls, the title bar still dismisses */}
      <div className="flex flex-col gap-3 pt-1" data-sheet-no-drag data-testid={testIdPrefix}>
        {receipt && shownIn && (
          <ReceiptBody
            key={receipt.id}
            receipt={receipt}
            currency={shownIn}
            connectionName={connection?.displayName}
            chosen={chosen}
            testIdPrefix={testIdPrefix}
          />
        )}
      </div>
    </Sheet>
  );
}
