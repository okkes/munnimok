import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openApp } from './app.mjs';
import { buildPack } from './pack.mjs';
import { knowledgeOf, listed, shop, sourceFolder, term } from './testKnowledge.mjs';

const pay = (name, shows, ...prefixes) => ({ name, prefixes, shows, origin: 'curated' });
const FILES = {
  'merchants/nl.jsonl': [
    shop('Albert Heijn', 'groceries', { namesake: true }),
    shop('Warenhuis Verzinsel', 'shoppingOther', { mixed: true }),
    shop('Kiosk Verzinsel', 'coffee'),
    shop('Loonbureau Noord', 'salary', { dir: 'in' }),
    shop('Stripe Pers', 'book'),
  ],
  'terms/nl.jsonl': [
    term('bakkerij', 'suffix', 'breakfast'),
    term('banketbakkerij', 'word', 'sweets'),
    term('fiets', 'prefix', 'bikes'),
    term('kapper', 'word', 'haircut'),
    term('restaurant', 'word', 'restaurants'),
    term('sushi bar', 'word', 'restaurants'),
    term('koffie', 'word', 'coffee'),
    term('slagerij', 'word', 'groceryMeat'),
    term('tandarts', 'part', 'dental'),
    term('kinderbijslag', 'word', 'incomeOther', { dir: 'in' }),
  ],
  'types/osm.jsonl': [{ type: 'shop=butcher', cat: 'clothing', origin: 'curated' }],
  ...sourceFolder([listed('Slagerij Dubbel', 'shop=butcher'), listed('Huis Dubbel', 'shop=butcher')], { unreliable: ['shop=butcher'] }),
  'processors.jsonl': [
    pay('ABN AMRO Betaalpas', 'after', 'BEA, Betaalpas'),
    pay('Adyen', 'description', 'Adyen'),
    pay('CCV', 'after', 'CCV*'),
    pay('Mollie', 'after', 'MOLLIE*', 'Mollie Payments', 'Stg Mollie Payments'),
    pay('PayPal', 'after', 'PAYPAL*'),
    pay('Rabobank betaalverzoek', 'nowhere', 'Rabo Betaalverzoek'),
    pay('Smart Pay', 'before', 'Smart Pay'),
    pay('Stripe', 'after', 'Stripe', 'STRIPE*'),
    pay('SumUp', 'after', 'SUMUP*'),
    pay('Tikkie', 'nowhere', 'Tikkie'),
    pay('Zettle', 'after', 'Zettle_*'),
  ],
};

let app;
let pack;
before(async () => {
  app = await openApp();
  const knowledge = knowledgeOf(FILES, app);
  assert.deepEqual(knowledge.problems, []);
  // as the app would hold it: read back from its text
  ({ pack } = JSON.parse(JSON.stringify(buildPack(knowledge, app))));
});
after(() => app.close());

const read = (merchant, description = '', direction = 'out') => {
  const found = app.readPack(pack, { merchant, description, direction });
  return found && `${found.how}: ${found.cat}${found.mixed ? '+' : ''}`;
};

test('a merchant by its key, however the statement spells it', () => {
  assert.equal(read('ALBERT HEIJN 1411 AMSTERDAM'), 'merchant: groceries');
  assert.equal(read('Warenhuis Verzinsel B.V.'), 'merchant: shoppingOther+');
  assert.equal(read('Iets Anders'), null);
  assert.deepEqual(app.readPack(pack, { merchant: 'Kiosk Verzinsel', direction: 'out' }), { cat: 'coffee', mixed: false, how: 'merchant', origin: 'curated' });
});

test('the branch behind a till\'s number, the country behind the town and the end of a web address are no part of the name', () => {
  assert.equal(read('KIOSK VERZINSEL 0412 VERWEGGISTAN'), 'merchant: coffee');
  assert.equal(read('KIOSK VERZINSEL EV0027 VERWEGGISTAN NLD'), 'merchant: coffee');
  assert.equal(read('KIOSK VERZINSEL UTRECHT NLD'), 'merchant: coffee');
  assert.equal(read('KIOSK VERZINSEL VERWEGGISTAN'), null);
  assert.equal(read('kioskverzinsel.nl'), null);
  assert.equal(read('Kiosk Verzinsel.com'), 'merchant: coffee');
});

test('a processor that writes the name behind its mark', () => {
  for (const text of ['MOLLIE*KIOSK VERZINSEL', 'Mollie * Kiosk Verzinsel', 'SumUp *Kiosk Verzinsel', 'ZETTLE_*KIOSK VERZINSEL', 'Mollie Payments Kiosk Verzinsel', 'BEA, Betaalpas Kiosk Verzinsel,PAS123 NR:X', 'BEA, Betaalpas CCV*Kiosk Verzinsel']) {
    assert.equal(read(text), 'processor: coffee', text);
  }
  assert.equal(read('CCV*KAPPER HAARSCHERP'), 'term: haircut');
});

