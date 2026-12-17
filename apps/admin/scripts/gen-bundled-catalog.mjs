// build-time copy of the web app's bundled categories + keywords: admin shares no runtime code with the member app.
// run it after a change there: node apps/admin/scripts/gen-bundled-catalog.mjs (a test fails while the copy is behind)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

// both files carry one JSON object per line — extract them verbatim
const rows = (source) =>
  [...source.matchAll(/^\s*(\{".*\}),?\s*$/gm)].map((m) => JSON.parse(m[1]));

const unquote = (literal) => literal.slice(1, -1).replaceAll(/\\(.)/g, '$1');
const namesOf = (lang) =>
  new Map(
    [...read(`../../web/src/i18n/${lang}.ts`).matchAll(/^\s*'(cat\.\w+)':\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"),/gm)].map((m) => [m[1], unquote(m[2])]),
  );

export function bundledCatalog() {
  const words = { en: namesOf('en'), nl: namesOf('nl'), tr: namesOf('tr') };
  const named = (key, lang) => {
    const name = words[lang].get(key);
    if (!name) throw new Error(`no ${lang} name for ${key}`);
    return name;
  };
  const categories = rows(read('../../web/src/domain/categories.ts')).map((cat) => ({
    ...cat,
    names: { en: named(cat.nameKey, 'en'), nl: named(cat.nameKey, 'nl'), tr: named(cat.nameKey, 'tr') },
  }));
  return { categories, keywords: rows(read('../../web/src/domain/keyword-categories.ts')) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const catalog = bundledCatalog();
  mkdirSync(new URL('../src/generated', import.meta.url), { recursive: true });
  writeFileSync(new URL('../src/generated/bundledCatalog.json', import.meta.url), `${JSON.stringify(catalog, null, 1)}\n`);
  console.log(`${catalog.categories.length} categories, ${catalog.keywords.length} keyword rules`);
}
