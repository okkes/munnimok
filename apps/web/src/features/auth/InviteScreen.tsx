import { useEffect, useState } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { Prompt } from '@logto/react';
import { useLang } from '@/i18n';
import { localCaUrl, logtoConfigured } from '@/app/config';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Logo } from '@/ui/Logo';
import { callbackUri } from './logto';
import { useStartSignIn } from './startSignIn';
import { lookAtInvitation, makeInvitedAccount, rememberProviderTry } from './invitation';
import type { Invitation } from './invitation';
import { PROVIDER_NAMES } from './lastAccount';
import leafUrl from '@/assets/leaf.png';

function useOnLine(): boolean {
  const [onLine, setOnLine] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnLine(navigator.onLine);
    for (const event of ['online', 'offline']) window.addEventListener(event, update);
    return () => {
      for (const event of ['online', 'offline']) window.removeEventListener(event, update);
    };
  }, []);
  return onLine;
}

type Look = 'asking' | 'closed' | { ways: string[] };

/** the question spends nothing; with no answer the link's own way in is offered, as if there were no providers */
function useLook(invite: Invitation | null, onLine: boolean): [Look, (look: Look) => void] {
  const [look, setLook] = useState<Look>('asking');
  const { token, email } = invite ?? {};
  useEffect(() => {
    if (!token || !email || !onLine) return;
    let live = true;
    void lookAtInvitation({ token, email }).then((answer) => {
      if (!live) return;
      setLook(answer && !answer.open ? 'closed' : { ways: answer?.ways ?? [] });
    });
    return () => {
      live = false;
    };
  }, [token, email, onLine]);
  return [look, setLook];
}

/** own component: useLogto throws outside the provider, which exists only with Logto configured */
function InviteWays({ invite, ways, onLine, onClosed }: Readonly<{ invite: Invitation; ways: string[]; onLine: boolean; onClosed: () => void }>) {
  const { t } = useLang();
  const { start, failed } = useStartSignIn();
  const [noAccount, setNoAccount] = useState(false);
  const [busy, setBusy] = useState(false);
  const caUrl = localCaUrl();
  // the one-time token registers the invitee even with sign-up closed; the SDK's default clearTokens makes this a fresh
  // sign-in even with someone signed in
  const accept = () => {
    setNoAccount(false);
    void start({ redirectUri: callbackUri(), extraParams: { one_time_token: invite.token, login_hint: invite.email } });
  };
  const continueWith = async (way: string) => {
    setNoAccount(false);
    setBusy(true);
    const account = await makeInvitedAccount(invite);
    if (account === 'closed') return onClosed();
    if (account === 'ready') {
      rememberProviderTry(invite, way);
      // prompt=login: a session somebody else left in this browser must not answer for the invitee
      await start({ redirectUri: callbackUri(), directSignIn: { method: 'social', target: way }, prompt: [Prompt.Login, Prompt.Consent] });
    } else {
      setNoAccount(true);
    }
    setBusy(false);
  };
  const caHint = caUrl ? ` — ${t('login.signInFailedCaHint')}` : '';
  return (
    <>
      {ways.length > 0 && <p className="text-center text-[15px] font-semibold text-ink">{t('invite.choose')}</p>}
      {ways.map((way) => (
        <Button key={way} variant="primary" data-testid={`invite-with-${way}`} disabled={!onLine || busy} onClick={() => void continueWith(way)}>
          <Icon name={way} size={17} />
          {t('login.continueWith', { provider: PROVIDER_NAMES[way] })}
        </Button>
      ))}
      <Button variant={ways.length > 0 ? 'outline' : 'primary'} data-testid="invite-accept" disabled={!onLine || busy} onClick={accept}>
        {t(ways.length > 0 ? 'invite.password' : 'invite.accept')}
      </Button>
      {ways.length > 0 && (
        <p className="text-center text-[12px] leading-relaxed text-ink-3" data-testid="invite-same-address">
          {t('invite.sameAddress', { provider: ways.map((way) => PROVIDER_NAMES[way]).join(' / ') })} {ways.includes('apple') && t('invite.appleShare')}
        </p>
      )}
      {(noAccount || failed !== null) && (
        <p className="text-center text-[12px] leading-relaxed text-ink-3" data-testid="invite-accept-error">
          <Icon name="alert-circle-outline" size={13} color="var(--m-warning)" />{' '}
          {noAccount ? t('invite.accountFailed') : `${t('login.signInFailed')} ${failed}${caHint}`}
        </p>
      )}
    </>
  );
}

// the single-use token is spent on the TAP alone: a mail gateway that runs JavaScript would burn it on landing
// public: the invitee has no account yet
export function InviteScreen() {
  const { t } = useLang();
  const { token, email, refused } = useSearch({ strict: false }) as { token?: string; email?: string; refused?: string };
  const onLine = useOnLine();
  // without Logto there is no sign-in to accept into: the link is as unusable as an incomplete one
  const invite = token && email && logtoConfigured ? { token, email } : null;
  const [look, setLook] = useLook(invite, onLine);
  const closed = look === 'closed';

  return (
    <div className="m-fade flex h-full flex-col overflow-y-auto bg-bg" data-testid="screen-invite">
      <div className="mx-auto flex w-full max-w-[480px] flex-1 flex-col px-6 pb-[max(24px,env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-2.5 pt-[max(12px,env(safe-area-inset-top))]">
          <img src={leafUrl} alt="" className="h-9 w-9 object-contain" />
          <Logo size={24} />
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft">
            <Icon name={invite && !closed ? 'email-check-outline' : 'email-alert-outline'} size={26} color="var(--m-accent-deep)" />
          </span>
          <h1 className="m-h2 text-ink">{t(closed ? 'invite.closedTitle' : 'invite.title')}</h1>
          {invite && !closed && (
            <p className="max-w-[320px] text-sm text-ink-3" data-testid="invite-body">
              {t('invite.body', { email: invite.email })}
            </p>
          )}
          {closed && (
            <p className="max-w-[320px] text-sm text-ink-3" data-testid="invite-closed">
              {t('invite.closed')}
            </p>
          )}
          {!invite && (
            <p className="max-w-[320px] text-sm text-ink-3" data-testid="invite-invalid">
              {t('invite.invalid')}
            </p>
          )}
          {invite && !closed && refused && refused in PROVIDER_NAMES && (
            <p className="mt-2 max-w-[340px] rounded-card border border-line bg-surface px-4 py-3 text-left text-[13px] leading-relaxed text-ink-2" data-testid="invite-refused">
              {t('invite.refused', { provider: PROVIDER_NAMES[refused], email: invite.email })}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-3 pb-4">
          {invite && onLine && look === 'asking' && (
            <p className="text-center text-[13px] text-ink-3" data-testid="invite-checking">
              {t('invite.checking')}
            </p>
          )}
          {invite && !onLine && (
            <p className="flex items-center justify-center gap-1.5 text-center text-[12px] text-ink-3" data-testid="invite-offline-note">
              <Icon name="wifi-off" size={13} color="var(--m-warning)" />
              {t('login.offlineNote')}
            </p>
          )}
          {invite && typeof look === 'object' && <InviteWays invite={invite} ways={look.ways} onLine={onLine} onClosed={() => setLook('closed')} />}
          <Link
            to="/login"
            data-testid="invite-not-now"
            className="m-tap inline-flex h-12 items-center justify-center text-[14px] font-medium text-ink-3 underline"
          >
            {t(closed ? 'invite.toSignIn' : 'invite.notNow')}
          </Link>
        </div>
      </div>
    </div>
  );
}
