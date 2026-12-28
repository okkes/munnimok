import { useState } from 'react';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useData } from '@/app/data';
import type { GraphRow, RecurringKind } from '@/db/types';
import { recurringGraphs } from '@/domain/graphs';
import type { RecurringGraph } from '@/domain/graphs';
import { useQuery } from '@/db/useQuery';
import type { LuxuryScope } from '@/domain/recurring';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { useFormField, useFormFill, useFormTicks } from '@/ui/formFill';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { TickBox } from './GraphEditorSheet';
import { usePick, withTicks } from './graphForm';
import type { RecurringCatOption } from './RecurringTab';
import type { GraphEdit, RecurringGraphDraft } from './useTrendGraphs';

const KINDS: readonly { kind: RecurringKind; labelKey: TranslationKey; icon: string }[] = [
  { kind: 'fixed', labelKey: 'recurring.fixed', icon: 'home-outline' },
  { kind: 'subscription', labelKey: 'recurring.subs', icon: 'autorenew' },
];

type Luxury = LuxuryScope | 'all';
const LUXURY: readonly { value: Luxury; labelKey: TranslationKey }[] = [
  { value: 'all', labelKey: 'trends.recLuxuryAll' },
  { value: 'only', labelKey: 'trends.recLuxuryOnly' },
  { value: 'without', labelKey: 'trends.recLuxuryWithout' },
];

const ROW = 'm-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-3 py-2.5 text-left last:border-0';

const BOTH: readonly RecurringKind[] = KINDS.map(({ kind }) => kind);

const graphIn = (rows: readonly GraphRow[] | undefined, graph: RecurringGraph): RecurringGraph =>
  recurringGraphs(rows ?? []).find((stored) => stored.id === graph.id) ?? graph;

const draftOf = (graph: RecurringGraph): RecurringGraphDraft => ({
  id: graph.id,
  name: graph.name,
  kinds: graph.kinds ? [...graph.kinds] : null,
  luxury: graph.luxury ?? null,
  catIds: graph.catIds ? [...graph.catIds] : null,
});

const BLANK: RecurringGraphDraft = { name: '', kinds: null, luxury: null, catIds: null };

const complete = (draft: RecurringGraphDraft): boolean => draft.name.trim().length > 0 && draft.kinds?.length !== 0 && draft.catIds?.length !== 0;

/** #690: a graph over recurring costs says which of them it reads — the kinds, its word on luxury, the categories.
 *  Every category is the absence of a list, so a category that turns up later joins by itself (like a spending graph's accounts) */
