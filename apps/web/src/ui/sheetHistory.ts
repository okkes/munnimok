// An open sheet owns one entry in the router's history, so back closes the top sheet like its own close control.
// Entries are anonymous slots above the page's entry: the n-th open sheet owns the n-th slot, and the difference between
// open sheets and owned slots is settled once after the current tick (a sheet that closes while the next one opens
// hands its slot over instead of a back racing a push).

import { v7 as uuidv7 } from 'uuid';

interface StepOptions {
  ignoreBlocker?: boolean;
}

/** the part of the router's history this drives; TanStack's `RouterHistory` is one */
export interface StepHistory {
  readonly location: { readonly href: string; readonly state: object };
  push(path: string, state: Record<string, unknown>, opts: StepOptions): void;
  go: (delta: number, opts?: StepOptions) => void;
  back: (opts?: StepOptions) => void;
  flush(): void;
  subscribe(listener: (event: { action: { type: string } }) => void): () => void;
}

export interface SheetHistory {
  /** a sheet opened; `close` runs its own dismissal path and answers false when the sheet stays (a guard, a "discard?" ask) */
  opened(close: () => boolean): () => void;
}

const MARK = 'munniSheet';

interface Mark {
  run: string;
  frame: number;
  depth: number;
}

interface OpenSheet {
  close: () => boolean;
}

type Spot = { kind: 'slot'; depth: number } | { kind: 'leftOver' } | { kind: 'page' };

interface Flight {
  target: number;
  dir: number;
  passing: boolean;
}

function readMark(state: object): Mark | null {
  const mark = (state as Record<string, unknown>)[MARK];
  if (!mark || typeof mark !== 'object') return null;
  const { run, frame, depth } = mark as Partial<Mark>;
  return typeof run === 'string' && typeof frame === 'number' && typeof depth === 'number' ? { run, frame, depth } : null;
}

class Tracker implements SheetHistory {
  // a reload keeps the entries of the page before it: their marks carry another run and are passed over
  private readonly run = uuidv7();
  private readonly stack: OpenSheet[] = [];
  /** the sheets owning the slots above `base`, bottom first */
  private holders: OpenSheet[] = [];
  private frame = 0;
  private framed = false;
  private base = -1;
  /** someone navigated over the slots: they are not on top, and nothing may step off the page they went to */
  private away = false;
  private lastIndex: number;
  // a push cuts off what lay ahead, so the last push is the end of the history; unknown after a reload
  private maxIndex = Infinity;
  private flight: Flight | null = null;
  private pushing = false;
  private scheduled = false;
  private readonly rawGo: StepHistory['go'];

  constructor(private readonly history: StepHistory) {
    this.lastIndex = this.index();
    this.rawGo = history.go;
    // a step the app's own code takes (a step's sheet that ends it, "Discard" that leaves the page) is aimed at the
    // router's entries: it is carried over the slots, and the sheets that own them close without taking a step
    const rawBack = history.back;
    history.go = (delta, opts) => {
      if (!this.carried(delta, opts)) this.rawGo(delta, opts);
    };
    history.back = (opts) => {
      if (!this.carried(-1, opts)) rawBack(opts);
    };
    history.subscribe(({ action }) => this.arrived(action.type));
    if (this.spot().kind !== 'leftOver') return;
    // a step forward off the last entry never arrives, so an entry a reload was made on counts as the last one
    this.maxIndex = this.lastIndex;
    this.passOver(-1, this.lastIndex);
  }

  opened(close: () => boolean): () => void {
    const sheet: OpenSheet = { close };
    this.stack.push(sheet);
    this.schedule();
    return () => {
      const at = this.stack.indexOf(sheet);
      if (at < 0) return;
      this.stack.splice(at, 1);
      this.schedule();
    };
  }

  /** -1 for an entry written behind the router's back (a screen's own pushState) or after one: it carries no index */
  private index(): number {
    const index = (this.history.location.state as { __TSR_index?: unknown }).__TSR_index;
    return typeof index === 'number' && Number.isFinite(index) ? index : -1;
  }

