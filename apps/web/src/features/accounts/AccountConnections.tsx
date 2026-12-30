import { useState } from 'react';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { useData } from '@/app/data';
import { useStoreConnMetas } from '@/application/connections';
import { makePrimary } from '@/application/sourceSwitch';
import type { PrimaryOutcome } from '@/application/sourceSwitch';
import type { AccountRow, AccountSourceEntry } from '@/db/types';
import { hasStandby, primaryOf, sourcesOf } from '@/domain/accountSources';
import { partyName } from '@/features/connectors/logos';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';

const PROBLEM_KEYS: Record<Exclude<PrimaryOutcome, 'ok'>, TranslationKey> = {
  offline: 'acct.src.failed',
  unconfirmed: 'change.unconfirmed',
  refused: 'acct.src.refused',
  serverError: 'acct.src.serverError',
  notLive: 'acct.src.notLive',
  unverified: 'acct.src.unverified',
};

const CHIP = 'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold';

// shown only where there is a choice: an account one connection feeds is simply that connection's. The confirmation
// opens in place, not as a sheet over the account's own sheet
export function AccountConnections({ account, canChoose }: Readonly<{ account: AccountRow; canChoose: boolean }>) {
  const { t } = useLang();
  const { store, repo, engine } = useData();
  const metas = useStoreConnMetas();
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  // until the person's own connections are read, an own connection would read as another holder's
  if (!hasStandby(account) || metas === undefined) return null;

  const own = new Map(metas.map((meta) => [meta.id, meta.displayName]));
  const labelOf = (source: AccountSourceEntry): string => own.get(source.connectionId) ?? t('acct.src.others', { party: partyName(source.provider) });
  const current = primaryOf(account);

  const choose = async (source: AccountSourceEntry) => {
    setBusy(true);
    setProblem(null);
    const outcome = await makePrimary(store, repo, account, source);
    setBusy(false);
    if (outcome !== 'ok') {
      setProblem(PROBLEM_KEYS[outcome]);
      // the roles as the server holds them say whether it took it
      if (outcome === 'unconfirmed') void engine?.syncAll().catch(() => undefined);
      return;
    }
    setAsking(null);
    // the server wrote the account's new roles: they arrive with the next pull
    void engine?.syncAll().catch(() => undefined);
  };

  return (
    <div className="mb-3" data-testid="acct-sources">
      <div className="m-cap mb-1 px-1">{t('acct.src.title')}</div>
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        {sourcesOf(account).map((source) => {
          const primary = source.role === 'primary';
          return (
            <div key={source.id} className="border-b border-line-2 px-4 py-2.5 last:border-0" data-testid={`acct-source-${source.connectionId}`}>
              <div className="flex items-center gap-3">
                <Icon name={primary ? 'check-decagram-outline' : 'timer-sand'} size={18} color={primary ? 'var(--m-accent-deep)' : 'var(--m-ink-4)'} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] text-ink">{labelOf(source)}</span>
                  <span className="block text-[11px] leading-snug text-ink-3">{t(primary ? 'acct.src.primaryHint' : 'acct.src.standbyHint')}</span>
                </span>
                <span
                  className={`${CHIP} ${primary ? 'bg-accent-soft text-accent-deep' : 'bg-bg-2 text-ink-3'}`}
                  data-testid={`acct-source-role-${source.connectionId}`}
                >
                  {t(primary ? 'acct.src.primary' : 'acct.src.standby')}
                </span>
              </div>
              {canChoose && !primary && asking !== source.id && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  data-testid={`acct-source-make-${source.connectionId}`}
                  onClick={() => {
                    setProblem(null);
                    setAsking(source.id);
                  }}
                >
                  {t('acct.src.makePrimary')}
                </Button>
              )}
              {asking === source.id && (
                <div className="mt-2 flex flex-col gap-2 rounded-card bg-bg-2 px-3 py-2.5" data-testid="acct-source-confirm">
                  <p className="text-[12px] leading-relaxed text-ink-2">
                    {t('acct.src.confirm', { account: account.name, name: labelOf(source), current: current ? labelOf(current) : '' })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} data-testid="acct-source-confirm-go" onClick={() => void choose(source)}>
                      {t('acct.src.makePrimary')}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} data-testid="acct-source-confirm-cancel" onClick={() => setAsking(null)}>
                      {t('action.cancel')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {problem && (
        <p className="mt-1.5 px-1 text-[12px] leading-snug text-negative" data-testid="acct-source-problem">
          {t(problem)}
        </p>
      )}
    </div>
  );
}
