import { useCallback, useEffect } from 'react';
import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  useNavigate,
  useRouter,
} from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import { MasterDetailLayout } from '@/ui/SplitPane';
import { sheetHistory } from '@/ui/sheetHistory';
import { AppLayout } from './AppLayout';
import { numberedHistory } from './entryNumbers';
import { readSessionIdentity } from './session';
import { rememberAfterLogin } from './afterLogin';
import { ScreenPending, lazyScreen, withScreens } from './lazyScreen';
import type { LazyScreen } from './lazyScreen';
import { LoginScreen } from '@/features/auth/LoginScreen';
import { OnboardingScreen } from '@/features/auth/OnboardingScreen';
import { pendingConversion } from '@/features/auth/goOfflineProgress';
import { HomeScreen } from '@/features/home/HomeScreen';
import { UpdateGate } from '@/app/UpdateGate';

// #554: the first paint carries the shell, sign-in, onboarding and Home; other screens are chunks fetched on first
// visit (the service worker precaches them all, so an offline start opens any screen)
const InviteScreen = lazyScreen(() => import('@/features/auth/InviteScreen'), 'InviteScreen');
const HomeCustomizeScreen = lazyScreen(() => import('@/features/home/HomeCustomizeScreen'), 'HomeCustomizeScreen');
const TxDetailCustomizeScreen = lazyScreen(() => import('@/features/transactions/TxDetailCustomizeScreen'), 'TxDetailCustomizeScreen');
const SafeToSpendScreen = lazyScreen(() => import('@/features/home/SafeToSpendScreen'), 'SafeToSpendScreen');
const TransactionsScreen = lazyScreen(() => import('@/features/transactions/TransactionsScreen'), 'TransactionsScreen');
const TxDetailScreen = lazyScreen(() => import('@/features/transactions/TxDetailScreen'), 'TxDetailScreen');
const TxCreateScreen = lazyScreen(() => import('@/features/transactions/TxFormSheet'), 'TxCreateScreen');
const ReimburseLinkScreen = lazyScreen(() => import('@/features/transactions/ReimburseLinkScreen'), 'ReimburseLinkScreen');
const SpacesScreen = lazyScreen(() => import('@/features/spaces/SpacesScreen'), 'SpacesScreen');
const SpaceSettingsScreen = lazyScreen(() => import('@/features/spaces/SpaceSettingsScreen'), 'SpaceSettingsScreen');
const PeriodSettingsScreen = lazyScreen(() => import('@/features/spaces/PeriodSettingsScreen'), 'PeriodSettingsScreen');
const NavigationSettingsScreen = lazyScreen(() => import('@/features/navigation/NavigationSettingsScreen'), 'NavigationSettingsScreen');
const SpaceAccountsScreen = lazyScreen(() => import('@/features/spaces/SpaceAccountsScreen'), 'SpaceAccountsScreen');
const SpaceMembersScreen = lazyScreen(() => import('@/features/spaces/SpaceMembersScreen'), 'SpaceMembersScreen');
const SettingsScreen = lazyScreen(() => import('@/features/settings/SettingsScreen'), 'SettingsScreen');
const GlobalSettingsScreen = lazyScreen(() => import('@/features/settings/GlobalSettingsScreen'), 'GlobalSettingsScreen');
const SyncScreen = lazyScreen(() => import('@/features/settings/SyncScreen'), 'SyncScreen');
const GoOfflineScreen = lazyScreen(() => import('@/features/auth/GoOfflineScreen'), 'GoOfflineScreen');
const ReviewScreen = lazyScreen(() => import('@/features/review/ReviewScreen'), 'ReviewScreen');
const AccountsScreen = lazyScreen(() => import('@/features/accounts/AccountsScreen'), 'AccountsScreen');
const ManageCategoriesScreen = lazyScreen(() => import('@/features/categories/ManageCategoriesScreen'), 'ManageCategoriesScreen');
const FriendsScreen = lazyScreen(() => import('@/features/friends/FriendsScreen'), 'FriendsScreen');
const SplitsScreen = lazyScreen(() => import('@/features/splits/SplitsScreen'), 'SplitsScreen');
const SplitDetailScreen = lazyScreen(() => import('@/features/splits/SplitDetailScreen'), 'SplitDetailScreen');
const SplitJoinScreen = lazyScreen(() => import('@/features/splits/SplitJoinScreen'), 'SplitJoinScreen');
const OverviewScreen = lazyScreen(() => import('@/features/overview/OverviewScreen'), 'OverviewScreen');
const CategoryDrillScreen = lazyScreen(() => import('@/features/overview/CategoryDrillScreen'), 'CategoryDrillScreen');
const BudgetsScreen = lazyScreen(() => import('@/features/budgets/BudgetsScreen'), 'BudgetsScreen');
const BudgetFormScreen = lazyScreen(() => import('@/features/budgets/BudgetFormScreen'), 'BudgetFormScreen');
const BudgetDetailScreen = lazyScreen(() => import('@/features/budgets/BudgetDetailScreen'), 'BudgetDetailScreen');
const EventsScreen = lazyScreen(() => import('@/features/events/EventsScreen'), 'EventsScreen');
const EventDetailScreen = lazyScreen(() => import('@/features/events/EventDetailScreen'), 'EventDetailScreen');
const EventAttachScreen = lazyScreen(() => import('@/features/events/EventAttachScreen'), 'EventAttachScreen');
const EventAddScreen = lazyScreen(() => import('@/features/events/EventAttachScreen'), 'EventAddScreen');
const EventPaymentScreen = lazyScreen(() => import('@/features/events/EventPaymentScreen'), 'EventPaymentScreen');
const GoalsScreen = lazyScreen(() => import('@/features/goals/GoalsScreen'), 'GoalsScreen');
const GoalDetailScreen = lazyScreen(() => import('@/features/goals/GoalDetailScreen'), 'GoalDetailScreen');
const GoalCashOutScreen = lazyScreen(() => import('@/features/goals/GoalCashOutScreen'), 'GoalCashOutScreen');
const DebtsScreen = lazyScreen(() => import('@/features/debts/DebtsScreen'), 'DebtsScreen');
const DebtDetailScreen = lazyScreen(() => import('@/features/debts/DebtDetailScreen'), 'DebtDetailScreen');
const DebtPlanScreen = lazyScreen(() => import('@/features/debts/DebtPlanScreen'), 'DebtPlanScreen');
const PlanningScreen = lazyScreen(() => import('@/features/planning/PlanningScreen'), 'PlanningScreen');
const HelpIndexScreen = lazyScreen(() => import('@/features/help/HelpIndexScreen'), 'HelpIndexScreen');
const ConnectionsScreen = lazyScreen(() => import('@/features/connectors/ConnectionsScreen'), 'ConnectionsScreen');
const AgentsScreen = lazyScreen(() => import('@/features/connectors/AgentsScreen'), 'AgentsScreen');
const ReceiptsScreen = lazyScreen(() => import('@/features/shopping/ReceiptsScreen'), 'ReceiptsScreen');
const ReceiptScreen = lazyScreen(() => import('@/features/shopping/ReceiptScreen'), 'ReceiptScreen');
const ReceiptScanScreen = lazyScreen(() => import('@/features/shopping/ReceiptScanScreen'), 'ReceiptScanScreen');
const ConnectionReceiptsScreen = lazyScreen(() => import('@/features/connectors/ConnectionReceiptsScreen'), 'ConnectionReceiptsScreen');
const PortfolioScreen = lazyScreen(() => import('@/features/portfolio/PortfolioScreen'), 'PortfolioScreen');
const HoldingDetailScreen = lazyScreen(() => import('@/features/portfolio/HoldingDetailScreen'), 'HoldingDetailScreen');
const InsightsScreen = lazyScreen(() => import('@/features/insights/InsightsScreen'), 'InsightsScreen');
const TrendsScreen = lazyScreen(() => import('@/features/trends/TrendsScreen'), 'TrendsScreen');
const ProfileScreen = lazyScreen(() => import('@/features/profile/ProfileScreen'), 'ProfileScreen');
const DevicesScreen = lazyScreen(() => import('@/features/profile/DevicesScreen'), 'DevicesScreen');
const UpcomingScreen = lazyScreen(() => import('@/features/home/UpcomingScreen'), 'UpcomingScreen');
const PeriodsScreen = lazyScreen(() => import('@/features/overview/PeriodsScreen'), 'PeriodsScreen');
const RecurringScreen = lazyScreen(() => import('@/features/recurring/RecurringScreen'), 'RecurringScreen');
const RecurringDetailScreen = lazyScreen(() => import('@/features/recurring/RecurringDetailScreen'), 'RecurringDetailScreen');
const RecurringSuggestionsScreen = lazyScreen(() => import('@/features/recurring/RecurringSuggestionsScreen'), 'RecurringSuggestionsScreen');

