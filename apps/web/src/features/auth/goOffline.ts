import { logActivityAs } from '@/application/activity';
import { entriesOnTopOf } from '@/application/entryLink';
import { openingToKeep } from '@/domain/manualBalance';
import { dropUnlinkedScopes } from '@/application/eventStore';
import { forgetSpacesNotifyOff } from '@/application/spaceNotifications';
import { apiFetch } from '@/lib/api';
import { reportError } from '@/lib/report';
import { identityKey } from '@/app/session';
import type { Identity } from '@/app/session';
import { getClock } from '@/db/device';
import { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import { purgeSpaceData } from '@/sync/purge';
import { adoptOfflineProfile, listOfflineProfiles } from './offlineProfiles';
import { clearConversion, pendingConversion, saveConversion } from './goOfflineProgress';
import type { GoOfflineOptions, GoOfflineProgress, GoOfflineStep } from './goOfflineProgress';

export type { GoOfflineOptions, GoOfflineStep } from './goOfflineProgress';

// an identity REBIND, not a data migration (local-first): the offline profile adopts the existing store;
// bank-linked accounts flip to manual, shared spaces are kept as snapshot or purged, server data is deleted outright.
// The server's deletion is confirmed before the device changes: the device steps need no network and are finished
// from the step kept in storage, so neither side is ever believed gone while it stands
export interface GoOfflineContext {
  store: StorageBackend;
  engine: { catchUp: () => Promise<boolean>; halt: () => Promise<void>; resume: () => void } | null;
  identity: Identity;
}

/** nothing was changed: the device has no connection, and the server's deletion needs one */
export class NoConnectionError extends Error {
  constructor() {
    super('going offline needs a connection');
    this.name = 'NoConnectionError';
  }
}

/** nothing was changed: the device could not fetch what the server holds, so the server's copy stays */
export class NotCaughtUpError extends Error {
  constructor() {
    super('the last round before going offline did not reach its end');
    this.name = 'NotCaughtUpError';
  }
}

/** the server answered and kept the account: nothing was changed anywhere */
export class ServerKeptError extends Error {
  constructor() {
    super('the server kept the account');
    this.name = 'ServerKeptError';
  }
}

/** no answer arrived: the deletion may have happened, so the step stays and is asked again */
export class ServerUnconfirmedError extends Error {
  constructor() {
    super('the server did not confirm the deletion');
    this.name = 'ServerUnconfirmedError';
  }
}

/** starts the conversion, or continues the one this login left unfinished (its options are the stored ones) */
export async function convertToOffline(
  ctx: GoOfflineContext,
  opts: GoOfflineOptions,
  onStep?: (step: GoOfflineStep) => void,
): Promise<string | null> {
  if (ctx.identity.kind !== 'user') return null;
  let progress = pendingConversion(ctx.identity) ?? (await begin(ctx, ctx.identity.sub, opts));
  if (progress.step === 'server') {
    onStep?.('server');
    progress = await deleteServerCopy(ctx, progress);
  }
  onStep?.('device');
  const profileId = await convertDevice(ctx, progress);
  clearConversion();
  return profileId;
}

async function begin(ctx: GoOfflineContext, sub: string, opts: GoOfflineOptions): Promise<GoOfflineProgress> {
  if (!navigator.onLine) throw new NoConnectionError();
  // the server's copy is deleted next: what another device wrote since
  // this one's last round would go with it, so it is fetched first — or nothing happens
  if (ctx.engine && !(await ctx.engine.catchUp())) throw new NotCaughtUpError();
  // no round may run across the conversion: it would pull a dropped space
  // back, or read the ended memberships as evictions and purge what stays
  await ctx.engine?.halt();
  const progress: GoOfflineProgress = { ...opts, dropSpaceIds: [...opts.dropSpaceIds], sub, storeKey: identityKey(ctx.identity), step: 'server' };
  try {
    saveConversion(progress);
  } catch (err) {
    ctx.engine?.resume();
    throw err;
  }
  return progress;
}

async function deleteServerCopy(ctx: GoOfflineContext, progress: GoOfflineProgress): Promise<GoOfflineProgress> {
  if (!navigator.onLine) throw new NoConnectionError();
  const askedBefore = progress.asked === true;
  saveConversion({ ...progress, asked: true });
  let res: Response;
  try {
    // keepIdentity spares the Logto login (shared by every environment); other devices find the account gone and wipe themselves
    res = await apiFetch('/me?keepIdentity=true', { method: 'DELETE' }, { expectStatuses: [404] });
  } catch {
    throw new ServerUnconfirmedError();
  }
  // 404: no account stands for this login any more — an earlier request of this conversion took it
  if (res.ok || res.status === 404) {
    const next: GoOfflineProgress = { ...progress, asked: true, step: 'device' };
    saveConversion(next);
    return next;
  }
  // after a lost answer the account may be gone already: only a first refusal proves it still stands
  if (askedBefore) throw new ServerUnconfirmedError();
  clearConversion();
  ctx.engine?.resume();
  throw new ServerKeptError();
}

async function convertDevice(ctx: Pick<GoOfflineContext, 'store'>, opts: GoOfflineProgress): Promise<string> {
  // an interruption after the profile took the store: the login already opens a fresh one, so this store is not touched
  const adopted = listOfflineProfiles().find((p) => p.storeKey === opts.storeKey);
  if (adopted) return adopted.id;

  for (const spaceId of opts.dropSpaceIds) {
    await purgeSpaceData(ctx.store, spaceId);
  }
  // an event goes with the spaces it was in; one a kept space holds stays whole. Nothing is sent from here on
  await dropUnlinkedScopes(ctx.store, { keepQueued: false });
  const bankFed = (await ctx.store.allRows('account')).filter((a) => a.deleted === 0 && a.source === 'connector');

  // party-fed accounts → manual tier, another member's attached account included: no role
  // guard and no outbox — every space is the profile's own now and nothing syncs any more
  const local = new Repo(ctx.store, getClock(), { trackOutbox: false });
  const rows = bankFed.length > 0 ? await ctx.store.allRows('transaction') : [];
  for (const account of bankFed) {
    // #547: entries typed by hand that still counted on top of the bank's number become part of the balance —
    // no bank number is coming any more that could contain them
    const onTop = await entriesOnTopOf(ctx.store, account).catch(() => 0);
    const balanceCents = account.balanceCents + onTop;
    // taken over by hand, its balance is an opening plus its own rows: the opening under which they add up to it
    const openingCents = openingToKeep({ id: account.id, currency: account.currency }, rows, balanceCents);
    await local
      .upsert('account', account.spaceId, account.id, { source: 'manual', balanceCents, openingCents })
      .catch((err: unknown) => reportError('goOffline', err));
  }
  // the account's muted spaces would stay muted in the profile, where no switch reaches them
  await forgetSpacesNotifyOff(ctx.store).catch((err: unknown) => reportError('goOffline', err));
  await logConversion(ctx.store, local, opts.dropSpaceIds);
  // last: once a profile holds the store, no signed-in identity opens it again
  return adoptOfflineProfile(opts.profileName, opts.profilePicture, opts.storeKey).id;
}

/** one line in the profile's own space, under an id a finished interruption writes again rather than twice */
async function logConversion(store: StorageBackend, local: Repo, dropped: readonly string[]): Promise<void> {
  const kept = (await store.allRows('space')).filter((s) => s.deleted === 0 && !dropped.includes(s.id));
  const home = kept.find((s) => s.kind !== 'shared') ?? kept[0];
  if (home) await logActivityAs(store, local, home.id, `goOffline-${home.id}`, 'goOffline');
}
