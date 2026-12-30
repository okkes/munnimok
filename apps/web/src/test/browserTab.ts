import type { numberedHistory } from '@/app/entryNumbers';

export interface TabEntry {
  /** the app's address behind the `#` */
  path: string;
  state: unknown;
}

type AppWindow = NonNullable<Parameters<typeof numberedHistory>[0]>;

/**
 * A browser tab on the app: its own list of entries, an address bar, steps that arrive a moment later, and the order a
 * browser tells of them in. An address typed in the bar makes an entry without a state in the same document; a step off
 * either end does nothing. `entryList`: whether this browser has the Navigation API.
 */
export function browserTab(start: readonly TabEntry[], { at = start.length - 1, entryList = true } = {}) {
  const entries = start.map((entry) => ({ ...entry }));
  let index = at;
  const events = new EventTarget();
  const changes: ((change: { navigationType: string | null; from: { index: number } }) => void)[] = [];
  const tell = (navigationType: string, from: number) => {
    for (const change of changes) change({ navigationType, from: { index: from } });
  };
  const pathOf = (url: string | URL | null | undefined): string => (url ? String(url).replace(/^[^#]*#/, '') : entries[index].path);
  const push = (entry: TabEntry) => {
    entries.splice(index + 1, entries.length, entry);
    index++;
    tell('push', index - 1);
  };
  const step = (delta: number) => {
    setTimeout(() => {
      const to = index + delta;
      if (delta === 0 || to < 0 || to >= entries.length) return;
      const from = index;
      index = to;
      tell('traverse', from);
      events.dispatchEvent(new Event('popstate'));
    });
  };
  // the methods stand on the prototype, as a browser's do: the router puts its own on the object
  class TabHistory {
    get state() {
      return entries[index].state;
    }
    get length() {
      return entries.length;
    }
    pushState(state: unknown, _title: string, url?: string | URL | null) {
      push({ path: pathOf(url), state: structuredClone(state) });
    }
    replaceState(state: unknown, _title: string, url?: string | URL | null) {
      entries[index] = { path: pathOf(url), state: structuredClone(state) };
      tell('replace', -1);
    }
    back() {
      step(-1);
    }
    forward() {
      step(1);
    }
    go(delta = 0) {
      step(delta);
    }
  }
  const win = {
    history: new TabHistory(),
    location: {
      pathname: '/',
      search: '',
      get hash() {
        return `#${entries[index].path}`;
      },
      get href() {
        return `https://app.example/#${entries[index].path}`;
      },
    },
    document: { baseURI: 'https://app.example/' },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    ...(entryList
      ? {
          navigation: {
            get currentEntry() {
              return { index };
            },
            addEventListener: (_type: string, listener: (typeof changes)[number]) => void changes.push(listener),
          },
        }
      : {}),
  };
  return {
    win: win as unknown as AppWindow,
    entries,
    at: () => index,
    typeAddress: (path: string) => {
      push({ path, state: null });
      events.dispatchEvent(new Event('popstate'));
    },
    personBack: () => step(-1),
    personForward: () => step(1),
  };
}
