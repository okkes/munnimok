import { useMemo, useState } from 'react';
import { LOCKED_MAIN_IDS } from '@/domain/categories';
import { chosenAccountIds } from '@/domain/trends';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useSpaceAccounts } from '@/application/transactions';
import type { GraphRow, SpaceRow } from '@/db/types';
import { allExpensesAccounts, cashflowGraphs, spendingGraphs } from '@/domain/graphs';
import { useQuery } from '@/db/useQuery';
import { catName, useCategories } from '@/features/categories/useCategories';
import type { Cat } from '@/features/categories/useCategories';
import { Button } from '@/ui/Button';
import { ChoiceMark } from '@/ui/ChoiceMark';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { pressedOf } from '@/ui/TickBox';
import { useFormField, useFormFill } from '@/ui/formFill';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { AccountTicks, graphAccounts, liquidAccountIds } from './AccountTicks';
import { usePick } from './graphForm';
import type { GraphEdit, TrendGraphDraft } from './useTrendGraphs';

export interface EditableGraph {
  id: string;
  name: string;
  catIds?: string[];
  accountIds?: string[];
  skipGoalSpending?: boolean;
}

const draftOf = (graph: EditableGraph): TrendGraphDraft => ({
  id: graph.id,
  name: graph.name,
  catIds: [...(graph.catIds ?? [])],
  accountIds: graph.accountIds ? [...graph.accountIds] : null,
  skipGoalSpending: graph.skipGoalSpending === true,
});

type Tick = 'checked' | 'half' | 'off';

const mainTick = (picked: ReadonlySet<string>, main: Cat, subs: readonly Cat[]): Tick => {
  if (picked.has(main.id)) return 'checked';
  return subs.some((sub) => picked.has(sub.id)) ? 'half' : 'off';
};

/** ticking a main stores the main (its subs ride along, future ones too); unticking it clears them all, one that was
 *  ticked by itself on another device included */
function toggleMain(picked: ReadonlySet<string>, main: Cat, subs: readonly Cat[]): Set<string> {
  const next = new Set(picked);
  if (next.has(main.id)) next.delete(main.id);
  else next.add(main.id);
  for (const sub of subs) next.delete(sub.id);
  return next;
}

/** a sub alone stores its own id; taking one OUT of a ticked main keeps the others as subs */
function toggleSub(picked: ReadonlySet<string>, main: Cat, sub: Cat, subs: readonly Cat[]): Set<string> {
  const next = new Set(picked);
  if (next.has(main.id)) {
    next.delete(main.id);
    for (const other of subs) next.add(other.id);
    next.delete(sub.id);
  } else if (next.has(sub.id)) {
    next.delete(sub.id);
  } else {
    next.add(sub.id);
  }
  return next;
}

/** a main ticked here and one of its subs ticked elsewhere: the main holds that sub already. A list nobody changed stays as it is */
function withoutHeld(cats: ReturnType<typeof useCategories>, ids: string[], stored: readonly string[]): string[] {
  if (ids.length === stored.length && ids.every((id, i) => id === stored[i])) return ids;
  const held = new Set(cats.parents.filter((main) => ids.includes(main.id)).flatMap((main) => cats.childrenOf(main.id).map((sub) => sub.id)));
  return ids.filter((id) => !held.has(id));
}

export function TickBox({ tick }: Readonly<{ tick: Tick }>) {
  return <ChoiceMark of="several" on={tick} />;
}

function CategoryTree({ picked, onChange }: Readonly<{ picked: ReadonlySet<string>; onChange: (next: ReadonlySet<string>) => void }>) {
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
                aria-pressed={pressedOf(mainTick(picked, main, subs))}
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
                  className="m-tap flex h-8 w-8 items-center justify-center border-none bg-transparent text-ink-3"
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
                  aria-pressed={picked.has(sub.id) || picked.has(main.id)}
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
        <span className="block truncate text-[11px] text-ink-3">{t('trends.recAllCatsSub')}</span>
      </span>
      <Icon name="lock-outline" size={16} color="var(--m-ink-4)" />
    </div>
  );
}

