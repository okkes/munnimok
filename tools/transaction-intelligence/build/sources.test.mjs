import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { entriesOf as placesEntries } from '../knowledge/sources/alltheplaces/entries.mjs';
import { entriesOf as nsiEntries, regionsOf } from '../knowledge/sources/nsi/entries.mjs';
import { merchantsOf, processorsOf, rowsOf } from '../knowledge/sources/openenrichment/entries.mjs';
import { openApp } from './app.mjs';
import { mainTypes } from './sourceTools.mjs';

let app;
before(async () => {
  app = await openApp();
});
after(() => app.close());

const brand = (name, id, include, { wikidata, ...more } = {}) => ({ displayName: name, id, locationSet: { include }, tags: { name, ...(wikidata && { 'brand:wikidata': wikidata }) }, ...more });
const indexOf = (brands) => ({ nsi: Object.fromEntries(Object.entries(brands).map(([place, items]) => [place, { items }])) });

test('nsi: the countries of a location set', () => {
  assert.deepEqual(regionsOf({ include: ['nl', 'be'] }), ['BE', 'NL']);
  assert.deepEqual(regionsOf({ include: ['001'], exclude: ['us'] }), ['*']);
  assert.deepEqual(regionsOf({ include: ['001'], exclude: ['nl', 'be', 'de', 'tr'] }), []);
  assert.deepEqual(regionsOf({ include: ['de-by.geojson', 'gb-eng'] }), ['DE', 'GB']);
  assert.deepEqual(regionsOf({ include: ['150'], exclude: ['be'] }), ['DE', 'NL']);
  assert.deepEqual(regionsOf({ include: ['030'] }), []);
});

test('nsi: brands of munni\'s countries, with nothing but the name, its match names, the countries, the type and the ids', () => {
  const index = indexOf({
    'brands/shop/supermarket': [brand('Verzinsel (Nederland)', 'verzinsel-1', ['nl'], { wikidata: 'Q1', matchNames: ['verzinsel super', 'VERZINSEL'] }), brand('Elders', 'elders-1', ['jp'])],
    'brands/amenity/fuel': [brand('Verzinsel', 'verzinsel-2', ['be'], { wikidata: 'Q1' }), brand('Открытие', 'x-1', ['001'])],
    'operators/amenity/school': [brand('Schoolbestuur', 'school-1', ['nl'])],
  });
  assert.deepEqual(nsiEntries(index, app), [
    { name: 'Verzinsel', aliases: ['verzinsel super'], regions: ['BE', 'NL'], type: 'shop=supermarket', origin: 'source', refs: ['nsi:verzinsel-1', 'wikidata:Q1'] },
  ]);
});

test('what a chain also has does not say what it is', () => {
  assert.deepEqual(mainTypes(['amenity=fuel', 'shop=supermarket', 'amenity=atm']), ['shop=supermarket']);
  assert.deepEqual(mainTypes(['advertising=totem', 'shop=convenience', 'amenity=fuel']), ['amenity=fuel']);
  assert.deepEqual(mainTypes(['shop=shoes', 'shop=clothes']), ['shop=clothes', 'shop=shoes']);
  assert.deepEqual(mainTypes(['amenity=kindergarten', 'office=association']), ['office=association']);
});

test('alltheplaces: chains the index lacks here, with its type where it knows the brand elsewhere', () => {
  const index = indexOf({ 'brands/shop/shoes': [brand('Schoenenrijk', 's-1', ['fr'], { wikidata: 'Q2' }), brand('Hier Al', 'h-1', ['nl'], { wikidata: 'Q3' })] });
  const chain = (code, name, splits) => ({ code, atp_brand: name, atp_splits: Object.fromEntries(Object.entries(splits).map(([country, count]) => [country, { spider: count }])) });
  const insights = { data: [chain('Q2', 'Schoenenrijk', { NL: 4, BE: 1 }), chain('Q3', 'Hier Al', { NL: 9 }), chain('Q4', 'Raadsel', { DE: 7 }), chain('Q5', 'Elders', { FR: 99 })] };
  const { typed, untyped } = placesEntries(insights, index, app);
  assert.deepEqual(typed, [{ name: 'Schoenenrijk', regions: ['NL'], type: 'shop=shoes', origin: 'source', refs: ['alltheplaces:Q2', 'wikidata:Q2'] }]);
  assert.deepEqual(untyped, [{ name: 'Raadsel', regions: ['DE'], origin: 'source', refs: ['alltheplaces:Q4', 'wikidata:Q4'] }]);
});

test('openenrichment: processors by name, and merchants without their statement examples', () => {
  const processors = processorsOf('"code","separator","name"\n"SMP","*","SumUp"\n"SUMUP","*","SumUp"\n"LS"," ","Lightspeed"\n');
  assert.deepEqual(processors, [{ name: 'SumUp', prefixes: ['SMP*', 'SUMUP*'], shows: 'after', origin: 'source', refs: ['openenrichment:global/processors/SMP', 'openenrichment:global/processors/SUMUP'] }]);
  const csv = '"name","id","category_id","transaction_text_examples"\r\n"Verzinsel, ""Groot""","m1","c1","[`VERZINSEL 12`]"\r\n"SumUp","m2","c1",""\r\n"Los","m3","",""\r\n';
  assert.equal(rowsOf(csv).length, 3);
  assert.deepEqual(merchantsOf(csv, '"id","name"\n"c1","Fast Food"\n', (name) => name === 'SumUp'), [
    { name: 'Verzinsel, "Groot"', regions: ['*'], type: 'Fast Food', origin: 'source', refs: ['openenrichment:m1'] },
  ]);
});
