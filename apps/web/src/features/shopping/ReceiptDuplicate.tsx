import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { factsOf, findDuplicateOf } from '@/application/receiptDuplicates';
import { readReceiptFile, receiptImageIds } from '@/application/receiptFiles';
import { globalAsEntry, joinReceipt, linkAsEntry, linkedTxIds } from '@/application/receiptLinks';
import type { ReceiptEntry } from '@/application/receiptLinks';
import { useReceiptOps } from '@/application/receipts';
import type { StorageBackend } from '@/db/backend';
import type { ReceiptRow } from '@/db/types';
import { receiptLinkId } from '@/domain/feedIds';
import { betterReading } from '@/domain/receiptDuplicates';
import type { ReceiptFacts, Sameness } from '@/domain/receiptDuplicates';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import type { ReceiptReadOutcome } from './ReceiptAiRead';
import { receiptFigureText } from './ReceiptFigure';
import { ReceiptPeekSheet } from './ReceiptPeekSheet';
import { keepRead } from './keepRead';
import { useFileByReceipt } from './useFileByReceipt';
import { useReceiptCurrencyOf } from './useReceiptCurrency';

type T = ReturnType<typeof useLang>['t'];

/** the receipt as one sentence names it: "from <shop> of <day>" */
function describe(receipt: Pick<ReceiptRow, 'merchant' | 'date' | 'totalCents' | 'totalSure'>, currency: string | undefined, t: T, lang: ReturnType<typeof useLang>['lang']) {
  const date = receipt.date ? new Date(`${receipt.date.slice(0, 10)}T12:00:00`).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'long' }) : '';
  return {
    shop: receipt.merchant?.trim() || t('receipt.dup.someShop'),
    date,
    amount: currency && receipt.totalCents !== null && receipt.totalCents > 0 ? receiptFigureText(receipt.totalCents, receipt.totalSure, currency, lang, t) : '',
  };
}

const outcomeFacts = (outcome: ReceiptReadOutcome): ReceiptFacts => ({ ...outcome });

/** the receipt where this space sees it: with what the space decided about it, else alone */
async function entryFor(store: StorageBackend, spaceId: string, receipt: ReceiptRow): Promise<ReceiptEntry> {
  const link = await store.get('receiptLink', receiptLinkId(spaceId, receipt.id));
  return link?.deleted === 0 ? linkAsEntry(joinReceipt(link, receipt)) : globalAsEntry(receipt);
}

/** #726: a picture taken again — the same bytes after the app's downscale — stores nothing; the person is told which
 *  receipt holds it, and where a payment wants one, may use that receipt */
