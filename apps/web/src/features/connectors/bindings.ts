import { listenForHeld } from '@/application/heldConnections';
import type { StorageBackend } from '@/db/backend';
import { connectorApi } from './api';
import type { BindingView } from './types';

/** the person's own connections as the relay keeps them; whoever asks, the device remembers which are on hold */
export async function readBindings(store: StorageBackend): Promise<BindingView[]> {
  const heard = listenForHeld();
  const rows = await connectorApi.sessions();
  // the answer stands for its caller also where the device cannot keep the word
  await heard(store, rows).catch(() => undefined);
  return rows;
}
