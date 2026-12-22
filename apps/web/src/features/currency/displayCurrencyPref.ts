import { PROFILE_META_KEY, saveProfile, type LocalProfile, type ProfileSaveState } from '@/application/profileSync';

type MetaStore = Parameters<typeof saveProfile>[0];

// the profile's own save: applies on this device at once, and for a signed-in person it is queued and sent again until
// the account has it. /me needs a display name: without one the choice stays here
export async function setDisplayCurrency(
  store: MetaStore,
  identityKind: string | undefined,
  currency: string | null,
): Promise<ProfileSaveState> {
  const profile = ((await store.metaGet(PROFILE_META_KEY))?.value ?? {}) as LocalProfile;
  const send = identityKind === 'user' && !!profile.name;
  return saveProfile(
    store,
    // '' = the server's clear sentinel
    { displayName: profile.name ?? '', picture: profile.picture, country: profile.country, displayCurrency: currency ?? '' },
    { send, waitMs: 4_000 },
  );
}