export function RecurringGraphSheet({
  open,
  onOpenChange,
  initial: opened,
  options,
  onSave,
  onDelete,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the graph as it was opened, null = a new one; the sheet itself follows what is stored of it */
  initial: RecurringGraph | null;
  options: readonly RecurringCatOption[];
  /** the write alone: the sheet closes itself once it is through */
  onSave: (edit: GraphEdit<RecurringGraphDraft>) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
}>) {
  const { t } = useLang();
  const { store, spaceId } = useData();
  const rows = useQuery(store, async () => store.bySpace('graph', spaceId), [spaceId]);
  const initial = opened && graphIn(rows, opened);
  const form = useFormFill(open ? (opened?.id ?? 'new') : null);
  const [name, setName, nameTyped] = useFormField(form, initial?.name ?? '');
  const storedKinds: ReadonlySet<RecurringKind> = new Set(initial?.kinds ?? BOTH);
  const [kinds, toggleKind, kindsTouched] = useFormTicks<RecurringKind>(form, storedKinds);
  const [luxury, setLuxury, luxuryTyped] = useFormField<Luxury>(form, initial?.luxury ?? 'all');
  const { picked: catPick, change: setCatPick, onto: catsOnto } = usePick(form, initial?.catIds ?? null, options.map((option) => option.id), true);
  const [confirming, setConfirming] = useState(false);
  const { failed, save: saveForm } = useFormSave('trend-graph', form.opening);
  const removal = useFormSave('trend-graph-remove', confirming);
  const close = () => onOpenChange(false);

  const toggleCat = (id: string) => {
    const next = new Set(catPick ?? options.map((option) => option.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCatPick(next);
  };

  const kindsOnto = (now: RecurringKind[] | null): RecurringKind[] | null => {
    if (!kindsTouched) return now;
    const list = withTicks(now ?? BOTH, storedKinds, kinds);
    return list.length === BOTH.length ? null : list;
  };
  const typedLuxury = luxury === 'all' ? null : luxury;
  /** the person's changes on a graph as it is stored */
  const changed = (graph: RecurringGraphDraft): RecurringGraphDraft => ({
    ...graph,
    name: nameTyped ? name.trim() : graph.name,
    kinds: kindsOnto(graph.kinds),
    luxury: luxuryTyped ? typedLuxury : graph.luxury,
    catIds: catsOnto(graph.catIds),
  });
  const isChanged = (graph: RecurringGraphDraft) => JSON.stringify(changed(graph)) !== JSON.stringify(graph);
  const shown = initial ? draftOf(initial) : BLANK;
  const dirty = isChanged(shown);
  const canSave = complete(changed(shown));

  const offered = { kinds: BOTH, cats: options.map((option) => option.id) };

  const write = async (): Promise<unknown> => {
    if (!opened) return onSave({ draft: changed(BLANK), base: null, offered });
    // the changes go onto the graph as it is stored now, not onto the one that was opened: only they are written
    const now = draftOf(graphIn(await store.bySpace('graph', spaceId), opened));
    const draft = changed(now);
    if (!complete(draft)) return false;
    return isChanged(now) ? onSave({ draft, base: now, offered }) : undefined;
  };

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
          <WriteFailedNote show={failed} testId="trends-rec-failed" className="pb-2" />
          <div className="flex gap-2">
            {initial && (
              <Button variant="danger" data-testid="trends-rec-delete" onClick={() => setConfirming(true)}>
                {t('action.delete')}
              </Button>
            )}
            <Button
              className="flex-1"
              data-testid="trends-rec-save"
              disabled={!canSave}
              onClick={() => void saveForm(write, close)}
            >
              {t('action.save')}
            </Button>
          </div>
          </>
        }
      >
        <div className="flex flex-col gap-4 pt-1" data-testid="trends-rec-editor">
          <label className="flex flex-col gap-1.5">
            <span className="m-cap px-1">{t('trends.graphName')}</span>
            <input
              data-testid="trends-rec-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('trends.recNamePlaceholder')}
              className="h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="m-cap px-1">{t('trends.recKinds')}</span>
            <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="trends-rec-kinds">
              {KINDS.map(({ kind, labelKey, icon }) => (
                <button key={kind} type="button" data-testid={`trends-rec-kind-${kind}`} aria-pressed={kinds.has(kind)} onClick={() => toggleKind(kind)} className={ROW}>
                  <TickBox tick={kinds.has(kind) ? 'checked' : 'off'} />
                  <Icon name={icon} size={18} color="var(--m-ink-3)" />
                  <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{t(labelKey)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="m-cap px-1">{t('recurring.luxury')}</span>
            <p className="px-1 text-[11px] text-ink-3">{t('trends.recLuxuryHint')}</p>
            <div className="flex rounded-xl bg-bg-2 p-0.5" role="radiogroup" aria-label={t('recurring.luxury')}>
              {LUXURY.map(({ value, labelKey }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={luxury === value}
                  data-testid={`trends-rec-luxury-${value}`}
                  onClick={() => setLuxury(value)}
                  className={`m-tap flex-1 rounded-[10px] border-none py-2 text-[12px] whitespace-nowrap ${
                    luxury === value ? 'bg-surface font-semibold text-ink shadow-sm' : 'bg-transparent text-ink-3'
                  }`}
                >
                  {t(labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="m-cap px-1">{t('trends.graphCategories')}</span>
            <p className="px-1 text-[11px] text-ink-3">{t('trends.recCategoriesHint')}</p>
            <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="trends-rec-cats">
              <button type="button" data-testid="trends-rec-cat-all" aria-pressed={catPick === null} onClick={() => setCatPick(catPick === null ? new Set() : null)} className={ROW}>
                <TickBox tick={catPick === null ? 'checked' : 'off'} />
                <Icon name="shape-outline" size={18} color="var(--m-ink-3)" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] text-ink">{t('trends.recAllCats')}</span>
                  <span className="block truncate text-[11px] text-ink-3">{t('trends.recAllCatsSub')}</span>
                </span>
              </button>
              {options.map((option) => {
                const on = catPick === null || catPick.has(option.id);
                return (
                  <button key={option.id || 'none'} type="button" data-testid={`trends-rec-cat-${option.id || 'none'}`} aria-pressed={on} onClick={() => toggleCat(option.id)} className={ROW}>
                    <TickBox tick={on ? 'checked' : 'off'} />
                    <Icon name={option.icon} size={18} color={option.color ?? 'var(--m-ink-3)'} />
                    <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{option.name}</span>
                    <span className="m-num shrink-0 text-[12px] text-ink-3">{option.count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </Sheet>
      {initial && (
        <DangerConfirmSheet
          open={confirming}
          onOpenChange={setConfirming}
          title={t('trends.deleteGraph')}
          body={t('trends.deleteGraphBody', { name: initial.name })}
          confirmLabel={t('action.delete')}
          testId="trends-rec-delete"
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
