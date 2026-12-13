import { create } from 'zustand';

/** where a start stands while there is no app to show yet (#594); a module store: the boot runs outside React */
export type BootStep =
  // moved: a phone's copy is on its way back to the encrypted store, and this start takes longer for it
  | { step: 'opening'; moved?: { done: number; total: number } }
  | { step: 'signin' }
  | { step: 'server' }
  | { step: 'spaces'; done: number; total: number; changes: number };

/** the Diagnose text's name for the step; spaces carry counts, so two reports a minute apart show whether it moves */
export const bootStepText = (at: BootStep): string => {
  if (at.step === 'spaces') return `spaces ${at.done}/${at.total}, ${at.changes} changes`;
  if (at.step === 'opening' && at.moved) return `opening, moving ${at.moved.done}/${at.moved.total}`;
  return at.step;
};

/** what counts as movement: a step's counts. A step that only changes its name has not moved — a retry walks the steps again (#741) */
export const bootMovement = (at: BootStep): string => {
  if (at.step === 'spaces') return `spaces ${at.done}:${at.changes}`;
  if (at.step === 'opening' && at.moved) return `moving ${at.moved.done}`;
  return '';
};

export const BOOT_STEPS = ['opening', 'signin', 'server', 'spaces'] as const;

export const useBootStep = create<{ at: BootStep; set: (at: BootStep) => void }>((set) => ({
  at: { step: 'opening' },
  set: (at) => set({ at }),
}));