/** a list route: the list stays mounted while a detail child slides in beside it at lg (§4.2) */
const masterDetail = (List: LazyScreen) => withScreens(() => <MasterDetailLayout list={<List />} />, List);

/** every route, with the forced update above it all: a server that no longer speaks this build gates even a device stuck on its first sync */
function RootShell() {
  const router = useRouter();
  // a reload on a sheet's own history entry steps below it, also on a page that shows no sheet. From the first render
  // on, not from the router's making: a router nobody listens to yet loads what is navigated to by itself
  useEffect(() => {
    sheetHistory(router.history);
  }, [router]);
  return (
    <>
      <Outlet />
      <UpdateGate />
    </>
  );
}
const rootRoute = createRootRoute({ component: RootShell });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: () => {
    if (readSessionIdentity()) throw redirect({ to: '/home' });
  },
  component: LoginScreen,
});

/** the invitation query as mailed: the search parser reads an all-digit value as a number */
function searchText(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value ? value : undefined;
}
// public invite link (Logto magic link): the invitee has no account, so it sits outside the app layout; no signed-in
// redirect, accepting is a fresh sign-in whoever is signed in
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite',
  component: InviteScreen,
  validateSearch: (search: Record<string, unknown>): { token?: string; email?: string; refused?: string } => ({
    token: searchText(search.token),
    email: searchText(search.email),
    refused: searchText(search.refused),
  }),
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: ({ location }) => {
    const identity = readSessionIdentity();
    // an interrupted conversion to an offline profile is finished before anything else opens
    if (pendingConversion(identity) && location.pathname !== '/settings/go-offline') throw redirect({ to: '/settings/go-offline' });
    if (identity) return;
    rememberAfterLogin(location.pathname);
    throw redirect({ to: '/login' });
  },
  component: AppLayout,
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/home' });
  },
});

