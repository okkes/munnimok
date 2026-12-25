import type { Identity } from '@/app/session';

export interface GoOfflineOptions {
  dropSpaceIds: readonly string[];
  profileName: string;
  profilePicture?: string;
}

/** `server` until the server confirmed its deletion, then `device` */
export type GoOfflineStep = 'server' | 'device';

export interface GoOfflineProgress extends GoOfflineOptions {
  sub: string;
  /** the store the profile adopts: once the login is handed a fresh one, this is how the conversion still finds it */
  storeKey: string;
  step: GoOfflineStep;
  /** a deletion request went out: a later refusal no longer proves the account still stands */
  asked?: boolean;
}

// a small module of its own: the router and the app's start read it before any screen code is loaded
const PROGRESS_KEY = 'munni_go_offline';

/** the conversion this login started and did not finish */
export function pendingConversion(identity: Identity | null): GoOfflineProgress | null {
  if (identity?.kind !== 'user') return null;
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    const progress = raw ? (JSON.parse(raw) as GoOfflineProgress) : null;
    return progress?.sub === identity.sub ? progress : null;
  } catch {
    return null;
  }
}

export function saveConversion(progress: GoOfflineProgress): void {
  localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
}

export function clearConversion(): void {
  localStorage.removeItem(PROGRESS_KEY);
}
