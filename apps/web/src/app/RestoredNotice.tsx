import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import { useLang } from '@/i18n';
import { RESTORED_KEY, readRestoredNotice } from '@/sync/generation';
import { countHeld } from '@/sync/heldChoice';
import { Button } from '@/ui/Button';
import { Sheet } from '@/ui/Sheet';
import { useData } from './data';

// #829: the server was put back from a backup and this device settled its copy against it; said once, and only where
// something of the person's was sent back, kept apart, taken away or waits for their word. Kept in meta until seen, so a restart still shows it
export function RestoredNotice() {
  const { t } = useLang();
  const { store } = useData();
  const notice = useQuery(store, () => readRestoredNotice(store), [store], null);
  const held = useQuery(store, () => countHeld(store), [store], 0);
  const navigate = useNavigate();
  const dismiss = () => void store.metaDelete(RESTORED_KEY);
  const back = notice?.mode === 'rollback';
  const named = (names: readonly string[], one: 'restored.kept' | 'restored.removed', unnamed: 'restored.keptUnnamed' | 'restored.removedUnnamed'): string[] => [
    ...names.filter(Boolean).map((name) => t(one, { name })),
    ...(names.some((name) => !name) ? [t(unnamed)] : []),
  ];
  const count = back ? (notice?.taken ?? 0) : (notice?.sent ?? 0);
  const counted = back ? (['restored.backOne', 'restored.back'] as const) : (['restored.sentOne', 'restored.sent'] as const);
  const waits = back && held > 0;
  const lines = notice
    ? [
        ...(waits ? [t(held === 1 ? 'restored.heldOne' : 'restored.held', { n: held })] : []),
        ...(count > 0 ? [t(count === 1 ? counted[0] : counted[1], { n: count })] : []),
        ...(back ? named(notice.removed, 'restored.removed', 'restored.removedUnnamed') : named(notice.kept, 'restored.kept', 'restored.keptUnnamed')),
      ]
    : [];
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
            <Button
              data-testid="server-restored-to-sync"
              onClick={() => {
                dismiss();
                void navigate({ to: '/settings/sync' });
              }}
            >
              {t('restored.toSync')}
            </Button>
          )}
          <Button data-testid="server-restored-ok" variant={waits ? 'outline' : 'primary'} onClick={dismiss}>
            {t('action.done')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}
