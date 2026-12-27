// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { wordsClear } from './frame';
import { Line } from './Line';
// harness registers RTL cleanup between tests
import '@/test/harness';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const values = [-200, -100, 0, 150, 300, 250, 400, 500, 450, 600, 700, 650];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderAt(width: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  const view = render(<Line testId="worth" values={values} labels={MONTHS} />);
  return { svg: screen.getByTestId('worth'), unmount: view.unmount };
}

function distinct(svg: Element, selector: string, attribute: string): string[] {
  const found = [...new Set([...svg.querySelectorAll(selector)].map((el) => el.getAttribute(attribute) ?? ''))];
  found.sort((a, b) => a.localeCompare(b));
  return found;
}

const axisWords = (svg: Element) =>
  [...svg.querySelectorAll('text')].map((el) => ({
    at: Number(el.getAttribute('x')),
    text: el.textContent ?? '',
    anchor: (el.getAttribute('text-anchor') ?? 'middle') as 'start' | 'middle' | 'end',
  }));

describe('Line (the net-worth line on Trends)', () => {
  it('draws the line, the dot on the newest value, a dashed zero line where the values cross it, and nothing without values', () => {
    const { svg } = renderAt(320);
    expect(svg.querySelectorAll('path')).toHaveLength(1);
    expect(svg.querySelector('line')?.getAttribute('stroke-dasharray')).toBe('4 3');
    expect(svg.querySelectorAll('circle')).toHaveLength(1);
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    const { container } = render(<Line values={[]} />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('the dot on the newest value stands whole inside the picture at a phone and a desktop width, also when that value is the highest or the lowest', () => {
    for (const width of [300, 1100]) {
      for (const newest of [650, 5000, -5000]) {
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
        const { unmount } = render(<Line testId="worth" values={[...values.slice(0, -1), newest]} labels={MONTHS} />);
        const svg = screen.getByTestId('worth');
        const [, , right, bottom] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number);
        const [cx, cy, r] = ['cx', 'cy', 'r'].map((name) => Number(svg.querySelector('circle')?.getAttribute(name)));
        expect(cx + r).toBeLessThanOrEqual(right);
        expect(cy - r).toBeGreaterThanOrEqual(0);
        expect(cy + r).toBeLessThanOrEqual(bottom);
        // still at the edge, where the newest value belongs
        expect(right - cx).toBeLessThan(8);
        // the line ends in its dot
        expect(svg.querySelector('path')?.getAttribute('d')).toContain(`L${cx.toFixed(1)},${cy.toFixed(1)}`);
        unmount();
      }
    }
  });

  it('#822: at a phone width and a desktop width the line and the dot keep their sizes and the words grow a little; the wide one is a little taller, not three times', () => {
    const narrow = renderAt(300);
    const phone = {
      fonts: distinct(narrow.svg, '[font-size]', 'font-size'),
      strokes: distinct(narrow.svg, '[stroke-width]', 'stroke-width'),
      dots: distinct(narrow.svg, 'circle', 'r'),
    };
    expect(phone.fonts).toEqual(['8.5']);
    const phoneHeight = Number(narrow.svg.getAttribute('height'));
    expect(narrow.svg.getAttribute('viewBox')).toBe(`0 0 300 ${phoneHeight}`);
    narrow.unmount();
    const wide = renderAt(1100);
    expect(wide.svg.getAttribute('viewBox')).toMatch(/^0 0 1100 /);
    expect({
      fonts: distinct(wide.svg, '[font-size]', 'font-size'),
      strokes: distinct(wide.svg, '[stroke-width]', 'stroke-width'),
      dots: distinct(wide.svg, 'circle', 'r'),
    }).toEqual({ ...phone, fonts: ['11.5'] });
    expect(Number(wide.svg.getAttribute('height'))).toBeGreaterThan(phoneHeight);
    expect(Number(wide.svg.getAttribute('height'))).toBeLessThan(phoneHeight * 2);
  });

  it('#822: a wide line names at least as many periods as a narrow one, the first and the last at the edges, none touching', () => {
    const narrow = renderAt(160);
    const few = axisWords(narrow.svg);
    expect(wordsClear(few, 8.5)).toBe(true);
    expect(few.length).toBeLessThan(MONTHS.length);
    expect([few[0].text, few[0].anchor, few.at(-1)?.text, few.at(-1)?.anchor]).toEqual(['Jan', 'start', 'Dec', 'end']);
    narrow.unmount();
    const wide = renderAt(1100);
    const many = axisWords(wide.svg);
    expect(wordsClear(many, 11.5)).toBe(true);
    expect(many.map((word) => word.text)).toEqual(MONTHS);
  });

  it('#822: without an observer and with nothing laid out it still draws, in the phone frame', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { svg } = renderAt(0);
    expect(svg.getAttribute('viewBox')).toBe('0 0 320 156');
    expect(svg.querySelectorAll('path')).toHaveLength(1);
  });
});
