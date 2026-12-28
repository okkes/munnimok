import { ScrollRow } from '@/ui/ScrollRow';
import { downscaleImage, ownPicture } from '@/lib/image';
import { usePictureSource } from '@/ui/PictureSource';
import { attachScrollMemory } from '@/lib/scrollMemory';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useCanEdit } from '@/app/useCanEdit';
import { ReadOnlyNote } from '@/features/spaces/ReadOnlyNote';
import { useRateBook } from '@/application/fxBook';
import { useGoalOps, useGoals } from '@/application/goals';
import { parseLocalDate } from '@/application/planningModel';
import { useSpaceAccounts } from '@/application/transactions';
import { localToday } from '@/application/recurring';
import { goalOverview, goalProgress, monthsLeft, paceCentsPerPeriod, periodUnitKey, poolAccounts } from '@/domain/goals';
import type { GoalRow, SpaceRow } from '@/db/types';
import type { SpaceAccount } from '@/db/joined';
import { amountProblem, amountSays } from '@/lib/amountProblem';
import { amountPlaceholder, centsToInput, fieldCents } from '@/lib/money';
import { NotCountedNote, markEstimated } from '@/features/currency/NotCountedNote';
import { useDisplayMoney } from '@/features/currency/useDisplayMoney';
import { HelpButton } from '@/features/help/HelpButton';
import { IntroCard } from '@/features/help/IntroCard';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { useFormField, useFormFill } from '@/ui/formFill';
import { WriteFailedNote, useFormSave, useWriteFailure } from '@/ui/WriteFailedNote';
import { TickInput } from '@/ui/ChoiceMark';
import { Icon } from '@/ui/Icon';
import { IconPicker } from '@/ui/IconPicker';
import { ProgressBar, Tile } from '@/ui/primitives';
import { Sheet } from '@/ui/Sheet';
import { WebcamCaptureSheet, useWebcamDoor } from '@/ui/WebcamCaptureSheet';
import { AmountInput } from '@/ui/AmountInput';

export const GOAL_ICONS = ['home-outline', 'car-outline', 'airplane', 'shield-check-outline', 'laptop', 'ring', 'sail-boat', 'school-outline'] as const;

/** bundled, offline-ready goal covers (public/goals/*.jpg, Unsplash license) — saving-for themes, not event scenes */
export const GOAL_PICTURES = [
  '/goals/house.jpg',
  '/goals/car.jpg',
  '/goals/travel.jpg',
  '/goals/savings.jpg',
  '/goals/education.jpg',
  '/goals/wedding-fund.jpg',
  '/goals/gadget.jpg',
  '/goals/retirement.jpg',
  '/goals/renovation.jpg',
  '/goals/bike.jpg',
] as const;

