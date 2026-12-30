import { createHashHistory } from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import { v7 as uuidv7 } from 'uuid';

// The router counts its history entries and tells back from forward, and how far to step back onto a page that holds a
// leave, by that count. An address edited by hand makes an entry in this same document without one, which it reads as 0

const NUMBER = '__TSR_index';

interface EntryChange {
  navigationType: string | null;
  from: { index: number };
}

/** the part of the browser's Navigation API this reads; not every browser has it */
interface EntryList {
  readonly currentEntry: { index: number } | null;
  addEventListener: (type: 'currententrychange', listener: (change: EntryChange) => void) => void;
}

type AppWindow = Pick<Window, 'history' | 'location' | 'addEventListener' | 'removeEventListener'> & { navigation?: EntryList };

function numberOf(state: unknown): number | undefined {
  const value = (state as Record<string, unknown> | null | undefined)?.[NUMBER];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** how far the entry just arrived at lies from the one it was reached from */
function arrivals(win: AppWindow): () => number {
  const { navigation } = win;
  let told: number | undefined;
  navigation?.addEventListener('currententrychange', ({ navigationType, from }) => {
    if (navigationType === 'push') told = 1;
    else if (navigationType === 'traverse' && navigation.currentEntry) told = navigation.currentEntry.index - from.index;
  });
  return () => {
    const steps = told;
    told = undefined;
    // without the browser's word it is an address typed here: every other entry has its number already
    return steps ?? 1;
  };
}

/** the app's hash history, in which every entry has its number before the router reads it */
export function numberedHistory(win: AppWindow = window): RouterHistory {
  // the router replaces this method with one that takes the write for a navigation of its own
  const write = win.history.replaceState.bind(win.history);
  const give = (number: number) => {
    const key = uuidv7();
    write({ key, __TSR_key: key, ...(win.history.state as object | null), [NUMBER]: number }, '');
  };
  // a document counts from its first entry: what lies before it belongs to another one, and a step there loads that one
  if (numberOf(win.history.state) === undefined) give(0);

  const steps = arrivals(win);
  let last = numberOf(win.history.state) ?? 0;
  const leftFrom = (): number => numberOf(history.location.state) ?? last;
  // added before the router's own listener, so it runs first
  win.addEventListener('popstate', () => {
    const moved = steps();
    // a step a screen wrote itself carries its own state: the sheets know such an entry by having no number
    if (win.history.state === null) give(leftFrom() + moved);
    last = numberOf(win.history.state) ?? last;
  });
  const history = createHashHistory({ window: win });
  return history;
}
