import { useState } from 'react';
import type { ReactNode } from 'react';
import type { TurnHeld } from '@/application/reimbursementHold';
import { useSpaceTransactions } from '@/application/transactions';
import { useLang } from '@/i18n';
import { Button } from '@/ui/Button';
import { FormBlockerNote } from '@/ui/FormBlockerNote';
import { Sheet } from '@/ui/Sheet';
import { ReimburseSection } from './ReimburseSection';

/** why something the person chose cannot be done yet, with the way to clear it under the words */
export function HeldNote({ testId, text, action }: Readonly<{ testId: string; text: string; action: ReactNode }>) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-card border border-line bg-bg-2 px-4 py-3" data-testid={testId}>
      <FormBlockerNote show text={text} testId={`${testId}-says`} className="leading-snug" />
      {action}
    </div>
  );
}

/** #863: a payment with reimbursements linked to it keeps its direction. Says so, and opens those links over the form,
 *  which keeps what was typed: each is taken off by hand, none by the turn */
export function TurnHeldNote({ held, ownId }: Readonly<{ held: TurnHeld; ownId: string }>) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const rows = useSpaceTransactions();
  const linked = rows?.find((row) => row.id === held.txId);
  const here = !!linked && (!!linked.reimbursements?.length || !!rows?.some((row) => row.reimbursements?.some((link) => link.txId === held.txId)));
  const why = held.txId === ownId ? 'txform.linkedFlip' : 'txform.linkedFlipOther';
  return (
    <>
      <HeldNote
        testId="txform-turn-held"
        text={!rows || here ? t(why, { n: held.hold.links }) : t('txform.linkedFlipElsewhere')}
        action={
          here && (
            <Button size="sm" variant="outline" data-testid="txform-manage-reimb" onClick={() => setOpen(true)}>
              {t('txform.manageReimb')}
            </Button>
          )
        }
      />
      <Sheet open={open && !!linked} onOpenChange={setOpen} title={t('txform.manageReimb')} size="form">
        {linked && <ReimburseSection tx={linked} manageOnly />}
      </Sheet>
    </>
  );
}
