const HOME_REGIONS = ['NL', 'BE', 'DE', 'TR'];
const ORIGINS = ['curated', 'source', 'ai'];

// a name can hold what a table reads as its own mark
const cell = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');

function countBy(items, keyOf) {
  const counts = new Map();
  for (const item of items) for (const key of [keyOf(item)].flat()) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/** the largest first, and by name where they are equal */
function ranked(counts) {
  const rows = [...counts];
  rows.sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1));
  return rows;
}

const regionOf = ({ entry }) => {
  if (entry.regions.includes('*')) return ['everywhere'];
  const home = entry.regions.filter((region) => HOME_REGIONS.includes(region));
  return home.length > 0 ? home : ['elsewhere'];
};

function perOrigin(placed, keyOf, order) {
  const counts = new Map(ORIGINS.map((origin) => [origin, countBy(placed.filter(({ entry }) => entry.origin === origin), keyOf)]));
  const total = countBy(placed, keyOf);
  const keys = order ? order.filter((key) => total.has(key)) : ranked(total).map(([key]) => key);
  return keys.map((key) => [key, ...ORIGINS.map((origin) => counts.get(origin).get(key) ?? 0), total.get(key)]);
}

const isCollision = ({ claims }) => new Set(claims.map(({ name }) => name)).size > 1;
const differs = ({ claims }) => new Set(claims.map(({ cat }) => cat)).size > 1;
const told = ({ name, cat, file, type }) => `${name}: ${cat} (${type ? `${file}, ${type}` : file})`;
const NAMED = { widened: 'widened to', dropped: 'dropped', outranked: 'the better origin:', named: 'whose name it is:', backed: 'a lesser origin sides with', agreed: '' };

const disagreementRows = (settled) =>
  settled.filter(differs).map((one) => [one.key, [...new Set(one.claims.map(told))].join('; '), `${NAMED[one.outcome]} ${one.answer?.cat ?? ''}`.trim()]);

/** how the generated entries compare with what a public source says of the same key */
function generatedAgainstSource(settled) {
  const both = settled.filter(({ claims }) => claims.some(({ origin }) => origin === 'ai') && claims.some(({ origin }) => origin === 'source'));
  const saidBy = (claims, wanted) => claims.filter(({ origin }) => origin === wanted).map(({ cat }) => cat);
  const contradicted = both.filter(({ claims }) => !saidBy(claims, 'ai').some((cat) => saidBy(claims, 'source').includes(cat)));
  return { both: both.length, contradicted };
}

const section = (title, ...parts) => [`## ${title}`, ...parts.filter(Boolean)].join('\n\n');

function sizeSection(built, knowledge) {
  const { pack, settled, placed } = built;
  return section(
    'What is in the pack',
    table(
      ['', 'Count'],
      [
        ['Entries read', knowledge.merchants.length + knowledge.sourced.length],
        ['Entries with a category', placed.length],
        ['Merchant keys in the pack', settled.filter(({ answer }) => answer).length],
        ['Terms in the pack', built.settledTerms.filter(({ answer }) => answer).length],
        ['Processor prefixes', pack.processors.length],
        ['Category tree', pack.tree],
        ['Size of pack.json, bytes', Buffer.byteLength(JSON.stringify(pack))],
      ],
    ),
  );
}

const BELIEVED = ['An entry a person wrote or checked', 'A public source, its kind of business translated by a row a person checked', 'An entry a model wrote about that business', 'A public source, its kind of business translated by a row a model wrote'];

/** who stands behind the keys: only the first two are more than a model's word */
function behindSection(built) {
  const counts = countBy(built.settled.filter(({ answer }) => answer), ({ rank }) => rank);
  return section('Who stands behind the merchant keys', 'Where several entries name a key, the one believed most is counted.', table(['The category comes from', 'Keys'], BELIEVED.map((who, rank) => [who, counts.get(rank) ?? 0])));
}

