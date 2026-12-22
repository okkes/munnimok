// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useSingleFlight } from './useSingleFlight';

describe('useSingleFlight', () => {
  it('starts nothing while a write is under way, and takes the next one after it', async () => {
    const { result } = renderHook(() => useSingleFlight());
    let release = (): void => undefined;
    let runs = 0;
    const slow = () => {
      runs += 1;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    const first = result.current(slow);
    await result.current(slow);
    expect(runs).toBe(1);

    release();
    await first;
    const third = result.current(slow);
    expect(runs).toBe(2);
    release();
    await third;
  });

  it('a write that fails frees the next tap, and the failure reaches the caller', async () => {
    const { result } = renderHook(() => useSingleFlight());
    await expect(result.current(() => Promise.reject(new Error('full')))).rejects.toThrow('full');
    let ran = false;
    await result.current(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});