export function TwinNote({
  twin,
  testIdPrefix,
  onUse,
  onOpen,
}: Readonly<{ twin: ReceiptRow; testIdPrefix: string; onUse?: () => void; onOpen?: () => void }>) {
  const { t, lang } = useLang();
  const currencyOf = useReceiptCurrencyOf([twin], undefined);
  const said = describe(twin, currencyOf(twin), t, lang);
  return (
    <div className="flex flex-col gap-2 rounded-card border border-line bg-surface p-3 text-left" data-testid={`${testIdPrefix}-twin`}>
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
        <Icon name="content-duplicate" size={16} color="var(--m-accent-deep)" />
        {t('receipt.dup.already')}
      </p>
      <p className="text-[12px] leading-snug text-ink-3">{t(said.date ? 'receipt.dup.twinBody' : 'receipt.dup.twinBodyBare', said)}</p>
      <div className="flex gap-2">
        {onOpen && (
          <Button variant="outline" size="sm" className="flex-1" data-testid={`${testIdPrefix}-twin-open`} onClick={onOpen}>
            {t('receipt.dup.open')}
          </Button>
        )}
        {onUse && (
          <Button size="sm" className="flex-1" data-testid={`${testIdPrefix}-twin-use`} onClick={onUse}>
            {t('receipt.dup.use')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** on a sheet that offers receipts, "use it" stands only where the receipt the note names is on offer and not attached already */
export function OfferedTwinNote({
  twin,
  testIdPrefix,
  attachedIds,
  offered,
  onUse,
}: Readonly<{ twin: ReceiptRow; testIdPrefix: string; attachedIds: readonly string[]; offered: readonly { id: string }[] | undefined; onUse: () => void }>) {
  const usable = !attachedIds.includes(twin.id) && !!offered?.some((row) => row.id === twin.id);
  return <TwinNote twin={twin} testIdPrefix={testIdPrefix} onUse={usable ? onUse : undefined} />;
}

/** what became of a second copy, said on the receipt it went into */
export function DuplicateNote({ updated, testId, onClose }: Readonly<{ updated: boolean; testId: string; onClose: () => void }>) {
  const { t } = useLang();
  return (
    <div className="flex items-start gap-2 rounded-card border border-accent/40 bg-accent-soft/30 px-3 py-2" data-testid={testId} data-state={updated ? 'updated' : 'same'}>
      <Icon name="content-duplicate" size={16} color="var(--m-accent-deep)" />
      <p className="min-w-0 flex-1 text-[12px] leading-snug text-ink-2">{t(updated ? 'receipt.dup.updatedNote' : 'receipt.dup.sameNote')}</p>
      <button data-testid={`${testId}-close`} aria-label={t('action.close')} onClick={onClose} className="m-tap border-none bg-transparent p-0 text-ink-3">
        <Icon name="close" size={15} />
      </button>
    </div>
  );
}

/** the callback while its screen stands: a reading can land after the person went on (#748, the next scan), and what it
 *  finds must not steer them from wherever they are by then */
function useWhileHere<A extends unknown[]>(tell: (...args: A) => void): (...args: A) => void {
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (...args) => {
    if (here.current) tell(...args);
  };
}

type Pending =
  | { step: 'ask'; copy: ReceiptRow; kept: ReceiptRow; outcome: ReceiptReadOutcome; sameness: Sameness }
  | { step: 'replace'; copy: ReceiptRow; kept: ReceiptRow; outcome: ReceiptReadOutcome };

export interface DuplicateKeeper {
  /** in place of keepRead: a photo's first reading is checked against what is kept first */
  keep: (outcome: ReceiptReadOutcome) => Promise<void>;
  /** the question, where one is open: under the door that read */
  panel: ReactNode;
}

// #726: moving a receipt to another payment is the person's to say, so "same" asks only then; "probably" always asks,
// keeping its reading meanwhile so an unanswered question keeps both. A shop's own receipt keeps the shop's data
export function useDuplicateKeeper(
  entry: ReceiptEntry | null | undefined,
  onMerged: (kept: ReceiptRow, updated: boolean) => void,
  testIdPrefix = 'receipt-dup',
): DuplicateKeeper {
  const { t, lang } = useLang();
  const { store, spaceId } = useData();
  const ops = useReceiptOps();
  const fileByReceipt = useFileByReceipt();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const tellMerged = useWhileHere(onMerged);
  // #743: the receipt the question is about can be looked at first; it outlives the close flag so the look never empties mid-slide
  const [peeked, setPeeked] = useState<ReceiptRow | null>(null);
  const [peekOpen, setPeekOpen] = useState(false);
  const currencyOf = useReceiptCurrencyOf([pending?.kept], undefined);

  const keptOnHere = async (receipt: ReceiptRow): Promise<string[]> => {
    const link = await store.get('receiptLink', receiptLinkId(spaceId, receipt.id));
    return link?.deleted === 0 ? linkedTxIds(link) : [];
  };

  const merge = async (copy: ReceiptRow, kept: ReceiptRow, outcome: ReceiptReadOutcome, upgrade: boolean) => {
    const images = (await Promise.all(receiptImageIds(copy).map((id) => readReceiptFile(store, id)))).filter((url): url is string => !!url);
    await ops.mergeInto(copy, kept);
    const picture = kept.source !== 'photo' && !kept.imageId && ops.canEdit(kept);
    if ((upgrade || picture) && images.length > 0) await ops.replaceStoredPhotos(kept, images, true);
    if (upgrade) {
      const now = (await store.get('receipt', kept.id)) ?? kept;
      await keepRead(ops, fileByReceipt, await entryFor(store, spaceId, now), outcome);
    }
    tellMerged(kept, upgrade);
  };

  const settle = async (copy: ReceiptRow, kept: ReceiptRow, outcome: ReceiptReadOutcome) => {
    const upgradable = kept.source === 'photo' && ops.canEdit(kept) && betterReading(outcomeFacts(outcome), factsOf(kept));
    if (upgradable && (kept.items?.length ?? 0) > 0) {
      setPending({ step: 'replace', copy, kept, outcome });
      return;
    }
    setPending(null);
    await merge(copy, kept, outcome, upgradable);
  };

  const keep = async (outcome: ReceiptReadOutcome) => {
    if (!entry) return;
    const copy = await store.get('receipt', entry.data.id);
    // a receipt read before was checked when it was; a shop's own is the shop's
    if (copy?.deleted !== 0 || copy.source !== 'photo' || (copy.items?.length ?? 0) > 0) {
      await keepRead(ops, fileByReceipt, entry, outcome);
      return;
    }
    const on = entry.txIds ?? [];
    const found = await findDuplicateOf(store, spaceId, copy, outcomeFacts(outcome), on.length > 0);
    if (!found) {
      await keepRead(ops, fileByReceipt, entry, outcome);
      return;
    }
    const kept = found.receipt.row;
    const keptOn = await keptOnHere(kept);
    const moves = keptOn.length > 0 && on.some((txId) => !keptOn.includes(txId));
    if (found.sameness === 'same' && !moves) {
      await settle(copy, kept, outcome);
      return;
    }
    // the reading stays with the copy until the person says it is the same receipt
    await keepRead(ops, fileByReceipt, entry, outcome);
    setPending({ step: 'ask', copy: (await store.get('receipt', copy.id)) ?? copy, kept, outcome, sameness: found.sameness });
  };

  const run = (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    void work().finally(() => setBusy(false));
  };

  let panel: ReactNode = null;
  if (pending?.step === 'ask') {
    const said = describe(pending.kept, currencyOf(pending.kept), t, lang);
    const look = () => {
      setPeeked(pending.kept);
      setPeekOpen(true);
    };
    panel = (
      <div className="flex flex-col gap-2 rounded-card border border-line bg-surface p-3 text-left" data-testid={`${testIdPrefix}-ask`} data-state={pending.sameness}>
        <p className="text-[13px] font-semibold text-ink">{t(pending.sameness === 'same' ? 'receipt.dup.already' : 'receipt.dup.askTitle')}</p>
        <p className="text-[12px] leading-snug text-ink-3">{t('receipt.dup.askBody', said)}</p>
        <button
          type="button"
          data-testid={`${testIdPrefix}-look`}
          onClick={look}
          className="m-tap flex items-center gap-1.5 self-start border-none bg-transparent p-0 text-[12px] font-semibold text-accent-deep"
        >
          <Icon name="eye-outline" size={15} />
          {t('receipt.dup.look')}
        </button>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="flex-1" data-testid={`${testIdPrefix}-both`} disabled={busy} onClick={() => setPending(null)}>
            {t('receipt.dup.both')}
          </Button>
          <Button size="sm" className="flex-1" data-testid={`${testIdPrefix}-same`} disabled={busy} onClick={() => run(() => settle(pending.copy, pending.kept, pending.outcome))}>
            {t('receipt.dup.same')}
          </Button>
        </div>
        <ReceiptPeekSheet
          open={peekOpen}
          onOpenChange={setPeekOpen}
          receipt={peeked}
          currency={undefined}
          testIdPrefix={`${testIdPrefix}-peek`}
        />
      </div>
    );
  } else if (pending?.step === 'replace') {
    const { copy, kept, outcome } = pending;
    panel = (
      <div className="flex flex-col gap-2 rounded-card border border-line bg-surface p-3 text-left" data-testid={`${testIdPrefix}-replace`}>
        <p className="text-[13px] font-semibold text-ink">{t('receipt.replace.title')}</p>
        <p className="text-[12px] leading-snug text-ink-3">{t('receipt.dup.replaceBody')}</p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            data-testid={`${testIdPrefix}-keep-old`}
            disabled={busy}
            onClick={() => run(async () => { setPending(null); await merge(copy, kept, outcome, false); })}
          >
            {t('receipt.dup.keepOld')}
          </Button>
          <Button size="sm" className="flex-1" data-testid={`${testIdPrefix}-replace-yes`} disabled={busy} onClick={() => run(async () => { setPending(null); await merge(copy, kept, outcome, true); })}>
            {t('receipt.replace.yes')}
          </Button>
        </div>
      </div>
    );
  }
  return { keep, panel };
}
