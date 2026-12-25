import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { localDate } from '@/domain/periods';
import { LOCALES, useLang } from '@/i18n';
import type { TFunc, TranslationKey } from '@/i18n';
import { useData } from '@/app/data';
import { useEventSpaceName } from '@/application/events';
import type { SpaceName } from '@/application/spaceNames';
import { eventLinks } from '@/application/eventStore';
import { useQuery } from '@/db/useQuery';
import type { EventTxRow } from '@/db/types';
import { cardFileIds, isPictureData, parseCard } from '@/domain/eventCard';
import type { CardCategory, CardPart, CardReceipt, CardReimbursement, EventTxCard } from '@/domain/eventCard';
import { eventScopeId } from '@/domain/eventIds';
import { catName, useCategories } from '@/features/categories/useCategories';
import type { Catalog } from '@/features/categories/useCategories';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { ImageZoomView } from '@/features/shopping/ImageZoomView';
import { formatQty } from '@/features/shopping/ReceiptItems';
import { ReceiptFigure } from '@/features/shopping/ReceiptFigure';
import { fmtCents } from '@/lib/money';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Pill } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { SpaceNameText, SpaceSentence } from '@/features/spaces/SpaceNameText';

// another space's payment in a shared event, as that space's writers wrote it into the event: the screen shows the card
// and nothing else, so nothing of the other space is looked up here by an id the claim names

interface Shown {
  claim: EventTxRow;
  card: EventTxCard | null;
  /** the card's pictures that are on this device */
  pictures: ReadonlyMap<string, string>;
  /** the person is a member of the space the payment belongs to */
  member: boolean;
}

/** the payment as this space may show it; null when it is not, or no longer, another space's payment in this event */
function useShownPayment(eventId: string, claimId: string): Shown | null | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const claim = await store.get('eventTx', claimId);
      const linked = new Set((await eventLinks(store, eventId)).map((link) => link.linkedSpaceId));
      const shows =
        claim?.deleted === 0 && claim.eventId === eventId && claim.spaceId === eventScopeId(eventId) && claim.claimSpaceId !== spaceId && linked.has(spaceId) && linked.has(claim.claimSpaceId);
      if (!shows) return null;
      const files = await store.getMany('eventFile', cardFileIds(claim.card));
      const pictures = new Map(files.filter((file) => file.deleted === 0 && file.claimId === claimId && isPictureData(file.dataUrl)).map((file) => [file.id, file.dataUrl]));
      const holder = await store.get('space', claim.claimSpaceId);
      return { claim, card: parseCard(claim.card), pictures, member: holder?.deleted === 0 };
    },
    [eventId, claimId, spaceId],
  );
}

/** a built-in in the reader's own language, one of the other space's own by its name */
function categoryName(category: CardCategory | undefined, cats: Catalog, t: TFunc): string | undefined {
  if (category?.name) return category.name;
  if (!category?.nameKey) return undefined;
  const builtin = cats.all.find((cat) => !cat.custom && cat.nameKey === category.nameKey);
  return builtin ? catName(builtin, t) : t(category.nameKey as TranslationKey);
}

function Section({ title, testId, children }: Readonly<{ title: string; testId: string; children: ReactNode }>) {
  return (
    <>
      <div className="m-cap mt-5 mb-1 px-1">{title}</div>
      <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid={testId}>
        {children}
      </div>
    </>
  );
}

function Line({ icon, label, value, testId }: Readonly<{ icon: string; label: string; value: ReactNode; testId: string }>) {
  return (
    <div className="flex items-center gap-3 border-b border-line-2 px-4 py-3 text-[14px] last:border-0" data-testid={testId}>
      <Icon name={icon} size={18} color="var(--m-ink-3)" />
      <span className="shrink-0 text-ink-3">{label}</span>
      <span className="min-w-0 flex-1 text-right wrap-anywhere text-ink">{value}</span>
    </div>
  );
}

