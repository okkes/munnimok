// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bars, barSlots } from './Bars';
import { wordSize, wordsClear } from './frame';
// harness registers RTL cleanup between tests
import '@/test/harness';

describe('Bars (user 2026-10-08: numbers on top, a pick with a ring)', () => {
  it('writes every value label above its bar and rings the selected one', () => {
    const onSelect = vi.fn();
    render(
      <Bars
        testId="b"
        values={[1000, 0, 2500]}
        valueLabels={['€10', '€0', '€25']}
        labels={['Jan', '', 'Mar']}
        hollowLast
        selectedIndex={2}
        onSelect={onSelect}
      />,
    );
    const texts = [...screen.getByTestId('b').querySelectorAll('text')].map((node) => node.textContent);
    expect(texts).toEqual(['€10', 'Jan', '€0', '€25', 'Mar']);
    const bar = screen.getByTestId('b-bar-2');
    const rect = bar.querySelectorAll('rect');
    const label = bar.querySelector('text')!;
    expect(Number(label.getAttribute('y'))).toBeLessThan(Number(rect[1].getAttribute('y')));
    expect(screen.getByTestId('b-selected')).toBeTruthy();
    expect(screen.getByTestId('b-bar-0').querySelectorAll('rect')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('b-bar-0'));
    expect(onSelect).toHaveBeenCalledWith(0);
  });

  it('#785: a picked period with nothing in it gets a mark on the baseline, no ring; a chart without a bar marks every period', () => {
    render(<Bars testId="z" values={[1000, 0]} selectedIndex={1} />);
    const picked = screen.getByTestId('z-bar-1').querySelectorAll('rect');
    expect(picked).toHaveLength(1);
    expect(picked[0].getAttribute('height')).toBe('2');
    expect(picked[0].getAttribute('fill')).toBe('var(--m-ink-2)');

    render(<Bars testId="e" values={[0, 0, 0]} selectedIndex={2} />);
    const marks = [0, 1, 2].map((i) => screen.getByTestId(`e-bar-${i}`).querySelectorAll('rect'));
    expect(marks.map((rects) => rects.length)).toEqual([1, 1, 1]);
    expect(marks.map((rects) => rects[0].getAttribute('fill'))).toEqual(['var(--m-line)', 'var(--m-line)', 'var(--m-ink-2)']);
    expect(marks.map((rects) => rects[0].getAttribute('height'))).toEqual(['2', '2', '2']);
  });

  it('#375: the dashed reference line names itself at its right end — above it, or under it when it runs along the top', () => {
    render(<Bars testId="lim" values={[500, 1500]} average={1000} averageLabel="Budget €10.00" />);
    const line = screen.getByTestId('lim-average');
    const label = screen.getByTestId('lim-average-label');
    expect(label.textContent).toBe('Budget €10.00');
    expect(label.getAttribute('text-anchor')).toBe('end');
    expect(Number(line.getAttribute('y1')) - Number(label.getAttribute('y')) - 9 * 0.2).toBeGreaterThanOrEqual(4.5);
    render(<Bars testId="top" values={[100, 200]} average={1000} averageLabel="Budget €10.00" />);
    expect(Number(screen.getByTestId('top-average-label').getAttribute('y'))).toBeGreaterThan(Number(screen.getByTestId('top-average').getAttribute('y1')));
  });

  it('#375 r3: the words of the line label carry no outline of their own — the halo is a copy drawn under them', () => {
    render(<Bars testId="halo" values={[500, 1500]} average={1000} averageLabel="Budget €10.00" />);
    const label = screen.getByTestId('halo-average-label');
    expect(label.getAttribute('stroke')).toBeNull();
    const halo = label.previousElementSibling;
    expect(halo?.textContent).toBe('Budget €10.00');
    expect(halo?.getAttribute('stroke')).toBe('var(--m-surface)');
    expect(halo?.getAttribute('aria-hidden')).toBe('true');
    expect([halo?.getAttribute('x'), halo?.getAttribute('y')]).toEqual([label.getAttribute('x'), label.getAttribute('y')]);
  });

  it('no value word stands on the dashed average line, at a phone and a desktop width; each stays right over its own bar', () => {
    // from far under the average to far over it, close steps around it
    const spent = [100, 700, 800, 850, 900, 950, 1000, 1050, 1100, 2400];
    for (const width of [300, 1100]) {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
      const { unmount } = render(<Bars testId="avg" values={spent} valueLabels={spent.map((cents) => `€${cents / 100}`)} average={985} selectedIndex={4} />);
      const size = wordSize(8.5, width);
      const lineY = Number(screen.getByTestId('avg-average').getAttribute('y1'));
      spent.forEach((_, i) => {
        const bar = screen.getByTestId(`avg-bar-${i}`);
        const y = Number(bar.querySelector('text')?.getAttribute('y'));
        const [top, bottom] = [y - size * 0.73, y + size * 0.2];
        // half of the line's own 1 px, then the white between it and the letters
        const air = 0.5 + 4 * (size / 8.5);
        expect(top - lineY >= air || lineY - bottom >= air).toBe(true);
        const barTop = Number(bar.querySelector('rect:not([fill="none"])')?.getAttribute('y'));
        expect(barTop - y).toBeGreaterThanOrEqual(3.9);
        expect(barTop - y).toBeLessThan(size * 2.6);
        expect(top).toBeGreaterThanOrEqual(0);
      });
      unmount();
    }
    vi.restoreAllMocks();
  });

  it('a short first period and the running last one are outlined, the whole ones between them filled', () => {
    render(<Bars testId="ends" values={[5, 10, 8]} hollowFirst hollowLast />);
    expect([0, 1, 2].map((i) => screen.getByTestId(`ends-bar-${i}`).querySelector('rect')?.getAttribute('fill'))).toEqual(['transparent', 'var(--m-accent)', 'transparent']);
  });

  it('without value labels the chart keeps its old shape', () => {
    render(<Bars testId="plain" values={[5, 10]} />);
    expect(screen.getByTestId('plain').querySelectorAll('text')).toHaveLength(0);
    expect(screen.queryByTestId('plain-selected')).toBeNull();
  });
});

