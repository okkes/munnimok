import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@/db/useQuery';
import { useNavigate } from '@tanstack/react-router';
import { useSpaceAccounts, useSpaceTransactions } from '@/application/transactions';
import { useReviewedSettle } from '@/features/review/useReviewedSettle';
import { localToday, useRecurrings } from '@/application/recurring';
import { OVERVIEW_KINDS, overviewSummary } from '@/domain/overview';
import type { OverviewKind } from '@/domain/overview';
import { localDate, periodHistory } from '@/domain/periods';
import { TILE_META, tileValueClass } from '@/features/overview/tileMeta';
import { addDays, nextDueDate, recurringCurrency } from '@/domain/recurring';
import {
  daysUntil,
  upcomingHorizon,
  upcomingLoanAmountCents,
  upcomingLoanPayments,
  upcomingRecAmountCents,
  upcomingRecurrings,
} from '@/domain/upcoming';
import { dueInWords } from './upcomingWords';
import { RecurringVisual } from '@/features/recurring/RecurringVisual';
import { LoanFace } from './UpcomingScreen';
import { LOCALES, useLang } from '@/i18n';
import type { TFunc, TranslationKey } from '@/i18n';
import { useSession } from '@/app/session';
import { useTopSplit } from '@/features/splits/useTopSplit';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { SyncIndicator } from '@/app/OfflineBanner';
import { HelpButton } from '@/features/help/HelpButton';
import { InstallHint } from '@/features/help/InstallHint';
import { UpdateCard } from './UpdateCard';
import { NotificationsBell } from './NotificationsBell';
import { QuickSyncButton } from '@/features/connectors/QuickSyncSheet';
import { eventPicture, eventPictureStyle } from '@/features/events/EventsScreen';
import { clearOverviewPeriods } from '@/features/overview/periodMemory';
import { resolveHomeBlocks } from './HomeCustomizeScreen';
import type { HomeBlockId } from './HomeCustomizeScreen';
import { SpaceSwitcher } from '@/features/spaces/SpaceSwitcher';
import { NavShortcutsBlock, useHomeShortcuts } from '@/features/navigation/NavShortcuts';
import type { SafeToSpend } from '@/domain/safeToSpend';
import { parseLocalDate } from '@/application/planningModel';
import { forecastSafeToSpend, safeToSpendColor } from './useSafeToSpend';
import { HiddenFiguresSheet } from '@/features/privacy/HiddenFiguresSheet';
import { MASK, SENSITIVE_KINDS } from '@/features/privacy/sensitive';
import { flipSpaceTick } from '@/application/ticks';
import { BAND_ACCOUNTS_SET, BAND_MODES, bandEditable, bandEligible, bandIncludes, bandModeOf } from '@/domain/balanceBand';
import { expenseSeries, finishedAverage, inSpaceAt, windowTally } from '@/domain/trends';
import { Bars } from '@/ui/charts/Bars';
import { Sheet } from '@/ui/Sheet';
import { useBudgetStatuses, useBudgets } from '@/application/budgets';
import { useEvents } from '@/application/events';
import { useCashOutSet, useGoals } from '@/application/goals';
import { useLoanStatuses } from '@/application/debts';
import { usePlanning } from '@/application/planning';
import { useInsights } from '@/application/insights';
import { useInsightText } from '@/features/insights/insightText';
import { useProposedMatches } from '@/application/receiptLinks';
import { useNewTransactions } from '@/application/newTxs';
import { eventNetText, eventTally, eventTotals } from '@/domain/events';
import { goalCashOutsIn, goalProgress } from '@/domain/goals';
import { debtsOverview } from '@/domain/debts';
import { AheadCircle } from '@/features/planning/AheadCircle';
import { budgetColor, ratioPct } from '@/features/budgets/budgetUi';
import { budgetDaysLeft, budgetOptsFor } from '@/domain/budgets';
import { fmtCents } from '@/lib/money';
import { useRateBook } from '@/application/fxBook';
import { sumIn } from '@/domain/fx';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { setDisplayCurrency } from '@/features/currency/displayCurrencyPref';
import type { ProfileSaveState } from '@/application/profileSync';
import { CURRENCIES } from '@/domain/countries';
import { AppBar } from '@/ui/AppBar';
import { Icon } from '@/ui/Icon';
import { ProgressBar, Tile } from '@/ui/primitives';
import { TxRow } from '@/ui/TxRow';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { presetTxFilters } from '@/features/transactions/txFilters';
import { StatementImportFlow } from '@/features/accounts/StatementImportFlow';
import { ReceiptQuickAdd } from '@/features/shopping/ReceiptQuickAdd';
import { myStoreFeedId } from '@/application/storeFeed';
import { setCategoriesCreateIntent } from '@/features/categories/categoriesHandoff';
import { setSpaceAddAccountIntent } from '@/features/spaces/spaceAccountsHandoff';
import { setFriendsAddIntent } from '@/features/friends/friendsHandoff';
import { setSpacesCreateIntent } from '@/features/spaces/spacesHandoff';

/** each corner tile owns the card's corner so the inset focus ring hugs the visible shape inside overflow-hidden (#327) */
const tileCorners = (i: number, len: number): string =>
  [i === 0 && 'rounded-tl-card', i === 1 && 'rounded-tr-card', i === len - 2 && 'rounded-bl-card', i === len - 1 && 'rounded-br-card']
    .filter(Boolean)
    .join(' ');

/** #313: a sparse desktop home keeps ONE centered column (~720px) */
// the profile's own three answers: on the account, on this device and sent again by itself, or not kept at all
const LENS_SAVE_KEYS: Record<ProfileSaveState, TranslationKey> = {
  saved: 'profile.saved',
  local: 'profile.savedLocallyNote',
  refused: 'profile.saveRefused',
  failed: 'profile.saveFailed',
};

const SINGLE_COLUMN_LG = 'lg:mx-auto lg:max-w-[720px]';
// #665: in two columns every block is one card that holds its own header; loose headers between cards made the
// columns read as one long unordered list. They are CSS columns: the browser balances their heights, where a split
// by count left one column far longer than the other
const COLUMNS_LG = 'lg:columns-2 lg:gap-x-6';
// the space under an item is padding inside its unbreakable box: WebKit carries a margin over a column break and the
// second column then starts lower than the first
// a note under a block's card takes the card's own inset: without it the note stands on the card's border
const UNDER_CARD_NOTE = 'mt-1 px-4 lg:pb-1.5';
const ITEM_LG = 'lg:break-inside-avoid lg:pb-4';
const NUDGES_LG = `${ITEM_LG} lg:empty:hidden lg:[&>*]:mt-0 lg:[&>*+*]:mt-4`;
const BLOCK_LG = 'lg:[&>*:first-child]:mt-0';
// a block draws a card of its own for the phone; inside the block's card that is a frame within a frame, so there
// it loses its line, corners and ground and its rows stand in the outer card, level with the header
const INNER_CARD_LG = 'lg:[&_.rounded-card]:rounded-none lg:[&_.rounded-card]:border-0 lg:[&_.rounded-card]:bg-transparent';
const BLOCK_CARD_LG = `${BLOCK_LG} ${INNER_CARD_LG} lg:overflow-hidden lg:rounded-[18px] lg:border lg:border-line lg:bg-surface lg:pt-3 lg:pb-1 lg:[&_.m-cap]:mb-1.5 lg:[&_.m-cap]:px-4`;
/** blocks that are one card already: a banner, the shortcut tiles */
const BARE_BLOCKS: ReadonlySet<HomeBlockId> = new Set(['review', 'receipts', 'shortcuts']);
const blockClassLg = (id: HomeBlockId): string => (BARE_BLOCKS.has(id) ? BLOCK_LG : BLOCK_CARD_LG);

