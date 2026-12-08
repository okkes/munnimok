import { useEffect, useMemo, useState } from 'react';
import { LOCKED_MAIN_IDS } from '@/domain/categories';
import { useLang } from '@/i18n';
import { useSpaceAccounts } from '@/application/transactions';
import { catName, useCategories } from '@/features/categories/useCategories';
import type { Cat } from '@/features/categories/useCategories';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { AccountTicks, graphAccounts, liquidAccountIds } from './AccountTicks';
import type { TrendGraphDraft } from './useTrendGraphs';

export interface EditableGraph {
  id: string;
  name: string;
  catIds?: string[];
  accountIds?: string[];
  skipGoalSpending?: boolean;
}

const sameSet = (a: ReadonlySet<string> | null, b: readonly string[] | null): boolean =>
  a === null || b === null ? a === b : a.size === b.length && b.every((id) => a.has(id));

type Tick = 'checked' | 'half' | 'off';
const TICK_BOX: Record<Tick, string> = {
  checked: 'border-accent bg-accent',
  half: 'border-accent bg-accent-soft',
  off: 'border-line bg-transparent',
};

const mainTick = (picked: ReadonlySet<string>, main: Cat, subs: readonly Cat[]): Tick => {
  if (picked.has(main.id)) return 'checked';
  return subs.some((sub) => picked.has(sub.id)) ? 'half' : 'off';
};

/** ticking a main stores the main (its subs ride along, future ones too);
 *  unticking it frees them all */
function toggleMain(picked: ReadonlySet<string>, main: Cat, subs: readonly Cat[]): Set<string> {
  const next = new Set(picked);
  if (next.has(main.id)) {
    next.delete(main.id);
  } else {
    next.add(main.id);
    for (const sub of subs) next.delete(sub.id);
  }
  return next;
}

/** a sub alone stores its own id; taking one OUT of a ticked main keeps the others as subs */
function toggleSub(picked: ReadonlySet<string>, main: Cat, sub: Cat, subs: readonly Cat[]): Set<string> {
  const next = new Set(picked);
  if (next.has(main.id)) {
    next.delete(main.id);
    for (const other of subs) if (other.id !== sub.id) next.add(other.id);
  } else if (next.has(sub.id)) {
    next.delete(sub.id);
  } else {
    next.add(sub.id);
  }
  return next;
}

