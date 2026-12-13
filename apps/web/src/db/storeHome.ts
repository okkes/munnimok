// where an identity's copy lives on a phone, and how its way back to the encrypted store stands. One localStorage key
// per database: it outlives both stores, and one write is all that moves a database from one store to the other

export const AWAY_PREFIX = 'munni_store_away:';

/** the device-wide switch of earlier builds: '0' sent every identity to the fallback store, and nothing took it back */
export const LEGACY_FLAG_KEY = 'munni_encrypted_store';

export interface Away {
  /** when the encrypted store first refused; 0 for a phone that fell back before this was kept */
  since: number;
  /** ways back that did not arrive */
  tries: number;
  /** no way back is tried before this */
  nextTryAt: number;
  /** the copy stands in the encrypted store and the app runs on it: the fallback copy only waits to be dropped */
  movedAt?: number;
  /** the identity was erased here while its encrypted store could not be reached: what that store still holds is the
   *  erased identity's, and the way back empties it without reading it */
  wiped?: true;
}

// minutes first (a hiccup at one start is over at the next), a day at most: a phone that cannot go back today is
// asked again tomorrow, not at the next release
export const RETRY_WAITS_MS: readonly number[] = [10 * 60_000, 60 * 60_000, 6 * 3_600_000, 24 * 3_600_000];

export const retryWait = (tries: number): number => RETRY_WAITS_MS[Math.min(Math.max(tries, 0), RETRY_WAITS_MS.length - 1)];

const keyOf = (name: string): string => `${AWAY_PREFIX}${name}`;

const whole = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);

export function readAway(name: string): Away | null {
  const raw = localStorage.getItem(keyOf(name));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Away> | null;
    const away: Away = { since: whole(parsed?.since), tries: whole(parsed?.tries), nextTryAt: whole(parsed?.nextTryAt) };
    if (parsed?.wiped === true) away.wiped = true;
    return parsed?.movedAt === undefined ? away : { ...away, movedAt: whole(parsed.movedAt) };
  } catch {
    // the key being there is what says "away"; an unreadable schedule starts over
    return { since: 0, tries: 0, nextTryAt: 0 };
  }
}

export function writeAway(name: string, away: Away): void {
  localStorage.setItem(keyOf(name), JSON.stringify(away));
}

export function clearAway(name: string): void {
  localStorage.removeItem(keyOf(name));
}

/** what a failed open or a failed way back leaves behind: still away, and when to try next */
export function afterFailure(away: Away | null, now: number): Away {
  if (!away) return { since: now, tries: 0, nextTryAt: now + retryWait(0) };
  const tries = away.tries + 1;
  return { since: away.since, tries, nextTryAt: now + retryWait(tries), ...(away.wiped ? { wiped: true as const } : {}) };
}

/** an identity erased while its encrypted store was out of reach: a fresh fallback copy is the current one, and the
 *  way back is tried at the next start */
export const erasedAway = (now: number): Away => ({ since: now, tries: 0, nextTryAt: 0, wiped: true });

/** the copy arrived: from this write on the encrypted store is the current one */
export const arrived = (away: Away, now: number): Away => ({ since: away.since, tries: away.tries, nextTryAt: 0, movedAt: now });

/** the next start tries the way back whatever the schedule says (the person asked for a fresh start) */
export function tryHomeAtNextStart(name: string): void {
  const away = readAway(name);
  if (away && away.movedAt === undefined) writeAway(name, { ...away, nextTryAt: 0 });
}

// the old switch named no database: every copy the fallback store holds was the current one under it, so each gets its
// own key before the switch goes. Keys first: a start cut short in between finds the switch again and repeats the step
export async function adoptLegacyFlag(fallbackNames: () => Promise<string[]>): Promise<void> {
  if (localStorage.getItem(LEGACY_FLAG_KEY) !== '0') return;
  for (const name of await fallbackNames()) {
    if (readAway(name) === null) writeAway(name, { since: 0, tries: 0, nextTryAt: 0 });
  }
  localStorage.removeItem(LEGACY_FLAG_KEY);
}
