// work on a phone's database files goes one after another: two starts at once (a page that starts twice) would rebuild the
// same database side by side, and a database just closed may still be checking files the next start works on
let turn: Promise<unknown> = Promise.resolve();

export function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const next = turn.then(fn, fn);
  turn = next.catch(() => undefined);
  return next;
}
