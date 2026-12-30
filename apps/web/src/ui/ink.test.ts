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

  it('nothing a person can read or press is faded: past is said by a word, a flat card or its section, off by the control itself', () => {
    /** what may stand back, per file: how many, and why it says nothing or cannot be pressed */
    const fades: Record<string, [number, string]> = {
      'features/budgets/BudgetFormScreen.tsx': [1, 'a category another budget holds: its box is disabled'],
      'features/categories/ManageCategoriesScreen.tsx': [2, 'while a category is dragged: a place it cannot go, and the one it came from'],
      'features/connectors/SpacePicker.tsx': [1, 'a space that cannot be unticked'],
      'features/currency/NotCountedNote.tsx': [1, 'the note on the brand card, measured there'],
      'features/events/EventAttachScreen.tsx': [1, 'the box of a payment another event holds: disabled'],
      'features/events/EventPickList.tsx': [1, 'an event that cannot be picked: disabled, and it says why'],
      'features/home/HomeScreen.tsx': [5, 'the small words of the brand card, measured there'],
      'features/navigation/NavigationSettingsScreen.tsx': [1, 'the whole editor for a person who only reads'],
      'features/overview/PeriodsScreen.tsx': [1, 'a line of the legend'],
      'features/pictures/ImageSearchSheet.tsx': [1, 'the picture being fetched'],
      'features/recurring/RecurringYearChart.tsx': [1, 'a line of the legend'],
      'features/review/ReviewReimbursements.tsx': [1, 'a row that is disabled'],
      'features/review/ReviewScreen.tsx': [1, 'a row that is disabled'],
      'features/spaces/SpaceNameText.tsx': [1, 'the bar that stands where a name is still read'],
      'features/transactions/TxFormSheet.tsx': [1, 'a row that is disabled'],
      'features/trends/GraphEditorSheet.tsx': [1, 'a tick that cannot be changed'],
      'ui/IconPicker.tsx': [1, 'an icon that is taken'],
      'ui/Switch.tsx': [1, 'a switch that is disabled'],
    };
    const found: Record<string, number> = {};
    for (const path of sources(SRC)) {
      // a state's own fade (disabled:, active:, group-hover:) is never that of a row at rest; 0 is hidden, not faint
      const uses = readFileSync(path, 'utf8').match(/(?<![\w:-])(?:opacity-(?!0\b|100\b)\d+|grayscale)(?![\w-])/g) ?? [];
      if (uses.length > 0) found[relative(SRC, path).replaceAll('\\', '/')] = uses.length;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(fades).map(([file, [uses]]) => [file, uses])));
  });

  it('a row that is past keeps the ink of a live one', () => {
    const past = '(?:archived|revoked|ended|hidden|paidAt|settled|snoozed|inactive|past|closed)';
    const lighter = new RegExp(`\\b${past}\\b[^?\\n]{0,20}\\? '[^']*text-ink-[34]|=== 'active' \\? 'text-ink' : '[^']*text-ink-[34]`, 'g');
    const rows = sources(SRC).flatMap((path) => (readFileSync(path, 'utf8').match(lighter) ?? []).map((hit) => `${relative(SRC, path).replaceAll('\\', '/')}: ${hit}`));
    expect(rows).toEqual([]);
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
