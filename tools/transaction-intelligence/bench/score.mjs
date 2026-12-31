const OPEN = 'uncategorized';
export const OUTCOMES = ['exact', 'main', 'wrong', 'open'];
const MISTAKES_SHOWN = 20;

/** the four outcomes of docs/transaction-intelligence/knowledge-pack.md */
export function outcomeOf(row, given, mainOf) {
  if (given === row.expect || row.accept?.includes(given)) return 'exact';
  if (given === OPEN) return 'open';
  return row.expect !== OPEN && mainOf(given) === mainOf(row.expect) ? 'main' : 'wrong';
}

const count = (answers) => {
  const totals = { payments: answers.length, exact: 0, main: 0, wrong: 0, open: 0, filled: 0 };
  for (const { outcome, given } of answers) {
    totals[outcome] += 1;
    if (given !== OPEN) totals.filled += 1;
  }
  return totals;
};

const byName = ([a], [b]) => (a < b ? -1 : Number(a > b));

function perGroup(answers, groupsOf) {
  const groups = new Map();
  for (const answer of answers) for (const group of groupsOf(answer)) groups.set(group, [...(groups.get(group) ?? []), answer]);
  return Object.fromEntries([...groups].sort(byName).map(([group, own]) => [group, count(own)]));
}

const perTag = (answers) => perGroup(answers, ({ tags }) => tags);
/** who gave the answer, where the engine tells: a wrong answer weighs differently from a source than from a keyword */
const perWay = (answers) => perGroup(answers, ({ way }) => (way ? [way] : []));

function mistakesOf(answers) {
  const mistakes = new Map();
  for (const { outcome, expect, given } of answers) {
    if (outcome !== 'main' && outcome !== 'wrong') continue;
    const key = `${expect} → ${given}`;
    mistakes.set(key, (mistakes.get(key) ?? 0) + 1);
  }
  const ranked = [...mistakes].sort(byName);
  ranked.sort((a, b) => b[1] - a[1]);
  return ranked.slice(0, MISTAKES_SHOWN).map(([mistake, times]) => ({ mistake, times }));
}

/** cold: an empty memory. Warm: the set's earlier payments, those of the asked merchant left out */
export function runSet(engine, set, mode, country) {
  engine.speaksFor(country ?? set.header.country);
  const known = mode === 'warm' ? engine.remember(set.rows.filter((row) => row.role === 'history')) : new Map();
  const answers = set.rows
    .filter((row) => row.role !== 'history')
    .map((row) => {
      const memory = new Map(known);
      memory.delete(engine.merchantKey(row.merchant));
      const given = engine.answer(row, memory);
      const way = engine.order && engine.order !== 'app' ? engine.way(row, memory) : undefined;
      return { id: row.id, expect: row.expect, given, outcome: outcomeOf(row, given, engine.mainOf), tags: row.tags, way };
    });
  const total = count(answers);
  // a set of real payments leaves this function as totals and nothing else: a tag or a pair of categories can point at one payment
  if (set.isPrivate) return { set: set.name, mode, private: true, total };
  return {
    set: set.name,
    mode,
    about: set.header.set,
    total,
    tags: perTag(answers),
    ...(answers.some(({ way }) => way) ? { ways: perWay(answers) } : {}),
    mistakes: mistakesOf(answers),
    answers: answers.map(({ id, expect, given, outcome, way }) => ({ id, expect, given, outcome, ...(way ? { way } : {}) })),
  };
}

const COLUMNS = ['payments', 'exact', 'main', 'wrong', 'open', 'filled'];
const wrongShare = (totals) => (totals.filled === 0 ? '-' : `${((100 * totals.wrong) / totals.filled).toFixed(1)}%`);
const line = (name, cells) => [name.padEnd(16), ...cells.map((cell) => String(cell).padStart(9))].join('').trimEnd();
const row = (name, totals) => line(name, [...COLUMNS.map((column) => totals[column]), wrongShare(totals)]);

export function tableOf(result) {
  const lines = [`## ${result.set} (${result.mode})`];
  lines.push(result.private ? 'A private set: totals only.' : result.about, '');
  lines.push(line('', [...COLUMNS, 'wrong/f.']), row('all', result.total));
  for (const [tag, totals] of Object.entries(result.tags ?? {})) lines.push(row(`  ${tag}`, totals));
  if (result.ways) lines.push('', 'Who gave the answer:', ...Object.entries(result.ways).map(([way, totals]) => row(`  ${way}`, totals)));
  if (result.mistakes?.length) lines.push('', 'Most frequent mistakes (expected → given):', ...result.mistakes.map(({ mistake, times }) => `  ${times} × ${mistake}`));
  return lines.join('\n');
}

const signed = (from, to) => `${from} → ${to} (${to >= from ? '+' : ''}${to - from})`;

export function changesOf(before, after) {
  const lines = [];
  for (const now of after.results) {
    const then = before.results.find((result) => result.set === now.set && result.mode === now.mode);
    lines.push(`## ${now.set} (${now.mode}), compared`);
    if (!then) {
      lines.push('not in the older result');
      continue;
    }
    lines.push(...COLUMNS.map((column) => `${column.padEnd(9)} ${signed(then.total[column], now.total[column])}`));
    const old = new Map((then.answers ?? []).map((answer) => [answer.id, answer]));
    for (const answer of now.answers ?? []) {
      const was = old.get(answer.id);
      if (was && was.given !== answer.given) lines.push(`  ${answer.id}: ${was.given} (${was.outcome}) → ${answer.given} (${answer.outcome}), expected ${answer.expect}`);
    }
  }
  return lines.join('\n');
}
