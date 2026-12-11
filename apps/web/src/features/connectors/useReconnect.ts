import { useMemo } from 'react';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { reconnectNeedOf, serverWordOf } from '@/domain/accountCoverage';
import type { ConnectionRenewal, FeedAttention, ReachedBy, ReconnectNeed } from '@/domain/accountCoverage';
import type { AccountRow, ConnectorConnRow, StoreConnRow } from '@/db/types';
import { readFeedAttention } from '@/sync/feedAttention';
import { manageRouteFor, renewalOf } from './connectionRules';
import { partyName } from './logos';
import { CATALOGUE_META_KEY } from './catalogueCache';
import type { Cached } from './catalogueCache';
import { useRelayAccountLinks, useRelayBindingsRead } from './useCatalogue';
import type { BindingView, ProviderKind, ProviderManifest } from './types';

export interface ReconnectDoor {
  to: '/accounts' | '/connections';
  /** join: an account the viewer does not hold, reconnected with their own sign-in after they read what that brings */
  search: { connection?: string; uncovered?: string; join?: string };
  /** what to call it: the connection's own name, or the party's when no connection is left */
  name: string;
}

export interface ReconnectReader {
  needOf: (account: AccountRow, owned: boolean | undefined) => ReconnectNeed | null;
  doorOf: (account: AccountRow, need: ReconnectNeed) => ReconnectDoor;
}

interface Inputs {
  metas: StoreConnRow[];
  devices: Map<string, ConnectorConnRow>;
  manifests: Map<string, ProviderManifest>;
  /** the server's word on accounts no connection fetches any more, as the last sync round heard it */
  attention: FeedAttention | undefined;
}

function readerOf(inputs: Inputs, bindings: ReadonlyMap<string, BindingView> | undefined, reachedBy: ReachedBy | undefined): ReconnectReader {
  const live = new Map<string, ConnectionRenewal>();
  for (const meta of inputs.metas) {
    live.set(meta.id, renewalOf(meta, inputs.devices.get(meta.id), bindings?.get(meta.id), bindings !== undefined, inputs.manifests.get(meta.store)));
  }
  const metaById = new Map(inputs.metas.map((meta) => [meta.id, meta]));
  const partyKind = (provider: string | undefined): ProviderKind | undefined => (provider ? inputs.manifests.get(provider)?.kind : undefined);
  return {
    // an account row lives in its feed, so its space is the feed the server spoke of
    needOf: (account, owned) => reconnectNeedOf(account, owned, live, reachedBy, Date.now(), serverWordOf(inputs.attention, account.spaceId, account.id)),
    doorOf: (account, need) => {
      const party = account.provider ?? account.source;
      if (need.kind === 'shared') return { to: '/accounts', search: { join: account.id }, name: partyName(party) };
      if (need.kind === 'signin') {
        const meta = metaById.get(need.connectionId);
        return { to: manageRouteFor(meta?.kind ?? partyKind(meta?.store)), search: { connection: need.connectionId }, name: meta?.displayName ?? partyName(party) };
      }
      return { to: manageRouteFor(partyKind(party)), search: { uncovered: account.id }, name: partyName(party) };
    },
  };
}

// #528: undefined until the device's rows are read; the relay's word (bindings, account links) joins once it answers
export function useReconnectReader(): ReconnectReader | undefined {
  const { store } = useData();
  const inputs = useQuery(
    store,
    async (): Promise<Inputs> => {
      const metas = (await store.allRows('storeConn')).filter((c) => c.deleted === 0);
      const devices = new Map((await store.connectorConnAll()).map((d) => [d.id, d]));
      const cached = (await store.metaGet(CATALOGUE_META_KEY))?.value as Cached | undefined;
      const attention = await readFeedAttention(store);
      return { metas, devices, manifests: new Map((cached?.catalogue.providers ?? []).map((p) => [p.id, p])), attention };
    },
    [],
  );
  // a connection made since the screen opened is asked about afresh, never read as one the relay dropped
  const liveKey = inputs ? inputs.metas.map((m) => m.id).sort((a, b) => a.localeCompare(b)).join(',') : '';
  const bindings = useRelayBindingsRead(liveKey);
  const reachedBy = useRelayAccountLinks(liveKey);
  return useMemo(() => (inputs ? readerOf(inputs, bindings, reachedBy) : undefined), [inputs, bindings, reachedBy]);
}
