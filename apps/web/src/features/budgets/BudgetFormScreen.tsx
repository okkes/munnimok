import { useMemo, useState } from 'react';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { amountPlaceholder, centsToInput, fieldCents } from '@/lib/money';
import { useQuery } from '@/db/useQuery';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useBudgetOps, useBudgets } from '@/application/budgets';
import { usePushState } from '@/application/pushState';
import type { PushState } from '@/application/pushState';
import { localToday } from '@/application/recurring';
import { budgetFamily, carryCapFor, categoryConflicts, periodMaxOf } from '@/domain/budgets';
import { LOCKED_MAIN_IDS } from '@/domain/categories';
import type { BudgetCarryMode, BudgetEvery, BudgetRow } from '@/db/types';
import { catName, useCategories } from '@/features/categories/useCategories';
import { AppBar, IconButton } from '@/ui/AppBar';
import { ChoiceMark } from '@/ui/ChoiceMark';
import { useDiscardGuard } from '@/ui/DiscardGuard';
import { FormBlockerNote } from '@/ui/FormBlockerNote';
import { useFormField, useFormFill } from '@/ui/formFill';
import { Button } from '@/ui/Button';
import { Collapse } from '@/ui/Collapse';
import { Icon } from '@/ui/Icon';
import { IconPicker } from '@/ui/IconPicker';
import { enterToggles, halfRef } from '@/ui/TickBox';
import type { TickState } from '@/ui/TickBox';
import { InfoHint } from '@/ui/InfoHint';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';
import { Chip } from '@/ui/primitives';
import { SearchField } from '@/ui/SearchField';
import type { Lang, TranslationKey } from '@/i18n';
import { BUDGET_ICONS } from './budgetUi';
import { AmountInput } from '@/ui/AmountInput';

/** #534: why a warning cannot reach the person, and how it could */
const NOTIFY_BLOCKED: Record<Exclude<PushState, 'on'>, TranslationKey> = {
  off: 'budgets.notifyOff',
  'no-account': 'budgets.notifyNoAccount',
  unsupported: 'budgets.notifyUnsupported',
};

/** #374: a category row's tick — full, half (some free subs picked) or empty */
const tickStateOf = (checked: boolean, half: boolean): TickState => {
  if (checked) return 'checked';
  if (half) return 'half';
  return 'off';
};

interface StoredBudget {
  name: string;
  icon: string;
  amount: string;
  every: BudgetEvery;
  anchor: string;
  resetDayText: string;
  catIds: string[];
  carryOver: boolean;
  carryMode: BudgetCarryMode;
  carryPeriods: number;
  carryCap: string;
  notifyAtPct: number;
}

/** what the fields show until they are changed: the budget's own values, or a new budget's; its amounts once `currency` is known */
function storedBudget(budget: BudgetRow | undefined, currency: string | undefined, lang: Lang): StoredBudget {
  const written = (cents: number | null | undefined): string => (cents == null || !currency ? '' : centsToInput(cents, currency, lang));
  return {
    name: budget?.name ?? '',
    icon: budget?.icon ?? BUDGET_ICONS[0],
    amount: written(budget?.amountCents),
    every: budget?.every ?? 'month',
    anchor: budget?.anchor ?? localToday(),
    resetDayText: budget?.resetDay ? String(budget.resetDay) : '',
    catIds: budget?.catIds ?? [],
    carryOver: budget?.carryOver === 1,
    carryMode: budget?.carryMode ?? 'periods',
    carryPeriods: budget?.carryPeriods ?? 1,
    carryCap: written(budget && periodMaxOf(budget)),
    notifyAtPct: budget?.notifyAtPct ?? 0,
  };
}

