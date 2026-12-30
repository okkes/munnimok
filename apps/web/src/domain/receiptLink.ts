import type { ReceiptLinkRow } from '@/db/types';
import { isTicked, tickField, tickedIn } from './tickSet';

// what a space decided about a receipt, as its link row keeps it: answers a person gives one by one are ticks beside the
// row's other fields (domain/tickSet), so what two devices answer apart from each other both stands

/** the payments a person said the receipt is not for: never proposed there again */
export const REJECTED_SET = 'rejected';

/** the payments the receipt is on. `txId` names the one that leads: it is on the receipt too, unless its tick was
 *  cleared (a receipt on one payment alone may hold no tick). Read through here, never off the row: of two devices that
 *  each took a payment off, the later may have named the other's as leading */
export const ATTACHED_SET = 'on';

type Link = Pick<ReceiptLinkRow, 'txId'>;

/** every payment the receipt is on, the leading one first, the others in the order of their ids: the same on every device */
export function linkedTxIds(link: Link): string[] {
  const leads = link.txId && (link as Record<string, unknown>)[tickField(ATTACHED_SET, link.txId)] !== 0 ? [link.txId] : [];
  return [...new Set([...leads, ...tickedIn(link, ATTACHED_SET)])];
}

export const isLinkedTo = (link: Link, txId: string): boolean => linkedTxIds(link).includes(txId);

/** the payment that leads: the named one while the receipt is on it, else the first of the others; none = on no payment */
export const firstTxId = (link: Link): string | undefined => linkedTxIds(link)[0];

/** what puts the receipt on exactly these payments, the first one leading; only what changes on the row as it stands, so
 *  a payment another device put it on meanwhile stays. `link`: also a removed one, which would come back with its own */
export function attachedFields(link: Link | null | undefined, next: readonly string[]): Partial<ReceiptLinkRow> {
  const held = link ? linkedTxIds(link) : [];
  const named = link?.txId ?? null;
  const first = next[0] ?? null;
  const fields: Record<string, unknown> = first === named ? {} : { txId: first };
  for (const id of held) if (!next.includes(id)) fields[tickField(ATTACHED_SET, id)] = 0;
  for (const id of new Set(next)) {
    // the one payment of a row that keeps naming it needs no tick of its own
    const stays = id === named && id === first && held.includes(id);
    if (!stays && !(link && isTicked(link, ATTACHED_SET, id))) fields[tickField(ATTACHED_SET, id)] = 1;
  }
  return fields as Partial<ReceiptLinkRow>;
}
