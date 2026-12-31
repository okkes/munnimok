import { personIn } from './persons.mjs';

const ORIGINS = ['curated', 'source', 'ai'];
const SHOWS = ['after', 'before', 'description', 'nowhere'];
const MATCHES = ['word', 'prefix', 'suffix', 'part'];
const DIRECTIONS = ['out', 'in'];

const HAND_ORIGIN = ['origin', 'by', 'on', 'refs', 'note'];
const FIELDS = {
  merchant: ['name', 'aliases', 'descriptors', 'regions', 'dir', 'cat', 'mixed', 'alt', 'kind', 'namesake', ...HAND_ORIGIN],
  source: ['name', 'aliases', 'descriptors', 'regions', 'dir', 'type', 'kind', 'namesake', 'origin', 'refs', 'note'],
  term: ['term', 'match', 'dir', 'cat', 'mixed', ...HAND_ORIGIN],
  processor: ['name', 'prefixes', 'shows', ...HAND_ORIGIN],
  type: ['type', 'cat', 'mixed', ...HAND_ORIGIN],
};
/** the field a file is sorted by */
export const SORTED_BY = { merchant: 'name', source: 'name', term: 'term', processor: 'name', type: 'type' };

const E_MAIL = /[^\s@"]+@[^\s@"]+\.[^\s@"]+/;
const IBAN_SHAPE = /(?<![\p{L}\p{N}])[a-z]{2}\d{2}(?:[ .-]?[a-z0-9]{4}){2,7}(?:[ .-]?[a-z0-9]{1,3})?(?![\p{L}\p{N}])/giu;
const DIGIT_RUN = /\d(?:[ .-]?\d){8,}/;
// a descriptor may carry a date and a time, and together they are as long as an account number
const DATE = /(?<!\d)(?:(?:0?[1-9]|[12]\d|3[01])[-./](?:0?[1-9]|1[0-2])[-./](?:(?:19|20)\d{2}|\d{2})|(?:19|20)\d{2}-\d{2}-\d{2})(?!\d|\.\d)/g;
const IBAN_DIGITS = 8;

/** an IBAN of any country by its shape (not its check digits: a mistyped one is somebody's too), or a bare account number */
export const holdsAccountNumber = (text) =>
  DIGIT_RUN.test(text.replaceAll(DATE, '/')) || [...text.matchAll(IBAN_SHAPE)].some(([found]) => found.replaceAll(/\D/g, '').length >= IBAN_DIGITS);

function isIban(text) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/i.test(text)) return false;
  let rest = 0;
  for (const char of (text.slice(4) + text.slice(0, 4)).toUpperCase()) rest = Number(`${rest}${Number.parseInt(char, 36)}`) % 97;
  return rest === 1;
}

const isText = (value) => typeof value === 'string' && value.trim() !== '' && value === value.trim();
const isTexts = (value) => Array.isArray(value) && value.length > 0 && value.every(isText);
const quoted = (values) => values.map((value) => `"${value}"`).join(', ');
const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

