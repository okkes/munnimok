import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import { RESTORED_KEY, readRestoredNotice } from '@/sync/generation';
import type { RestoredNotice as Told } from '@/sync/generation';
import { countHeld } from '@/sync/heldChoice';
import { Button } from '@/ui/Button';
import { Sheet } from '@/ui/Sheet';
import { useData } from './data';

/** each by its name, and one line for all that have none */
const named = (names: readonly string[], say: (name: string) => string, unnamed: string): string[] => [
  ...names.filter(Boolean).map(say),
  ...(names.some((name) => !name) ? [unnamed] : []),
];

const counted = (n: number, one: string, many: string): string[] => {
  if (n === 0) return [];
  return [n === 1 ? one : many];
};

/** the server was set back on purpose: what waits for the person first, it is the one thing to act on */
const setBackLines = (told: Told, held: number, t: TFunc): string[] => [
  ...counted(held, t('restored.heldOne'), t('restored.held', { n: held })),
  ...counted(told.taken, t('restored.backOne'), t('restored.back', { n: told.taken })),
  ...named(told.removed, (name) => t('restored.removed', { name }), t('restored.removedUnnamed')),
];

const recoveredLines = (told: Told, t: TFunc): string[] => [
  ...counted(told.sent, t('restored.sentOne'), t('restored.sent', { n: told.sent })),
  ...named(told.kept, (name) => t('restored.kept', { name }), t('restored.keptUnnamed')),
];

const linesOf = (told: Told, held: number, t: TFunc): string[] => [
  ...(told.mode === 'rollback' ? setBackLines(told, held, t) : recoveredLines(told, t)),
  ...(told.checkAccess ? [t('restored.access')] : []),
];

// #829: the server was put back from a backup and this device settled its copy against it; said once, and only where
// something of the person's was sent back, kept apart, taken away or waits for their word. Kept in meta until seen, so
// a restart still shows it
export function RestoredNotice() {
  const { t } = useLang();
  const { store } = useData();
  const notice = useQuery(store, () => readRestoredNotice(store), [store], null);
  const held = useQuery(store, () => countHeld(store), [store], 0);
  const navigate = useNavigate();
  const dismiss = () => void store.metaDelete(RESTORED_KEY);
  const leaveFor = (to: '/settings/sync' | '/spaces') => {
    dismiss();
    void navigate({ to });
  };
  const back = notice?.mode === 'rollback';
  const waits = back && held > 0;
  const toSpaces = notice?.checkAccess === true;
  const lines = notice ? linesOf(notice, held, t) : [];
  return (
    <Sheet open={lines.length > 0} onOpenChange={(next) => !next && dismiss()} title={t(back ? 'restored.backTitle' : 'restored.title')} size="compact">
      {lines.length > 0 && (
        <div className="flex flex-col gap-3 pt-1" data-testid="server-restored-sheet">
          {lines.map((line) => (
            <p key={line} className="text-[14px] leading-relaxed text-ink-2">
              {line}
            </p>
          ))}
          {waits && (
            <Button data-testid="server-restored-to-sync" onClick={() => leaveFor('/settings/sync')}>
              {t('restored.toSync')}
            </Button>
          )}
          {toSpaces && (
            <Button data-testid="server-restored-to-spaces" variant={waits ? 'outline' : 'primary'} onClick={() => leaveFor('/spaces')}>
              {t('restored.toSpaces')}
            </Button>
          )}
          <Button data-testid="server-restored-ok" variant={waits || toSpaces ? 'outline' : 'primary'} onClick={dismiss}>
            {t('action.done')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}
