import { apiFetch } from './api';
import { UnreachableError } from './unreachable';

/**
 * What became of a change asked of the server.
 * `refused`: it said no. `notSent`: the request never left, so nothing happened. `unknown`: it may have been carried
 * out, and only the server's own state can tell.
 */
export type ChangeOutcome = 'done' | 'refused' | 'notSent' | 'unknown';

export interface SentChange {
  outcome: ChangeOutcome;
  /** the server's answer, where one came */
  response: Response | null;
}

/** the server does what one key asks once, and answers every repeat of it with the first outcome */
export const KEY_HEADER = 'Idempotency-Key';
const TAKEN = 'already-taken';

async function outcomeOf(response: Response): Promise<ChangeOutcome> {
  if (response.ok) return 'done';
  // broken off on the way back, perhaps after the change was saved
  if (response.status >= 500) return 'unknown';
  if (response.status !== 409) return 'refused';
  const body = (await response.clone().json().catch(() => null)) as { error?: unknown } | null;
  return body?.error === TAKEN ? 'unknown' : 'refused';
}

/** a request the server answered with something else than done; for calls that are made of several requests */
export class ServerSaidNo extends Error {
  constructor(
    what: string,
    readonly status: number,
  ) {
    super(`${what}: the server answered ${status}`);
    this.name = 'ServerSaidNo';
  }
}

/** what an error of such a call says about it */
export function outcomeOfError(err: unknown): Exclude<ChangeOutcome, 'done'> {
  if (err instanceof UnreachableError) return err.sent ? 'unknown' : 'notSent';
  // every caller's own refusal carries the answer's status
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status >= 500 ? 'unknown' : 'refused';
  // anything else ended before a request was made
  return 'notSent';
}

/** sends a change once. Never throws; `key` for a change that is not harmless to do twice */
export async function sendChange(path: string, init: RequestInit, key?: string, expectStatuses: readonly number[] = []): Promise<SentChange> {
  const headers = new Headers(init.headers);
  if (key) headers.set(KEY_HEADER, key);
  try {
    const response = await apiFetch(path, { ...init, headers }, { expectStatuses: key ? [...expectStatuses, 409] : expectStatuses });
    return { outcome: await outcomeOf(response), response };
  } catch (err) {
    return { outcome: outcomeOfError(err), response: null };
  }
}
