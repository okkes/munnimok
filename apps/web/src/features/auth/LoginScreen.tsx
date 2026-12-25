import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from '@tanstack/react-router';
import { Prompt } from '@logto/react';
import { LANG_NAMES, LANGS, useLang } from '@/i18n';
import { localCaUrl, logtoConfigured } from '@/app/config';
import { useSession } from '@/app/session';
import { getApiCapabilities } from '@/lib/api';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Flag, langFlagCode } from '@/ui/Flag';
import { Logo } from '@/ui/Logo';
import { Sheet } from '@/ui/Sheet';
import { callbackUri } from './logto';
import { useStartSignIn } from './startSignIn';
import { clearDeviceDisconnected, wasDeviceDisconnected } from './deviceDisconnected';
import { settlePendingWipe } from './pendingWipe';
import { addFilledProfile, addOfflineProfile, listOfflineProfiles } from './offlineProfiles';
import type { OfflineProfile } from './offlineProfiles';
import type { OpenedBackup, Progress } from '@/application/backupFile';
import { replaceStore } from '@/db/openStore';
import { RestoreSheet } from '@/features/settings/RestoreSheet';
import { bundledWebBuild } from '@/lib/platform';
import { MINA_EXPR } from '@/features/mina/assets';

// Mina's fullscreen heads-up before a SECOND offline profile: profiles are separate worlds, spaces inside one split
// family/business/private; browser back = "go back"
function ProfilesInterstitial({ onContinue, onBack }: Readonly<{ onContinue: () => void; onBack: () => void }>) {
  const { t } = useLang();
  const backRef = useRef(onBack);
  backRef.current = onBack;
  useEffect(() => {
    window.history.pushState({ minaProfiles: true }, '');
    const onPop = () => backRef.current();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return createPortal(
    <div
      className="fixed inset-0 z-[130] flex flex-col items-center justify-center overflow-y-auto bg-bg px-window"
      style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 12px)' }}
      data-testid="mina-profiles-ask"
    >
      <div className="flex w-full max-w-[420px] flex-col items-center text-center">
        <img src={MINA_EXPR.thinking} alt="Mina" className="max-h-[38dvh] w-auto max-w-[240px] rounded-2xl object-contain" />
        <p className="mt-5 text-[19px] font-semibold text-ink">{t('mina.profiles.t')}</p>
        <p className="mt-2 max-w-[360px] text-[14px] leading-relaxed text-ink-2">{t('mina.profiles.b')}</p>
        <div className="mt-6 flex w-full max-w-[360px] flex-col gap-2">
          <Button data-testid="mina-profiles-continue" onClick={onContinue}>
            {t('mina.profiles.continue')}
          </Button>
          <Button variant="outline" data-testid="mina-profiles-back" onClick={onBack}>
            {t('mina.profiles.back')}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
import { continueLabel, continueOptions, readLastAccount } from './lastAccount';
import type { ContinueLabel } from './lastAccount';
import leafUrl from '@/assets/leaf.png';
import loginBgUrl from '@/assets/login-bg.png';
// re-encoded from a 2.2MB PNG: the login screen is precached
import desktopBgUrl from '@/assets/desktop-login-bg.jpg';

function useOnLine(): boolean {
  const [onLine, setOnLine] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnLine(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return onLine;
}

/** asked only from the sign-in button (Logto configured): demo/offline builds stay zero-network */
function useInviteOnly(): boolean {
  const [inviteOnly, setInviteOnly] = useState(false);
  useEffect(() => {
    let live = true;
    getApiCapabilities()
      .then((caps) => {
        if (live && caps.inviteOnly) setInviteOnly(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return inviteOnly;
}

const PROVIDER_ICONS: Partial<Record<string, string>> = { google: 'google', apple: 'apple' };

function signInText(t: ReturnType<typeof useLang>['t'], label: ContinueLabel | null): string {
  if (label?.kind === 'name') return t('login.continueAs', { name: label.name });
  if (label?.kind === 'provider') return t('login.continueWith', { provider: label.provider });
  return t('login.signIn');
}

function LogtoSignInButton({ onLine }: Readonly<{ onLine: boolean }>) {
  const { t } = useLang();
  const { start: signIn, failed } = useStartSignIn();
  const caUrl = localCaUrl();
  const inviteOnly = useInviteOnly();
  // #559: "Continue as" only where the way back in is known; otherwise the plain sign-in, never a name ending on an empty form
  const last = readLastAccount();
  const resume = continueOptions(last);
  const label = continueLabel(last);
  const providerIcon = label && last?.social ? PROVIDER_ICONS[last.social] : undefined;
  const start = (fresh: boolean) =>
    void signIn(fresh ? { redirectUri: callbackUri(), prompt: [Prompt.Login, Prompt.Consent] } : { redirectUri: callbackUri(), ...resume });
  return (
    <>
      <Button variant="primary" data-testid="login-signin-btn" disabled={!onLine} onClick={() => start(false)}>
        {providerIcon && <Icon name={providerIcon} size={17} />}
        {signInText(t, label)}
      </Button>
      {label && (
        <Button variant="outline" data-testid="login-another-account" disabled={!onLine} onClick={() => start(true)}>
          {t('login.anotherAccount')}
        </Button>
      )}
      {!onLine && (
        <p className="flex items-center justify-center gap-1.5 text-center text-[12px] text-ink-3" data-testid="login-offline-note">
          <Icon name="wifi-off" size={13} color="var(--m-warning)" />
          {t('login.offlineNote')}
        </p>
      )}
      {failed !== null && (
        <p className="text-center text-[12px] leading-relaxed text-ink-3" data-testid="login-signin-error">
          <Icon name="alert-circle-outline" size={13} color="var(--m-warning)" /> {t('login.signInFailed')} {failed}
          {caUrl ? ` — ${t('login.signInFailedCaHint')}` : ''}
        </p>
      )}
      {inviteOnly && (
        <p className="text-center text-[12px] leading-relaxed text-ink-3" data-testid="login-invite-only">
          {t('login.inviteOnly')}
        </p>
      )}
    </>
  );
}

function LangPill() {
  const { lang, setLang, t } = useLang();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        data-testid="login-lang-trigger"
        onClick={() => setOpen(true)}
        className="m-tap flex items-center gap-1.5 rounded-full border border-line bg-surface py-1.5 pr-2.5 pl-3 text-[12px] font-semibold text-ink-2 shadow-[0_2px_12px_rgba(0,0,0,0.10)]"
      >
        <Flag code={langFlagCode(lang)} size={18} />
        {LANG_NAMES[lang]}
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} color="var(--m-ink-3)" />
      </button>
      <Sheet historyEntry={false} open={open} onOpenChange={setOpen} title={t('login.language')} size="compact">
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          {LANGS.map((code) => (
            <button
              key={code}
              data-testid={`login-lang-${code}`}
              onClick={() => {
                setLang(code);
                setOpen(false);
              }}
              className="m-tap flex w-full items-center gap-2.5 border-b border-line-2 bg-transparent px-4 py-3 text-left text-[14px] text-ink last:border-0"
            >
              <Flag code={langFlagCode(code)} size={18} />
              <span className="flex-1">{LANG_NAMES[code]}</span>
              {lang === code && <Icon name="check" size={15} color="var(--m-accent)" />}
            </button>
          ))}
        </div>
      </Sheet>
    </>
  );
}

// #685: the wipe of a device disconnected elsewhere lands here; said once, the note is spent on arrival
// a step of /login like the offline sub-screens: the back button closes it
function DisconnectedNotice() {
  const { t } = useLang();
  const [open, setOpen] = useState(wasDeviceDisconnected);
  useEffect(() => {
    clearDeviceDisconnected();
  }, []);
  useEffect(() => {
    if (!open) return;
    window.history.pushState({ munniLogin: 'disconnected' }, '');
    const onPop = () => setOpen(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open]);
  const dismiss = () => {
    setOpen(false);
    window.history.back();
  };
  return (
    <Sheet historyEntry={false}
      open={open}
      onOpenChange={(next) => !next && dismiss()}
      title={t('login.disconnectedTitle')}
      size="compact"
      footer={
        <Button className="w-full" data-testid="login-disconnected-done" onClick={dismiss}>
          {t('action.done')}
        </Button>
      }
    >
      {open && (
        <div className="flex flex-col gap-3 pt-1" data-testid="login-disconnected">
          <p className="text-[14px] leading-relaxed text-ink-2">{t('login.disconnectedBody')}</p>
          <p className="text-[14px] leading-relaxed text-ink-2">{t('login.disconnectedAgain')}</p>
        </div>
      )}
    </Sheet>
  );
}

/** unavailable providers are hidden without Logto: a grey disabled wall reads as broken */
export function LoginScreen() {
  const { t } = useLang();
  const { login } = useSession();
  const navigate = useNavigate();
  const onLine = useOnLine();
  const caUrl = localCaUrl();
  // /login is one route: the offline sub-screens honor the browser back button by manual pushState + popstate
  const [offlineView, setOfflineView] = useState<'intro' | 'profiles' | null>(null);
  const [profileName, setProfileName] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [profilesAsk, setProfilesAsk] = useState(false);
  const profiles = listOfflineProfiles();

  const [restoring, setRestoring] = useState(false);
  // a step on top of the profiles closes alone
  const onTop = useRef(false);
  onTop.current = restoring || profilesAsk;

  useEffect(() => {
    void import('@/app/data').then(({ destroyIdentityData }) => settlePendingWipe(destroyIdentityData));
  }, []);

  useEffect(() => {
    if (!offlineView) return;
    const onPop = () => {
      if (!onTop.current) setOfflineView((v) => (v === 'profiles' ? 'intro' : null));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [offlineView]);

  const openOffline = () => {
    window.history.pushState({ munniLogin: 'offline' }, '');
    setOfflineView('intro');
  };

  const openProfiles = () => {
    window.history.pushState({ munniLogin: 'offline-profiles' }, '');
    setAttempted(false);
    setOfflineView('profiles');
  };

  const enterDemo = () => {
    login({ kind: 'demo' });
    void navigate({ to: '/home' });
  };

  const enterOffline = (profileId: string, replace = false) => {
    login({ kind: 'offline', profileId });
    void navigate({ to: '/home', replace });
  };

  const restored = useRef<OfflineProfile | null>(null);
  const restore = async (backup: OpenedBackup, onProgress: Progress) => {
    restored.current = await addFilledProfile(backup.head.name, backup.head.picture, (name) =>
      replaceStore(name, { use: 'own', build: bundledWebBuild() }, (store) => backup.fill(store, onProgress)),
    );
  };

  const createOffline = () => {
    if (!profileName.trim()) return;
    if (profiles.length > 0) {
      setProfilesAsk(true);
      return;
    }
    enterOffline(addOfflineProfile(profileName).id);
  };

  const confirmSecondProfile = () => {
    setProfilesAsk(false);
    enterOffline(addOfflineProfile(profileName).id);
  };

  if (offlineView === 'intro') {
    return (
      <div className="m-fade flex h-full flex-col overflow-y-auto bg-bg" data-testid="screen-offline-intro">
        <div className="mx-auto flex w-full max-w-[480px] flex-1 flex-col px-6 pb-[max(24px,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-1 pt-[max(12px,env(safe-area-inset-top))]">
            <button
              aria-label={t('action.back')}
              data-testid="offline-intro-back"
              onClick={() => window.history.back()}
              className="m-tap -ml-2 flex h-10 w-10 items-center justify-center border-none bg-transparent text-ink"
            >
              <Icon name="chevron-left" size={24} />
            </button>
          </div>
          <div className="flex flex-col items-center gap-2 pt-2 pb-5 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft">
              <Icon name="lock-outline" size={26} color="var(--m-accent-deep)" />
            </span>
            <h1 className="m-h2 text-ink">{t('offline.infoTitle')}</h1>
            <p className="max-w-[300px] text-sm text-ink-3">{t('offline.infoSubtitle')}</p>
          </div>

          <p className="pb-2 text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{t('offline.keepTitle')}</p>
          <div className="mb-4 overflow-hidden rounded-card border border-line bg-surface" data-testid="offline-keep-card">
            {(
              [
                ['shield-lock-outline', 'offline.keep1'],
                ['wallet-outline', 'offline.keep2'],
                ['fingerprint', 'offline.keep3'],
              ] as const
            ).map(([icon, key]) => (
              <div key={key} className="flex items-start gap-3 border-b border-line-2 px-4 py-3 last:border-0">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft">
                  <Icon name={icon} size={17} color="var(--m-accent-deep)" />
                </span>
                <span className="min-w-0 flex-1 text-[13px] leading-snug text-ink-2">{t(key)}</span>
              </div>
            ))}
          </div>

          <p className="pb-2 text-[12px] font-semibold tracking-wide text-ink-2 uppercase">{t('offline.loseTitle')}</p>
          <div className="mb-5 overflow-hidden rounded-card border border-line bg-surface" data-testid="offline-lose-card">
            {(
              [
                ['bank-off-outline', 'offline.lose1'],
                ['cloud-off-outline', 'offline.lose2'],
                ['account-group-outline', 'offline.lose3'],
              ] as const
            ).map(([icon, key]) => (
              <div key={key} className="flex items-start gap-3 border-b border-line-2 px-4 py-3 last:border-0">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bg-2">
                  <Icon name={icon} size={17} color="var(--m-ink-4)" />
                </span>
                <span className="min-w-0 flex-1 text-[13px] leading-snug text-ink-3">{t(key)}</span>
              </div>
            ))}
          </div>

          {/* right below the trade-off cards: mt-auto floated it to the bottom of tall desktop viewports */}
          <Button className="w-full" data-testid="offline-continue" onClick={openProfiles}>
            {t('offline.continueBtn')}
          </Button>
        </div>
      </div>
    );
  }

  if (offlineView === 'profiles') {
    return (
      <div className="m-fade flex h-full flex-col overflow-y-auto bg-bg" data-testid="screen-offline-profiles">
        <div className="mx-auto flex w-full max-w-[480px] flex-1 flex-col px-6 pb-[max(24px,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-1 pt-[max(12px,env(safe-area-inset-top))]">
            <button
              aria-label={t('action.back')}
              data-testid="offline-profiles-back"
              onClick={() => window.history.back()}
              className="m-tap -ml-2 flex h-10 w-10 items-center justify-center border-none bg-transparent text-ink"
            >
              <Icon name="chevron-left" size={24} />
            </button>
          </div>
          <div className="flex flex-col items-center gap-2 pt-2 pb-6 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft">
              <Icon name="account-lock-outline" size={26} color="var(--m-accent-deep)" />
            </span>
            <h1 className="m-h2 text-ink">{t(profiles.length ? 'offline.chooseProfile' : 'offline.createProfileTitle')}</h1>
            <p className="max-w-[300px] text-sm text-ink-3">{t(profiles.length ? 'offline.profilesHint' : 'offline.profileSub')}</p>
          </div>
          {profiles.length > 0 && (
            <div className="mb-4 overflow-hidden rounded-card border border-line bg-surface" data-testid="offline-profiles">
              {/* deleting a profile lives in Settings → Profile, like the online account */}
              {profiles.map((p) => (
                <button
                  key={p.id}
                  data-testid={`offline-profile-${p.id}`}
                  onClick={() => enterOffline(p.id)}
                  className="m-tap flex w-full min-w-0 items-center gap-3 border-none bg-transparent px-4 py-3.5 text-left text-[15px] text-ink"
                >
                  <Icon name="account-lock-outline" size={19} color="var(--m-ink-3)" />
                  <span className="flex-1 truncate">{p.name}</span>
                  <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
                </button>
              ))}
            </div>
          )}
          <FormBlockerNote show={attempted && !profileName.trim()} text={t('form.needName')} testId="offline-create-blocker" className="pb-2" />
          <div className="flex gap-2">
            <input
              data-testid="offline-name"
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              placeholder={t('login.namePlaceholder')}
              aria-invalid={attempted && !profileName.trim()}
              className={`h-11 min-w-0 flex-1 rounded-input border border-line bg-surface px-4 text-[14px] text-ink outline-none placeholder:text-ink-4${blockerRing(attempted && !profileName.trim())}`}
            />
            <Button
              size="sm"
              className="h-11"
              data-testid="offline-create"
              onClick={() => {
                if (!profileName.trim()) {
                  setAttempted(true);
                  return;
                }
                createOffline();
              }}
            >
              {t(profiles.length ? 'offline.addAnother' : 'offline.addProfile')}
            </Button>
          </div>
          <Button variant="ghost" className="mt-3 w-full" data-testid="offline-restore" onClick={() => setRestoring(true)}>
            <Icon name="file-lock-outline" size={17} />
            {t('backup.restoreFrom')}
          </Button>
        </div>
        <RestoreSheet
          open={restoring}
          onClose={() => setRestoring(false)}
          restore={restore}
          // the sheet's own step makes way for the app
          onRestored={() => restored.current && enterOffline(restored.current.id, true)}
        />
        {profilesAsk && <ProfilesInterstitial onContinue={confirmSecondProfile} onBack={() => setProfilesAsk(false)} />}
      </div>
    );
  }

  return (
    <div className="m-fade relative flex h-full flex-col overflow-y-auto bg-bg md:flex-row md:overflow-hidden" data-testid="screen-login">
      {/* #122: in dark mode the OS status icons and wordmark drown over LIGHT hero art, so a top scrim; light mode needs none */}
      <div
        aria-hidden="true"
        data-testid="login-top-scrim"
        className="pointer-events-none absolute inset-x-0 top-0 z-[5] hidden h-28 bg-gradient-to-b from-black/55 via-black/25 to-transparent dark:block"
      />
      <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-5 pt-[max(12px,env(safe-area-inset-top))] md:px-8 md:pt-6">
        <div className="flex items-center gap-2.5">
          <img src={leafUrl} alt="" className="h-9 w-9 object-contain" />
          <Logo size={24} />
        </div>
        <LangPill />
      </div>

      <div className="relative flex max-h-[min(400px,44vh)] shrink-0 items-end overflow-hidden md:hidden">
        <img src={loginBgUrl} alt="" aria-hidden="true" className="block h-auto w-full" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-b from-transparent to-bg" />
      </div>

      {/* the flat-lay is busy on the left and calm on the right, so the form card floats over the calm side */}
      <img
        src={desktopBgUrl}
        alt=""
        aria-hidden="true"
        data-testid="login-desktop-bg"
        className="pointer-events-none absolute inset-0 hidden h-full w-full object-cover object-left md:block"
      />

      <div className="relative flex flex-1 flex-col md:h-full md:items-end md:justify-center md:pr-[7vw]">
        <div className="flex flex-1 flex-col md:w-[440px] md:flex-none md:gap-2 md:rounded-3xl md:border md:border-line md:bg-surface/90 md:p-8 md:shadow-[0_16px_56px_rgba(0,0,0,0.14)] md:backdrop-blur-sm">
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center md:flex-none md:pb-6">
            <h1 className="m-h2 text-ink md:text-[32px]">{t('login.welcomeFirst')}</h1>
            <p className="max-w-[280px] text-sm text-ink-3">{t('login.subtitle')}</p>
          </div>

          <div className="flex flex-col gap-3 px-6 pb-4 md:w-[360px] md:px-0">
            {logtoConfigured && <LogtoSignInButton onLine={onLine} />}
            {logtoConfigured && (
              <div className="flex items-center gap-3 py-1">
                <div className="h-px flex-1 bg-line" />
                <span className="text-xs text-ink-4">{t('login.or')}</span>
                <div className="h-px flex-1 bg-line" />
              </div>
            )}
            <Button variant={logtoConfigured ? 'outline' : 'primary'} onClick={enterDemo} data-testid="login-demo-btn">
              <Icon name="account-eye-outline" size={18} />
              {t('login.demoUser')}
            </Button>
            <Button variant="ghost" onClick={openOffline} data-testid="login-offline-btn">
              <Icon name="lock-outline" size={16} />
              {t('offline.loginBtn')}
            </Button>
            {/* LOCAL builds only: sign-in opens the system browser, which does not inherit the app's bundled trust anchor */}
            {caUrl && (
              <div className="pt-1 text-center">
                <button
                  data-testid="login-trust-ca"
                  onClick={() => window.open(caUrl, '_blank', 'noopener')}
                  className="m-tap inline-flex items-center gap-1.5 border-none bg-transparent text-[12px] font-medium text-ink-3 underline"
                >
                  <Icon name="certificate-outline" size={14} />
                  {t('login.trustCa')}
                </button>
                <p className="mt-1 text-[11px] leading-snug text-ink-4" data-testid="login-trust-ca-hint">
                  {t('login.trustCaHint')}
                </p>
              </div>
            )}
          </div>
        </div>

        <p className="px-6 pb-[max(24px,env(safe-area-inset-bottom))] text-center text-[11px] text-ink-4 md:w-[440px] md:px-0 md:pt-3 md:pb-0">
          {t('login.terms')}
        </p>
      </div>
      <DisconnectedNotice />
    </div>
  );
}
