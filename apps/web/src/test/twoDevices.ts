import { DexieBackend } from '@/db/backend';
import type { StorageBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { HlcClock } from '@/sync/hlc';
import type { Op } from '@/sync/merge';

export interface Device {
  store: StorageBackend;
  repo: Repo;
  /** the time on this device's clock; each write is a moment later */
  at: (ms: number) => void;
}

export function newDevice(name: string, store: StorageBackend = new DexieBackend(new MunniDB(`munni_two_${name}_${Math.random().toString(36).slice(2)}`))): Device {
  let wall = 1_000_000;
  const repo = new Repo(store, new HlcClock(name, undefined, () => ++wall), { trackOutbox: true });
  return {
    store,
    repo,
    at: (ms) => {
      wall = ms;
    },
  };
}

/** The server's log, kept by the rule the server merges with: an op it knows is not taken twice. */
export class OpLog {
  readonly ops: Op[] = [];
  private readonly known = new Set<string>();

  take(ops: readonly Op[]): number {
    const fresh = ops.filter((op) => !this.known.has(op.opId));
    for (const op of fresh) this.known.add(op.opId);
    this.ops.push(...fresh);
    return fresh.length;
  }

  /** each device in turn sends what waits, then each reads the whole log */
  async sync(...devices: Device[]): Promise<void> {
    for (const { store } of devices) {
      const spaces = new Set(await store.outboxSpaceIds());
      for (const spaceId of spaces) {
        const waiting = await store.outboxBySpace(spaceId);
        this.take(waiting);
        await store.outboxDelete(waiting.map((op) => op.opId));
      }
    }
    for (const { repo } of devices) await repo.applyRemoteOps(this.ops);
  }
}