export function GoalFormSheet({ initial, onClose }: Readonly<{ initial: GoalRow | 'new' | null; onClose: () => void }>) {
  const { t, lang } = useLang();
  const ops = useGoalOps();
  const { store, spaceId } = useData();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  // a goal's target is kept in its space's currency
  const currency = space?.currency ?? 'EUR';
  const editing = initial !== 'new' && initial !== null ? initial : null;
  const storedTarget = editing?.targetCents && space ? centsToInput(editing.targetCents, space.currency, lang) : '';
  const fill = useFormFill(initial === null ? null : (editing?.id ?? 'new'));
  const [name, setName] = useFormField(fill, editing?.name ?? '');
  const [icon, setIcon] = useFormField<string>(fill, editing?.icon ?? GOAL_ICONS[0]);
  const [iconQuery, setIconQuery] = useFormField(fill, '');
  const [picture, setPicture] = useFormField<string | null>(fill, editing?.picture ?? null);
  const [target, setTarget, targetTyped] = useFormField(fill, storedTarget);
  const [targetDate, setTargetDate] = useFormField(fill, editing?.targetDate ?? '');
  const [confirmDelete, setConfirmDelete] = useFormField(fill, false);
  // #195: tappable — an invalid tap names the blocker
  const [attempted, setAttempted] = useFormField(fill, false);
  const { failed, save: saveForm } = useFormSave('goal-save', fill.opening);

  const uploadRef = useRef<HTMLInputElement>(null);
  const webcamDoor = useWebcamDoor();
  const [webcamOpen, setWebcamOpen] = useState(false);
  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    // wide enough for the hero, small enough to sync as a field
    setPicture(await downscaleImage(file, 1080, 0.72));
  };

  const { pick: pickPhoto, sheet: pictureSheet } = usePictureSource((file) => void onUpload(file), () => uploadRef.current?.click(), name.trim());

  // a target nobody typed over is the stored one, also while the currency to write it in is still read
  const targetIn = (money: string): number | null => (editing && !targetTyped ? editing.targetCents : fieldCents(target, money, lang));
  const nameMissing = name.trim().length === 0;
  const storedStands = !!editing && !targetTyped && editing.targetCents > 0;
  const targetWrong = storedStands ? null : amountProblem(target, { currency, lang });
  const valid = !nameMissing && !targetWrong;

  const write = async () => {
    // a save made before the space is read waits for its currency
    const savedCents = targetIn(space?.currency ?? (await store.get('space', spaceId))?.currency ?? 'EUR');
    if (!savedCents || savedCents <= 0) {
      setAttempted(true);
      return false;
    }
    return ops.save(editing?.id ?? null, {
      name: name.trim(),
      icon,
      // null, never undefined: JSON drops an undefined field, so a picture or deadline taken off would not reach the other devices
      picture,
      targetCents: savedCents,
      targetDate: targetDate || null,
      allocatedCents: editing?.allocatedCents ?? 0,
      archived: editing?.archived ?? 0,
    });
  };

  const removeGoal = () => {
    if (!editing) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    void saveForm(() => ops.remove(editing.id), onClose);
  };

  const dirty =
    initial !== null &&
    (name !== (editing?.name ?? '') ||
      target !== storedTarget ||
      targetDate !== (editing?.targetDate ?? ''));

  return (
    <>
    <Sheet open={initial !== null} onOpenChange={(open) => !open && onClose()} title={editing ? t('goals.edit') : t('goals.new')} size="tall" dirty={dirty}>
      <div className="flex flex-col gap-3 pt-1">
        <ScrollRow testId="goalform-pictures">
          <button
            data-testid="goalform-pic-none"
            onClick={() => setPicture(null)}
            className={`m-tap flex h-14 w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border text-[10px] ${
              picture === null ? 'border-accent bg-accent-soft text-accent-deep' : 'border-line bg-surface text-ink-3'
            }`}
          >
            <Icon name="image-off-outline" size={16} />
            {t('goals.noPicture')}
          </button>
          <button
            data-testid="goalform-upload"
            onClick={pickPhoto}
            className="m-tap flex h-14 w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line bg-surface text-[10px] text-ink-3"
          >
            <Icon name="image-plus" size={16} />
            {t('events.uploadPicture')}
          </button>
          {webcamDoor && (
            <button
              data-testid="goalform-webcam"
              onClick={() => setWebcamOpen(true)}
              className="m-tap flex h-14 w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line bg-surface text-[10px] text-ink-3"
            >
              <Icon name="camera-outline" size={16} />
              {t('webcam.use')}
            </button>
          )}
          {GOAL_PICTURES.map((candidate) => (
            <button
              key={candidate}
              data-testid={`goalform-pic-${candidate.split('/').pop()?.replace('.jpg', '')}`}
              onClick={() => setPicture(candidate)}
              className={`m-tap h-14 w-20 shrink-0 overflow-hidden rounded-xl border-2 p-0 ${
                picture === candidate ? 'border-accent' : 'border-transparent'
              }`}
            >
              <img src={candidate} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
        </ScrollRow>
        {picture?.startsWith('data:') && (
          <div className="overflow-hidden rounded-xl border-2 border-accent" data-testid="goalform-uploaded">
            <img src={picture} alt="" className="h-16 w-full object-cover" />
          </div>
        )}
        {pictureSheet}
        <input ref={uploadRef} type="file" accept="image/*" className="hidden" data-testid="goalform-upload-input" onChange={(e) => void onUpload(e.target.files?.[0])} />

        <IconPicker value={icon} onChange={setIcon} featured={GOAL_ICONS} query={iconQuery} onQuery={setIconQuery} testIdPrefix="goalform-icon" />
        <input
          data-testid="goalform-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('goals.namePlaceholder')}
          aria-invalid={attempted && nameMissing}
          className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && nameMissing)}`}
        />
        <FormBlockerNote show={attempted && nameMissing} text={t('form.needName')} testId="goalform-save-blocker" />
        <div className="m-cap px-1">{t('goals.target')}</div>
        <AmountInput
          testId="goalform-target"
          entry="decimal"
          currency={currency}
          label={t('goals.target')}
          value={target}
          onValue={setTarget}
          placeholder={amountPlaceholder(currency, lang)}
          invalid={attempted && !!targetWrong}
          className={`h-12 w-full rounded-input border border-line bg-surface px-4 font-mono text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && !!targetWrong)}`}
        />
        <FormBlockerNote show={attempted && !nameMissing} text={amountSays(t, targetWrong)} testId="goalform-save-blocker" />
        <label className="flex items-center gap-3 text-[13px] text-ink-2">
          {t('goals.targetDate')}
          <input
            data-testid="goalform-date"
            type="date"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value)}
            className="h-10 min-w-0 flex-1 appearance-none rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none"
          />
        </label>
        <ShortTermNote targetDate={targetDate} />
        <WriteFailedNote show={failed} testId="goalform-save-failed" />
        <Button
          data-testid="goalform-save"
          onClick={() => {
            if (!valid) {
              setAttempted(true);
              return;
            }
            void saveForm(write, onClose);
          }}
        >
          {editing ? t('action.save') : t('action.create')}
        </Button>
        {editing && (
          <Button variant="danger" data-testid="goalform-delete" onClick={removeGoal}>
            {confirmDelete ? t('action.confirm') : t('action.delete')}
          </Button>
        )}
      </div>
    </Sheet>
    <WebcamCaptureSheet open={webcamOpen} onOpenChange={setWebcamOpen} onCapture={(file) => void onUpload(file)} />
    </>
  );
}

/** #368: short-term money belongs in the plan — goals are the long game */
function ShortTermNote({ targetDate }: Readonly<{ targetDate: string }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const months = targetDate ? monthsLeft({ targetDate }, localToday()) : null;
  if (months === null || months > 3) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 rounded-card bg-bg-2 px-3 py-2 text-[12px] leading-snug text-ink-2" data-testid="goalform-shortterm">
      {t('goals.shortTermHint')}
      <button
        data-testid="goalform-shortterm-go"
        onClick={() => void navigate({ to: '/planning' })}
        className="m-tap border-none bg-transparent p-0 font-medium text-accent-deep"
      >
        {t('goals.shortTermGo')}
      </button>
    </p>
  );
}

/** #368: every savings account counts until the person picks; the pick is a synced space fact */
function GoalPoolCard({
  accounts,
  space,
  money,
  onToggle,
}: Readonly<{
  accounts: readonly SpaceAccount[];
  space: SpaceRow | undefined;
  money: (cents: number) => string;
  onToggle: (accountId: string) => void;
}>) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const candidates = accounts.filter((a) => a.deleted === 0 && a.type === 'savings' && a.archived !== 1);
  const pool = new Set(poolAccounts(candidates, space).map((a) => a.id));
  return (
    <div className="mt-3 rounded-card border border-line bg-surface" data-testid="goals-pool">
      <button
        data-testid="goals-pool-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3 text-left"
      >
        <Icon name="piggy-bank-outline" size={18} color="var(--m-ink-3)" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium text-ink">{t('goals.poolTitle')}</span>
          <span className="block text-[12px] text-ink-3">{t('goals.poolCount', { n: pool.size, total: candidates.length })}</span>
        </span>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} color="var(--m-ink-4)" />
      </button>
      {open && (
        <div className="border-t border-line-2 px-4 pt-2 pb-3">
          <p className="pb-2 text-[12px] leading-snug text-ink-3">{t('goals.poolSub')}</p>
          {candidates.length === 0 && (
            <p className="text-[12px] text-ink-3" data-testid="goals-pool-empty">
              {t('goals.poolEmpty')}
            </p>
          )}
          {candidates.map((a) => (
            <label key={a.id} className="flex items-center gap-2 py-1.5 text-[13px]">
              <TickInput
                data-testid={`goalpool-acct-${a.id}`}
                checked={pool.has(a.id)}
                onChange={() => onToggle(a.id)}
              />
              <span className="min-w-0 flex-1 truncate text-ink">{a.name}</span>
              <span className="m-num text-ink-3">{money(a.balanceCents)}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export function GoalsScreen() {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const { store, repo, spaceId } = useData();
  const goals = useGoals();
  const accounts = useSpaceAccounts();
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const currency = space?.currency ?? 'EUR';
  const [formInitial, setFormInitial] = useState<GoalRow | 'new' | null>(null);
  const canEdit = useCanEdit(); // #505

  const poolFailure = useWriteFailure('goal-pool');
  const { fmt, fmtSensitive, hideSensitive } = useDisplayMoney();
  const money = (cents: number) => fmt(cents, currency);
  // #530: the savings, what each goal holds and what is still to go hide with the sensitive figures; targets and paces stay
  const balance = (cents: number) => fmtSensitive(cents, currency);
  const book = useRateBook();
  const overview = goalOverview(goals ?? [], accounts ?? [], { currency, book }, space);
  const negative = overview.unallocatedCents < 0;
  const today = localToday();
  // #368: which savings accounts feed the goals — the row is read FRESH
  // (two quick ticks from a render-stale object dropped the first write)
  const togglePoolAccount = async (accountId: string) => {
    const live = await store.get('space', spaceId);
    if (!live) return;
    const current = live.goalPoolAccountIds ?? poolAccounts(accounts ?? [], undefined).map((a) => a.id);
    const next = current.includes(accountId) ? current.filter((id) => id !== accountId) : [...current, accountId];
    await repo.upsert('space', spaceId, spaceId, { goalPoolAccountIds: next });
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-goals">
      <AppBar
        title={t('goals.title')}
        leading={
          <IconButton label={t('action.back')} testId="goals-back" onClick={() => window.history.back()}>
            <Icon name="arrow-left" size={22} />
          </IconButton>
        }
        trailing={
          <>
            <HelpButton tourId="goals" />
            {canEdit && (
              <IconButton label={t('goals.new')} testId="goals-add" onClick={() => setFormInitial('new')}>
                <Icon name="plus" size={22} />
              </IconButton>
            )}
          </>
        }
      />
      <div ref={(el) => attachScrollMemory(el, 'goals')} className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <IntroCard tourId="goals" />
        <ReadOnlyNote className="mb-2.5" testId="goals-readonly-note" />
        {/* negative unallocated is the rebalance signal; held back until both sides loaded so it never flashes €0 */}
        {goals && accounts && (
          <div className="rounded-card border border-line bg-surface p-4" data-testid="goals-overview">
            <div className="grid grid-cols-3 gap-3">
              {(
                [
                  ['goals.saved', overview.savedCents, 'var(--m-ink)'],
                  ['goals.allocated', overview.allocatedCents, 'var(--m-accent-deep)'],
                  ['goals.unallocated', overview.unallocatedCents, negative ? 'var(--m-negative)' : 'var(--m-ink)'],
                ] as const
              ).map(([key, cents, color]) => (
                <div key={key} data-testid={`goals-overview-${key.slice('goals.'.length)}`}>
                  <div className="text-[10px] font-semibold tracking-wide text-ink-3 uppercase">{t(key)}</div>
                  <div className="mt-0.5 font-mono text-[15px] font-semibold" style={{ color }}>
                    {/* what is allocated is the space's own money; the pool's figures hold the converted balances */}
                    {markEstimated(balance(cents), overview.estimated && key !== 'goals.allocated')}
                  </div>
                </div>
              ))}
            </div>
            <NotCountedNote count={overview.missing.length} testId="goals-not-counted" className="mt-2" />
            {negative && (
              <p className="mt-3 flex items-center gap-1.5 text-[12px] text-negative" data-testid="goals-negative-note">
                <Icon name="alert-circle-outline" size={14} />
                {t('goals.negativeNote', { amount: balance(-overview.unallocatedCents) })}
              </p>
            )}
            {/* #455: savings that shrank because a reached goal was bought — the way out is cashing it out */}
            {negative && goals.some((g) => g.archived !== 1 && g.allocatedCents >= g.targetCents) && (
              <p className="mt-1 text-[12px] leading-snug text-ink-3" data-testid="goals-cashout-hint">
                {t('goals.negativeCashOutHint')}
              </p>
            )}
          </div>
        )}
        {goals && accounts && (
          <div inert={canEdit ? undefined : true}>
            <GoalPoolCard accounts={accounts} space={space} money={balance} onToggle={(id) => void poolFailure.run(() => togglePoolAccount(id))} />
            <WriteFailedNote show={poolFailure.failed} testId="goals-pool-failed" className="mt-1" />
          </div>
        )}

        <div className="flex flex-col gap-2.5 pt-3">
          {(goals ?? []).map((goal) => {
            const progress = goalProgress(goal);
            const pace = paceCentsPerPeriod(goal, space, today);
            const reached = goal.allocatedCents >= goal.targetCents;
            const toGo = t('goals.toGo', { amount: balance(goal.targetCents - goal.allocatedCents) });
            let subtitle = toGo;
            if (goal.cashOut) {
              const date = parseLocalDate(goal.cashOut.date).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });
              subtitle = t('goals.cashedOutOn', { date });
            } else if (reached) subtitle = t('goals.reached');
            else if (pace !== null) subtitle = `${toGo} · ${t('goals.pace', { amount: money(pace), unit: t(periodUnitKey(space?.periodType)) })}`;
            return (
              <button
                key={goal.id}
                data-testid={`goal-card-${goal.id}`}
                onClick={() => void navigate({ to: '/goals/$goalId', params: { goalId: goal.id } })}
                className={`m-tap w-full rounded-card border border-line bg-surface p-4 text-left ${goal.archived === 1 ? 'opacity-60' : ''}`}
              >
                <div className="flex items-center gap-3">
                  {ownPicture(goal.picture) ? (
                    <img src={ownPicture(goal.picture)} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover" />
                  ) : (
                    <Tile icon={goal.icon ?? 'flag-outline'} />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[15px] font-semibold text-ink">{goal.name}</span>
                      <span className="m-num shrink-0 text-[13px] font-semibold text-ink">
                        {balance(goal.allocatedCents)} / {money(goal.targetCents)}
                      </span>
                    </span>
                    <span className="block text-[11px] text-ink-3">{subtitle}</span>
                  </span>
                </div>
                {/* beside the visible target a filled bar would give the hidden amount away */}
                <ProgressBar
                  className="mt-3"
                  value={hideSensitive ? 0 : progress}
                  color={reached ? 'var(--m-accent)' : 'var(--m-accent-deep)'}
                />
              </button>
            );
          })}
        </div>
        {goals?.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-6 pt-16 text-center" data-testid="goals-empty">
            <Icon name="flag-outline" size={34} color="var(--m-ink-4)" />
            <p className="text-[14px] font-medium text-ink-2">{t('goals.emptyTitle')}</p>
            <p className="text-[12px] text-ink-3">{t('goals.emptyBody')}</p>
          </div>
        )}
      </div>
      <GoalFormSheet initial={formInitial} onClose={() => setFormInitial(null)} />
    </div>
  );
}
