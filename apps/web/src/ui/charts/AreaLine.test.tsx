// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AreaLine } from './AreaLine';
import { wordsClear } from './frame';
import { SCRUB_HOLD_MS } from './scrub';
// harness registers RTL cleanup between tests
import '@/test/harness';

const points = [
  { date: '2026-06-01', cents: 100_000 },
  { date: '2026-06-02', cents: 90_000 },
  { date: '2026-06-03', cents: 80_000 },
  { date: '2026-06-04', cents: 300_000 },
  { date: '2026-06-05', cents: 290_000 },
];
const projection = [
  { date: '2026-06-05', cents: 290_000 },
  { date: '2026-06-08', cents: 250_000 },
  { date: '2026-06-10', cents: 250_000 },
];

function renderChart(onScrub = vi.fn()) {
  render(
    <AreaLine
      testId="al"
      points={points}
      projection={projection}
      markers={[{ date: '2026-06-04', text: 'Demo Corp' }]}
      labels={[{ date: '2026-06-01', text: '1 Jun' }]}
      todayLabel="Today"
      projectedLabel="expected"
      formatValue={(cents) => `€${cents / 100}`}
      formatDate={(date) => date}
      onScrub={onScrub}
    />,
  );
  const svg = screen.getByTestId('al');
  // happy-dom lays nothing out — the chart measures itself through this
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 320, top: 0, height: 160, right: 320, bottom: 160, x: 0, y: 0, toJSON: () => ({}) });
  return { svg, onScrub };
}

