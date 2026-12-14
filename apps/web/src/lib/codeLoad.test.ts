// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const report = vi.hoisted(() => ({ reportWarning: vi.fn() }));
vi.mock('@/lib/report', () => report);

/** a fresh module per test: the once-per-page flag starts clear */
const fresh = async () => {
  vi.resetModules();
  return import('./codeLoad');
};

const lost = () => new TypeError('Importing a module script failed.');

describe('a code file of its own', () => {
  beforeEach(() => report.reportWarning.mockClear());

  it('that arrives at once is asked once, and nothing is told', async () => {
    const { loadCode } = await fresh();
    const load = vi.fn().mockResolvedValue({ Screen: 'code' });
    await expect(loadCode(load, 'HomeScreen', 0)).resolves.toEqual({ Screen: 'code' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(report.reportWarning).not.toHaveBeenCalled();
  });

  it('that fails to arrive is asked again, and the late arrival tells what kind of start it was — once per page', async () => {
    const { loadCode } = await fresh();
    const load = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValue('code');
    await expect(loadCode(load, 'HomeScreen', 0)).resolves.toBe('code');
    expect(load).toHaveBeenCalledTimes(2);
    expect(report.reportWarning).toHaveBeenCalledTimes(1);
    expect(report.reportWarning).toHaveBeenCalledWith(
      'code-load',
      'a code file arrived on a later ask',
      expect.objectContaining({ what: 'HomeScreen', attempts: 2, error: 'TypeError: Importing a module script failed.', pageAgeMs: expect.any(Number) }),
    );

    const other = vi.fn().mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost()).mockResolvedValue('more code');
    await expect(loadCode(other, 'ReviewScreen', 0)).resolves.toBe('more code');
    expect(other).toHaveBeenCalledTimes(3);
    expect(report.reportWarning).toHaveBeenCalledTimes(1);
  });

  it('that never arrives fails with the load\'s own error after three asks, and leaves the telling to its caller', async () => {
    const { loadCode } = await fresh();
    const load = vi.fn().mockRejectedValue(lost());
    await expect(loadCode(load, 'HomeScreen', 0)).rejects.toThrow('Importing a module script failed.');
    expect(load).toHaveBeenCalledTimes(3);
    expect(report.reportWarning).not.toHaveBeenCalled();
  });

  it('waits between its asks', async () => {
    const { loadCode } = await fresh();
    vi.useFakeTimers();
    try {
      const load = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValue('code');
      const arriving = loadCode(load, 'HomeScreen');
      await vi.advanceTimersByTimeAsync(199);
      expect(load).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(arriving).resolves.toBe('code');
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