describe('#822: the bars draw at their box’s width', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const WEEKS = ['3 Nov', '10 Nov', '17 Nov', '24 Nov', '1 Dec', '8 Dec', '15 Dec', '22 Dec', '29 Dec', '5 Jan', '12 Jan', '19 Jan'];
  const spent = [1200, 800, 0, 1500, 900, 1100, 700, 1300, 600, 1000, 1400, 500];

  function renderAt(width: number, onSelect = vi.fn()) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    const view = render(
      <Bars
        testId="w"
        values={spent}
        labels={WEEKS}
        valueLabels={spent.map((cents) => `€${cents / 100}`)}
        hollowLast
        average={1000}
        averageLabel="Budget €10.00"
        selectedIndex={3}
        onSelect={onSelect}
      />,
    );
    return { svg: screen.getByTestId('w'), onSelect, unmount: view.unmount };
  }

  function distinct(svg: Element, selector: string, attribute: string): string[] {
    const found = [...new Set([...svg.querySelectorAll(selector)].map((el) => el.getAttribute(attribute) ?? ''))];
    found.sort((a, b) => a.localeCompare(b));
    return found;
  }

  const axisWords = (svg: Element) =>
    [...svg.querySelectorAll('text')]
      .filter((el) => WEEKS.includes(el.textContent ?? ''))
      .map((el) => ({ at: Number(el.getAttribute('x')), text: el.textContent ?? '', anchor: (el.getAttribute('text-anchor') ?? 'middle') as 'start' | 'middle' | 'end' }));

  const barWidths = (svg: Element) => spent.map((_, i) => Number(svg.querySelector(`[data-testid="w-bar-${i}"] rect:not([fill="none"])`)?.getAttribute('width')));

  it('at a phone width and a desktop width the lines keep their sizes and the words grow a little; the wide one is a little taller, not three times', () => {
    const narrow = renderAt(300);
    const phone = { fonts: distinct(narrow.svg, '[font-size]', 'font-size'), strokes: distinct(narrow.svg, '[stroke-width]', 'stroke-width') };
    expect(phone.fonts).toEqual(['8.5', '9']);
    const phoneHeight = Number(narrow.svg.getAttribute('height'));
    expect(narrow.svg.getAttribute('viewBox')).toBe(`0 0 300 ${phoneHeight}`);
    narrow.unmount();
    const wide = renderAt(1100);
    expect(wide.svg.getAttribute('viewBox')).toMatch(/^0 0 1100 /);
    expect({ fonts: distinct(wide.svg, '[font-size]', 'font-size'), strokes: distinct(wide.svg, '[stroke-width]', 'stroke-width') }).toEqual({ ...phone, fonts: ['11.5', '12'] });
    expect(Number(wide.svg.getAttribute('height'))).toBeGreaterThan(phoneHeight);
    expect(Number(wide.svg.getAttribute('height'))).toBeLessThan(phoneHeight * 2);
  });

  it('a wide window gives bars, not slabs: they grow with their slot up to a limit, then the gaps grow; a tap picks the same bar at either width', () => {
    const narrow = renderAt(300);
    const phoneBars = barWidths(narrow.svg);
    // on a phone the bars fill their slots as before, a small gap between them
    expect(phoneBars[0]).toBeGreaterThan((300 / 12) * 0.8);
    fireEvent.click(screen.getByTestId('w-bar-5'));
    expect(narrow.onSelect).toHaveBeenLastCalledWith(5);
    narrow.unmount();
    const wide = renderAt(1100);
    const wideBars = barWidths(wide.svg);
    expect(Math.max(...wideBars)).toBeLessThanOrEqual(48);
    expect(wideBars[0]).toBeGreaterThan(phoneBars[0]);
    expect(barSlots(12, 1100).map((slot) => slot.width)).toEqual(wideBars);
    fireEvent.click(screen.getByTestId('w-bar-5'));
    expect(wide.onSelect).toHaveBeenLastCalledWith(5);
    // each bar stands in the middle of its slot
    expect(barSlots(4, 400).map((slot) => slot.x + slot.width / 2)).toEqual([50, 150, 250, 350]);
  });

  it('a wide chart names at least as many weeks as a narrow one, the first and the last kept, none touching', () => {
    const narrow = renderAt(200);
    const few = axisWords(narrow.svg);
    expect(wordsClear(few, 8.5)).toBe(true);
    expect(few.length).toBeLessThan(WEEKS.length);
    expect([few[0].text, few.at(-1)?.text]).toEqual(['3 Nov', '19 Jan']);
    narrow.unmount();
    const wide = renderAt(1100);
    const many = axisWords(wide.svg);
    expect(wordsClear(many, 11.5)).toBe(true);
    expect(many.map((word) => word.text)).toEqual(WEEKS);
  });

  it('a sparkline in a narrow slot shrinks with it as the stretched frame did; without an observer the chart still draws in the phone frame', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(96);
    render(<Bars testId="spark" values={[300, 500, 200, 400, 600, 100]} height={36} hollowLast decorative />);
    expect(screen.getByTestId('spark').getAttribute('viewBox')).toBe('0 0 96 11');
    vi.restoreAllMocks();
    vi.stubGlobal('ResizeObserver', undefined);
    render(<Bars testId="none" values={[300, 500]} />);
    expect(screen.getByTestId('none').getAttribute('viewBox')).toBe('0 0 320 140');
    expect(screen.getByTestId('none').querySelectorAll('rect')).toHaveLength(2);
  });
});
