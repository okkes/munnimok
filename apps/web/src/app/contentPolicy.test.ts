import { describe, expect, it } from 'vitest';
import { nativeContentPolicy, policyOrigins, withContentPolicy } from './contentPolicy';

const BUILD = {
  apiUrl: 'https://api.munni.example/v1',
  logtoEndpoint: 'https://login.munni.example/',
  glitchtipDsn: 'https://0123456789abcdef@reports.munni.example/7',
  publicOrigin: 'https://app.munni.example',
};

const directive = (policy: string, name: string): string[] =>
  policy.split('; ').find((part) => part.startsWith(`${name} `))?.split(' ').slice(1) ?? [];

describe('the content policy a phone shell is built with', () => {
  it('names each server of the build once, by its origin alone', () => {
    expect(policyOrigins(BUILD)).toEqual([
      'https://api.munni.example',
      'https://login.munni.example',
      'https://reports.munni.example',
      'https://app.munni.example',
    ]);
    // one host behind several addresses, as on a small installation
    expect(policyOrigins({ apiUrl: 'https://munni.example/api', logtoEndpoint: 'https://munni.example/auth', publicOrigin: 'https://munni.example' })).toEqual(['https://munni.example']);
  });

  it('never carries the key of the crash-report address', () => {
    expect(nativeContentPolicy(BUILD)).not.toContain('0123456789abcdef');
  });

  it('leaves out an address the build does not have or cannot read, and anything that is no web address', () => {
    expect(policyOrigins({ apiUrl: 'https://api.munni.example', logtoEndpoint: '', glitchtipDsn: undefined, publicOrigin: 'not an address' })).toEqual(['https://api.munni.example']);
    expect(policyOrigins({ apiUrl: 'javascript:alert(1)', publicOrigin: 'file:///etc/hosts' })).toEqual([]);
  });

  it('keeps a plain-http server of a build made for a computer on the desk', () => {
    expect(policyOrigins({ apiUrl: 'http://10.0.2.2:8180' })).toEqual(['http://10.0.2.2:8180']);
  });

  it('takes script from the bundle only: no inline script, no eval, no other host', () => {
    const script = directive(nativeContentPolicy(BUILD), 'script-src');
    expect(script).toEqual(["'self'", 'capacitor://localhost', 'https://localhost']);
  });

  it('lets requests go to the shell itself and the servers of the build, and nowhere else', () => {
    expect(directive(nativeContentPolicy(BUILD), 'connect-src')).toEqual([
      "'self'",
      'capacitor://localhost',
      'https://localhost',
      'https://api.munni.example',
      'https://login.munni.example',
      'https://reports.munni.example',
      'https://app.munni.example',
      'data:',
      'blob:',
    ]);
    expect(nativeContentPolicy(BUILD)).not.toContain('*');
  });

  it('shows pictures from anywhere over https, and embeds nothing', () => {
    const policy = nativeContentPolicy(BUILD);
    expect(directive(policy, 'img-src')).toContain('https:');
    expect(directive(policy, 'object-src')).toEqual(["'none'"]);
    expect(directive(policy, 'base-uri')).toEqual(["'self'"]);
  });
});

describe('the page of a phone shell', () => {
  const page = '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8"/>\n  <title>munni</title>\n</head>\n<body>\n  <script src="/runtime-config.js"></script>\n</body>\n</html>';

  it('carries the policy right after the charset, before anything that loads', () => {
    const built = withContentPolicy(page, BUILD);
    const at = built.indexOf('http-equiv="Content-Security-Policy"');
    expect(at).toBeGreaterThan(built.indexOf('<meta charset="UTF-8"/>'));
    expect(at).toBeLessThan(built.indexOf('<title>'));
    expect(at).toBeLessThan(built.indexOf('<script'));
    expect(built).toContain(`content="${nativeContentPolicy(BUILD)}"`);
    // the policy is an attribute value: a double quote inside it would end it early
    expect(nativeContentPolicy(BUILD)).not.toContain('"');
  });

  it('refuses a page whose head it no longer knows, so a build never ships without its policy unnoticed', () => {
    expect(() => withContentPolicy('<html><head></head></html>', BUILD)).toThrow(/content policy/);
  });
});
