import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const yml = readFileSync(fileURLToPath(new URL('../../.github/workflows/release-images.yml', import.meta.url)), 'utf8').replaceAll('\r\n', '\n');
const head = yml.slice(0, yml.indexOf('\njobs:\n'));
const jobs = Object.fromEntries(
  yml
    .slice(yml.indexOf('\njobs:\n') + '\njobs:\n'.length)
    .split(/\n(?= {2}[a-z-]+:\n)/)
    .map((body) => [body.trim().split(':')[0], body]),
);

test('the job that restores and runs third-party packages holds no token that can push an image', () => {
  assert.match(head, /\npermissions:\n {2}contents: read\n$/, 'read-only unless a job says otherwise');
  assert.doesNotMatch(jobs['api-tests'], /permissions:|packages: write/);
  assert.doesNotMatch(jobs['api-tests'], /secrets\./, 'and it is handed no secret');
});

test('the server tests migrate on the Postgres the stacks run, on a server that lives as long as the job', () => {
  const render = readFileSync(fileURLToPath(new URL('../modules/render.mjs', import.meta.url)), 'utf8');
  const stacks = [...new Set([...render.matchAll(/image: (postgres:[\w.-]+)/g)].map((found) => found[1]))];
  assert.equal(stacks.length, 1, 'every stack runs one Postgres');
  assert.ok(jobs['api-tests'].includes(`\n    services:\n      postgres:\n        image: ${stacks[0]}\n`), stacks[0]);
  const password = /\n {10}POSTGRES_PASSWORD: (\S+)\n/.exec(jobs['api-tests'])?.[1];
  assert.ok(password, 'a password written in the job itself, not a secret');
  assert.ok(jobs['api-tests'].includes(`\n    env:\n      MUNNI_TEST_POSTGRES: Host=localhost;Username=postgres;Password=${password};Pooling=false\n`));
});

test('only the jobs that push to the registry may write to it, and no checkout leaves the token behind', () => {
  for (const name of ['images', 'manifest']) assert.match(jobs[name], /\n {4}permissions:\n {6}contents: read\n {6}packages: write\n/, name);
  const checkouts = yml.split('uses: actions/checkout@').slice(1);
  assert.ok(checkouts.length > 0);
  for (const step of checkouts) assert.match(step.split('\n      - ')[0], /persist-credentials: false/);
});
