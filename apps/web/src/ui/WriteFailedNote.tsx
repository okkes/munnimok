import { useCallback, useRef, useState } from 'react';
import { useLang } from '@/i18n';
import { reportError } from '@/lib/report';

/** A change the person asked for that did not land, said where they acted. Only for a write that runs as one set:
 *  the line promises that nothing of it was kept, so trying again is safe */
export function WriteFailedNote({ show, testId, className = '' }: Readonly<{ show: boolean; testId: string; className?: string }>) {
  const { t } = useLang();
  if (!show) return null;
  return (
    <p className={`px-1 text-[12px] leading-snug text-negative ${className}`.trim()} role="alert" data-testid={testId}>
      {t('common.notSaved')}
    </p>
  );
}

export interface WriteFailure {
  /** the last write run through `run` failed; the next `run` clears it */
  failed: boolean;
  /** runs a write the person asked for; false: it failed, monitoring has it under the scope and `failed` is up */
  run: (write: () => Promise<unknown>) => Promise<boolean>;
}

/** the state behind `WriteFailedNote`: one per place the person acts */
export function useWriteFailure(scope: string): WriteFailure {
  const [failed, setFailed] = useState(false);
  const run = useCallback(
    async (write: () => Promise<unknown>): Promise<boolean> => {
      setFailed(false);
      try {
        await write();
        return true;
      } catch (err) {
        reportError(scope, err);
        setFailed(true);
        return false;
      }
    },
    [scope],
  );
  return { failed, run };
}

export interface FormSave {
  /** the last save of this opening failed; the next one clears it, and so does opening the form on something else */
  failed: boolean;
  /**
   * Awaits `write` and calls `landed` (the close, the way back) only once it is on the device; a second press meanwhile
   * starts nothing. A write that finds the form not ready answers false: nothing was written and the form says why itself.
   */
  save: <T>(write: () => Promise<T | false>, landed: (written: T) => unknown) => Promise<void>;
}

/** The one way a form saves, for every form a person fills in. `openOn` is what it is open on: `useFormFill`'s opening, or whether it is open */
export function useFormSave(scope: string, openOn: unknown): FormSave {
  const [at, setAt] = useState({ openOn, turn: 0 });
  const turn = Object.is(at.openOn, openOn) ? at.turn : at.turn + 1;
  if (turn !== at.turn) setAt({ openOn, turn });
  const now = useRef(turn);
  now.current = turn;
  const [failedIn, setFailedIn] = useState<number | null>(null);
  const savingIn = useRef<number | null>(null);
  const save = useCallback(
    async <T,>(write: () => Promise<T | false>, landed: (written: T) => unknown): Promise<void> => {
      const madeIn = now.current;
      if (savingIn.current === madeIn) return;
      savingIn.current = madeIn;
      setFailedIn(null);
      const written = await write()
        .catch((err: unknown) => {
          reportError(scope, err);
          setFailedIn(madeIn);
          return false as const;
        })
        .finally(() => {
          if (savingIn.current === madeIn) savingIn.current = null;
        });
      // the close belongs to the opening the write was made in: a form opened again meanwhile stays
      if (written !== false && now.current === madeIn) await landed(written);
    },
    [scope],
  );
  return { failed: failedIn === turn, save };
}
