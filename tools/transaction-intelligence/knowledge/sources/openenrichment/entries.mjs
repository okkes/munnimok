import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRun, readDownload, writeEntries } from '../../../build/sourceTools.mjs';

const DATA = ['openenrichment', 'src', 'public', 'data'];

/** records whose category here is not what a payment to them is in munni, though their neighbours' is */
const NOT_AS_FILED = new Set([
  'Ardour', // a restaurant among the hotels
  'Google', // shops, storage, video and films under one name
  'Google Cloud',
  'LinkedIn', // a membership among the apps
  'Patreon', // gifts to makers among the apps
  'Porkbun', // internet domains among the web shops
  'Spotify', // streaming among the apps
  'X', // a single letter
]);
// a prefix of two letters and a space also begins real names
const NO_MARK = /^[\s]*$/;

/** rows of a CSV file with quoted fields, as objects by the names in its first line */
export function rowsOf(csv) {
  const rows = [[]];
  for (const [, quoted, plain, end] of csv.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows.at(-1).push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    if (end !== ',' && end !== '') rows.push([]);
  }
  const [head, ...body] = rows.filter((row) => row.some((field) => field !== ''));
  return body.map((row) => Object.fromEntries(head.map((name, at) => [name, row[at] ?? ''])));
}

export function processorsOf(csv) {
  const byName = new Map();
  for (const { code, separator, name } of rowsOf(csv)) {
    if (NO_MARK.test(separator)) continue;
    byName.set(name, [...(byName.get(name) ?? []), code + separator]);
  }
  return [...byName].map(([name, prefixes]) => ({
    name,
    prefixes,
    shows: 'after',
    origin: 'source',
    refs: prefixes.map((prefix) => `openenrichment:global/processors/${prefix.slice(0, -1)}`),
  }));
}

/** the merchants with their own category as the type. Never the statement examples: they come from people's accounts */
export function merchantsOf(csv, categoriesCsv, isProcessor) {
  const categories = new Map(rowsOf(categoriesCsv).map(({ id, name }) => [id, name]));
  return rowsOf(csv)
    .filter(({ name, category_id: category }) => !NOT_AS_FILED.has(name) && categories.has(category) && !isProcessor(name))
    .map(({ name, id, category_id: category }) => ({ name, regions: ['*'], type: categories.get(category), origin: 'source', refs: [`openenrichment:${id}`] }));
}

if (isRun(import.meta.url)) {
  await writeEntries(import.meta.url, (app) => {
    const processors = processorsOf(readDownload(...DATA, 'global', 'payment_processors.csv'));
    const shared = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'processors.jsonl');
    const lines = fs.existsSync(shared) ? fs.readFileSync(shared, 'utf8').split(/\r?\n/).filter(Boolean) : [];
    // the lines people and models wrote stay as they are
    const others = lines.map((line) => JSON.parse(line)).filter(({ origin }) => origin !== 'source');
    const names = new Set([...processors, ...others].map(({ name }) => app.packKey(name)));
    const merchants = merchantsOf(readDownload(...DATA, 'global', 'merchants.csv'), readDownload(...DATA, 'categories.csv'), (name) => names.has(app.packKey(name)));
    return [['entries.jsonl', 'source', merchants], ['../../processors.jsonl', 'processor', [...others, ...processors]]];
  });
}
