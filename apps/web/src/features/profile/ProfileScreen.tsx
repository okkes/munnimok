import { useEffect, useRef, useState } from 'react';
import { useLogto } from '@logto/react';
import { useNavigate } from '@tanstack/react-router';
import { logtoConfigured } from '@/app/config';
import { destroyIdentityData, useData } from '@/app/data';
import { Row } from '@/ui/primitives';
import { useSession } from '@/app/session';
import { deleteOfflineProfile, getOfflineProfile, updateOfflineProfile } from '@/features/auth/offlineProfiles';
import { forgetLastAccount } from '@/features/auth/lastAccount';
import { markPendingWipe, settlePendingWipe } from '@/features/auth/pendingWipe';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { decimalPlaceholder, decimalToInput } from '@/lib/money';
import { apiFetch } from '@/lib/api';
import { sendChange } from '@/lib/serverChange';
import { disablePush } from '@/lib/push';
import { downscaleImage, isDataImage } from '@/lib/image';
import { usePictureSource } from '@/ui/PictureSource';
import { COUNTRIES, CURRENCIES } from '@/domain/countries';
import { setPredictionCountry } from '@/domain/predictCategory';
import { MANUAL_RATES_META_KEY, readFxCache, readManualRates, unpublished, withTypedRate } from '@/lib/rates';
import { currenciesHeld, typedRatePairs } from '@/application/fxBook';
import { FieldSaveNote, useFieldSave } from '@/ui/WriteFailedNote';
import { PROFILE_META_KEY, adoptServerProfile, saveProfile, type LocalProfile, type MeAnswer, type ProfileSaveState } from '@/application/profileSync';
import { useQuery } from '@/db/useQuery';
import { AppBar, IconButton } from '@/ui/AppBar';
import { useDiscardGuard } from '@/ui/DiscardGuard';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { useFormField, useFormFill } from '@/ui/formFill';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { Flag } from '@/ui/Flag';
import { Sheet } from '@/ui/Sheet';
import { WebcamCaptureSheet, useWebcamDoor } from '@/ui/WebcamCaptureSheet';

/** avatar presets: "icon|color" */
export const AVATARS = [
  'account-outline|#08372B', 'emoticon-happy-outline|#3498DB', 'cat|#E67E22', 'dog|#795548',
  'rocket-launch-outline|#9B59B6', 'flower-outline|#E91E63', 'coffee-outline|#A8782B', 'bike|#27AE60',
  'gamepad-variant-outline|#E74C3C', 'music|#1ABC9C', 'book-open-outline|#2980B9', 'leaf|#16A085',
];

export function Avatar({ picture, size = 40 }: { picture?: string | null; size?: number }) {
  if (isDataImage(picture)) {
    return (
      <Picture
        src={picture!}
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
        data-testid="profile-avatar"
      />
    );
  }
  const [icon, written] = (picture ?? AVATARS[0]).split('|');
  // the colour lands in a style: anything but a plain hex colour could name an address the viewer's app would fetch
  const color = /^#[0-9a-f]{6}$/i.test(written ?? '') ? written : AVATARS[0].split('|')[1];
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full"
      style={{ width: size, height: size, background: `${color}22`, color }}
      data-testid="profile-avatar"
    >
      <Icon name={icon} size={size * 0.55} />
    </span>
  );
}

async function fetchUserProfile(
  store: ReturnType<typeof useData>['store'],
): Promise<{ name: string; picture: string | null; userId: string; country: string | null; displayCurrency: string | null } | null> {
  const res = await apiFetch('/me').catch(() => null);
  if (!res?.ok) return null;
  // keeps the local copy in step with the server (an avatar changed elsewhere lands here), an unsent edit of this device excepted
  const me = await adoptServerProfile(store, (await res.json()) as MeAnswer);
  return {
    name: me.displayName ?? '',
    picture: me.picture,
    userId: me.userId,
    country: me.country ?? null,
    displayCurrency: me.displayCurrency ?? null,
  };
}

interface StoredProfile {
  name: string;
  picture: string | null;
  country: string | null;
  displayCurrency: string | null;
}

const NOTHING_READ: StoredProfile = { name: '', picture: null, country: null, displayCurrency: null };