/** whose payment this is, and for a member of that space the way there */
function Belongs({ spaceName, member, onSwitch }: Readonly<{ spaceName: SpaceName; member: boolean; onSwitch: () => void }>) {
  return (
    <div className="mt-3 rounded-card border border-line bg-bg-2 px-4 py-3" data-testid="eventpay-belongs">
      <div className="flex items-start gap-2.5 text-[13px] leading-snug text-ink-2">
        <Icon name="account-group-outline" size={18} color="var(--m-ink-3)" />
        <span className="min-w-0 flex-1">
          <SpaceSentence k="events.other.belongs" name={spaceName} />
          {member && (
            <span className="mt-1 block">
              <SpaceSentence k="events.other.switchHint" name={spaceName} />
            </span>
          )}
        </span>
      </div>
      {member && (
        <Button size="sm" className="mt-2.5 w-full" data-testid="eventpay-switch" onClick={onSwitch}>
          <Icon name="swap-horizontal" size={16} />
          <span>
            <SpaceSentence k="events.other.switch" name={spaceName} />
          </span>
        </Button>
      )}
    </div>
  );
}

function CategoryRow({ category, label, sub, amount, testId }: Readonly<{ category?: CardCategory; label: string; sub?: ReactNode; amount?: string; testId: string }>) {
  return (
    <div className="flex items-center gap-3 border-b border-line-2 px-4 py-3.5 last:border-0" data-testid={testId}>
      <Icon name={category?.icon ?? 'shape-outline'} size={20} color={category?.color ?? 'var(--m-ink-3)'} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] text-ink">{label}</span>
        {sub && <span className="block truncate text-[11px] text-ink-4">{sub}</span>}
      </span>
      {amount && <span className="m-num text-[13px] text-ink-2">{amount}</span>}
    </div>
  );
}

/** the payment's category here is the other space's own: shown by name, never matched to one of this space */
function Categories({ card, currency }: Readonly<{ card: EventTxCard; currency: string }>) {
  const { t, lang } = useLang();
  const cats = useCategories();
  const parts: readonly CardPart[] = card.parts ?? [];
  return (
    <Section title={t('screen.categories')} testId="eventpay-categories">
      {parts.length === 0 && <CategoryRow category={card.category} label={categoryName(card.category, cats, t) ?? '—'} testId="eventpay-category" />}
      {parts.map((part, index) => (
        <CategoryRow
          // a part has no id of its own on the card: its place is its name
          key={`${index}-${part.absCents}`}
          category={part.category}
          label={part.note ?? t('events.other.part', { n: index + 1 })}
          sub={
            <>
              {categoryName(part.category, cats, t)}
              {part.inEvent && <span className="text-accent-deep"> · {t('events.other.inEvent')}</span>}
            </>
          }
          amount={fmtCents(part.absCents, currency, lang)}
          testId={`eventpay-part-${index}`}
        />
      ))}
    </Section>
  );
}

function Facts({ card, currency }: Readonly<{ card: EventTxCard; currency: string }>) {
  const { t, lang } = useLang();
  if (!card.counterparty && !card.description && !card.loan) return null;
  return (
    <Section title={t('tx.detailsSection')} testId="eventpay-facts">
      {card.counterparty && <Line icon="swap-horizontal" label={t('tx.counterAccount')} value={card.counterparty} testId="eventpay-counterparty" />}
      {card.loan && (
        <Line icon="bank-transfer" label={t('tx.paysDebt', { name: card.loan.name })} value={fmtCents(card.loan.cents, currency, lang)} testId="eventpay-loan" />
      )}
      {card.description && (
        <div className="px-4 py-3" data-testid="eventpay-description">
          <div className="flex items-center gap-3 text-[14px]">
            <Icon name="bank-outline" size={18} color="var(--m-ink-3)" />
            <span className="text-ink-3">{t('tx.bankDetails')}</span>
          </div>
          <div className="mt-1.5 pl-[30px] font-mono text-xs break-words text-ink-3">{card.description}</div>
        </div>
      )}
    </Section>
  );
}