export function TickBox({ tick }: Readonly<{ tick: Tick }>) {
  return (
    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${TICK_BOX[tick]}`}>
      {tick === 'checked' && <Icon name="check" size={14} color="white" />}
      {tick === 'half' && <span className="h-0.5 w-2.5 rounded bg-accent" />}
    </span>
  );
}

function CategoryTree({ picked, onChange }: Readonly<{ picked: ReadonlySet<string>; onChange: (next: Set<string>) => void }>) {
  const { t } = useLang();
  const cats = useCategories();
  const mains = useMemo(
    () => cats.parents.filter((parent) => parent.txTypes.includes('expense') && !LOCKED_MAIN_IDS.has(parent.id)),
    [cats],
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        mains
          .filter((main) => picked.has(main.id) || cats.childrenOf(main.id).some((sub) => picked.has(sub.id)))
          .map((main) => main.id),
      ),
  );
  const fold = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="trends-graph-cats">
      {mains.map((main) => {
        const subs = cats.childrenOf(main.id);
        const unfolded = open.has(main.id);
        return (
          <div key={main.id} className="border-b border-line-2 last:border-0">
            <div className="flex items-center gap-3 px-3 py-2">
              <button
                data-testid={`trends-graph-cat-${main.id}`}
                onClick={() => onChange(toggleMain(picked, main, subs))}
                className="m-tap flex min-w-0 flex-1 items-center gap-3 border-none bg-transparent p-0 text-left"
              >
                <TickBox tick={mainTick(picked, main, subs)} />
                <Icon name={main.icon} size={18} color={main.color} />
                <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{catName(main, t)}</span>
              </button>
              {subs.length > 0 && (
                <button
                  data-testid={`trends-graph-fold-${main.id}`}
                  aria-label={catName(main, t)}
                  onClick={() => fold(main.id)}
                  className="m-tap flex h-8 w-8 items-center justify-center border-none bg-transparent text-ink-4"
                >
                  <Icon name={unfolded ? 'chevron-up' : 'chevron-down'} size={18} />
                </button>
              )}
            </div>
            {unfolded &&
              subs.map((sub) => (
                <button
                  key={sub.id}
                  data-testid={`trends-graph-cat-${sub.id}`}
                  onClick={() => onChange(toggleSub(picked, main, sub, subs))}
                  className="m-tap flex w-full items-center gap-3 border-none bg-transparent py-2 pr-3 pl-11 text-left"
                >
                  <TickBox tick={picked.has(sub.id) || picked.has(main.id) ? 'checked' : 'off'} />
                  <Icon name={sub.icon} size={16} color={sub.color ?? main.color} />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{catName(sub, t)}</span>
                </button>
              ))}
          </div>
        );
      })}
    </div>
  );
}

/** #531: the built-in card's categories, shown but never changed: it is "every expense" by definition */
function LockedCategories() {
  const { t } = useLang();
  return (
    <div
      aria-disabled="true"
      data-testid="trends-graph-cats-locked"
      className="flex items-center gap-3 rounded-card border border-line bg-bg-2 px-3 py-2.5"
    >
      <span className="opacity-50">
        <TickBox tick="checked" />
      </span>
      <Icon name="shape-outline" size={18} color="var(--m-ink-3)" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] text-ink-2">{t('trends.recAllCats')}</span>
        <span className="block truncate text-[11px] text-ink-4">{t('trends.recAllCatsSub')}</span>
      </span>
      <Icon name="lock-outline" size={16} color="var(--m-ink-4)" />
    </div>
  );
}

/** #531: a spending graph reads every account until ticked otherwise;
 *  a balance line (`kind` cashflow) starts with the money in hand ticked */
export function GraphEditorSheet({
  open,
  onOpenChange,
  initial,
  onSave,
  onDelete,
  kind = 'spending',
  builtIn = false,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = a new graph */
  initial: EditableGraph | null;
  onSave: (draft: TrendGraphDraft) => void;
  onDelete: (id: string) => void;
  kind?: 'spending' | 'cashflow';
  /** the built-in card: only its accounts change; no delete */
  builtIn?: boolean;
}>) {
  const { t } = useLang();
  const accounts = graphAccounts(useSpaceAccounts() ?? []);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [accountPick, setAccountPick] = useState<Set<string> | null>(null);
  const [skipGoals, setSkipGoals] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const spending = kind === 'spending';
  const deletable = initial !== null && !builtIn;

  // every opening starts from the graph it edits (or blank); accounts are
  // read at the opening only — a later sync must not undo the ticks
  const startAccounts = (): string[] | null => initial?.accountIds ?? (spending ? null : liquidAccountIds(accounts));
  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? '');
    setPicked(new Set(initial?.catIds ?? []));
    const start = startAccounts();
    setAccountPick(start ? new Set(start) : null);
    setSkipGoals(initial?.skipGoalSpending === true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the opening is the moment
  }, [open, initial]);

  const initialCats = initial?.catIds ?? [];
  const dirty =
    name !== (initial?.name ?? '') ||
    picked.size !== initialCats.length ||
    initialCats.some((id) => !picked.has(id)) ||
    skipGoals !== (initial?.skipGoalSpending === true) ||
    !sameSet(accountPick, initial ? (initial.accountIds ?? null) : startAccounts());
  const scopeReady = builtIn || (name.trim().length > 0 && (!spending || picked.size > 0));
  const canSave = scopeReady && (accountPick === null || accountPick.size > 0);

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={initial ? t('trends.editGraph') : t('trends.newGraph')}
        size="tall"
        dirty={dirty}
        footer={
          <div className="flex gap-2">
            {deletable && (
              <Button variant="danger" data-testid="trends-graph-delete" onClick={() => setConfirming(true)}>
                {t('action.delete')}
              </Button>
            )}
            <Button
              className="flex-1"
              data-testid="trends-graph-save"
              disabled={!canSave}
              onClick={() =>
                onSave({
                  id: initial?.id,
                  name: name.trim(),
                  catIds: spending ? [...picked] : [],
                  accountIds: accountPick ? [...accountPick] : null,
                  skipGoalSpending: spending && skipGoals,
                })
              }
            >
              {t('action.save')}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4 pt-1">
          <label className="flex flex-col gap-1.5">
            <span className="m-cap px-1">{t('trends.graphName')}</span>
            <span className="relative block">
              <input
                data-testid="trends-graph-name"
                value={name}
                disabled={builtIn}
                onChange={(e) => setName(e.target.value)}
                placeholder={t(spending ? 'trends.graphNamePlaceholder' : 'trends.flowNamePlaceholder')}
                className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-4 disabled:bg-bg-2 disabled:text-ink-2 ${builtIn ? 'pr-10' : ''}`}
              />
              {builtIn && (
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center">
                  <Icon name="lock-outline" size={16} color="var(--m-ink-4)" />
                </span>
              )}
            </span>
          </label>
          {spending && (
            <div className="flex flex-col gap-1.5">
              <span className="m-cap px-1">{t('trends.graphCategories')}</span>
              <p className="px-1 text-[11px] text-ink-4" data-testid={builtIn ? 'trends-graph-locked-note' : undefined}>
                {t(builtIn ? 'trends.allExpensesLocked' : 'trends.graphCategoriesHint')}
              </p>
              {builtIn && <LockedCategories />}
              {!builtIn && open && <CategoryTree key={initial?.id ?? 'new'} picked={picked} onChange={setPicked} />}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <span className="m-cap px-1">{t('trends.graphAccounts')}</span>
            <p className="px-1 text-[11px] text-ink-4">{t(spending ? 'trends.graphAccountsHint' : 'trends.flowAccountsHint')}</p>
            <AccountTicks accounts={accounts} picked={accountPick} onChange={setAccountPick} allowAll={spending} testId="trends-graph-accounts" />
          </div>
          {/* #455: buying what a goal saved for is real spending, and a graph may still leave it out — never the built-in card, whose promise is every expense */}
          {spending && (
            <label
              className={`flex w-full items-start gap-3 rounded-card border border-line px-3 py-2.5 text-left ${
                builtIn ? 'bg-bg-2' : 'm-tap cursor-pointer bg-surface'
              }`}
            >
              <input
                type="checkbox"
                data-testid="trends-graph-skip-goals"
                checked={skipGoals}
                disabled={builtIn}
                onChange={(e) => setSkipGoals(e.target.checked)}
                className="sr-only"
              />
              <TickBox tick={skipGoals ? 'checked' : 'off'} />
              <span className="min-w-0 flex-1">
                <span className={`block text-[14px] ${builtIn ? 'text-ink-2' : 'text-ink'}`}>{t('trends.graphSkipGoals')}</span>
                <span className="block text-[11px] leading-snug text-ink-4">{t('trends.graphSkipGoalsHint')}</span>
              </span>
              {builtIn && <Icon name="lock-outline" size={16} color="var(--m-ink-4)" />}
            </label>
          )}
        </div>
      </Sheet>
      {deletable && (
        <DangerConfirmSheet
          open={confirming}
          onOpenChange={setConfirming}
          title={t('trends.deleteGraph')}
          body={t('trends.deleteGraphBody', { name: initial.name })}
          confirmLabel={t('action.delete')}
          testId="trends-graph-delete"
          cooldown={0}
          onConfirm={() => {
            setConfirming(false);
            onDelete(initial.id);
          }}
        />
      )}
    </>
  );
}
