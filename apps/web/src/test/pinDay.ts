import { vi } from 'vitest';

/**
 * The demo lays its money out from today, so what a test reads of "this period" depends on the day it runs: on the
 * first of a month the period has no spending yet and nothing to compare. Pins today to the middle of the running
 * month; time still moves, and only `Date` is replaced. Undo with `vi.useRealTimers()` in an `afterEach`.
 */
export function pinMidMonth(): void {
  const now = new Date();
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(now.getFullYear(), now.getMonth(), 15, 12));
}
