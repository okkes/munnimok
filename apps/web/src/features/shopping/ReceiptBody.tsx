import { useState } from 'react';
import { localDate } from '@/domain/periods';
import { LOCALES, useLang } from '@/i18n';
import type { TFunc, TranslationKey } from '@/i18n';
import { receiptImageIds, useReceiptFile, useReceiptPictures } from '@/application/receiptFiles';
import type { ReceiptPicture } from '@/application/receiptFiles';
import { preferredItems } from '@/domain/linePreferences';
import { linesDisagree } from '@/domain/receiptCats';
import { lineNotes } from '@/domain/receiptLineCats';
import type { LineNotes } from '@/domain/receiptLineCats';
import { useCategories } from '@/features/categories/useCategories';
import { partyName } from '@/features/connectors/logos';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { ImageZoomView } from './ImageZoomView';
import { PdfView } from './PdfView';
import { knownTotal } from '@/domain/storeReceipts';
import { ReceiptFigure } from './ReceiptFigure';
import { ReceiptState } from './ReceiptState';
import { ReceiptItems } from './ReceiptItems';
import { useReaderVersion } from './useCategoriser';
import { useLineReading } from './useLineReading';
import type { ReceiptDocument, ReceiptRow, ShownItem } from '@/db/types';

export const receiptTitle = (receipt: ReceiptRow, t: TFunc): string => {
  if (receipt.source === 'photo') return t('receipt.sourcePhoto');
  return receipt.merchant ?? partyName(receipt.source);
};

type Viewed = { kind: 'invoice'; document: ReceiptDocument } | { kind: 'picture'; src: string };

const NO_PICTURES: ReceiptPicture[] = [];

/** the reader's answers for the lines that show no category: one the space files itself has nothing left to tell */
const stillOpen = (receipt: Pick<ReceiptRow, 'lineCats'>, items: readonly ShownItem[]): ReceiptRow['lineCats'] =>
  Object.fromEntries(Object.entries(receipt.lineCats ?? {}).filter(([line]) => !items[Number(line)]?.catId));

/** #630: an invoice is read when it is opened, never with the receipt */
function InvoiceView({ document, testIdPrefix }: Readonly<{ document: ReceiptDocument; testIdPrefix: string }>) {
  const { t } = useLang();
  const content = useReceiptFile(document.fileId);
  if (content === undefined) return null;
  if (content === null) {
    return (
      <p className="px-1 py-6 text-center text-[13px] text-ink-3" data-testid={`${testIdPrefix}-invoice-missing`}>
        {t('receipts.fileMissing')}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid={`${testIdPrefix}-invoice-view`}>
      {document.mime.startsWith('image/') ? (
        <ImageZoomView src={content} alt={t('receipts.invoice')} testId={`${testIdPrefix}-invoice-image`} />
      ) : (
        <PdfView dataUrl={content} testId={`${testIdPrefix}-pdf`} />
      )}
      <a
        data-testid={`${testIdPrefix}-invoice-download`}
        href={content}
        download={document.filename ?? 'invoice'}
        className="m-tap flex items-center justify-center gap-2 rounded-input border border-line bg-surface px-4 py-3 text-[14px] font-medium text-accent-deep no-underline"
      >
        <Icon name="download-outline" size={16} />
        {document.filename ?? t('receipts.invoice')}
      </a>
    </div>
  );
}

const NOTE_KEYS: readonly [keyof LineNotes, TranslationKey, TranslationKey][] = [
  ['none', 'receipt.noneFitsOne', 'receipt.noneFitsN'],
  ['failed', 'receipt.failedOne', 'receipt.failedN'],
  ['stopped', 'receipt.stoppedOne', 'receipt.stoppedN'],
];

/** what the reader's answers leave to tell under the lines: none fits, no answer yet, no answer for good */
function LineNotesText({ receipt, id }: Readonly<{ receipt: ReceiptRow; id: (suffix: string) => string }>) {
  const { t } = useLang();
  const notes = lineNotes(receipt, useReaderVersion());
  return (
    <>
      {NOTE_KEYS.filter(([kind]) => notes[kind] > 0).map(([kind, one, many]) => (
        <p key={kind} className="mt-1 px-1 text-[11px] leading-snug text-ink-3" data-testid={id(kind === 'none' ? 'none-fits' : `lines-${kind}`)}>
          {t(notes[kind] === 1 ? one : many, { n: notes[kind] })}
        </p>
      ))}
    </>
  );
}

/** #568: a picture zooms like a PDF; pdf.js draws at the frame's width because the browser plugin fit the page */
function ViewerSheet({ viewed, open, onClose, testIdPrefix }: Readonly<{ viewed: Viewed | null; open: boolean; onClose: () => void; testIdPrefix: string }>) {
  const { t } = useLang();
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()} title={t(viewed?.kind === 'picture' ? 'receipt.title' : 'receipts.invoice')} size="full" wide>
      {viewed?.kind === 'picture' && (
        <div data-testid={`${testIdPrefix}-picture-view`}>
          <ImageZoomView src={viewed.src} alt={t('receipt.title')} testId={`${testIdPrefix}-picture-zoom`} />
        </div>
      )}
      {viewed?.kind === 'invoice' && <InvoiceView document={viewed.document} testIdPrefix={testIdPrefix} />}
    </Sheet>
  );
}

