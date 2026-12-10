// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSecurityUrl, openAccountSecurity } from './accountPage';

vi.mock('@/app/config', () => ({ config: { logto: { endpoint: 'https://signin.example.test' }, nativeScheme: 'munni-test' } }));

interface Stub {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: Record<string, unknown>;
}
const setCapacitor = (stub: Stub | undefined) => {
  (globalThis as { Capacitor?: Stub }).Capacitor = stub;
};

afterEach(() => setCapacitor(undefined));

describe('the two-step verification row opens the sign-in service’s own account page', () => {
  it('in the person’s language: Turkish by its regional tag, Dutch asked for even though the service falls back to English', () => {
    expect(accountSecurityUrl('tr')).toBe('https://signin.example.test/account/security?ui_locales=tr-TR');
    expect(new URL(accountSecurityUrl('nl')).searchParams.get('ui_locales')).toBe('nl');
  });

  it('in the browser it leaves this tab and is sent back to the global settings afterwards', async () => {
    const go = vi.fn();
    await openAccountSecurity('en', go);
    const target = new URL(go.mock.calls[0][0] as string);
    expect(target.origin + target.pathname).toBe('https://signin.example.test/account/security');
    expect(target.searchParams.get('ui_locales')).toBe('en');
    const back = new URL(target.searchParams.get('redirect') ?? '');
    expect(back.origin).toBe(globalThis.location.origin);
    expect(back.hash).toBe('#/settings/global');
  });

  it('on a phone it opens where sign-in opens — the auth session the person closes when done — and asks no way back', async () => {
    const start = vi.fn(async () => ({ url: null, cancelled: true }));
    setCapacitor({ isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { AuthSession: { start } } });
    const go = vi.fn();
    await openAccountSecurity('nl', go);
    expect(start).toHaveBeenCalledWith({ url: 'https://signin.example.test/account/security?ui_locales=nl', callbackScheme: 'munni-test' });
    expect(go).not.toHaveBeenCalled();
  });

  it('on Android it is a Custom Tab', async () => {
    const open = vi.fn(async () => {});
    setCapacitor({ isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { Browser: { open } } });
    await openAccountSecurity('en', vi.fn());
    expect(open).toHaveBeenCalledWith({ url: 'https://signin.example.test/account/security?ui_locales=en' });
  });
});
