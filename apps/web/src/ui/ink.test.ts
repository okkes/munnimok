import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, 'styles.css'), 'utf8');
const block = (selector: string): string => {
  const start = css.indexOf(`${selector} {`);
  return css.slice(start, css.indexOf('}', start));
};
const THEMES = { light: block(':root'), dark: block("[data-theme='dark']") };
type Theme = keyof typeof THEMES;

function token(theme: Theme, name: string): string {
  const hit = new RegExp(`--m-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(THEMES[theme]);
  if (!hit) throw new Error(`no colour for --m-${name} in ${theme}`);
  return hit[1];
}

const channel = (value: number): number => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((at) => channel(Number.parseInt(hex.slice(at, at + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [one, two] = [luminance(a), luminance(b)];
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
};

/** the grounds a hint, an empty line or a placeholder stands on */
const GROUNDS = ['surface', 'bg', 'bg-2', 'accent-soft'];

const SRC = resolve(__dirname, '..');
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('text colours', () => {
  it('secondary text reads at 4.5:1 on every ground it stands on, in light and dark', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const ground of GROUNDS) {
        expect(contrast(token(theme, 'ink-3'), token(theme, ground)), `${theme} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('no words are set in the faint grey: it marks what is switched off and what only decorates', () => {
    /** the arrow between the two sides of a payment says nothing the tiles beside it do not */
    const decoration = new Set(['features/transactions/MoneyMovement.tsx']);
    const words = sources(SRC).flatMap((path) => {
      const file = relative(SRC, path).replaceAll('\\', '/');
      if (decoration.has(file)) return [];
      const uses = readFileSync(path, 'utf8').match(/(?<!disabled:)(?:placeholder:)?text-ink-4(?![\w/-])/g) ?? [];
      return uses.map((use) => `${file}: ${use}`);
    });
    expect(words).toEqual([]);
  });

  it('a status word reads at 4.5:1 on a card, on the page and on the soft fill of its own tone, in light and dark', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const tone of ['accent', 'negative', 'warning', 'info', 'special']) {
        for (const ground of ['surface', 'bg', 'bg-2', `${tone}-soft`]) {
          expect(contrast(token(theme, tone), token(theme, ground)), `${theme} ${tone} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('words on a filled badge or box take the colour made for a fill: white fails on the light fills of dark mode', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const fill of ['brand', 'accent', 'accent-deep', 'warning']) {
        expect(contrast(token(theme, 'on-brand'), token(theme, fill)), `${theme} on ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(token(theme, 'on-negative'), token(theme, 'negative')), `${theme} on negative`).toBeGreaterThanOrEqual(4.5);
    }
    const fill = '(?:brand|accent|accent-deep|warning|negative|info|special)(?![\\w/-])';
    const whiteOnFill = new RegExp(`bg-${fill}[^'"\`\\n]*text-white|text-white[^'"\`\\n]*bg-${fill}`, 'g');
    const white = sources(SRC).flatMap((path) => (readFileSync(path, 'utf8').match(whiteOnFill) ?? []).map((hit) => `${relative(SRC, path).replaceAll('\\', '/')}: ${hit}`));
    expect(white).toEqual([]);
  });
});

describe('a switch', () => {
  it('that is off still shows: its track stands at 3:1 on a card and under its knob, in light and dark', () => {
    for (const theme of ['light', 'dark'] as const) expect(contrast(token(theme, 'ink-4'), token(theme, 'surface')), theme).toBeGreaterThanOrEqual(3);
    // a track in the page's own fill under a card-coloured knob was all but unseen in the dark theme
    const faint = sources(SRC).filter((path) => /justify-start bg-(?:bg-2|bg|surface|line|line-2)(?![\w-])/.test(readFileSync(path, 'utf8')));
    expect(faint.map((path) => relative(SRC, path).replaceAll('\\', '/'))).toEqual([]);
  });
});