describe('AreaLine (user 2026-10-08: the filled balance line)', () => {
  it('draws the wash, the solid record, the dashed expectation after Today, the income label and the axis', () => {
    renderChart();
    expect(screen.getByTestId('al-area').getAttribute('d')).toMatch(/Z$/);
    expect(screen.getByTestId('al-line').getAttribute('stroke-dasharray')).toBeNull();
    expect(screen.getByTestId('al-projection').getAttribute('stroke-dasharray')).toBe('4 3');
    const today = screen.getByTestId('al-today');
    expect(Number(today.getAttribute('x1'))).toBeCloseTo((4 / 9) * 320, 3);
    expect(screen.getByTestId('al').textContent).toContain('Today');
    expect(screen.getByTestId('al-marker-0').textContent).toBe('Demo Corp');
    expect(screen.getByTestId('al').textContent).toContain('1 Jun');
    expect(screen.queryByTestId('al-tip')).toBeNull();
  });

  it('two paydays close together keep both dots but only the first word (the words printed on top of each other)', () => {
    // ten days on 320 units: a day is ~36 units, under the 48 a word needs
    const dense = Array.from({ length: 10 }, (_, i) => ({ date: `2026-06-${String(i + 1).padStart(2, '0')}`, cents: 100_000 + i * 1_000 }));
    render(
      <AreaLine
        testId="al2"
        points={dense}
        markers={[
          { date: '2026-06-01', text: 'Demo Corp' },
          { date: '2026-06-02', text: 'Demo Corp' },
          { date: '2026-06-04', text: 'Side job' },
        ]}
        todayLabel="Today"
        projectedLabel="expected"
        formatValue={(cents) => `€${cents / 100}`}
        formatDate={(date) => date}
      />,
    );
    expect(screen.getByTestId('al2-marker-0').textContent).toBe('Demo Corp');
    expect(screen.getByTestId('al2-marker-1').querySelector('circle')).toBeTruthy();
    expect(screen.getByTestId('al2-marker-1').textContent).toBe('');
    expect(screen.getByTestId('al2-marker-2').textContent).toBe('Side job');
  });

  it('a pointer over the chart scrubs the nearest day, into the expectation too, and lifts clean', () => {
    const { svg, onScrub } = renderChart();
    fireEvent.pointerDown(svg, { pointerId: 1, clientX: 0 });
    expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-01');
    expect(screen.getByTestId('al-tip').textContent).toContain('€1000');
    expect(onScrub).toHaveBeenLastCalledWith({ date: '2026-06-01', cents: 100_000, projected: false });

    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 320 });
    expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-10 · expected');
    expect(onScrub).toHaveBeenLastCalledWith({ date: '2026-06-10', cents: 250_000, projected: true });

    fireEvent.pointerUp(svg, { pointerId: 1 });
    expect(screen.queryByTestId('al-tip')).toBeNull();
    expect(onScrub).toHaveBeenLastCalledWith(null);
  });

  it('the arrow keys walk the days from today; Escape clears', () => {
    const { svg, onScrub } = renderChart();
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-04');
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-08 · expected');
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(screen.queryByTestId('al-tip')).toBeNull();
    expect(onScrub).toHaveBeenLastCalledWith(null);
  });

  it('#510: the slider under the chart walks the days from Today — into the expectation, to its nearest point — keeps its day when lifted and lets go back on Today', () => {
    const { onScrub } = renderChart();
    const slider = screen.getByTestId('al-slider') as HTMLInputElement;
    expect(slider.max).toBe('9');
    expect(slider.value).toBe('4');
    expect(slider.getAttribute('aria-valuetext')).toBe('2026-06-05: €2900');
    fireEvent.change(slider, { target: { value: '6' } });
    expect(onScrub).toHaveBeenLastCalledWith({ date: '2026-06-08', cents: 250_000, projected: true });
    expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-08 · expected');
    expect(slider.value).toBe('7');
    fireEvent.change(slider, { target: { value: '0' } });
    expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-01');
    fireEvent.touchEnd(slider);
    expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-01');
    expect(slider.value).toBe('0');
    fireEvent.change(slider, { target: { value: '4' } });
    expect(onScrub).toHaveBeenLastCalledWith(null);
    expect(screen.queryByTestId('al-tip')).toBeNull();
    expect(slider.value).toBe('4');
  });

  it('#510: a finger reads the balance only after resting on it; a move before that is a scroll', () => {
    vi.useFakeTimers();
    try {
      const { svg, onScrub } = renderChart();
      fireEvent.pointerDown(svg, { pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 40 });
      fireEvent.pointerMove(svg, { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 40 });
      act(() => {
        vi.advanceTimersByTime(SCRUB_HOLD_MS);
      });
      expect(screen.queryByTestId('al-tip')).toBeNull();
      fireEvent.pointerUp(svg, { pointerId: 1, pointerType: 'touch' });

      fireEvent.pointerDown(svg, { pointerId: 2, pointerType: 'touch', clientX: 0, clientY: 40 });
      act(() => {
        vi.advanceTimersByTime(SCRUB_HOLD_MS);
      });
      expect(onScrub).toHaveBeenLastCalledWith({ date: '2026-06-01', cents: 100_000, projected: false });
      fireEvent.pointerMove(svg, { pointerId: 2, pointerType: 'touch', clientX: 320, clientY: 90 });
      expect(screen.getByTestId('al-tip').textContent).toContain('2026-06-10 · expected');
      fireEvent.pointerUp(svg, { pointerId: 2, pointerType: 'touch' });
      expect(screen.queryByTestId('al-tip')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('#501: below zero the balance turns red — one hard stop at the zero line paints the line, the wash and the expectation; the wash fills to zero', () => {
    const dipping = [
      { date: '2026-06-01', cents: 50_000 },
      { date: '2026-06-02', cents: -20_000 },
      { date: '2026-06-03', cents: -60_000 },
      { date: '2026-06-04', cents: 10_000 },
    ];
    render(
      <AreaLine testId="neg" points={dipping} projection={[{ date: '2026-06-06', cents: -5_000 }]} todayLabel="Today" projectedLabel="expected" formatValue={String} formatDate={String} />,
    );
    const svg = screen.getByTestId('neg');
    const stroke = screen.getByTestId('neg-line').getAttribute('stroke')!;
    expect(stroke).toMatch(/^url\(#al-/);
    expect(screen.getByTestId('neg-projection').getAttribute('stroke')).toBe(stroke);
    expect(screen.getByTestId('neg-area').getAttribute('fill')).toBe(stroke);
    const stops = [...svg.querySelectorAll('linearGradient stop')];
    expect(stops).toHaveLength(2);
    expect(stops[0].getAttribute('offset')).toBe(stops[1].getAttribute('offset'));
    expect((stops[1] as SVGElement).style.stopColor).toBe('var(--m-negative)');
    const zeroY = screen.getByTestId('neg-zero').getAttribute('y1')!;
    expect(screen.getByTestId('neg-area').getAttribute('d')).toContain(`,${Number(zeroY).toFixed(1)} Z`);
    expect(screen.getByTestId('neg-now').getAttribute('fill')).toBe('var(--m-accent)');
  });

  it('#501: a balance that never goes under zero keeps its colour; one that stays under it is red throughout', () => {
    render(<AreaLine testId="pos" points={points} todayLabel="Today" projectedLabel="expected" formatValue={String} formatDate={String} />);
    expect(screen.getByTestId('pos-line').getAttribute('stroke')).toBe('var(--m-accent)');
    expect(screen.queryByTestId('pos-zero')).toBeNull();
    const under = points.map((point) => ({ ...point, cents: -point.cents }));
    render(<AreaLine testId="under" points={under} todayLabel="Today" projectedLabel="expected" formatValue={String} formatDate={String} />);
    expect(screen.getByTestId('under-line').getAttribute('stroke')).toBe('var(--m-negative)');
    expect(screen.getByTestId('under-now').getAttribute('fill')).toBe('var(--m-negative)');
    // its zero lies above the chart: the wash keeps to the floor
    expect(screen.getByTestId('under-area').getAttribute('d')).toMatch(/,160\.0 Z$/);
  });

  it('a single recorded day still renders (a dot, no paths) and nothing renders without data', () => {
    render(<AreaLine testId="one" points={[points[0]]} todayLabel="Today" projectedLabel="expected" formatValue={String} formatDate={String} />);
    expect(screen.queryByTestId('one-line')).toBeNull();
    expect(screen.getByTestId('one').querySelectorAll('circle')).toHaveLength(1);
    const { container } = render(<AreaLine testId="none" points={[]} todayLabel="Today" projectedLabel="expected" formatValue={String} formatDate={String} />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('axis words that would print on top of each other are thinned out, the first kept', () => {
    // five days across the chart's 320 units leave 80 a word: these need more
    const days = points.map((point) => ({ date: point.date, text: `${point.date} closing balance` }));
    render(<AreaLine testId="thin" points={points} labels={days} todayLabel="Today" projectedLabel="expected" formatValue={String} formatDate={String} />);
    const words = [...screen.getByTestId('thin').querySelectorAll('text')].map((node) => node.textContent);
    expect(words).toContain('2026-06-01 closing balance');
    expect(words.filter((word) => word?.endsWith('closing balance')).length).toBeLessThan(days.length);
  });
});

type ResizeCallback = (entries: { contentRect: { width: number } }[]) => void;

/** a ResizeObserver the test drives: the returned function reports the box at a new width */
function drivenResize(): (width: number) => void {
  let notify: ResizeCallback | null = null;
  class Driven {
    constructor(cb: ResizeCallback) {
      notify = cb;
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Driven);
  return (width) => act(() => notify?.([{ contentRect: { width } }]));
}

describe('#822: the balance chart draws at its box’s width', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const all = [...points, ...projection.slice(1)];
  const days = Array.from({ length: 10 }, (_, i) => `2026-06-${String(i + 1).padStart(2, '0')}`);

  function renderAt(width: number, onScrub = vi.fn()) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    const view = render(
      <AreaLine
        testId="wide"
        points={points}
        projection={projection}
        markers={[{ date: '2026-06-04', text: 'Demo Corp' }]}
        labels={days.map((date) => ({ date, text: `Day ${date.slice(8)}` }))}
        todayLabel="Today"
        projectedLabel="expected"
        formatValue={(cents) => `€${cents / 100}`}
        formatDate={(date) => date}
        onScrub={onScrub}
      />,
    );
    const svg = screen.getByTestId('wide');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, width, top: 0, height: 200, right: width, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    return { svg, onScrub, unmount: view.unmount };
  }

  function distinct(svg: Element, selector: string, attribute: string): string[] {
    const found = [...new Set([...svg.querySelectorAll(selector)].map((el) => el.getAttribute(attribute) ?? ''))];
    found.sort((a, b) => a.localeCompare(b));
    return found;
  }

  const sizes = (svg: Element) => ({
    fonts: distinct(svg, '[font-size]', 'font-size'),
    strokes: distinct(svg, '[stroke-width]', 'stroke-width'),
    dots: distinct(svg, 'circle', 'r'),
  });

  const axisWords = (svg: Element) =>
    [...svg.querySelectorAll('text')]
      .filter((el) => el.textContent?.startsWith('Day '))
      .map((el) => ({ at: Number(el.getAttribute('x')), text: el.textContent ?? '', anchor: (el.getAttribute('text-anchor') ?? 'middle') as 'start' | 'middle' | 'end' }));

  it('at a phone width and a desktop width the words, the lines and the dots keep their sizes; the wide one is a little taller, not three times', () => {
    const narrow = renderAt(300);
    const phone = sizes(narrow.svg);
    const phoneHeight = Number(narrow.svg.getAttribute('height'));
    expect(narrow.svg.getAttribute('viewBox')).toBe(`0 0 300 ${phoneHeight}`);
    narrow.unmount();
    const wide = renderAt(1100);
    expect(wide.svg.getAttribute('viewBox')).toMatch(/^0 0 1100 /);
    expect(sizes(wide.svg)).toEqual(phone);
    const desktopHeight = Number(wide.svg.getAttribute('height'));
    expect(desktopHeight).toBeGreaterThan(phoneHeight);
    expect(desktopHeight).toBeLessThan(phoneHeight * 2);
  });

  it('a wide chart names at least as many days on its axis as a narrow one, and none touch at either width', () => {
    const narrow = renderAt(240);
    const few = axisWords(narrow.svg);
    expect(wordsClear(few, 8.5)).toBe(true);
    expect(few.length).toBeLessThan(days.length);
    expect(few[0].text).toBe('Day 01');
    narrow.unmount();
    const wide = renderAt(1100);
    const many = axisWords(wide.svg);
    expect(wordsClear(many, 8.5)).toBe(true);
    expect(many.length).toBeGreaterThanOrEqual(few.length);
    expect(many).toHaveLength(days.length);
  });

  it('the pointer lands on the same day at both widths, and right after the box is resized', () => {
    for (const width of [300, 1100]) {
      const { svg, onScrub, unmount } = renderAt(width);
      // the fifth of the ten days stands four ninths across
      fireEvent.pointerDown(svg, { pointerId: 1, clientX: (4 / 9) * width });
      expect(onScrub).toHaveBeenLastCalledWith({ ...all[4], projected: false });
      fireEvent.pointerMove(svg, { pointerId: 1, clientX: width });
      expect(onScrub).toHaveBeenLastCalledWith({ ...all[6], projected: true });
      unmount();
    }
    const resize = drivenResize();
    const { svg, onScrub } = renderAt(300);
    resize(900);
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 900 /);
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 900, top: 0, height: 200, right: 900, bottom: 200, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(svg, { pointerId: 1, clientX: 400 });
    expect(onScrub).toHaveBeenLastCalledWith({ ...all[4], projected: false });
  });

  it('without an observer and with nothing laid out it still draws, in the phone frame', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { svg } = renderAt(0);
    expect(svg.getAttribute('viewBox')).toBe('0 0 320 176');
    expect(screen.getByTestId('wide-line')).toBeTruthy();
  });
});