const homeRoute = createRoute({ getParentRoute: () => appRoute, path: '/home', component: HomeScreen });
// customize flows are full screens: dragging on a bottom sheet felt awkward and its transform sent the drag ghost adrift
const homeCustomizeRoute = createRoute({ getParentRoute: () => appRoute, path: '/home/customize', component: HomeCustomizeScreen });
const txCustomizeRoute = createRoute({ getParentRoute: () => appRoute, path: '/tx-customize', component: TxDetailCustomizeScreen });
// #334: Home's coming-up see-all is a plain child route, so browser back returns to Home
const upcomingRoute = createRoute({ getParentRoute: () => appRoute, path: '/upcoming', component: UpcomingScreen });
const safeToSpendRoute = createRoute({ getParentRoute: () => appRoute, path: '/safe-to-spend', component: SafeToSpendScreen });
const periodsRoute = createRoute({ getParentRoute: () => appRoute, path: '/periods', component: PeriodsScreen });
const transactionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/transactions',
  component: masterDetail(TransactionsScreen),
});
const txDetailRoute = createRoute({
  getParentRoute: () => transactionsRoute,
  path: '$txId',
  component: TxDetailScreen,
  // #126: ?part=<partId> shows one part of a split as its own transaction page
  validateSearch: (search: Record<string, unknown>): { part?: string } =>
    typeof search.part === 'string' && search.part.length > 0 ? { part: search.part } : {},
});
// #348: manual create is a static child, outranking $txId and owning the detail pane on desktop
// ?counter=&title= stages a payment onto a counterparty
const txCreateRoute = createRoute({
  getParentRoute: () => transactionsRoute,
  path: 'new',
  component: TxCreateScreen,
  validateSearch: (search: Record<string, unknown>): { counter?: string; title?: string; link?: string } => ({
    ...(typeof search.counter === 'string' && search.counter.length > 0 ? { counter: search.counter } : {}),
    ...(typeof search.title === 'string' && search.title.length > 0 ? { title: search.title } : {}),
    // #348: ?link=1 keeps the reimbursement picker open over the form being typed
    ...(String(search.link) === '1' ? { link: '1' } : {}),
  }),
});
// full-screen counterpart picker, sibling of the detail: owns the detail pane on desktop, the viewport on mobile
const reimburseLinkRoute = createRoute({
  getParentRoute: () => transactionsRoute,
  path: '$txId/link-reimb',
  component: ReimburseLinkScreen,
  validateSearch: (search: Record<string, unknown>): { part?: string; walk?: string } => ({
    // #126: a link opened from a part page targets that part
    ...(typeof search.part === 'string' && search.part.length > 0 ? { part: search.part } : {}),
    // #814: a run over the matching rows; its list is not in the address, so a reload shows the plain screen
    ...(String(search.walk) === '1' ? { walk: '1' } : {}),
  }),
});
const recurringRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/recurring',
  component: masterDetail(RecurringScreen),
});
// static beats the $recId param in TanStack's ranking — order here is cosmetic
const recurringSuggestionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/recurring/suggestions',
  component: RecurringSuggestionsScreen,
});
const recurringDetailRoute = createRoute({
  getParentRoute: () => recurringRoute,
  path: '$recId',
  component: RecurringDetailScreen,
});
// #168: a tx opened from recurring mounts under it: at lg the list stays the master pane, on mobile back lands on
// /recurring; deeper detours (parts, peers, link-reimb) go to the canonical /transactions tree
const recurringTxRoute = createRoute({
  getParentRoute: () => recurringRoute,
  path: 'tx/$txId',
  component: withScreens(() => <TxDetailScreen backTo="/recurring" />, TxDetailScreen),
  validateSearch: (search: Record<string, unknown>): { part?: string } =>
    typeof search.part === 'string' && search.part.length > 0 ? { part: search.part } : {},
});
const spacesRoute = createRoute({ getParentRoute: () => appRoute, path: '/spaces', component: SpacesScreen });
const spaceSettingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spaces/$spaceId',
  component: SpaceSettingsScreen,
});
const spacePeriodRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spaces/$spaceId/period',
  component: PeriodSettingsScreen,
});
const spaceMembersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spaces/$spaceId/members',
  component: SpaceMembersScreen,
});
const spaceAccountsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spaces/$spaceId/accounts',
  component: SpaceAccountsScreen,
});
const spaceNavigationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spaces/$spaceId/navigation',
  component: NavigationSettingsScreen,
});
const settingsRoute =createRoute({ getParentRoute: () => appRoute, path: '/settings', component: SettingsScreen });
const settingsGlobalRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings/global',
  component: GlobalSettingsScreen,
});
const settingsSyncRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings/sync',
  component: SyncScreen,
});
const goOfflineRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings/go-offline',
  component: GoOfflineScreen,
});
const reviewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/review',
  component: ReviewScreen,
  // #132: a new-transactions notification opens the ANNOUNCED space; the id rides the hash query so cold starts carry it
  validateSearch: (search: Record<string, unknown>): { space?: string; reimb?: string; part?: string } => ({
    ...(typeof search.space === 'string' && search.space.length > 0 ? { space: search.space } : {}),
    // the reimbursement picker over the card is a history entry of its own: back returns to the card as it was
    ...(String(search.reimb) === '1' ? { reimb: '1' } : {}),
    // #814: the run over similar rows after a Confirm that linked its card; one entry, so back leaves the run
    ...(search.reimb === 'walk' ? { reimb: 'walk' } : {}),
    ...(typeof search.part === 'string' && search.part.length > 0 ? { part: search.part } : {}),
  }),
});
/** #527/#528: the hubs' deep links — a party to connect (as a connection to sign in again), a connection or a no-longer-fetched account to bring into view;
 *  q8: an account someone holds none of, to reconnect with their own sign-in once they read what that brings (a step of its own: back leaves it) */
