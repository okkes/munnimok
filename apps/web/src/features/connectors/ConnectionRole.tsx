import { useLang } from '@/i18n';
import type { AccountRow } from '@/db/types';
import { hasStandby, primaryOf, roleOf } from '@/domain/accountSources';
import { partyName } from './logos';

/** under a connection's card: the part this connection plays for an account two or more connections reach */
export function ConnectionRole({
  account,
  connectionId,
  names,
}: Readonly<{ account: Pick<AccountRow, 'id' | 'sources'>; connectionId: string; names: ReadonlyMap<string, string> }>) {
  const { t } = useLang();
  const role = roleOf(account, connectionId);
  if (!role || !hasStandby(account)) return null;
  if (role === 'primary') {
    return (
      <span
        className="mt-0.5 inline-block rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-accent-deep"
        data-testid={`conn-role-${connectionId}-${account.id}`}
      >
        {t('acct.src.primary')}
      </span>
    );
  }
  const lead = primaryOf(account);
  const party = lead ? (names.get(lead.connectionId) ?? partyName(lead.provider)) : '';
  return (
    <span className="block truncate text-[11px] text-ink-4" data-testid={`conn-role-${connectionId}-${account.id}`}>
      {t('conn.role.standbyOf', { party })}
    </span>
  );
}
