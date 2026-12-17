import { useEffect, useRef, useState } from 'react';
import { useLogto } from '@logto/react';
import type { SignInOptions } from '@logto/browser';

// the SDK never rejects: a sign-in that could not start is only in its shared error, beside those of its other calls, so
// an error counts once a start was asked for. It is named on screen AND reported: a native user has no devtools
export function useStartSignIn(): { start: (options: SignInOptions) => Promise<void>; failed: string | null } {
  const { signIn, error } = useLogto();
  const [failed, setFailed] = useState<string | null>(null);
  const asked = useRef<{ before: Error | undefined } | null>(null);
  useEffect(() => {
    if (!error || !asked.current || error === asked.current.before) return;
    asked.current = null;
    void import('@/lib/report').then(({ reportError }) => reportError('auth', error)).catch(() => undefined);
    setFailed(error.message || error.name);
  }, [error]);
  const start = (options: SignInOptions) => {
    setFailed(null);
    asked.current = { before: error };
    return signIn(options);
  };
  return { start, failed };
}
