import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { partyName } from './logos';
import type { ProviderManifest } from './types';

/** q8: anyone who sees an account no connection fetches any more may reconnect it with their own sign-in at the bank;
 *  this step says first, in plain words, that it makes them one of the people who hold the account (plan C4) */
export function JoinAccountSheet({
  accountId,
  manifestOf,
  signedIn,
  onSignIn,
  onClose,
}: Readonly<{
  /** the account named by the screen's join step; undefined: the step is not open */
  accountId: string | undefined;
  manifestOf: (party: string) => ProviderManifest | undefined;
  signedIn: boolean;
  onSignIn: (manifest: ProviderManifest) => void;
  onClose: () => void;
}>) {
  const { t } = useLang();
  const { store } = useData();
  const account = useQuery(store, async () => (accountId ? await store.get('account', accountId) : undefined), [accountId]);
  const shown = accountId && account?.deleted === 0 && account.iban ? account : undefined;
  const party = shown ? (shown.provider ?? shown.source) : '';
  const manifest = shown ? manifestOf(party) : undefined;
  const words = { name: shown?.name ?? '', party: partyName(party) };
  return (
    <Sheet historyEntry={false} open={!!shown} onOpenChange={(open) => !open && onClose()} title={t('acct.joinTitle', words)} size="form">
      {shown && (
        <div className="flex flex-col gap-3 pt-1" data-testid="join-account" data-account={shown.id}>
          <p className="text-[14px] leading-relaxed text-ink">{t('acct.joinBody', words)}</p>
          <div className="flex items-start gap-2.5 rounded-card bg-warning-soft px-3 py-2.5" data-testid="join-account-holds">
            <Icon name="account-key-outline" size={18} color="var(--m-warning)" />
            <p className="min-w-0 text-[13px] leading-snug text-ink-2">{t('acct.joinHolds')}</p>
          </div>
          <p className="text-[13px] leading-snug text-ink-2" data-testid="join-account-role">
            {t('acct.joinRole')}
          </p>
          <p className="text-[13px] leading-snug text-ink-3">{t('acct.joinTold')}</p>
          {!signedIn && <p className="text-[12px] text-ink-4">{t('conn.bankSignInNote')}</p>}
          <Button data-testid="join-account-go" disabled={!manifest || !signedIn} onClick={() => manifest && onSignIn(manifest)}>
            {t('acct.joinGo', words)}
          </Button>
          <Button variant="outline" data-testid="join-account-cancel" onClick={onClose}>
            {t('acct.joinNotNow')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}
