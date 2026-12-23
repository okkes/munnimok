// #814: after a link, the rows that match are walked through the link screen itself. The offer and the run's list live
// here and not in the address: the route only marks a run, so a reload or an old address shows the plain screen

let offeredFor: string | null = null;
const listeners = new Set<() => void>();

export const subscribeLinkWalkOffer = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** the payment whose page offers the walk */
export const linkWalkOfferedFor = (): string | null => offeredFor;

export const offerLinkWalk = (txId: string | null): void => {
  if (offeredFor === txId) return;
  offeredFor = txId;
  for (const listener of listeners) listener();
};

let run: readonly string[] = [];

export const startLinkWalk = (ids: readonly string[]): void => {
  run = [...ids];
};

/** where a row stands in the run; null when it is not part of one */
export const linkWalkStep = (txId: string): { at: number; of: number; nextId: string | undefined } | null => {
  const index = run.indexOf(txId);
  return index < 0 ? null : { at: index + 1, of: run.length, nextId: run[index + 1] };
};
