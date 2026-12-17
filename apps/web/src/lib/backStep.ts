import { useEffect, useRef } from 'react';

/**
 * A step inside a screen that is one route: the back button closes it. Whatever closes it by hand goes through
 * `leaveStep`, so the history never keeps a step that is gone. `held`: work is running, and back waits for it.
 */
export function useBackStep(open: boolean, close: () => void, held = false): void {
  const now = useRef({ close, held });
  now.current = { close, held };
  useEffect(() => {
    if (!open) return;
    const push = () => window.history.pushState({ munniStep: true }, '');
    push();
    const onPop = () => {
      if (now.current.held) push();
      else now.current.close();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open]);
}

export const leaveStep = (): void => window.history.back();
