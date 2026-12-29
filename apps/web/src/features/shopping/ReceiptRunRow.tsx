import { useState } from 'react';
import { LOCALES, useLang } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import type { ReceiptRun, RunPlan } from '@/application/receiptRun';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { ProgressBar, Row } from '@/ui/primitives';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { ReceiptAiConsentSheet } from './ReceiptAiRead';
import { ReceiptRunSheet, backOn } from './ReceiptRunSheet';
import { receiptAiChoice } from './receiptAi';
import { useReceiptRun, useReceiptRunOps } from './useReceiptRun';

/** what the run is doing, or what it waits for and until when */
function standing(run: ReceiptRun, t: TFunc, lang: Lang): string {
  const until = run.wait?.until;
  switch (run.wait?.why) {
    case undefined:
      return t('receipts.run.background');
    case 'limited':
      return t('receipts.run.waitDay', { when: until ? backOn(until, lang) : '' });
    case 'capped':
      return t('receipts.run.waitMonth', { when: until ? backOn(until, lang) : '' });
    case 'connection':
      return t('receipts.run.waitConnection');
    case 'unavailable':
      return t('receipts.run.waitReader', { time: until ? new Date(until).toLocaleTimeString(LOCALES[lang], { hour: '2-digit', minute: '2-digit' }) : '' });
  }
}

function RunProgress({ run, onStop }: Readonly<{ run: ReceiptRun; onStop: () => Promise<void> }>) {
  const { t, lang } = useLang();
  const stop = useWriteFailure('receipts.runStop');
  const done = run.total - run.left.length;
  return (
    <div className="flex flex-col gap-2 border-b border-line-2 px-4 py-3.5 last:border-0" data-testid="receipt-run">
      <div className="flex items-center gap-3">
        <Icon name="shape-plus-outline" size={20} color="var(--m-ink-3)" />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] text-ink">{t('receipts.run.busy')}</div>
          <output className="block text-[12px] text-ink-3" data-testid="receipt-run-progress">
            {t('receipts.run.progress', { done, total: run.total })}
          </output>
        </div>
        <Button variant="outline" size="sm" data-testid="receipt-run-stop" onClick={() => void stop.run(onStop)}>
          {t('receipts.run.stop')}
        </Button>
      </div>
      <ProgressBar value={done / run.total} size="sm" />
      <p className="text-[12px] leading-snug text-ink-3" data-testid="receipt-run-standing">
        {standing(run, t, lang)}
      </p>
      <WriteFailedNote show={stop.failed} testId="receipt-run-stop-failed" />
    </div>
  );
}

type Note = 'idle' | 'none' | 'unavailable';

/** #648: the receipts the person already has are categorised when they say so, all of them, once they know what it
 *  takes; from then on the same place says how far it is */
export function ReceiptRunRow() {
  const { t } = useLang();
  const run = useReceiptRun();
  const { plan, start, stop } = useReceiptRunOps();
  const [note, setNote] = useState<Note>('idle');
  const [asking, setAsking] = useState(false);
  const [offered, setOffered] = useState<RunPlan | null>(null);
  const [open, setOpen] = useState(false);
  const offer = async () => {
    const found = await plan();
    if (!found || found.receipts.length === 0) {
      setNote(found ? 'none' : 'unavailable');
      return;
    }
    setNote('idle');
    setOffered(found);
    setOpen(true);
  };
  const words: Record<Note, string> = { idle: t('receipts.catAllSub'), none: t('receipts.catAllNone'), unavailable: t('receipt.ai.unavailable') };
  return (
    <>
      {run ? (
        <RunProgress run={run} onStop={stop} />
      ) : (
        <Row
          testId="receipts-categorise-all"
          icon="shape-plus-outline"
          title={t('receipts.catAll')}
          sub={words[note]}
          onClick={() => {
            if (receiptAiChoice() === 'yes') void offer();
            else setAsking(true);
          }}
        />
      )}
      <ReceiptAiConsentSheet what="lines" open={asking} onOpenChange={setAsking} onAnswer={(agreed) => agreed && void offer()} />
      <ReceiptRunSheet plan={offered} open={open} onOpenChange={setOpen} onGo={start} />
    </>
  );
}