// shared by the receipt screen and the picker's peek sheet so a look never breaks the attach flow
// only the screen has the actions
export function ReceiptBody({
  receipt,
  currency,
  connectionName,
  chosen,
  testIdPrefix = 'receipt',
}: Readonly<{
  receipt: ReceiptRow;
  currency: string;
  connectionName?: string;
  /** what the space it is looked at from filed each line under, where it did */
  chosen?: ReadonlyMap<number, string>;
  /** the screen keeps `receipt-…`; the peek sheet wears its own prefix so both can stand at once */
  testIdPrefix?: string;
}>) {
  const { t, lang } = useLang();
  // the viewed thing outlives the open flag, so the sheet never empties mid-slide
  const [viewed, setViewed] = useState<Viewed | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const view = (next: Viewed) => {
    setViewed(next);
    setViewOpen(true);
  };
  const id = (suffix: string): string => `${testIdPrefix}-${suffix}`;
  const items = preferredItems(receipt, useLineReading(useCategories()));
  const pictures = useReceiptPictures(receiptImageIds(receipt)) ?? NO_PICTURES;
  const fmtDate = (iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <>
      <div className="rounded-card border border-line bg-surface px-4 py-4" data-testid={id('head')}>
        <div className="flex items-start gap-3">
          <Icon name={receipt.source === 'photo' ? 'camera-outline' : 'storefront-outline'} size={22} color="var(--m-accent-deep)" />
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-medium text-ink">{receiptTitle(receipt, t)}</span>
            <span className="block text-[12px] text-ink-3" data-testid={id('view-date')}>
              {fmtDate(receipt.date)}
            </span>
            {connectionName && (
              <span className="block text-[11px] text-ink-3" data-testid={id('connection')}>
                {t('receipt.fromConnection', { name: connectionName })}
              </span>
            )}
          </span>
        </div>
        <div className="mt-3 flex items-baseline justify-between gap-3">
          <span className="text-[12px] text-ink-3">{t('receipt.total')}</span>
          <ReceiptFigure
            cents={knownTotal(receipt)}
            sure={receipt.totalSure}
            currency={currency}
            total
            hint
            testId={id('view-total')}
            className="m-num text-right text-[24px] font-semibold text-ink"
          />
        </div>
        <ReceiptState state={receipt.orderState} testId={id('state')} />
        {receipt.payment?.method && (
          <p className="mt-1 text-right text-[11px] text-ink-3" data-testid={id('payment')}>
            {receipt.payment.method}
            {receipt.payment.accountTail ? ` · …${receipt.payment.accountTail}` : ''}
          </p>
        )}
      </div>

      {/* #722: a long receipt's parts, top to bottom, each zooms on its own */}
      {pictures.map((picture, index) => (
        <button
          key={picture.id}
          data-testid={id(index === 0 ? 'picture' : `picture-${index}`)}
          aria-label={t('receipt.zoomOpen')}
          onClick={() => view({ kind: 'picture', src: picture.src })}
          className="m-tap relative block w-full rounded-card border-none bg-transparent p-0"
        >
          <img src={picture.src} alt={pictures.length > 1 ? t('receipt.shots.part', { n: index + 1 }) : t('receipt.title')} className="w-full rounded-card object-contain" style={{ maxHeight: 520 }} />
          {pictures.length > 1 && (
            <span className="absolute top-2 left-2 rounded-full bg-surface px-2 py-0.5 text-[11px] font-semibold text-ink shadow-sm">
              {index + 1}/{pictures.length}
            </span>
          )}
          <span className="absolute right-2 bottom-2 flex h-8 w-8 items-center justify-center rounded-full bg-surface text-ink shadow-sm">
            <Icon name="magnify-plus-outline" size={18} />
          </span>
        </button>
      ))}

      {!!items?.length && (
        <div>
          <div className="m-cap mb-1 px-1">
            {t('receipt.itemsTitle')} · {items.length}
          </div>
          <div className="rounded-card border border-line bg-surface px-4 py-1" data-testid={id('items')}>
            <ReceiptItems items={items} currency={currency} lineCats={receipt.lineCats} chosen={chosen} testIdPrefix={testIdPrefix} />
          </div>
          {linesDisagree(receipt) && (
            <p className="mt-1 px-1 text-[11px] text-ink-3" data-testid={id('unreconciled')}>
              {t('receipt.unreconciled')}
            </p>
          )}
          <LineNotesText receipt={{ ...receipt, lineCats: stillOpen(receipt, items) }} id={id} />
        </div>
      )}

      {!!receipt.documents?.length && (
        <div>
          <div className="m-cap mb-1 px-1">{t('receipts.invoice')}</div>
          <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid={id('documents')}>
            {receipt.documents.map((document, index) => (
              <button
                key={`${document.filename ?? document.kind}-${index}`}
                data-testid={id(`document-${index}`)}
                onClick={() => view({ kind: 'invoice', document })}
                className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0"
              >
                <Icon name="file-pdf-box" size={18} color="var(--m-ink-3)" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{document.filename ?? t('receipts.invoice')}</span>
                <span className="text-[12px] font-medium text-accent-deep">{t('receipts.openInvoice')}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <ViewerSheet viewed={viewed} open={viewOpen} onClose={() => setViewOpen(false)} testIdPrefix={testIdPrefix} />
    </>
  );
}