// #313: only blocks that actually render count toward the two-column bar of four (#155); while core data loads
// the configured count stands in, so a content-rich home does not flash single-column
function resolveRenderedBlocks(
  visible: { id: HomeBlockId }[],
  renderers: Record<HomeBlockId, () => React.ReactNode>,
  dataReady: boolean,
): { rendered: { id: HomeBlockId; node: React.ReactNode }[]; twoColumns: boolean } {
  const rendered = visible
    .map((entry) => ({ id: entry.id, node: renderers[entry.id]() }))
    .filter((entry) => entry.node !== null);
  const contentCount = dataReady ? rendered.length : visible.length;
  return { rendered, twoColumns: contentCount >= 4 };
}

interface TeaserDesc {
  icon: string;
  titleKey: TranslationKey;
  subKey: TranslationKey;
  to: string;
  testId: string;
}

/** #121: the conditions mirror each block's own teaser branch */
function buildTeaserMap(state: {
  hasBudgets: boolean;
  identityKind: string | undefined;
  topSplit: unknown;
  eventsLoaded: boolean;
  featuredEvent: unknown;
  goalsLoaded: boolean;
  topGoalsCount: number;
  debtsLoaded: boolean;
  activeDebtsCount: number;
}): Partial<Record<HomeBlockId, TeaserDesc>> {
  const map: Partial<Record<HomeBlockId, TeaserDesc>> = {};
  if (!state.hasBudgets) {
    map.budgets = { icon: 'wallet-outline', titleKey: 'home.budgetsTeaserTitle', subKey: 'home.budgetsTeaserSub', to: '/budgets', testId: 'home-budgets-teaser' };
  }
  if (state.identityKind === 'user' && state.topSplit === null) {
    map.splits = { icon: 'account-cash-outline', titleKey: 'home.splitsTeaserTitle', subKey: 'home.splitsTeaserSub', to: '/splits', testId: 'home-splits-teaser' };
  }
  if (state.eventsLoaded && !state.featuredEvent) {
    map.events = { icon: 'party-popper', titleKey: 'home.eventsTeaserTitle', subKey: 'home.eventsTeaserSub', to: '/events', testId: 'home-events-teaser' };
  }
  if (state.goalsLoaded && state.topGoalsCount === 0) {
    map.goals = { icon: 'flag-outline', titleKey: 'home.goalsTeaserTitle', subKey: 'home.goalsTeaserSub', to: '/goals', testId: 'home-goals-teaser' };
  }
  if (state.debtsLoaded && state.activeDebtsCount === 0) {
    map.debts = { icon: 'hand-coin-outline', titleKey: 'home.debtsTeaserTitle', subKey: 'home.debtsTeaserSub', to: '/debts', testId: 'home-debts-teaser' };
  }
  return map;
}

const EXPLORE_FEATURES: readonly HomeBlockId[] = ['budgets', 'goals', 'debts', 'events', 'splits'];

