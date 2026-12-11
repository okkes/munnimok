import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import type { AccountRow } from '@/db/types';
import type { ReconnectNeed } from '@/domain/accountCoverage';
import type { ReconnectDoor } from '@/features/connectors/useReconnect';
import { Button } from '@/ui/Button';
import { uncoveredDateText } from './coverage';

type Translate = ReturnType<typeof useLang>['t'];

function noteText(t: Translate, need: ReconnectNeed, party: string, date: string, joinable: boolean): string {
  if (need.kind === 'signin') return t('acct.consentEnded', { party });
  if (need.kind === 'gone') return t('acct.uncovered', { date, party });
  return t(joinable ? 'acct.sharedUncovered' : 'acct.sharedUncoveredNoJoin', { date, party });
}

/** #528: says why the account needs its connection again (nothing fetches it, or the syncing one lost consent)
 *  and the button leads to that connection on the screen that manages it; q8: someone who holds none of it is told too,
 *  and may reconnect it with their own sign-in */
export function ReconnectNote({
  account,
  need,
  door,
  onLeave,
  testId,
  actionTestId,
  className = 'rounded-card border border-line bg-bg-2 px-4 py-3 text-[13px] text-ink-2',
}: Readonly<{
  account: AccountRow;
  need: ReconnectNeed;
  door: ReconnectDoor;
  onLeave: () => void;
  testId: string;
  actionTestId: string;
  className?: string;
}>) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  // an account without an IBAN cannot be told apart from another person's own: their sign-in would make a second one
  const joinable = need.kind !== 'shared' || !!account.iban;
  const date = need.kind === 'signin' ? '' : uncoveredDateText(need.since, lang);
  return (
    <div className={className} data-testid={testId} data-account={account.id}>
      <span className="block">{noteText(t, need, door.name, date, joinable)}</span>
      {joinable && (
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          data-testid={actionTestId}
          onClick={() => {
            onLeave();
            void navigate({ to: door.to, search: door.search });
          }}
        >
          {t('acct.reconnect', { party: door.name })}
        </Button>
      )}
    </div>
  );
}
