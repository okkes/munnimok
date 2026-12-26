import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { EntityName } from '@/db/types';
import { HlcClock } from '@/sync/hlc';

/** What a sync brings from the person's other device, landing in the store the app under test has open. */
export async function fromAnotherDevice(dbName: string, write: (repo: Repo) => Promise<void>): Promise<void> {
  const db = new MunniDB(dbName);
  await act(() => write(new Repo(new DexieBackend(db), new HlcClock('other-device'), { trackOutbox: false })));
  db.close();
}

/** Holds back every read of `entity`, one row or a space's, until the returned function lets them all through. */
export function holdReads(entity: EntityName): () => Promise<void> {
  const { get, bySpace } = DexieBackend.prototype;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spies = [
    vi.spyOn(DexieBackend.prototype, 'get').mockImplementation(async function (this: DexieBackend, of, id) {
      if (of === entity) await held;
      return get.call(this, of, id) as never;
    }),
    vi.spyOn(DexieBackend.prototype, 'bySpace').mockImplementation(async function (this: DexieBackend, of, spaceId) {
      if (of === entity) await held;
      return bySpace.call(this, of, spaceId) as never;
    }),
  ];
  return async () => {
    for (const spy of spies) spy.mockRestore();
    await act(async () => {
      release();
      await held;
    });
  };
}