/** what the tree allows an entry to say, with the words to explain a refusal */
export function openTree(categories, isOther) {
  const byId = new Map(categories.map((cat) => [cat.id, cat]));
  const subs = (main) => categories.filter((cat) => cat.parentId === main).map((cat) => cat.id);
  const usable = categories.filter((cat) => cat.parentId && cat.id !== 'uncategorized');
  const near = (id) => {
    const start = String(id).toLowerCase().slice(0, 4);
    return usable.map((cat) => cat.id).filter((known) => known.toLowerCase().includes(start) || String(id).toLowerCase().includes(known.toLowerCase()));
  };
  return {
    isOther: (id) => byId.has(id) && isOther(byId.get(id)),
    otherOf: (id) => {
      const main = byId.get(id)?.parentId;
      return categories.find((cat) => cat.parentId === main && isOther(cat))?.id ?? '';
    },
    othersList: () => usable.filter((cat) => isOther(cat)).map((cat) => cat.id),
    /** why this id cannot stand in an entry, or null */
    refusal(id, dir) {
      const cat = byId.get(id);
      if (!cat) {
        const guesses = near(id);
        return `"${id}" is no category of munni${guesses.length > 0 ? `; near it: ${quoted(guesses)}` : ''}; every id is in the appendix of docs/transaction-intelligence/today.md`;
      }
      if (!cat.parentId) return `"${id}" is a main category and cannot be chosen; its subcategories: ${quoted(subs(id))}`;
      if (id === 'uncategorized') return '"uncategorized" says nothing: leave the entry out';
      const against = dir === 'in' ? 'debit' : 'credit';
      if (dir && cat.direction === against) return `"${id}" is for money ${dir === 'in' ? 'going out' : 'coming in'}, and this entry says "dir":"${dir}"`;
      return null;
    },
  };
}

function* originProblems(entry, isSource) {
  const allowed = isSource ? ['source'] : ORIGINS;
  if (!allowed.includes(entry.origin)) yield ['origin', `has to be ${allowed.map((value) => `"${value}"`).join(' or ')}`];
  if (entry.origin === 'ai' && !isText(entry.by)) yield ['by', 'is missing: an "ai" entry names the model that wrote it ("by":"<model id>")'];
  if (entry.origin === 'ai' && !isDay(entry.on)) yield ['on', 'is missing or no date: an "ai" entry says the day it was written ("on":"2026-12-31")'];
  if (entry.origin === 'source' && !isTexts(entry.refs)) yield ['refs', 'is missing: a "source" entry names the dataset and the record in it ("refs":["nsi:albertheijn-1a2b3c"])'];
  if (entry.refs !== undefined && !(isTexts(entry.refs) && entry.refs.every((ref) => /^[a-z][a-z0-9-]*:\S+$/.test(ref)))) yield ['refs', 'has to be a list of "<dataset>:<record>"'];
  if (entry.note !== undefined && !isText(entry.note)) yield ['note', 'has to be a text without spaces around it'];
}

function* categoryProblems(entry, tree, mustSayMixed, dir) {
  const refusal = tree.refusal(entry.cat, dir);
  if (refusal) yield ['cat', refusal];
  if (mustSayMixed && typeof entry.mixed !== 'boolean') yield ['mixed', 'is missing: true when the business sells across subcategories and "cat" is an Other, else false'];
  else if (entry.mixed !== undefined && typeof entry.mixed !== 'boolean') yield ['mixed', 'has to be true or false'];
  if (entry.mixed === true && !refusal && !tree.isOther(entry.cat)) {
    yield ['mixed', `is true, which only goes with an Other: "cat" would be "${tree.otherOf(entry.cat)}", or "mixed" false`];
  }
}

function* merchantShape(entry) {
  if (!isText(entry.name)) yield ['name', 'is missing, or has spaces around it'];
  for (const field of ['aliases', 'descriptors', 'alt']) if (entry[field] !== undefined && !isTexts(entry[field])) yield [field, 'has to be a list of texts, or be left out'];
  if (!isTexts(entry.regions) || !entry.regions.every((region) => region === '*' || /^[A-Z]{2}$/.test(region))) yield ['regions', 'has to be a list of upper-case country codes (["NL","BE"]), or ["*"] for everywhere'];
  else if (entry.regions.includes('*') && entry.regions.length > 1) yield ['regions', 'says everywhere ("*") and names countries too: one or the other'];
  if (entry.dir !== undefined && !DIRECTIONS.includes(entry.dir)) yield ['dir', 'has to be "out" (money leaves the person) or "in", or be left out for "out"'];
  if (entry.namesake !== undefined && entry.namesake !== true) yield ['namesake', 'can only be true, or be left out'];
}

