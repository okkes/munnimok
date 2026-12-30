import { useState } from 'react';
import { useLang } from '@/i18n';
import { useConnectionOps } from '@/application/connections';
import type { ConnectionView } from '@/application/connections';
import { myReceiptFeedId } from '@/application/storeFeed';
import { BrandIconPicker } from '@/features/recurring/BrandIconPicker';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Sheet } from '@/ui/Sheet';
import { ChangeNote, useServerChange } from '@/ui/serverChange';
import { useFormField, useFormFill } from '@/ui/formFill';
import { FieldSaveNote, WriteFailedNote, useFieldSave, useWriteFailure } from '@/ui/WriteFailedNote';
import { connectorApi } from './api';
import { impactLine, useFeedSharing } from './FeedSharing';
import { ReceiptsChoice } from './EndedConnections';
import { kindIcon } from './logos';
import type { BindingView, ProviderKind } from './types';

/** a connection a restore put on hold: its owner keeps it here, or removes it with the sheet's own button */
function HeldNote({ binding, onKept }: Readonly<{ binding: BindingView; onKept: () => void }>) {
  const { t } = useLang();
  const change = useServerChange();
  const keep = () =>
    change.run({
      intent: `keep:${binding.sessionId}`,
      send: (key) => connectorApi.confirmHeld(binding.provider, binding.sessionId, key),
      landed: onKept,
    });
  return (
    <div className="flex flex-col gap-2 rounded-card border border-line bg-warning-soft px-4 py-3" data-testid="conn-held">
      <span className="text-[13px] font-semibold text-ink">{t('conn.held.title')}</span>
      <p className="text-[12px] leading-relaxed text-ink-2">{t('conn.held.body')}</p>
      <ChangeNote said={change.said} testId="conn-held-failed" />
      <Button data-testid="conn-held-keep" disabled={change.busy} onClick={() => void keep()}>
        {t('conn.held.keep')}
      </Button>
    </div>
  );
}

