import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, openApp } from './app.mjs';
import { SORTED_BY, sorted } from './check.mjs';
import { readKnowledge } from './knowledge.mjs';
import { buildPack } from './pack.mjs';
import { creditsOf, reportOf } from './report.mjs';

const { values: options } = parseArgs({
  options: {
    knowledge: { type: 'string', default: path.join(ROOT, 'knowledge') },
    out: { type: 'string', default: path.join(ROOT, 'out') },
    check: { type: 'boolean', default: false },
    sort: { type: 'string', multiple: true },
  },
});

const KIND_OF_FOLDER = { merchants: 'merchant', terms: 'term', types: 'type' };

/** puts a file's lines in order without touching what a line says */
function sortFile(file, app) {
  const kind = KIND_OF_FOLDER[path.basename(path.dirname(path.resolve(file)))] ?? (path.basename(file) === 'processors.jsonl' ? 'processor' : 'source');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line !== '');
  const read = lines.map((line, at) => {
    try {
      return { ...JSON.parse(line), line };
    } catch (error) {
      throw new Error(`${file}:${at + 1}: is not JSON (${error.message})`);
    }
  });
  fs.writeFileSync(file, sorted(read, kind, app).map(({ line }) => `${line}\n`).join(''));
  console.log(`${file}: ${lines.length} lines in the order of "${SORTED_BY[kind]}"`);
}

const asCommitted = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : '');

function run(app) {
  const knowledge = readKnowledge(options.knowledge, app);
  if (knowledge.problems.length > 0) throw new Error(`${knowledge.problems.join('\n')}\n${knowledge.problems.length} to repair; nothing was built`);
  const built = buildPack(knowledge, app);
  const papers = [
    [path.join(options.knowledge, 'REPORT.md'), reportOf(built, knowledge)],
    [path.join(options.knowledge, 'CREDITS.md'), creditsOf(knowledge)],
  ];
  if (options.check) {
    const stale = papers.filter(([file, text]) => asCommitted(file) !== text).map(([file]) => path.basename(file));
    if (stale.length > 0) throw new Error(`${stale.join(' and ')} no longer match the knowledge: run build.mjs and commit them`);
    console.log('every file is right, and the report and the credits match');
    return;
  }
  for (const [file, text] of papers) fs.writeFileSync(file, text);
  fs.mkdirSync(options.out, { recursive: true });
  fs.writeFileSync(path.join(options.out, 'pack.json'), JSON.stringify(built.pack));
  const keys = built.settled.filter(({ answer }) => answer).length;
  console.log(`${path.join(options.out, 'pack.json')}: ${keys} merchant keys from ${built.placed.length} entries, category tree ${built.pack.tree}`);
}

const app = await openApp();
try {
  if (options.sort) for (const file of options.sort) sortFile(file, app);
  else run(app);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
