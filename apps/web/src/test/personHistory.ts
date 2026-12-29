import { createHistory } from '@tanstack/react-router';
import type { HistoryLocation, RouterHistory } from '@tanstack/react-router';

type NavigationBlocker = Parameters<RouterHistory['block']>[0];

/**
 * A memory history whose steps can also come from the person, as a browser's back button does: the entry changes and
 * the router hears of it, without the app's code calling `back()` (which the sheets' history tracker carries over
 * their entries as a step of the app's own). A step can be held as a browser's can: it is made, the page is asked, and
 * a page that says no is stepped back onto.
 */
export function personHistory(paths: readonly string[]): {
  history: RouterHistory;
  personBack: () => void;
  personForward: () => void;
  /** a screen's own `window.history.pushState`, which the router hears of but which carries none of its marks */
  screenPush: (state: Record<string, unknown>) => void;
  /** how many entries the browser holds */
  written: () => number;
  /** how many steps the app itself asked the browser for */
  steps: () => number;
} {
  const entries = [...paths];
  const states: Record<string, unknown>[] = entries.map((_, at) => ({ __TSR_index: at, key: `k${at}`, __TSR_key: `k${at}` }));
  let index = entries.length - 1;
  // the entry the router was told of; behind `index` while a step waits for the page's answer
  let told = index;
  let blockers: NavigationBlocker[] = [];
  // as the router's browser history does: a push is written with the tick's end, and two before that become ONE entry
  let unwritten: { href: string; state: Record<string, unknown> } | undefined;
  const write = () => {
    if (!unwritten) return;
    index++;
    entries.length = index;
    states.length = index;
    entries.push(unwritten.href);
    states.push(unwritten.state);
    unwritten = undefined;
    told = index;
  };
  let asked = 0;
  const locationOf = (href: string, state: Record<string, unknown>): HistoryLocation => {
    const query = href.indexOf('?');
    return { href, pathname: query < 0 ? href : href.slice(0, query), search: query < 0 ? '' : href.slice(query), hash: '', state: state as never };
  };
  const shown = () => (unwritten ? locationOf(unwritten.href, unwritten.state) : locationOf(entries[told], states[told]));
  const isHeld = async (type: 'BACK' | 'FORWARD' | 'GO', from: number, to: number): Promise<boolean> => {
    const step = { currentLocation: locationOf(entries[from], states[from]), nextLocation: locationOf(entries[to], states[to]), action: type };
    for (const blocker of blockers) {
      if (await blocker.blockerFn(step)) return true;
    }
    return false;
  };
  const move = (delta: number, action: { type: 'BACK' | 'FORWARD' } | { type: 'GO'; index: number }, ignoreBlocker = false) => {
    write();
    const from = index;
    index = Math.min(Math.max(index + delta, 0), entries.length - 1);
    const arrive = () => {
      told = index;
      history.notify(action);
    };
    if (ignoreBlocker || blockers.length === 0) {
      arrive();
      return;
    }
    void isHeld(action.type, from, index).then((held) => {
      if (held) index = from;
      arrive();
    });
  };
  const history = createHistory({
    getLocation: shown,
    notifyOnIndexChange: false,
    getBlockers: () => blockers,
    setBlockers: (next) => {
      blockers = next;
    },
    onBlocked: () => {
      unwritten = undefined;
    },
    getLength: () => entries.length,
    pushState: (href, state) => {
      if (!unwritten) queueMicrotask(write);
      unwritten = { href, state };
    },
    replaceState: (href, state) => {
      if (unwritten) {
        unwritten = { href, state };
        return;
      }
      entries[index] = href;
      states[index] = state;
    },
    back: (ignoreBlocker) => {
      asked++;
      move(-1, { type: 'BACK' }, ignoreBlocker);
    },
    forward: (ignoreBlocker) => {
      asked++;
      move(1, { type: 'FORWARD' }, ignoreBlocker);
    },
    go: (delta, ignoreBlocker) => {
      asked++;
      move(delta, { type: 'GO', index: delta }, ignoreBlocker);
    },
    flush: write,
    createHref: (href) => href,
  });
  return {
    history,
    written: () => {
      write();
      return entries.length;
    },
    steps: () => asked,
    personBack: () => move(-1, { type: 'BACK' }),
    personForward: () => move(1, { type: 'FORWARD' }),
    screenPush: (state) => {
      write();
      const href = entries[index];
      index++;
      entries.length = index;
      states.length = index;
      entries.push(href);
      states.push(state);
      told = index;
      history.notify({ type: 'PUSH' });
    },
  };
}
