// the iOS app's associated domain is an environment's own host: the build writes it, the repository names none
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));

test('the tracked entitlements hold one placeholder domain, and the build writes the environment\'s host over it', () => {
  const entitlements = readFileSync(at('../../apps/native/ios/App/App/App.entitlements'), 'utf8');
  const claimed = [...entitlements.matchAll(/<string>applinks:([^<]+)<\/string>/g)].map((m) => m[1]);
  assert.deepEqual(claimed, ['local.munni.invalid'], 'PlistBuddy sets entry 0: it has to exist, and it names no real host');

  const yml = readFileSync(at('../../.github/workflows/native-ios.yml'), 'utf8');
  assert.match(yml, /Set :com\.apple\.developer\.associated-domains:0 applinks:\$HOST/);
  assert.match(yml, /Delete :com\.apple\.developer\.associated-domains/, 'a host without trusted https claims none');
});
