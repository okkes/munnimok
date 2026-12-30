import { act } from '@testing-library/react';
import { onTestFinished, vi } from 'vitest';
import { DexieBackend } from '@/db/backend';
import type { EntityName } from '@/db/types';

/** Refuses what the device keeps for itself under `key`, until the returned function lets it through again. */
export function refuseMeta(key: string): () => void {
  const { metaPut } = DexieBackend.prototype;
  const spy = vi.spyOn(DexieBackend.prototype, 'metaPut').mockImplementation(async function (this: DexieBackend, of, value) {
    if (of === key) throw new DOMException('the device is full', 'QuotaExceededError');
    await metaPut.call(this, of, value);
  });
  const mend = () => spy.mockRestore();
  onTestFinished(mend);
  return mend;
}

/** Holds every write that may touch a row of `entity`, as a slow device does, until the returned function lets them in. */
export function holdWrites(entity: EntityName): () => Promise<void> {
  const { transact } = DexieBackend.prototype;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // the wait stands before the storage transaction opens: a browser ends one that waits for anything else
  const spy = vi.spyOn(DexieBackend.prototype, 'transact').mockImplementation(async function (this: DexieBackend, tables, work) {
    if (tables.includes(entity)) await held;
    await transact.call(this, tables, work);
  });
  onTestFinished(() => {
    release();
    spy.mockRestore();
  });
  return () =>
    act(async () => {
      release();
      await held;
    });
}

/**
 * Refuses every write of a row of `entity` as a full device does, until the returned function lets them through again.
 * It refuses the row itself, inside the storage transaction, so what the same set wrote before it is rolled back for real;
 * `letThrough` lets that many rows in first, to stop a set half-way.
 */
export function refuseWrites(entity: EntityName, letThrough = 0): () => Promise<void> {
  const { put, putMany } = DexieBackend.prototype;
  let room = letThrough;
  const refuse = (of: EntityName) => {
    if (of !== entity) return;
    room -= 1;
    if (room < 0) throw new DOMException('the device is full', 'QuotaExceededError');
  };
  const spies = [
    vi.spyOn(DexieBackend.prototype, 'put').mockImplementation(async function (this: DexieBackend, of, row) {
      refuse(of);
      await put.call(this, of, row);
    }),
    vi.spyOn(DexieBackend.prototype, 'putMany').mockImplementation(async function (this: DexieBackend, of, rows) {
      refuse(of);
      await putMany.call(this, of, rows);
    }),
  ];
  const mend = () => {
    for (const spy of spies) spy.mockRestore();
  };
  // a test that fails before it mends must not leave the next one a device that stays full
  onTestFinished(mend);
  return () => act(async () => mend());
}
