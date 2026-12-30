import { useState } from 'react';
import { useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import { useQuery } from '@/db/useQuery';
import { useLang } from '@/i18n';
import { discardHeld, readHeldSpaces, sendHeld } from '@/sync/heldChoice';
import type { HeldSpace } from '@/sync/heldChoice';
import type { SyncEngine } from '@/sync/engine';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';
import { sentOutcome } from './heldOutcome';
import type { SendOutcome } from './heldOutcome';
import { changeKindKey, useSpaceLabel, useWhen } from './syncWords';

/** what one look can take in; the rest is a tap away */
const SHOWN = 6;

function HeldRows({ space }: Readonly<{ space: HeldSpace }>) {
  const { t } = useLang();
  const when = useWhen();
  const [all, setAll] = useState(false);
  const rows = all ? space.changes : space.changes.slice(0, SHOWN);
  return (
    <>
      {rows.map((change) => (
        <div key={change.key} className="flex items-center gap-3 border-t border-line px-4 py-3" data-testid="sync-page-held-item">
          <Icon name="history" size={20} color="var(--m-ink-3)" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] text-ink">{t(changeKindKey(change.entity))}</span>
            {change.at > 0 && <span className="block text-[12px] text-ink-3">{when(change.at)}</span>}
          </span>
        </div>
      ))}
      {rows.length < space.changes.length && (
        <button
          type="button"
          className="m-tap block w-full border-t border-line px-4 py-3 text-left text-[13px] font-medium text-ink-2"
          data-testid="sync-page-held-all"
          onClick={() => setAll(true)}
        >
          {t('sync.page.heldAll', { n: space.changes.length })}
        </button>
      )}
    </>
  );
}

function HeldCard({ space, busy, onSend, onDiscard }: Readonly<{ space: HeldSpace; busy: boolean; onSend: () => void; onDiscard: () => void }>) {
  const { t } = useLang();
  const label = useSpaceLabel();
  const count = space.changes.length;
  return (
    <div className="mb-3 overflow-hidden rounded-card border border-line bg-surface" data-testid="sync-page-held-space">
      <div className="px-4 py-3.5">
        <p className="truncate text-[15px] font-medium text-ink" data-testid="sync-page-held-name">
          {label(space)}
        </p>
        <p className="text-[13px] text-ink-2" data-testid="sync-page-held-count">
          {t(count === 1 ? 'sync.page.heldCountOne' : 'sync.page.heldCount', { n: count })}
        </p>
      </div>
      <HeldRows space={space} />
      <div className="flex flex-col gap-3 border-t border-line px-4 py-3">
        <p className="text-[13px] leading-relaxed text-ink-3" data-testid="sync-page-held-hint">
          {t(space.sendable ? 'sync.page.heldSendHint' : 'sync.page.heldNotNow')}
          {space.sendable && space.leaves && ` ${t('sync.page.heldAbsent')}`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" data-testid="sync-page-held-send" disabled={busy || !space.sendable} onClick={onSend}>
            {t('sync.page.heldSend')}
          </Button>
          <Button size="sm" variant="outline" data-testid="sync-page-held-discard" disabled={busy} onClick={onDiscard}>
            {t('sync.page.heldDiscard')}
          </Button>
        </div>
      </div>
    </div>
  );
}

// #829: made here and not sent when the server was set back on purpose. Sent by themselves they could undo that, and
// nobody but the person can say whether they should: each space waits for one of two answers
export function HeldChanges({ engine }: Readonly<{ engine: SyncEngine }>) {
  const { t } = useLang();
  const { store, repo, spaceId: active } = useData();
  const spaces = useQuery(store, () => readHeldSpaces(store), [], [] as HeldSpace[]);
  const [outcome, setOutcome] = useState<SendOutcome | 'discarded' | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<HeldSpace | null>(null);
  const [open, setOpen] = useState(false);
  const failure = useWriteFailure('sync.held');

  // the line belongs where the change was made; a feed, an event or a space that has just left has no history here
  const note = async (spaceId: string, kind: 'syncHeldSend' | 'syncHeldDrop') => {
    const home = (await store.get('space', spaceId))?.deleted === 0 && repo.canWrite(spaceId) ? spaceId : active;
    void logActivity(store, repo, home, kind);
  };

  const send = async (space: HeldSpace) => {
    setBusy(true);
    setOutcome(null);
    if (await failure.run(() => sendHeld(store, space.spaceId))) {
      const finished = await engine.catchUp();
      setOutcome(await sentOutcome(store, space.spaceId, finished));
      await note(space.spaceId, 'syncHeldSend');
    }
    setBusy(false);
  };

  const discard = async (space: HeldSpace) => {
    setBusy(true);
    setOutcome(null);
    if (await failure.run(() => discardHeld(store, space.spaceId))) {
      setOutcome('discarded');
      void engine.syncAll();
      await note(space.spaceId, 'syncHeldDrop');
    }
    setOpen(false);
    setBusy(false);
  };

  const said = outcome && t(OUTCOME_KEYS[outcome]);
  return (
    <>
      {spaces.length > 0 && (
        <section data-testid="sync-page-held-changes">
          <p className="m-cap mt-4 mb-1 px-1">{t('sync.page.heldTitle')}</p>
          <p className="px-1 pb-2 text-[13px] leading-relaxed text-ink-2">{t('sync.page.heldInfo')}</p>
          {spaces.map((space) => (
            <HeldCard
              key={space.spaceId}
              space={space}
              busy={busy}
              onSend={() => void send(space)}
              onDiscard={() => {
                setAsking(space);
                setOpen(true);
              }}
            />
          ))}
        </section>
      )}
      <WriteFailedNote show={failure.failed} testId="sync-page-held-failed" />
      {said && (
        <output className="block px-1 pt-2 text-[13px] text-ink-2" data-testid="sync-page-held-outcome">
          {said}
        </output>
      )}
      <DangerConfirmSheet
        open={open}
        onOpenChange={setOpen}
        title={t('sync.page.heldDiscardTitle')}
        body={[t('sync.page.heldDiscardBody'), ...(asking?.leaves ? [t('sync.page.heldDiscardLeaves')] : [])].join(' ')}
        confirmLabel={t('sync.page.heldDiscard')}
        busy={busy}
        onConfirm={() => asking && void discard(asking)}
        testId="sync-held-discard"
      />
    </>
  );
}

const OUTCOME_KEYS = {
  sent: 'sync.page.sentAll',
  refused: 'sync.page.heldRefused',
  undone: 'sync.page.heldUndone',
  waiting: 'sync.page.heldQueued',
  discarded: 'sync.page.heldDiscarded',
} as const;
