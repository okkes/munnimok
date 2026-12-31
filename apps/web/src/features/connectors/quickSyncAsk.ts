import { create } from 'zustand';

interface QuickSyncAsk {
  asked: boolean;
  ask: () => void;
  taken: () => void;
}

/** a door elsewhere that leads to Home's sync sheet: Home opens it once, when it stands on the screen */
export const useQuickSyncAsk = create<QuickSyncAsk>((set) => ({
  asked: false,
  ask: () => set({ asked: true }),
  taken: () => set({ asked: false }),
}));