export function BudgetFormScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, spaceId } = useData();
  const { budgetId } = useParams({ strict: false }) as { budgetId?: string };
  const budgets = useBudgets();
  const ops = useBudgetOps();
  const cats = useCategories();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const canEdit = useCanEdit();

  const editing = budgets?.find((b) => b.id === budgetId);
  // the budget on this address is still read: a save now would make a new one
  const awaited = !!budgetId && !editing;
  const currency = space?.currency ?? 'EUR';
  const stored = storedBudget(editing, space?.currency, lang);
  const fill = useFormFill(budgetId ?? 'new');
  const [name, setName] = useFormField(fill, stored.name);
  const [icon, setIcon] = useFormField<string>(fill, stored.icon);
  const [iconQuery, setIconQuery] = useState('');
  const [amount, setAmount, amountTyped] = useFormField(fill, stored.amount);
  const [every, setEvery] = useFormField<BudgetEvery>(fill, stored.every);
  const [anchor, setAnchor] = useFormField(fill, stored.anchor);
  const [resetDayText, setResetDayText] = useFormField(fill, stored.resetDayText);
  const [catIds, setCatIds] = useFormField(fill, stored.catIds);
  const [catQuery, setCatQuery] = useState('');
  const [openCats, setOpenCats] = useState<ReadonlySet<string>>(new Set());
  const [carryOver, setCarryOver] = useFormField(fill, stored.carryOver);
  const [carryMode, setCarryMode] = useFormField<BudgetCarryMode>(fill, stored.carryMode);
  const [carryPeriods, setCarryPeriods] = useFormField(fill, stored.carryPeriods);
  // free-typed draft so the '1' can be deleted while editing; clamped on blur
  const [carryPeriodsText, setCarryPeriodsText] = useFormField(fill, String(stored.carryPeriods));
  const [carryCap, setCarryCap, carryCapTyped] = useFormField(fill, stored.carryCap);
  const [notifyAtPct, setNotifyAtPct] = useFormField(fill, stored.notifyAtPct);
  // #534: a warning arrives as a notification — none can reach this device while the device or this space has them off (#549)
  const push = usePushState(store, spaceId);
  const [confirmDelete, setConfirmDelete] = useState(false);


  const otherBudgets = useMemo(
    () => (budgets ?? []).filter((b): b is BudgetRow => b.id !== budgetId),
    [budgets, budgetId],
  );
  // the locked reimbursement tree is excluded from budget math (rule c) —
  // budgeting it would be budgeting money that is not spending
  const expenseParents = useMemo(
    () => cats.parents.filter((p) => p.txTypes.includes('expense') && !LOCKED_MAIN_IDS.has(p.id)),
    [cats],
  );
  const conflictCandidates = useMemo(
    () => expenseParents.flatMap((p) => [p.id, ...cats.childrenOf(p.id).map((c) => c.id)]),
    [expenseParents, cats],
  );
  const conflicts = useMemo(
    () => categoryConflicts(conflictCandidates, otherBudgets, cats),
    [conflictCandidates, otherBudgets, cats],
  );
  const ownFamily = useMemo(() => budgetFamily(catIds, cats), [catIds, cats]);
  // #374: a main whose subs are partly claimed elsewhere is still pickable — it takes the free subs
  const wholeMainOwner = (parentId: string) => otherBudgets.find((b) => b.catIds.includes(parentId))?.name;
  const freeSubsOf = (parentId: string) => cats.childrenOf(parentId).filter((sub) => !conflicts.get(sub.id)).map((sub) => sub.id);
  const claimedSubsOf = (parentId: string) => cats.childrenOf(parentId).filter((sub) => !!conflicts.get(sub.id)).length;

  const toggleCat = (id: string) =>
    setCatIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleMain = (parentId: string) => {
    if (catIds.includes(parentId)) {
      setCatIds((prev) => prev.filter((x) => x !== parentId));
      return;
    }
    if (claimedSubsOf(parentId) === 0) {
      const subIds = new Set(cats.childrenOf(parentId).map((sub) => sub.id));
      setCatIds((prev) => [...prev.filter((x) => !subIds.has(x)), parentId]);
      return;
    }
    const free = freeSubsOf(parentId);
    const allFree = free.length > 0 && free.every((id) => catIds.includes(id));
    setCatIds((prev) => (allFree ? prev.filter((x) => !free.includes(x)) : [...new Set([...prev, ...free])]));
  };

  // an amount nobody typed over is the stored one, also while the space's currency to write it in is still read
  const amountsIn = (money: string): { amountCents: number; periodMaxCents: number } => ({
    amountCents: (editing && !amountTyped ? editing.amountCents : fieldCents(amount, money, lang)) ?? Number.NaN,
    // #534: the maximum is the most a period may hold — one that leaves nothing above the amount would pile nothing up
    periodMaxCents: (editing && !carryCapTyped ? periodMaxOf(editing) : fieldCents(carryCap, money, lang)) ?? Number.NaN,
  });
  const { amountCents, periodMaxCents } = amountsIn(currency);
  const capped = carryOver && carryMode === 'cap';
  const amountsFit = (sums: { amountCents: number; periodMaxCents: number }): boolean =>
    sums.amountCents >= 0 && (!capped || sums.periodMaxCents > sums.amountCents);
  // until the space's currency is known, a typed amount and a stored one cannot be held against each other: the save does it
  const amountsPass = space ? amountsFit({ amountCents, periodMaxCents }) : amountCents >= 0;
  const valid = name.trim().length > 0 && catIds.length > 0 && !!anchor && amountsPass;
  const [attempted, setAttempted] = useState(false);
  const { failed, save: saveForm } = useFormSave('budget-save', fill.opening);
  // a budget set to nothing is one: the category is not to be spent on at all
  const amountWrong = amountCents >= 0 ? null : amountProblem(amount, { currency, lang, allows: 'zeroToo' });
  const capWrong = periodMaxCents > amountCents ? null : (amountProblem(carryCap, { currency, lang }) ?? 'range');
  const [blockerField, blockerText] = ((): [string, string] => {
    if (!attempted || valid) return ['', ''];
    if (!name.trim()) return ['name', t('form.needName')];
    if (amountWrong) return ['amount', amountSays(t, amountWrong)];
    if (catIds.length === 0) return ['cats', t('form.needCategory')];
    if (!anchor) return ['anchor', t('form.needFields')];
    return ['carrycap', amountSays(t, capWrong, t('budgets.carryCapNeedsRoom'))];
  })();
  const draft: StoredBudget = { name, icon, amount, every, anchor, resetDayText, catIds, carryOver, carryMode, carryPeriods, carryCap, notifyAtPct };
  const formDirty = (Object.keys(draft) as (keyof StoredBudget)[]).some((field) => JSON.stringify(draft[field]) !== JSON.stringify(stored[field]));
  const { guardedBack, sheet: discardSheet } = useDiscardGuard(formDirty);

  const write = async () => {
    if (awaited) return false;
    // a budget is kept in its space's currency: a save made before the space is read waits for it
    const sums = amountsIn(space?.currency ?? (await store.get('space', spaceId))?.currency ?? 'EUR');
    if (!amountsFit(sums)) {
      setAttempted(true);
      return false;
    }
    const resetDay = Math.min(28, Math.max(1, Number(resetDayText) || 0));
    return ops.save(editing?.id ?? null, {
      name: name.trim(),
      icon,
      amountCents: sums.amountCents,
      every,
      anchor,
      // null, never undefined: JSON drops an undefined field, so a choice taken back would not reach the other devices
      resetDay: every === 'month' && resetDayText.trim() ? resetDay : null,
      catIds,
      carryOver: carryOver ? 1 : 0,
      carryMode: carryOver ? carryMode : null,
      carryPeriods: carryOver && carryMode === 'periods' ? Math.max(1, carryPeriods) : null,
      carryCapCents: capped ? carryCapFor(sums.periodMaxCents, sums.amountCents) : null,
      notifyAtPct: notifyAtPct || null,
      active: editing?.active ?? 1,
    });
  };
  const leave = () => (editing ? navigate({ to: '/budgets/$budgetId', params: { budgetId: editing.id }, replace: true }) : navigate({ to: '/budgets', replace: true }));

  const removeBudget = () => {
    if (!editing) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    void saveForm(
      () => ops.remove(editing.id),
      () => navigate({ to: '/budgets', replace: true }),
    );
  };

  const renderCatRow = (id: string, indent: boolean) => {
    const cat = cats.byId(id);
    const isMain = !indent;
    // #374: a main is blocked only when another budget holds the WHOLE main; claimed subs just stay out of the tick
    const conflictOwner = isMain ? wholeMainOwner(id) : conflicts.get(id);
    const coveredByMain = !catIds.includes(id) && ownFamily.has(id);
    const disabled = !!conflictOwner || coveredByMain;
    const free = isMain ? freeSubsOf(id) : [];
    // #374 r2 (user ss): a main whose subs another budget partly holds is never ticked in full — it reads half, all free subs picked or not
    const checked = catIds.includes(id) || coveredByMain;
    const half = isMain && !checked && free.some((sub) => catIds.includes(sub));
    const tick = tickStateOf(checked, half);
    // the row labels a native checkbox that wears the house tick and lends the row its focus ring (m-focus-card);
    // a disabled row takes no press, as the disabled button did
    return (
      <label
        key={id}
        className={`m-tap m-focus-card relative flex w-full items-center gap-3 border-b border-line-2 bg-transparent py-2.5 text-left last:border-0 ${indent ? 'pl-8' : 'pl-1'} ${disabled ? 'opacity-45 active:transform-none data-pressed:transform-none' : ''}`}
      >
        <input
          type="checkbox"
          data-testid={`budget-cat-${id}`}
          data-state={tick}
          data-quiet-focus
          ref={halfRef(tick === 'half')}
          checked={tick === 'checked'}
          disabled={disabled}
          onChange={() => (isMain ? toggleMain(id) : toggleCat(id))}
          onKeyDown={enterToggles}
          className="sr-only"
        />
        <ChoiceMark of="several" on={tick} />
        <Icon name={cat.icon} size={16} color={cat.color ?? cats.byId(cat.parentId)?.color ?? 'var(--m-ink-3)'} />
        <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{catName(cat, t)}</span>
        {conflictOwner && (
          <span className="shrink-0 rounded-full bg-bg-2 px-2 py-0.5 text-[10px] font-medium text-ink-3" data-testid={`budget-cat-conflict-${id}`}>
            {t('budgets.inBudget', { name: conflictOwner })}
          </span>
        )}
      </label>
    );
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-budget-form">
      <AppBar
        title={editing ? t('budgets.edit') : t('budgets.new')}
        leading={
          <IconButton label={t('action.back')} testId="budgetform-back" onClick={guardedBack}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
      />
      {discardSheet}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="flex flex-col gap-3 pt-1">
          {/* #534: the name comes first: an icon search on top read as the thing to fill in */}
          <input
            data-testid="budgetform-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('budgets.namePlaceholder')}
            className="h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3"
          />
          <FormBlockerNote show={blockerField === 'name'} text={blockerText} testId="budgetform-blocker" />

          <div className="m-cap px-1">{t('budgets.icon')}</div>
          <IconPicker value={icon} onChange={setIcon} featured={BUDGET_ICONS} query={iconQuery} onQuery={setIconQuery} testIdPrefix="budgetform-icon" />

          <div className="m-cap px-1">{t('budgets.amount')}</div>
          <AmountInput
            testId="budgetform-amount"
            entry="decimal"
            currency={currency}
            label={t('budgets.amount')}
            invalid={blockerField === 'amount'}
            value={amount}
            onValue={setAmount}
            placeholder={amountPlaceholder(currency, lang)}
            className="h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[15px] text-ink outline-none placeholder:text-ink-3"
          />
          <FormBlockerNote show={blockerField === 'amount'} text={blockerText} testId="budgetform-blocker" />

          <div className="m-cap px-1">{t('budgets.cadence')}</div>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['week', 'budgets.everyWeek'],
                ['2weeks', 'budgets.every2Weeks'],
                ['month', 'budgets.everyMonth'],
                ['period', 'budgets.everyPeriod'],
              ] as const
            ).map(([value, labelKey]) => (
              <Chip key={value} testId={`budgetform-every-${value}`} selected={every === value} onClick={() => setEvery(value)}>
                {t(labelKey)}
              </Chip>
            ))}
          </div>
          <label className="flex items-center gap-3 text-[13px] text-ink-2">
            {t('budgets.anchor')}
            <input
              data-testid="budgetform-anchor"
              type="date"
              value={anchor}
              onChange={(e) => setAnchor(e.target.value)}
              className="h-10 rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none"
            />
          </label>
          <FormBlockerNote show={blockerField === 'anchor'} text={blockerText} testId="budgetform-blocker" />
          {every === 'month' && (
            <label className="flex flex-wrap items-center gap-3 text-[13px] text-ink-2">
              {t('budgets.resetDay')}
              <input
                data-testid="budgetform-resetday"
                type="number"
                inputMode="numeric"
                min={1}
                max={28}
                value={resetDayText}
                onChange={(e) => setResetDayText(e.target.value)}
                onBlur={() => {
                  if (!resetDayText.trim()) return;
                  setResetDayText(String(Math.min(28, Math.max(1, Number(resetDayText) || 1))));
                }}
                placeholder={String(Number(anchor.slice(8, 10)) || 1)}
                className="h-10 w-20 rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none placeholder:text-ink-3"
              />
              <span className="text-[11px] text-ink-3">{t('budgets.resetDayHint')}</span>
            </label>
          )}
          {every === 'period' && (
            <p className="px-1 text-[11px] text-ink-3" data-testid="budgetform-period-note">
              {t('budgets.everyPeriodNote')}
            </p>
          )}

          <div className="m-cap px-1">
            {t('screen.categories')} · {catIds.length}
          </div>
          <SearchField
            testId="budgetform-cat-search"
            value={catQuery}
            onChange={setCatQuery}
            placeholder={t('cats.searchPlaceholder')}
            height="h-10"
            textSize="text-[14px]"
          />
          <div className="rounded-card border border-line bg-surface px-3 py-1" data-testid="budgetform-cats">
            {expenseParents.map((parent) => {
              const q = catQuery.trim().toLowerCase();
              const subs = cats.childrenOf(parent.id);
              const matches = (id: string) => !q || catName(cats.byId(id), t).toLowerCase().includes(q);
              const anySub = subs.some((sub) => matches(sub.id));
              if (q && !matches(parent.id) && !anySub) return null;
              const open = q ? true : openCats.has(parent.id);
              return (
                <div key={parent.id}>
                  <div className="flex items-center">
                    <button
                      data-testid={`budgetform-fold-${parent.id}`}
                      aria-expanded={open}
                      onClick={() =>
                        setOpenCats((prev) => {
                          const next = new Set(prev);
                          if (next.has(parent.id)) next.delete(parent.id);
                          else next.add(parent.id);
                          return next;
                        })
                      }
                      className="m-tap flex h-9 w-7 shrink-0 items-center justify-center border-none bg-transparent text-ink-3"
                    >
                      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} />
                    </button>
                    <div className="min-w-0 flex-1">{renderCatRow(parent.id, false)}</div>
                  </div>
                  <Collapse open={open}>
                    <div>{subs.filter((sub) => matches(sub.id) || matches(parent.id)).map((sub) => renderCatRow(sub.id, true))}</div>
                  </Collapse>
                </div>
              );
            })}
          </div>
          <FormBlockerNote show={blockerField === 'cats'} text={blockerText} testId="budgetform-blocker" />

          <button
            data-testid="budgetform-carry"
            onClick={() => setCarryOver((v) => !v)}
            className="m-tap flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] text-ink">{t('budgets.carryOver')}</span>
              <span className="block text-[11px] text-ink-3">{t('budgets.carryHint')}</span>
            </span>
            <span className={`flex h-6 w-10 items-center rounded-full p-0.5 transition-colors ${carryOver ? 'justify-end bg-accent' : 'justify-start bg-ink-4'}`}>
              <span className="h-5 w-5 rounded-full bg-surface shadow" />
            </span>
          </button>
          {carryOver && (
            <div className="flex flex-wrap items-center gap-2 px-1">
              <Chip testId="budgetform-carrymode-periods" selected={carryMode === 'periods'} onClick={() => setCarryMode('periods')}>
                {t('budgets.carryPeriods')}
              </Chip>
              <Chip testId="budgetform-carrymode-cap" selected={carryMode === 'cap'} onClick={() => setCarryMode('cap')}>
                {t('budgets.carryCap')}
              </Chip>
              {carryMode === 'periods' ? (
                <input
                  data-testid="budgetform-carryperiods"
                  type="number"
                  min={1}
                  max={52}
                  value={carryPeriodsText}
                  onChange={(e) => setCarryPeriodsText(e.target.value)}
                  onBlur={() => {
                    const clamped = Math.min(52, Math.max(1, Number(carryPeriodsText) || 1));
                    setCarryPeriods(clamped);
                    setCarryPeriodsText(String(clamped));
                  }}
                  className="h-10 w-20 rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none"
                />
              ) : (
                <AmountInput
                  testId="budgetform-carrycap"
                  entry="decimal"
                  currency={currency}
                  label={t('budgets.carryCap')}
                  invalid={blockerField === 'carrycap'}
                  wrapClassName="w-36"
                  value={carryCap}
                  onValue={setCarryCap}
                  placeholder={amountPlaceholder(currency, lang)}
                  className="h-10 w-full rounded-input border border-line bg-surface px-3 font-mono text-[14px] text-ink outline-none placeholder:text-ink-3"
                />
              )}
              <FormBlockerNote show={blockerField === 'carrycap'} text={blockerText} testId="budgetform-carrycap-blocker" />
              <p className="w-full text-[11px] text-ink-3" data-testid="budgetform-carry-explain">
                {carryMode === 'periods' ? t('budgets.carryPeriodsExplain', { n: Math.max(1, Number(carryPeriodsText) || 1) }) : t('budgets.carryCapExplain')}
              </p>
            </div>
          )}

          {/* #534: with notifications off a warning never arrives: the choice rests (a stored one is kept), the info says why */}
          <div className="m-cap flex flex-wrap items-center gap-1.5 px-1">
            {t('budgets.notify')}
            {push !== 'on' && push !== null && <InfoHint text={t(NOTIFY_BLOCKED[push])} testId="budgetform-notify-why" />}
          </div>
          <div className="flex flex-wrap gap-2">
            {[0, 80, 90, 100].map((pct) => (
              <Chip
                key={pct}
                testId={`budgetform-notify-${pct}`}
                selected={notifyAtPct === pct}
                disabled={push !== 'on'}
                onClick={() => setNotifyAtPct(pct)}
              >
                {pct === 0 ? t('recurring.notifyOff') : `${pct}%`}
              </Chip>
            ))}
          </div>

          <ReadOnlyNote testId="budgetform-readonly-note" />
          <WriteFailedNote show={failed} testId="budgetform-save-failed" />
          <Button
            data-testid="budgetform-save"
            disabled={!canEdit || awaited}
            onClick={() => {
              if (!valid) {
                setAttempted(true);
                return;
              }
              void saveForm(write, leave);
            }}
          >
            {budgetId ? t('action.save') : t('action.create')}
          </Button>
          {editing && canEdit && (
            <Button variant="danger" data-testid="budgetform-delete" onClick={removeBudget}>
              {confirmDelete ? t('action.confirm') : t('action.delete')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
