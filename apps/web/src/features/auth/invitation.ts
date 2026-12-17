import { config } from '@/app/config';
import { PROVIDER_NAMES } from './lastAccount';

// #779: somebody invited picks how to sign in at the first try. Logto knows Google or Apple only on an account that
// exists, so the server makes the account first; the link itself stays good until the first sign-in

export interface Invitation {
  token: string;
  email: string;
}

const KEY = 'munni_invitation_try';
const ASK_LIMIT_MS = 8000;
// what Logto answers when the provider's account has no munni account behind its address
const NO_SUCH_ACCOUNT = 'identity_not_exist';

const ask = (step: 'look' | 'account', { token, email }: Invitation): Promise<Response> =>
  fetch(`${config.apiUrl}/invitations/${step}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, email }),
    signal: AbortSignal.timeout(ASK_LIMIT_MS),
  });

/** null: nobody could say — the link's own way in is still offered, and Logto judges the link itself */
export async function lookAtInvitation(invitation: Invitation): Promise<{ open: boolean; ways: string[] } | null> {
  try {
    const response = await ask('look', invitation);
    if (!response.ok) return null;
    const { open, ways } = (await response.json()) as { open: boolean; ways: string[] };
    return { open, ways: ways.filter((way) => way in PROVIDER_NAMES) };
  } catch {
    return null;
  }
}

export async function makeInvitedAccount(invitation: Invitation): Promise<'ready' | 'closed' | 'failed'> {
  try {
    const response = await ask('account', invitation);
    if (response.ok) return 'ready';
    return response.status === 410 ? 'closed' : 'failed';
  } catch {
    return 'failed';
  }
}

/** kept while the person is at the provider: the callback knows nothing of the invitation it came from */
export function rememberProviderTry(invitation: Invitation, way: string): void {
  sessionStorage.setItem(KEY, JSON.stringify({ ...invitation, way }));
}

export function forgetProviderTry(): void {
  sessionStorage.removeItem(KEY);
}

/** where a callback goes back to when the provider's account had another address than the invitation; null otherwise */
export function refusedTryPath(callbackUrl: string): string | null {
  const held = sessionStorage.getItem(KEY);
  if (!held) return null;
  const answer = callbackUrl.slice(callbackUrl.indexOf('?') + 1);
  if (!new URLSearchParams(answer).get('error_description')?.includes(NO_SUCH_ACCOUNT)) return null;
  const { token, email, way } = JSON.parse(held) as Invitation & { way: string };
  return `/#/invite?${new URLSearchParams({ token, email, refused: way })}`;
}
