import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import type { EntityName } from '@/db/types';

/**
 * Refuses every write of a row of `entity` as a full device does, until the returned function lets them through again.
 * It refuses the row itself, inside the storage transaction, so what the same set wrote before it is rolled back for real.
 */
export function refuseWrites(entity: EntityName): () => Promise<void> {
  const { put, putMany } = DexieBackend.prototype;
  const full = () => new DOMException('the device is full', 'QuotaExceededError');
  const spies = [
    vi.spyOn(DexieBackend.prototype, 'put').mockImplementation(async function (this: DexieBackend, of, row) {
      if (of === entity) throw full();
      await put.call(this, of, row);
    }),
    vi.spyOn(DexieBackend.prototype, 'putMany').mockImplementation(async function (this: DexieBackend, of, rows) {
      if (of === entity) throw full();
      await putMany.call(this, of, rows);
    }),
  ];
  return async () => {
    await act(async () => {
      for (const spy of spies) spy.mockRestore();
    });
  };
}
