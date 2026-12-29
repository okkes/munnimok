
import { useParams, useRouter } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { LOCALES, useLang } from '@/i18n';
import { useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import { useSession } from '@/app/session';
import { useMyRole } from './SpaceSharing';
import { ReadOnlyNote } from './ReadOnlyNote';
import type { SpacePeriodType, WeekStart } from '@/db/types';
import { weekStartOf } from '@/lib/weekStart';
import { AppBar, IconButton } from '@/ui/AppBar';
import { HelpButton } from '@/features/help/HelpButton';
import { Icon } from '@/ui/Icon';
import { InfoHint } from '@/ui/InfoHint';
import { Chip } from '@/ui/primitives';
import { useFormField, useFormFill } from '@/ui/formFill';
import { FieldSaveNote, WriteFailedNote, useFieldSave, useWriteFailure } from '@/ui/WriteFailedNote';

export const PERIODS: SpacePeriodType[] = ['month', 'week', 'biweekly'];
export const PERIOD_KEYS = {
  month: 'space.periodMonthly',
  week: 'space.periodWeekly',
  biweekly: 'space.periodBiweekly',
  custom: 'space.periodMonthly',
} as const;

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
export const clampWeekday = (day: number) => Math.min(Math.max(day || 1, 1), 7);
export const weekdayName = (weekday: number, lang: keyof typeof LOCALES) =>
  new Intl.DateTimeFormat(LOCALES[lang], { weekday: 'short' }).format(new Date(2020, 0, 5 + weekday));

/** free while typed, so the "1" can be deleted; brought within a month's days once the field is left */
function MonthDayField({ day, readOnly, onDay }: Readonly<{ day: number; readOnly?: boolean; onDay: (day: number) => Promise<void> }>) {
  const { t } = useLang();
  const fill = useFormFill('month-day');
  const [text, setText] = useFormField(fill, String(day));
  const clamped = Math.min(28, Math.max(1, Math.round(Number(text)) || 1));
  const save = useFieldSave('space-period-day', {
    openOn: fill.opening,
    text: String(clamped),
    stored: String(day),
    write: readOnly ? null : () => onDay(clamped),
    landed: fill.saved,
    startOver: fill.startOver,
  });
  return (
    <div>
      <label className="flex items-center gap-3 text-[13px] text-ink-2">
        {t('space.periodDayLabel')}
        <input
          data-testid="space-period-day"
          type="number"
          min={1}
          max={28}
          value={text}
          disabled={readOnly}
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => {
            save.blur(e);
            if (clamped === day) fill.startOver();
          }}
          className="h-10 w-20 rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none"
        />
      </label>
      <FieldSaveNote save={save} testId="space-period-day-failed" className="mt-1" />
    </div>
  );
}

/** shared by space creation (local draft state) and this screen (writes through to the space row) */
export function PeriodControls({
  periodType,
  periodDay,
  readOnly,
  onChange,
  onMonthDay,
}: Readonly<{
  periodType: SpacePeriodType;
  periodDay: number;
  readOnly?: boolean;
  onChange: (changes: { periodType?: SpacePeriodType; periodDay?: number }) => void;
  /** the typed day: it saves by itself, so a write that failed has to reach its field */
  onMonthDay: (day: number) => Promise<void>;
}>) {
  const { t, lang } = useLang();
  return (
    <>
      {/* wrap: NL/TR labels (Tweewekelijks…) must never widen the page */}
      <div className="flex flex-wrap gap-2">
        {PERIODS.map((p) => (
          <Chip
            key={p}
            className="min-w-[30%] flex-1"
            testId={`space-period-${p}`}
            disabled={readOnly}
            selected={periodType === p}
            onClick={() => onChange({ periodType: p })}
          >
            {t(PERIOD_KEYS[p])}
          </Chip>
        ))}
      </div>

      {periodType === 'month' ? (
        <MonthDayField day={periodDay} readOnly={readOnly} onDay={onMonthDay} />
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((weekday) => (
            <button
              key={weekday}
              data-testid={`space-weekday-${weekday}`}
              disabled={readOnly}
              onClick={() => onChange({ periodDay: weekday })}
              className={`m-tap rounded-full border px-2.5 py-1.5 text-[12px] ${
                clampWeekday(periodDay) === weekday
                  ? 'border-accent bg-accent-soft font-medium text-accent-deep'
                  : 'border-line bg-surface text-ink-2'
              }`}
            >
              {weekdayName(weekday, lang)}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** changes apply immediately: no save button, and LWW makes every tap safe */
export function PeriodSettingsScreen() {
  const { t } = useLang();
  const { store, repo } = useData();
  const identity = useSession((s) => s.identity);
  const { spaceId } = useParams({ strict: false }) as { spaceId: string };
  const router = useRouter();

  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const myRole = useMyRole(spaceId, identity?.kind === 'user');
  const readOnly = myRole === 'reader';

  const periodType: SpacePeriodType = space?.periodType === 'custom' ? 'month' : (space?.periodType ?? 'month');
  const periodDay = space?.periodDay || 1;

  const failure = useWriteFailure('space-period');
  const apply = async (changes: { periodType?: SpacePeriodType; periodDay?: number }) => {
    if (!space || readOnly) return;
    await repo.upsert('space', space.id, space.id, changes);
    void logActivity(store, repo, space.id, 'spaceEdit', space.name);
  };
  const applyWeekStart = async (weekStart: WeekStart) => {
    if (!space || readOnly) return;
    await repo.upsert('space', space.id, space.id, { weekStart });
    void logActivity(store, repo, space.id, 'spaceEdit', space.name);
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-period-settings">
      <AppBar
        title={t('space.periodTitle')}
        leading={
          <IconButton label={t('action.back')} testId="period-back" onClick={() => router.history.back()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
        trailing={<HelpButton tourId="period" />}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        {/* nothing interactable before the space loads — a fast tap must
            never apply against an unloaded row (silent no-op) */}
        {space && (
        <div className="flex flex-col gap-3 pt-1">
          <ReadOnlyNote spaceId={spaceId} testId="period-reader-note" />

          <div className="m-cap flex flex-wrap items-center gap-1.5 px-1">
            {t('space.periodTitle')}
            <InfoHint text={t('period.explain')} testId="period-explain" />
          </div>
          <PeriodControls periodType={periodType} periodDay={periodDay} readOnly={readOnly} onChange={(c) => void failure.run(() => apply(c))} onMonthDay={(day) => apply({ periodDay: day })} />

          {/* #370: the space's first weekday — weekly budgets and week views follow it; new spaces copy the device preference */}
          <div className="m-cap px-1">{t('space.weekStart')}</div>
          <div className="flex flex-wrap gap-2">
            {(['monday', 'sunday'] as const).map((day) => (
              <Chip
                key={day}
                className="min-w-[40%] flex-1"
                testId={`space-weekstart-${day}`}
                disabled={readOnly}
                selected={weekStartOf(space) === day}
                onClick={() => void failure.run(() => applyWeekStart(day))}
              >
                {t(day === 'monday' ? 'weekday.monday' : 'weekday.sunday')}
              </Chip>
            ))}
          </div>
          <p className="px-1 text-[11px] text-ink-3">{t('space.weekStartSub')}</p>

          <WriteFailedNote show={failure.failed} testId="period-failed" />
          <p className="px-1 text-[11px] text-ink-3" data-testid="period-instant-note">
            {t('period.instantNote')}
          </p>
        </div>
        )}
      </div>
    </div>
  );
}
