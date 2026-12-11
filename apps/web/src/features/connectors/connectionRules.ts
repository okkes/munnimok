import type { ConnectorConnRow, StoreConnRow } from '@/db/types';
import type { ConnectionRenewal } from '@/domain/accountCoverage';
import type { BindingView, ProviderKind, ProviderManifest } from './types';

/** session states that only a new sign-in or consent leaves */
const ENDED = new Set<string>(['needs_reauth', 'expired', 'failed', 'disabled']);

// #528: the relay's binding is the word for a session it keeps; one it no longer keeps has ended
// the device row and synced status speak where the relay cannot (offline) or keeps nothing (own custody)
export function renewalOf(
  meta: Pick<StoreConnRow, 'status'>,
  device: Pick<ConnectorConnRow, 'state'> | undefined,
  binding: Pick<BindingView, 'state' | 'scheduled'> | undefined,
  bindingsKnown: boolean,
  manifest: Pick<ProviderManifest, 'unattendedFetch' | 'secretCustody'> | undefined,
): ConnectionRenewal {
  const unattended = manifest?.unattendedFetch ?? binding?.scheduled ?? false;
  if (binding) return { unattended, ended: ENDED.has(binding.state) };
  if (bindingsKnown && (manifest?.secretCustody === 'server' || manifest?.secretCustody === 'agent')) return { unattended, ended: true };
  return { unattended, ended: (device ? ENDED.has(device.state) : false) || meta.status === 'expired' };
}

// the open-banking aggregators keep their consents on the server, and their banks allow a handful of fetches per account
// a day: the relay's schedule alone fetches such a party, never a device (munni's own connectors sync by hand)
export const fetchedByServer = (manifest: Pick<ProviderManifest, 'secretCustody'> | undefined): boolean => manifest?.secretCustody === 'server';

/** the screen that manages a party's connections: banks live with the accounts (#527), shops and registries under Connected services */
export const manageRouteFor = (kind: ProviderKind | undefined): '/accounts' | '/connections' => (kind === 'store' || kind === 'registry' ? '/connections' : '/accounts');

export interface SyncableConnection {
  device?: Pick<ConnectorConnRow, 'state' | 'refreshedAt'>;
  hasBundle: boolean;
}

// the app's own syncs come twelve hours apart at most (on open): a sign-in that lapses sooner never carries one by itself
const OWN_SYNC_GAP_SECONDS = 12 * 60 * 60;

type ClockManifest = Pick<ProviderManifest, 'unattendedFetch' | 'auth'>;
type NeedManifest = ClockManifest & Pick<ProviderManifest, 'secretCustody'>;

/** every sync needs the person: no refresh, and the party's sign-in lapses before the app's next sync (an app approval, a code) */
export const asksEverySync = (manifest: ClockManifest): boolean =>
  !manifest.unattendedFetch && !manifest.auth.session.refreshable && manifest.auth.session.ttlSeconds < OWN_SYNC_GAP_SECONDS;

/** a session the party ends on its own clock is gone once that clock ran out: signing in again goes first */
// the clock is a certainty only for a party that ends its session before the app's next sync; elsewhere the manifest's
// lifetime is an estimate that use outlasts, so the kept session is tried and the party's own answer decides
export const sessionOver = (view: SyncableConnection, manifest: ClockManifest | undefined, now = Date.now()): boolean => {
  if (!view.hasBundle || view.device?.state !== 'active') return true;
  const ttl = manifest?.auth.session.ttlSeconds;
  if (!ttl || !asksEverySync(manifest) || !view.device.refreshedAt) return false;
  return Date.parse(view.device.refreshedAt) + ttl * 1000 <= now;
};

/** what a sync of a connection needs from the person: a question answered, a sign-in renewed, or them at every sync */
export type PersonNeed = 'asking' | 'renew' | 'every';

export interface NeedingConnection extends SyncableConnection {
  meta: Pick<StoreConnRow, 'status'>;
}

// a connection whose kept sign-in still works syncs by itself, and one made on another device is synced there; the server
// fetches an aggregator's banks; a block is nothing the person can lift
export function personNeed(view: NeedingConnection, manifest: NeedManifest | undefined, binding?: Pick<BindingView, 'state'>): PersonNeed | null {
  if (!manifest || fetchedByServer(manifest)) return null;
  const states = new Set<string | undefined>([binding?.state, view.device?.state]);
  if (states.has('blocked')) return null;
  if (states.has('awaiting_input')) return 'asking';
  if (asksEverySync(manifest)) return 'every';
  const ended = (binding !== undefined && ENDED.has(binding.state)) || view.meta.status === 'expired' || (view.device !== undefined && sessionOver(view, manifest));
  return ended ? 'renew' : null;
}

/** the newest of the moments known: this device's sync, the relay's own runs, the server's stamp on what it fetched */
export const latestOf = (moments: readonly (string | null | undefined)[]): string | undefined =>
  moments.filter((at): at is string => !!at).reduce<string | undefined>((best, at) => (!best || Date.parse(at) > Date.parse(best) ? at : best), undefined);