/** a business that carries a person's name: a public record of it says so, or the one who wrote the entry does */
export const isVouched = (entry) => entry.namesake === true || (isTexts(entry.refs) && entry.refs.some((ref) => /^wikidata:Q\d+$/.test(ref)));

function* personProblems(entry, context) {
  if (!isText(entry.name) || isVouched(entry) || context.knownBusinesses.has(context.app.packKey(entry.name))) return;
  for (const [field, names] of [['name', [entry.name]], ['aliases', isTexts(entry.aliases) ? entry.aliases : []]]) {
    for (const name of names) {
      const why = personIn(name, context.app, context.tradeWords);
      if (why) yield [field, `"${name}" looks like a private person: ${why}. A private person never goes in. When it is a business people know under that name, say so with "namesake":true`];
    }
  }
}

const PROBLEMS = {
  *merchant(entry, context) {
    yield* merchantShape(entry);
    yield* categoryProblems(entry, context.tree, true, entry.dir ?? 'out');
    if (isTexts(entry.alt)) for (const id of entry.alt) {
      const refusal = context.tree.refusal(id);
      if (refusal) yield ['alt', refusal];
    }
    if (entry.origin === 'source') yield ['origin', '"source" entries are written by a script and stand in knowledge/sources/<id>/entries.jsonl; here it is "curated" or "ai"'];
    yield* originProblems(entry, false);
    if (isText(entry.name) && context.processorKeys.has(context.app.packKey(entry.name))) yield ['name', `"${entry.name}" is a payment processor (knowledge/processors.jsonl), which never has a category: take the entry out`];
    yield* personProblems(entry, context);
  },
  *source(entry, context) {
    yield* merchantShape(entry);
    if (!isText(entry.type)) yield ['type', 'is missing: the source\'s own kind of business, which knowledge/types/ translates'];
    yield* originProblems(entry, true);
    yield* personProblems(entry, context);
  },
  *term(entry, context) {
    const { term, match } = entry;
    if (!isText(term) || context.app.packKey(term) !== context.app.foldLetters(term)) {
      yield ['term', `has to be lower case and read as the app's normalizer leaves it (no digits, punctuation, legal form or town at the end)${isText(term) ? `: "${context.app.packKey(term)}"` : ''}`];
    } else if (term !== term.toLowerCase()) yield ['term', 'has to be lower case'];
    if (!MATCHES.includes(match)) yield ['match', `has to be one of ${quoted(MATCHES)}`];
    else if (isText(term)) {
      if (match !== 'word' && term.includes(' ')) yield ['match', `is "${match}", which looks inside one word: a term of several words can only be "word"`];
      if (match === 'word' && term.split(' ').length > 3) yield ['term', 'has more than three words, which are never looked up together'];
      if (match === 'part' && term.length < context.app.SHORTEST_PART) yield ['match', `is "part", which needs a term of six letters or more; "${term}" has ${term.length}: use "word", "prefix" or "suffix"`];
      if ((match === 'prefix' || match === 'suffix') && term.length < 3) yield ['match', `is "${match}", which needs a term of three letters or more: use "word"`];
    }
    if (entry.dir !== undefined && !DIRECTIONS.includes(entry.dir)) yield ['dir', 'has to be "out" or "in", or be left out for "out"'];
    yield* categoryProblems(entry, context.tree, false, entry.dir ?? 'out');
    yield* originProblems(entry, false);
  },
  *processor(entry) {
    if (!isText(entry.name)) yield ['name', 'is missing, or has spaces around it'];
    if (!isTexts(entry.prefixes)) yield ['prefixes', 'has to be a list of texts a statement starts with ("MOLLIE*", "Stg Mollie Payments")'];
    if (!SHOWS.includes(entry.shows)) yield ['shows', `has to say where the real business stands: ${quoted(SHOWS)}`];
    yield* originProblems(entry, false);
  },
  *type(entry, context) {
    if (!isText(entry.type)) yield ['type', 'is missing: the source\'s own word for a kind of business'];
    if (entry.cat === null) {
      if (!isText(entry.note)) yield ['note', 'is missing: "cat":null says why the type gives no category'];
      if (entry.mixed) yield ['mixed', 'is true without a category'];
    } else yield* categoryProblems(entry, context.tree, false, 'out');
    yield* originProblems(entry, false);
  },
};

