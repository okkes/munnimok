import { useMemo } from 'react';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { receiptLinkId } from '@/domain/feedIds';
import { firstTxId } from '@/domain/receiptLink';
import { receiptCurrency } from '@/domain/storeReceipts';

type Shown = { id: string; currency?: string };

/** the currency each receipt's figures are shown in, by the one rule of `receiptCurrency`; `offeredFor` is the payment's
 *  currency where the screen offers the receipts for one. A receipt that names none is undefined until its payment is read */
export function useReceiptCurrencyOf(
  receipts: readonly (Shown | null | undefined)[],
  offeredFor: string | undefined,
): (receipt: Shown) => string | undefined {
  const { store, spaceId } = useData();
  // only a receipt that names no currency needs the payment it is on
  const bare = [...new Set(receipts.filter((receipt): receipt is Shown => !!receipt && !receipt.currency).map((receipt) => receipt.id))].join('\n');
  const read = useQuery(
    store,
    async () => {
      const space = await store.get('space', spaceId);
      const onPayment = new Map<string, string>();
      for (const id of bare ? bare.split('\n') : []) {
        const link = await store.get('receiptLink', receiptLinkId(spaceId, id));
        const txId = link?.deleted === 0 ? firstTxId(link) : undefined;
        const tx = txId ? await store.get('transaction', txId) : undefined;
        if (tx?.deleted === 0 && tx.currency) onPayment.set(id, tx.currency);
      }
      return space ? { space: space.currency, onPayment } : null;
    },
    [spaceId, bare],
  );
  return useMemo(
    () => (receipt: Shown) => (read ? receiptCurrency(receipt, read.onPayment.get(receipt.id) ?? offeredFor, read.space) : receipt.currency),
    [read, offeredFor],
  );
}

/** one receipt's currency on its own screen; undefined until the receipt and its payment are read */
export function useReceiptCurrency(receipt: Shown | null | undefined): string | undefined {
  const currencyOf = useReceiptCurrencyOf([receipt], undefined);
  return receipt ? currencyOf(receipt) : undefined;
}
