import { ScrollRow } from '@/ui/ScrollRow';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import type { Lang, TranslationKey } from '@/i18n';
import { useData } from '@/app/data';
import { quotesAvailable, usePortfolio, usePortfolioOps, useQuoteRefresh } from '@/application/portfolio';
import type { DegiroImportResult } from '@/application/portfolio';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import type { AssetClass, HoldingRow } from '@/db/types';
import { apiFetch } from '@/lib/api';
import { amountPlaceholder, centsToInput, fieldCents, fmtSignedPct } from '@/lib/money';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import type { HoldingView } from '@/domain/portfolio';
import { MASK } from '@/features/privacy/sensitive';
import { HelpButton } from '@/features/help/HelpButton';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { useFormField, useFormFill } from '@/ui/formFill';
import { Icon } from '@/ui/Icon';
import { Chip } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { SearchField } from '@/ui/SearchField';
import { AmountInput } from '@/ui/AmountInput';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { usePortfolioOpen } from './portfolioGate';

export const ASSET_CLASSES: { id: AssetClass; labelKey: TranslationKey; icon: string }[] = [
  { id: 'stock', labelKey: 'pf.classStock', icon: 'chart-line' },
  { id: 'etf', labelKey: 'pf.classEtf', icon: 'chart-box-outline' },
  { id: 'crypto', labelKey: 'pf.classCrypto', icon: 'currency-btc' },
  { id: 'cash', labelKey: 'pf.classCash', icon: 'cash' },
  { id: 'other', labelKey: 'pf.classOther', icon: 'diamond-stone' },
];

export const CLASS_COLORS: Record<AssetClass, string> = {
  stock: 'var(--m-accent)',
  etf: 'var(--m-info)',
  crypto: 'var(--m-warning)',
  cash: 'var(--m-ink-4)',
  other: 'var(--m-special)',
};

interface SearchHits {
  stocks: { symbol: string; name: string; exchange?: string }[];
  coins: { id: string; name: string; symbol: string }[];
}

/** a holding's value in its own currency, marked when converted; without a rate to it, the worth in the price's currency */
export function holdingValueText(view: HoldingView, format: (cents: number, currency: string) => string): string | null {
  if (view.valueCents !== null) return markEstimated(format(view.valueCents, view.holding.currency), view.valueEstimated);
  return view.worth ? format(view.worth.cents, view.worth.currency) : null;
}

/** where a holding's price comes from: a live source, or the price typed by hand. One choice: whoever sets either sets both */
interface PriceChoice {
  live: { source: 'yahoo' | 'coingecko'; key: string } | null;
  typed: string;
}

const NO_PRICE: PriceChoice = { live: null, typed: '' };

function priceChoiceOf(holding: HoldingRow, lang: Lang): PriceChoice {
  const { priceKey, priceSource, manualPriceCents } = holding;
  const live = priceKey && (priceSource === 'yahoo' || priceSource === 'coingecko') ? { source: priceSource, key: priceKey } : null;
  return { live, typed: manualPriceCents == null ? '' : centsToInput(manualPriceCents, holding.currency, lang) };
}

// null, never undefined: JSON drops an undefined field, so a price taken off would not reach the other devices
function priceFields(price: PriceChoice, currency: string, lang: Lang): Partial<HoldingRow> {
  const cents = fieldCents(price.typed, currency, lang);
  return {
    ...(price.live?.source === 'yahoo' ? { symbol: price.live.key } : {}),
    priceSource: price.live?.source ?? 'manual',
    priceKey: price.live?.key ?? (null as never),
    manualPriceCents: cents !== null && cents >= 0 ? cents : (null as never),
  };
}

