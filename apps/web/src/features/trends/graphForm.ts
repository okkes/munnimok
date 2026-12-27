import { useFormField, useFormTicks } from '@/ui/formFill';
import type { FormFill } from '@/ui/formFill';

/** a stored list with the ticks set and cleared between `before` and `after`; everything else in it stays as it is */
export function withTicks<K extends string>(list: readonly K[], before: ReadonlySet<K>, after: ReadonlySet<K>): K[] {
  const kept = list.filter((id) => after.has(id) || !before.has(id));
  return [...kept, ...[...after].filter((id) => !before.has(id) && !kept.includes(id))];
}

interface Pick {
  /** null = everything, what comes later included */
  picked: ReadonlySet<string> | null;
  change: (next: ReadonlySet<string> | null) => void;
  /** the person's ticks on the list as it is stored now */
  onto: (now: readonly string[] | null) => string[] | null;
}

/**
 * The accounts or categories a graph reads, as a form's field: each tick the person set or cleared is theirs, the others
 * follow `stored`. With `allowAll` no list at all stands for everything in `universe`.
 */
export function usePick(form: FormFill, stored: readonly string[] | null, universe: readonly string[], allowAll: boolean): Pick {
  const before: ReadonlySet<string> = new Set(stored ?? universe);
  const [ticks, toggle, ticked] = useFormTicks<string>(form, before);
  // "everything" is an answer of its own: an account that turns up after it was given is in it too
  const [all, setAll, allTyped] = useFormField(form, false);
  const touched = ticked || allTyped;
  const readsAll = (ids: ReadonlySet<string>) => allowAll && universe.every((id) => ids.has(id));

  const untouched = stored === null ? null : before;
  const chosen = all || readsAll(ticks) ? null : ticks;
  return {
    picked: touched ? chosen : untouched,
    change: (next) => {
      if (allowAll) setAll(next === null);
      if (next === null) return;
      for (const id of new Set([...ticks, ...next])) if (ticks.has(id) !== next.has(id)) toggle(id);
    },
    onto: (now) => {
      if (!touched) return now && [...now];
      if (all) return null;
      const list = withTicks(now ?? universe, before, ticks);
      return readsAll(new Set(list)) ? null : list;
    },
  };
}
