import { createHistory } from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';

/**
 * A memory history whose steps can also come from the person, as a browser's back button does: the entry changes and
 * the router hears of it, without the app's code calling `back()` (which the sheets' history tracker carries over
 * their entries as a step of the app's own).
 */
export function personHistory(paths: readonly string[]): {
  history: RouterHistory;
  personBack: () => void;
  personForward: () => void;
  /** a screen's own `window.history.pushState`, which the router hears of but which carries none of its marks */
  screenPush: (state: Record<string, unknown>) => void;
} {
  const entries = [...paths];
  const states: Record<string, unknown>[] = entries.map((_, at) => ({ __TSR_index: at, key: `k${at}`, __TSR_key: `k${at}` }));
  let index = entries.length - 1;
  const move = (delta: number) => {
    index = Math.min(Math.max(index + delta, 0), entries.length - 1);
  };
  const history = createHistory({
    getLocation: () => {
      const href = entries[index];
      const query = href.indexOf('?');
      return {
        href,
        pathname: query < 0 ? href : href.slice(0, query),
        search: query < 0 ? '' : href.slice(query),
        hash: '',
        state: states[index] as never,
      };
    },
    getLength: () => entries.length,
    pushState: (href, state) => {
      index++;
      entries.length = index;
      states.length = index;
      entries.push(href);
      states.push(state);
    },
    replaceState: (href, state) => {
      entries[index] = href;
      states[index] = state;
    },
    back: () => move(-1),
    forward: () => move(1),
    go: (delta) => move(delta),
    createHref: (href) => href,
  });
  return {
    history,
    personBack: () => {
      move(-1);
      history.notify({ type: 'BACK' });
    },
    personForward: () => {
      move(1);
      history.notify({ type: 'FORWARD' });
    },
    screenPush: (state) => {
      const href = entries[index];
      index++;
      entries.length = index;
      states.length = index;
      entries.push(href);
      states.push(state);
      history.notify({ type: 'PUSH' });
    },
  };
}
