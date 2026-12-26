import { useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import type { ReceiptRow } from '@/db/types';

// S6-01: an order that is no completed purchase says so wherever its receipt is shown; a confirmed one says nothing

type OrderState = ReceiptRow['orderState'];

/** the state as one word in a line of text; '' for a confirmed receipt */
export const receiptStateText = (state: OrderState, t: TFunc): string => (state ? t(`receipt.state.${state}`) : '');

/** the same word under the receipt's amount; `ownLine` in a wrapping row, where a word beside the amount would cost the name its width */
export function ReceiptState({ state, testId, ownLine }: Readonly<{ state: OrderState; testId?: string; ownLine?: boolean }>) {
  const { t } = useLang();
  if (!state) return null;
  return (
    <span className={`block text-right text-[11px] font-medium text-ink-3 ${ownLine ? 'basis-full' : ''}`} data-testid={testId} data-state={state}>
      {receiptStateText(state, t)}
    </span>
  );
}
