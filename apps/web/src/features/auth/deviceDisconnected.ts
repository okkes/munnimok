// the wipe of a device disconnected elsewhere ends on the sign-in screen, through a navigation that may reload the page:
// it leaves this note behind so that screen can say why
// sessionStorage: every wiped tab says it once on its own, and a later visit or app start never sees it
const KEY = 'munni_device_disconnected';

export function markDeviceDisconnected(): void {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // storage blocked: the sign-in screen simply shows no reason
  }
}

export function wasDeviceDisconnected(): boolean {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function clearDeviceDisconnected(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