const hubSearch = (search: Record<string, unknown>): { connect?: string; reconnect?: string; connection?: string; uncovered?: string; join?: string } => {
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const connect = text(search.connect);
  const out = {
    connect,
    reconnect: connect ? text(search.reconnect) : undefined,
    connection: text(search.connection),
    uncovered: text(search.uncovered),
    join: text(search.join),
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined));
};
// "Merge into…": each step of the flow is a history entry, so back walks it step by step
const accountsSearch = (search: Record<string, unknown>) => {
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const flow = {
    merge: text(search.merge),
    with: text(search.with),
    diff: text(search.diff),
    offer: text(search.offer),
    merged: text(search.merged),
    same: text(search.same),
    sameAs: text(search.sameAs),
    unfinished: text(search.unfinished),
  };
  return { ...hubSearch(search), ...Object.fromEntries(Object.entries(flow).filter(([, value]) => value !== undefined)) };
};
const accountsRoute = createRoute({ getParentRoute: () => appRoute, path: '/accounts', component: AccountsScreen, validateSearch: accountsSearch });
const categoriesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/categories',
  component: ManageCategoriesScreen,
});
const friendsRoute = createRoute({ getParentRoute: () => appRoute, path: '/friends', component: FriendsScreen });
const splitsRoute = createRoute({ getParentRoute: () => appRoute, path: '/splits', component: SplitsScreen });
const splitJoinRoute = createRoute({ getParentRoute: () => appRoute, path: '/splits/join/$token', component: SplitJoinScreen });
const splitDetailRoute = createRoute({ getParentRoute: () => appRoute, path: '/splits/$splitId', component: SplitDetailScreen });
const onboardingRoute = createRoute({ getParentRoute: () => appRoute, path: '/onboarding', component: OnboardingScreen });
const profileRoute = createRoute({ getParentRoute: () => appRoute, path: '/profile', component: ProfileScreen });
// ?select=true is the bulk-select mode, ?afresh=true the fresh-start sheet: history entries, so back leaves them like their Cancel
const devicesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/devices',
  component: DevicesScreen,
  validateSearch: (search: Record<string, unknown>): { select?: boolean; afresh?: boolean } => ({
    ...(search.select === true || search.select === 'true' ? { select: true } : {}),
    ...(search.afresh === true || search.afresh === 'true' ? { afresh: true } : {}),
  }),
});
const overviewRoute = createRoute({ getParentRoute: () => appRoute, path: '/overview/$kind', component: OverviewScreen });
const budgetsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/budgets',
  component: masterDetail(BudgetsScreen),
});
// static 'new' outranks the $budgetId param in TanStack's ranking
const budgetNewRoute = createRoute({ getParentRoute: () => appRoute, path: '/budgets/new', component: BudgetFormScreen });
const budgetDetailRoute = createRoute({ getParentRoute: () => budgetsRoute, path: '$budgetId', component: BudgetDetailScreen });
const budgetEditRoute = createRoute({ getParentRoute: () => appRoute, path: '/budgets/$budgetId/edit', component: BudgetFormScreen });
const eventsRoute = createRoute({ getParentRoute: () => appRoute, path: '/events', component: EventsScreen });
const eventDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/events/$eventId',
  component: EventDetailScreen,
  // the share sheet is a step of its own, so Back closes it
  validateSearch: (search: Record<string, unknown>): { share?: string } => (searchText(search.share) ? { share: '1' } : {}),
});
// #144: attaching is a full screen, not a sheet
const eventAttachRoute = createRoute({ getParentRoute: () => appRoute, path: '/events/$eventId/attach', component: EventAttachScreen });
const eventAddRoute = createRoute({ getParentRoute: () => appRoute, path: '/events/$eventId/add', component: EventAddScreen });
// another space's payment in a shared event, read-only; an enlarged receipt picture is a step of its own
const eventPaymentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/events/$eventId/payment/$claimId',
  component: EventPaymentScreen,
  validateSearch: (search: Record<string, unknown>): { picture?: string } => {
    const picture = searchText(search.picture);
    return picture ? { picture } : {};
  },
});
const goalsRoute = createRoute({ getParentRoute: () => appRoute, path: '/goals', component: GoalsScreen });
const goalDetailRoute = createRoute({ getParentRoute: () => appRoute, path: '/goals/$goalId', component: GoalDetailScreen });
const goalCashOutRoute = createRoute({ getParentRoute: () => appRoute, path: '/goals/$goalId/cashout', component: GoalCashOutScreen });
const debtsRoute = createRoute({ getParentRoute: () => appRoute, path: '/debts', component: DebtsScreen });
const debtDetailRoute = createRoute({ getParentRoute: () => appRoute, path: '/debts/$debtId', component: DebtDetailScreen });
const debtPlanRoute = createRoute({ getParentRoute: () => appRoute, path: '/debts/plan', component: DebtPlanScreen });
const planningRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/planning',
  component: PlanningScreen,
  // #692: a subject opens on a page of its own — a step back away from the plan
  validateSearch: (search: Record<string, unknown>): { subject?: string } => (typeof search.subject === 'string' && search.subject ? { subject: search.subject } : {}),
});
const helpRoute = createRoute({ getParentRoute: () => appRoute, path: '/help', component: HelpIndexScreen });
const connectionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/connections',
  component: ConnectionsScreen,
  // #445: Reconnect names the party and the connection to sign in again as, so sign-in reuses it, not a second one
  validateSearch: hubSearch,
});
const agentsRoute = createRoute({ getParentRoute: () => appRoute, path: '/connections/agents', component: AgentsScreen });
const receiptsRoute = createRoute({ getParentRoute: () => appRoute, path: '/receipts', component: ReceiptsScreen });
// #721: the retake sheet is a step of its own, so Back closes it
// #726: `dup` says on the receipt kept before what became of a second copy
const retakeSearch = (search: Record<string, unknown>): { retake?: string; dup?: 'same' | 'updated' } => ({
  ...(searchText(search.retake) ? { retake: '1' } : {}),
  ...(search.dup === 'same' || search.dup === 'updated' ? { dup: search.dup } : {}),
});
/** one receipt full screen, from a space: `from` is the transaction it was opened on (its own row is noise there) */
function SpaceReceipt() {
  const { receiptId } = receiptDetailRoute.useParams();
  const { from } = receiptDetailRoute.useSearch();
  return <ReceiptScreen scope="space" receiptId={receiptId} contextTxId={from} />;
}
const receiptDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/receipts/$receiptId',
  component: withScreens(SpaceReceipt, ReceiptScreen),
  validateSearch: (search: Record<string, unknown>): { from?: string; retake?: string; dup?: 'same' | 'updated'; scan?: string } => ({
    from: typeof search.from === 'string' ? search.from : undefined,
    ...retakeSearch(search),
    // #748: opened straight from a scan: the screen offers the next one
    ...(searchText(search.scan) ? { scan: '1' } : {}),
  }),
});
// #648: the app icon's "Scan a receipt" (munni://scan, the installed web app's shortcut); `at` marks each arrival, so
// landing on an open scan screen opens the camera again
const receiptScanRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/scan',
  component: ReceiptScanScreen,
  validateSearch: (search: Record<string, unknown>): { at?: string } => {
    const at = searchText(search.at);
    return at ? { at } : {};
  },
});
const connectionReceiptsRoute = createRoute({ getParentRoute: () => appRoute, path: '/connections/receipts', component: ConnectionReceiptsScreen });
function ConnectionReceipt() {
  const { receiptId } = connectionReceiptDetailRoute.useParams();
  return <ReceiptScreen scope="global" receiptId={receiptId} />;
}
const connectionReceiptDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/connections/receipts/$receiptId',
  component: withScreens(ConnectionReceipt, ReceiptScreen),
  validateSearch: retakeSearch,
});
const portfolioRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/portfolio',
  component: masterDetail(PortfolioScreen),
});
const holdingDetailRoute = createRoute({ getParentRoute: () => portfolioRoute, path: '$holdingId', component: HoldingDetailScreen });
const insightsRoute = createRoute({ getParentRoute: () => appRoute, path: '/insights', component: InsightsScreen });
const trendsRoute = createRoute({ getParentRoute: () => appRoute, path: '/trends', component: TrendsScreen });
const categoryDrillRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/overview/$kind/$catId',
  // #351: master-detail host: at lg a tapped transaction opens in the right pane while this drill stays put
  component: masterDetail(CategoryDrillScreen),
  validateSearch: (search: Record<string, unknown>): { from?: string } => ({
    from: typeof search.from === 'string' ? search.from : undefined,
  }),
});
/** #351: the transaction page under the overview tree: back returns to the drill, period intact */
function OverviewTxDetail() {
  const { kind, catId } = overviewTxRoute.useParams();
  const navigate = useNavigate();
  // every detour from the detail stays under the drill instead of jumping to the Transactions tab
  const openTx = useCallback(
    (txId: string, part?: string) =>
      void navigate({ to: '/overview/$kind/$catId/tx/$txId', params: { kind, catId, txId }, search: part ? { part } : {} }),
    [navigate, kind, catId],
  );
  return <TxDetailScreen backTo={`/overview/${kind}/${catId}`} openTx={openTx} />;
}
const overviewTxRoute = createRoute({
  getParentRoute: () => categoryDrillRoute,
  path: 'tx/$txId',
  component: withScreens(OverviewTxDetail, TxDetailScreen),
  validateSearch: (search: Record<string, unknown>): { part?: string; from?: string } => ({
    ...(typeof search.part === 'string' && search.part.length > 0 ? { part: search.part } : {}),
    from: typeof search.from === 'string' ? search.from : undefined,
  }),
});

