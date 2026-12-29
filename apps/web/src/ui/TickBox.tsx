import type { KeyboardEvent } from 'react';

/** 'half': a parent of which only some are picked (#374) */
export type TickState = 'checked' | 'half' | 'off';

/** the same for a row that is a button */
export const pressedOf = (tick: TickState): boolean | 'mixed' => (tick === 'half' ? 'mixed' : tick === 'checked');

/** a pick row's native checkbox takes its dash only as a property — the ref sets it on every render */
export const halfRef = (half: boolean) => (box: HTMLInputElement | null) => {
  if (box) box.indeterminate = half;
};

/** Enter ticks a pick row too, as it did while the rows were buttons */
export const enterToggles = (e: KeyboardEvent<HTMLInputElement>) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.currentTarget.click();
};
