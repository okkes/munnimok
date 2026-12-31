import fs from 'node:fs';
import path from 'node:path';
import { entryProblems, isVouched, openTree, readFile } from './check.mjs';

const REGION_FILE = /^(?:[a-z]{2}|intl)(?:-[a-z0-9-]+)?\.jsonl$/;
const LANGUAGE_FILE = /^(?:nl|en|tr|de|fr)\.jsonl$/;
const SOURCE_FACTS = ['title', 'url', 'version', 'fetched', 'licence', 'notice', 'types'];

const namesIn = (folder, test = () => true) => (fs.existsSync(folder) ? fs.readdirSync(folder).filter(test).sort() : []);
const jsonl = (name) => name.endsWith('.jsonl');

/** every source file with what kind of entries it holds */
function* filesOf(folder, problems) {
  for (const [part, kind, allowed, like] of [
    ['merchants', 'merchant', REGION_FILE, 'nl.jsonl, nl-shops.jsonl, intl.jsonl'],
    ['terms', 'term', LANGUAGE_FILE, 'nl.jsonl, en.jsonl, tr.jsonl, de.jsonl, fr.jsonl'],
    ['types', 'type', /^[a-z]+\.jsonl$/, 'osm.jsonl'],
  ]) {
    for (const name of namesIn(path.join(folder, part), jsonl)) {
      if (!allowed.test(name)) problems.push(`knowledge/${part}/${name}: the file's name is not one the build knows; it looks like ${like}`);
      yield { file: `knowledge/${part}/${name}`, path: path.join(folder, part, name), kind, name: name.replace('.jsonl', '') };
    }
  }
  const processors = path.join(folder, 'processors.jsonl');
  if (fs.existsSync(processors)) yield { file: 'knowledge/processors.jsonl', path: processors, kind: 'processor', name: 'processors' };
  for (const id of namesIn(path.join(folder, 'sources'))) {
    const entries = path.join(folder, 'sources', id, 'entries.jsonl');
    if (fs.existsSync(entries)) yield { file: `knowledge/sources/${id}/entries.jsonl`, path: entries, kind: 'source', name: id };
  }
}

function readSource(folder, id, systems, problems) {
  const at = `knowledge/sources/${id}/source.json`;
  const own = path.join(folder, 'sources', id);
  let facts;
  try {
    facts = JSON.parse(fs.readFileSync(path.join(own, 'source.json'), 'utf8'));
  } catch (error) {
    problems.push(`${at}: cannot be read (${error.code ?? error.message}); every source has one, with ${SOURCE_FACTS.join(', ')}`);
    return { id };
  }
  for (const field of SOURCE_FACTS) if (typeof facts[field] !== 'string' || facts[field] === '') problems.push(`${at}: field "${field}" is missing`);
  if (facts.types && !systems.has(facts.types)) problems.push(`${at}: field "types": there is no knowledge/types/${facts.types}.jsonl`);
  const notice = facts.notice ? path.join(own, facts.notice) : '';
  if (notice && !fs.existsSync(notice)) problems.push(`${at}: field "notice": there is no file "${facts.notice}" beside it`);
  if (!fs.existsSync(path.join(own, 'README.md'))) problems.push(`knowledge/sources/${id}/README.md: is missing`);
  const noticeText = notice && fs.existsSync(notice) ? fs.readFileSync(notice, 'utf8').replaceAll('\r\n', '\n').trim() : '';
  return { id, unreliable: [], ...facts, noticeText };
}

const keysIn = (files, kind) => files.filter((file) => file.kind === kind).flatMap((file) => file.entries.map(({ entry }) => ({ ...entry, file: file.name })));

function* processorTwins(processors, app) {
  const seen = new Map();
  for (const { name, prefixes } of processors) {
    for (const prefix of Array.isArray(prefixes) ? prefixes : []) {
      const plain = app.plainText(String(prefix));
      if (seen.has(plain) && seen.get(plain) !== name) yield `knowledge/processors.jsonl: field "prefixes": "${prefix}" stands under "${seen.get(plain)}" and under "${name}"; keep one`;
      seen.set(plain, name);
    }
  }
}

/** what a processor is called: its name and the prefixes that are words, not marks ("SQ*" is no name) */
const processorKeysOf = (processors, app) =>
  new Set(processors.flatMap(({ name, prefixes }) => [name, ...[prefixes ?? []].flat().filter((prefix) => /[\p{L}\p{N}]$/u.test(prefix))]).map((text) => app.packKey(String(text))));

/** everything under `knowledge/`, checked. The build uses it only when `problems` is empty */
export function readKnowledge(folder, app) {
  const problems = [];
  const files = [...filesOf(folder, problems)].map((file) => {
    const read = readFile({ ...file, text: fs.readFileSync(file.path, 'utf8') }, app);
    problems.push(...read.problems);
    return { ...file, entries: read.entries };
  });
  const everyName = files.filter(({ kind }) => kind === 'source' || kind === 'merchant').flatMap(({ entries }) => entries.map(({ entry }) => entry));
  const processors = keysIn(files, 'processor');
  const processorKeys = processorKeysOf(processors, app);
  const context = {
    app,
    processorKeys,
    tree: openTree(app.categories, app.isOther),
    knownBusinesses: new Set(everyName.filter((entry) => typeof entry.name === 'string' && isVouched(entry)).map((entry) => app.packKey(entry.name))),
    tradeWords: new Set(keysIn(files, 'term').filter(({ term }) => typeof term === 'string').map(({ term }) => app.foldLetters(term))),
  };
  for (const file of files) for (const entry of file.entries) problems.push(...entryProblems(file, entry, context));

  const systems = new Set(files.filter(({ kind }) => kind === 'type').map(({ name }) => name));
  const sources = namesIn(path.join(folder, 'sources')).map((id) => readSource(folder, id, systems, problems));
  problems.push(...processorTwins(processors, app));
  return {
    problems,
    tree: context.tree,
    merchants: keysIn(files, 'merchant'),
    sourced: keysIn(files, 'source'),
    terms: keysIn(files, 'term'),
    types: keysIn(files, 'type'),
    processors,
    processorKeys,
    sources,
  };
}
