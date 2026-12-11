import { reportError } from '@/lib/report';

// kept apart from the pass itself: the data provider holds one from its first write on, and the pass is fetched only
// when it runs

/** the rows a claim or its card is made of: a local write of one of them can change what an event's other spaces read */
const FOLLOWED: ReadonlySet<string> = new Set([
  'transaction',
  'txMeta',
  'space',
  'eventSpace',
  'account',
  'accountLink',
  'category',
  'receipt',
  'receiptLink',
  'receiptFile',
]);

/** a confirm writes several rows in a row: they are one pass */
export const FOLLOW_DELAY_MS = 300;

export interface FollowScheduler {
  set: (fire: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const timers: FollowScheduler = {
  set: (fire, ms) => setTimeout(fire, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface FollowTrigger {
  /** a local write of rows of these entities */
  wrote: (entities: readonly string[]) => void;
  /** the copy may run the pass from now on (the server confirmed it, or it never syncs) */
  open: () => void;
  /** for good: a pass that is waiting never runs */
  close: () => void;
  /** no pass waits and none runs */
  settled: () => boolean;
}

/** one pass a moment after the last of a burst of writes. `run` answers false when another pass was busy: then it is
 *  tried again. The pass's own writes come back here once; a pass that changes nothing ends the chain */
export function followTrigger(
  run: () => Promise<boolean>,
  { delayMs = FOLLOW_DELAY_MS, scheduler = timers }: { delayMs?: number; scheduler?: FollowScheduler } = {},
): FollowTrigger {
  let opened = false;
  let closed = false;
  let due = false;
  let running = false;
  let handle: unknown;

  const arm = (): void => {
    if (!opened || closed || !due || running) return;
    if (handle !== undefined) scheduler.clear(handle);
    handle = scheduler.set(fire, delayMs);
  };

  function fire(): void {
    handle = undefined;
    if (closed) return;
    due = false;
    running = true;
    void run()
      .then((ran) => {
        if (!ran) due = true;
      })
      .catch((err: unknown) => reportError('eventFollow', err))
      .finally(() => {
        running = false;
        arm();
      });
  }

  return {
    wrote: (entities) => {
      if (closed || !entities.some((entity) => FOLLOWED.has(entity))) return;
      due = true;
      arm();
    },
    open: () => {
      opened = true;
      arm();
    },
    close: () => {
      closed = true;
      if (handle !== undefined) scheduler.clear(handle);
      handle = undefined;
    },
    settled: () => !running && handle === undefined,
  };
}
