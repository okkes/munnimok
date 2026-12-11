import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import type { SplitSummary } from '@/application/splitsApi';
import { useQuery } from '@/db/useQuery';
import { fmtCents } from '@/lib/money';
import { Icon } from '@/ui/Icon';
import { eventSplits, eventSuggestions, nameBonds } from './splitEvents';
import { useSplitsApi } from './splitsCore';

const CARD = 'flex w-full items-center gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left';

/** the WHOLE split's cost (the event's own figure is only my part), my standing as the smaller line */
function SplitCard({ split, pending }: Readonly<{ split: SplitSummary; pending: number }>) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const standing = () => {
    if (split.myBalanceCents > 0) return t('splits.youGet', { amount: fmtCents(split.myBalanceCents, split.currency, lang) });
    if (split.myBalanceCents < 0) return t('splits.youOwe', { amount: fmtCents(-split.myBalanceCents, split.currency, lang) });
    return split.status === 'open' ? t('splits.even') : t(`splits.status.${split.status}`);
  };
  return (
    <button data-testid={`event-split-summary-${split.id}`} onClick={() => void navigate({ to: '/splits/$splitId', params: { splitId: split.id } })} className={`${CARD} m-tap`}>
      <Icon name="account-cash-outline" size={20} color="var(--m-accent-deep)" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] text-ink">{split.name}</span>
        <span className="block text-[11px] text-ink-4" data-testid={`event-split-standing-${split.id}`}>
          {standing()}
        </span>
        {pending > 0 && (
          <span className="block text-[11px] text-warning" data-testid={`event-split-pending-${split.id}`}>
            {t(pending === 1 ? 'splits.events.pendingOne' : 'splits.events.pending', { n: pending })}
          </span>
        )}
      </span>
      <span className="shrink-0 text-right">
        <span className="m-num block text-[14px] font-semibold text-ink" data-testid={`event-split-total-${split.id}`}>
          {fmtCents(split.totalCents, split.currency, lang)}
        </span>
        <span className="block text-[10px] text-ink-4">{t('splits.totalCap')}</span>
      </span>
      <Icon name="chevron-right" size={18} color="var(--m-ink-4)" />
    </button>
  );
}

/** someone who is not in the split — or cannot ask the server right now — learns that it is linked, and nothing of it */
function LinkedLine({ splitId, name }: Readonly<{ splitId: string; name?: string }>) {
  const { t } = useLang();
  return (
    <div className={CARD} data-testid={`event-split-linked-${splitId}`}>
      <Icon name="account-cash-outline" size={20} color="var(--m-ink-3)" />
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{name ? t('splits.events.linkedTo', { name }) : t('splits.events.linkedToUnnamed')}</span>
    </div>
  );
}

/** every split the event carries, in the order of their names: the ones I am in as their card, the others as one line */
export function SplitEventSummary({ eventId }: Readonly<{ eventId: string }>) {
  const api = useSplitsApi();
  const { store, repo } = useData();
  const bonds = useQuery(store, async () => eventSplits(store, eventId), [eventId]);
  const [mine, setMine] = useState<ReadonlyMap<string, SplitSummary>>(new Map());
  const [pending, setPending] = useState<ReadonlyMap<string, number>>(new Map());
  const bonded = (bonds ?? []).map((bond) => bond.splitId).join(' ');

  useEffect(() => {
    if (!api || !bonded) return;
    let stale = false;
    void (async () => {
      const listed = await api.list();
      if (stale || !listed) return;
      const ids = new Set(bonded.split(' '));
      const found = listed.filter((split) => ids.has(split.id));
      setMine(new Map(found.map((split) => [split.id, split])));
      await nameBonds(store, repo, found).catch(() => undefined);
      const event = await store.get('eventInfo', eventId);
      if (!event) return;
      const counts = new Map<string, number>();
      for (const split of found) {
        const detail = await api.get(split.id);
        if (detail && detail !== 'gone') counts.set(split.id, (await eventSuggestions(store, split.id, [event], detail.entries)).toSplit.length);
      }
      if (!stale) setPending(counts);
    })();
    return () => {
      stale = true;
    };
  }, [api, eventId, bonded, store, repo]);

  if (!bonds?.length) return null;
  return (
    <div className="mt-3 flex flex-col gap-2" data-testid="event-splits">
      {bonds.map((bond) => {
        const split = mine.get(bond.splitId);
        return split ? <SplitCard key={bond.id} split={split} pending={pending.get(split.id) ?? 0} /> : <LinkedLine key={bond.id} splitId={bond.splitId} name={bond.name} />;
      })}
    </div>
  );
}
