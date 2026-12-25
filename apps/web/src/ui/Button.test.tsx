// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Button } from './Button';

const css = readFileSync(resolve(__dirname, 'styles.css'), 'utf8');
const block = (selector: string): string => {
  const start = css.indexOf(`${selector} {`);
  return css.slice(start, css.indexOf('}', start));
};
const THEMES = { light: block(':root'), dark: block("[data-theme='dark']") };

function token(theme: keyof typeof THEMES, name: string): string {
  const hit = new RegExp(`--m-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(THEMES[theme]) ?? new RegExp(`--m-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(THEMES.light);
  if (!hit) throw new Error(`no colour for --m-${name}`);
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

/** the token a `disabled:<prefix>-…` class of the button names */
const disabledToken = (className: string, prefix: 'bg' | 'text'): string | undefined =>
  new RegExp(`disabled:${prefix}-([a-z0-9-]+)`).exec(className)?.[1];

describe('Button', () => {
  afterEach(cleanup);

  it.each(['primary', 'danger'] as const)('a disabled %s button loses its fill and its text keeps 3:1 against it in light and dark', (variant) => {
    render(
      <Button variant={variant} disabled>
        Go
      </Button>,
    );
    const className = screen.getByRole('button').className;
    const fill = disabledToken(className, 'bg');
    const ink = disabledToken(className, 'text');
    expect(fill).toBeDefined();
    expect(ink).toBeDefined();
    for (const theme of ['light', 'dark'] as const) {
      expect(token(theme, fill!)).not.toBe(token(theme, 'brand'));
      expect(contrast(token(theme, ink!), token(theme, fill!))).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(['primary', 'danger'] as const)('the text of a %s button keeps 4.5:1 against its fill in light and dark', (variant) => {
    render(<Button variant={variant}>Go</Button>);
    const classes = screen.getByRole('button').className.split(/\s+/);
    const fill = classes.find((name) => name.startsWith('bg-'))?.slice(3);
    const ink = classes.find((name) => name.startsWith('text-') && !name.startsWith('text-['))?.slice(5);
    expect(fill).toBeDefined();
    expect(ink).toBeDefined();
    const colour = (theme: 'light' | 'dark', name: string) => (name === 'white' ? '#ffffff' : token(theme, name));
    for (const theme of ['light', 'dark'] as const) {
      expect(contrast(colour(theme, ink!), colour(theme, fill!))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('a disabled outline button dims its text and keeps 3:1 against the page in light and dark', () => {
    render(
      <Button variant="outline" disabled>
        Go
      </Button>,
    );
    const ink = disabledToken(screen.getByRole('button').className, 'text');
    expect(ink).toBeDefined();
    for (const theme of ['light', 'dark'] as const) {
      expect(token(theme, ink!)).not.toBe(token(theme, 'ink'));
      expect(contrast(token(theme, ink!), token(theme, 'bg'))).toBeGreaterThanOrEqual(3);
      expect(contrast(token(theme, ink!), token(theme, 'surface'))).toBeGreaterThanOrEqual(3);
    }
  });
});
