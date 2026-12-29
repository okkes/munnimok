import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@/db/useQuery';
import type { GlobalAccount } from '@/application/accounts';
import type { SameAccountQuestion } from '@/application/sameAccount';
import { newestTxDate } from '@/application/accounts';
import { setSpaceAttachIntent } from './openHandoff';
import { detachFeedFromSpace } from '@/application/accountAttach';
import { purgeAccountRemnants } from '@/application/accountPurge';
import { logActivity } from '@/application/activity';
import { SharedSpaceBadge } from '@/features/spaces/SpaceSwitcher';
import { useData } from '@/app/data';
import { useReadOnlySpaceIds, useSpaceRoles } from '@/app/useCanEdit';
import { mayDetach } from '@/sync/spaceAccess';
import { isKeptApart } from '@/domain/importRoute';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import type { AccountRow, AccountSource } from '@/db/types';
import { partyName } from '@/features/connectors/logos';
import { BrandIconPicker } from '@/features/recurring/BrandIconPicker';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Sheet } from '@/ui/Sheet';
import { useFormField, useFormFill } from '@/ui/formFill';
import { FieldSaveNote, WriteFailedNote, useFieldSave, useFormSave, useWriteFailure } from '@/ui/WriteFailedNote';
import { deleteFeedAccount, othersHoldFeed } from './feedGateway';
import { outcomeOfError } from '@/lib/serverChange';
import { AccountConnections } from './AccountConnections';
import { rollbackImportBatch } from './importCamt';
import { connectorsAvailable } from '@/application/connections';
import { SameAccountNote } from './SameAccountAsk';
import { LoanFactsCard } from '@/features/debts/LoanFactsCard';

interface ImportBatchView {
  id: string;
  count: number;
  from: string;
  to: string;
  importedBy?: string;
}

export const SOURCE_KEYS: Record<AccountSource, TranslationKey> = {
  manual: 'acct.sourceManual',
  camt053: 'acct.sourceImport',
  connector: 'acct.sourceConnector',
};

/** the table read with a source as stored — a row written by an earlier build may carry one this build no longer lists */
const sourceKeyOf = (source: string): TranslationKey | undefined => (SOURCE_KEYS as Record<string, TranslationKey | undefined>)[source];

// a source this build no longer lists (`gocardless`, retired in #414) reads as fetched by that party, not a crash
export const sourceKeyFor = (account: Pick<AccountRow, 'source' | 'provider'>): TranslationKey =>
  sourceKeyOf(account.source) ?? 'acct.sourceConnector';

export const sourceParamsFor = (account: Pick<AccountRow, 'source' | 'provider'>): Record<string, string> => {
  const listed = sourceKeyOf(account.source);
  if (listed && account.source !== 'connector') return {};
  return { party: partyName(account.provider ?? account.source) };
};

/** q8: the delete says which of the two happens — only this person's own part, or the account for everyone; unknown
 *  (offline, an older server) keeps the sentence that covers both */
function deleteWords(t: (key: TranslationKey) => string, othersHold: boolean | undefined): { title: string; body: string; confirm?: string } {
  if (othersHold === undefined) return { title: t('acct.deleteConfirmTitle'), body: t('acct.deleteConfirmBody') };
  if (othersHold) return { title: t('acct.deleteSharedTitle'), body: t('acct.deleteSharedBody'), confirm: t('acct.deleteSharedGo') };
  return { title: t('acct.deleteConfirmTitle'), body: t('acct.deleteLastBody') };
}

/** rows a party keeps current by itself, as opposed to statements a human uploads */
export const fetchesItself = (account: Pick<AccountRow, 'source'>): boolean => account.source === 'connector';

