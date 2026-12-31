// #878: the server refuses this account for as long as its access is suspended, whatever sign-in the device holds. It is
// neither a lost session nor a server that is away, so it has a mark of its own: the banner says it, and nobody is sent
// to a sign-in that could not help
export const ACCESS_SUSPENDED = 'access-suspended';

let paused = false;
const listeners = new Set<() => void>();

export function setAccountPaused(next: boolean): void {
  if (paused === next) return;
  paused = next;
  for (const listener of listeners) listener();
}

export const isAccountPaused = (): boolean => paused;

export function subscribeAccountPause(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** reads the refusal off an answer. Only the sync's own answers lift the mark: a public route answers a suspended account too */
export async function noticeAccountPaused(response: Response): Promise<void> {
  if (response.status !== 503) return;
  const body = await response.clone().json().catch(() => null);
  if ((body as { error?: string } | null)?.error === ACCESS_SUSPENDED) setAccountPaused(true);
}
