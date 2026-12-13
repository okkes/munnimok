// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INSTALL_WAIT_MS, TAKEOVER_WAIT_MS, reloadIntoNewBuild } from './newBuild';

class FakeWorker extends EventTarget {
  posted: unknown[] = [];
  constructor(public state: ServiceWorkerState) {
    super();
  }
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  becomes(state: ServiceWorkerState): void {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeContainer extends EventTarget {
  updates = 0;
  letGo = 0;
  unreachable = false;
  silent = false;
  constructor(private readonly registration: { waiting?: FakeWorker | null; installing?: FakeWorker | null } | undefined) {
    super();
  }
  private readonly held = () =>
    this.registration && {
      ...this.registration,
      update: async () => {
        this.updates += 1;
        if (this.unreachable) throw new TypeError('Load failed');
        if (this.silent) await new Promise(() => undefined);
      },
      unregister: async () => {
        this.letGo += 1;
        return true;
      },
    };
  getRegistration = async () => this.held();
  getRegistrations = async () => [this.held()].filter(Boolean);
}

class FakeCaches {
  constructor(public names: string[]) {}
  keys = async () => [...this.names];
  delete = async (name: string) => {
    this.names = this.names.filter((held) => held !== name);
    return true;
  };
}

const asContainer = (fake: FakeContainer) => fake as unknown as ServiceWorkerContainer;
const asStorage = (fake: FakeCaches) => fake as unknown as CacheStorage;
const SKIP = [{ type: 'SKIP_WAITING' }];
const SHELL = 'workbox-precache-v2-https://munni.example/';
const KEPT = 'munni-runtime-config';

describe('reloadIntoNewBuild (#652)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it('hands the page to the waiting worker first: the reload follows the takeover, not the click', async () => {
    const waiting = new FakeWorker('installed');
    const workers = new FakeContainer({ waiting });
    const caches = new FakeCaches([SHELL, KEPT]);
    const reload = vi.fn();
    await reloadIntoNewBuild(asContainer(workers), reload, asStorage(caches));
    expect(workers.updates).toBe(1);
    expect(waiting.posted).toEqual(SKIP);
    expect(reload).not.toHaveBeenCalled();
    workers.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(TAKEOVER_WAIT_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(caches.names).toEqual([SHELL, KEPT]);
  });

  it('waits for a worker that is still installing', async () => {
    const installing = new FakeWorker('installing');
    const workers = new FakeContainer({ installing });
    const reload = vi.fn();
    const done = reloadIntoNewBuild(asContainer(workers), reload, undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(installing.posted).toEqual([]);
    installing.becomes('installed');
    await done;
    expect(installing.posted).toEqual(SKIP);
    workers.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads anyway when the takeover is never heard (a page no worker controls)', async () => {
    const workers = new FakeContainer({ waiting: new FakeWorker('installed') });
    const reload = vi.fn();
    await reloadIntoNewBuild(asContainer(workers), reload, undefined);
    vi.advanceTimersByTime(TAKEOVER_WAIT_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is a plain reload where the server shows no newer worker, cannot be asked, or there is no worker at all', async () => {
    const reload = vi.fn();
    const caches = new FakeCaches([SHELL]);
    await reloadIntoNewBuild(asContainer(new FakeContainer({})), reload, asStorage(caches));
    expect(reload).toHaveBeenCalledTimes(1);

    sessionStorage.clear();
    const away = new FakeContainer({ installing: new FakeWorker('installing') });
    away.unreachable = true;
    await reloadIntoNewBuild(asContainer(away), reload, asStorage(caches));
    expect(reload).toHaveBeenCalledTimes(2);

    await reloadIntoNewBuild(asContainer(new FakeContainer(undefined)), reload, asStorage(caches));
    await reloadIntoNewBuild(undefined, reload, asStorage(caches));
    expect(reload).toHaveBeenCalledTimes(4);
    expect(caches.names).toEqual([SHELL]);
  });
});

describe('reloadIntoNewBuild: a newer worker that cannot install (#742)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it('drops the app files the old worker answers from when the install fails, and keeps the worker', async () => {
    const failing = new FakeWorker('installing');
    const workers = new FakeContainer({ installing: failing });
    const caches = new FakeCaches([SHELL, KEPT]);
    const reload = vi.fn();
    const done = reloadIntoNewBuild(asContainer(workers), reload, asStorage(caches));
    await vi.advanceTimersByTimeAsync(0);
    failing.becomes('redundant');
    await done;
    expect(failing.posted).toEqual([]);
    expect(caches.names).toEqual([KEPT]);
    expect(workers.letGo).toBe(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does the same when the install never ends: the press is not held for good', async () => {
    const workers = new FakeContainer({ installing: new FakeWorker('installing') });
    const caches = new FakeCaches([SHELL]);
    const reload = vi.fn();
    const done = reloadIntoNewBuild(asContainer(workers), reload, asStorage(caches));
    await vi.advanceTimersByTimeAsync(INSTALL_WAIT_MS - 1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(caches.names).toEqual([]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does the same when the browser never answers the question at all (WebKit, while an install hangs)', async () => {
    const workers = new FakeContainer({ installing: new FakeWorker('installing') });
    workers.silent = true;
    const caches = new FakeCaches([SHELL, KEPT]);
    const reload = vi.fn();
    const done = reloadIntoNewBuild(asContainer(workers), reload, asStorage(caches));
    await vi.advanceTimersByTimeAsync(INSTALL_WAIT_MS);
    await done;
    expect(caches.names).toEqual([KEPT]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does more on a press that came back to the same build: the files go on the second, the worker on the third', async () => {
    const workers = new FakeContainer({});
    const caches = new FakeCaches([SHELL, KEPT]);
    const reload = vi.fn();
    await reloadIntoNewBuild(asContainer(workers), reload, asStorage(caches));
    expect(caches.names).toEqual([SHELL, KEPT]);

    await reloadIntoNewBuild(asContainer(workers), reload, asStorage(caches));
    expect(caches.names).toEqual([KEPT]);
    expect(workers.letGo).toBe(0);

    await reloadIntoNewBuild(asContainer(workers), reload, asStorage(caches));
    expect(workers.letGo).toBe(1);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it('still reloads where the browser gives this page no cache storage', async () => {
    const failing = new FakeWorker('installing');
    const reload = vi.fn();
    const done = reloadIntoNewBuild(asContainer(new FakeContainer({ installing: failing })), reload, undefined);
    await vi.advanceTimersByTimeAsync(0);
    failing.becomes('redundant');
    await done;
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