/** #121 v2: Explore lists every unused feature as a one-line door; it disappears once all are in use */
function renderExploreList(
  teaserOf: Partial<Record<HomeBlockId, TeaserDesc>>,
  go: (to: string) => void,
  t: TFunc,
): React.ReactNode {
  const ids = EXPLORE_FEATURES.filter((id) => teaserOf[id]);
  if (ids.length === 0) return null;
  return (
    <div className="mt-5" data-testid="home-explore">
      <div className="m-cap mb-1 px-1">{t('home.exploreTitle')}</div>
      <div className="overflow-hidden rounded-card border border-dashed border-line bg-surface">
        {ids.map((eid) => {
          const row = teaserOf[eid]!;
          return (
            <button
              key={eid}
              data-testid={`home-explore-${eid}`}
              onClick={() => go(row.to)}
              className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-4 py-2.5 text-left last:border-0"
            >
              <Icon name={row.icon} size={17} color="var(--m-accent-deep)" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-ink">{t(row.titleKey)}</span>
                <span className="block truncate text-[11px] text-ink-3">{t(row.subKey)}</span>
              </span>
              <Icon name="chevron-right" size={14} color="var(--m-ink-4)" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Safe to spend through the display lens, a dash while no account is spent from; other modes in the band currency,
// ≈ when converted; stars while figures hide (#530)
function bandLabelOf(band: {
  spendable: boolean;
  forecast: SafeToSpend | null;
  total: { cents: number; estimated: boolean };
  hidden: boolean;
  lens: (cents: number) => string;
  plain: (cents: number) => string;
}): string {
  const spendableCents = band.forecast && band.forecast.accounts.length > 0 ? band.forecast.cents : null;
  const cents = band.spendable ? spendableCents : band.total.cents;
  if (cents === null) return '—';
  if (band.hidden) return MASK;
  if (band.spendable) return markEstimated(band.lens(cents), band.forecast?.estimated ?? false);
  return markEstimated(band.plain(cents), band.total.estimated);
}

/** #361: the entrance fade plays once per session; replaying it on every tab return read as a reload */
let homeFadedOnce = false;
function homeFadeClass(): string {
  if (homeFadedOnce) return '';
  homeFadedOnce = true;
  return 'm-fade';
}

export function HomeScreen() {
  const { t, lang } = useLang();
  const { store, repo, spaceId } = useData();
  // #454: back on Home, the overviews start at the current period again
  useEffect(() => {
    clearOverviewPeriods();
  }, []);
  const navigate = useNavigate();
  const identity = useSession((s) => s.identity);
  const topSplit = useTopSplit();
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickImportOpen, setQuickImportOpen] = useState(false);
  const [quickReceiptOpen, setQuickReceiptOpen] = useState(false);
  // #567: a receipt without a transaction lives among the person's own receipts — a profile without an account has none
  const ownReceipts = myStoreFeedId() !== null;

  const accounts = useSpaceAccounts();
  const allTxs = useSpaceTransactions();
  const { newTxs } = useNewTransactions(allTxs);
  const reviewCount = useMemo(() => allTxs?.filter((tx) => tx.needsReview === 1).length, [allTxs]);
  useReviewedSettle(reviewCount);
  // a receipt fitting an already-reviewed transaction has no review card to ask on: Home points at it
  const receiptProposals = useProposedMatches();
  // #505: a space this identity only reads — its settings, layout and questions are its members' to change
  const canEdit = useCanEdit();
  const receiptsToCheck = useMemo(() => {
    if (!canEdit || !receiptProposals || !allTxs) return 0;
    const reviewed = new Set(allTxs.filter((tx) => tx.needsReview === 0).map((tx) => tx.id));
    return receiptProposals.filter((l) => l.proposedTxId && reviewed.has(l.proposedTxId)).length;
  }, [canEdit, receiptProposals, allTxs]);

  // no remount cache here (#361): a stale "true" would bounce a returning
  // Home straight back to onboarding before the fresh flag arrives
  const needsOnboarding = useQuery(store, async () => store.metaGet('needsOnboarding'), []);
  useEffect(() => {
    if (needsOnboarding?.value === true) void navigate({ to: '/onboarding' });
  }, [needsOnboarding, navigate]);

  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId], undefined, `space:${spaceId}`);
  const shortcuts = useHomeShortcuts(space);
  const currency = space?.currency ?? accounts?.[0]?.currency ?? 'EUR';
  // the band total is convert-then-sum: into the display currency when set, else the ledger currency; conversions say ≈,
  // a balance without a rate stays out and the band says so
  const { fmt, displayCurrency, fmtSensitive, hideSensitive } = useDisplayMoney();
  const [lensOpen, setLensOpen] = useState(false);
  const [lensSave, setLensSave] = useState<ProfileSaveState | null>(null);
  const pickLens = (currency: string | null) => {
    setLensSave(null);
    void setDisplayCurrency(store, identity?.kind, currency).then(setLensSave);
    setLensOpen(false);
  };
  const book = useRateBook();
  const lens = useMemo(() => ({ currency, book }), [currency, book]);
  const bandCurrency = displayCurrency ?? currency;
  // the band's meaning is a per-space choice: net worth (default), liquid cash, safe-to-spend, or picked accounts
  const bandMode = bandModeOf(space);
  const bandTotal = useMemo(
    () =>
      sumIn(
        (accounts ?? [])
          .filter((a) => bandIncludes(bandMode, a, space))
          .map((a) => ({ money: { cents: a.balanceCents, currency: a.currency }, on: 'latest' })),
        bandCurrency,
        book,
      ),
    [accounts, bandCurrency, book, bandMode, space],
  );
  const period = useMemo(
    () => periodHistory(space?.periodType ?? 'month', space?.periodDay ?? 1, 1)[0],
    [space?.periodType, space?.periodDay],
  );
  // #455: what a reached goal cashed out leaves the period's saving — the tile marks it instead
  const cashedOut = useCashOutSet(allTxs);
  const summary = useMemo(() => {
    const accountsById = new Map((accounts ?? []).map((a) => [a.id, a]));
    return overviewSummary(allTxs ?? [], accountsById, period, lens, cashedOut);
  }, [allTxs, accounts, period, lens, cashedOut]);
  const fmtShort = (iso: string) =>
    localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' });

  // recurring costs due within a week; the tab has the rest
  // #361: the cached hook renders the last rows instantly on a tab return
  const allRecurrings = useRecurrings();
  const recurrings = useMemo(() => allRecurrings?.filter((r) => r.active === 1), [allRecurrings]);
  const budgetStatuses = useBudgetStatuses();
  const budgets = useBudgets();
  const urgentBudgets = useMemo(() => (budgetStatuses ?? []).slice(0, 3), [budgetStatuses]);
  const hasBudgets = (budgets?.length ?? 0) > 0;
  // #334: the row-building is shared with the /upcoming landing (domain/upcoming) so block and landing cannot drift
  const upcoming = useMemo(() => {
    const today = localToday();
    return upcomingRecurrings(recurrings ?? [], today, addDays(today, 7)).slice(0, 4);
  }, [recurrings]);
  // #266: loan payment plans join coming-up, same horizon
  const upcomingDebts = useMemo(() => {
    const today = localToday();
    return upcomingLoanPayments(accounts ?? [], today, addDays(today, 7)).slice(0, 3);
  }, [accounts]);
  // #334: the see-all door shows only when the landing would list more rows than the block
  const upcomingHasMore = useMemo(() => {
    const today = localToday();
    const horizon = upcomingHorizon(space, today);
    const landingCount =
      upcomingRecurrings(recurrings ?? [], today, horizon).length +
      upcomingLoanPayments(accounts ?? [], today, horizon).length;
    return landingCount > upcoming.length + upcomingDebts.length;
  }, [space, recurrings, accounts, upcoming, upcomingDebts]);

  // one event only: running now, else the next upcoming, else the latest
  const events = useEvents();
  const featuredEvent = useMemo(() => {
    const today = localToday();
    const active = (events ?? []).filter((e) => e.archived !== 1);
    const running = active.find((e) => e.from && e.from <= today && (!e.to || e.to >= today));
    if (running) return running;
    const upcoming = active
      .filter((e) => e.from && e.from > today)
      .sort((a, b) => a.from!.localeCompare(b.from!))[0];
    if (upcoming) return upcoming;
    return active[0];
  }, [events]);
  const goals = useGoals();
  const topGoals = useMemo(
    () =>
      (goals ?? [])
        .filter((g) => g.archived !== 1)
        .sort((a, b) => goalProgress(b) - goalProgress(a))
        .slice(0, 2),
    [goals],
  );
  const cashedOutCents = useMemo(
    () => goalCashOutsIn(goals ?? [], allTxs ?? [], period, lens).reduce((sum, c) => sum + c.cents, 0),
    [goals, allTxs, period, lens],
  );
  const debtStatuses = useLoanStatuses();
  const activeDebts = useMemo(() => (debtStatuses ?? []).filter((s) => s.account.archived !== 1), [debtStatuses]);
  const debtTotals = useMemo(() => debtsOverview(activeDebts.map((s) => s.account), currency, book), [activeDebts, currency, book]);
  const insights = useInsights();
  const insightText = useInsightText(currency);
  const planning = usePlanning();

  const forecast = useMemo(
    () => forecastSafeToSpend({ accounts, txs: allTxs, recurrings: allRecurrings, space, planning, currency, book }),
    [accounts, allTxs, allRecurrings, space, planning, currency, book],
  );
  const [hiddenInfoOpen, setHiddenInfoOpen] = useState(false);

  const bandFailure = useWriteFailure('home-band');
  const marksIncluded = !bandEditable(bandMode) && (accounts ?? []).some((a) => !bandIncludes(bandMode, a, space));
  // #142: only Picked accounts takes toggles
  const toggleBandAccount = async (accountId: string) => {
    if (!canEdit || !bandEditable(bandMode)) return;
    await flipSpaceTick(repo, spaceId, BAND_ACCOUNTS_SET, accountId);
  };

  // no account to spend from yet: a dash beats a wrong number
  // #349: renders through the display lens; the raw fmtCents pinned it to the ledger currency
  const bandMissing = bandMode === 'spendable' ? (forecast?.missing.length ?? 0) : bandTotal.missing.length;
  const bandLabel = bandLabelOf({
    spendable: bandMode === 'spendable',
    forecast,
    total: bandTotal,
    hidden: hideSensitive,
    lens: (cents) => fmt(cents, currency),
    plain: (cents) => fmtCents(cents, bandCurrency, lang),
  });

  const blockRenderers: Record<HomeBlockId, () => React.ReactNode> = {
    review: renderReviewBlock,
    receipts: renderReceiptsBlock,
    cashflow: renderCashflowBlock,
    overview: renderOverviewBlock,
    shortcuts: renderShortcutsBlock,
    transactions: renderTransactionsBlock,
    explore: () => renderExploreList(teaserOf, (to) => void navigate({ to }), t),
    budgets: renderBudgetsBlock,
    planning: renderPlanningBlock,
    upcoming: renderUpcomingBlock,
    recurring: renderRecurringBlock,
    goals: renderGoalsBlock,
    debts: renderDebtsBlock,
    events: renderEventsBlock,
    splits: renderSplitsBlock,
    insights: renderInsightsBlock,
    trends: renderTrendsBlock,
  };
  const layout = resolveHomeBlocks(space);
  const visibleBlocks = layout.filter((entry) => !entry.hidden);

  const teaserOf = buildTeaserMap({
    hasBudgets,
    identityKind: identity?.kind,
    topSplit,
    eventsLoaded: !!events,
    featuredEvent,
    goalsLoaded: !!goals,
    topGoalsCount: topGoals.length,
    debtsLoaded: !!debtStatuses,
    activeDebtsCount: activeDebts.length,
  });

  const { rendered: renderedBlocks, twoColumns } = resolveRenderedBlocks(visibleBlocks, blockRenderers, allTxs !== undefined);

  return (
    <div className={`${homeFadeClass()} relative flex h-full flex-col`} data-testid="screen-home">
      {/* ≤3 trailing actions (redesign §2H) */}
      <AppBar
        large
        title={t('tab.home')}
        trailing={
          <>
            <SyncIndicator />
            <QuickSyncButton />
            <NotificationsBell />
            <HelpButton tourId="home" />
            <SpaceSwitcher />
          </>
        }
      />
      <button
        data-testid="home-fab"
        aria-label={t('home.quickAdd')}
        onClick={() => setQuickOpen(true)}
        className="m-tap absolute right-4 bottom-4 z-30 flex h-14 w-14 items-center justify-center rounded-full border-none bg-brand text-on-brand shadow-[0_4px_16px_rgba(0,0,0,0.25)]"
      >
        <Icon name="plus" size={26} />
      </button>
      <Sheet open={quickOpen} onOpenChange={setQuickOpen} title={t('home.quickAdd')} size="form">
        <div className="flex flex-col pt-1" data-testid="home-quick-sheet">
          {(
            [
              ['tx', 'receipt-text-plus-outline', () => void navigate({ to: '/transactions/new' })],
              ['import', 'file-upload-outline', () => setQuickImportOpen(true)],
              ...(ownReceipts ? ([['receipt', 'camera-plus-outline', () => setQuickReceiptOpen(true)]] as const) : []),
              ['category', 'shape-plus-outline', () => {
                setCategoriesCreateIntent();
                void navigate({ to: '/categories' });
              }],
              ['account', 'bank-plus', () => {
                setSpaceAddAccountIntent();
                void navigate({ to: '/spaces/$spaceId/accounts', params: { spaceId } });
              }],
              ['friend', 'account-plus-outline', () => {
                setFriendsAddIntent();
                void navigate({ to: '/friends' });
              }],
              ['space', 'home-plus-outline', () => {
                setSpacesCreateIntent();
                void navigate({ to: '/spaces' });
              }],
            ] as const
          ).map(([id, icon, go]) => (
            <button
              key={id}
              data-testid={`home-quick-${id}`}
              onClick={() => {
                setQuickOpen(false);
                go();
              }}
              className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-1 py-3.5 text-left text-[15px] text-ink last:border-0"
            >
              <Icon name={icon} size={20} color="var(--m-accent-deep)" />
              {t(`home.quick.${id}`)}
            </button>
          ))}
        </div>
      </Sheet>
      {/* sheets are siblings (#241 rule) */}
      <StatementImportFlow open={quickImportOpen} onOpenChange={setQuickImportOpen} />
      <ReceiptQuickAdd open={quickReceiptOpen} onOpenChange={setQuickReceiptOpen} />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {/* desktop two columns, mobile DOM order balance → nudges → blocks; sparse homes keep one centered column (#155, #313) */}
        <div
          data-testid="home-columns"
          data-columns={twoColumns ? '2' : '1'}
          className={twoColumns ? COLUMNS_LG : SINGLE_COLUMN_LG}
        >
          {/* the fold-out sits beside the header button: nested buttons are invalid HTML */}
          <div className={`min-w-0 ${twoColumns ? ITEM_LG : ''}`}>
            <div className="w-full rounded-card bg-brand px-5 py-4 text-on-brand">
              <div className="relative">
                <button
                  data-testid="home-balance-band"
                  onClick={() => setAccountsOpen((v) => !v)}
                  className="m-tap w-full border-none bg-transparent p-0 text-left text-on-brand"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-xs font-medium tracking-wider uppercase opacity-85" data-testid="band-mode-label">
                      {t(`home.band.${bandMode}`)}
                    </span>
                    <Icon name={accountsOpen ? 'chevron-up' : 'chevron-down'} size={16} color="currentColor" />
                  </div>
                  <div className="m-num mt-0.5 text-[28px]" data-testid="home-total-balance">
                    {accounts ? bandLabel : '—'}
                  </div>
                  <NotCountedNote count={bandMissing} testId="home-band-not-counted" onBrand />
                </button>
                {/* #530: beside the band's button, never inside it */}
                {hideSensitive && (
                  <button
                    type="button"
                    data-testid="home-band-hidden-info"
                    aria-label={t('privacy.infoTitle')}
                    onClick={() => setHiddenInfoOpen(true)}
                    className="m-tap absolute right-0 bottom-1 flex h-8 w-8 items-center justify-center rounded-full border-none bg-transparent p-0 text-on-brand opacity-80"
                  >
                    <Icon name="information-outline" size={18} color="currentColor" />
                  </button>
                )}
              </div>
              {accountsOpen && (
                <>
                  <div className="mt-2.5 flex flex-wrap gap-1.5" data-testid="band-mode-row" inert={canEdit ? undefined : true}>
                    {BAND_MODES.map((m) => (
                      <button
                        key={m}
                        data-testid={`band-mode-${m}`}
                        onClick={() => void bandFailure.run(() => repo.upsert('space', spaceId, spaceId, { balanceBandMode: m }))}
                        className={`m-tap rounded-full border px-3 py-1 text-[11px] font-semibold ${
                          bandMode === m ? 'border-on-brand bg-on-brand/20 text-on-brand' : 'border-on-brand/30 bg-transparent text-on-brand/70'
                        }`}
                      >
                        {t(`home.band.${m}`)}
                      </button>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-col gap-1" data-testid="home-balance-accounts">
                    {(accounts ?? []).map((a) => {
                      const included = bandIncludes(bandMode, a, space);
                      const picking = canEdit && bandEditable(bandMode);
                      // #856: the row is its box's label, so a finger meets the whole row and never the 16 px box alone
                      const Row = picking && bandEligible(bandMode, a) ? 'label' : 'div';
                      return (
                        <Row
                          key={a.id}
                          data-testid={`band-row-${a.id}`}
                          data-included={included ? '1' : '0'}
                          className={`flex items-center gap-2 text-[13px] ${picking ? 'min-h-11' : ''}`}
                        >
                          {/* #541: the accounts the figure sums wear a check where the rows carry no box of their own */}
                          {marksIncluded && (
                            <span className="inline-flex w-4 shrink-0" data-testid={`band-mark-${a.id}`}>
                              {included && <Icon name="check" size={16} color="currentColor" />}
                            </span>
                          )}
                          {Row === 'label' && (
                            <input
                              data-testid={`band-acct-${a.id}`}
                              type="checkbox"
                              checked={included}
                              onChange={() => void bandFailure.run(() => toggleBandAccount(a.id))}
                              className="h-4 w-4 shrink-0 accent-[var(--m-bg)]"
                            />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{a.name}</span>
                            {a.entriesCents !== undefined && a.bankBalanceCents !== undefined && (
                              <span className="block truncate text-[11px] opacity-80" data-testid={`band-entries-${a.id}`}>
                                {t('acct.balanceParts', { bank: fmtSensitive(a.bankBalanceCents, a.currency), entries: fmtSensitive(a.entriesCents, a.currency) })}
                              </span>
                            )}
                          </span>
                          <span className="m-num">{fmtSensitive(a.balanceCents, a.currency)}</span>
                        </Row>
                      );
                    })}
                  </div>
                  <button
                    data-testid="band-display-toggle"
                    onClick={() => setLensOpen(true)}
                    className="m-tap mt-2.5 flex w-full items-center gap-2 border-none bg-transparent p-0 text-left text-[12px] opacity-80"
                  >
                    <Icon name="cash-multiple" size={14} color="currentColor" />
                    <span className="flex-1">{t('profile.displayCurrency')}</span>
                    <span className="font-mono font-semibold">{displayCurrency ?? t('profile.displayCurrencyAsRecorded')}</span>
                  </button>
                  {lensSave && (
                    <p data-testid="band-display-save" className="mt-1 text-[11px] opacity-80">
                      {t(LENS_SAVE_KEYS[lensSave])}
                    </p>
                  )}
                </>
              )}
            </div>
            <WriteFailedNote show={bandFailure.failed} testId="home-band-failed" className="mt-1" />
          </div>

          <div className={`min-w-0 ${twoColumns ? NUDGES_LG : ''}`}>
            <UpdateCard />
            <InstallHint />
          </div>
          {renderedBlocks.map((entry) => (
            <div key={entry.id} data-home-block={entry.id} className={twoColumns ? ITEM_LG : undefined}>
              <div className={twoColumns ? blockClassLg(entry.id) : undefined}>{entry.node}</div>
            </div>
          ))}
        </div>

        {/* #313: the door joins the centered column on sparse desktops */}
        {/* #505: Home's blocks are the space's layout — a reader keeps the one its members chose */}
        {canEdit && (
          <button
            data-testid="home-customize"
            onClick={() => void navigate({ to: '/home/customize' })}
            className={'m-tap mt-5 flex w-full items-center justify-center gap-2 rounded-card border border-dashed border-line bg-transparent py-3 text-[13px] font-medium text-ink-3' + (twoColumns ? '' : ' ' + SINGLE_COLUMN_LG)}
          >
            <Icon name="tune-variant" size={16} />
            {t('home.customize')}
          </button>
        )}
      </div>

      <Sheet open={lensOpen} onOpenChange={setLensOpen} title={t('profile.displayCurrency')} size="form" dragHandle>
        <p className="pb-2 text-[12px] leading-relaxed text-ink-3">{t('profile.displayCurrencyInfo')}</p>
        <div className="flex flex-col pt-1">
          <button
            data-testid="band-lens-off"
            onClick={() => {
              pickLens(null);
            }}
            className="m-tap flex items-center gap-3 border-b border-line-2 border-none bg-transparent px-1 py-3 text-left text-[14px] text-ink"
          >
            <span className="flex-1">{t('profile.displayCurrencyAsRecorded')}</span>
            {!displayCurrency && <Icon name="check" size={15} color="var(--m-accent)" />}
          </button>
          {CURRENCIES.map((c) => (
            <button
              key={c}
              data-testid={`band-lens-${c}`}
              onClick={() => {
                pickLens(c);
              }}
              className="m-tap flex items-center gap-3 border-none bg-transparent px-1 py-3 text-left text-[14px] text-ink"
            >
              <span className="flex-1 font-mono">{c}</span>
              {displayCurrency === c && <Icon name="check" size={15} color="var(--m-accent)" />}
            </button>
          ))}
        </div>
      </Sheet>

      <HiddenFiguresSheet open={hiddenInfoOpen} onOpenChange={setHiddenInfoOpen} />
    </div>
  );

  function renderOverviewBlock() {
    // #530: what comes in and what is put aside are private figures
    const tileMoney = (kind: OverviewKind, cents: number) => (SENSITIVE_KINDS.has(kind) ? fmtSensitive : fmt)(cents, currency);
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('overview.thisPeriod')}</span>
          <span className="flex items-baseline gap-2">
            <span className="text-[10px] font-medium normal-case text-ink-3" data-testid="home-period-range">
              {fmtShort(period.start)} – {fmtShort(period.end)}
            </span>
            <button
              data-testid="home-periods-all"
              onClick={() => void navigate({ to: '/periods' })}
              className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
            >
              {t('action.seeAll')}
            </button>
          </span>
        </div>
        <div className="grid grid-cols-2 overflow-hidden rounded-card border border-line bg-surface">
          {OVERVIEW_KINDS.map((kind, i) => (
            <button
              key={kind}
              data-testid={`home-overview-${kind}`}
              onClick={() => void navigate({ to: '/overview/$kind', params: { kind } })}
              className={`m-tap flex items-center gap-2.5 border-none bg-transparent px-4 py-3 text-left ${
                i % 2 === 1 ? 'border-l border-l-line-2' : ''
              } ${i > 1 ? 'border-t border-t-line-2' : ''} ${tileCorners(i, OVERVIEW_KINDS.length)}`}
            >
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                style={{ background: `color-mix(in srgb, ${TILE_META[kind].color} 14%, transparent)`, color: TILE_META[kind].color }}
              >
                <Icon name={TILE_META[kind].icon} size={15} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[10px] font-medium text-ink-3">{t(`overview.${kind}`)}</span>
                <span className={`m-num flex items-center gap-1 text-[13px] font-semibold ${tileValueClass(kind, summary[TILE_META[kind].field])}`}>
                  <span className="min-w-0 truncate">{markEstimated(tileMoney(kind, summary[TILE_META[kind].field]), summary.estimated.includes(kind))}</span>
                  {/* #455: a reached goal was spent this period — marked, never counted against the saving */}
                  {kind === 'saving' && cashedOutCents > 0 && (
                    <span
                      className="inline-flex shrink-0"
                      data-testid="home-overview-cashout"
                      title={t('overview.cashOutsTile', { amount: tileMoney(kind, cashedOutCents) })}
                      aria-label={t('overview.cashOutsTile', { amount: tileMoney(kind, cashedOutCents) })}
                    >
                      <Icon name="flag-checkered" size={13} color="var(--m-accent-deep)" />
                    </span>
                  )}
                </span>
              </span>
            </button>
          ))}
        </div>
        <NotCountedNote count={summary.missing.length} testId="home-overview-not-counted" className={UNDER_CARD_NOTE} />
      </>
    );
  }

  function renderShortcutsBlock() {
    return shortcuts.length > 0 ? <NavShortcutsBlock ids={shortcuts} /> : null;
  }

  function renderCashflowBlock() {
    if (!forecast) return null; // no account money is spent from — never guess
    const empty = forecast.accounts.length === 0;
    const color = safeToSpendColor(forecast, hideSensitive, currency);
    return (
      <>
        <div className="m-cap mt-5 mb-1 px-1">{t('cashflow.title')}</div>
        <button
          data-testid="home-cashflow"
          onClick={() => void navigate({ to: '/safe-to-spend' })}
          className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
        >
          <Tile icon="calendar-arrow-right" bg={`color-mix(in srgb, ${color} 14%, transparent)`} color={color} />
          {empty ? (
            <span className="min-w-0 flex-1 text-[13px] font-medium text-ink" data-testid="home-cashflow-pick">
              {t('cashflow.accountsPick')}
            </span>
          ) : (
            <span className="min-w-0 flex-1">
              <span className="m-num block text-[15px] font-semibold" style={{ color }} data-testid="home-cashflow-amount">
                {markEstimated(fmtSensitive(forecast.cents, currency), forecast.estimated)}
              </span>
              <span className="block text-[11px] text-ink-3">
                {t('cashflow.untilEnd', {
                  date: parseLocalDate(forecast.period.end).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short' }),
                  perDay: fmtSensitive(forecast.perDayCents, currency),
                })}
              </span>
            </span>
          )}
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
        <NotCountedNote count={forecast.missing.length} testId="home-cashflow-not-counted" className={UNDER_CARD_NOTE} />
      </>
    );
  }

  function renderReceiptsBlock() {
    if (receiptsToCheck === 0) return null;
    return (
      <button
        data-testid="home-receipts-banner"
        onClick={() => void navigate({ to: '/receipts' })}
        className="m-tap mt-5 flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3.5 text-left"
      >
        <Tile icon="receipt-text-outline" bg="var(--m-accent-soft)" color="var(--m-accent-deep)" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">{t('receipts.toCheckTitle')}</span>
          <span className="block text-[12px] text-ink-3">{t(receiptsToCheck === 1 ? 'home.receiptsSubOne' : 'home.receiptsSub', { n: receiptsToCheck })}</span>
        </span>
        <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-accent px-2 text-[12px] font-bold text-on-brand">
          {receiptsToCheck}
        </span>
        <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
      </button>
    );
  }

  function renderReviewBlock() {
    if ((reviewCount ?? 0) === 0) return null;
    return (
      <button
        data-testid="home-review-banner"
        onClick={() => void navigate({ to: '/review' })}
        className="m-tap mt-5 flex w-full items-center gap-3 rounded-card border border-warning bg-warning-soft px-4 py-3.5 text-left"
      >
        <Tile icon="progress-check" bg="var(--m-surface)" color="var(--m-warning)" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">{t('review.title')}</span>
          <span className="block text-[12px] text-ink-3">{t(reviewCount === 1 ? 'home.reviewSubOne' : 'home.reviewSub', { n: reviewCount ?? 0 })}</span>
        </span>
        <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-warning px-2 text-[12px] font-bold text-on-brand">
          {reviewCount}
        </span>
        <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
      </button>
    );
  }

  function renderBudgetsBlock() {
    if (!hasBudgets) return null;
    if (urgentBudgets.length === 0) return null;
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('budgets.title')}</span>
          <button
            data-testid="home-budgets-all"
            onClick={() => void navigate({ to: '/budgets' })}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('action.seeAll')}
          </button>
        </div>
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="home-budgets">
          {urgentBudgets.map((status) => {
            const color = budgetColor(status.ratio);
            const over = status.ratio > 1;
            return (
              <button
                key={status.budget.id}
                data-testid={`home-budget-${status.budget.id}`}
                onClick={() => void navigate({ to: '/budgets/$budgetId', params: { budgetId: status.budget.id } })}
                className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-4 py-2.5 text-left last:border-0"
              >
                <Icon name={status.budget.icon ?? 'wallet-outline'} size={17} color={color} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-ink">{status.budget.name}</span>
                    <span className="flex shrink-0 items-baseline gap-1.5">
                      <span className="text-[10px] text-ink-3" data-testid={`home-budget-days-${status.budget.id}`}>
                        {t('budgets.daysLeft', { n: budgetDaysLeft(status.budget, localToday(), budgetOptsFor(space)) })}
                      </span>
                      <span className="m-num text-[12px] font-semibold" style={{ color }}>
                        {t(over ? 'budgets.over' : 'budgets.left', {
                          amount: markEstimated(fmt(Math.abs(status.leftCents), currency), status.estimated),
                        })}
                      </span>
                    </span>
                  </span>
                  <ProgressBar className="mt-1" size="sm" value={ratioPct(status) / 100} color={color} />
                </span>
              </button>
            );
          })}
        </div>
        <NotCountedNote count={new Set(urgentBudgets.flatMap((status) => status.missing)).size} testId="home-budgets-not-counted" className={UNDER_CARD_NOTE} />
      </>
    );
  }

  function renderUpcomingBlock() {
    const today = localToday();
    const dueLabel = (iso: string) => `${fmtShort(iso)} · ${dueInWords(daysUntil(iso, today), t)}`;
    if (upcoming.length === 0 && upcomingDebts.length === 0) return null;
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('recurring.upcoming')}</span>
          {/* #334: the block mixes recurring + loans, so see-all lands on the combined list; hidden when nothing more */}
          {upcomingHasMore && (
            <button
              data-testid="home-seeall-upcoming"
              onClick={() => void navigate({ to: '/upcoming' })}
              className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
            >
              {t('action.seeAll')}
            </button>
          )}
        </div>
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="home-upcoming">
          {upcoming.map(({ rec, nextDue }) => (
            <button
              key={rec.id}
              data-testid={`home-upcoming-${rec.id}`}
              onClick={() => void navigate({ to: '/recurring/$recId', params: { recId: rec.id } })}
              className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-4 py-2.5 text-left last:border-0"
            >
              <RecurringVisual rec={rec} size={16} active={false} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-ink">{rec.name}</span>
                <span className="block truncate text-[11px] text-ink-3">
                  {dueLabel(nextDue)} · {t('home.upcomingRecurring')}
                </span>
              </span>
              {/* #334 r2 (user): unsigned — one sign story for both kinds */}
              <span className="m-num text-[13px] font-semibold text-ink">
                {fmt(upcomingRecAmountCents(rec), recurringCurrency(rec, currency))}
              </span>
            </button>
          ))}
          {upcomingDebts.map(({ loan, nextDue }) => (
            <button
              key={loan.id}
              data-testid={`home-upcoming-debt-${loan.id}`}
              onClick={() => void navigate({ to: '/debts/$debtId', params: { debtId: loan.id } })}
              className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-4 py-2.5 text-left last:border-0"
            >
              <LoanFace loan={loan} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-ink">{loan.name}</span>
                <span className="block truncate text-[11px] text-ink-3">
                  {dueLabel(nextDue)} · {t('home.upcomingLoan')}
                </span>
              </span>
              <span className="m-num text-[13px] font-semibold text-ink">
                {fmt(upcomingLoanAmountCents(loan), loan.currency || currency)}
              </span>
            </button>
          ))}
        </div>
      </>
    );
  }

  /** leads to the recurring manager; Coming up keeps its own see-all */
  function renderRecurringBlock() {
    const today = localToday();
    const rows = (recurrings ?? [])
      .map((rec) => ({ rec, nextDue: nextDueDate(rec, today) }))
      .sort((a, b) => (a.nextDue ?? '9999').localeCompare(b.nextDue ?? '9999') || a.rec.name.localeCompare(b.rec.name))
      .slice(0, 3);
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('screen.recurring')}</span>
          <button
            data-testid="home-recurring-all"
            onClick={() => void navigate({ to: '/recurring' })}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('action.seeAll')}
          </button>
        </div>
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="home-recurring">
          {rows.length === 0 && (
            <button
              data-testid="home-recurring-none"
              onClick={() => void navigate({ to: '/recurring' })}
              className="m-tap flex w-full items-center gap-3 px-4 py-3 text-left text-[13px] text-ink-3"
            >
              <Icon name="autorenew" size={16} color="var(--m-ink-3)" />
              <span className="min-w-0 flex-1">{t('home.recurringNone')}</span>
              <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
            </button>
          )}
          {rows.map(({ rec, nextDue }) => (
            <button
              key={rec.id}
              data-testid={`home-recurring-${rec.id}`}
              onClick={() => void navigate({ to: '/recurring/$recId', params: { recId: rec.id } })}
              className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-4 py-2.5 text-left last:border-0"
            >
              <RecurringVisual rec={rec} size={16} active={false} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-ink">{rec.name}</span>
                <span className="block truncate text-[11px] text-ink-3">
                  {nextDue ? t('home.recurringNext', { date: fmtShort(nextDue) }) : t('recurring.inactive')}
                </span>
              </span>
              <span className="m-num text-[13px] font-semibold text-ink">{fmt(upcomingRecAmountCents(rec), recurringCurrency(rec, currency))}</span>
            </button>
          ))}
        </div>
      </>
    );
  }

  function renderPlanningBlock() {
    // #128: the block appears once the period has a plan — the tab is the door before that
    if (!planning?.plan) return null;
    const left = planning.toAllocateOf(planning.plan);
    const counted = planning.moneyOf(planning.plan);
    const red = planning.attention.length;
    let color = 'var(--m-warning)';
    if (left === 0) color = 'var(--m-accent-deep)';
    else if (left < 0) color = 'var(--m-negative)';
    let line = t('plan.toAllocate');
    if (left === 0) line = t('plan.allGiven');
    else if (left < 0) line = t('plan.overGiven');
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('plan.title')}</span>
          <button
            data-testid="home-seeall-planning"
            onClick={() => void navigate({ to: '/planning' })}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('action.seeAll')}
          </button>
        </div>
        <button
          data-testid="home-planning"
          onClick={() => void navigate({ to: '/planning' })}
          className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
        >
          <AheadCircle count={planning.aheadCount} suggested={planning.aheadSuggested} size={44} testId="home-planning-ahead" />
          <span className="min-w-0 flex-1">
            <span className="m-num block text-[15px] font-semibold" style={{ color }} data-testid="home-planning-left">
              {/* #530: what is left to give is the balance seen through the plan */}
              {markEstimated(fmtSensitive(left, currency), counted.estimated)}
            </span>
            <span className="block text-[11px] text-ink-3">{line}</span>
            <NotCountedNote count={counted.notCounted} testId="home-planning-not-counted" />
          </span>
          {red > 0 && (
            <span className="rounded-full bg-negative-soft px-2 py-0.5 text-[10px] font-semibold text-negative" data-testid="home-planning-red">
              {t('plan.home.red', { n: red })}
            </span>
          )}
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      </>
    );
  }

  function renderSplitsBlock() {
    // an account's feature (demo shows examples): loading and every degraded state renders nothing
    if (topSplit === undefined) return null;
    if (topSplit === null) return null; // Explore carries the door (#121 v2)
    const netLine = () => {
      if (topSplit.net > 0) return t('splits.summaryOwed', { amount: fmt(topSplit.net, topSplit.currency) });
      if (topSplit.net < 0) return t('splits.summaryOwe', { amount: fmt(-topSplit.net, topSplit.currency) });
      return t('splits.summaryEven');
    };
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-center justify-between px-1">
          {t('splits.title')}
          <button
            data-testid="home-splits-all"
            onClick={() => void navigate({ to: '/splits' })}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('home.seeAll')}
          </button>
        </div>
        <button
          data-testid="home-split-top"
          onClick={() => void navigate({ to: '/splits/$splitId', params: { splitId: topSplit.id } })}
          className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3.5 text-left"
        >
          <Tile icon="account-cash-outline" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-semibold text-ink">{topSplit.name}</span>
            <span className="block text-[12px] text-ink-3">{netLine()}</span>
          </span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      </>
    );
  }

  function renderEventsBlock() {
    if (!featuredEvent) return null; // Explore carries the door (#121 v2)
    const today = localToday();
    const netCents = eventTotals(allTxs ?? [], featuredEvent.id, inSpaceAt(lens)).netCents; // #448: cost, or the surplus with a plus
    const eventCounted = eventTally(allTxs ?? [], featuredEvent.id, lens);
    const from = featuredEvent.from;
    const running = !!from && from <= today && (!featuredEvent.to || featuredEvent.to >= today);
    let statusLine = t('events.latest');
    if (running) statusLine = t('events.runningNow');
    else if (from && from > today) statusLine = t('events.upcoming', { date: fmtShort(from) });
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('events.title')}</span>
          <button
            data-testid="home-seeall-events"
            onClick={() => void navigate({ to: '/events' })}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('action.seeAll')}
          </button>
        </div>
        <button
          data-testid={`home-event-${featuredEvent.id}`}
          onClick={() => void navigate({ to: '/events/$eventId', params: { eventId: featuredEvent.id } })}
          className="m-tap w-full overflow-hidden rounded-card border border-line bg-surface p-0 text-left"
        >
          <span className="relative block h-20 w-full" data-testid="home-events">
            <img src={eventPicture(featuredEvent)} alt="" loading="lazy" className="h-full w-full object-cover" style={eventPictureStyle(featuredEvent)} />
            <span className="absolute inset-x-0 bottom-0 flex items-baseline justify-between bg-gradient-to-t from-black/75 from-60% to-transparent px-3 pt-4 pb-1.5">
              <span className="truncate text-[14px] font-semibold text-white">{featuredEvent.name}</span>
              <span className="m-num shrink-0 pl-2 text-[13px] font-semibold text-white">{markEstimated(eventNetText(netCents, currency, fmt), eventCounted.estimated)}</span>
            </span>
          </span>
          <span className="block px-3 py-1.5 text-[11px] text-ink-3">{statusLine}</span>
          <NotCountedNote count={eventCounted.missing.length} testId="home-event-not-counted" className="mx-2 -mt-1 pb-1.5" />
        </button>
      </>
    );
  }

  function renderGoalsBlock() {
    if (topGoals.length === 0) return null; // Explore carries the door (#121 v2)
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('goals.title')}</span>
          <button
            data-testid="home-goals-all"
            onClick={() => void navigate({ to: '/goals' })}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('action.seeAll')}
          </button>
        </div>
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="home-goals">
          {topGoals.map((goal) => {
            const progress = goalProgress(goal);
            return (
              <button
                key={goal.id}
                data-testid={`home-goal-${goal.id}`}
                onClick={() => void navigate({ to: '/goals/$goalId', params: { goalId: goal.id } })}
                className="m-tap flex w-full items-center gap-3 border-b border-line-2 px-4 py-2.5 text-left last:border-0"
              >
                <Icon name={goal.icon ?? 'flag-outline'} size={17} color="var(--m-accent-deep)" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-ink">{goal.name}</span>
                    {/* the goal's page shows its target: a percentage or a filled bar here would give the hidden amount away */}
                    {!hideSensitive && (
                      <span className="m-num shrink-0 text-[12px] font-semibold text-accent-deep">
                        {Math.round(progress * 100)}%
                      </span>
                    )}
                  </span>
                  <ProgressBar className="mt-1" size="sm" value={hideSensitive ? 0 : progress} />
                </span>
              </button>
            );
          })}
        </div>
      </>
    );
  }

  function renderDebtsBlock() {
    if (activeDebts.length === 0) return null; // Explore carries the door (#121 v2)
    const countKey = activeDebts.length === 1 ? 'debts.countOne' : 'debts.count';
    // no see-all (#337): the card is the whole door
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('debts.title')}</span>
        </div>
        <button
          data-testid="home-debts"
          onClick={() => void navigate({ to: '/debts' })}
          className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
        >
          <Tile icon="hand-coin-outline" tone="negative" />
          <span className="min-w-0 flex-1">
            <span className="m-num block text-[15px] font-semibold text-ink" data-testid="home-debts-owed">
              {markEstimated(fmtSensitive(debtTotals.owed.cents, currency), debtTotals.owed.estimated)}
            </span>
            {/* loans in several currencies: each one's own sum beside the total it was converted into */}
            {debtTotals.byCurrency.length > 1 && (
              <span className="m-num block truncate text-[11px] text-ink-3" data-testid="home-debts-by-currency">
                {debtTotals.byCurrency.map((group) => fmtSensitive(group.owedCents, group.currency, { asRecorded: true })).join(' · ')}
              </span>
            )}
            <span className="block text-[11px] text-ink-3">
              {debtTotals.monthly.cents > 0
                ? t('debts.perMonth', { amount: markEstimated(fmt(debtTotals.monthly.cents, currency), debtTotals.monthly.estimated) })
                : t(countKey, { n: activeDebts.length })}
            </span>
            <NotCountedNote count={debtTotals.owed.missing.length} testId="home-debts-not-counted" />
          </span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      </>
    );
  }

  function renderTrendsBlock() {
    const periods6 = periodHistory(space?.periodType ?? 'month', space?.periodDay ?? 1, 6);
    const spend = expenseSeries(allTxs ?? [], periods6, null, inSpaceAt(lens));
    const current = spend.at(-1) ?? 0;
    const average = finishedAverage(spend);
    const coverage = windowTally(allTxs ?? [], periods6[0].start, periods6.at(-1)?.end ?? periods6[0].end, lens);
    const trendMoney = (cents: number) => markEstimated(fmt(cents, currency), coverage.estimated);
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('trends.title')}</span>
        </div>
        <button
          data-testid="home-trends"
          onClick={() => void navigate({ to: '/trends' })}
          className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
        >
          {/* a row of bars without a bar is a blank the width of a chart: nothing spent yet reads like the other empty rows */}
          {spend.some((cents) => cents > 0) ? (
            <>
              <span className="w-24 shrink-0">
                <Bars values={spend} height={36} color="var(--m-accent)" hollowLast decorative />
              </span>
              <span className="min-w-0 flex-1">
                <span className="m-num block text-[15px] font-semibold text-ink">{t('trends.thisPeriod', { amount: trendMoney(current) })}</span>
                <span className="block text-[11px] text-ink-3">{t('trends.avgShort', { amount: trendMoney(average) })}</span>
              </span>
            </>
          ) : (
            <>
              <Icon name="chart-bar" size={16} color="var(--m-ink-4)" />
              <span className="min-w-0 flex-1 text-[13px] text-ink-3" data-testid="home-trends-none">
                {t('trends.noSpend')}
              </span>
            </>
          )}
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
        <NotCountedNote count={coverage.missing.length} testId="home-trends-not-counted" className={UNDER_CARD_NOTE} />
      </>
    );
  }

  function renderInsightsBlock() {
    if (!insights || insights.length === 0) return null;
    const top = insights[0];
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>{t('ins.title')}</span>
          <button
            data-testid="home-seeall-insights"
            onClick={() => void navigate({ to: '/insights' })}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('action.seeAll')}
          </button>
        </div>
        <button
          data-testid="home-insight"
          onClick={() => void navigate({ to: '/insights' })}
          className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
        >
          <Tile icon={top.members[0].icon} tone="warning" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-ink">{insightText.title(top)}</span>
            <span className="block text-[11px] text-ink-3">{t('ins.homeSub', { n: insights.length })}</span>
          </span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      </>
    );
  }

  function renderTransactionsBlock() {
    if (newTxs.length === 0) return null;
    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-baseline justify-between px-1">
          <span>
            {t('home.newTxs')} · {newTxs.length}
          </span>
          <button
            data-testid="home-newtx-all"
            onClick={() => {
              // #148: NEW = first-seen within 24h, not unreviewed: seeing the list must not clear the badges
              presetTxFilters({ newOnly: true });
              void navigate({ to: '/transactions' });
            }}
            className="m-tap border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            {t('action.seeAll')}
          </button>
        </div>
        <div className="divide-y divide-line-2 rounded-card border border-line bg-surface px-3 py-1" data-testid="home-newtxs">
          {newTxs.slice(0, 5).map((tx) => (
            <TxRow
              key={tx.id}
              tx={tx}
              showDate
              onClick={() => {
                // #358: the list behind the detail must match this block (desktop shows both panes; mobile finds it on back)
                presetTxFilters({ newOnly: true });
                void navigate({ to: '/transactions/$txId', params: { txId: tx.id } });
              }}
            />
          ))}
        </div>
      </>
    );
  }
}