  private spot(): Spot {
    const mark = readMark(this.history.location.state);
    if (mark) {
      const ours = mark.run === this.run && mark.frame === this.frame && this.framed && mark.depth <= this.holders.length;
      return ours ? { kind: 'slot', depth: mark.depth } : { kind: 'leftOver' };
    }
    return this.framed && this.index() === this.base ? { kind: 'slot', depth: 0 } : { kind: 'page' };
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.settle();
    });
  }

  private settle(): void {
    if (this.flight) return;
    if (this.away) {
      if (this.holders.some((holder) => this.stack.includes(holder))) return;
      this.endFrame();
    }
    const owned = this.holders.length;
    const open = this.stack.length;
    if (owned === open) return;
    const spot = this.spot();
    const onTop = owned === 0 || (spot.kind === 'slot' && spot.depth === owned);
    if (!onTop) return;
    if (open > owned) {
      if (owned === 0) this.startFrame();
      for (let depth = owned + 1; depth <= open; depth++) this.pushSlot(depth);
      this.holders = this.stack.slice();
      return;
    }
    this.holders = this.stack.slice();
    this.step(open - owned, false);
    if (open === 0) this.endFrame();
  }

  private startFrame(): void {
    this.frame++;
    this.framed = true;
    this.base = this.index();
    this.away = false;
  }

  private endFrame(): void {
    this.frame++;
    this.framed = false;
    this.holders = [];
    this.away = false;
  }

  private pushSlot(depth: number): void {
    // the router's history writes a push with the tick's end and makes ONE entry of two made before that
    this.history.flush();
    const { href, state } = this.history.location;
    const mark: Mark = { run: this.run, frame: this.frame, depth };
    this.pushing = true;
    try {
      this.history.push(href, { ...state, [MARK]: mark }, { ignoreBlocker: true });
    } finally {
      this.pushing = false;
    }
    this.history.flush();
    this.lastIndex = this.index();
    this.maxIndex = this.lastIndex;
  }

  private step(delta: number, passing: boolean): void {
    // a push the browser has not written yet would otherwise be stepped over from the entry before it
    this.history.flush();
    this.flight = { target: this.aim(delta), dir: Math.sign(delta), passing };
    this.rawGo(delta, { ignoreBlocker: true });
  }

  /** where a step lands; unknown (NaN, never matched) from an entry without an index */
  private aim(delta: number): number {
    const from = this.index();
    return from < 0 ? Number.NaN : from + delta;
  }

  private carried(delta: number, opts: StepOptions | undefined): boolean {
    const owned = this.holders.length;
    if (delta >= 0 || owned === 0 || this.away || this.flight) return false;
    const spot = this.spot();
    if (spot.kind !== 'slot' || spot.depth !== owned) return false;
    this.history.flush();
    this.flight = { target: this.aim(delta - owned), dir: -1, passing: false };
    // the slots are left behind with the step: their sheets close where it lands, and nothing steps for them again
    this.away = true;
    this.rawGo(delta - owned, opts);
    return true;
  }

  private arrived(type: string): void {
    const index = this.index();
    const previous = this.lastIndex;
    this.lastIndex = index;
    if (type === 'PUSH' || type === 'REPLACE') {
      if (this.pushing) return;
      if (type === 'PUSH' && index >= 0) this.maxIndex = index;
      const spot = this.spot();
      const stillOurs = spot.kind === 'slot' && spot.depth === this.holders.length;
      if (this.holders.length > 0 && !stillOurs) this.away = true;
      return;
    }
    if (index > this.maxIndex) this.maxIndex = index;
    const flight = this.flight;
    if (flight) {
      this.flight = null;
      this.landed(flight, index, previous);
      this.schedule();
    } else if (this.stepped(index, previous)) {
      this.schedule();
    }
  }

  private landed(flight: Flight, index: number, previous: number): void {
    if (index > flight.target) {
      // a page was pushed while the step was on its way, and the step went off it: back onto that page
      if (this.holders.length > 0) this.away = true;
      this.step(index - flight.target, false);
      return;
    }
    if (index === flight.target && flight.passing && this.spot().kind === 'leftOver') this.passOver(flight.dir, previous);
  }

  /** a person's step; true when the slots must be settled now rather than when the closing sheets are gone */
  private stepped(index: number, previous: number): boolean {
    // off an entry without an index the way is nearly always back
    const dir = previous < 0 ? -1 : Math.sign(index - previous);
    const spot = this.spot();
    if (spot.kind === 'leftOver') {
      this.passOver(dir, previous);
      return false;
    }
    if (spot.kind === 'page') {
      if (this.holders.length > 0) this.away = true;
      return true;
    }
    this.away = false;
    return spot.depth < this.holders.length && this.backTo(spot.depth);
  }

  /** the slots above `depth` were stepped off: their sheets close, top first, each through its own dismissal; true if one stays */
  private backTo(depth: number): boolean {
    const closing = this.stack.slice(depth).reverse();
    this.holders = this.holders.slice(0, depth);
    if (depth === 0) this.endFrame();
    let refused = false;
    for (const sheet of closing) {
      if (!sheet.close()) refused = true;
    }
    return refused;
  }

  /** an entry whose sheet is gone is passed in the direction the person went; with nothing ahead, back where they stood */
  private passOver(dir: number, from: number): void {
    const index = this.index();
    let delta = dir > 0 ? 1 : -1;
    if (delta > 0 && index >= this.maxIndex) delta = from - index;
    if (delta !== 0) this.step(delta, true);
  }
}

const trackers = new WeakMap<StepHistory, Tracker>();

/** the one tracker of a router's history; made on first use */
export function sheetHistory(history: StepHistory): SheetHistory {
  let tracker = trackers.get(history);
  if (!tracker) {
    tracker = new Tracker(history);
    trackers.set(history, tracker);
  }
  return tracker;
}
