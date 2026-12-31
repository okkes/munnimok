import { isRun, mainTypes, readDownload, writeEntries } from '../../../build/sourceTools.mjs';
import { brandsOf, entriesOf as nsiEntries, readIndex } from '../nsi/entries.mjs';

const HOME = ['NL', 'BE', 'DE', 'TR'];
// one or two addresses in a country are as often a misread coordinate as a branch
const BRANCHES = 3;

const branchesIn = (splits, country) => Object.values(splits?.[country] ?? {}).reduce((sum, count) => sum + count, 0);

/**
 * Chains the name-suggestion-index does not list for munni's countries. The statistics say no kind of business; where the
 * index knows the same Wikidata id from another country, its type is taken. The other names are kept apart, without one.
 */
export function entriesOf(insights, index, app) {
  const listed = new Set(nsiEntries(index, app).flatMap(({ refs }) => refs.filter((ref) => ref.startsWith('wikidata:'))));
  const typesOf = new Map();
  for (const [type, { tags }] of brandsOf(index)) {
    const id = tags['brand:wikidata'];
    if (id) typesOf.set(id, [...(typesOf.get(id) ?? []), type]);
  }
  const typed = [];
  const untyped = [];
  for (const { code, atp_brand: name, atp_splits: splits } of insights.data) {
    const regions = HOME.filter((country) => branchesIn(splits, country) >= BRANCHES).sort();
    if (regions.length === 0 || !name?.trim() || !/^Q\d+$/.test(code) || listed.has(`wikidata:${code}`)) continue;
    const facts = { name: name.trim(), regions };
    const origin = { origin: 'source', refs: [`alltheplaces:${code}`, `wikidata:${code}`] };
    if (typesOf.has(code)) typed.push(...mainTypes(typesOf.get(code)).map((type) => ({ ...facts, type, ...origin })));
    else untyped.push({ ...facts, ...origin });
  }
  return { typed, untyped };
}

if (isRun(import.meta.url)) {
  await writeEntries(import.meta.url, (app) => {
    const { typed, untyped } = entriesOf(JSON.parse(readDownload('alltheplaces', '_insights.json')), readIndex(), app);
    return [['entries.jsonl', 'source', typed], ['untyped.jsonl', 'source', untyped]];
  });
}
