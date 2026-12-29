import { useEffect, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { localDate } from '@/domain/periods';
import { minorFactor, mulDecimal } from '@/domain/currency';
import type { HoldingView } from '@/domain/portfolio';
import { keptPrice } from '@/domain/unitPrice';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { usePortfolio, usePortfolioOps } from '@/application/portfolio';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useQuery } from '@/db/useQuery';
import type { LotRow } from '@/db/types';
import { fieldCents, fmtCents, parseDecimal } from '@/lib/money';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { fmtWorkedPrice, readUnitPrice } from '@/lib/unitPrice';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { MASK } from '@/features/privacy/sensitive';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { markEstimated } from '@/features/currency/NotCountedNote';
import { HoldingFormSheet, holdingValueText } from './PortfolioScreen';
import { usePortfolioOpen } from './portfolioGate';
import { AmountInput } from '@/ui/AmountInput';
import { DecimalInput } from '@/ui/DecimalInput';
import { UnitPriceInput } from '@/ui/UnitPriceInput';
import { WriteFailedNote, useFormSave, useWriteFailure } from '@/ui/WriteFailedNote';

const LOT_KINDS = ['buy', 'sell', 'dividend', 'fee'] as const;
const LOT_ICON: Record<string, string> = { buy: 'tray-arrow-down', sell: 'tray-arrow-up', dividend: 'cash-plus', fee: 'cash-minus' };

/** a trade's worth in minor units from the quantity as typed, so no float rounds it; null past what an amount can hold */
function tradeCents(price: string, quantityText: string, currency: string): number | null {
  try {
    return mulDecimal(price, quantityText.trim().replace(',', '.'), currency);
  } catch {
    return null;
  }
}

/** what a piece cost on average: a price, so it keeps the decimals that say something */
const averageCost = ({ position, holding }: HoldingView, lang: Lang): string =>
  fmtWorkedPrice(position.costCents / minorFactor(holding.currency) / position.qty, holding.currency, lang);

