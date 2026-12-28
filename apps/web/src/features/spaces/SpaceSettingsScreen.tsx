import { ScrollRow } from '@/ui/ScrollRow';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@/db/useQuery';
import { useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import type { TFunc } from '@/i18n';
import { downscaleImage } from '@/lib/image';
import type { ImageFocus } from '@/lib/imageFocus';
import { ImageFocusFrame } from '@/ui/ImageFocusFrame';
import { usePictureSource } from '@/ui/PictureSource';
import { apiFetch } from '@/lib/api';
import { useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import { spaceEventFates } from '@/application/eventStore';
import type { SpaceEventFates } from '@/application/eventStore';
import { removeSpaceWithEvents } from '@/application/events';
import { useSession } from '@/app/session';
import { leaveFailureKey, leaveSpace, useMyRole } from './SpaceSharing';
import { ReadOnlyNote } from './ReadOnlyNote';
import { AppBar, IconButton } from '@/ui/AppBar';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { useDiscardGuard } from '@/ui/DiscardGuard';
import { Button } from '@/ui/Button';
import { ColorPicker } from '@/ui/ColorPicker';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { WebcamCaptureSheet, useWebcamDoor } from '@/ui/WebcamCaptureSheet';
import { WriteFailedNote, useFormSave } from '@/ui/WriteFailedNote';

import { SPACE_COLORS, SPACE_ICONS } from './spaceDefaults';
import { SpaceIconGrid } from './SpaceIconGrid';

export const applySpacePhoto = (file: File, onPicture: (dataUrl: string) => void): void => {
  // 384px: the picture zooms up to 3× into a circle drawn at up to 44px on a 3× screen and must stay sharp
  void downscaleImage(file, 384).then(onPicture).catch(() => undefined);
};

// shared by the settings and create forms (#301); the webcam sheet stays with the host:
// sheets are siblings, never nested
export function SpacePhotoStrip({
  picture,
  onPicture,
  disabled = false,
  onWebcam,
  testIdPrefix,
}: Readonly<{
  picture: string;
  /** '' clears a previously set image */
  onPicture: (dataUrl: string) => void;
  disabled?: boolean;
  /** null hides the webcam tile (no capable camera / native shell) */
  onWebcam: (() => void) | null;
  testIdPrefix: string;
}>) {
  const { t } = useLang();
  const fileRef = useRef<HTMLInputElement>(null);

  const { pick: pickPhoto, sheet: pictureSheet } = usePictureSource((file) => applySpacePhoto(file, onPicture), () => fileRef.current?.click());

  return (
    <>
      {pictureSheet}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        data-testid={`${testIdPrefix}-input`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) applySpacePhoto(file, onPicture);
        }}
      />
      <ScrollRow>
        {picture ? (
          <button
            data-testid={`${testIdPrefix}-clear`}
            disabled={disabled}
            onClick={() => onPicture('')}
            title={t('action.delete')}
            className="m-tap relative h-10 w-10 shrink-0 overflow-hidden rounded-xl border border-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Picture src={picture} className="h-full w-full object-cover" />
            <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
              <Icon name="close" size={14} />
            </span>
          </button>
        ) : (
          <button
            data-testid={`${testIdPrefix}-upload`}
            disabled={disabled}
            onClick={pickPhoto}
            title={t('profile.photoUpload')}
            className="m-tap flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-dashed border-line bg-surface text-ink-3 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {/* #146: upload ≠ webcam: two camera icons read as one */}
            <Icon name="upload-outline" size={17} />
          </button>
        )}
        {onWebcam && (
          <button
            data-testid={`${testIdPrefix}-webcam`}
            disabled={disabled}
            onClick={onWebcam}
            title={t('webcam.use')}
            className="m-tap flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-dashed border-line bg-surface text-ink-3 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Icon name="camera-outline" size={17} />
          </button>
        )}
      </ScrollRow>
    </>
  );
}

/** what deleting the space does to its events, one sentence per outcome that happens */
function eventFateLines(t: TFunc, fates: SpaceEventFates | null): string[] {
  if (!fates) return [];
  const lines: string[] = [];
  const kept = fates.kept.length;
  const deleted = fates.deleted.length;
  if (kept > 0) lines.push(kept === 1 ? t('events.share.spaceDeleteKeptOne') : t('events.share.spaceDeleteKept', { n: kept }));
  if (deleted > 0) lines.push(deleted === 1 ? t('events.share.spaceDeleteGoneOne') : t('events.share.spaceDeleteGone', { n: deleted }));
  return lines;
}