/** what this device keeps of the profile: all there is of a demo or offline one, a copy of an account's */
async function readDeviceProfile(identity: { kind: string; profileId?: string } | null, store: ReturnType<typeof useData>['store']): Promise<StoredProfile> {
  const localCopy = (await store.metaGet(PROFILE_META_KEY))?.value as LocalProfile | undefined;
  const offline = identity?.kind === 'offline' && identity.profileId ? getOfflineProfile(identity.profileId) : undefined;
  const unnamed = identity?.kind === 'demo' ? 'Demo' : '';
  return {
    name: (offline ? offline.name : localCopy?.name) ?? unnamed,
    picture: offline?.picture ?? localCopy?.picture ?? null,
    country: localCopy?.country ?? null,
    displayCurrency: localCopy?.displayCurrency ?? null,
  };
}

// signed-in: name + avatar are shared with friends/space members; demo and offline identities stay on the device
const savedLabel = (state: ProfileSaveState | null) => (state === 'local' ? 'profile.savedLocally' : 'profile.saved');

export function ProfileScreen() {
  const { t, lang } = useLang();
  const { store } = useData();
  const identity = useSession((s) => s.identity);
  const [stored, setStored] = useState(NOTHING_READ);
  // the account said what it holds, or this profile has none to ask
  const [answered, setAnswered] = useState(false);
  const fill = useFormFill('profile');
  const [name, setName] = useFormField(fill, stored.name);
  const [picture, setPicture, pictureChanged] = useFormField(fill, stored.picture ?? AVATARS[0]);
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [country, setCountry, countryChanged] = useFormField(fill, stored.country ?? 'NL');
  const [countryOpen, setCountryOpen] = useState(false);
  // null = "as recorded" (the default: no conversion anywhere)
  const [displayCurrency, setDisplayCurrency, currencyChanged] = useFormField(fill, stored.displayCurrency);
  const [displayCurrencyOpen, setDisplayCurrencyOpen] = useState(false);
  const [saveState, setSaveState] = useState<ProfileSaveState | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTyped, setDeleteTyped] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deletePhase, setDeletePhase] = useState<'server' | 'local' | null>(null);
  const [deleteError, setDeleteError] = useState<'refused' | 'unknown' | 'notSent' | null>(null);
  const [deleteProfileOpen, setDeleteProfileOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const webcamDoor = useWebcamDoor();
  const [webcamOpen, setWebcamOpen] = useState(false);
  const navigate = useNavigate();
  const logout = useSession((s) => s.logout);

  // account deletion (Apple 5.1.1(v)): the server erases everything, then the device forgets the identity (#307)
  const deleteAccount = async () => {
    const current = identity;
    if (current?.kind !== 'user') return;
    setDeleteBusy(true);
    setDeleteError(null);
    setDeletePhase('server');
    // asked twice it deletes what still stands, so pressing again after a lost answer is safe
    const { outcome } = await sendChange('/me', { method: 'DELETE' });
    if (outcome !== 'done') {
      setDeleteBusy(false);
      setDeletePhase(null);
      setDeleteError(outcome);
      return;
    }
    setDeletePhase('local');
    logout();
    // #559: the login screen no longer offers to continue as an account that is gone
    forgetLastAccount();
    // the server erased the account with its devices: only this device's own registration is left to end
    void disablePush({ server: false }).catch(() => undefined);
    // #363: the server side is gone and this screen with it: a copy that stays is cleared again by the sign-in screen
    markPendingWipe(current);
    await settlePendingWipe(destroyIdentityData);
    await navigate({ to: '/login' });
  };

  // offline mirror: the delete lives HERE, not on the chooser; sign out first so the DataProvider closes the store
  const deleteOfflineData = async () => {
    const current = identity;
    if (current?.kind !== 'offline') return;
    logout();
    await deleteOfflineProfile(current.profileId);
    await navigate({ to: '/login' });
  };

  const onPhotoPicked = async (file: File | undefined) => {
    if (!file) return;
    try {
      setPicture(await downscaleImage(file, 256));
    } catch {
      // unreadable file — keep the current avatar
    }
  };

  const { pick: pickPhoto, sheet: pictureSheet } = usePictureSource((file) => void onPhotoPicked(file), () => fileRef.current?.click());

  // what a save here wrote: an answer asked for before that save does not take it back
  const savedHere = useRef<Partial<StoredProfile>>({});
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const kept = await readDeviceProfile(identity, store);
      if (cancelled) return;
      setStored({ ...kept, ...savedHere.current });
      const me = identity?.kind === 'user' ? await fetchUserProfile(store) : null;
      if (cancelled) return;
      if (me) {
        const { userId: id, ...account } = me;
        setStored({ ...account, country: account.country ?? kept.country, ...savedHere.current });
        setUserId(id);
      }
      setAnswered(!!me || identity?.kind !== 'user');
    })();
    return () => {
      cancelled = true;
    };
  }, [identity, store]);
  const profileDirty =
    name !== stored.name || picture !== (stored.picture ?? AVATARS[0]) || country !== (stored.country ?? 'NL') || displayCurrency !== stored.displayCurrency;
  const { guardedBack, sheet: discardSheet } = useDiscardGuard(profileDirty);

  const save = async () => {
    if (!name.trim()) return;
    setSaveState(null);
    // until the account answered, a field nobody changed is left out: what the form shows for it may be older, or a default
    const written: Partial<StoredProfile> & { name: string } = {
      name: name.trim(),
      ...(answered || pictureChanged ? { picture } : {}),
      ...(answered || countryChanged ? { country } : {}),
      ...(answered || currencyChanged ? { displayCurrency } : {}),
    };
    if (identity?.kind === 'offline') updateOfflineProfile(identity.profileId, { name: written.name, ...(written.picture ? { picture: written.picture } : {}) });
    const state = await saveProfile(
      store,
      {
        displayName: written.name,
        ...(written.picture ? { picture: written.picture } : {}),
        ...(written.country ? { country: written.country } : {}),
        // '' = the server's explicit "clear back to as recorded"
        ...(written.displayCurrency === undefined ? {} : { displayCurrency: written.displayCurrency ?? '' }),
      },
      { send: identity?.kind === 'user' },
    );
    setSaveState(state);
    // refused or not kept: the form stays a draft
    if (state === 'refused' || state === 'failed') return;
    if (written.country) setPredictionCountry(written.country);
    savedHere.current = { ...savedHere.current, ...written };
    setStored((before) => ({ ...before, ...written }));
    fill.saved();
    setAttempted(false);
    setJustSaved(true);
    setTimeout(() => setJustSaved(false), 1500);
  };

  const copyId = () => {
    if (!userId) return;
    void navigator.clipboard?.writeText(userId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-profile">
      <AppBar
        title={t('profile.title')}
        leading={
          <IconButton label={t('action.back')} testId="profile-back" onClick={guardedBack}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
      />
      {discardSheet}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="flex flex-col items-center gap-1.5 py-5">
          <Avatar picture={picture} size={72} />
          {name.trim() && (
            <span className="text-[14px] font-medium text-ink" data-testid="profile-preview-name">
              {name.trim()}
            </span>
          )}
        </div>

        <div className="m-cap mb-1 px-1">{t('profile.avatar')}</div>
        <div className="grid grid-cols-6 gap-2">
          {AVATARS.map((preset) => (
            <button
              key={preset}
              data-testid={`profile-avatar-${preset.split('|')[0]}`}
              onClick={() => setPicture(preset)}
              className={`m-tap flex h-11 items-center justify-center rounded-xl border ${
                picture === preset ? 'border-accent bg-accent-soft' : 'border-line bg-surface'
              }`}
            >
              <Avatar picture={preset} size={28} />
            </button>
          ))}
        </div>
        {pictureSheet}
        {/* own photo: downscaled on-device, synced as a tiny data URL */}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          data-testid="profile-photo-input"
          onChange={(e) => void onPhotoPicked(e.target.files?.[0])}
        />
        <div className="mt-2 flex gap-2">
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            data-testid="profile-photo-upload"
            onClick={pickPhoto}
          >
            <Icon name="upload-outline" size={16} />
            {isDataImage(picture) ? t('profile.photoReplace') : t('profile.photoUpload')}
          </Button>
          {webcamDoor && (
            <Button variant="outline" size="sm" data-testid="profile-photo-webcam" onClick={() => setWebcamOpen(true)}>
              <Icon name="camera-outline" size={16} />
              {t('webcam.use')}
            </Button>
          )}
        </div>

        <div className="m-cap mt-5 mb-1 px-1">{t('profile.displayName')}</div>
        <input
          data-testid="profile-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('profile.displayName')}
          aria-invalid={attempted && !name.trim()}
          className={`h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3${blockerRing(attempted && !name.trim())}`}
        />
        <FormBlockerNote show={attempted && !name.trim()} text={t('form.needName')} testId="profile-save-blocker" className="mt-1 px-1" />

        <div className="m-cap mt-5 mb-1 px-1">{t('onboarding.countryLabel')}</div>
        <button
          data-testid="profile-country"
          onClick={() => setCountryOpen(true)}
          className="m-tap flex h-12 w-full items-center gap-3 rounded-input border border-line bg-surface px-4 text-left text-[15px] text-ink"
        >
          <Flag code={country} size={20} />
          <span className="flex-1">{COUNTRIES.find((c) => c.code === country)?.[lang] ?? country}</span>
          <Icon name="chevron-down" size={18} color="var(--m-ink-4)" />
        </button>
        <p className="mt-1 px-1 text-[12px] leading-snug text-ink-3">{t('profile.countryInfo')}</p>

        <Sheet open={countryOpen} onOpenChange={setCountryOpen} title={t('onboarding.countryLabel')} size="tall" dragHandle>
          {COUNTRIES.map((c) => (
            <button
              key={c.code}
              data-testid={`profile-country-${c.code}`}
              onClick={() => {
                setCountry(c.code);
                setCountryOpen(false);
              }}
              className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-1 py-2.5 text-left text-[14px] text-ink"
            >
              <Flag code={c.code} size={20} />
              <span className="flex-1">{c[lang]}</span>
              {country === c.code && <Icon name="check" size={15} color="var(--m-accent)" />}
            </button>
          ))}
        </Sheet>

        {/* display currency is a rendering lens: every conversion shows ≈, the data never changes */}
        <div className="m-cap mt-5 mb-1 px-1">{t('profile.displayCurrency')}</div>
        <button
          data-testid="profile-display-currency"
          onClick={() => setDisplayCurrencyOpen(true)}
          className="m-tap flex h-12 w-full items-center gap-3 rounded-input border border-line bg-surface px-4 text-left text-[15px] text-ink"
        >
          <Icon name="cash-multiple" size={20} color="var(--m-ink-3)" />
          <span className="flex-1">{displayCurrency ?? t('profile.displayCurrencyAsRecorded')}</span>
          <Icon name="chevron-down" size={18} color="var(--m-ink-4)" />
        </button>
        <p className="mt-1 px-1 text-[12px] leading-snug text-ink-3">{t('profile.displayCurrencyInfo')}</p>
        <ManualRatesEditor display={displayCurrency} />

        <Sheet open={displayCurrencyOpen} onOpenChange={setDisplayCurrencyOpen} title={t('profile.displayCurrency')} size="form" dragHandle>
          <div className="flex flex-col pt-1">
            <button
              data-testid="display-currency-off"
              onClick={() => {
                setDisplayCurrency(null);
                setDisplayCurrencyOpen(false);
              }}
              className="m-tap flex items-center gap-3 border-b border-line-2 border-none bg-transparent px-1 py-3 text-left text-[14px] text-ink"
            >
              <span className="flex-1">{t('profile.displayCurrencyAsRecorded')}</span>
              {!displayCurrency && <Icon name="check" size={15} color="var(--m-accent)" />}
            </button>
            {CURRENCIES.map((c) => (
              <button
                key={c}
                data-testid={`display-currency-${c}`}
                onClick={() => {
                  setDisplayCurrency(c);
                  setDisplayCurrencyOpen(false);
                }}
                className="m-tap flex items-center gap-3 border-none bg-transparent px-1 py-3 text-left text-[14px] text-ink"
              >
                <span className="flex-1 font-mono">{c}</span>
                {displayCurrency === c && <Icon name="check" size={15} color="var(--m-accent)" />}
              </button>
            ))}
          </div>
        </Sheet>

        <Button
          className="mt-4 w-full"
          data-testid="profile-save"
          onClick={() => {
            if (!name.trim()) {
              setAttempted(true);
              return;
            }
            void save();
          }}
        >
          {t(justSaved ? savedLabel(saveState) : 'action.save')}
        </Button>
        {saveState === 'local' && (
          <p className="mt-2 px-1 text-[12px] text-ink-3" data-testid="profile-save-local">
            {t('profile.savedLocallyNote')}
          </p>
        )}
        <FormBlockerNote show={saveState === 'failed'} text={t('profile.saveFailed')} testId="profile-save-failed" className="mt-2 px-1" />
        <FormBlockerNote show={saveState === 'refused'} text={t('profile.saveRefused')} testId="profile-save-refused" className="mt-2 px-1" />

        {identity?.kind === 'user' && (
          <div className="mt-6 overflow-hidden rounded-card border border-line bg-surface">
            <button
              data-testid="profile-copy-id"
              onClick={copyId}
              className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3 text-left"
            >
              <span className="min-w-0 flex-1">
                <span className="m-cap block">{t('profile.userId')}</span>
                <span className="block truncate font-mono text-[12px] text-ink-2">{userId ?? '…'}</span>
              </span>
              <Icon name={copied ? 'check' : 'content-copy'} size={16} color={copied ? 'var(--m-accent)' : 'var(--m-ink-3)'} />
            </button>
            <div className="mx-4 h-px bg-line-2" />
            <div className="px-4 py-3">
              <span className="m-cap block">{t('profile.email')}</span>
              <span className="block truncate text-[13px] text-ink-2" data-testid="profile-email">
                {email ?? '—'}
              </span>
            </div>
          </div>
        )}
        {identity?.kind === 'user' && <EmailLoader onEmail={setEmail} sub={identity.sub} />}

        {/* identity-level danger zone belongs to the PROFILE, not app settings; always last */}
        {/* logged-in devices live in Global settings (#159) */}
        {identity?.kind === 'user' && (
          <div className="mt-6 overflow-hidden rounded-card border border-line bg-surface">
            <Row
              testId="settings-go-offline"
              icon="wifi-off"
              title={t('goOffline.title')}
              sub={t('goOffline.rowSub')}
              onClick={() => void navigate({ to: '/settings/go-offline' })}
            />
            <button
              data-testid="settings-delete-account"
              onClick={() => {
                setDeleteTyped('');
                setDeleteError(null);
                setDeleteOpen(true);
              }}
              className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3.5 text-left text-[15px] text-negative"
            >
              <Icon name="account-remove-outline" size={20} />
              <span className="min-w-0 flex-1">
                <span className="block">{t('settings.deleteAccount')}</span>
                <span className="block text-[11px] text-ink-3">{t('settings.deleteAccountSub')}</span>
              </span>
            </button>
          </div>
        )}
        {identity?.kind === 'offline' && (
          <div className="mt-6 overflow-hidden rounded-card border border-line bg-surface">
            <button
              data-testid="settings-delete-profile"
              onClick={() => setDeleteProfileOpen(true)}
              className="m-tap flex w-full items-center gap-3 border-none bg-transparent px-4 py-3.5 text-left text-[15px] text-negative"
            >
              <Icon name="account-remove-outline" size={20} />
              <span className="min-w-0 flex-1">
                <span className="block">{t('offline.deleteRow')}</span>
                <span className="block text-[11px] text-ink-3">{t('offline.deleteRowSub')}</span>
              </span>
            </button>
          </div>
        )}
      </div>

      <WebcamCaptureSheet open={webcamOpen} onOpenChange={setWebcamOpen} onCapture={(file) => void onPhotoPicked(file)} />

      <DangerConfirmSheet
        open={deleteProfileOpen}
        onOpenChange={setDeleteProfileOpen}
        title={t('offline.deleteTitle')}
        body={t('offline.deleteBody', { name })}
        onConfirm={() => void deleteOfflineData()}
        testId="offline-delete"
      />

      {/* typed confirmation; #307: while deleting, the sheet locks (busyNote) and narrates the stage */}
      <Sheet
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('settings.deleteAccountTitle')}
        size="form"
        busyNote={deleteBusy ? t('settings.deleteBusyNote') : null}
      >
        <div className="flex flex-col gap-3 pt-1">
          <p className="text-[13px] text-ink-2">{t('settings.deleteAccountBody')}</p>
          <p className="text-[12px] text-ink-3">{t('settings.deleteTypePrompt', { word: t('settings.deleteTypeWord') })}</p>
          <input
            data-testid="delete-account-input"
            value={deleteTyped}
            onChange={(e) => setDeleteTyped(e.target.value)}
            placeholder={t('settings.deleteTypeWord')}
            autoCapitalize="characters"
            disabled={deleteBusy}
            className="h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none disabled:opacity-40"
          />
          {deleteError && (
            <p className="text-[12px] text-negative" data-testid="delete-account-error">
              {t(deleteError === 'unknown' ? 'change.unconfirmed' : 'settings.deleteFailed')}
            </p>
          )}
          {deleteBusy && (
            <p className="flex items-center gap-2 text-[12px] text-ink-2" data-testid="delete-account-progress">
              <span className="inline-flex animate-spin">
                <Icon name="loading" size={14} />
              </span>
              {deletePhase === 'local' ? t('settings.deleteBusyLocal') : t('settings.deleteBusyServer')}
            </p>
          )}
          <button
            data-testid="delete-account-confirm"
            disabled={deleteBusy || deleteTyped.trim().toUpperCase() !== t('settings.deleteTypeWord')}
            onClick={() => void deleteAccount()}
            className="m-tap h-12 rounded-input border-none bg-negative font-semibold text-on-negative disabled:opacity-40"
          >
            {deleteBusy ? '…' : t('settings.deleteAccountConfirm')}
          </button>
        </div>
      </Sheet>
    </div>
  );
}

