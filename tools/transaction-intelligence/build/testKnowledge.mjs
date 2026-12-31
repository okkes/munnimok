import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sorted } from './check.mjs';
import { readKnowledge } from './knowledge.mjs';

const KIND = { merchants: 'merchant', terms: 'term', types: 'type', sources: 'source' };

export const shop = (name, cat = 'groceries', more = {}) => ({ name, regions: ['NL'], cat, mixed: false, origin: 'curated', ...more });
export const term = (word, match, cat, more = {}) => ({ term: word, match, cat, origin: 'curated', ...more });
export const listed = (name, type, more = {}) => ({ name, regions: ['NL'], type, origin: 'source', refs: ['fix:1'], ...more });

/** a folder of made-up knowledge, by path under it: a list of entries (written in the file's order) or a text as it is */
export function writeKnowledge(files, app) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'munni-knowledge-test-'));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(folder, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const kind = KIND[name.split('/')[0]] ?? 'processor';
    fs.writeFileSync(file, Array.isArray(content) ? sorted(content, kind, app).map((entry) => `${JSON.stringify(entry)}\n`).join('') : content);
  }
  return folder;
}

export function knowledgeOf(files, app) {
  const folder = writeKnowledge(files, app);
  try {
    return readKnowledge(folder, app);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** a source folder with everything the build asks of one */
export const sourceFolder = (entries, facts = {}) => ({
  'sources/fix/entries.jsonl': entries,
  'sources/fix/README.md': '# Made up',
  'sources/fix/NOTICE': 'Copyright nobody',
  'sources/fix/source.json': JSON.stringify({ title: 'Made up', url: 'https://example.org', version: '1', fetched: '2026-12-31', licence: 'CC0-1.0', notice: 'NOTICE', types: 'osm', ...facts }),
});
