import { getDeviceId } from '@/db/device';
import { config } from './config';
import type { Identity } from './session';
import { isSessionExpired, subscribeSessionExpiry } from './sessionExpiry';

// #685: disconnecting a device ends its sign-in at the sign-in service too. Once its access token had run out the
// device could ask the API nothing as itself: it never heard the 410 that erases it and read "session expired" with
// every row still on it. While its session is gone it asks with the two ids only its account and it hold, and a yes
// raises the same erase the 410 does

const ASK_EVERY_MS = 60_000;
const ASK_LIMIT_MS = 10_000;

/** true when the server holds this device as disconnected; any other answer, or none, is a no */
export async function deviceWasDisconnected(sub: string): Promise<boolean> {
  try {
    const response = await fetch(`${config.apiUrl}/devices/standing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sub, deviceId: getDeviceId() }),
      signal: AbortSignal.timeout(ASK_LIMIT_MS),
    });
    if (!response.ok) return false;
    return ((await response.json()) as { revoked?: boolean }).revoked === true;
  } catch {
    return false;
  }
}

/** asks while the session is gone: the moment it goes, and when the device comes back online or to the front */
export function watchDeviceStanding(identity: Identity): () => void {
  // a test identity's session never ends, and the other kinds have no server
  if (identity.kind !== 'user' || identity.testAuth) return () => undefined;
  const { sub } = identity;
  let lastAskedAt = 0;
  let stopped = false;
  const ask = (now: boolean): void => {
    if (stopped || !isSessionExpired() || !navigator.onLine) return;
    if (!now && Date.now() - lastAskedAt < ASK_EVERY_MS) return;
    lastAskedAt = Date.now();
    void deviceWasDisconnected(sub).then((disconnected) => {
      if (disconnected && !stopped) globalThis.dispatchEvent(new CustomEvent('munni:device-revoked'));
    });
  };
  const onOnline = (): void => ask(false);
  const onVisible = (): void => {
    if (document.visibilityState === 'visible') ask(false);
  };
  const unsubscribe = subscribeSessionExpiry(() => ask(true));
  globalThis.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  // a session that was found gone before this identity's data opened
  ask(true);
  return () => {
    stopped = true;
    unsubscribe();
    globalThis.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
