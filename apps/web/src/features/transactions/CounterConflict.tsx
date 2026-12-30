import { useLang } from '@/i18n';
import { Button } from '@/ui/Button';
import { FormBlockerNote } from '@/ui/FormBlockerNote';

/** #834: another device set a counterparty that does not go with the category confirmed here: the person decides which
 *  of the two gives way */
export function CounterConflict({
  testId,
  name,
  category,
  shownName,
  onKeep,
  onOther,
}: Readonly<{
  /** prefix of the three test ids */
  testId: string;
  /** the account set elsewhere */
  name: string;
  category: string;
  /** the counterparty the category was confirmed with; none = the payment is saved without one */
  shownName: string | undefined;
  onKeep: () => void;
  onOther: () => void;
}>) {
  const { t } = useLang();
  return (
    <div className="flex flex-col gap-2 rounded-card border border-line bg-bg-2 px-4 py-3" data-testid={`${testId}-conflict`}>
      <FormBlockerNote show text={t('txform.counterElsewhere', { name, category })} testId={`${testId}-says`} className="leading-snug" />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" data-testid={`${testId}-keep`} onClick={onKeep}>
          {t('txform.counterKeep', { name })}
        </Button>
        <Button size="sm" variant="outline" data-testid={`${testId}-drop`} onClick={onOther}>
          {shownName ? t('txform.counterUse', { name: shownName }) : t('txform.counterDrop')}
        </Button>
      </div>
    </div>
  );
}