export function HoldingDetailScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const { holdingId } = useParams({ strict: false }) as { holdingId: string };
  const model = usePortfolio();
  const ops = usePortfolioOps();
  const lots = useQuery(store, 
    async () => {
      const rows = (await store.bySpace('lot', spaceId)).filter((l) => l.deleted === 0 && l.holdingId === holdingId);
      rows.sort((a, b) => b.date.localeCompare(a.date));
      return rows;
    },
    [spaceId, holdingId],
  );
  const [editing, setEditing] = useState(false);
  const [lotOpen, setLotOpen] = useState(false);
  const canEdit = useCanEdit(); // #505
  const [kind, setKind] = useState<(typeof LOT_KINDS)[number]>('buy');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [qty, setQty] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [lotAttempted, setLotAttempted] = useState(false);
  const lotSave = useFormSave('lot-save', lotOpen);
  const lotRemoval = useWriteFailure('lot-remove');
  // #530: the position — its worth, size, gain, realized and dividends — hides with the sensitive figures; lots and prices stay
  const { fmtSensitive, hideSensitive } = useDisplayMoney();

  const view = model?.views.find((v) => v.holding.id === holdingId);
  // deleted here or on another device: leave the orphaned detail
  const open = usePortfolioOpen();
  useEffect(() => {
    if (!open || (model && !view)) void navigate({ to: '/portfolio', replace: true });
  }, [open, model, view, navigate]);
  if (!open || !view)
    return <div className="h-full" data-testid="screen-holding-detail" />;

  const currency = model?.currency ?? 'EUR';
  const money = (cents: number) => fmtCents(cents, view.holding.currency, lang);
  // the position is kept in the holding's currency, the one its cost was booked in
  const worth = (cents: number, opts?: { sign?: boolean }) => fmtSensitive(cents, view.holding.currency, { ...opts, asRecorded: true });
  const own = (cents: number, inCurrency: string) => fmtSensitive(cents, inCurrency, { asRecorded: true });
  const fmtDate =(iso: string) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

  const writeLot = async () => {
    setLotAttempted(true);
    if (priceWrong) return false;
    if (!isTrade) {
      const totalCents = fieldCents(unitPrice, view.holding.currency, lang);
      return totalCents === null ? false : ops.addLot(view.holding.id, { kind, date, totalCents });
    }
    const quantity = parseDecimal(qty) ?? 0;
    const { price } = readUnitPrice(unitPrice, view.holding.currency, lang);
    const kept = price === null ? null : keptPrice(price, view.holding.currency);
    const traded = price === null ? null : tradeCents(price, qty, view.holding.currency);
    if (quantity <= 0 || !kept || traded === null) return false;
    return ops.addLot(view.holding.id, {
      kind,
      date,
      quantity,
      priceCents: kept.cents,
      ...(kept.exact === null ? {} : { priceExact: kept.exact }),
      // taken from nothing: a purchase that cost nothing totals 0, never -0
      totalCents: kind === 'buy' ? 0 - traded : traded,
    });
  };
  const closeLot = () => {
    setLotOpen(false);
    setLotAttempted(false);
    setQty('');
    setUnitPrice('');
  };
  const isTrade = kind === 'buy' || kind === 'sell';
  const qtyBad = lotAttempted && isTrade && (parseDecimal(qty) ?? 0) <= 0;
  // pieces can come or go for nothing; money paid out is an amount
  const priceWrong = isTrade ? readUnitPrice(unitPrice, view.holding.currency, lang).problem : amountProblem(unitPrice, { currency: view.holding.currency, lang });
  const priceField = {
    testId: 'pf-lot-price',
    currency: view.holding.currency,
    label: isTrade ? t('pf.pricePlaceholder') : t('pf.totalPlaceholder'),
    placeholder: isTrade ? t('pf.pricePlaceholder') : t('pf.totalPlaceholder'),
    value: unitPrice,
    onValue: setUnitPrice,
    invalid: lotAttempted && !!priceWrong,
    className: `h-11 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(lotAttempted && !!priceWrong)}`,
  };

  const renderLot = (lot: LotRow) => (
    <div key={lot.id} className="flex items-center gap-3 border-b border-line-2 py-2.5 last:border-0" data-testid={`pf-lot-${lot.id}`}>
      <Icon name={LOT_ICON[lot.kind]} size={16} color={lot.kind === 'buy' || lot.kind === 'dividend' ? 'var(--m-accent-deep)' : 'var(--m-ink-3)'} />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] text-ink">
          {t(`pf.lot.${lot.kind}`)}
          {lot.quantity === undefined ? '' : ` · ${lot.quantity}`}
        </span>
        <span className="block text-[11px] text-ink-3">{fmtDate(lot.date)}</span>
      </span>
      <span className="m-num text-[13px] font-semibold text-ink">{money(Math.abs(lot.totalCents))}</span>
      {canEdit && (
        <button
          aria-label={t('action.delete')}
          data-testid={`pf-lot-del-${lot.id}`}
          onClick={() => void lotRemoval.run(() => ops.removeLot(lot.id))}
          className="m-tap flex h-8 w-8 items-center justify-center rounded-full border-none bg-transparent"
        >
          <Icon name="close" size={14} color="var(--m-ink-3)" />
        </button>
      )}
    </div>
  );

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-holding-detail">
      <AppBar
        title={view.holding.name}
        leading={
          <IconButton label={t('action.back')} testId="pfdetail-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          canEdit && (
            <IconButton label={t('pf.edit')} testId="pfdetail-edit" onClick={() => setEditing(true)}>
              <Icon name="pencil-outline" size={20} />
            </IconButton>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ReadOnlyNote className="mb-3" testId="pfdetail-readonly-note" />
        <div className="rounded-card border border-line bg-surface p-4" data-testid="pfdetail-hero">
          <div className="m-num text-[24px] font-semibold text-ink" data-testid="pfdetail-value">
            {holdingValueText(view, own) ?? t('pf.noPrice')}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3">
            <span data-testid="pfdetail-qty">
              {hideSensitive ? MASK : view.position.qty} {t('pf.units')}
            </span>
            {view.position.qty > 0 && <span>{t('pf.avgCost', { amount: averageCost(view, lang) })}</span>}
            {view.gainCents !== null && (
              <span className="m-num font-medium" style={{ color: view.gainCents >= 0 ? 'var(--m-accent-deep)' : 'var(--m-negative)' }} data-testid="pfdetail-gain">
                {markEstimated(worth(view.gainCents, { sign: true }), view.valueEstimated)}
              </span>
            )}
          </div>
          {(view.position.realizedCents !== 0 || view.position.dividendCents > 0 || view.position.feeCents > 0) && (
            <div className="mt-2 flex flex-wrap gap-x-4 text-[11px] text-ink-3" data-testid="pfdetail-extras">
              {view.position.realizedCents !== 0 && <span>{t('pf.realized', { amount: worth(view.position.realizedCents) })}</span>}
              {view.position.dividendCents > 0 && <span>{t('pf.dividends', { amount: worth(view.position.dividendCents) })}</span>}
              {view.position.feeCents > 0 && <span>{t('pf.fees', { amount: money(view.position.feeCents) })}</span>}
            </div>
          )}
        </div>

        {canEdit && (
          <Button className="mt-3 w-full" data-testid="pfdetail-addlot" onClick={() => setLotOpen(true)}>
            {t('pf.addLot')}
          </Button>
        )}

        <div className="m-cap mt-5 mb-1 px-1">
          {t('pf.lots')} · {lots?.length ?? 0}
        </div>
        <WriteFailedNote show={lotRemoval.failed} testId="pf-lot-remove-failed" className="pb-1" />
        {(lots?.length ?? 0) > 0 ? (
          <div className="rounded-card border border-line bg-surface px-4 py-1" data-testid="pfdetail-lots">
            {lots!.map(renderLot)}
          </div>
        ) : (
          <p className="px-1 text-[12px] text-ink-3">{t('pf.noLots')}</p>
        )}
      </div>

      <Sheet open={lotOpen} onOpenChange={(open) => !open && setLotOpen(false)} title={t('pf.addLot')} size="tall">
        <div className="flex flex-col gap-3 pt-1">
          <div className="flex gap-1.5">
            {LOT_KINDS.map((candidate) => (
              <button
                key={candidate}
                data-testid={`pf-lotkind-${candidate}`}
                onClick={() => setKind(candidate)}
                className={`m-tap flex-1 rounded-full border px-2 py-1.5 text-[12px] ${
                  kind === candidate ? 'border-accent bg-accent-soft text-accent-deep' : 'border-line bg-surface text-ink-2'
                }`}
              >
                {t(`pf.lot.${candidate}`)}
              </button>
            ))}
          </div>
          <input
            data-testid="pf-lot-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-11 w-full appearance-none rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none"
          />
          {isTrade && (
            <DecimalInput
              data-testid="pf-lot-qty"
              value={qty}
              onValue={setQty}
              placeholder={t('pf.qtyPlaceholder')}
              aria-invalid={qtyBad}
              className={`h-11 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(qtyBad)}`}
            />
          )}
          <FormBlockerNote show={qtyBad} text={t('form.needFields')} testId="pf-lot-qty-blocker" />
          {isTrade ? <UnitPriceInput {...priceField} /> : <AmountInput {...priceField} entry="decimal" />}
          <FormBlockerNote show={lotAttempted} text={amountSays(t, priceWrong)} testId="pf-lot-price-blocker" />
          <WriteFailedNote show={lotSave.failed} testId="pf-lot-save-failed" />
          <Button data-testid="pf-lot-save" onClick={() => void lotSave.save(writeLot, closeLot)}>
            {t('action.save')}
          </Button>
        </div>
      </Sheet>

      <HoldingFormSheet initial={editing ? view.holding : null} currency={currency} onClose={() => setEditing(false)} />
    </div>
  );
}
