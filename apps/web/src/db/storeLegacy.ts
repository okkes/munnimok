// phones of earlier builds ran on the browser's database when their encrypted one would not open, and kept here which
// of the two held an identity's data. Nothing writes "away" any more; what those builds left is read once, at the first
// start that moves the copy into the encrypted database

const AWAY_PREFIX = 'munni_store_away:';

/** the device-wide switch from before that: '0' sent every identity to the browser's database */
const LEGACY_FLAG_KEY = 'munni_encrypted_store';

export interface Away {
  /** the copy stands in the encrypted database already: what is left in the browser's only waits to be dropped */
  moved: boolean;
  /** the identity was erased here while its encrypted database could not be reached: what that one holds is not read */
  wiped: boolean;
}

const keyOf = (name: string): string => `${AWAY_PREFIX}${name}`;

export function readAway(name: string): Away | null {
  const raw = localStorage.getItem(keyOf(name));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as { movedAt?: unknown; wiped?: unknown } | null;
    return { moved: parsed?.movedAt !== undefined, wiped: parsed?.wiped === true };
  } catch {
    // the key being there is what says "away"
    return { moved: false, wiped: false };
  }
}

/** identities erased while their encrypted database was out of reach */
export const wipedNames = (): string[] =>
  Object.keys(localStorage)
    .filter((key) => key.startsWith(AWAY_PREFIX))
    .map((key) => key.slice(AWAY_PREFIX.length))
    .filter((name) => readAway(name)?.wiped === true);

export function markMoved(name: string): void {
  localStorage.setItem(keyOf(name), JSON.stringify({ movedAt: 1 }));
}

export function clearAway(name: string): void {
  localStorage.removeItem(keyOf(name));
}

// the old switch named no database: every copy the browser's database holds was the current one under it, so each gets its
// own key before the switch goes. Keys first: a start cut short in between finds the switch again and repeats the step
export async function adoptLegacyFlag(fallbackNames: () => Promise<string[]>): Promise<void> {
  if (localStorage.getItem(LEGACY_FLAG_KEY) !== '0') return;
  for (const name of await fallbackNames()) {
    if (readAway(name) === null) localStorage.setItem(keyOf(name), '{}');
  }
  localStorage.removeItem(LEGACY_FLAG_KEY);
}