const rateText = (rate: number | undefined, lang: Lang): string => (rate === undefined ? '' : decimalToInput(rate, lang));

// an offline profile never fetches a rate, and the ECB publishes none for some currencies: there a typed pair is the
// only source, kept on the device because it only ever gives an estimate
function ManualRatesEditor({ display }: Readonly<{ display: string | null }>) {
  const { t } = useLang();
  const { store } = useData();
  const online = useSession((s) => s.identity?.kind === 'user');
  const held = useQuery(store, async () => currenciesHeld(store), []);
  const cache = useQuery(store, async () => readFxCache(store), [], undefined, 'rates:fx');
  const manual = useQuery(store, async () => readManualRates(store), [], undefined, 'rates:manual');
  if (!held || !cache || !manual) return null;
  const pairs = typedRatePairs(held, display, online ? (code) => unpublished(cache, code) : () => true);
  if (pairs.length === 0) return null;


  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="m-cap px-1">{t('profile.manualRates')}</div>
      <p className="-mt-1 px-1 text-[12px] leading-snug text-ink-3">{t(online ? 'profile.manualRatesInfoUnpublished' : 'profile.manualRatesInfo')}</p>
      {pairs.map(([from, to]) => (
        <ManualRateField key={`${from}>${to}`} from={from} to={to} kept={manual} testId={to === display ? `manual-rate-${from}` : `manual-rate-${from}-${to}`} />
      ))}
    </div>
  );
}