// a space's identity only (name, image/icon, color) plus leave/delete;
// period, currency and history start live on the Settings tab
export function SpaceSettingsScreen() {
  const { t } = useLang();
  const { store, repo, engine, setActiveSpace, spaceId: activeSpaceId } = useData();
  const navigate = useNavigate();
  const identity = useSession((s) => s.identity);
  const syncing = identity?.kind === 'user';
  const { spaceId } = useParams({ strict: false }) as { spaceId: string };
  // router-aware back: window.history only drives the real hash history, not the memory history of tests
  const router = useRouter();
  const goBack = () => router.history.back();

  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);

  const [name, setName] = useState('');
  const [icon, setIcon] = useState(SPACE_ICONS[0]);
  const [iconQuery, setIconQuery] = useState('');
  const [color, setColor] = useState(SPACE_COLORS[0]);
  const [picture, setPicture] = useState('');
  const [focus, setFocus] = useState<ImageFocus | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [eventFates, setEventFates] = useState<SpaceEventFates | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [memberCount, setMemberCount] = useState(0);
  const webcamDoor = useWebcamDoor();
  const [webcamOpen, setWebcamOpen] = useState(false);
  // role in this space; local-only identities are always owner
  const myRole = useMyRole(spaceId, syncing);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);

  // initialized once per space DURING render, not in an effect: inputs must never be interactable before it,
  // and live-query refreshes must not overwrite what the user types afterwards
  if (space && loadedFor !== space.id) {
    setLoadedFor(space.id);
    setName(space.name);
    setIcon(space.icon ?? SPACE_ICONS[0]);
    setIconQuery('');
    setColor(space.color ?? SPACE_COLORS[0]);
    setPicture(space.picture ?? '');
    setFocus(space.pictureFocus ?? null);
  }

  const readOnly = myRole === 'reader';

  const seedNow = space
    ? { name: space.name, icon: space.icon ?? SPACE_ICONS[0], color: space.color ?? SPACE_COLORS[0], picture: space.picture ?? '', focus: JSON.stringify(space.pictureFocus ?? null) }
    : null;
  const dirty =
    seedNow !== null &&
    (name !== seedNow.name || icon !== seedNow.icon || color !== seedNow.color || picture !== seedNow.picture || JSON.stringify(focus) !== seedNow.focus);
  const { guardedBack, sheet: discardSheet } = useDiscardGuard(dirty);

  const { failed, save: saveForm } = useFormSave('space-edit', spaceId);
  const removal = useFormSave('space-remove', confirmDelete);
  const save = async () => {
    if (!space || readOnly) return;
    if (!name.trim()) {
      setAttempted(true);
      return;
    }
    // private names stay unique, renaming included
    if (space.kind !== 'shared') {
      const clash = (await store.allRows('space')).some(
        (s) => s.deleted === 0 && s.id !== space.id && s.kind !== 'shared' && s.name.trim().toLowerCase() === name.trim().toLowerCase(),
      );
      if (clash) {
        setDeleteError(t('space.nameTaken'));
        return;
      }
    }
    setAttempted(false);
    await saveForm(async () => {
      await repo.upsert('space', space.id, space.id, {
        name: name.trim(),
        icon,
        color,
        picture,
        // the focus belongs to an own picture; null syncs a clearing (the events rule)
        pictureFocus: picture.startsWith('data:') ? (focus ?? null) : null,
      });
      void logActivity(store, repo, space.id, 'spaceEdit', name.trim());
    }, goBack);
  };

  useEffect(() => {
    if (!syncing) return;
    void apiFetch(`/spaces/${spaceId}/members`)
      .then(async (res) => (res.ok ? ((await res.json()) as unknown[]).length : 0))
      .then(setMemberCount)
      .catch(() => setMemberCount(0));
  }, [spaceId, syncing]);

  const leave = async () => {
    setLeaveError(null);
    const outcome = await leaveSpace({ store, engine, setActiveSpace, activeSpaceId }, spaceId);
    if (outcome === 'left') void navigate({ to: '/spaces' });
    else setLeaveError(t(leaveFailureKey(outcome)));
  };

  const openDeleteConfirm = async () => {
    if (!space) return;
    if (space.id === activeSpaceId) {
      setDeleteError(t('space.cannotDeleteActive'));
      return;
    }
    // counted on demand: a liveQuery reads undefined (= "only space") for a tap before its first emission
    const count = (await store.allRows('space')).filter((s) => s.deleted === 0).length;
    if (count <= 1) {
      setDeleteError(t('space.cannotDeleteOnly'));
      return;
    }
    setEventFates(await spaceEventFates(store, space.id));
    setConfirmDelete(true);
  };

  const deleteSpace = async () => {
    if (!space || deleting) return;
    setDeleting(true);
    // an event that is in another space too stays there
    await removal.save(() => removeSpaceWithEvents(repo, space.id), goBack);
    setDeleting(false);
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-space-settings" data-space-id={spaceId}>
      <AppBar
        title={space?.name ?? t('space.settings')}
        leading={
          <IconButton label={t('action.back')} testId="spacesettings-back" onClick={() => guardedBack()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
      />
      {/* overflow-x-hidden: wide chip rows must swipe inside their own containers, never pan the screen */}
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 pb-8">
        {space && (
          <div className="flex flex-col gap-3 pt-1 pb-4">
            <ReadOnlyNote spaceId={spaceId} testId="space-reader-note" />
            <input
              data-testid="space-edit-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={readOnly}
              aria-invalid={attempted && !name.trim()}
              className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none disabled:opacity-60${blockerRing(attempted && !name.trim())}`}
            />
            <FormBlockerNote show={attempted && !name.trim()} text={t('form.needName')} testId="space-edit-blocker" />

            <div className="m-cap px-1">{t('space.icon')}</div>
            <SpacePhotoStrip
              picture={picture}
              onPicture={(url) => {
                setPicture(url);
                setFocus(null);
              }}
              disabled={readOnly}
              onWebcam={webcamDoor ? () => setWebcamOpen(true) : null}
              testIdPrefix="space-photo"
            />
            {/* own pictures only: a bundled one has no frame */}
            {picture.startsWith('data:') && !readOnly && (
              <ImageFocusFrame
                src={picture}
                focus={focus}
                onFocus={setFocus}
                shape="circle"
                zoom
                zoomLabel={t('image.zoom')}
                hint={t('space.dragToFrame')}
                testId="space-photo-focus"
              />
            )}
            {/* #146: a picture wins over symbol+color everywhere, so the grid sleeps and looks asleep (#444) */}
            <SpaceIconGrid
              icon={icon}
              onIcon={setIcon}
              color={color}
              query={iconQuery}
              onQuery={setIconQuery}
              disabled={readOnly || picture !== ''}
              sleeping={picture !== ''}
              testIdPrefix="space-icon"
            />
            {picture !== '' && (
              <p className="px-1 text-[11px] leading-snug text-ink-3" data-testid="space-icon-picture-note">
                {t('space.picStompsIcon')}
              </p>
            )}

            <div className="m-cap px-1">{t('space.color')}</div>
            <ColorPicker
              colors={SPACE_COLORS}
              value={color}
              onChange={setColor}
              disabled={readOnly || picture !== ''}
              testIdPrefix="space-color"
              customLabel={t('color.custom')}
            />

            <WriteFailedNote show={failed} testId="space-edit-failed" />
            {!readOnly && (
              <Button data-testid="space-edit-save" onClick={() => void save()}>
                {t('action.save')}
              </Button>
            )}

            {syncing && memberCount > 1 && (
              <div className="mt-4 flex flex-col gap-2">
                <Button variant="outline" data-testid="space-edit-leave" onClick={() => setConfirmLeave(true)}>
                  {t('space.leave')}
                </Button>
              </div>
            )}
            {myRole === 'owner' && (
              <div className="mt-4 flex flex-col gap-2">
                <Button variant="danger" data-testid="space-edit-delete" onClick={() => void openDeleteConfirm()}>
                  {t('space.delete')}
                </Button>
              </div>
            )}
            {deleteError && (
              <p className="text-center text-[13px] text-negative" data-testid="space-delete-error">
                {deleteError}
              </p>
            )}
          </div>
        )}
      </div>
      {discardSheet}
      <WebcamCaptureSheet open={webcamOpen} onOpenChange={setWebcamOpen} onCapture={(file) => applySpacePhoto(file, setPicture)} />
      <DangerConfirmSheet
        open={confirmLeave}
        onOpenChange={(open) => {
          setConfirmLeave(open);
          if (!open) setLeaveError(null);
        }}
        title={t('space.leaveConfirmTitle')}
        body={t('space.leaveConfirm')}
        confirmLabel={t('space.leave')}
        error={leaveError}
        onConfirm={() => void leave()}
        testId="space-edit-leave-sheet"
      />
      <DangerConfirmSheet
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('space.deleteConfirmTitle')}
        body={[t('space.deleteConfirmNote'), ...eventFateLines(t, eventFates)].join(' ')}
        busy={deleting}
        error={removal.failed ? t('common.notSaved') : null}
        onConfirm={() => void deleteSpace()}
        testId="space-delete"
      />
    </div>
  );
}
