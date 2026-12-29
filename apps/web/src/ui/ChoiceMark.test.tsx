// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChoiceMark, TickInput } from './ChoiceMark';

const markOf = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-mark]')!;

describe('the mark in front of a choice', () => {
  afterEach(cleanup);

  it('is a square where several can be picked: empty, checked, or a dash for a partly picked group', () => {
    const { container, rerender } = render(<ChoiceMark of="several" on={false} />);
    expect(markOf(container).dataset).toMatchObject({ mark: 'several', tick: 'off' });
    expect(markOf(container).className).toContain('rounded-md');
    expect(markOf(container).className).not.toContain('rounded-full');
    expect(markOf(container).querySelector('.mdi')).toBeNull();
    rerender(<ChoiceMark of="several" on />);
    expect(markOf(container).dataset.tick).toBe('checked');
    expect(markOf(container).querySelector('.mdi-check')).toBeTruthy();
    rerender(<ChoiceMark of="several" on="half" />);
    expect(markOf(container).dataset.tick).toBe('half');
    expect(markOf(container).querySelector('.mdi-minus')).toBeTruthy();
  });

  it('is round where exactly one can be picked', () => {
    const { container, rerender } = render(<ChoiceMark of="one" on={false} />);
    expect(markOf(container).dataset).toMatchObject({ mark: 'one', tick: 'off' });
    expect(markOf(container).querySelector('.mdi-radiobox-blank')).toBeTruthy();
    rerender(<ChoiceMark of="one" on />);
    expect(markOf(container).dataset.tick).toBe('checked');
    expect(markOf(container).querySelector('.mdi-radiobox-marked')).toBeTruthy();
  });

  it('says nothing itself: the control around it states what is picked', () => {
    render(
      <button aria-pressed>
        <ChoiceMark of="several" on />
        Rent
      </button>,
    );
    expect(screen.getByRole('button', { name: 'Rent', pressed: true }).querySelector('[data-mark]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('over a checkbox leaves the box its name, its state and its tap', () => {
    const onChange = vi.fn();
    const { container } = render(
      <label>
        <TickInput data-testid="tick" checked={false} onChange={onChange} />
        Groceries
      </label>,
    );
    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Groceries' });
    expect(box.checked).toBe(false);
    expect(markOf(container).dataset.tick).toBe('off');
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

const SRC = path.resolve(__dirname, '..');
function screens(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return screens(full);
    return entry.name.endsWith('.tsx') && !entry.name.includes('.test.') ? [full] : [];
  });
}

/** a class list that draws a small box or ring with an edge of its own */
const drawsSmallBox = (classes: string): boolean =>
  /(?:^|\s)[hw]-[456](?=\s|$)/.test(classes) &&
  /(?:^|\s)rounded(?:-\S+)?(?=\s|$)/.test(classes) &&
  /(?:^|\s)border(?:-2)?(?=\s|$)/.test(classes);

describe('every choice wears the shared mark', () => {
  it('no screen draws a mark by hand or with an icon of its own', () => {
    /** neither is a choice's mark: where a captcha was tapped, and the lock of a source another subject holds */
    const notAChoice = new Set(['features/connectors/ChallengeCard.tsx: box', 'features/planning/AddSourceSheet.tsx: box']);
    const drawn = screens(SRC).flatMap((full) => {
      const file = path.relative(SRC, full).replaceAll('\\', '/');
      if (file === 'ui/ChoiceMark.tsx') return [];
      const text = readFileSync(full, 'utf8');
      const icons = text.match(/['"](?:radiobox|checkbox)-[\w-]+['"]/g) ?? [];
      const boxes = (text.match(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g) ?? []).filter((literal) => drawsSmallBox(literal.slice(1, -1)));
      return [...icons, ...boxes.map(() => 'box')].map((what) => `${file}: ${what}`);
    });
    expect(drawn.filter((hit) => !notAChoice.has(hit))).toEqual([]);
  }, 30_000);
});
