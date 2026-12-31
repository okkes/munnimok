import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BENCH, openEngine } from './engine.mjs';
import { changesOf, outcomeOf, runSet } from './score.mjs';
import { readSet } from './sets.mjs';

const HEADER = { set: 'Made up for a test', country: 'NL' };
const PAYMENT = { id: 'p1', merchant: 'ALBERT HEIJN 1411', description: 'Betaalautomaat', amountCents: -2345, expect: 'groceries', tags: ['nl', 'card'], origin: 'curated' };
const jsonl = (...records) => records.map((record) => JSON.stringify(record)).join('\n');

let engine;
let folder;
before(async () => {
  engine = await openEngine();
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'munni-bench-test-'));
});
after(async () => {
  await engine.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

const problemsOf = (...records) => readSet(jsonl(...records), engine.isSub).problems;

/** the command itself, on sets and a private folder of the test's own */
function run(name, { sets = [], own, args = [] } = {}) {
  const [publicFolder, privateFolder] = ['public', 'private'].map((kind) => path.join(folder, name, kind));
  for (const each of [publicFolder, privateFolder]) fs.mkdirSync(each, { recursive: true });
  sets.forEach((text, at) => fs.writeFileSync(path.join(publicFolder, `set-${at + 1}.jsonl`), text));
  if (own) fs.writeFileSync(path.join(privateFolder, 'secretfile.jsonl'), own);
  const out = path.join(folder, name, 'result.json');
  const env = { ...process.env, MUNNI_BENCH_PRIVATE: own ? privateFolder : '' };
  const done = spawnSync(process.execPath, [path.join(BENCH, 'run.mjs'), '--sets', publicFolder, '--out', out, ...args], { env, encoding: 'utf8' });
  return { ...done, out, written: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '' };
}

test('the four outcomes', () => {
  const row = { expect: 'groceryBread', accept: ['breakfast'] };
  const of = (given, asked = row) => outcomeOf(asked, given, engine.mainOf);
  assert.equal(of('groceryBread'), 'exact');
  assert.equal(of('breakfast'), 'exact');
  assert.equal(of('groceries'), 'main');
  assert.equal(of('sweets'), 'wrong');
  assert.equal(of('uncategorized'), 'open');
  assert.equal(of('uncategorized', { expect: 'uncategorized' }), 'exact');
  assert.equal(of('groceries', { expect: 'uncategorized' }), 'wrong');
});

test('a set with a fault is refused, and the line is named', () => {
  assert.deepEqual(problemsOf(HEADER, PAYMENT), []);
  assert.deepEqual(problemsOf(PAYMENT), ['line 1: the first line is no header ({"set": ...})']);
  assert.deepEqual(problemsOf(HEADER, PAYMENT, { ...PAYMENT, expect: 'nosuch' }), ['line 3: unknown category in "expect"', 'line 3: duplicate id']);
  assert.deepEqual(problemsOf(HEADER, { ...PAYMENT, expect: 'grocery' }), ['line 2: unknown category in "expect"']);
  assert.deepEqual(problemsOf(HEADER, { ...PAYMENT, accept: ['nosuch'] }), ['line 2: unknown category in "accept"']);
  assert.deepEqual(problemsOf(HEADER, { ...PAYMENT, merchant: undefined }), ['line 2: missing field "merchant"']);
  assert.deepEqual(problemsOf(HEADER, { ...PAYMENT, tags: [] }), ['line 2: missing field "tags"']);
  assert.deepEqual(problemsOf(HEADER, { ...PAYMENT, role: 'history' }), ['line 2: an earlier payment needs a "date"']);
  for (const number of ['NL00TEST0000000001', 'NL00 TEST 0000 0000 01', '1234567890']) {
    assert.deepEqual(problemsOf(HEADER, { ...PAYMENT, description: `naar ${number}` }), ['line 2: something that looks like an account number']);
  }
  assert.deepEqual(problemsOf(HEADER, { ...PAYMENT, description: 'someone@example.org' }), ['line 2: something that looks like an e-mail address']);
  assert.deepEqual(readSet(`${jsonl(HEADER)}\n{oops`, engine.isSub).problems, ['line 2: not a JSON object']);
});

test('the sets of the repository are whole', () => {
  for (const name of fs.readdirSync(path.join(BENCH, 'sets'))) {
    assert.deepEqual(readSet(fs.readFileSync(path.join(BENCH, 'sets', name), 'utf8'), engine.isSub).problems, [], name);
  }
});

test('warm: earlier payments are known, those of the asked merchant are not', () => {
  const asked = { ...PAYMENT, merchant: 'Zorbelix 12', expect: 'gift' };
  const history = { ...asked, id: 'h1', role: 'history', date: '2026-01-02' };
  const other = { ...history, id: 'h2', merchant: 'Quandor', expect: 'book' };
  const remembered = [];
  const watched = { ...engine, answer: (row, memory) => (remembered.push([...memory.keys()]), engine.answer(row, memory)) };
  const set = { name: 's', header: HEADER, rows: [history, other, asked] };
  assert.equal(runSet(watched, set, 'warm').answers[0].given, 'uncategorized');
  assert.equal(runSet(watched, set, 'cold').total.payments, 1);
  assert.deepEqual(remembered, [['quandor'], []]);
});

test('the command prints and writes the same for the same input, and compares with an older result', () => {
  const sets = [jsonl(HEADER, PAYMENT, { ...PAYMENT, id: 'p2', merchant: 'Zorbelix' })];
  const first = run('same-1', { sets });
  const second = run('same-2', { sets, args: ['--compare', first.out] });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.written, first.written);
  assert.ok(second.stdout.startsWith(first.stdout.trimEnd()));
  assert.match(second.stdout, /exact +1 → 1 \(\+0\)/);
  const changed = JSON.parse(first.written);
  changed.results[0].answers[1].given = 'gift';
  assert.match(changesOf(JSON.parse(first.written), changed), /p2: uncategorized \(open\) → gift/);
});

test('a refused set stops the run and nothing is written', () => {
  const { status, stderr, written } = run('refused', { sets: [jsonl(HEADER, { ...PAYMENT, expect: 'nosuch' })] });
  assert.equal(status, 1);
  assert.match(stderr, /set-1 is refused:\n {2}line 2: unknown category/);
  assert.equal(written, '');
});

test('of a private set only totals are printed and written', () => {
  const header = { set: 'Hiddenabout' };
  const rows = [
    { ...PAYMENT, id: 'hiddenid1', merchant: 'Hiddenshop Jumbo', description: 'Hiddentext', expect: 'book', tags: ['hiddentag'] },
    { ...PAYMENT, id: 'hiddenid2', merchant: 'Hiddenother', description: 'Hiddentext', expect: 'gift', tags: ['hiddentag'] },
  ];
  const first = run('private', { own: jsonl(header, ...rows) });
  const again = run('private', { own: jsonl(header, ...rows), args: ['--compare', first.out] });
  for (const { status, stdout, stderr, written } of [first, again]) {
    assert.equal(status, 0, stderr);
    assert.doesNotMatch(stdout + stderr + written, /hidden|jumbo|secretfile|groceries|book|gift|mistake/i);
    const total = { payments: 2, exact: 0, main: 0, wrong: 1, open: 1, filled: 1 };
    assert.deepEqual(JSON.parse(written), { results: ['cold', 'warm'].map((mode) => ({ set: 'private-1', mode, private: true, total })) });
  }
});

test('a refused private set tells the line and the rule, never what stands there', () => {
  const { status, stdout, stderr, written } = run('private-refused', { own: jsonl(HEADER, { ...PAYMENT, merchant: 'Hiddenshop', description: 'NL00TEST0000000001', expect: 'hiddencat' }) });
  assert.equal(status, 1);
  assert.match(stderr, /private-1 is refused:\n {2}line 2: unknown category in "expect"\n {2}line 2: something that looks like an account number/);
  assert.doesNotMatch(stdout + stderr + written, /hidden|TEST0000/i);
});

test('a private folder inside the repository is refused', () => {
  const env = { ...process.env, MUNNI_BENCH_PRIVATE: path.join(BENCH, 'sets') };
  const { status, stderr } = spawnSync(process.execPath, [path.join(BENCH, 'run.mjs'), '--out', path.join(folder, 'never.json')], { env, encoding: 'utf8' });
  assert.equal(status, 1);
  assert.match(stderr, /inside the repository/);
});
