// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AWAY_PREFIX,
  LEGACY_FLAG_KEY,
  adoptLegacyFlag,
  afterFailure,
  arrived,
  erasedAway,
  readAway,
  retryWait,
  tryHomeAtNextStart,
  writeAway,
} from './storeHome';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = 1_800_000_000_000;

describe('#739: where a phone\'s database lives', () => {
  beforeEach(() => localStorage.clear());

  it('a way back that did not arrive waits ten minutes, then an hour, six hours, and a day at most', () => {
    let away = afterFailure(null, NOW);
    expect(away).toEqual({ since: NOW, tries: 0, nextTryAt: NOW + 10 * MINUTE });
    const waits: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      away = afterFailure(away, NOW);
      waits.push(away.nextTryAt - NOW);
    }
    expect(waits).toEqual([HOUR, 6 * HOUR, 24 * HOUR, 24 * HOUR, 24 * HOUR]);
    expect(away.since).toBe(NOW);
    expect(retryWait(-3)).toBe(10 * MINUTE);
  });

  it('a database is home until its key says otherwise, and a key nobody can read still says "away"', () => {
    expect(readAway('munni_a')).toBeNull();
    writeAway('munni_a', { since: 5, tries: 2, nextTryAt: 9 });
    expect(readAway('munni_a')).toEqual({ since: 5, tries: 2, nextTryAt: 9 });
    expect(readAway('munni_b')).toBeNull();

    localStorage.setItem(`${AWAY_PREFIX}munni_a`, '{not json');
    expect(readAway('munni_a')).toEqual({ since: 0, tries: 0, nextTryAt: 0 });
    localStorage.setItem(`${AWAY_PREFIX}munni_a`, JSON.stringify({ since: 'x', tries: -1, nextTryAt: null }));
    expect(readAway('munni_a')).toEqual({ since: 0, tries: 0, nextTryAt: 0 });
  });

  it('arriving keeps the history and ends the schedule; a failure after it starts as a plain "away" again', () => {
    const home = arrived({ since: 5, tries: 3, nextTryAt: 99, wiped: true }, NOW);
    expect(home).toEqual({ since: 5, tries: 3, nextTryAt: 0, movedAt: NOW });
    writeAway('munni_a', home);
    expect(readAway('munni_a')).toEqual(home);
    expect(afterFailure(home, NOW).movedAt).toBeUndefined();
  });

  it('an erased identity\'s mark survives every failed way back', () => {
    const erased = erasedAway(NOW);
    expect(erased).toEqual({ since: NOW, tries: 0, nextTryAt: 0, wiped: true });
    writeAway('munni_a', afterFailure(erased, NOW));
    expect(readAway('munni_a')).toEqual({ since: NOW, tries: 1, nextTryAt: NOW + HOUR, wiped: true });
  });

  it('a fresh start asks for the way back at the next start, and leaves a database that is home alone', () => {
    writeAway('munni_a', { since: 5, tries: 4, nextTryAt: NOW + 24 * HOUR });
    tryHomeAtNextStart('munni_a');
    expect(readAway('munni_a')).toEqual({ since: 5, tries: 4, nextTryAt: 0 });

    const home = { since: 5, tries: 0, nextTryAt: 0, movedAt: NOW };
    writeAway('munni_b', home);
    tryHomeAtNextStart('munni_b');
    expect(readAway('munni_b')).toEqual(home);
    tryHomeAtNextStart('munni_c');
    expect(readAway('munni_c')).toBeNull();
  });

  it('the old device-wide switch becomes one key per copy the fallback store holds, and is gone after', async () => {
    localStorage.setItem(LEGACY_FLAG_KEY, '0');
    writeAway('munni_known', { since: 7, tries: 2, nextTryAt: 11 });
    await adoptLegacyFlag(async () => ['munni_old', 'munni_known']);
    expect(readAway('munni_old')).toEqual({ since: 0, tries: 0, nextTryAt: 0 });
    expect(readAway('munni_known')).toEqual({ since: 7, tries: 2, nextTryAt: 11 });
    expect(localStorage.getItem(LEGACY_FLAG_KEY)).toBeNull();

    const names = vi.fn(async () => ['munni_later']);
    await adoptLegacyFlag(names);
    expect(names).not.toHaveBeenCalled();
    expect(readAway('munni_later')).toBeNull();
  });

  it('a switch whose copies could not be listed stays, so the next start does the step again', async () => {
    localStorage.setItem(LEGACY_FLAG_KEY, '0');
    await expect(adoptLegacyFlag(async () => Promise.reject(new Error('no list')))).rejects.toThrow('no list');
    expect(localStorage.getItem(LEGACY_FLAG_KEY)).toBe('0');
  });
});