/** nothing of a person's account may stand anywhere, in whatever field; a record's own id may be a long number */
function* privateProblems(entry) {
  for (const [field, value] of Object.entries(entry)) {
    for (const text of [value].flat().map(String)) {
      const account = field === 'refs' ? isIban(text.slice(text.indexOf(':') + 1)) : holdsAccountNumber(text);
      if (account) yield [field, 'holds something that looks like an account number: nothing from a bank account goes in'];
      if (E_MAIL.test(text)) yield [field, 'holds something that looks like an e-mail address: take it out'];
    }
  }
}

const orderOf = (kind, app) => (entry) => {
  const text = String(entry[SORTED_BY[kind]] ?? '');
  // folded first so that "Şok" stands between "Sok" and "Spar"; the rest only keeps the order one and the same
  return [app.foldLetters(text), text, entry.match ?? '', entry.dir ?? '', entry.type ?? '', String(entry.refs ?? '')].join('\u0000');
};

export function sorted(entries, kind, app) {
  const order = orderOf(kind, app);
  const keyed = entries.map((entry) => [order(entry), entry]);
  keyed.sort(([a], [b]) => (a < b ? -1 : Number(a > b)));
  return keyed.map(([, entry]) => entry);
}

/** two lines that say the same thing twice. A source may list one name under several types, as separate records */
const sameness = (kind, app) => (entry) => {
  const fold = (text) => app.foldLetters(String(text ?? '')).trim();
  if (kind === 'term') return [fold(entry.term), entry.match, entry.dir ?? 'out'].join('|');
  if (kind === 'type') return String(entry.type);
  if (kind === 'source') return [fold(entry.name), entry.type, entry.refs].join('|');
  return fold(entry.name);
};

function parsed(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value) ? [value] : [null, 'is no JSON object: one {…} per line'];
  } catch (error) {
    return [null, `is not JSON (${error.message})`];
  }
}

/** the entries of a file's text with their line numbers, and what is wrong with it, each problem in one sentence that names the line */
export function readFile({ file, kind, text }, app) {
  const problems = [];
  const entries = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line === '') continue;
    const [entry, why] = parsed(line);
    if (entry) entries.push({ entry, line: index + 1 });
    else problems.push(`${file}:${index + 1}: the line ${why}`);
  }
  const known = new Set(FIELDS[kind]);
  const order = orderOf(kind, app);
  const same = sameness(kind, app);
  const seen = new Map();
  let before = null;
  for (const { entry, line } of entries) {
    const at = `${file}:${line}:`;
    for (const field of Object.keys(entry)) if (!known.has(field)) problems.push(`${at} field "${field}" is not known here; allowed: ${FIELDS[kind].join(', ')}`);
    const twin = seen.get(same(entry));
    if (twin) problems.push(`${at} field "${SORTED_BY[kind]}": "${entry[SORTED_BY[kind]]}" stands on line ${twin} already; make it one entry`);
    seen.set(same(entry), twin ?? line);
    if (before && order(entry) < order(before)) {
      problems.push(`${at} field "${SORTED_BY[kind]}": "${entry[SORTED_BY[kind]]}" has to stand before "${before[SORTED_BY[kind]]}"; the file is sorted (build.mjs --sort does it)`);
    }
    before = entry;
  }
  return { entries, problems };
}

export function entryProblems({ file, kind }, { entry, line }, context) {
  const found = [...PROBLEMS[kind](entry, context), ...privateProblems(entry)];
  return found.map(([field, why]) => `${file}:${line}: field "${field}" ${why}`);
}