/** "Merge into…" for an account this person holds; a merged one, or one that holds another's history, opens its merge */
function MergeRows({
  account,
  holds,
  accounts,
  onLeave,
}: Readonly<{ account: AccountRow; holds: boolean; accounts: readonly GlobalAccount[]; onLeave: () => void }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const go = (search: Record<string, string>) => {
    onLeave();
    void navigate({ to: '/accounts', search: search as never });
  };
  const stay = account.mergedInto ? accounts.find((entry) => entry.account.id === account.mergedInto) : undefined;
  const folded = accounts.filter((entry) => entry.account.mergedInto === account.id);
  const row = 'm-tap mb-2 flex w-full items-center gap-3 rounded-input border border-line bg-surface px-3 py-2.5 text-left text-[13px] text-ink';
  return (
    <>
      {account.mergedInto && (
        <button data-testid="attach-merged-open" onClick={() => go({ merged: account.id })} className={row}>
          <Icon name="source-merge" size={18} color="var(--m-accent-deep)" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{t('merge.mergedInto', { name: stay?.account.name ?? '' })}</span>
            <span className="block text-[11px] text-ink-3">{t('merge.open')}</span>
          </span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      )}
      {folded.map((entry) => (
        <button key={entry.account.id} data-testid={`attach-holds-${entry.account.id}`} onClick={() => go({ merged: entry.account.id })} className={row}>
          <Icon name="source-merge" size={18} color="var(--m-accent-deep)" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{t('merge.holdsHistory', { name: entry.account.name })}</span>
            <span className="block text-[11px] text-ink-3">{t('merge.open')}</span>
          </span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      ))}
      {holds && !account.mergedInto && (
        <button data-testid="attach-merge" onClick={() => go({ merge: account.id })} className={row}>
          <Icon name="source-merge" size={18} color="var(--m-ink-3)" />
          <span className="flex-1">{t('merge.into')}</span>
          <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
        </button>
      )}
    </>
  );
}

/** the open account's name field, saved when it is left; `onRenamed` hears a name that was stored and differs */
function useAccountName(sheet: { open: boolean; close: () => void }, named: AccountRow | undefined, onRenamed: (name: string) => void) {
  const { store, repo, spaceId } = useData();
  const form = useFormFill(sheet.open && named ? named.id : null);
  const [name, setName, nameTyped] = useFormField(form, named?.name ?? '');
  // name and icon live on the feed's account row: the owner's edit reaches every space it is shared with
  const typedName = nameTyped ? name.trim() : '';
  const writeName = async (row: AccountRow) => {
    await repo.upsert('account', row.spaceId, row.id, { name: typedName });
    void logActivity(store, repo, spaceId, 'accountEdit', typedName);
  };
  const save = useFieldSave('account-name', {
    openOn: form.opening,
    text: typedName || (named?.name ?? ''),
    stored: named?.name ?? '',
    write: typedName && named ? () => writeName(named) : null,
    landed: (staying) => {
      // where the sheet stays open the field follows the stored name again from here on
      form.saved();
      if (staying) onRenamed(typedName);
    },
    startOver: form.startOver,
    sheet,
  });
  return { name, setName, save };
}

