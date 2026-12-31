import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BUILD, ROOT, openApp } from './app.mjs';
import { holdsAccountNumber } from './check.mjs';
import { buildPack } from './pack.mjs';
import { creditsOf, reportOf } from './report.mjs';
import { knowledgeOf, listed, shop, sourceFolder, term, writeKnowledge } from './testKnowledge.mjs';

let app;
before(async () => {
  app = await openApp();
});
after(() => app.close());

const NL = 'merchants/nl.jsonl';
const TYPES = [{ type: 'shop=bakery', cat: 'breakfast', origin: 'curated' }, { type: 'shop=supermarket', cat: 'groceries', origin: 'curated' }];
const problemsOf = (files) => knowledgeOf(files, app).problems;
const only = (problems) => {
  assert.equal(problems.length, 1, problems.join('\n'));
  return problems[0];
};
const merchantProblem = (entry) => only(problemsOf({ [NL]: [entry] }));
const built = (files) => {
  const knowledge = knowledgeOf(files, app);
  assert.deepEqual(knowledge.problems, []);
  return { knowledge, ...buildPack(knowledge, app) };
};
const answersOf = ({ settled }) => Object.fromEntries(settled.map(({ key, answer }) => [key, answer && `${answer.cat}${answer.mixed ? '+' : ''}`]));

test('a right entry of every kind passes', () => {
  const ai = { origin: 'ai', by: 'some-model', on: '2026-12-31' };
  assert.deepEqual(
    problemsOf({
      [NL]: [shop('Bakfiets Bazaar', 'shoppingOther', { mixed: true, aliases: ['BB'], alt: ['bikes'], kind: 'bicycle shop', note: 'made up' }), shop('Loonbureau Noord', 'salary', { dir: 'in', ...ai })],
      'terms/nl.jsonl': [term('bakkerij', 'suffix', 'breakfast'), term('tandarts', 'part', 'dental', ai)],
      'types/osm.jsonl': [...TYPES, { type: 'amenity=atm', cat: null, origin: 'curated', note: 'cash is not a purchase' }],
      'processors.jsonl': [{ name: 'Mollie', prefixes: ['MOLLIE*'], shows: 'after', origin: 'curated' }],
      ...sourceFolder([listed('Supermarkt Zuid', 'shop=supermarket')]),
    }),
    [],
  );
});

test('a refusal names the file, the line, the field and what is allowed', () => {
  assert.equal(
    only(problemsOf({ [NL]: [shop('Aardappelhuis'), shop('Zuivelhuis', 'pet')] })),
    'knowledge/merchants/nl.jsonl:2: field "cat" "pet" is a main category and cannot be chosen; its subcategories: "petFood", "petSupply", "petInsurance", "petOther"',
  );
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceryX')), /nl\.jsonl:1: field "cat" "groceryX" is no category of munni; near it: "groceryAlcohol"/);
});

test('required fields and their shape', () => {
  for (const [field, more] of [['name', { name: undefined }], ['regions', { regions: ['nl'] }], ['regions', { regions: ['*', 'NL'] }], ['mixed', { mixed: undefined }], ['dir', { dir: 'both' }], ['aliases', { aliases: 'BB' }], ['alt', { alt: ['nosuch'] }], ['origin', { origin: 'guess' }]]) {
    assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', more)), new RegExp(`:1: field "${field}" `));
  }
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', { alais: ['Z'] })), /field "alais" is not known here; allowed: name, aliases/);
  assert.match(only(problemsOf({ [NL]: '{"name":\n' })), /nl\.jsonl:1: the line is not JSON/);
});

test('mixed only goes with an Other, and a category with the direction the money goes', () => {
  assert.match(merchantProblem(shop('Zuivelhuis', 'clothing', { mixed: true })), /"mixed" is true, which only goes with an Other: "cat" would be "shoppingOther"/);
  assert.match(merchantProblem(shop('Zuivelhuis', 'salary')), /"salary" is for money coming in/);
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', { dir: 'in' })), /"groceries" is for money going out/);
  assert.match(merchantProblem(shop('Zuivelhuis', 'uncategorized')), /says nothing/);
});

test('an entry says where it comes from', () => {
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', { origin: 'ai', on: '2026-12-31' })), /field "by" is missing/);
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', { origin: 'ai', by: 'some-model', on: '2026-02-31' })), /field "on" is missing or no date/);
  assert.match(only(problemsOf({ 'types/osm.jsonl': TYPES, ...sourceFolder([listed('Zuivelhuis', 'shop=supermarket', { refs: undefined })]) })), /entries\.jsonl:1: field "refs" is missing/);
  assert.match(only(problemsOf({ 'types/osm.jsonl': TYPES, ...sourceFolder([{ ...listed('Zuivelhuis'), type: undefined }]) })), /field "type" is missing/);
  assert.match(only(problemsOf({ 'types/osm.jsonl': [{ type: 'amenity=atm', cat: null, origin: 'curated' }] })), /field "note" is missing/);
});