/** #455: buying what a goal saved for is real spending, and a graph may still leave it out. Never the built-in card,
 *  whose promise is every expense */
function SkipGoalsTick({ checked, locked, onChange }: Readonly<{ checked: boolean; locked: boolean; onChange: (checked: boolean) => void }>) {
  const { t } = useLang();
  return (
    <label
      className={`relative flex w-full items-start gap-3 rounded-card border border-line px-3 py-2.5 text-left ${
        locked ? 'bg-bg-2' : 'm-tap cursor-pointer bg-surface'
      }`}
    >
      <input
        type="checkbox"
        data-testid="trends-graph-skip-goals"
        checked={checked}
        disabled={locked}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only"
      />
      <TickBox tick={checked ? 'checked' : 'off'} />
      <span className="min-w-0 flex-1">
        <span className={`block text-[14px] ${locked ? 'text-ink-2' : 'text-ink'}`}>{t('trends.graphSkipGoals')}</span>
        <span className="block text-[11px] leading-snug text-ink-3">{t('trends.graphSkipGoalsHint')}</span>
      </span>
      {locked && <Icon name="lock-outline" size={16} color="var(--m-ink-4)" />}
    </label>
  );
}

interface Stored {
  space: SpaceRow | undefined;
  graphs: GraphRow[];
}

/** the graph as it is stored now, or the one that was opened while that is still read or it is gone; the built-in card's
 *  accounts stand on the space row, and one that is gone is no choice of its */
function graphIn(
  stored: Stored | undefined,
  opened: EditableGraph,
  held: Readonly<{ builtIn: boolean; spending: boolean; accounts: Parameters<typeof chosenAccountIds>[1] }>,
): EditableGraph {
  if (!stored) return opened;
  if (held.builtIn) return stored.space ? { ...opened, accountIds: chosenAccountIds(allExpensesAccounts(stored.space), held.accounts) ?? undefined } : opened;
  const graphs: EditableGraph[] = held.spending ? spendingGraphs(stored.graphs) : cashflowGraphs(stored.graphs);
  return graphs.find((graph) => graph.id === opened.id) ?? opened;
}

/** #531: a spending graph reads every account until ticked otherwise;
 *  a balance line (`kind` cashflow) starts with the money in hand ticked */
