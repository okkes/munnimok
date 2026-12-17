// what the iOS shell's own files have to say for Apple and for iOS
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

test('#770: the app declares its scene, which iOS 27 asks of a build made with its SDK, and no build goes to Apple before it was started', () => {
  const plist = readFileSync(at('../../apps/native/ios/App/App/Info.plist'), 'utf8');
  const named = /<key>UISceneDelegateClassName<\/key>\s*<string>\$\(PRODUCT_MODULE_NAME\)\.(\w+)<\/string>/.exec(plist)?.[1];
  assert.ok(named, 'without a scene in UIApplicationSceneManifest iOS 27 ends the app at its start');
  const source = readFileSync(at(`../../apps/native/ios/App/App/${named}.swift`), 'utf8');
  assert.match(source, new RegExp(`class ${named}: UIResponder, UIWindowSceneDelegate`));
  const project = readFileSync(at('../../apps/native/ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
  assert.ok(project.includes(`${named}.swift in Sources`), 'a class that is not compiled is a scene without its delegate');

  const yml = readFileSync(at('../../.github/workflows/native-ios.yml'), 'utf8');
  const started = yml.indexOf('.github/scripts/ios-starts.sh');
  assert.ok(started > 0 && started < yml.indexOf('- name: Archive '), 'the start check runs before the archive');
});

test('the Xcode a build is made with is a released one: no beta and no release candidate while the image holds another', () => {
  const yml = readFileSync(at('../../.github/workflows/native-ios.yml'), 'utf8');
  const skipped = new RegExp(/echo "\$INSTALLED" \| grep -viE '([^']+)' \| sort -V \| tail -1/.exec(yml)[1], 'i');
  const image = ['Xcode_27.1.app', 'Xcode_27.2.app', 'Xcode_27.3_Release_Candidate.app', 'Xcode_27.4_beta_2.app'];
  assert.deepEqual(image.filter((name) => !skipped.test(name)), ['Xcode_27.1.app', 'Xcode_27.2.app']);
});