/** global view of one of YOUR feed accounts: detach-only, attaching happens on each space's own accounts screen */
export function AttachSheet({
  open,
  onOpenChange,
  entry,
  canEdit = true,
  holds = false,
  accounts = [],
  sameQuestions = [],
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: GlobalAccount | null;
  /** false for accounts shared WITH me — I don't own their feed */
  canEdit?: boolean;
  /** this person holds the account: only then may they merge it */
  holds?: boolean;
  /** the other accounts on All accounts: a merge names its partner */
  accounts?: readonly GlobalAccount[];
  /** the "same account?" questions a "Not now" left for the account's sheet */
  sameQuestions?: readonly SameAccountQuestion[];
}>) {
  const { t } = useLang();
  const { store, repo, engine, spaceId } = useData();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [detachSpaceId, setDetachSpaceId] = useState<string | null>(null);
  const [detachFailed, setDetachFailed] = useState<ReturnType<typeof outcomeOfError> | null>(null);
  const [logoOpen, setLogoOpen] = useState(false);
  const [renameAsk, setRenameAsk] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState<ReturnType<typeof outcomeOfError> | null>(null);
  // #185: a big account deletes in visible stages: server first, then the local purge
  const [deleteStage, setDeleteStage] = useState<'server' | 'local'>('server');
  // q8: whether another holder keeps the account, so only this person's own connection goes; undefined: not known
  const [othersHold, setOthersHold] = useState<boolean | undefined>(undefined);

  const spaces = useQuery(store, async () => (await store.allRows('space')).filter((s) => s.deleted === 0), []);
  const readOnlySpaces = useReadOnlySpaceIds(); // #505
  const roles = useSpaceRoles();
  // live link rows, not the entry snapshot: the checkboxes must flip as soon as a toggle writes to Dexie
  const accountId = entry?.account.id;
  const liveLinks = useQuery(
    store,
    async () =>
      accountId ? (await store.allRows('accountLink')).filter((l) => l.deleted === 0 && l.accountId === accountId) : [],
    [accountId],
  );
  // live account row: an icon pick and a name from another device must show while the sheet stays open. The query still
  // holds the account opened before this one for a moment
  const lastRead = useQuery(store, async () => (accountId ? await store.get('account', accountId) : undefined), [accountId]);
  const liveAccount = lastRead?.id === accountId ? lastRead : undefined;
  const { name, setName, save: nameSave } = useAccountName({ open, close: () => onOpenChange(false) }, liveAccount ?? entry?.account, (renamed) => {
    // #239: spaces may hold their own name for the account: a global rename asks whether those follow or stay
    if ((liveLinks ?? []).some((l) => l.displayName)) setRenameAsk(renamed);
  });
  const logoFailure = useWriteFailure('account-logo');
  const spaceNames = useFormSave('account-space-names', renameAsk);
  const newestTx = useQuery(store, async () => (accountId ? newestTxDate(store, accountId) : undefined), [accountId]);

  const batches =
    useQuery(
      store,
      async () => {
        if (!accountId) return [] as ImportBatchView[];
        const byBatch = new Map<string, ImportBatchView>();
        for (const tx of await store.allRows('transaction')) {
          if (tx.deleted !== 0 || tx.accountId !== accountId || !tx.importBatchId) continue;
          const batch = byBatch.get(tx.importBatchId) ?? {
            id: tx.importBatchId,
            count: 0,
            from: tx.date,
            to: tx.date,
            importedBy: tx.importedBy,
          };
          // the correction a statement brought is no row of the file
          if (tx.adjustment !== 1) batch.count++;
          if (tx.date < batch.from) batch.from = tx.date;
          if (tx.date > batch.to) batch.to = tx.date;
          byBatch.set(tx.importBatchId, batch);
        }
        return [...byBatch.values()].sort((a, b) => b.to.localeCompare(a.to));
      },
      [accountId],
    ) ?? [];
  const [rollbackBatch, setRollbackBatch] = useState<ImportBatchView | null>(null);
  const rollbackSave = useFormSave('import-rollback', rollbackBatch);
  const rollback = async (batch: ImportBatchView) => {
    await rollbackImportBatch(repo, spaceId, batch.id);
    void logActivity(store, repo, spaceId, 'importRollback', `${batch.count}`);
  };

  if (!entry?.feedSpaceId) return null;
  const { feedSpaceId } = entry;
  const account = liveAccount ?? entry.account;
  const viaBySpace = new Map((liveLinks ?? []).map((l) => [l.spaceId, l]));

  // #239: replace every space's own name with the fresh global one
  // (#505: a space this identity only reads keeps its name for the account)
  const renameEverywhere = () =>
    spaceNames.save(
      () =>
        repo.upkeep().atomic(async (set) => {
          for (const link of liveLinks ?? []) {
            if (link.displayName) await set.upsert('accountLink', link.spaceId, link.id, { displayName: null as never });
          }
        }),
      () => setRenameAsk(null),
    );

  const deleteAccount = async () => {
    if (deleteBusy) return;
    setDeleteBusy(true);
    const again = deleteFailed === 'unknown';
    setDeleteFailed(null);
    setDeleteStage('server');
    try {
      // server first: consent revocation + cascade, or partial removal when someone else still covers the account
      const { erased } = await deleteFeedAccount(feedSpaceId, again);
      if (erased === false) {
        // another holder keeps it: the server says which spaces keep showing it, and the next round brings that here
        void logActivity(store, repo, spaceId, 'accountDisconnect', account.name);
        if (again) void engine?.syncAll().catch(() => undefined);
        setDeleteOpen(false);
        onOpenChange(false);
        return;
      }
      // my synced mirrors tombstone via the outbox; the feed's local rows are purged directly (no longer ours)
      // #505: a space this identity only reads gets the server's own tombstones: skipped here, never a halt
      setDeleteStage('local');
      const upkeep = repo.upkeep();
      for (const link of liveLinks ?? []) {
        await upkeep.remove('accountLink', link.spaceId, link.id);
      }
      // #279: the engine purge is feed-keyed: member spaces keep txMeta overlays and own rows unless swept here
      await purgeAccountRemnants(store, upkeep, account.id, feedSpaceId);
      await engine?.purgeSpace(feedSpaceId);
      void logActivity(store, repo, spaceId, 'accountRemove', account.name);
      setDeleteOpen(false);
      onOpenChange(false);
    } catch (err) {
      setDeleteFailed(outcomeOfError(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  const detach = async () => {
    if (busy || !detachSpaceId) return;
    setBusy(detachSpaceId);
    setDetachFailed(null);
    try {
      await detachFeedFromSpace(store, repo, detachSpaceId, feedSpaceId, account.id);
      setDetachSpaceId(null);
    } catch (err) {
      setDetachFailed(outcomeOfError(err));
    } finally {
      setBusy(null);
    }
  };

  // only the spaces the account currently feeds (archived = left once; revive on the space's own accounts screen)
  const attachedSpaces = (spaces ?? [])
    .map((space) => ({ space, via: viaBySpace.get(space.id) }))
    .filter((row) => !!row.via);
  const activeSpace = (spaces ?? []).find((s) => s.id === spaceId);
  const deleteSheet = deleteWords(t, othersHold);

  return (
    <>
    <Sheet
      open={nameSave.open}
      onOpenChange={(next) => (next ? onOpenChange(true) : nameSave.leave())}
      title={account.name}
      size="tall"
      dragHandle
      dirty={nameSave.failed}
    >
      {canEdit && (
        <div className="mb-3 flex flex-col gap-2">
          <label className="flex items-center gap-3 text-[13px] text-ink-2">
            {t('acct.displayName')}
            <input
              data-testid="attach-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={nameSave.blur}
              className="h-10 min-w-0 flex-1 rounded-input border border-line bg-surface px-3 text-[13px] text-ink outline-none"
            />
          </label>
          <FieldSaveNote save={nameSave} testId="attach-name-failed" />
          <button
            data-testid="attach-change-icon"
            onClick={() => setLogoOpen(true)}
            className="m-tap flex w-full items-center gap-3 rounded-input border border-line bg-surface px-3 py-2.5 text-left text-[13px] text-ink"
          >
            {account.logo ? (
              <Picture src={account.logo} className="h-6 w-6 rounded object-contain" />
            ) : (
              <Icon name="bank-outline" size={20} color="var(--m-ink-3)" />
            )}
            <span className="flex-1">{t('acct.changeIcon')}</span>
            <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
          </button>
          <WriteFailedNote show={logoFailure.failed} testId="attach-icon-failed" />
        </div>
      )}
      {/* #212: no type here: a global account is just an account, each space decides at attach time */}
      <div className="mb-3 flex items-center justify-between px-1 text-[12px]" data-testid="attach-source">
        <span className="text-ink-3">{t('acct.source')}</span>
        <span className="text-ink-2">{t(sourceKeyFor(account), sourceParamsFor(account))}</span>
      </div>
      {isKeptApart(account) && (
        <div className="mb-3 rounded-card border border-line bg-bg-2 px-4 py-3" data-testid="attach-kept-apart">
          <p className="text-[13px] font-medium text-ink">{t('acct.keptApartTitle')}</p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">{t('acct.keptApartBody')}</p>
        </div>
      )}
      <AccountConnections account={account} canChoose={canEdit && connectorsAvailable()} />
      {account.dataThroughDate && (
        <div className="mb-3 flex items-center justify-between px-1 text-[12px]" data-testid="attach-datathrough">
          <span className="text-ink-3">{t('acct.dataThroughLabel')}</span>
          <span className="font-mono text-ink-2">{account.dataThroughDate}</span>
        </div>
      )}
      <div className="mb-3 flex items-center justify-between px-1 text-[12px]" data-testid="attach-newest-tx">
        <span className="text-ink-3">{t('acct.newestTx')}</span>
        <span className="font-mono text-ink-2">{newestTx ?? '—'}</span>
      </div>
      <LoanFactsCard account={account} testId="attach-loan" className="mb-3" />
      {holds && canEdit && <SameAccountNote questions={sameQuestions} accountId={account.id} onLeave={nameSave.leave} />}
      <MergeRows account={account} holds={holds && canEdit} accounts={accounts} onLeave={nameSave.leave} />
      <p className="pb-2 text-[13px] text-ink-3">{t('acct.attachedSpaces')}</p>
      {attachedSpaces.length === 0 && (
        <p className="px-1 text-[13px] text-ink-3" data-testid="attach-none">
          {t('acct.notAttached')}
        </p>
      )}
      {/* #318: a link-less account offers the current space through the real attach flow, never a silent attach */}
      {canEdit && liveLinks?.length === 0 && activeSpace && !readOnlySpaces.has(activeSpace.id) && (
        <Button
          variant="outline"
          className="mt-2 w-full"
          data-testid="account-attach-here"
          onClick={() => {
            setSpaceAttachIntent(account.id);
            nameSave.leave();
            void navigate({ to: '/spaces/$spaceId/accounts', params: { spaceId } });
          }}
        >
          <Icon name="link-plus" size={16} />
          {t('acct.attachHere', { space: activeSpace.name })}
        </Button>
      )}
      {attachedSpaces.length > 0 && (
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="attach-spaces">
          {attachedSpaces.map(({ space, via }) => (
            <div
              key={space.id}
              data-testid={`attach-space-${space.id}`}
              className="flex items-center gap-3 border-b border-line-2 px-4 py-2.5 last:border-0"
            >
              <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{space.name}</span>
              {space.kind === 'shared' && <SharedSpaceBadge testId={`attach-space-shared-${space.id}`} />}
              {via?.historyFrom && <span className="font-mono text-[11px] text-ink-3">{via.historyFrom}</span>}
              {via?.archived && (
                <span
                  className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold text-ink-2"
                  data-testid={`attach-archived-${space.id}`}
                >
                  {t('acct.archivedReconnect')}
                </span>
              )}
              {/* #505: a space this identity only reads keeps its accounts; a contributor takes out only an account they hold */}
              {!via?.archived && mayDetach(roles[space.id], canEdit) && (
                <button
                  aria-label={t('acct.detach')}
                  data-testid={`attach-detach-${space.id}`}
                  disabled={busy !== null}
                  onClick={() => setDetachSpaceId(space.id)}
                  className="m-tap flex h-8 w-8 items-center justify-center border-none bg-transparent text-ink-3"
                >
                  <Icon name="link-off" size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {canEdit && batches.length > 0 && (
        <>
          <div className="m-cap mt-4 mb-1 px-1">{t('imports.section')}</div>
          <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="attach-imports">
            {batches.map((batch) => (
              <div key={batch.id} className="flex items-center gap-3 border-b border-line-2 px-4 py-2.5 last:border-0">
                <Icon name="file-upload-outline" size={18} color="var(--m-ink-3)" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] text-ink">
                    {t('imports.batch', { n: batch.count, from: batch.from, to: batch.to })}
                  </span>
                  {batch.importedBy && (
                    <span className="block text-[11px] text-ink-3">{t('imports.by', { name: batch.importedBy })}</span>
                  )}
                </span>
                <button
                  aria-label={t('imports.rollback')}
                  data-testid={`attach-rollback-${batch.id}`}
                  onClick={() => setRollbackBatch(batch)}
                  className="m-tap border-none bg-transparent text-negative"
                >
                  <Icon name="file-undo" size={18} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {/* deletion exists for connected accounts too: syncing identities only, the server owns the cascade */}
      {canEdit && engine && (
        <Button
          variant="danger"
          className="mt-4 w-full"
          data-testid="attach-delete"
          onClick={() => {
            // an ask whose answer got lost stays known, so the next one can tell its own work
            setDeleteFailed((before) => (before === 'unknown' ? before : null));
            setOthersHold(undefined);
            setDeleteOpen(true);
            void othersHoldFeed(feedSpaceId).then(setOthersHold);
          }}
        >
          {t('acct.deleteAccount')}
        </Button>
      )}
    </Sheet>
    {/* #241: siblings, not children: a nested sheet portals first and paints below its parent (body order) */}
    <BrandIconPicker
      open={logoOpen}
      onOpenChange={setLogoOpen}
      initialQuery={account.name}
      onPick={({ logo }) => {
        void logoFailure.run(async () => {
          await repo.upsert('account', account.spaceId, account.id, { logo: logo ?? (null as never) });
          void logActivity(store, repo, spaceId, 'accountEdit', account.name);
        });
        setLogoOpen(false);
      }}
    />
    <Sheet
      open={renameAsk !== null}
      onOpenChange={(next) => {
        if (!next) setRenameAsk(null);
      }}
      title={t('acct.renameSpacesTitle')}
      size="compact"
    >
      <p className="pb-4 text-[13px] leading-relaxed text-ink-2" data-testid="attach-rename-ask">
        {t('acct.renameSpacesBody', { name: renameAsk ?? '' })}
      </p>
      <div className="flex flex-col gap-2">
        <WriteFailedNote show={spaceNames.failed} testId="attach-rename-failed" />
        <Button data-testid="attach-rename-everywhere" onClick={() => void renameEverywhere()}>
          {t('acct.renameSpacesGo')}
        </Button>
        <Button variant="outline" data-testid="attach-rename-keep" onClick={() => setRenameAsk(null)}>
          {t('acct.renameSpacesKeep')}
        </Button>
      </div>
    </Sheet>
    {/* #288: the destructive confirms are siblings too (same #241 body-order rule) */}
    <DangerConfirmSheet
      open={rollbackBatch !== null}
      onOpenChange={(o) => !o && setRollbackBatch(null)}
      title={t('imports.rollback')}
      body={t('imports.rollbackBody', { n: rollbackBatch?.count ?? 0, from: rollbackBatch?.from ?? '', to: rollbackBatch?.to ?? '' })}
      error={rollbackSave.failed ? t('common.notSaved') : null}
      onConfirm={() => rollbackBatch && void rollbackSave.save(() => rollback(rollbackBatch), () => setRollbackBatch(null))}
      testId="attach-rollback"
    />
    <DangerConfirmSheet
      open={detachSpaceId !== null}
      onOpenChange={(o) => {
        if (o) return;
        setDetachSpaceId(null);
        setDetachFailed(null);
      }}
      title={t('acct.detachConfirmTitle')}
      body={t('acct.detachConfirmBodySpace', {
        account: account.name,
        space: (spaces ?? []).find((s) => s.id === detachSpaceId)?.name ?? '',
      })}
      busy={busy !== null}
      error={detachFailed && t(detachFailed === 'unknown' ? 'change.unconfirmed' : 'acct.detachFailed')}
      onConfirm={() => void detach()}
      testId="attach-detach"
    />
    <DangerConfirmSheet
      open={deleteOpen}
      onOpenChange={setDeleteOpen}
      title={deleteSheet.title}
      body={deleteSheet.body}
      confirmLabel={deleteSheet.confirm}
      busy={deleteBusy}
      busyText={deleteStage === 'local' ? t('acct.deleteStageLocal') : t('acct.deleteStageServer')}
      error={deleteFailed && t(deleteFailed === 'unknown' ? 'change.unconfirmed' : 'acct.deleteFailed')}
      onConfirm={() => void deleteAccount()}
      testId="attach-delete"
    />
    </>
  );
}
