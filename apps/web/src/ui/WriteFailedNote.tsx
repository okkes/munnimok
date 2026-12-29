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

export interface FieldSave {
  failed: boolean;
  /** whether the sheet shows: it goes at once when it is left, and comes back when the write that was still under way failed */
  open: boolean;
  /** the person left the field */
  blur: () => void;
  /** the person closes the sheet */
  leave: () => void;
}

/**
 * A field that saves when it is left, in a sheet that can be closed over it. `write` is null while there is nothing to
 * save. Left with the note in sight, the sheet lets the text go: give it `dirty={failed}`, so it asks first.
 */
export function useFieldSave(scope: string, sheet: { openOn: unknown; open: boolean; close: () => void }, write: (() => Promise<unknown>) | null, landed: () => void): FieldSave {
  const { failed, save } = useFormSave(scope, sheet.openOn);
  const [leftOn, setLeftOn] = useState<{ openOn: unknown } | null>(null);
  const leaving = leftOn !== null && Object.is(leftOn.openOn, sheet.openOn);
  const leavingNow = useRef(leaving);
  leavingNow.current = leaving;
  const start = () => {
    if (!write) return;
    void save<unknown>(write, () => {
      if (leavingNow.current) sheet.close();
      else landed();
    });
  };
  const blur = () => {
    setLeftOn(null);
    start();
  };
  const leave = () => {
    if (!write || failed) {
      sheet.close();
      return;
    }
    setLeftOn({ openOn: sheet.openOn });
    start();
  };
  return { failed, open: sheet.open && (!leaving || failed), blur, leave };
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