function ManualRateField({ from, to, kept, testId }: Readonly<{ from: string; to: string; kept: Record<string, number>; testId: string }>) {
  const { t, lang } = useLang();
  const { store } = useData();
  const pair = `${from}>${to}`;
  const stored = rateText(kept[pair], lang);
  const fill = useFormFill(pair);
  const [text, setText] = useFormField(fill, stored);
  const write = async () => {
    // read again: the rate typed just before this one may still be on its way to the list this field was drawn from
    const next = withTypedRate(await readManualRates(store), pair, text);
    if (!next) return;
    // one pair, one direction: a value typed here replaces one kept the other way round
    if (text.trim()) delete next[`${to}>${from}`];
    await store.metaPut(MANUAL_RATES_META_KEY, next);
  };
  const usable = withTypedRate(kept, pair, text) !== null;
  const save = useFieldSave('manual-rates', { openOn: fill.opening, text: text.trim(), stored, write: usable ? write : null, landed: fill.saved, startOver: fill.startOver });
  return (
    <div>
      <label className="flex items-center gap-3 text-[13px] text-ink-2">
        <span className="w-24 font-mono">1 {from} =</span>
        <input
          data-testid={testId}
          type="text"
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={save.blur}
          aria-invalid={!usable}
          placeholder={decimalPlaceholder(2, lang)}
          className={`h-10 w-28 rounded-input border border-line bg-surface px-3 text-[14px] text-ink outline-none placeholder:text-ink-3${usable ? '' : blockerRing(true)}`}
        />
        <span className="font-mono text-ink-3">{to}</span>
      </label>
      {!usable && (
        <p className="px-1 pt-1 text-[12px] leading-snug text-negative" data-testid={`${testId}-unusable`}>
          {t('profile.rateUnusable')}
        </p>
      )}
      <FieldSaveNote save={save} testId={`${testId}-failed`} className="mt-1" />
    </div>
  );
}

function EmailLoader({ onEmail, sub }: { onEmail: (email: string) => void; sub: string }) {
  useEffect(() => {
    if (!logtoConfigured) onEmail(sub);
  }, [onEmail, sub]);
  if (!logtoConfigured) return null;
  return <LogtoEmailLoader onEmail={onEmail} />;
}

function LogtoEmailLoader({ onEmail }: { onEmail: (email: string) => void }) {
  const { getIdTokenClaims } = useLogto();
  useEffect(() => {
    void getIdTokenClaims().then((claims) => {
      const value = claims?.email ?? claims?.username ?? claims?.sub;
      if (value) onEmail(value);
    });
  }, [getIdTokenClaims, onEmail]);
  return null;
}
