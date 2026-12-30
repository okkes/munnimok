import { useCallback, useMemo, useRef, useState } from 'react';
import type { SetStateAction } from 'react';

export interface FormFill {
  /** counts the times the form started afresh */
  readonly opening: number;
  /** counts the saves made while the form stays open */
  readonly saves: number;
  /** a form that stays open after its save calls this: what was typed then makes way for the stored value that follows */
  readonly saved: () => void;
  /** what was typed is let go: every field shows what is stored */
  readonly startOver: () => void;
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
  const startOver = useCallback(() => setAt((prev) => ({ ...prev, opening: prev.opening + 1 })), []);
  return useMemo(() => ({ opening, saves, saved, startOver }), [opening, saves, saved, startOver]);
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
  const ofThisOpening = typed?.opening === form.opening;
  const theirs = isTheirs(typed, form, stored);
  // after a save the typed value only bridges the wait for the stored one: kept, it would show again the day the stored
  // value comes back to the one typed over
  if (ofThisOpening && !theirs) setTyped(null);
  return [theirs ? typed.value : stored, set, theirs];
}

const NO_CHOICES: ReadonlyMap<string, boolean> = new Map();

/**
 * A list of ticks as a form's field. Each tick the person set or cleared is theirs; every other one follows `stored`,
 * so a save writes their choices onto the list as it is now, not onto the list as it was when the form opened.
 */
export function useFormTicks<K extends string>(form: FormFill, stored: ReadonlySet<K>): [ReadonlySet<K>, (id: K) => void, boolean] {
  const [chosen, setChosen, touched] = useFormField<ReadonlyMap<string, boolean>>(form, NO_CHOICES);
  const latest = useRef(stored);
  latest.current = stored;
  const ticks = new Set(stored);
  for (const [id, on] of chosen) {
    if (on) ticks.add(id as K);
    else ticks.delete(id as K);
  }
  const toggle = useCallback((id: K) => setChosen((prev) => new Map(prev).set(id, !(prev.get(id) ?? latest.current.has(id)))), [setChosen]);
  return [ticks, toggle, touched];
}