function Reimbursements({ lines, currency }: Readonly<{ lines: readonly CardReimbursement[]; currency: string }>) {
  const { t, lang } = useLang();
  if (lines.length === 0) return null;
  const back = lines.some((line) => line.cents > 0);
  return (
    <Section title={t(back ? 'reimb.section' : 'reimb.reimburses')} testId="eventpay-reimbursements">
      {lines.map((line, index) => (
        <div key={`${index}-${line.label}`} className="flex items-center gap-3 border-b border-line-2 px-4 py-3 last:border-0" data-testid={`eventpay-reimb-${index}`}>
          <Icon name="cash-refund" size={20} color="var(--m-accent)" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] text-ink">{line.label}</span>
            {line.date && <span className="block text-[11px] text-ink-4">{localDate(line.date).toLocaleDateString(LOCALES[lang], { weekday: 'short', day: 'numeric', month: 'short' })}</span>}
          </span>
          <span className={`m-num text-[14px] font-semibold ${line.cents > 0 ? 'text-accent-deep' : 'text-ink'}`}>
            {line.cents > 0 ? '+' : ''}
            {fmtCents(Math.abs(line.cents), line.currency ?? currency, lang)}
          </span>
        </div>
      ))}
      {lines.some((line) => line.settled) && (
        <div className="flex items-center gap-1.5 bg-bg-2 px-4 py-2 text-[12px] font-medium text-accent-deep" data-testid="eventpay-settled">
          <Icon name="check-circle-outline" size={13} />
          {t('reimb.settled')}
        </div>
      )}
    </Section>
  );
}

/** the one thing on the page that answers a tap besides the switch: a receipt picture opens large */
function Receipt({ receipt, index, currency, pictures, onPicture }: Readonly<{ receipt: CardReceipt; index: number; currency: string; pictures: ReadonlyMap<string, string>; onPicture: (fileId: string) => void }>) {
  const { t, lang } = useLang();
  const shown = (receipt.fileIds ?? []).filter((fileId) => pictures.has(fileId));
  // a card written before receipts named their currency is read in the claim's, as it was
  const own = receipt.currency ?? currency;
  return (
    <div className="border-b border-line-2 last:border-0" data-testid={`eventpay-receipt-${index}`}>
      {shown.map((fileId, at) => (
        <button
          key={fileId}
          data-testid={`eventpay-picture-${fileId}`}
          aria-label={t('receipt.zoomOpen')}
          onClick={() => onPicture(fileId)}
          className="m-tap relative block w-full border-none bg-transparent p-0"
        >
          <img src={pictures.get(fileId)} alt={shown.length > 1 ? t('receipt.shots.part', { n: at + 1 }) : t('receipt.title')} className="max-h-60 w-full object-cover" />
          <span className="absolute right-2 bottom-2 flex h-8 w-8 items-center justify-center rounded-full bg-surface text-ink shadow-sm">
            <Icon name="magnify-plus-outline" size={18} />
          </span>
        </button>
      ))}
      <div className="flex items-center gap-2 px-4 py-2.5">
        <Icon name={receipt.merchant ? 'storefront-outline' : 'camera-outline'} size={15} color="var(--m-ink-3)" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
          {receipt.merchant ?? t('receipt.sourcePhoto')}
          {receipt.date && ` · ${localDate(receipt.date).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' })}`}
        </span>
        <ReceiptFigure
          cents={receipt.totalCents ?? null}
          sure={receipt.totalSure}
          currency={own}
          total
          testId={`eventpay-receipt-${index}-total`}
          className="m-num text-[12px] font-semibold text-ink"
        />
      </div>
      {(receipt.items ?? []).map((item, at) => (
        <div key={`${at}-${item.name}`} className="flex items-baseline gap-2 border-t border-line-2 px-4 py-2 text-[13px]" data-testid={`eventpay-receipt-${index}-item-${at}`}>
          <span className="min-w-0 flex-1 text-ink">{item.name}</span>
          {formatQty(item, lang) && <span className="text-[11px] text-ink-4">{formatQty(item, lang)}</span>}
          <ReceiptFigure cents={item.cents ?? null} sure={item.sure} currency={own} testId={`eventpay-receipt-${index}-item-${at}-amount`} className="m-num text-ink" />
        </div>
      ))}
    </div>
  );
}

