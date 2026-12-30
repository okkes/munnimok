// The wizard page is one file; these read it the way a browser would meet it.
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const html = readFileSync(new URL('../setup/index.html', import.meta.url), 'utf8');
const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const selectors = css
  .split('}')
  .map((rule) => rule.split('{')[0])
  .flatMap((list) => list.split(','))
  .map((selector) => selector.trim())
  .filter((selector) => selector && !selector.startsWith('@'));

test('#860: the platform card asks for the night\'s hour (every hour of the day) and the days kept, shows the folder without letting it be typed in, names the NAS\'s clock, and asks before fewer days are saved', () => {
  const hours = /<select id="in-backup-hour">([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
  assert.deepEqual([...hours.matchAll(/<option value="(\d+)">(\d\d):00<\/option>/g)].map((m) => [Number(m[1]), Number(m[2])]), Array.from({ length: 24 }, (_, h) => [h, h]));
  assert.match(html, /<input type="number" id="in-backup-keep" min="1" max="365" step="1"/);
  assert.match(html, /<input type="text" id="in-backup-folder" readonly/);
  assert.match(html, /on the NAS's own clock<\/b> \(<span id="nas-clock">/);
  assert.match(html, /reaches a stack with <b>its next deploy<\/b>/, 'the card says what applies a change');
  const save = /getElementById\('btn-platform-save'\)\?\.addEventListener\('click', async \(\) => \{([\s\S]*?)\n\}\);/.exec(html)?.[1] ?? '';
  assert.match(save, /typed\.days < was && !confirm\(/, 'fewer days are asked about before anything is sent');
  assert.ok(save.indexOf('!confirm(') < save.indexOf('await savePlatformConfig('), 'the question comes before the save');
  assert.match(html, /Removed backups cannot be brought back\./);
  assert.match(html, /Days kept must be a whole number from 1 to 365\./);
});

test('#625: a state the stepper puts on a step as a class has no rule of its own — a to-do LIST once restyled every step that was "todo"', () => {
  const states = /const chips = \{([^}]*)\}/.exec(html)?.[1].match(/\b[a-z]+(?=:)/g) ?? [];
  assert.deepEqual(states, ['done', 'progress', 'todo', 'none'], 'the stepper names its states in `chips`');
  for (const state of states) {
    const bare = new RegExp(String.raw`(^|[\s>+~])\.${state}(?![\w-])`);
    const hits = selectors.filter((selector) => bare.test(selector));
    assert.deepEqual(hits, [], `.${state} is styled on its own; scope the rule to its component (ul.${state}, .step.${state})`);
  }
});
