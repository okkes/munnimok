import { isGivenName } from './persons.mjs';
import { settleAll } from './settle.mjs';

const UMLAUTS = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' };
const MATCHES = ['word', 'prefix', 'suffix', 'part'];
const DIRECTIONS = ['out', 'in'];

/** a German statement writes "MUELLER" as often as "MULLER" */
const spellings = (text) => [...new Set([text, text.normalize('NFC').replaceAll(/[äöüÄÖÜ]/g, (letter) => UMLAUTS[letter])])];

/** the two digits or more a key loses were part of the name: "A101" would answer for every "A" */
const losesNumber = (text) => /\d{2}/.test(text);

/** the text behind a processor's prefix: what the key is made of, as when the payment is read */
function withoutProcessor(text, prefixes, app) {
  const plain = app.plainText(text);
  const prefix = prefixes.find((start) => /[^\p{L}\p{N}]$/u.test(start) && plain.startsWith(start));
  return prefix ? plain.slice(prefix.length) : text;
}

function categoryOf(entry, translations, sources) {
  if (entry.cat) return { cat: entry.cat, mixed: entry.mixed };
  const source = sources.get(entry.file);
  const type = translations.get(`${source.types}|${entry.type}`);
  if (!type) return { left: 'untranslated', system: source.types };
  if (!type.cat) return { left: 'no category' };
  return { cat: type.cat, mixed: type.mixed === true, unsure: source.unreliable.includes(entry.type), translated: type.origin };
}

function* textsOf(entry) {
  yield ['name', entry.name];
  for (const alias of entry.aliases ?? []) yield ['alias', alias];
  for (const descriptor of entry.descriptors ?? []) yield ['descriptor', descriptor];
}

const LEFT_KEYS = {
  number: 'the normalizer takes the number out of the name',
  short: 'the key is empty or one letter',
  given: 'the key is a given name and nothing else',
  processor: 'the name is a payment processor\'s',
};

function whyNoKey(field, text, key, entry, { processorKeys, lost }) {
  // a statement line of "Open32" leaves the same "open" its name was refused for
  if (field === 'descriptor' ? lost.has(key) : losesNumber(text)) return LEFT_KEYS.number;
  if (key.length < 2) return LEFT_KEYS.short;
  if (processorKeys.has(key)) return LEFT_KEYS.processor;
  // only a person who checked the entry can say that a payment to "Otto" is the shop
  if (entry.origin !== 'curated' && isGivenName(key)) return LEFT_KEYS.given;
  return null;
}

/** what an entry claims, key by key, and the names that got none */
function claimsOf(entry, category, { app, prefixes, processorKeys }) {
  const claims = new Map();
  const left = [];
  const own = new Set();
  const lost = new Set();
  let strays = 0;
  for (const [field, text] of textsOf(entry)) {
    for (const spelling of spellings(text)) {
      const key = app.packKey(field === 'descriptor' ? withoutProcessor(spelling, prefixes, app) : spelling);
      const why = whyNoKey(field, text, key, entry, { processorKeys, lost });
      if (why) {
        if (why === LEFT_KEYS.number) lost.add(key);
        if (spelling === text) left.push({ entry, text, key, why });
        continue;
      }
      if (field === 'descriptor' && !own.has(key)) strays++;
      if (field !== 'descriptor') own.add(key);
      const byName = field === 'name' || claims.get(key)?.byName === true;
      claims.set(key, { key, dir: entry.dir ?? 'out', name: entry.name, byName, origin: entry.origin, file: entry.file, type: entry.type, unsure: false, ...category });
    }
  }
  return { claims: [...claims.values()], left, strays };
}

/** answers are few and keys are many, so a key only carries a number */
function answerTable(tree) {
  const rows = [];
  const places = new Map();
  const numberOf = ({ cat, mixed, origin, unsure }) => {
    const row = [cat, tree.otherOf(cat), mixed ? 1 : 0, origin, unsure ? 1 : 0];
    const id = row.join('|');
    if (!places.has(id)) places.set(id, rows.push(row) - 1);
    return places.get(id).toString(36);
  };
  return { rows, numberOf };
}

const linesOf = (settled, numberOf) =>
  settled
    .filter(({ answer }) => answer)
    .map(({ key, answer }) => `${key}\t${numberOf(answer)}\n`)
    .join('');

const isIn = (dir) => (one) => one.dir === dir;

function termClaims(terms, app) {
  return terms.map((term) => ({ key: app.packKey(term.term), dir: term.dir ?? 'out', match: term.match, name: `${term.term} (${term.match}, ${term.file})`, cat: term.cat, mixed: term.mixed === true, origin: term.origin, file: term.file, unsure: false }));
}

function processorList(processors, app) {
  // the name itself is a prefix too: "Kiosk Noord via Mollie", and a line that says no more than "Mollie"
  const list = [...new Map(processors.flatMap(({ name, prefixes, shows }) => [name, ...prefixes].map((prefix) => [app.plainText(prefix), shows])))];
  // the longest first, so that "paypal europe" is met before "paypal"
  list.sort(([a], [b]) => b.length - a.length || (a < b ? -1 : 1));
  return list;
}

/** the pack, and everything the report tells about how it came to be */
export function buildPack(knowledge, app) {
  const { tree, types, processors } = knowledge;
  const sources = new Map(knowledge.sources.map((source) => [source.id, source]));
  const translations = new Map(types.map((type) => [`${type.file}|${type.type}`, type]));
  const list = processorList(processors, app);
  const naming = {
    app,
    prefixes: list.map(([prefix]) => prefix),
    processorKeys: knowledge.processorKeys,
  };

  const claims = [];
  const leftKeys = [];
  const leftEntries = [];
  const placed = [];
  let strays = 0;
  for (const entry of [...knowledge.merchants, ...knowledge.sourced]) {
    const { left, system, ...category } = categoryOf(entry, translations, sources);
    if (left) {
      leftEntries.push({ entry, why: left, system });
      continue;
    }
    const own = claimsOf(entry, category, naming);
    placed.push({ entry, ...category, keys: own.claims.map(({ key }) => key) });
    claims.push(...own.claims);
    leftKeys.push(...own.left);
    strays += own.strays;
  }

  const settled = settleAll(claims, tree);
  const table = answerTable(tree);
  const settledTerms = MATCHES.map((match) => [match, settleAll(termClaims(knowledge.terms.filter((term) => term.match === match), app), tree)]);
  const merchants = Object.fromEntries(DIRECTIONS.map((dir) => [dir, linesOf(settled.filter(isIn(dir)), table.numberOf)]));
  const terms = Object.fromEntries(
    DIRECTIONS.map((dir) => [dir, Object.fromEntries(settledTerms.map(([match, all]) => [match, linesOf(all.filter(isIn(dir)), table.numberOf)]))]),
  );
  const pack = { format: 1, tree: app.treeVersion(app.categories), answers: table.rows, merchants, terms, processors: list };
  return { pack, settled, settledTerms: settledTerms.flatMap(([, all]) => all), placed, leftKeys, leftEntries, strays };
}
