import { storeStateText } from '@/db/openStore';
import { LOGTO_WIPE_KEY } from '@/lib/authState';
import { authWaits, getAccessToken } from './authToken';
import { bootStepText, useBootStep } from './bootStep';
import { identityStore } from './identityStore';
import type { Identity } from './session';

/** how often this tab signed in again by itself (see ConnectingScreen) */
export const REHEAL_KEY = 'munni_auth_reheal';

/** how long the connecting screen stays calm, and how long its diagnosis waits for the server (a test seam) */
export const connectTuning = { patienceMs: 20_000, probeMs: 10_000 };

const thrown = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

// key suffixes only, never values: tells "exchange never persisted" from "refresh gone" from "signInSession stranded"
function logtoSuffixes(store: Storage): string {
  const names = Object.keys(store)
    .filter((k) => k.startsWith('logto:'))
    .map((k) => k.split(':').pop() ?? '');
  return names.join(',') || '-';
}

function storageLine(): string {
  try {
    localStorage.setItem('munni_probe', '1');
    const ok = localStorage.getItem('munni_probe') === '1';
    localStorage.removeItem('munni_probe');
    return `lsWrite: ${ok}`;
  } catch (err) {
    return `lsWrite threw: ${err instanceof Error ? err.name : String(err)}`;
  }
}

async function signInLines(errorDetail: string | null | undefined): Promise<string[]> {
  const lines = [
    `logtoKeys: ${Object.keys(localStorage).filter((k) => k.startsWith('logto:')).length}`,
    `logtoLs: ${logtoSuffixes(localStorage)}`,
    `logtoSs: ${logtoSuffixes(sessionStorage)}`,
    `lastLogtoWipe: ${localStorage.getItem(LOGTO_WIPE_KEY) ?? '-'}`,
    `rehealAttempts: ${sessionStorage.getItem(REHEAL_KEY) ?? '0'}`,
    `lastError: ${errorDetail ?? '-'}`,
    `restore: ${authWaits().restore} tokenMint: ${authWaits().mint}`,
  ];
  // the definitive probe: can the auth SDK mint a token at all? (iOS field report: logtoKeys 0, client auth storage evicted)
  try {
    const token = await getAccessToken();
    lines.push(token ? `accessToken: present (${token.length} chars)` : 'accessToken: ABSENT');
  } catch (err) {
    lines.push(`accessToken threw: ${thrown(err)}`);
  }
  try {
    const { apiFetch } = await import('@/lib/api');
    // a server that never answers is a finding too: the report does not wait for it
    const res = await Promise.race([apiFetch('/me'), new Promise<null>((resolve) => setTimeout(() => resolve(null), connectTuning.probeMs))]);
    if (res) lines.push(`GET /me: ${res.status}`, `www-authenticate: ${res.headers.get('www-authenticate') ?? '-'}`);
    else lines.push(`GET /me: no answer in ${connectTuning.probeMs / 1000} s`);
  } catch (err) {
    lines.push(`GET /me threw: ${thrown(err)}`);
  }
  return lines;
}

/** what the app sees when it does not start, as text to copy: DevTools are out of reach on a phone */
export async function diagnoseText(identity: Identity | null, errorDetail?: string | null): Promise<string> {
  const lines = [
    `build: v${__APP_VERSION__} (${String(__BUILD_NUMBER__)})`,
    `ua: ${navigator.userAgent}`,
    `standalone: ${window.matchMedia?.('(display-mode: standalone)')?.matches ?? false}`,
    `online: ${navigator.onLine}`,
    `sw: ${navigator.serviceWorker?.controller ? 'controlling' : 'none'}`,
    `session: ${identity?.kind ?? 'absent'}`,
    `lsKeys: ${Object.keys(localStorage).length} ssKeys: ${Object.keys(sessionStorage).length}`,
    `waitingAt: ${bootStepText(useBootStep.getState().at)}`,
    `store: ${identity ? storeStateText(identityStore(identity).name) : '-'}`,
    storageLine(),
  ];
  // the demo and a profile on this device alone have no sign-in, and ask no server anything
  if (identity?.kind === 'user') lines.push(...(await signInLines(errorDetail)));
  else lines.push(`lastError: ${errorDetail ?? '-'}`);
  return lines.join('\n');
}