function leftOutSection(built) {
  const { leftEntries, leftKeys } = built;
  const untranslated = leftEntries.filter(({ why }) => why === 'untranslated');
  return section(
    'What was left out',
    table(
      ['Why', 'Count'],
      [
        ['Entries of a type that says on purpose it gives no category', leftEntries.length - untranslated.length],
        ['Entries of a type nobody translated', untranslated.length],
        ...ranked(countBy(leftKeys, ({ why }) => why)).map(([why, count]) => [`Names without a key: ${why}`, count]),
        ['Keys two main categories claim', built.settled.filter(({ outcome }) => outcome === 'dropped').length],
      ],
    ),
    '### Types nobody translated',
    untranslated.length === 0 ? 'None.' : table(['Type', 'Entries'], ranked(countBy(untranslated, ({ entry, system }) => `${system}: ${entry.type}`))),
    '### Names without a key',
    leftKeys.length === 0 ? 'None.' : table(['Name', 'What the normalizer leaves', 'Why'], leftKeys.map(({ text, key, why }) => [text, key, why])),
  );
}

function collisionSection(built) {
  const all = [...built.settled, ...built.settledTerms];
  const disagree = disagreementRows(all);
  const agree = built.settled.filter((one) => isCollision(one) && !differs(one));
  return section(
    'Collisions',
    `Keys that more than one entry claims. ${disagree.length} of them with different categories, ${agree.length} with one category.`,
    '### Different categories',
    disagree.length === 0 ? 'None.' : table(['Key', 'Who claims it', 'Outcome'], disagree),
    '### The same category',
    agree.length === 0 ? 'None.' : table(['Key', 'Names'], agree.map(({ key, claims }) => [key, [...new Set(claims.map(({ name }) => name))].join('; ')])),
  );
}

function generatedSection(built) {
  const { both, contradicted } = generatedAgainstSource(built.settled);
  return section(
    'Generated entries against the public sources',
    `Keys that both a generated entry and a source name: ${both}. The source agrees with ${both - contradicted.length} and contradicts ${contradicted.length}.`,
    contradicted.length > 0 && table(['Key', 'Who says what'], contradicted.map(({ key, claims }) => [key, claims.map(told).join('; ')])),
  );
}

/** everything here follows from the files alone: no time, no date, nothing of the machine it ran on */
export function reportOf(built, knowledge) {
  const { placed } = built;
  return `${[
    '# The knowledge pack: report of the build',
    'Written by `build/build.mjs`; do not edit. A test fails when it no longer matches a fresh build.',
    sizeSection(built, knowledge),
    behindSection(built),
    section('Entries per region', 'An entry counts under every country it names.', table(['Region', ...ORIGINS, 'Total'], perOrigin(placed, regionOf, [...HOME_REGIONS, 'everywhere', 'elsewhere']))),
    section('Entries per category', table(['Category', ...ORIGINS, 'Total'], perOrigin(placed, ({ cat }) => cat))),
    section('Entries per file', table(['File', 'Entries with a category'], ranked(countBy(placed, ({ entry }) => entry.file)))),
    section('Descriptors', `Spellings of a statement that the normalizer does not bring back to a name or an alias, and that needed a key of their own: ${built.strays}.`),
    generatedSection(built),
    leftOutSection(built),
    collisionSection(built),
  ].join('\n\n')}\n`;
}

export function creditsOf(knowledge) {
  const parts = knowledge.sources.map((source) =>
    section(source.title, `- Where: ${source.url}\n- Version: ${source.version}, fetched ${source.fetched}\n- Licence: ${source.licence}\n- More: [README](sources/${source.id}/README.md)`, ['```text', source.noticeText, '```'].join('\n')),
  );
  return `${[
    '# Sources and their licences',
    'Written by `build/build.mjs` from the `source.json` and the notice of each source; do not edit. These texts travel with every copy of the pack.',
    ...parts,
  ].join('\n\n')}\n`;
}