/** the enlarged picture is a step of its own: back closes it like its own dismissal */
function PictureViewer({ pictures }: Readonly<{ pictures: ReadonlyMap<string, string> }>) {
  const { t } = useLang();
  const router = useRouter();
  const { picture } = useSearch({ strict: false }) as { picture?: string };
  const src = picture ? pictures.get(picture) : undefined;
  // the picture outlives the open flag, so the sheet never empties while it slides away
  const [kept, setKept] = useState<string | null>(null);
  useEffect(() => {
    if (src) setKept(src);
  }, [src]);
  return (
    <Sheet historyEntry={false} open={!!src} onOpenChange={(next) => !next && router.history.back()} title={t('receipt.title')} size="full" wide>
      {kept && (
        <div data-testid="eventpay-picture-view">
          <ImageZoomView src={kept} alt={t('receipt.title')} testId="eventpay-picture-zoom" />
        </div>
      )}
    </Sheet>
  );
}

function CardBody({ card, currency, pictures, onPicture }: Readonly<{ card: EventTxCard; currency: string; pictures: ReadonlyMap<string, string>; onPicture: (fileId: string) => void }>) {
  const { t } = useLang();
  return (
    <>
      {card.account && (
        <div className="mt-3 overflow-hidden rounded-card border border-line bg-surface">
          <Line icon="bank-outline" label={t('txform.account')} value={card.account} testId="eventpay-account" />
        </div>
      )}
      <Categories card={card} currency={currency} />
      <Facts card={card} currency={currency} />
      <Reimbursements lines={card.reimbursements ?? []} currency={currency} />
      {!!card.receipts?.length && (
        <Section title={t('receipt.title')} testId="eventpay-receipts">
          {card.receipts.map((receipt, index) => (
            <Receipt key={`${index}-${receipt.date ?? ''}`} receipt={receipt} index={index} currency={currency} pictures={pictures} onPicture={onPicture} />
          ))}
        </Section>
      )}
      {card.notes && (
        <>
          <div className="m-cap mt-5 mb-1 px-1">{t('tx.notes')}</div>
          <p className="rounded-card border border-line bg-surface px-4 py-3 text-[14px] whitespace-pre-wrap text-ink" data-testid="eventpay-notes">
            {card.notes}
          </p>
        </>
      )}
    </>
  );
}

export function EventPaymentScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { setActiveSpace } = useData();
  const { eventId, claimId } = useParams({ strict: false }) as { eventId: string; claimId: string };
  const shown = useShownPayment(eventId, claimId);
  const spaceNameOf = useEventSpaceName(eventId);
  const { fmt } = useDisplayMoney();
  const switching = useRef(false);

  // ended, taken out of the event, or this space's own: the event shows what there is
  useEffect(() => {
    if (shown === null && !switching.current) void navigate({ to: '/events/$eventId', params: { eventId }, replace: true });
  }, [shown, eventId, navigate]);

  if (!shown) return <div className="h-full" data-testid="screen-event-payment" />;
  const { claim, card, pictures, member } = shown;
  const spaceName = spaceNameOf(claim.claimSpaceId);
  const switchThere = async () => {
    switching.current = true;
    await setActiveSpace(claim.claimSpaceId);
    await navigate({ to: '/transactions/$txId', params: { txId: claim.txId } });
  };
  const openPicture = (fileId: string) => void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, picture: fileId })) as never });

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-event-payment">
      <AppBar
        title={claim.title}
        wrapTitle
        leading={
          <IconButton label={t('action.back')} testId="eventpay-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <Belongs spaceName={spaceName} member={member} onSwitch={() => void switchThere()} />
        <div className="flex flex-col items-center py-6 text-center">
          <div className="m-num text-4xl text-ink" data-testid="eventpay-amount">
            {fmt(claim.amountCents, claim.currency, { sign: true, date: claim.date })}
          </div>
          <div className="mt-1 text-sm text-ink-3">{localDate(claim.date).toLocaleDateString(LOCALES[lang], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
          <Pill className="mt-2" testId="eventpay-space">
            <SpaceNameText name={spaceName} />
          </Pill>
        </div>
        {card ? (
          <CardBody card={card} currency={claim.currency} pictures={pictures} onPicture={openPicture} />
        ) : (
          <p className="px-1 text-[12px] text-ink-4" data-testid="eventpay-no-card">
            {t('events.other.noCard')}
          </p>
        )}
      </div>
      <PictureViewer pictures={pictures} />
    </div>
  );
}