export function GraphEditorSheet({
  open,
  onOpenChange,
  initial: opened,
  onSave,
  onDelete,
  kind = 'spending',
  builtIn = false,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the graph as it was opened, null = a new one; the sheet itself follows what is stored of it */
  initial: EditableGraph | null;
  /** the write alone: the sheet closes itself once it is through */
  onSave: (edit: GraphEdit<TrendGraphDraft>) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
  kind?: 'spending' | 'cashflow';
  /** the built-in card: only its accounts change; no delete */
  builtIn?: boolean;
}>) {
  const { t } = useLang();
  const loadedAccounts = useSpaceAccounts();
  const accounts = graphAccounts(loadedAccounts ?? []);
  const cats = useCategories();
  const { store, spaceId } = useData();
  const readStored = async (): Promise<Stored> => ({ space: await store.get('space', spaceId), graphs: await store.bySpace('graph', spaceId) });
  const stored = useQuery(store, readStored, [spaceId]);
  const spending = kind === 'spending';
  const held = { builtIn, spending, accounts: loadedAccounts };
  const initial = opened && graphIn(stored, opened, held);
  const form = useFormFill(open ? (opened?.id ?? 'new') : null);
  const [name, setName, nameTyped] = useFormField(form, initial?.name ?? '');
  const [skipGoals, setSkipGoals, skipTyped] = useFormField(form, initial?.skipGoalSpending === true);
  const catPick = usePick(form, initial?.catIds ?? [], [], false);
  const picked = catPick.picked ?? new Set<string>();
  const startAccounts = spending ? null : liquidAccountIds(accounts);
  const accountIds = accounts.map((account) => account.id);
  const accountPick = usePick(form, initial ? (initial.accountIds ?? null) : startAccounts, accountIds, spending);
  const [confirming, setConfirming] = useState(false);
  const deletable = initial !== null && !builtIn;
  const { failed, save: saveForm } = useFormSave('trend-graph', form.opening);
  const removal = useFormSave('trend-graph-remove', confirming);
  const close = () => onOpenChange(false);

  /** the person's changes on a graph as it is stored */
  const changed = (graph: TrendGraphDraft): TrendGraphDraft => ({
    ...graph,
    name: nameTyped ? name.trim() : graph.name,
    catIds: withoutHeld(cats, catPick.onto(graph.catIds) ?? [], graph.catIds),
    accountIds: accountPick.onto(graph.accountIds),
    skipGoalSpending: skipTyped ? skipGoals : graph.skipGoalSpending,
  });
  const blank: TrendGraphDraft = { name: '', catIds: [], accountIds: startAccounts, skipGoalSpending: false };
  const isChanged = (graph: TrendGraphDraft) => JSON.stringify(changed(graph)) !== JSON.stringify(graph);
  const shown = initial ? draftOf(initial) : blank;
  const dirty = isChanged(shown);
  const complete = (draft: TrendGraphDraft) => draft.accountIds?.length !== 0 && (builtIn || !spending || draft.catIds.length > 0);

  const partsOf = (catId: string) => cats.childrenOf(catId).map((sub) => sub.id);

  const write = async (): Promise<unknown> => {
    if (!opened) return onSave({ draft: changed(blank), base: null, offered: { accounts: accountIds }, partsOf });
    // the changes go onto the graph as it is stored now, not onto the one that was opened: only they are written
    const now = draftOf(graphIn(await readStored(), opened, held));
    const draft = changed(now);
    if (!complete(draft)) return false;
    return isChanged(now) ? onSave({ draft, base: now, offered: { accounts: accountIds }, partsOf }) : undefined;
  };

  const canSave = complete(changed(shown)) && (builtIn || name.trim().length > 0);

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
        title={initial ? t('trends.editGraph') : t('trends.newGraph')}
        size="tall"
        dirty={dirty}
        footer={
          <>
          <WriteFailedNote show={failed} testId="trends-graph-failed" className="pb-2" />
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
              onClick={() => void saveForm(write, close)}
            >
              {t('action.save')}
            </Button>
          </div>
          </>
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
                className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3 disabled:bg-bg-2 disabled:text-ink-2 ${builtIn ? 'pr-10' : ''}`}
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
              <p className="px-1 text-[11px] text-ink-3" data-testid={builtIn ? 'trends-graph-locked-note' : undefined}>
                {t(builtIn ? 'trends.allExpensesLocked' : 'trends.graphCategoriesHint')}
              </p>
              {builtIn && <LockedCategories />}
              {!builtIn && open && <CategoryTree key={initial?.id ?? 'new'} picked={picked} onChange={catPick.change} />}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <span className="m-cap px-1">{t('trends.graphAccounts')}</span>
            <p className="px-1 text-[11px] text-ink-3">{t(spending ? 'trends.graphAccountsHint' : 'trends.flowAccountsHint')}</p>
            <AccountTicks accounts={accounts} picked={accountPick.picked} onChange={accountPick.change} allowAll={spending} testId="trends-graph-accounts" />
          </div>
          {spending && <SkipGoalsTick checked={skipGoals} locked={builtIn} onChange={setSkipGoals} />}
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
          error={removal.failed ? t('common.notSaved') : null}
          onConfirm={() =>
            void removal.save(
              () => onDelete(initial.id),
              () => {
                setConfirming(false);
                close();
              },
            )
          }
        />
      )}
    </>
  );
}
