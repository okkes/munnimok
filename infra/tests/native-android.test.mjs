import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const android = '../../apps/native/android';
const anchors = (xml) => [...xml.matchAll(/<certificates src="([^"]+)"/g)].map((m) => m[1]);

test('an Android build trusts the public authorities alone: the flavor carries no config of its own and no root', () => {
  assert.deepEqual(anchors(readFileSync(at(`${android}/app/src/main/res/xml/network_security_config.xml`), 'utf8')), ['system']);
  assert.ok(!existsSync(at(`${android}/app/src/app/res/xml/network_security_config.xml`)), 'a file here would replace the one above in every build');
  assert.ok(!existsSync(at(`${android}/app/src/app/res/raw/family_ca.pem`)), 'no root ships unless a family baked its own');
});

test('the config that also trusts a family\'s root and user CAs is copied in by the one step that bakes that root', () => {
  assert.deepEqual(anchors(readFileSync(at(`${android}/family-ca/network_security_config.xml`), 'utf8')), ['@raw/family_ca', 'system', 'user']);

  const yml = readFileSync(at('../../.github/workflows/native-android.yml'), 'utf8').replaceAll('\r\n', '\n');
  const steps = yml.split(/\n {6}- name: /);
  const touching = steps.filter((step) => /family-ca|family_ca\.pem/.test(step));
  assert.equal(touching.length, 1, 'one step handles the family root');
  const [bake] = touching;
  assert.match(bake, /\n {8}if: vars\.NATIVE_FAMILY_CA_PEM != ''\n/, 'only when the platform has a root to bake');
  assert.match(bake, /> app\/src\/app\/res\/raw\/family_ca\.pem\n/);
  assert.match(bake, /cp family-ca\/network_security_config\.xml app\/src\/app\/res\/xml\/network_security_config\.xml\n/);
});
