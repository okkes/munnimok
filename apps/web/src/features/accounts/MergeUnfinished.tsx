import { useMemo, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useData } from '@/app/data';
import { leaveMergeAsOthersHaveIt, retryMergesNow, unfinishedMerges } from '@/application/accountMerge';
import type { UnfinishedMerge } from '@/application/accountMerge';
import { useQuery } from '@/db/useQuery';
import { toldApartNames } from '@/domain/sameAccount';
import { useLang } from '@/i18n';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';

const DAY_MS = 86_400_000;

/** the merges this device made that the server has not taken everywhere yet, undefined until read; a profile that
 *  never syncs has none */
export function useUnfinishedMerges(): UnfinishedMerge[] | undefined {
  const { store, engine } = useData();
  return useQuery(store, async () => (engine ? unfinishedMerges(store) : []), [engine]);
}

/** the merged accounts munni still finishes by itself: their row says so quietly */
export const stillFinishing = (merges: readonly UnfinishedMerge[]): ReadonlySet<string> =>
  new Set(merges.filter((merge) => merge.state === 'waiting').map((merge) => merge.oldId));

const failedAccounts = (merges: readonly UnfinishedMerge[]): string[] => [...new Set(merges.filter((merge) => merge.state === 'failed').map((merge) => merge.oldId))];

/** one card per merged account the server would not take: it stays until a person deals with it */
export function MergeUnfinishedCards({ merges }: Readonly<{ merges: readonly UnfinishedMerge[] }>) {
  const { t } = useLang();
  const { store } = useData();
  const navigate = useNavigate();
  const failed = useMemo(() => failedAccounts(merges), [merges]);
  const names = useQuery(store, async () => new Map(await Promise.all(failed.map(async (id) => [id, (await store.get('account', id))?.name ?? ''] as const))), [failed.join(',')]);
  return (
    <>
      {failed.map((oldId) => (
        <button
          key={oldId}
          data-testid={`merge-unfinished-${oldId}`}
          onClick={() => void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, unfinished: oldId })) as never })}
          className="m-tap mb-2 flex w-full items-center gap-2.5 rounded-card border border-warning bg-warning-soft px-4 py-3 text-left text-[13px] font-medium text-ink"
        >
          <Icon name="alert-circle-outline" size={18} color="var(--m-warning)" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{t('merge.unfinishedCard', { oldName: names?.get(oldId) ?? '' })}</span>
            <span className="block text-[11px] font-normal text-ink-2">{t('merge.unfinishedCardHint')}</span>
          </span>
          <Icon name="chevron-right" size={16} />
        </button>
      ))}
    </>
  );
}

interface Details {
  oldName: string;
  stayName: string;
  spaces: string;
  why: UnfinishedMerge['why'];
  days: number;
}

function useDetails(oldId: string | undefined, merges: readonly UnfinishedMerge[]): Details | null | undefined {
  const { store } = useData();
  const mine = merges.filter((merge) => merge.oldId === oldId && merge.state === 'failed');
  return useQuery(
    store,
    async () => {
      if (!oldId || mine.length === 0) return null;
      const old = await store.get('account', oldId);
      const stay = await store.get('account', mine[0].stayId);
      const [oldName, stayName] = old && stay ? toldApartNames(old, stay) : [old?.name ?? '', stay?.name ?? ''];
      const spaces: string[] = [];
      for (const merge of mine) spaces.push((await store.get('space', merge.spaceId))?.name ?? '');
      const first = Math.min(...mine.map((merge) => merge.firstTryAt ?? Date.now()));
      const lasting = mine.some((merge) => merge.why === 'refused');
      return { oldName, stayName, spaces: spaces.join(', '), why: lasting ? 'refused' : 'tooLong', days: Math.max(1, Math.round((Date.now() - first) / DAY_MS)) };
    },
    [oldId, JSON.stringify(mine)],
  );
}

/** what is merged and what is not, and the two ways out: ask the server again, or let this device show what everyone else sees */
export function MergeUnfinishedSheet({ merges }: Readonly<{ merges: readonly UnfinishedMerge[] }>) {
  const { t } = useLang();
  const { store, repo } = useData();
  const router = useRouter();
  const { unfinished } = useSearch({ strict: false }) as { unfinished?: string };
  const details = useDetails(unfinished, merges);
  const [busy, setBusy] = useState(false);
  const [still, setStill] = useState(false);
  const close = () => router.history.back();
  const act = async (work: () => Promise<boolean>) => {
    setBusy(true);
    setStill(false);
    try {
      if (await work()) close();
      else setStill(true);
    } finally {
      setBusy(false);
    }
  };
  const retry = () => act(async () => (await retryMergesNow(store, repo, unfinished!).catch(() => 1)) === 0);
  const leave = () =>
    act(async () => {
      await leaveMergeAsOthersHaveIt(store, repo, unfinished!);
      return true;
    });
  return (
    <Sheet historyEntry={false} open={!!unfinished && !!details} onOpenChange={(next) => !next && close()} title={t('merge.unfinishedTitle')}>
      {details && (
        <div className="flex flex-col gap-3 pb-2 text-[14px] leading-relaxed text-ink-2" data-testid="merge-unfinished-sheet">
          <p data-testid="merge-unfinished-done">{t('merge.unfinishedDone', { oldName: details.oldName, stayName: details.stayName })}</p>
          <p data-testid="merge-unfinished-not">{t('merge.unfinishedNot', { spaces: details.spaces, oldName: details.oldName })}</p>
          <p className="text-[13px] text-ink-3" data-testid="merge-unfinished-why">
            {details.why === 'refused' ? t('merge.unfinishedRefused') : t('merge.unfinishedTooLong', { days: details.days })}
          </p>
          {still && (
            <p className="rounded-card bg-warning-soft px-3 py-2 text-[12px] text-ink" data-testid="merge-unfinished-still">
              {t('merge.unfinishedStill')}
            </p>
          )}
          <Button data-testid="merge-unfinished-retry" disabled={busy} onClick={() => void retry()}>
            {t('merge.unfinishedRetry')}
          </Button>
          <Button variant="outline" data-testid="merge-unfinished-leave" disabled={busy} onClick={() => void leave()}>
            {t('merge.unfinishedLeave')}
          </Button>
          <p className="text-[12px] text-ink-3">{t('merge.unfinishedLeaveHint', { oldName: details.oldName })}</p>
        </div>
      )}
    </Sheet>
  );
}
