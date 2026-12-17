import { useSyncExternalStore } from 'react';

// @logto/react's shared error: its calls never reject, they leave what went wrong here
let current: Error | undefined;
const listeners = new Set<() => void>();

export function setSdkError(error: Error | undefined): void {
  current = error;
  for (const tell of listeners) tell();
}

export const useSdkError = (): Error | undefined =>
  useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => current,
  );
