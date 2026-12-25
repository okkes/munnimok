import { useEffect, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useSpaceRoles } from '@/app/useCanEdit';
import { useEventOps, useEventSpaces } from '@/application/events';
import { shareTargets } from '@/application/eventStore';
import { useQuery } from '@/db/useQuery';
import type { EventRow } from '@/db/types';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { SpacePicture } from '@/features/spaces/SpacePicture';
import { SpaceNameText } from '@/features/spaces/SpaceNameText';
import { nameState } from '@/application/spaceNames';

/** the share step is a history entry of its own: back closes it like its own dismissal */
export function useShareDoor(): { open: boolean; openShare: () => void } {
  const navigate = useNavigate();
  const { share } = useSearch({ strict: false }) as { share?: string };
  return {
    open: share === '1',
    openShare: () => void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, share: '1' })) as never }),
  };
}

/** the spaces an event is in, as pills, with the door to one more */
export function EventSpacesBlock({ event, canEditEvent }: Readonly<{ event: EventRow; canEditEvent: boolean }>) {
  const { t } = useLang();
  const { store, spaceId: here } = useData();
  const spaces = useEventSpaces(event.id);
  const alone = useQuery(store, async () => (await store.allRows('space')).every((space) => space.deleted !== 0 || space.id === here), [here]);
  const { openShare } = useShareDoor();
  if (!spaces || alone === undefined) return null;
  // a person's only space, the event's only space: no space to name and none to pick
  if (alone && spaces.length < 2) return null;
  return (
    <>
      <div className="m-cap mt-5 mb-1 px-1">{t('events.share.spaces')}</div>
      <div className="rounded-card border border-line bg-surface px-4 py-3" data-testid="eventdetail-spaces">
        <div className="flex flex-wrap gap-1.5">
          {spaces.map((space) => (
            <span
              key={space.spaceId}
              data-testid={`eventdetail-space-${space.spaceId}`}
              className={`inline-block max-w-full truncate rounded-full px-2.5 py-1 text-[12px] font-medium ${
                space.spaceId === here ? 'bg-accent-soft text-accent-deep' : 'bg-bg-2 text-ink-2'
              }`}
            >
              <SpaceNameText name={nameState(space.name)} />
            </span>
          ))}
        </div>
        {canEditEvent && (
          <button
            data-testid="eventdetail-share"
            onClick={openShare}
            className="m-tap mt-2.5 flex items-center gap-1.5 border-none bg-transparent p-0 text-[13px] font-semibold text-accent-deep"
          >
            <Icon name="share-variant-outline" size={15} />
            {t('events.share.door')}
          </button>
        )}
      </div>
      {canEditEvent && <EventShareSheet event={event} />}
    </>
  );
}

export function EventShareSheet({ event }: Readonly<{ event: EventRow }>) {
  const { t } = useLang();
  const router = useRouter();
  const { store, repo } = useData();
  const ops = useEventOps();
  const roles = useSpaceRoles();
  const { open } = useShareDoor();
  const targets = useQuery(store, async () => (open ? shareTargets(repo, event.id) : []), [event.id, open, roles]);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) setPicked(null);
  }, [open]);

  const close = () => router.history.back();
  const pickedSpace = targets?.find((space) => space.id === picked);
  const confirm = async () => {
    if (!pickedSpace) return;
    setBusy(true);
    try {
      await ops.share(event.id, pickedSpace.id);
      close();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet historyEntry={false}
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={t('events.share.title')}
      size="form"
    >
      <div className="flex flex-col gap-3 pt-1" data-testid="eventshare-sheet">
        <p className="px-1 text-[13px] leading-snug text-ink-3">{t('events.share.intro', { event: event.name })}</p>
        {targets?.length === 0 && (
          <p className="rounded-card bg-bg-2 px-4 py-3 text-[13px] leading-snug text-ink-3" data-testid="eventshare-empty">
            {t('events.share.empty')}
          </p>
        )}
        {!!targets?.length && (
          <div className="flex flex-col rounded-card border border-line bg-surface px-3 py-1" data-testid="eventshare-list">
            {targets.map((space) => {
              const selected = space.id === picked;
              return (
                <button
                  key={space.id}
                  type="button"
                  aria-pressed={selected}
                  data-testid={`eventshare-space-${space.id}`}
                  onClick={() => setPicked(space.id)}
                  className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent py-2.5 text-left last:border-0"
                >
                  {space.picture ? (
                    <SpacePicture space={space} className="h-8 w-8" />
                  ) : (
                    <span
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                      style={{ background: `color-mix(in srgb, ${space.color ?? 'var(--m-accent)'} 16%, transparent)`, color: space.color ?? 'var(--m-ink-3)' }}
                    >
                      <Icon name={space.icon ?? (space.kind === 'shared' ? 'account-group-outline' : 'leaf')} size={17} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{space.name}</span>
                  <Icon name={selected ? 'radiobox-marked' : 'radiobox-blank'} size={20} color={selected ? 'var(--m-accent)' : 'var(--m-ink-4)'} />
                </button>
              );
            })}
          </div>
        )}
        {pickedSpace && (
          <p className="flex items-start gap-2 rounded-card bg-warning-soft px-3 py-2.5 text-[13px] leading-snug text-ink-2" data-testid="eventshare-confirm-line">
            <Icon name="eye-outline" size={16} color="var(--m-ink-3)" />
            <span className="min-w-0">{t('events.share.confirmLine', { space: pickedSpace.name })}</span>
          </p>
        )}
        {!!targets?.length && (
          <Button data-testid="eventshare-confirm" disabled={!pickedSpace || busy} onClick={() => void confirm()}>
            {pickedSpace ? t('events.share.confirm', { space: pickedSpace.name }) : t('events.share.title')}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
