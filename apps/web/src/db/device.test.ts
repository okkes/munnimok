// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeKeep } from '@/lib/platform';
import { forgetDeviceId, getClock, getDeviceId, settleDeviceId } from './device';

/** a phone's keychain: it outlives the app's own storage */
function keychain(held: string | null = null, opts: { deaf?: boolean } = {}) {
  const state = { held, writes: 0 };
  const keep: NativeKeep = {
    read: () => Promise.resolve(state.held),
    write: (_key, value) => {
      if (opts.deaf) return Promise.resolve(false);
      state.held = value;
      state.writes += 1;
      return Promise.resolve(true);
    },
  };
  return { keep, state };
}

describe('device identity', () => {
  beforeEach(() => localStorage.clear());

  it('generates a compact id once and keeps it stable', () => {
    const first = getDeviceId();
    expect(first).toMatch(/^[0-9a-f]{12}$/);
    expect(getDeviceId()).toBe(first);
    expect(localStorage.getItem('munni_device_id')).toBe(first);
  });

  it('respects a pre-existing id', () => {
    localStorage.setItem('munni_device_id', 'fixeddevice1');
    expect(getDeviceId()).toBe('fixeddevice1');
  });

  it('#685: a forgotten id is replaced by a new one, and the clock stamps with it from then on', () => {
    const before = getDeviceId();
    const stampedBefore = getClock().now();
    expect(stampedBefore.endsWith(before)).toBe(true);
    forgetDeviceId();
    const after = getDeviceId();
    expect(after).not.toBe(before);
    expect(after).toMatch(/^[0-9a-f]{12}$/);
    expect(getClock().now().endsWith(after)).toBe(true);
  });

  it('the clock keeps stamping and observing when storage refuses to keep its state', () => {
    const clock = getClock();
    const first = clock.now();
    const refuse = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      const second = clock.now();
      expect(second > first).toBe(true);
      expect(() => clock.observe(second)).not.toThrow();
    } finally {
      refuse.mockRestore();
    }
  });
});

describe('#685: the phone app is the same device after it was deleted and installed again', () => {
  beforeEach(() => localStorage.clear());

  it('outside the phone app nothing is asked and no id is made early', async () => {
    expect(await settleDeviceId(null)).toBe('none');
    expect(localStorage.getItem('munni_device_id')).toBeNull();
  });

  it('a first start keeps its new id in the keychain; later starts leave it alone', async () => {
    const phone = keychain();
    expect(await settleDeviceId(phone.keep)).toBe('kept');
    expect(phone.state.held).toBe(getDeviceId());
    expect(await settleDeviceId(phone.keep)).toBe('same');
    expect(phone.state.writes).toBe(1);
  });

  it('an app installed again takes its id back, so the server sees the device it knew', async () => {
    const phone = keychain('a1b2c3d4e5f6');
    expect(await settleDeviceId(phone.keep)).toBe('restored');
    expect(getDeviceId()).toBe('a1b2c3d4e5f6');
    expect(phone.state.writes).toBe(0);
  });

  it('the id in the app’s storage wins over the keychain, and one made while the keychain was asked stays', async () => {
    localStorage.setItem('munni_device_id', 'storedid0001');
    const phone = keychain('a1b2c3d4e5f6');
    expect(await settleDeviceId(phone.keep)).toBe('kept');
    expect(getDeviceId()).toBe('storedid0001');
    expect(phone.state.held).toBe('storedid0001');

    localStorage.clear();
    let made = '';
    const slow: NativeKeep = {
      read: () => {
        made = getDeviceId();
        return Promise.resolve('a1b2c3d4e5f6');
      },
      write: phone.keep.write,
    };
    await settleDeviceId(slow);
    expect(getDeviceId()).toBe(made);
    expect(phone.state.held).toBe(made);
  });

  it('what the keychain holds is taken only when it reads like an id, and a keychain that fails never stops the start', async () => {
    expect(await settleDeviceId(keychain('no').keep)).toBe('kept');
    expect(getDeviceId()).toMatch(/^[0-9a-f]{12}$/);

    const broken: NativeKeep = { read: () => Promise.reject(new Error('locked')), write: () => Promise.reject(new Error('locked')) };
    expect(await settleDeviceId(broken)).toBe('none');
    const deaf = keychain(null, { deaf: true });
    expect(await settleDeviceId(deaf.keep)).toBe('kept');
  });

  it('a disconnected phone never gets the refused id back: its successor is in the keychain at once', async () => {
    const phone = keychain();
    await settleDeviceId(phone.keep);
    const refused = getDeviceId();
    forgetDeviceId(phone.keep);
    const next = getDeviceId();
    expect(next).not.toBe(refused);
    expect(phone.state.held).toBe(next);
    // the keychain write did not land (the app was closed too soon): the id in storage still wins at the next start
    phone.state.held = refused;
    expect(await settleDeviceId(phone.keep)).toBe('kept');
    expect(getDeviceId()).toBe(next);
    expect(phone.state.held).toBe(next);
  });
});
