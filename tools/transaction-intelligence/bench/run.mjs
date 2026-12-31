import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BENCH, REPO, openEngine } from './engine.mjs';
import { changesOf, runSet, tableOf } from './score.mjs';
import { findSets, readSet } from './sets.mjs';

const { values: options } = parseArgs({
  options: {
    set: { type: 'string', multiple: true },
    sets: { type: 'string', default: path.join(BENCH, 'sets') },
    mode: { type: 'string', default: 'both' },
    country: { type: 'string' },
    out: { type: 'string', default: path.join(BENCH, 'results', 'last.json') },
    compare: { type: 'string' },
    with: { type: 'string', default: 'app' },
    pack: { type: 'string' },
  },
});

const MODES = { cold: ['cold'], warm: ['warm'], both: ['cold', 'warm'] };

function readAll(engine) {
  const wanted = findSets(options.sets, process.env.MUNNI_BENCH_PRIVATE, REPO).filter(({ name }) => !options.set || options.set.includes(name));
  if (wanted.length === 0) throw new Error('no set to run');
  const sets = wanted.map((found) => ({ ...found, ...readSet(fs.readFileSync(found.file, 'utf8'), engine.isSub) }));
  const refused = sets.filter(({ problems }) => problems.length > 0);
  if (refused.length > 0) throw new Error(refused.map(({ name, problems }) => `${name} is refused:\n${problems.map((problem) => `  ${problem}`).join('\n')}`).join('\n'));
  return sets;
}

async function main() {
  const modes = MODES[options.mode];
  if (!modes) throw new Error('--mode is cold, warm or both');
  // read first: --out may name the same file
  const older = options.compare ? JSON.parse(fs.readFileSync(options.compare, 'utf8')) : null;
  const engine = await openEngine({ order: options.with, ...(options.pack ? { packFile: options.pack } : {}) });
  try {
    const sets = readAll(engine);
    const results = sets.flatMap((set) => modes.map((mode) => runSet(engine, set, mode, options.country)));
    // today's predictor writes what it always wrote, so an older result still compares line by line
    const result = engine.order === 'app' ? { results } : { with: engine.order, results };
    fs.mkdirSync(path.dirname(options.out), { recursive: true });
    fs.writeFileSync(options.out, `${JSON.stringify(result, null, 1)}\n`);
    console.log(result.results.map(tableOf).join('\n\n'));
    if (older) console.log(`\n${changesOf(older, result)}`);
  } finally {
    await engine.close();
  }
}

try {
  await main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
