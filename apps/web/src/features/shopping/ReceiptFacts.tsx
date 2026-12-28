import { useLang } from '@/i18n';
import { localToday } from '@/application/recurring';
import type { ReceiptRow } from '@/db/types';
import { amountPlaceholder, centsToInput, fieldCents } from '@/lib/money';
import { AmountInput } from '@/ui/AmountInput';
import { Button } from '@/ui/Button';
import { useFormField, useFormFill } from '@/ui/formFill';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { Field } from '@/ui/primitives';

const INPUT = 'h-11 w-full rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none placeholder:text-ink-3';

/** #567: the amount is what the payment is recognised by, so a receipt without one waits unmatched */
export function ReceiptFacts({
  receipt,
  currency,
  onSave,
}: Readonly<{
  receipt: Pick<ReceiptRow, 'id' | 'date' | 'totalCents' | 'merchant'>;
  /** the receipt's own, or the space's when it states none */
  currency: string;
  onSave: (facts: { date: string; totalCents: number; merchant: string }) => Promise<void>;
}>) {
  const { t, lang } = useLang();
  // a reading that ends or a sync changes the receipt under the form: what was typed stays, the rest follows
  const fill = useFormFill(receipt.id);
  const [shop, setShop] = useFormField(fill, receipt.merchant ?? '');
  const [amount, setAmount] = useFormField(fill, receipt.totalCents !== null && receipt.totalCents > 0 ? centsToInput(receipt.totalCents, currency, lang) : '');
  const [date, setDate] = useFormField(fill, receipt.date);
  const { failed, save } = useFormSave('receipt-facts', fill.opening);

  const cents = fieldCents(amount, currency, lang);
  const valid = cents !== null && cents > 0 && date !== '' && date <= localToday();
  const changed = cents !== receipt.totalCents || date !== receipt.date || shop.trim() !== (receipt.merchant ?? '');

  return (
    <div className="flex flex-col gap-2.5 rounded-card border border-line bg-surface p-3" data-testid="receipt-facts">
      <Field label={t('receipt.facts.shop')} htmlFor="receipt-facts-shop">
        <input id="receipt-facts-shop" data-testid="receipt-facts-shop" value={shop} onChange={(e) => setShop(e.target.value)} className={INPUT} />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label={t('receipt.facts.amount')} htmlFor="receipt-facts-amount">
          <AmountInput
            id="receipt-facts-amount"
            testId="receipt-facts-amount"
            entry="decimal"
            currency={currency}
            label={t('receipt.facts.amount')}
            placeholder={amountPlaceholder(currency, lang)}
            value={amount}
            onValue={setAmount}
            className={`${INPUT} m-num`}
          />
        </Field>
        <Field label={t('receipt.facts.date')} htmlFor="receipt-facts-date">
          <input
            id="receipt-facts-date"
            data-testid="receipt-facts-date"
            type="date"
            max={localToday()}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={`${INPUT} appearance-none`}
          />
        </Field>
      </div>
      <p className="px-1 text-[11px] leading-snug text-ink-3">{t('receipt.facts.hint')}</p>
      <WriteFailedNote show={failed} testId="receipt-facts-failed" />
      <Button
        variant="outline"
        className="w-full"
        data-testid="receipt-facts-save"
        disabled={!valid || !changed}
        onClick={() => cents !== null && void save(() => onSave({ date, totalCents: cents, merchant: shop.trim() }), fill.saved)}
      >
        {t('action.save')}
      </Button>
    </div>
  );
}
