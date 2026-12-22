import { nativeKeep } from '@/lib/platform';
import type { NativeKeep } from '@/lib/platform';
import { HlcClock } from '@/sync/hlc';
import type { HlcState } from '@/sync/hlc';

const DEVICE_KEY = 'munni_device_id';
/** the id's second home on a phone, outside the web view's storage */
const KEPT_KEY = 'munni.device';
const KEPT_SHAPE = /^[\w-]{8,64}$/;
const HLC_KEY = 'munni_hlc_state';

/** Stable per-browser-profile device id, shared across identities. */
export function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    // short id: HLCs embed it in every field version, so keep it compact
    id = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

const storedId = (): string | null => {
  try {
    return localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
};

export type DeviceSettled = 'none' | 'same' | 'restored' | 'kept';

/** The phone app, before anything asks for the id. Deleting the app empties the web view's storage but not the iPhone's
 *  keychain, so the app installed again is the device it was and not one more in the person's list (#685). The id in
 *  storage always wins; the keychain only stands in for one that is gone. Never throws: the app starts either way */
export async function settleDeviceId(keep: NativeKeep | null = nativeKeep()): Promise<DeviceSettled> {
  if (!keep) return 'none';
  try {
    const kept = await keep.read(KEPT_KEY);
    // read again after the wait: an id made meanwhile is in use already
    if (!storedId() && kept && KEPT_SHAPE.test(kept)) {
      localStorage.setItem(DEVICE_KEY, kept);
      return 'restored';
    }
    const id = getDeviceId();
    if (kept === id) return 'same';
    // not waited for: a keychain slow to write must not hold the start, and the next start writes again
    void keep.write(KEPT_KEY, id).catch(() => undefined);
    return 'kept';
  } catch {
    return 'none';
  }
}

function readHlcState(): HlcState | undefined {
  try {
    const raw = localStorage.getItem(HLC_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as HlcState;
    if (typeof parsed.lastWallMs === 'number' && typeof parsed.counter === 'number') return parsed;
  } catch {
    // corrupted state — start fresh; HLC still moves forward via wall clock
  }
  return undefined;
}

let clock: HlcClock | null = null;

// a disconnect erases this copy; the SERVER keeps refusing the id it disconnected, for good. Without a new id the same
// browser or phone signed in, was refused and wiped again, every time (#685) — a disconnect is a wipe, not a ban
export function forgetDeviceId(keep: NativeKeep | null = nativeKeep()): void {
  try {
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    // storage unavailable: nothing was remembered
  }
  clock = null;
  if (!keep) return;
  // the keychain would hand the refused id back at the next start: its successor is made now and kept in its place
  try {
    void keep.write(KEPT_KEY, getDeviceId()).catch(() => undefined);
  } catch {
    // no storage for a new id: the next start makes one
  }
}

/** The one clock for this device. Persisted so restarts never reissue stamps. */
export function getClock(): HlcClock {
  clock ??= new HlcClock(getDeviceId(), readHlcState(), Date.now, (state) => {
    try {
      localStorage.setItem(HLC_KEY, JSON.stringify(state));
    } catch {
      // full or blocked storage must not fail every write and pull: the wall clock still moves the next start forward
    }
  });
  return clock;
}