test('a processor that stands behind the name', () => {
  assert.equal(read('Kiosk Verzinsel via Mollie'), 'processor: coffee');
  assert.equal(read('Kiosk Verzinsel Smart Pay 123'), 'processor: coffee');
  assert.equal(read('Kapper Haarscherp via Stripe'), 'term: haircut');
});

test('a processor in place of the name: the description is read', () => {
  assert.equal(read('Adyen N.V.', 'Kiosk Verzinsel, order 1234'), 'processor: coffee');
  assert.equal(read('Stg Mollie Payments', 'Warenhuis Verzinsel via Mollie M1234'), 'processor: shoppingOther+');
  assert.equal(read('PAYPAL', '1234/. KIOSK VERZINSEL, Uw aankoop bij KIOSK VERZINSEL'), 'processor: coffee');
  // a word somewhere in a free text says nothing about who was paid
  assert.equal(read('Adyen N.V.', 'bestelling kapper mantel'), null);
});

test('a text that is only a processor\'s name finds nothing', () => {
  for (const text of ['Mollie', 'SUMUP *', 'Adyen N.V.', 'PayPal', 'STRIPE', 'CCV*']) assert.equal(read(text), null, text);
});

test('a merchant whose name begins like a processor keeps its own', () => {
  assert.equal(read('STRIPE PERS'), 'merchant: book');
});

test('a payment request is a person, whatever else the text says', () => {
  assert.equal(read('J Verzonnen via Tikkie', 'Kiosk Verzinsel'), null);
  assert.equal(read('Kapper Haarscherp', 'Tikkie ID 0001, eten'), null);
  assert.equal(read('AAB INZ TIKKIE'), null);
  assert.equal(read('Kiosk Verzinsel', 'Rabo Betaalverzoek'), null);
  assert.equal(read('Kiosk Verzinsel', 'tikkietakkie'), 'merchant: coffee');
});

test('a term by each way it may be found', () => {
  assert.equal(read('KAPPER HAARSCHERP'), 'term: haircut');
  assert.equal(read('De Kappers'), null);
  assert.equal(read('Fietsenmaker Snel'), 'term: bikes');
  assert.equal(read('De Motorfiets'), null);
  assert.equal(read('Warmebakkerij Noord'), 'term: breakfast');
  assert.equal(read('Bakkerijspullen'), null);
  assert.equal(read('Kindertandartsen Zuid'), 'term: dental');
  assert.equal(read('Tokio Sushi Bar 12'), 'term: restaurants');
});

test('two terms in one name: the longer of two on one place, else what they share', () => {
  assert.equal(read('Banketbakkerij Zoet'), 'term: sweets');
  assert.equal(read('Restaurant Koffie en Meer'), 'term: consumptionOther+');
  assert.equal(read('Restaurant De Kapper'), null);
});

test('a trade behind initials or a title is a surname', () => {
  for (const text of ['J. Kapper', 'J KAPPER', 'A.B. Kapper', 'Mevr. Kapper']) assert.equal(read(text), null, text);
  assert.equal(read('T KAPPERTJE KAPPER'), 'term: haircut');
});

test('money coming in: only what pays people, never a shop', () => {
  assert.equal(read('ALBERT HEIJN 1411', '', 'in'), null);
  assert.equal(read('KAPPER HAARSCHERP', '', 'in'), null);
  assert.equal(read('Loonbureau Noord', '', 'in'), 'merchant: salary');
  assert.equal(read('Loonbureau Noord'), null);
  assert.equal(read('Uitkering Kinderbijslag', '', 'in'), 'term: incomeOther');
});

test('a term outranks a source entry of a type known to be unreliable', () => {
  assert.equal(read('Slagerij Dubbel'), 'term: groceryMeat');
  assert.equal(read('Huis Dubbel'), 'merchant: clothing');
});

test('every key is found again, the first and the last too, and nothing beside them', () => {
  const names = Array.from({ length: 300 }, (_, at) => `winkel ${[...String(at)].map((digit) => 'abcdefghij'[digit]).join('')}x`);
  const many = knowledgeOf({ 'merchants/nl.jsonl': names.map((name) => shop(name)) }, app);
  const large = buildPack(many, app).pack;
  for (const name of names) assert.equal(app.readPack(large, { merchant: name, direction: 'out' })?.cat, 'groceries', name);
  for (const name of ['aa', 'winkel', 'winkel zzz', 'zz']) assert.equal(app.readPack(large, { merchant: name, direction: 'out' }), null);
});
