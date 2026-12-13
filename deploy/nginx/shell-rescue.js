// Appended to /runtime-config.js by 40-runtime-config.sh, which fills in the entry bundle this server has.
// A browser can hold an older shell under a worker that cannot install its successor; once the app says it is too old
// for the server, nothing in that old shell can bring the new build. This is the one script it still reads from the
// network, so the way out is here: old builds are reached too
(function () {
  var current = '__MUNNI_ENTRY__';
  var KEY = 'munni_shell_rescue';
  try {
    var tag = document.querySelector('script[type="module"][src*="assets/index-"]');
    var held = tag ? String(tag.getAttribute('src')) : '';
    // an older shell is the ordinary state for one visit after a release: only the update gate makes it a dead end
    if (!held || held.indexOf(current) !== -1) return;
    var tried = sessionStorage.getItem(KEY) || '';
    var step = tried.indexOf(current + ':') === 0 ? Number(tried.slice(current.length + 1)) : 0;
    // two tries per tab and build, so a shell that stays old never reloads in a circle
    if (step >= 2) return;
    var timer = setInterval(function () {
      if (!document.querySelector('[data-testid="update-gate"]')) return;
      clearInterval(timer);
      var reload = function () {
        location.reload();
      };
      try {
        sessionStorage.setItem(KEY, current + ':' + (step + 1));
        // without its cache the worker in charge answers from the network: the next load is the server's shell
        var jobs = [
          caches.keys().then(function (names) {
            return Promise.all(
              names
                .filter(function (name) {
                  return name.indexOf('workbox-precache') === 0;
                })
                .map(function (name) {
                  return caches.delete(name);
                }),
            );
          }),
        ];
        // letting the worker go takes its push subscription with it: only once the first try has not helped
        if (step === 1 && navigator.serviceWorker) {
          jobs.push(
            navigator.serviceWorker.getRegistrations().then(function (all) {
              return Promise.all(
                all.map(function (registration) {
                  return registration.unregister();
                }),
              );
            }),
          );
        }
        Promise.all(jobs).then(reload, reload);
      } catch (e) {
        // storage closed to this page: the gate's own button is what is left
      }
    }, 1000);
  } catch (e) {
    // no storage, no rescue: nothing here may ever stop the app from starting
  }
})();
