import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useHeldConnections } from '@/application/connections';
import { useQuery } from '@/db/useQuery';
import { useQuickSyncAsk } from '@/features/connectors/quickSyncAsk';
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
const setBackLines = (told: Told, unsent: number, t: TFunc): string[] => [
  ...counted(unsent, t('restored.heldOne'), t('restored.held', { n: unsent })),
  ...counted(told.taken, t('restored.backOne'), t('restored.back', { n: told.taken })),
  ...named(told.removed, (name) => t('restored.removed', { name }), t('restored.removedUnnamed')),
];

const recoveredLines = (told: Told, t: TFunc): string[] => [
  ...counted(told.sent, t('restored.sentOne'), t('restored.sent', { n: told.sent })),
  ...named(told.kept, (name) => t('restored.kept', { name }), t('restored.keptUnnamed')),
];

/** what waits for the person: changes never sent, and connections of their own on hold */
interface Waiting {
  unsent: number;
  connections: number;
}

const linesOf = (told: Told, waiting: Waiting, t: TFunc): string[] => [
  ...(told.mode === 'rollback' ? setBackLines(told, waiting.unsent, t) : recoveredLines(told, t)),
  ...counted(waiting.connections, t('restored.connectionsOne'), t('restored.connections')),
  ...(told.checkAccess ? [t('restored.access')] : []),
];

// #829: the server was put back from a backup and this device settled its copy against it; said once, and only where
// something of the person's was sent back, kept apart, taken away or waits for their word. Kept in meta until seen, so
// a restart still shows it
export function RestoredNotice() {
  const { t } = useLang();
  const { store } = useData();
  const notice = useQuery(store, () => readRestoredNotice(store), [store], null);
  const unsent = useQuery(store, () => countHeld(store), [store], 0);
  const connections = useHeldConnections().size;
  const navigate = useNavigate();
  const onHome = useRouterState({ select: (s) => s.location.pathname === '/home' });
  const askQuickSync = useQuickSyncAsk((s) => s.ask);
  const dismiss = () => void store.metaDelete(RESTORED_KEY);
  const leaveFor = (to: '/home' | '/settings/sync' | '/spaces') => {
    dismiss();
    void navigate({ to });
  };
  // Home's sync sheet is the one list that holds banks and shops alike
  const leaveForConnections = () => {
    askQuickSync();
    if (onHome) dismiss();
    else leaveFor('/home');
  };
  const back = notice?.mode === 'rollback';
  const lines = notice ? linesOf(notice, { unsent, connections }, t) : [];
  // in the order of the lines they belong to; the first is the one to press
  const doors = [
    { id: 'sync', open: back && unsent > 0, label: t('restored.toSync'), go: () => leaveFor('/settings/sync') },
    { id: 'connections', open: connections > 0, label: t('restored.toConnections'), go: leaveForConnections },
    { id: 'spaces', open: notice?.checkAccess === true, label: t('restored.toSpaces'), go: () => leaveFor('/spaces') },
  ].filter((door) => door.open);
  // no named height: on a phone a fixed one left the last buttons under the edge once every line and door was there
  return (
    <Sheet open={lines.length > 0} onOpenChange={(next) => !next && dismiss()} title={t(back ? 'restored.backTitle' : 'restored.title')}>
      {lines.length > 0 && (
        <div className="flex flex-col gap-3 pt-1" data-testid="server-restored-sheet">
          {lines.map((line) => (
            <p key={line} className="text-[14px] leading-relaxed text-ink-2">
              {line}
            </p>
          ))}
          {doors.map((door, at) => (
            <Button key={door.id} data-testid={`server-restored-to-${door.id}`} variant={at > 0 ? 'outline' : 'primary'} onClick={door.go}>
              {door.label}
            </Button>
          ))}
          <Button data-testid="server-restored-ok" variant={doors.length > 0 ? 'outline' : 'primary'} onClick={dismiss}>
            {t('action.done')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}
