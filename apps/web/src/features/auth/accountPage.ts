import { config } from '@/app/config';
import type { Lang } from '@/i18n';
import { isNativeApp } from '@/lib/platform';
import { nativeNavigate } from './nativeAuth';

// the sign-in service ships no Dutch; it falls back to English on its own
const SIGN_IN_LOCALE: Record<Lang, string> = { en: 'en', nl: 'nl', tr: 'tr-TR' };

/** the sign-in service's own account page, at its second-step settings */
export function accountSecurityUrl(lang: Lang, returnTo?: string): string {
  const url = new URL('/account/security', config.logto.endpoint);
  url.searchParams.set('ui_locales', SIGN_IN_LOCALE[lang]);
  if (returnTo) url.searchParams.set('redirect', returnTo);
  return url.toString();
}

// the page signs in with the sign-in service's own cookie, so it opens where sign-in opens: the phone's auth session
// (closed by the person when done) or this tab, which the page sends back to the global settings afterwards
export async function openAccountSecurity(lang: Lang, go: (url: string) => void = (url) => globalThis.location.assign(url)): Promise<void> {
  if (isNativeApp()) {
    await nativeNavigate(accountSecurityUrl(lang));
    return;
  }
  const back = new URL(globalThis.location.href);
  back.hash = '#/settings/global';
  go(accountSecurityUrl(lang, back.toString()));
}
