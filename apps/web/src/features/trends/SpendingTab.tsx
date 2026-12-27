import { useMemo, useState } from 'react';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { useSpaceAccounts } from '@/application/transactions';
import type { SpaceAccount, SpaceTx } from '@/application/transactions';
import type { SpaceRow } from '@/db/types';
import type { Period } from '@/domain/periods';
import { allExpensesAccounts, spendingGraphs } from '@/domain/graphs';
import type { TrendGraph } from '@/domain/graphs';
import { chosenAccountIds } from '@/domain/trends';
import type { InSpaceAt } from '@/domain/trends';
import { useCategories } from '@/features/categories/useCategories';
import type { Catalog } from '@/features/categories/useCategories';
import { Icon } from '@/ui/Icon';
import { accountsText } from './AccountTicks';
import { GraphEditorSheet } from './GraphEditorSheet';
import type { EditableGraph } from './GraphEditorSheet';
import { SpendingCard } from './SpendingCard';
import type { GraphDef } from './SpendingCard';
import { useAllExpensesOps, useGraphRows, useTrendGraphOps } from './useTrendGraphs';

const ACCENT = 'var(--m-accent)';
const NO_ACCOUNTS: SpaceAccount[] = [];

function colorOf(cats: Catalog, catId: string): string {
  const cat = cats.byId(catId);
  return cat.color ?? (cat.parentId ? cats.byId(cat.parentId).color : undefined) ?? ACCENT;
}

function graphDef(cats: Catalog, graph: TrendGraph): GraphDef {
  // a sub ticked on one device while another ticked its main: the main holds it already
  const heldByMain = (parentId: string | undefined) => parentId !== undefined && graph.catIds.includes(parentId);
  const own = graph.catIds.filter((id) => !heldByMain(cats.byId(id).parentId));
  const face = own.length === 1 ? { icon: cats.byId(own[0]).icon, color: colorOf(cats, own[0]) } : { icon: 'chart-bar', color: ACCENT };
  return { id: graph.id, name: graph.name, catIds: graph.catIds, accountIds: graph.accountIds ?? null, skipGoalSpending: graph.skipGoalSpending === true, ...face };
}

function EditButton({ testId, onClick }: Readonly<{ testId: string; onClick: () => void }>) {
  const { t } = useLang();
  return (
    <button
      data-testid={testId}
      aria-label={t('action.edit')}
      onClick={onClick}
      className="m-tap flex h-8 w-8 items-center justify-center border-none bg-transparent text-ink-3"
    >
      <Icon name="pencil-outline" size={17} />
    </button>
  );
}

interface EditorState {
  open: boolean;
  /** what the sheet opened on — the built-in card is a snapshot taken at the tap, so a re-render never resets the ticks */
  graph: EditableGraph | null;
  builtIn: boolean;
}

export function SpendingTab({
  space,
  periods,
  labels,
  txs,
  today,
  currency,
  fmt,
  inSpace,
}: Readonly<{
  space: SpaceRow | undefined;
  periods: readonly Period[];
  labels: readonly string[];
  txs: readonly SpaceTx[];
  today: string;
  currency: string;
  fmt: (cents: number) => string;
  inSpace: InSpaceAt;
}>) {
  const { t } = useLang();
  const { spaceId } = useData();
  const cats = useCategories();
  const loadedAccounts = useSpaceAccounts();
  const accounts = loadedAccounts ?? NO_ACCOUNTS;
  const [editor, setEditor] = useState<EditorState>({ open: false, graph: null, builtIn: false });
  const canEdit = useCanEdit(); // #505: the graphs are the space's
  const ops = useTrendGraphOps();
  const allOps = useAllExpensesOps();

  // #531: the built-in card may be narrowed to some accounts — a gone one drops out, every view and the door follow
  const builtInAccounts = useMemo(() => chosenAccountIds(allExpensesAccounts(space), loadedAccounts), [space, loadedAccounts]);
  const graphRows = useGraphRows();
  const graphs = useMemo(() => spendingGraphs(graphRows), [graphRows]);
  const builtIn: GraphDef = { id: 'all', name: t('trends.allExpenses'), catIds: null, accountIds: builtInAccounts, icon: 'shape-outline', color: ACCENT };
  const shared = { periods, labels, txs, today, currency, spaceId, fmt, inSpace };

  return (
    <>
      <SpendingCard
        graph={builtIn}
        {...shared}
        chartTestId="trends-cat-chart"
        currentTestId="trends-cat-current"
        header={
          <div className="flex items-center gap-3" data-testid="trends-cat-head">
            <Icon name={builtIn.icon} size={19} color="var(--m-ink-3)" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold text-ink">{builtIn.name}</span>
              {builtInAccounts && (
                <span className="block truncate text-[11px] text-ink-3" data-testid="trends-cat-accounts">
                  {accountsText(accounts, builtInAccounts)}
                </span>
              )}
            </span>
            {canEdit && (
              <EditButton
                testId="trends-graph-edit-all"
                onClick={() => setEditor({ open: true, graph: { id: builtIn.id, name: builtIn.name, accountIds: builtInAccounts ?? undefined }, builtIn: true })}
              />
            )}
          </div>
        }
      />
      {graphs.map((graph) => {
        const def = graphDef(cats, graph);
        return (
          <SpendingCard
            key={graph.id}
            graph={def}
            {...shared}
            testId={`trends-graph-${graph.id}`}
            header={
              <div className="flex items-center gap-3">
                <Icon name={def.icon} size={19} color={def.color} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold text-ink">{graph.name}</span>
                  {graph.accountIds && (
                    <span className="block truncate text-[11px] text-ink-3" data-testid={`trends-graph-accounts-${graph.id}`}>
                      {accountsText(accounts, graph.accountIds)}
                    </span>
                  )}
                  {graph.skipGoalSpending && (
                    <span className="block truncate text-[11px] text-ink-3" data-testid={`trends-graph-skipgoals-${graph.id}`}>
                      {t('trends.graphSkipGoalsNote')}
                    </span>
                  )}
                </span>
                {canEdit && <EditButton testId={`trends-graph-edit-${graph.id}`} onClick={() => setEditor({ open: true, graph, builtIn: false })} />}
              </div>
            }
          />
        );
      })}
      {canEdit && (
        <button
          data-testid="trends-graph-new"
          onClick={() => setEditor({ open: true, graph: null, builtIn: false })}
          className="m-tap mt-4 flex w-full items-center justify-center gap-2 rounded-card border border-dashed border-line bg-transparent py-3 text-[13px] font-semibold text-accent-deep"
        >
          <Icon name="plus" size={16} />
          {t('trends.newGraph')}
        </button>
      )}

      <GraphEditorSheet
        open={editor.open}
        onOpenChange={(open) => setEditor((prev) => ({ ...prev, open }))}
        initial={editor.graph}
        builtIn={editor.builtIn}
        onSave={(edit) => {
          if (editor.builtIn) {
            // the sheet keeps its built-in face while it slides away
            setEditor((prev) => ({ ...prev, open: false }));
            void allOps.setAccounts(edit, builtIn.name);
            return;
          }
          setEditor({ open: false, graph: null, builtIn: false });
          void ops.save(edit);
        }}
        onDelete={(id) => {
          setEditor({ open: false, graph: null, builtIn: false });
          void ops.remove(id);
        }}
      />
    </>
  );
}
