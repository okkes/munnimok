import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');

function screens(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return screens(full);
    return entry.name.endsWith('.tsx') && !entry.name.includes('.test.') ? [full] : [];
  });
}

/** the class a tag is given, with the words of a constant it is built from */
function classOf(tag: string, file: string): string {
  const named = [...tag.matchAll(/\$\{(\w+)\}/g)].map((found) => new RegExp(`const ${found[1]} =\\s*'([^']*)'`).exec(file)?.[1] ?? '');
  return `${tag} ${named.join(' ')}`;
}

describe('a control that is hidden from the eye', () => {
  it('stands in a positioned row: placed against a box further out, focusing it scrolls that box and the sheet around it slides away', () => {
    const loose: string[] = [];
    let seen = 0;
    for (const file of screens(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const hit of text.matchAll(/className="sr-only"/g)) {
        const before = text.slice(0, hit.index);
        const opened = before.lastIndexOf('<');
        // only what takes the focus is scrolled to: a hidden word or a progress bar is not
        if (!before.startsWith('<input', opened)) continue;
        seen += 1;
        const row = before.slice(before.lastIndexOf('<label'), opened);
        if (!/\brelative\b/.test(classOf(row, text))) loose.push(path.relative(SRC, file).replaceAll('\\', '/'));
      }
    }
    expect(seen).toBeGreaterThan(3);
    expect(loose).toEqual([]);
  });
});
