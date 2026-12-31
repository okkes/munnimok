import { isRun, mainTypes, readDownload, writeEntries } from '../../../build/sourceTools.mjs';

const HOME = ['NL', 'BE', 'DE', 'TR'];
const EVERYWHERE = '001';
// the wider areas the index uses that hold one of munni's countries: Europe (without Türkiye), Asia, Western Asia
const AREAS = { 150: ['NL', 'BE', 'DE'], 142: ['TR'], 145: ['TR'], fx: ['FR'] };

/** the countries of a location set, a part of a country counting as the country */
export function regionsOf({ include, exclude = [] }) {
  if (include.includes(EVERYWHERE)) return HOME.every((home) => exclude.includes(home.toLowerCase())) ? [] : ['*'];
  const found = include.flatMap((place) => {
    if (AREAS[place]) return AREAS[place];
    return /^[a-z]{2}(?:-|$)/.test(place) ? [place.slice(0, 2).toUpperCase()] : [];
  });
  return [...new Set(found)].filter((region) => !exclude.includes(region.toLowerCase())).sort();
}

const isHome = (regions) => regions.some((region) => region === '*' || HOME.includes(region));

/** every brand of the index as [type, item] */
export const brandsOf = (index) =>
  Object.entries(index.nsi)
    .filter(([place]) => place.startsWith('brands/'))
    .flatMap(([place, { items }]) => items.map((item) => [place.split('/').slice(1).join('='), item]));

/** the brands munni's countries can meet: one line per kind of business a brand is */
export function entriesOf(index, app) {
  const brands = new Map();
  for (const [type, item] of brandsOf(index)) {
    const regions = regionsOf(item.locationSet);
    // the index puts a country behind a name that several countries use
    const name = (item.tags.name ?? item.tags.brand ?? item.displayName).replace(/ \([^)]*\)$/, '').trim();
    if (!isHome(regions) || !/\p{Script=Latin}/u.test(name)) continue;
    const wikidata = item.tags['brand:wikidata'];
    const id = [app.foldLetters(name), wikidata ?? type].join('|');
    if (!brands.has(id)) brands.set(id, { name, wikidata, regions: new Set(), kinds: new Map(), aliases: new Set() });
    const brand = brands.get(id);
    for (const region of regions) brand.regions.add(region);
    for (const alias of item.matchNames ?? []) if (app.foldLetters(alias) !== app.foldLetters(name)) brand.aliases.add(alias.trim());
    brand.kinds.set(type, item.id);
  }
  return [...brands.values()].flatMap(({ name, wikidata, regions, kinds, aliases }) =>
    mainTypes([...kinds.keys()]).map((type) => ({
      name,
      ...(aliases.size > 0 && { aliases: [...aliases].sort() }),
      regions: regions.has('*') ? ['*'] : [...regions].sort(),
      type,
      origin: 'source',
      refs: [`nsi:${kinds.get(type)}`, ...(wikidata ? [`wikidata:${wikidata}`] : [])],
    })),
  );
}

export const readIndex = () => JSON.parse(readDownload('nsi', 'package', 'dist', 'json', 'nsi.json'));

if (isRun(import.meta.url)) await writeEntries(import.meta.url, (app) => [['entries.jsonl', 'source', entriesOf(readIndex(), app)]]);
