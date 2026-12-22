import type { Identity } from '@/app/session';
import { reportError } from '@/lib/report';

// an account the server already deleted whose device copy could not be cleared: the delete itself cannot be repeated,
// so the clearing is kept and done again by the sign-in screen, until it holds
const KEY = 'munni_pending_account_wipe';

export function markPendingWipe(identity: Identity): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    // storage blocked: the copy stays until this device signs in as that account again
  }
}

function pendingWipe(): Identity | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Identity) : null;
  } catch {
    return null;
  }
}

export async function settlePendingWipe(destroy: (identity: Identity) => Promise<void>): Promise<void> {
  const identity = pendingWipe();
  if (!identity) return;
  try {
    await destroy(identity);
    localStorage.removeItem(KEY);
  } catch (err) {
    reportError('account-delete-wipe', err);
  }
}
