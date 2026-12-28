// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFormSave } from './WriteFailedNote';

const reportError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/report', () => ({ reportError }));

const setup = (openOn: unknown = 'a') => renderHook(({ on }) => useFormSave('form-test', on), { initialProps: { on: openOn } });

describe('useFormSave', () => {
  afterEach(() => reportError.mockClear());

  it('closes only once the write is through, with what it wrote', async () => {
    const { result } = setup();
    let landing: (id: string) => void = () => undefined;
    const landed = vi.fn();
    let saving: Promise<void> | undefined;
    act(() => {
      saving = result.current.save(() => new Promise<string>((resolve) => (landing = resolve)), landed);
    });
    expect(landed).not.toHaveBeenCalled();
    await act(async () => {
      landing('row-1');
      await saving;
    });
    expect(landed).toHaveBeenCalledExactlyOnceWith('row-1');
    expect(result.current.failed).toBe(false);
  });

  it('a write that fails leaves the form open and says so, and the next press starts clean', async () => {
    const { result } = setup();
    const landed = vi.fn();
    const full = new Error('the device is full');
    await act(() => result.current.save(() => Promise.reject(full), landed));
    expect(result.current.failed).toBe(true);
    expect(landed).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledExactlyOnceWith('form-test', full);
    await act(() => result.current.save(async () => undefined, landed));
    expect(result.current.failed).toBe(false);
    expect(landed).toHaveBeenCalledOnce();
  });

  it('a write that found the form not ready is no failure and closes nothing', async () => {
    const { result } = setup();
    const landed = vi.fn();
    await act(() => result.current.save(async () => false, landed));
    expect(landed).not.toHaveBeenCalled();
    expect(result.current.failed).toBe(false);
  });

  it('a second press while the first is written starts nothing', async () => {
    const { result } = setup();
    let done: () => void = () => undefined;
    const write = vi.fn(() => new Promise<void>((resolve) => (done = resolve)));
    await act(async () => {
      const first = result.current.save(write, () => undefined);
      await result.current.save(write, () => undefined);
      done();
      await first;
    });
    expect(write).toHaveBeenCalledOnce();
  });

  it('the note and a late close belong to the opening they were made in', async () => {
    const { result, rerender } = setup();
    await act(() => result.current.save(() => Promise.reject(new Error('full')), () => undefined));
    expect(result.current.failed).toBe(true);
    rerender({ on: 'b' });
    expect(result.current.failed).toBe(false);

    let done: () => void = () => undefined;
    const landed = vi.fn();
    let saving: Promise<void> | undefined;
    act(() => {
      saving = result.current.save(() => new Promise<void>((resolve) => (done = resolve)), landed);
    });
    rerender({ on: 'c' });
    await act(async () => {
      done();
      await saving;
    });
    expect(landed).not.toHaveBeenCalled();
  });
});