/** `initial` is the live row: what another device changes while the sheet is open reaches the fields nobody touched */
export function HoldingFormSheet({
  initial,
  currency,
  onClose,
}: Readonly<{ initial: HoldingRow | 'new' | null; currency: string; onClose: () => void }>) {
  const { t, lang } = useLang();
  const ops = usePortfolioOps();
  const editing = initial !== 'new' && initial !== null ? initial : null;
  const { store, spaceId } = useData();
  const stored = editing ? priceChoiceOf(editing, lang) : NO_PRICE;
  const form = useFormFill(initial === null ? null : (editing?.id ?? 'new'));
  const [name, setName, nameTyped] = useFormField(form, editing?.name ?? '');
  const [assetClass, setAssetClass, classTyped] = useFormField<AssetClass>(form, editing?.assetClass ?? 'stock');
  const [price, setPrice, priceTyped] = useFormField(form, stored);
  const [query, setQuery] = useFormField(form, '');
  const [hits, setHits] = useState<SearchHits | null>(null);
  const [confirmDelete, setConfirmDelete] = useFormField(form, false);
  // #195: tappable — an invalid tap names the blocker
  const [attempted, setAttempted] = useFormField(form, false);
  const { failed, save: saveForm } = useFormSave('holding-save', form.opening);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const priceCurrency = editing?.currency ?? currency;
  // saved, a typed price that is no amount would be no price at all and take the stored one away
  const priceRefused = !price.live && price.typed.trim() !== '' && (fieldCents(price.typed, priceCurrency, lang) ?? -1) < 0;
  const priceBlocked = attempted && priceRefused;

  useEffect(() => {
    if (!quotesAvailable() || query.trim().length < 2) {
      setHits(null);
      return;
    }
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      void (async () => {
        const response = await apiFetch(`/quotes/search?q=${encodeURIComponent(query.trim())}`);
        if (response.ok) setHits((await response.json()) as SearchHits);
      })().catch(() => undefined);
    }, 350);
    return () => clearTimeout(searchTimer.current);
  }, [query]);

  // a source found for a holding that has a name leaves the name: only the price was chosen
  const pickSource = (live: NonNullable<PriceChoice['live']>, foundName: string) => {
    if (!editing || !name.trim()) setName(foundName);
    setPrice((was) => ({ ...was, live }));
    setQuery('');
    setHits(null);
  };

  /** the fields the person changed, against the holding as it is stored now */
  const changedFields = (now: HoldingRow): Partial<HoldingRow> => {
    const priced = priceFields(price, now.currency, lang);
    const repriced = priceTyped && JSON.stringify(priced) !== JSON.stringify(priceFields(priceChoiceOf(now, lang), now.currency, lang));
    return {
      ...(nameTyped && name.trim() !== now.name ? { name: name.trim() } : {}),
      ...(classTyped && assetClass !== now.assetClass ? { assetClass } : {}),
      ...(repriced ? priced : {}),
    };
  };

  /** a price is kept in its holding's currency, which a new holding takes from the space: read, never taken for euro */
  const newFields = async (): Promise<Partial<HoldingRow>> => {
    const own = (await store.get('space', spaceId))?.currency ?? currency;
    return { name: name.trim(), assetClass, currency: own, ...priceFields(price, own, lang), archived: 0 };
  };

  const write = async () => {
    if (editing) {
      const fields = changedFields((await store.get('holding', editing.id)) ?? editing);
      if (Object.keys(fields).length > 0) await ops.saveHolding(editing.id, fields);
    } else {
      await ops.saveHolding(null, await newFields());
    }
  };

  const removeHolding = () => {
    if (!editing) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    void saveForm(() => ops.removeHolding(editing.id), onClose);
  };

  return (
    <Sheet
      open={initial !== null}
      onOpenChange={(open) => !open && onClose()}
      title={editing ? t('pf.edit') : t('pf.new')}
      size="tall"
      // a closing form keeps what was typed while it slides away: only an open one has something to lose
      dirty={initial !== null && (nameTyped || classTyped || priceTyped)}
    >
      <div className="flex flex-col gap-3 pt-1">
        {quotesAvailable() && (
          <>
            <SearchField
              testId="pf-search"
              value={query}
              onChange={setQuery}
              placeholder={t('pf.searchPlaceholder')}
              textSize="text-[14px]"
            />
            {hits && (hits.stocks.length > 0 || hits.coins.length > 0) && (
              <div className="max-h-44 overflow-y-auto rounded-card border border-line bg-surface" data-testid="pf-search-hits">
                {hits.stocks.map((hit) => (
                  <button
                    key={hit.symbol}
                    data-testid={`pf-hit-${hit.symbol}`}
                    onClick={() => pickSource({ source: 'yahoo', key: hit.symbol }, hit.name)}
                    className="m-tap flex w-full items-center gap-2 border-b border-line-2 px-3 py-2.5 text-left text-[13px] text-ink last:border-0"
                  >
                    <span className="min-w-0 flex-1 truncate">{hit.name}</span>
                    <span className="font-mono text-[11px] text-ink-3">{hit.symbol}</span>
                  </button>
                ))}
                {hits.coins.map((hit) => (
                  <button
                    key={hit.id}
                    data-testid={`pf-hit-${hit.id}`}
                    onClick={() => {
                      setAssetClass('crypto');
                      pickSource({ source: 'coingecko', key: hit.id }, hit.name);
                    }}
                    className="m-tap flex w-full items-center gap-2 border-b border-line-2 px-3 py-2.5 text-left text-[13px] text-ink last:border-0"
                  >
                    <Icon name="currency-btc" size={14} color="#F39C12" />
                    <span className="min-w-0 flex-1 truncate">{hit.name}</span>
                    <span className="font-mono text-[11px] uppercase text-ink-3">{hit.symbol}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        <input
          data-testid="pf-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('pf.namePlaceholder')}
          aria-invalid={attempted && !name.trim()}
          className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && !name.trim())}`}
        />
        {/* #195: the blocker sits at the field */}
        <FormBlockerNote show={attempted && !name.trim()} text={t('form.needName')} testId="pf-save-blocker" />
        <ScrollRow scrollerClassName="gap-1.5 pb-1">
          {ASSET_CLASSES.map((candidate) => (
            <Chip
              key={candidate.id}
              testId={`pf-class-${candidate.id}`}
              selected={assetClass === candidate.id}
              onClick={() => setAssetClass(candidate.id)}
            >
              <Icon name={candidate.icon} size={14} />
              {t(candidate.labelKey)}
            </Chip>
          ))}
        </ScrollRow>
        {price.live ? (
          <div className="flex items-center gap-2 rounded-card border border-line bg-surface px-3 py-2.5 text-[12px] text-ink-2" data-testid="pf-live-price">
            <Icon name="lightning-bolt-outline" size={15} color="var(--m-accent-deep)" />
            <span className="min-w-0 flex-1 truncate">{t('pf.livePrice', { key: price.live.key })}</span>
            <button data-testid="pf-live-clear" onClick={() => setPrice((was) => ({ ...was, live: null }))} className="m-tap border-none bg-transparent text-ink-3">
              ✕
            </button>
          </div>
        ) : (
          <>
            <label className="text-[12px] text-ink-3">
              {t('pf.manualPrice')}
              <AmountInput
                testId="pf-manual-price"
                entry="decimal"
                currency={priceCurrency}
                label={t('pf.manualPrice')}
                value={price.typed}
                onValue={(typed) => setPrice((was) => ({ ...was, typed }))}
                placeholder={amountPlaceholder(priceCurrency, lang)}
                invalid={priceBlocked}
                wrapClassName="mt-1"
                className={`h-11 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3${blockerRing(priceBlocked)}`}
              />
            </label>
            {/* where digits stand in it the field says itself what it cannot read; marks alone it lets pass */}
            <FormBlockerNote show={priceBlocked && !/\d/u.test(price.typed)} text={t('form.amountUnreadable')} testId="pf-price-blocker" />
          </>
        )}
        <WriteFailedNote show={failed} testId="pf-save-failed" />
        <Button
          data-testid="pf-save"
          onClick={() => {
            if (!name.trim() || priceRefused) {
              setAttempted(true);
              return;
            }
            void saveForm(write, onClose);
          }}
        >
          {editing ? t('action.save') : t('action.create')}
        </Button>
        {editing && (
          <Button variant="danger" data-testid="pf-delete" onClick={removeHolding}>
            {confirmDelete ? t('action.confirm') : t('action.delete')}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

export function PortfolioScreen() {
  return usePortfolioOpen() ? <PortfolioWorkspace /> : <PortfolioComingSoon />;
}

function PortfolioComingSoon() {
  const { t } = useLang();
  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-portfolio">
      <AppBar large title={t('pf.title')} />
      <div className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto px-8 pt-16 text-center" data-testid="pf-coming-soon">
        <Icon name="chart-timeline-variant" size={34} color="var(--m-ink-4)" />
        <p className="text-[15px] font-medium text-ink-2">{t('portfolio.comingSoon')}</p>
        <p className="max-w-[340px] text-[13px] text-ink-3">{t('pf.soonBody')}</p>
      </div>
    </div>
  );
}

function PortfolioWorkspace() {
  const { t } = useLang();
  const navigate = useNavigate();
  const model = usePortfolio();
  const ops = usePortfolioOps();
  useQuoteRefresh();
  const [adding, setAdding] = useState(false);
  const [importResult, setImportResult] = useState<DegiroImportResult | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const canEdit = useCanEdit(); // #505

  // #530: what the holdings are worth — totals, gains, each position and its size — hides with the sensitive figures
  const { fmtSensitive, hideSensitive } = useDisplayMoney();
  const currency = model?.currency ?? 'EUR';
  const estimated = model?.totals.estimated ?? false;
  // the totals are in the space's currency; each holding's own figures are in the holding's
  const money = (cents: number, opts?: { sign?: boolean }) => markEstimated(fmtSensitive(cents, currency, { ...opts, asRecorded: true }), estimated);
  const own = (cents: number, inCurrency: string) => fmtSensitive(cents, inCurrency, { asRecorded: true });

  const onImport = async (files: FileList | null) => {
    if (!files?.length) return;
    const contents = await Promise.all([...files].map(async (f) => ({ name: f.name, text: await f.text() })));
    setImportResult(await ops.importDegiro(contents));
  };

  const active = (model?.views ?? []).filter((v) => v.holding.archived !== 1);

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-portfolio">
      <AppBar
        large
        title={t('pf.title')}
        trailing={
          <>
            <HelpButton tourId="portfolio" />
            {canEdit && (
              <IconButton label={t('pf.new')} testId="pf-add" onClick={() => setAdding(true)}>
                <Icon name="plus" size={22} />
              </IconButton>
            )}
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ReadOnlyNote className="mb-3" testId="pf-readonly-note" />
        {model && active.length > 0 && (
          <div className="rounded-card border border-line bg-surface p-4" data-testid="pf-hero">
            <div className="m-num text-[28px] font-semibold text-ink" data-testid="pf-total">
              {money(model.totals.totalCents)}
            </div>
            <div className="mt-0.5 flex flex-wrap gap-x-3 text-[12px]">
              {model.totals.dayChangeCents !== null && (
                <span className="m-num font-medium" style={{ color: model.totals.dayChangeCents >= 0 ? 'var(--m-accent-deep)' : 'var(--m-negative)' }} data-testid="pf-day">
                  {money(model.totals.dayChangeCents, { sign: true })} {t('pf.today')}
                </span>
              )}
              <span className="m-num text-ink-3" data-testid="pf-gain">
                {money(model.totals.gainCents, { sign: true })} {t('pf.total')}
              </span>
            </div>
            {model.totals.totalCents > 0 && (
              <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-track" data-testid="pf-allocation">
                {model.totals.allocation.map((slice) => (
                  <span key={slice.assetClass} style={{ width: `${slice.share * 100}%`, background: CLASS_COLORS[slice.assetClass] }} />
                ))}
              </div>
            )}
            {model.totals.concentrated && (
              <p className="mt-2 text-[11px] text-warning" data-testid="pf-concentrated">
                {t('pf.concentrated', { name: model.totals.concentrated })}
              </p>
            )}
            <NotCountedNote count={model.totals.notCounted} testId="pf-not-counted" className="mt-1" />
            {model.totals.unpricedCount > 0 && (
              <p className="mt-1 text-[11px] text-ink-3" data-testid="pf-unpriced">
                {model.totals.unpricedCount === 1 ? t('pf.unpricedOne') : t('pf.unpriced', { n: model.totals.unpricedCount })}
              </p>
            )}
          </div>
        )}

        <div className="mt-3 flex flex-col gap-2" data-testid="pf-list">
          {active.map((view) => (
            <button
              key={view.holding.id}
              data-testid={`pf-holding-${view.holding.id}`}
              onClick={() => void navigate({ to: '/portfolio/$holdingId', params: { holdingId: view.holding.id } })}
              className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
            >
              <Icon
                name={ASSET_CLASSES.find((c) => c.id === view.holding.assetClass)?.icon ?? 'chart-line'}
                size={18}
                color={CLASS_COLORS[view.holding.assetClass]}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium text-ink">{view.holding.name}</span>
                <span className="block text-[11px] text-ink-3">
                  {hideSensitive ? MASK : view.position.qty} {view.holding.symbol ? `· ${view.holding.symbol}` : ''}
                </span>
              </span>
              <span className="text-right">
                <span className="m-num block text-[14px] font-semibold text-ink" data-testid={`pf-value-${view.holding.id}`}>
                  {holdingValueText(view, own) ?? '—'}
                </span>
                {view.gainPct !== null && (
                  <span className="m-num block text-[11px]" style={{ color: view.gainCents! >= 0 ? 'var(--m-accent-deep)' : 'var(--m-negative)' }}>
                    {fmtSignedPct(view.gainPct)}
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>

        {model && active.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 pt-16 text-center" data-testid="pf-empty">
            <Icon name="chart-line" size={34} color="var(--m-ink-4)" />
            <p className="text-[14px] font-medium text-ink-2">{t('pf.emptyTitle')}</p>
            <p className="text-[12px] text-ink-3">{t('pf.emptyBody')}</p>
          </div>
        )}

        {/* the official, stable route in: DEGIRO's own exports */}
        <input ref={importRef} data-testid="pf-import-file" type="file" accept=".csv,text/csv" multiple className="hidden" onChange={(e) => void onImport(e.target.files)} />
        {canEdit && (
          <button
            data-testid="pf-import"
            onClick={() => importRef.current?.click()}
            className="m-tap mt-4 flex w-full items-center gap-3 rounded-card border border-dashed border-line bg-surface px-4 py-3 text-left"
          >
            <Icon name="file-upload-outline" size={19} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium text-ink">{t('pf.import')}</span>
              <span className="block text-[11px] text-ink-3">{t('pf.importSub')}</span>
            </span>
          </button>
        )}
        {importResult && (
          <p className="mt-1 px-1 text-[12px] text-accent-deep" data-testid="pf-import-result">
            {t('pf.importResult', { holdings: importResult.holdings, lots: importResult.lots })}
          </p>
        )}
        {importResult && importResult.skipped > 0 && (
          <p className="px-1 text-[12px] text-warning" data-testid="pf-import-skipped">
            {importResult.skipped === 1 ? t('pf.importSkippedOne') : t('pf.importSkipped', { n: importResult.skipped })}
          </p>
        )}
      </div>
      <HoldingFormSheet initial={adding ? 'new' : null} currency={currency} onClose={() => setAdding(false)} />
    </div>
  );
}