test('a file is sorted and names nothing twice', () => {
  const lines = (...names) => names.map((name) => `${JSON.stringify(shop(name))}\n`).join('');
  assert.match(only(problemsOf({ [NL]: lines('Zuivelhuis', 'Aardappelhuis') })), /nl\.jsonl:2: field "name": "Aardappelhuis" has to stand before "Zuivelhuis"/);
  assert.match(only(problemsOf({ [NL]: lines('CAFE NOORD', 'Café Noord') })), /stands on line 1 already/);
  assert.deepEqual(problemsOf({ 'types/osm.jsonl': TYPES, ...sourceFolder([listed('Zuivelhuis', 'shop=bakery'), listed('Zuivelhuis', 'shop=supermarket')]) }), []);
});

test('a term is written as it is looked up', () => {
  const of = (...args) => only(problemsOf({ 'terms/nl.jsonl': [term(...args)] }));
  assert.match(of('kapper', 'middle', 'haircut'), /field "match" has to be one of "word", "prefix", "suffix", "part"/);
  assert.match(of('tapas', 'part', 'restaurants'), /field "match" is "part", which needs a term of six letters or more; "tapas" has 5/);
  assert.match(of('sushi bar', 'suffix', 'restaurants'), /a term of several words can only be "word"/);
  assert.match(of('24 uur', 'word', 'restaurants'), /field "term" has to be lower case and read as the app's normalizer leaves it/);
  assert.match(of('bakkerij', 'word', 'consumption'), /is a main category/);
  assert.deepEqual(problemsOf({ 'terms/tr.jsonl': [term('kuaför', 'word', 'haircut')] }), []);
});

test('nothing that looks like an account number or an e-mail address, in any field', () => {
  // made up, with the shapes of several countries
  for (const text of ['NL00 TEST 0123 4567 89', 'nl00test0123456789', 'DE00 1234 5678 9012 3456 78', 'BE00 0000 0000 0000', '12.34.56.789', 'TR000000000000000000000000']) {
    assert.ok(holdsAccountNumber(`iets ${text} iets`), text);
  }
  for (const text of ['ALBERT HEIJN 1411 AMSTERDAM', 'AH12 deze keer weer eens niet', '31-12-2026 12:31']) assert.ok(!holdsAccountNumber(text), text);
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', { descriptors: ['ZUIVELHUIS NL00TEST0123456789'] })), /field "descriptors" holds something that looks like an account number/);
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', { note: 'ask info@example.org' })), /field "note" holds something that looks like an e-mail address/);
});

test('a private person is stopped, a business with a person\'s name is not', () => {
  for (const name of ['Jan Verzonnen', 'Fatma Uydurma', 'J.P. Verzonnen', 'Mevr. Verzonnen', 'Verzonnen, Jan', 'Verzonnen / Jan', 'Jan van den Verzinsel', 'Şerife-Ayşe'.slice(7)]) {
    assert.match(merchantProblem(shop(name)), /field "name" ".+" looks like a private person: .+"namesake":true/, name);
  }
  assert.match(merchantProblem(shop('Zuivelhuis', 'groceries', { aliases: ['Jan Verzonnen'] })), /field "aliases"/);
  for (const name of ['Bakkerij Jan Verzonnen', 'Jan Verzonnen Fietsen', 'Jan & Zonen', 'Studio 12']) assert.deepEqual(problemsOf({ [NL]: [shop(name)] }), [], name);
  assert.deepEqual(problemsOf({ [NL]: [shop('Albert Heijn', 'groceries', { namesake: true }), shop('Jan Linders', 'groceries', { namesake: true })] }), []);
});

test('a name a public record vouches for needs no word of its own', () => {
  const vouched = listed('Dirk van den Broek', 'shop=supermarket', { refs: ['fix:1', 'wikidata:Q1'] });
  const files = { 'types/osm.jsonl': TYPES, ...sourceFolder([vouched]) };
  assert.deepEqual(problemsOf({ ...files, [NL]: [shop('Dirk van den Broek')] }), []);
  assert.match(only(problemsOf({ ...files, [NL]: [shop('Dirk van den Verzinsel')] })), /looks like a private person/);
});

test('a processor is no merchant, and a prefix belongs to one of them', () => {
  const pay = (name, ...prefixes) => ({ name, prefixes, shows: 'after', origin: 'curated' });
  assert.match(only(problemsOf({ [NL]: [shop('Mollie', 'fee')], 'processors.jsonl': [pay('Mollie', 'MOLLIE*')] })), /is a payment processor/);
  assert.match(only(problemsOf({ 'processors.jsonl': [pay('Eén', 'EEN *'), pay('Twee', 'een*')] })), /stands under "Eén" and under "Twee"/);
});

test('a source brings its facts, its notice and its types', () => {
  assert.match(only(problemsOf({ 'types/osm.jsonl': TYPES, ...sourceFolder([], { licence: '' }) })), /source\.json: field "licence" is missing/);
  assert.match(only(problemsOf(sourceFolder([]))), /there is no knowledge\/types\/osm\.jsonl/);
  assert.match(only(problemsOf({ 'types/osm.jsonl': TYPES, ...sourceFolder([], { notice: 'LICENSE' }) })), /there is no file "LICENSE"/);
});

test('keys are the app\'s, over folded letters', () => {
  const { pack, settled } = built({ [NL]: [shop('Şok Verzinsel', 'groceries', { aliases: ['Müller Verzinsel B.V.'], descriptors: ['VERZINSEL ONLINE 1234 ZAANDAM', 'SUMUP *VERZINSEL'] })] });
  assert.deepEqual(settled.map(({ key }) => key), ['mueller verzinsel', 'muller verzinsel', 'sok verzinsel', 'verzinsel', 'verzinsel online']);
  assert.equal(pack.merchants.out.split('\n').length, 6);
});

test('a name whose number the normalizer drops gets no key and is reported', () => {
  const { settled, leftKeys } = built({ [NL]: [shop('A101'), shop('Studio 100', 'activities', { descriptors: ['STUDIO 100 ZAANDAM', 'STUDIO HONDERD KASSA 12'] })] });
  assert.deepEqual(settled.map(({ key }) => key), ['studio honderd kassa']);
  assert.deepEqual(leftKeys.map(({ text, key }) => [text, key]), [['A101', 'a'], ['Studio 100', 'studio'], ['STUDIO 100 ZAANDAM', 'studio']]);
});

test('a key that is a given name and nothing else is kept only from an entry a person wrote', () => {
  const ai = { origin: 'ai', by: 'some-model', on: '2026-12-31' };
  const result = built({ [NL]: [shop('Otto', 'shoppingOther', { namesake: true, aliases: ['Otto Versandhuis'], ...ai }), shop('Emma', 'homeGoods', { namesake: true })] });
  assert.deepEqual(result.settled.map(({ key }) => key), ['emma', 'otto versandhuis']);
  assert.deepEqual(result.leftKeys.map(({ text, why }) => [text, why]), [['Otto', 'the key is a given name and nothing else']]);
});

test('entries on one key: the best origin, else the main\'s Other, else nothing', () => {
  const ai = { origin: 'ai', by: 'some-model', on: '2026-12-31' };
  const files = {
    [NL]: [shop('Beter Weten', 'clothing', ai), shop('Eigen Oordeel', 'dental'), shop('Eens Zijn', 'groceries', ai)],
    'merchants/nl-more.jsonl': [shop('Eigen Oordeel', 'gym', ai), shop('Zelfde Hoofd', 'clothing'), shop('Ander Hoofd', 'clothing')],
    'merchants/be.jsonl': [shop('Zelfde Hoofd', 'electronics'), shop('Ander Hoofd', 'gym')],
    'types/osm.jsonl': TYPES,
    ...sourceFolder([listed('Beter Weten', 'shop=bakery'), listed('Eens Zijn', 'shop=supermarket')]),
  };
  const result = built(files);
  assert.deepEqual(answersOf(result), { 'ander hoofd': null, 'beter weten': 'breakfast', 'eens zijn': 'groceries', 'eigen oordeel': 'dental', 'zelfde hoofd': 'shoppingOther+' });
  const report = reportOf(result, result.knowledge);
  assert.match(report, /\| ander hoofd \| .*gym.*clothing.* \| dropped \|/);
  assert.match(report, /\| zelfde hoofd \| .* \| widened to shoppingOther \|/);
  assert.match(report, /name: 2\. The source agrees with 1 and contradicts 1\./);
});

test('a key that is one entry\'s name and another\'s alias follows the name', () => {
  const result = built({ [NL]: [shop('Kruidenhuis', 'toiletry'), shop('Kruidenhuis Tuin', 'houseGarden', { aliases: ['Kruidenhuis'] }), shop('Kruidenhuis Reizen', 'flight', { descriptors: ['KRUIDENHUIS 1234 ZAANDAM'] })] });
  assert.equal(answersOf(result).kruidenhuis, 'toiletry');
  assert.match(reportOf(result, result.knowledge), /\| kruidenhuis \| .* \| whose name it is: toiletry \|/);
});

test('where the better origin disagrees with itself, a lesser origin that sides with one of them decides', () => {
  const ai = { origin: 'ai', by: 'some-model', on: '2026-12-31' };
  const sourced = sourceFolder([listed('Twee Kanten', 'shop=bakery'), listed('Twee Kanten', 'shop=supermarket', { refs: ['fix:2'] }), listed('Geen Kant', 'shop=bakery'), listed('Geen Kant', 'shop=supermarket', { refs: ['fix:2'] })]);
  const result = built({ [NL]: [shop('Twee Kanten', 'groceries', ai), shop('Geen Kant', 'gym', ai)], 'types/osm.jsonl': TYPES, ...sourced });
  assert.deepEqual(answersOf(result), { 'geen kant': null, 'twee kanten': 'groceries' });
  assert.match(reportOf(result, result.knowledge), /\| twee kanten \| .* \| a lesser origin sides with groceries \|/);
});

test('a translation a model wrote is believed less than a model\'s entry about that business, and is never called a source\'s', () => {
  const ai = { origin: 'ai', by: 'some-model', on: '2026-12-31' };
  const types = [{ type: 'shop=bakery', cat: 'breakfast', ...ai }, { type: 'shop=supermarket', cat: 'groceries', origin: 'curated' }];
  const sourced = sourceFolder([listed('Door Model', 'shop=bakery'), listed('Alleen Bron', 'shop=bakery'), listed('Nagekeken', 'shop=supermarket')]);
  const result = built({ [NL]: [shop('Door Model', 'coffee', ai), shop('Nagekeken', 'gym', ai)], 'types/osm.jsonl': types, ...sourced });
  assert.deepEqual(answersOf(result), { 'alleen bron': 'breakfast', 'door model': 'coffee', nagekeken: 'groceries' });
  assert.deepEqual(Object.fromEntries(result.settled.map(({ key, answer }) => [key, answer.origin])), { 'alleen bron': 'ai', 'door model': 'ai', nagekeken: 'source' });
  assert.match(reportOf(result, result.knowledge), /translated by a row a model wrote \| 1 \|/);
});

test('a source entry takes its category from the types, and a type nobody translated is counted', () => {
  const result = built({
    'types/osm.jsonl': [...TYPES, { type: 'amenity=atm', cat: null, origin: 'curated', note: 'cash' }],
    ...sourceFolder([listed('Bakkerij Noord', 'shop=bakery'), listed('Geldhuis', 'amenity=atm'), listed('Raadsel', 'shop=riddle')], { unreliable: ['shop=bakery'] }),
  });
  assert.deepEqual(answersOf(result), { 'bakkerij noord': 'breakfast' });
  assert.deepEqual(result.pack.answers, [['breakfast', 'consumptionOther', 0, 'source', 1]]);
  assert.match(reportOf(result, result.knowledge), /\| osm: shop=riddle \| 1 \|/);
  assert.match(creditsOf(result.knowledge), /## Made up[\s\S]+Licence: CC0-1\.0[\s\S]+Copyright nobody/);
});

test('the version of the tree follows its ids and their mains, not their order or names', () => {
  const tree = [{ id: 'a' }, { id: 'b', parentId: 'a' }];
  assert.equal(app.treeVersion(tree), app.treeVersion([{ id: 'b', parentId: 'a', nameKey: 'other' }, { id: 'a' }]));
  assert.notEqual(app.treeVersion(tree), app.treeVersion([{ id: 'a' }, { id: 'b' }]));
});

const command = (...args) => spawnSync(process.execPath, [path.join(BUILD, 'build.mjs'), ...args], { encoding: 'utf8' });

test('the command: refuses, sorts, builds the same bytes twice, and notices a stale report', () => {
  const folder = writeKnowledge({ [NL]: `${JSON.stringify(shop('Zuivelhuis'))}\r\n${JSON.stringify(shop('Aardappelhuis'))}\r\n` }, app);
  const out = path.join(folder, 'out');
  const run = (...more) => command('--knowledge', folder, '--out', out, ...more);
  const refused = run();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /1 to repair; nothing was built/);
  assert.equal(command('--sort', path.join(folder, NL)).status, 0);
  assert.equal(run().status, 0);
  const first = fs.readFileSync(path.join(out, 'pack.json'), 'utf8');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(out, 'pack.json'), 'utf8'), first);
  assert.equal(run('--check').status, 0);
  fs.appendFileSync(path.join(folder, 'REPORT.md'), 'more');
  assert.match(run('--check').stderr, /REPORT\.md no longer match/);
  fs.rmSync(folder, { recursive: true, force: true });
});

test('the committed report and credits match a fresh build', () => {
  const checked = command('--check', '--knowledge', path.join(ROOT, 'knowledge'));
  assert.equal(checked.status, 0, checked.stderr);
});
