import { useCallback, useMemo, useRef, useState } from 'react';
import type { SetStateAction } from 'react';

export interface FormFill {
  /** counts the times the form started afresh */
  readonly opening: number;
  /** counts the saves made while the form stays open */
  readonly saves: number;
  /** a form that stays open after its save calls this: what was typed then makes way for the stored value that follows */
  readonly saved: () => void;
}

interface Typed<T> {
  opening: number;
  saves: number;
  value: T;
  /** the stored value the person typed over */
  over: T;
}

/**
 * `key` names what the form is open on: a record's id, 'new', or null while it is closed. Another key, or the same one
 * after a close, starts it afresh; a closing form keeps what it shows, or a sheet would jump while it slides away.
 */
export function useFormFill(key: string | null): FormFill {
  const [at, setAt] = useState({ key, opening: 0 });
  const opening = key === null || at.key === key ? at.opening : at.opening + 1;
  if (at.key !== key) setAt({ key, opening });
  const [saves, setSaves] = useState(0);
  const saved = useCallback(() => setSaves((n) => n + 1), []);
  return useMemo(() => ({ opening, saves, saved }), [opening, saves, saved]);
}

function isTheirs<T>(typed: Typed<T> | null, form: FormFill, stored: T): typed is Typed<T> {
  if (typed?.opening !== form.opening) return false;
  return typed.saves === form.saves || Object.is(typed.over, stored);
}

/**
 * One field of a form. What a person typed is never replaced by what arrives later; what they have not touched follows
 * `stored` until they do. The third part says whether they changed it.
 */
export function useFormField<T>(form: FormFill, stored: T): [T, (next: SetStateAction<T>) => void, boolean] {
  const [typed, setTyped] = useState<Typed<T> | null>(null);
  const latest = useRef(stored);
  latest.current = stored;
  const set = useCallback(
    (next: SetStateAction<T>) =>
      setTyped((prev) => {
        // a photo still being made smaller when the form moved on to another record belongs to neither
        if (prev && prev.opening > form.opening) return prev;
        const over = latest.current;
        const shown = isTheirs(prev, form, over) ? prev.value : over;
        const value = typeof next === 'function' ? (next as (shown: T) => T)(shown) : next;
        return { opening: form.opening, saves: form.saves, value, over };
      }),
    [form],
  );
  const theirs = isTheirs(typed, form, stored);
  return [theirs ? typed.value : stored, set, theirs];
}
