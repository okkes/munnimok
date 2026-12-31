import fs from 'node:fs';
import path from 'node:path';

const ACCOUNT_NUMBER = /\b[a-z]{2}\d{2}(?:\s?[a-z0-9]{4}){2,7}|\d{9,}/i;
const E_MAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

const isText = (value) => typeof value === 'string' && value.length > 0;
const isTextList = (value) => Array.isArray(value) && value.length > 0 && value.every(isText);

function* textsIn(value) {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object') for (const inner of Object.values(value)) yield* textsIn(inner);
}

/** a problem names the field and the rule, never the value: a private set's file is refused in the same words */
function* rowProblems(row, seen, isSub) {
  for (const field of ['id', 'merchant', 'expect', 'origin']) if (!isText(row[field])) yield `missing field "${field}"`;
  if (typeof row.description !== 'string') yield 'missing field "description"';
  if (!Number.isSafeInteger(row.amountCents) || row.amountCents === 0) yield 'field "amountCents" is no whole number other than 0';
  if (!isTextList(row.tags)) yield 'missing field "tags"';
  if (row.role !== undefined && row.role !== 'history') yield 'field "role" can only say "history"';
  if (row.role === 'history' && !/^\d{4}-\d{2}-\d{2}$/.test(row.date ?? '')) yield 'an earlier payment needs a "date"';
  if (isText(row.expect) && !isSub(row.expect)) yield 'unknown category in "expect"';
  if (row.accept !== undefined && !(isTextList(row.accept) && row.accept.every(isSub))) yield 'unknown category in "accept"';
  if (isText(row.id)) {
    if (seen.has(row.id)) yield 'duplicate id';
    seen.add(row.id);
  }
}

function* lineProblems(record, first, seen, isSub) {
  if (first && !isText(record.set)) yield 'the first line is no header ({"set": ...})';
  if (!first) yield* rowProblems(record, seen, isSub);
  const texts = [...textsIn(record)];
  if (texts.some((text) => ACCOUNT_NUMBER.test(text))) yield 'something that looks like an account number';
  if (texts.some((text) => E_MAIL.test(text))) yield 'something that looks like an e-mail address';
}

function parsed(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** the header and the rows of a set, or what is wrong with it and on which line */
export function readSet(text, isSub) {
  const problems = [];
  const records = [];
  const seen = new Set();
  for (const [at, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const record = parsed(line);
    const found = record ? [...lineProblems(record, records.length === 0, seen, isSub)] : ['not a JSON object'];
    problems.push(...found.map((problem) => `line ${at + 1}: ${problem}`));
    records.push(record);
  }
  const [header, ...rows] = records;
  if (rows.length === 0 && problems.length === 0) problems.push('line 1: the set has no payments');
  return { header, rows, problems };
}

const setFiles = (folder) =>
  fs
    .readdirSync(folder)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
    .map((name) => path.join(folder, name));

const inside = (folder, parent) => {
  const way = path.relative(fs.realpathSync(parent), fs.realpathSync(folder));
  return way === '' || (!way.startsWith('..') && !path.isAbsolute(way));
};

/** every set there is: the repository's by name, those of the private folder by number only */
export function findSets(publicFolder, privateFolder, repo) {
  const open = setFiles(publicFolder).map((file) => ({ name: path.basename(file, '.jsonl'), file, isPrivate: false }));
  if (!privateFolder) return open;
  if (!fs.existsSync(privateFolder)) throw new Error('MUNNI_BENCH_PRIVATE names a folder that is not there');
  if (inside(privateFolder, repo)) throw new Error('MUNNI_BENCH_PRIVATE names a folder inside the repository');
  return [...open, ...setFiles(privateFolder).map((file, at) => ({ name: `private-${at + 1}`, file, isPrivate: true }))];
}