export const routeTree = rootRoute.addChildren([
  loginRoute,
  inviteRoute,
  appRoute.addChildren([
    indexRoute,
    homeRoute,
    homeCustomizeRoute,
    txCustomizeRoute,
    upcomingRoute,
    safeToSpendRoute,
    periodsRoute,
    transactionsRoute.addChildren([txCreateRoute, txDetailRoute, reimburseLinkRoute]),
    recurringRoute.addChildren([recurringDetailRoute, recurringTxRoute]),
    recurringSuggestionsRoute,
    spacesRoute,
    spaceSettingsRoute,
    spacePeriodRoute,
    spaceMembersRoute,
    spaceAccountsRoute,
    spaceNavigationRoute,
    settingsRoute,
    settingsGlobalRoute,
    settingsSyncRoute,
    goOfflineRoute,
    reviewRoute,
    accountsRoute,
    categoriesRoute,
    friendsRoute,
    splitsRoute,
    splitJoinRoute,
    splitDetailRoute,
    onboardingRoute,
    profileRoute,
    devicesRoute,
    overviewRoute,
    categoryDrillRoute.addChildren([overviewTxRoute]),
    budgetsRoute.addChildren([budgetDetailRoute]),
    budgetNewRoute,
    budgetEditRoute,
    eventsRoute,
    eventDetailRoute,
    eventAttachRoute,
    eventAddRoute,
    eventPaymentRoute,
    goalsRoute,
    goalDetailRoute,
    goalCashOutRoute,
    debtsRoute,
    debtPlanRoute,
    debtDetailRoute,
    planningRoute,
    helpRoute,
    connectionsRoute,
    agentsRoute,
    receiptsRoute,
    receiptScanRoute,
    receiptDetailRoute,
    connectionReceiptsRoute,
    connectionReceiptDetailRoute,
    portfolioRoute.addChildren([holdingDetailRoute]),
    insightsRoute,
    trendsRoute,
  ]),
]);

export function createAppRouter(history: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    // #554: a hovered or touched link preloads its screen; a chunk slower than the pending delay shows a spinner in the shell
    defaultPreload: 'intent',
    defaultPendingComponent: ScreenPending,
  });
}

// Hash history: works on any static host (GitHub Pages, nginx) without
// rewrite rules. Swap for createBrowserHistory once nginx hosting lands.
export const router = createAppRouter(numberedHistory());

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
