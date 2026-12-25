import type { TFunc, TranslationKey } from '@/i18n';

/** A line the connector made itself (a delivery charge, a discount on the whole order, what a shop's own lines leave
 *  unexplained) carries a key in place of a name. A shop's own words are shown as they stand */
const MADE_LINES: Readonly<Record<string, TranslationKey>> = {
  'receipt.line.shipping': 'receipt.line.shipping',
  'receipt.line.order_discount': 'receipt.line.orderDiscount',
  'receipt.line.unattributed': 'receipt.line.unattributed',
};

export function lineLabel(name: string, t: TFunc): string {
  const key = MADE_LINES[name];
  return key ? t(key) : name;
}
