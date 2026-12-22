import { useState } from 'react';
import { useLang } from '@/i18n';
import { useConnectionOps } from '@/application/connections';
import type { StoreConnRow } from '@/db/types';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { impactLine } from './FeedSharing';
import { kindIcon } from './logos';

const OPTIONS = [
  { keep: true, testId: 'conn-remove-keep', label: 'conn.removeKeep' },
  { keep: false, testId: 'conn-remove-delete', label: 'conn.removeDelete' },
] as const;

/** #795: what a removed shop's receipts become; keeping them is the default */
export function ReceiptsChoice({ keep, onChange }: Readonly<{ keep: boolean; onChange: (keep: boolean) => void }>) {
  const { t } = useLang();
  return (
    <div className="flex flex-col gap-2" role="radiogroup" aria-label={t('conn.removeChoice')}>
      {OPTIONS.map((option) => {
        const picked = option.keep === keep;
        return (
          <button
            key={option.testId}
            type="button"
            role="radio"
            aria-checked={picked}
            data-testid={option.testId}
            onClick={() => onChange(option.keep)}
            className={`m-tap flex w-full items-center gap-3 rounded-card border bg-surface px-4 py-3 text-left ${picked ? 'border-accent' : 'border-line'}`}
          >
            <Icon name={picked ? 'radiobox-marked' : 'radiobox-blank'} size={20} color={picked ? 'var(--m-accent-deep)' : 'var(--m-ink-4)'} />
            <span className="text-[13px] font-medium text-ink">{t(option.label)}</span>
          </button>
        );
      })}
    </div>
  );
}

function ReconnectButton({ id, open }: Readonly<{ id: string; open: (() => void) | undefined }>) {
  const { t } = useLang();
  if (!open) return null;
  return (
    <button data-testid={`conn-ended-reconnect-${id}`} onClick={open} className="m-tap border-none bg-transparent p-0 text-left text-[12px] font-medium text-accent-deep">
      {t('conn.reconnect')}
    </button>
  );
}

/** shops disconnected with their receipts kept: they say so, and their receipts can still be deleted. Signing in again
 *  takes up the same connection: what it fetches meets the receipts it kept instead of arriving twice */
export function EndedConnections({
  rows,
  reconnectFor,
}: Readonly<{ rows: readonly StoreConnRow[]; reconnectFor: (row: StoreConnRow) => (() => void) | undefined }>) {
  const { t } = useLang();
  const ops = useConnectionOps();
  const [deleting, setDeleting] = useState<StoreConnRow | null>(null);
  const [impact, setImpact] = useState(0);
  const [busy, setBusy] = useState(false);

  const ask = async (row: StoreConnRow) => {
    setImpact(await ops.paymentsOn(row.id));
    setDeleting(row);
  };
  const confirm = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await ops.remove(deleting.id);
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {rows.map((row) => (
        <div key={row.id} className="border-b border-line-2 px-4 py-3.5 last:border-0" data-testid={`conn-ended-${row.id}`}>
          <div className="flex items-center gap-3">
            {row.icon ? <Picture src={row.icon} className="h-6 w-6 rounded object-contain" /> : <Icon name={kindIcon('store')} size={20} color="var(--m-ink-3)" />}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[15px] text-ink">{row.displayName}</span>
              <span className="text-[12px] text-ink-4">{t('conn.ended')}</span>
            </span>
          </div>
          <div className="mt-1.5 ml-9 flex flex-wrap gap-x-4 gap-y-1">
            <ReconnectButton id={row.id} open={reconnectFor(row)} />
            <button
              data-testid={`conn-ended-delete-${row.id}`}
              onClick={() => void ask(row)}
              className="m-tap border-none bg-transparent p-0 text-left text-[12px] font-medium text-negative"
            >
              {t('conn.removeDelete')}
            </button>
          </div>
        </div>
      ))}
      <DangerConfirmSheet
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('conn.removeDelete')}
        body={`${t('conn.endedDeleteNote')} ${impactLine(impact, t)}`.trim()}
        busy={busy}
        onConfirm={() => void confirm()}
        testId="conn-remove"
      />
    </>
  );
}