export function ConnectionSheet({
  view,
  held,
  kind,
  allSpaces,
  includedSpaceIds,
  onSignInAgain,
  onKept,
  onClose,
}: Readonly<{
  view: ConnectionView;
  /** the relay's word on a connection that is on hold; undefined for any other */
  held: BindingView | undefined;
  onKept: () => void;
  kind: ProviderKind | undefined;
  allSpaces: readonly { id: string; name: string }[];
  includedSpaceIds: readonly string[];
  /** a new sign-in on this same connection (a changed password); absent where the hub cannot open one */
  onSignInAgain?: () => void;
  onClose: () => void;
}>) {
  const { t } = useLang();
  const ops = useConnectionOps();
  const fill = useFormFill(view.meta.id);
  const [name, setName] = useFormField(fill, view.meta.displayName);
  const nameSave = useFieldSave('connection-name', {
    openOn: fill.opening,
    text: name.trim() || view.meta.displayName,
    stored: view.meta.displayName,
    write: name.trim() ? () => ops.rename(view.meta.id, name) : null,
    landed: fill.saved,
    startOver: fill.startOver,
    sheet: { open: true, close: onClose },
  });
  const settings = useWriteFailure('connection-settings');
  const [iconOpen, setIconOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // #795: a shop's receipts stay unless the person picks otherwise
  const choosesReceipts = (kind ?? view.meta.kind ?? 'store') === 'store';
  const [keepReceipts, setKeepReceipts] = useState(true);
  // #648: the connection's receipts go with it, off every transaction they are on — said before it happens
  const [impact, setImpact] = useState(0);
  const [busy, setBusy] = useState(false);

  const sharing = useFeedSharing({
    spaces: allSpaces,
    selected: includedSpaceIds,
    feedId: myReceiptFeedId(view.meta.id),
    disabled: busy,
    apply: (next) => ops.setIncludedSpaces(view.meta.id, next),
    testId: 'conn-manage-spaces',
  });

  const askRemove = async () => {
    setImpact(await ops.paymentsOn(view.meta.id));
    setKeepReceipts(true);
    setConfirmRemove(true);
  };

  const remove = async () => {
    setBusy(true);
    try {
      await ops.remove(view.meta.id, { keepReceipts: choosesReceipts && keepReceipts });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    <Sheet open={nameSave.open} onOpenChange={(open) => !open && nameSave.leave()} title={view.meta.displayName} size="tall" dirty={nameSave.failed}>
      <div className="flex flex-col gap-3 pt-1">
        {held && (
          <HeldNote
            binding={held}
            onKept={() => {
              ops.noteKept(view.meta.displayName);
              onKept();
              nameSave.leave();
            }}
          />
        )}
        <label className="flex items-center gap-3 text-[13px] text-ink-2">
          {t('acct.displayName')}
          <input
            data-testid="conn-manage-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={nameSave.blur}
            className="h-10 min-w-0 flex-1 rounded-input border border-line bg-surface px-3 text-[13px] text-ink outline-none"
          />
        </label>
        <FieldSaveNote save={nameSave} testId="conn-manage-name-failed" />
        {/* a changed password is a new sign-in on the SAME connection, never remove + new: that orphans receipts and accounts */}
        {onSignInAgain && (
          <button
            data-testid="conn-manage-relogin"
            onClick={() => {
              nameSave.leave();
              onSignInAgain();
            }}
            className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-3 py-2.5 text-left text-[13px] text-ink"
          >
            <Icon name="lock-reset" size={20} color="var(--m-ink-3)" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{t('conn.relogin')}</span>
              <span className="text-[11px] leading-snug text-ink-3">{t('conn.reloginSub')}</span>
            </span>
            <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
          </button>
        )}
        <button
          data-testid="conn-manage-icon"
          onClick={() => setIconOpen(true)}
          className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-3 py-2.5 text-left text-[13px] text-ink"
        >
          {view.meta.icon ? (
            <Picture src={view.meta.icon} className="h-6 w-6 rounded object-contain" />
          ) : (
            <Icon name={kindIcon(kind)} size={20} color="var(--m-ink-3)" />
          )}
          <span className="flex-1">{t('acct.changeIcon')}</span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>

        {kind !== 'bank' && (
          <>
            <div className="m-cap px-1">{t('conn.sharedSpaces')}</div>
            <p className="px-1 text-[11px] leading-snug text-ink-3">{t('conn.sharedSpacesSub')}</p>
            {sharing.picker}
          </>
        )}

        {/* #441 L1: a failed run's picture reaches the people who run munni only with the person's word — this gives it once */}
        {view.device && (
          <div className="flex items-center justify-between gap-3 rounded-input border border-line bg-surface px-3 py-2.5 text-[13px] text-ink">
            <span className="flex min-w-0 flex-col">
              <span>{t('conn.report.always')}</span>
              <span className="text-[11px] leading-snug text-ink-3">{t('conn.report.alwaysSub')}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={!!view.device.reportFailures}
              aria-label={t('conn.report.always')}
              data-testid="conn-report-always"
              disabled={busy}
              onClick={() => void settings.run(() => ops.setReportFailures(view.meta.id, !view.device?.reportFailures))}
              className={`flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-none p-0.5 transition-colors ${
                view.device.reportFailures ? 'justify-end bg-accent' : 'justify-start bg-ink-4'
              }`}
            >
              <span className="h-4 w-4 rounded-full bg-surface shadow" />
            </button>
          </div>
        )}

        <WriteFailedNote show={settings.failed} testId="conn-manage-failed" />

        <Button variant="danger" data-testid="conn-remove" disabled={busy} onClick={() => void askRemove()}>
          {t('conn.remove')}
        </Button>
      </div>
    </Sheet>
    {/* siblings of the sheet, not inside it: mounted inside, a confirm came up behind the sheet, dimmed */}
    {sharing.confirm}
    <DangerConfirmSheet
      open={confirmRemove}
      onOpenChange={setConfirmRemove}
      title={t('conn.remove')}
      body={choosesReceipts && keepReceipts ? t('conn.removeKeepNote') : `${t('conn.removeNote')} ${impactLine(impact, t)}`.trim()}
      onConfirm={() => void remove()}
      testId="conn-remove"
    >
      {choosesReceipts && <ReceiptsChoice keep={keepReceipts} onChange={setKeepReceipts} />}
    </DangerConfirmSheet>
    <BrandIconPicker
      open={iconOpen}
      onOpenChange={setIconOpen}
      initialQuery={view.meta.displayName}
      onPick={({ logo }) => {
        void settings.run(() => ops.setIcon(view.meta.id, logo));
        setIconOpen(false);
      }}
    />
    </>
  );
}
