// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_CATEGORIES, LOCKED_MAIN_IDS } from './categories';
import { isOtherSub } from './catalog';
import { en } from '@/i18n/en';

/** the server answers receipts from its own copy of the list; a built-in added, moved or renamed here without it fails */
const FILE = path.resolve(__dirname, '../../../../server/src/Munni.Api/Shopping/reader-categories.json');

interface ReaderSub {
  key: string;
  name: string;
  other?: boolean;
  about?: string;
}

interface ReaderFile {
  rules: number;
  mains: { key: string; name: string; subs: ReaderSub[] }[];
}

const file = JSON.parse(readFileSync(FILE, 'utf8')) as ReaderFile;
const english = en as Record<string, string>;

const readerMains = BUILTIN_CATEGORIES.filter(
  (cat) => cat.isParent && !cat.hidden && cat.txTypes.includes('expense') && !LOCKED_MAIN_IDS.has(cat.id),
);
const subsOf = (mainId: string) => BUILTIN_CATEGORIES.filter((cat) => cat.parentId === mainId && !cat.hidden);

describe('the reader list on the server', () => {
  it('holds every everyday expense main with its subs, each Other marked, and nothing of the bookkeeping', () => {
    const expected = readerMains.flatMap((main) => subsOf(main.id).map((sub) => `${main.id}/${sub.id}/${isOtherSub(sub)}`)).sort();
    const listed = file.mains.flatMap((main) => main.subs.map((sub) => `${main.key}/${sub.key}/${!!sub.other}`)).sort();

    expect(listed).toEqual(expected);
    expect(file.mains.map((main) => main.key).sort()).toEqual(readerMains.map((main) => main.id).sort());
  });

  it('names each main and sub as the English app does', () => {
    for (const main of file.mains) {
      const builtin = BUILTIN_CATEGORIES.find((cat) => cat.id === main.key)!;
      expect(main.name, main.key).toBe(english[builtin.nameKey]);
      for (const sub of main.subs) {
        expect(sub.name, sub.key).toBe(english[BUILTIN_CATEGORIES.find((cat) => cat.id === sub.key)!.nameKey]);
      }
    }
  });

  it('closes every main with exactly one Other', () => {
    for (const main of file.mains) {
      expect(main.subs.filter((sub) => sub.other).map((sub) => sub.key), main.key).toEqual([main.subs.at(-1)!.key]);
    }
  });
});
