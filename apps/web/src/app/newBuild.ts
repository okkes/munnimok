/** how long the new worker gets to take the page over before the page reloads anyway (a page no worker controls hears nothing) */
export const TAKEOVER_WAIT_MS = 4_000;
/** how long the newer worker gets to arrive: its whole cache has to come in, and one file that never does would hold the press for good */
export const INSTALL_WAIT_MS = 15_000;

const TRY_KEY = 'munni_reload_try';

type Newer = ServiceWorker | 'none' | 'stuck';

/** the worker holding the newer build once it is installed; 'none' when the server shows none or cannot be asked, 'stuck' when its install failed */
async function newerWorker(registration: ServiceWorkerRegistration): Promise<Newer> {
  const asked = await registration.update().then(
    () => true,
    () => false,
  );
  if (registration.waiting) return registration.waiting;
  const installing = registration.installing;
  if (!asked || !installing) return 'none';
  return new Promise((resolve) => {
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed') resolve(installing);
      else if (installing.state === 'redundant') resolve('stuck');
    });
  });
}

/** which press this is on this build in this tab: a press that came back to the same build has to do more than the last one */
function countPress(): number {
  try {
    const [build, count] = (sessionStorage.getItem(TRY_KEY) ?? '').split(':');
    const press = build === String(__BUILD_NUMBER__) ? Number(count) + 1 : 1;
    sessionStorage.setItem(TRY_KEY, `${__BUILD_NUMBER__}:${press}`);
    return press;
  } catch {
    return 1;
  }
}

// #742: the worker in charge answers from the network once its cache is gone, so the next load is the server's shell
// whatever became of the newer worker. Only the app's files go: nothing a person made is kept there
async function dropShell(workers: ServiceWorkerContainer, storage: CacheStorage | undefined, letGo: boolean): Promise<void> {
  if (storage) {
    const names = await storage.keys().catch(() => [] as string[]);
    await Promise.all(names.filter((name) => name.startsWith('workbox-precache')).map((name) => storage.delete(name).catch(() => false)));
  }
  // letting the worker go takes its push subscription with it: only for a press that already came back twice
  if (!letGo) return;
  const registrations = await workers.getRegistrations().catch(() => []);
  await Promise.all(registrations.map((registration) => registration.unregister().catch(() => false)));
}

// #652: a reload is answered by the worker in charge, from ITS cache: the newer worker has to take over first,
// and the page reloads when it has
export async function reloadIntoNewBuild(
  workers: ServiceWorkerContainer | undefined = navigator.serviceWorker,
  reload: () => void = () => globalThis.location.reload(),
  storage: CacheStorage | undefined = globalThis.caches,
): Promise<void> {
  const registration = await workers?.getRegistration().catch(() => undefined);
  if (!workers || !registration) return reload();
  const press = countPress();
  // the whole wait is bounded, not the install alone: WebKit answers update() only once an install under way has ended
  const next = await Promise.race([
    newerWorker(registration),
    new Promise<Newer>((resolve) => setTimeout(() => resolve('stuck'), INSTALL_WAIT_MS)),
  ]);
  if (next === 'none' && press === 1) return reload();
  if (typeof next === 'string' || press > 1) {
    await dropShell(workers, storage, press > 2);
    return reload();
  }
  let reloaded = false;
  const once = () => {
    if (reloaded) return;
    reloaded = true;
    reload();
  };
  workers.addEventListener('controllerchange', once, { once: true });
  setTimeout(once, TAKEOVER_WAIT_MS);
  next.postMessage({ type: 'SKIP_WAITING' });
}
