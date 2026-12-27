import { useCallback, useEffect, useMemo, useState } from 'react';
import { useData } from '@/app/data';
import { connectorsAvailable } from '@/application/connections';
import type { StorageBackend } from '@/db/backend';
import type { ReachedBy } from '@/domain/accountCoverage';
import { ConnectorError, connectorApi } from './api';
import { CATALOGUE_META_KEY, readCachedCatalogue } from './catalogueCache';
import type { Cached } from './catalogueCache';
import type { BindingView, Catalogue, ErrorEnvelope, HistoryView, ProviderManifest, RelayInfo } from './types';

/** what this environment runs: null when the relay is absent or the identity never calls out; undefined while asking */
export function useRelayInfo(): RelayInfo | null | undefined {
  const [info, setInfo] = useState<RelayInfo | null | undefined>(connectorsAvailable() ? undefined : null);
  useEffect(() => {
    if (!connectorsAvailable()) return;
    let alive = true;
    connectorApi
      .info()
      .then((value) => alive && setInfo(value))
      .catch(() => alive && setInfo(null));
    return () => {
      alive = false;
    };
  }, []);
  return info;
}

/** how often a screen looks again while the server brings older receipts in; a knob so a test need not wait for it */
export const bindingsTuning = { fillingMs: 15_000 };

const readBindings = async (): Promise<ReadonlyMap<string, BindingView>> => new Map((await connectorApi.sessions()).map((row) => [row.connectionId, row]));

// undefined until the relay answered (offline, demo: never), so "no binding" means none is kept;
// a new refresh key reads as unknown again, so a fresh connection never reads as one it dropped
export function useRelayBindingsRead(refresh?: string | number): ReadonlyMap<string, BindingView> | undefined {
  const [bindings, setBindings] = useState<ReadonlyMap<string, BindingView> | undefined>(undefined);
  useEffect(() => {
    if (!connectorsAvailable()) return;
    setBindings(undefined);
    let alive = true;
    readBindings()
      .then((read) => alive && setBindings(read))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [refresh]);
  return bindings;
}

/** where each shop's older receipts stand, by connection: read again after every sync, and while the server works on them */
export function useShopHistories(bindings: ReadonlyMap<string, BindingView> | undefined, finishedSyncs: number): ReadonlyMap<string, HistoryView> {
  const [later, setLater] = useState<{ after: typeof bindings; read: ReadonlyMap<string, BindingView> } | null>(null);
  // a later look counts only until the screen reads its bindings afresh
  const current = later && later.after === bindings ? later.read : bindings;
  const filling = [...(current?.values() ?? [])].some((binding) => binding.history?.state === 'filling');

  useEffect(() => {
    if (!bindings) return undefined;
    let alive = true;
    const look = () => {
      readBindings()
        .then((read) => alive && setLater({ after: bindings, read }))
        .catch(() => undefined);
    };
    if (finishedSyncs > 0) look();
    const timer = filling ? setInterval(look, bindingsTuning.fillingMs) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [bindings, finishedSyncs, filling]);

  return useMemo(() => new Map([...(current ?? [])].flatMap(([id, binding]) => (binding.history ? [[id, binding.history] as const] : []))), [current]);
}

// #524: undefined until the relay answers (and on a demo or offline device, where the rows' own stamps stand in)
export function useRelayAccountLinks(refresh?: string | number): ReachedBy | undefined {
  const [links, setLinks] = useState<ReachedBy | undefined>(undefined);
  useEffect(() => {
    if (!connectorsAvailable()) return;
    let alive = true;
    connectorApi
      .accounts()
      .then((rows) => {
        if (!alive) return;
        const byAccount = new Map<string, string[]>();
        for (const row of rows) byAccount.set(row.accountId, [...(byAccount.get(row.accountId) ?? []), row.connectionId]);
        setLinks(byAccount);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [refresh]);
  return links;
}

export interface CatalogueState {
  providers: ProviderManifest[];
  byId: ReadonlyMap<string, ProviderManifest>;
  loading: boolean;
  error: ErrorEnvelope | null;
  reload: () => void;
}

interface Snapshot {
  catalogue: Catalogue | null;
  loading: boolean;
  error: ErrorEnvelope | null;
}

const UNREACHABLE: ErrorEnvelope = {
  code: 'provider_unavailable',
  retriable: true,
  userAction: 'retry',
  messageKey: 'connect.error.provider_unavailable',
};

export async function refreshCatalogueCache(store: StorageBackend, cached: Cached | undefined): Promise<Catalogue | null> {
  const fresh = await connectorApi.catalogue(cached?.etag ?? null);
  if (!fresh) return null;
  await store.metaPut(CATALOGUE_META_KEY, { etag: fresh.etag, catalogue: fresh.catalogue, at: new Date().toISOString() } satisfies Cached);
  return fresh.catalogue;
}

export function useCatalogue(): CatalogueState {
  const { store } = useData();
  const [snapshot, setSnapshot] = useState<Snapshot>({ catalogue: null, loading: connectorsAvailable(), error: null });
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    if (!connectorsAvailable()) return;
    const cached = await readCachedCatalogue(store);
    if (cached) setSnapshot({ catalogue: cached.catalogue, loading: true, error: null });
    try {
      const fresh = await refreshCatalogueCache(store, cached);
      if (fresh) {
        setSnapshot({ catalogue: fresh, loading: false, error: null });
      } else {
        setSnapshot((s) => ({ ...s, loading: false }));
      }
    } catch (err) {
      const error = err instanceof ConnectorError ? err.envelope : UNREACHABLE;
      setSnapshot((s) => ({ catalogue: s.catalogue, loading: false, error }));
    }
  }, [store]);

  useEffect(() => {
    void load().catch(() => undefined);
  }, [load, tick]);

  return useMemo(() => {
    const providers = snapshot.catalogue?.providers ?? [];
    return {
      providers,
      byId: new Map(providers.map((p) => [p.id, p])),
      loading: snapshot.loading,
      error: snapshot.error,
      reload: () => setTick((n) => n + 1),
    };
  }, [snapshot]);
}
