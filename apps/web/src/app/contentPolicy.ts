// A phone shell serves the bundle itself, so no web server sends it a content policy: its build writes one into the
// page. Read by vite.config.ts at build time, so nothing here may touch import.meta.env or the DOM.

/** the addresses a build bakes in (the VITE_* values of the native pipelines) */
export interface PolicyAddresses {
  apiUrl?: string;
  logtoEndpoint?: string;
  glitchtipDsn?: string;
  publicOrigin?: string;
}

// what the shell itself answers from: capacitor://localhost on iOS, https://localhost on Android. Named beside 'self'
// because a webview is not held to matching 'self' against a scheme of its own
const SHELL = "'self' capacitor://localhost https://localhost";

function originOf(address: string | undefined): string | null {
  if (!address) return null;
  try {
    const url = new URL(address);
    // .origin leaves out the key a crash-report address carries before its host
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** every server the app talks to, once each, in the order given */
export function policyOrigins(addresses: PolicyAddresses): string[] {
  const found = [addresses.apiUrl, addresses.logtoEndpoint, addresses.glitchtipDsn, addresses.publicOrigin].map(originOf);
  return [...new Set(found.filter((origin): origin is string => origin !== null))];
}

/** script only from the bundle, and requests only to the servers this build names */
export function nativeContentPolicy(addresses: PolicyAddresses): string {
  return [
    `default-src ${SHELL}`,
    `script-src ${SHELL}`,
    // React writes inline styles
    `style-src ${SHELL} 'unsafe-inline'`,
    // logos and receipt pictures come from anywhere over https; a picture cannot run script
    `img-src ${SHELL} data: blob: https:`,
    `font-src ${SHELL} data:`,
    `connect-src ${[SHELL, ...policyOrigins(addresses), 'data:', 'blob:'].join(' ')}`,
    `worker-src ${SHELL} blob:`,
    `frame-src ${SHELL} data: blob:`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

const CHARSET = '<meta charset="UTF-8"/>';

/**
 * The page with its policy as the first thing after the charset: a policy in a page only holds for what comes after
 * it. The Android shell writes its bridge script right behind <head>, so that one still runs.
 */
export function withContentPolicy(html: string, addresses: PolicyAddresses): string {
  if (!html.includes(CHARSET)) throw new Error('index.html no longer starts its head with the charset: the content policy has no place to go');
  const policy = nativeContentPolicy(addresses);
  return html.replace(CHARSET, `${CHARSET}\n  <meta http-equiv="Content-Security-Policy" content="${policy}"/>`);
}
