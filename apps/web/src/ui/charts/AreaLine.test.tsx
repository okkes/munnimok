// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AreaLine } from './AreaLine';
import { wordSize, wordSpan, wordsClear } from './frame';
import type { PlacedWord } from './frame';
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
      markers={[{ date: '2026-06-04', text: 'Demo Corp', name: 'Demo Corp BV' }]}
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

  it('two paydays close together keep both dots but only one word: the first’s would run over the second’s dot and read as its own', () => {
    // ten days on 320 units: a day is ~36 units, under the 48 a word needs, and the first stands at the edge
    const dense = Array.from({ length: 10 }, (_, i) => ({ date: `2026-06-${String(i + 1).padStart(2, '0')}`, cents: 100_000 + i * 1_000 }));
    render(
      <AreaLine
        testId="al2"
        points={dense}
        markers={[
          { date: '2026-06-01', text: 'Demo Corp', name: 'Demo Corp BV' },
          { date: '2026-06-02', text: 'Demo Corp', name: 'Demo Corp BV' },
          { date: '2026-06-04', text: 'Side job', name: 'Side job' },
        ]}
        todayLabel="Today"
        projectedLabel="expected"
        formatValue={(cents) => `€${cents / 100}`}
        formatDate={(date) => date}
      />,
    );
    expect(screen.getByTestId('al2-marker-0').querySelector('circle')).toBeTruthy();
    expect(screen.getByTestId('al2-marker-0').textContent).toBe('');
    expect(screen.getByTestId('al2-marker-1').textContent).toBe('Demo Corp');
    expect(screen.getByTestId('al2-marker-2').textContent).toBe('Side job');
  });

  it('every payday’s dot has its name and day for a screen reader, with or without its word; one without a word is drawn as a ring', () => {
    render(
      <AreaLine
        testId="named"
        points={points}
        markers={[
          { date: '2026-06-03', text: 'A word far too long for a chart this small, so none of it is written', name: 'Side job' },
          { date: '2026-06-04', text: 'Demo Corp…', name: 'Demo Corp BV' },
        ]}
        todayLabel="Today"
        projectedLabel="expected"
        formatValue={String}
        formatDate={(date) => `day ${date}`}
      />,
    );
    const [silent, spoken] = [screen.getByTestId('named-marker-0'), screen.getByTestId('named-marker-1')];
    expect(silent.textContent).toBe('');
    expect(silent.getAttribute('aria-label')).toBe('Side job, day 2026-06-03');
    expect(silent.querySelector('circle')?.getAttribute('fill')).toBe('var(--m-surface)');
    expect(silent.querySelector('circle')?.getAttribute('stroke')).toBe('var(--m-accent)');
    expect(spoken.textContent).toBe('Demo Corp…');
    expect(spoken.getAttribute('aria-label')).toBe('Demo Corp BV, day 2026-06-04');
    expect(spoken.querySelector('circle')?.getAttribute('fill')).toBe('var(--m-accent)');
  });

  it('the tip of a payday says whose income it was, by pointer, by the arrow keys and on the slider; the days beside it do not', () => {
    const { svg } = renderChart();
    fireEvent.pointerMove(svg, { pointerId: 1, pointerType: 'mouse', clientX: (3 / 9) * 320 });
    expect(screen.getByTestId('al-tip').textContent).toBe('2026-06-04Demo Corp BV€3000');
    fireEvent.pointerMove(svg, { pointerId: 1, pointerType: 'mouse', clientX: (2 / 9) * 320 });
    expect(screen.getByTestId('al-tip').textContent).toBe('2026-06-03€800');
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(screen.getByTestId('al-tip').textContent).toContain('Demo Corp BV');
    expect(screen.getByTestId('al-slider').getAttribute('aria-valuetext')).toBe('2026-06-04: €3000, Demo Corp BV');
    // the words stand in their box
    const box = screen.getByTestId('al-tip').querySelector('rect');
    const texts = [...screen.getByTestId('al-tip').querySelectorAll('text')].map((el) => Number(el.getAttribute('y')));
    expect(new Set(texts).size).toBe(3);
    expect(Math.max(...texts)).toBeLessThan(Number(box?.getAttribute('height')) - 2);
  });

  it('a tap on or near a payday’s dot opens its tip, though a day is too narrow for a finger; a tap elsewhere closes it', () => {
    const { svg, onScrub } = renderChart();
    const dot = screen.getByTestId('al-marker-0').querySelector('circle');
    const [x, y] = ['cx', 'cy'].map((name) => Number(dot?.getAttribute(name)));
    const tap = (clientX: number, clientY: number) => {
      fireEvent.pointerDown(svg, { pointerId: 1, pointerType: 'touch', clientX, clientY });
      fireEvent.pointerUp(svg, { pointerId: 1, pointerType: 'touch', clientX, clientY });
      fireEvent.click(svg, { clientX, clientY });
    };
    tap(x - 9, y + 6);
    expect(screen.getByTestId('al-tip').textContent).toContain('Demo Corp BV');
    expect(onScrub).toHaveBeenLastCalledWith({ date: '2026-06-04', cents: 300_000, projected: false });
    tap(x, y + 80);
    expect(screen.queryByTestId('al-tip')).toBeNull();
    expect(onScrub).toHaveBeenLastCalledWith(null);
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

type Box = readonly [left: number, right: number, top: number, bottom: number];
type Written = PlacedWord & { y: number };

const written = (el: Element): Written => ({
  at: Number(el.getAttribute('x')),
  y: Number(el.getAttribute('y')),
  text: el.textContent ?? '',
  anchor: (el.getAttribute('text-anchor') ?? 'middle') as PlacedWord['anchor'],
});
const boxOf = (word: Written, size: number): Box => {
  const [left, right] = wordSpan(word, size);
  return [left, right, word.y - size * 0.73, word.y + size * 0.2];
};
/** from a word's box to a spot of the picture; 0 where the spot lies in it */
const gapTo = ([left, right, top, bottom]: Box, [x, y]: readonly [number, number]): number =>
  Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));

/** the drawn path itself, walked in small steps */
function walked(path: Element | null): [number, number][] {
  const d = path?.getAttribute('d') ?? '';
  const pairs = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((found) => [Number(found[1]), Number(found[2])] as const);
  const spots: [number, number][] = [];
  for (let i = 0; i + 3 < pairs.length; i += 3) {
    const [a, b, c, e] = pairs.slice(i, i + 4);
    for (let u = 0; u <= 1; u += 1 / 16) {
      const mix = (k: 0 | 1) => (1 - u) ** 3 * a[k] + 3 * (1 - u) ** 2 * u * b[k] + 3 * (1 - u) * u ** 2 * c[k] + u ** 3 * e[k];
      spots.push([mix(0), mix(1)]);
    }
  }
  return spots;
}

describe('the payday words on the balance line', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const START = Date.UTC(2026, 2, 1);
  const dayAt = (i: number) => new Date(START + i * 86_400_000).toISOString().slice(0, 10);

  /** a balance that is spent down day by day and jumps up on every payday */
  function balance(days: number, paydays: Readonly<Record<number, number>>, from = 40_000) {
    let cents = from;
    return Array.from({ length: days }, (_, i) => {
      cents += (paydays[i] ?? 0) - 6_000 - (i % 5) * 1_500;
      return { date: dayAt(i), cents };
    });
  }

  function drawn(width: number, days: number, paydays: Readonly<Record<number, number>>, text = 'Demo Corp…', ahead = 150_000) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    const record = balance(days, paydays);
    const last = record.at(-1)!;
    const view = render(
      <AreaLine
        testId="pay"
        points={record}
        projection={[last, { date: dayAt(days + 3), cents: last.cents - 30_000 }, { date: dayAt(days + 5), cents: last.cents + ahead }]}
        markers={Object.keys(paydays).map((day) => ({ date: dayAt(Number(day)), text, name: text }))}
        todayLabel="Today"
        projectedLabel="expected"
        formatValue={String}
        formatDate={String}
      />,
    );
    const svg = screen.getByTestId('pay');
    const size = wordSize(8.5, width);
    const marks = [...svg.querySelectorAll('[data-testid^="pay-marker-"]')].map((mark) => {
      const [circle, text] = [mark.querySelector('circle'), mark.querySelector('text')];
      return { dot: [Number(circle?.getAttribute('cx')), Number(circle?.getAttribute('cy'))] as const, word: text && written(text) };
    });
    const words = marks.flatMap((mark) => mark.word ?? []);
    const today = written([...svg.querySelectorAll('text')].find((el) => el.textContent === 'Today')!);
    const line = [...walked(svg.querySelector('[data-testid="pay-line"]')), ...walked(svg.querySelector('[data-testid="pay-projection"]'))];
    const height = Number(svg.getAttribute('height'));
    view.unmount();
    return { words, marks, today, line, dots: marks.length, height, size };
  }

  const MONTHLY = { 23: 220_000, 54: 220_000, 84: 220_000 };
  // a second income a day or a few after the first: the line climbs on beside the first dot
  const TWO_IN_A_ROW = { 23: 120_000, 25: 160_000, 54: 120_000, 57: 160_000, 84: 90_000, 85: 200_000 };
  const LAST_DAYS = { 40: 200_000, 97: 260_000 };
  // a salary a month with a smaller income some days after it, and two on following days
  const MIXED = { 2: 220_000, 23: 220_000, 32: 80_000, 54: 220_000, 62: 80_000, 84: 220_000, 85: 300_000 };
  const THREE_IN_A_ROW = { 40: 120_000, 41: 140_000, 42: 160_000, 70: 100_000, 72: 100_000 };
  const FOLLOWING_DAYS = { 60: 200_000, 96: 260_000, 97: 100_000 };

  it.each([
    ['one a month', MONTHLY],
    ['two close together', TWO_IN_A_ROW],
    ['one right before today', LAST_DAYS],
  ])('stand clear of the line, of each other and of the Today word at every width: %s', (_, paydays) => {
    for (const width of [270, 326, 700, 1100]) {
      const { words, today, line, dots, height, size } = drawn(width, 100, paydays);
      expect(dots).toBe(Object.keys(paydays).length);
      expect(words.length).toBeGreaterThan(0);
      expect(wordsClear(words, size)).toBe(true);
      for (const word of words) {
        const [left, right, top, bottom] = boxOf(word, size);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width);
        expect(top).toBeGreaterThanOrEqual(0);
        expect(bottom).toBeLessThanOrEqual(height);
        // half the stroke belongs to the line
        expect(line.filter(([x, y]) => x >= left && x <= right && y >= top - 1 && y <= bottom + 1)).toEqual([]);
        const [tLeft, tRight, tTop, tBottom] = boxOf(today, size);
        expect(left < tRight && tLeft < right && top < tBottom && tTop < bottom).toBe(false);
      }
    }
  });

  it.each([
    ['one a month', MONTHLY],
    ['two close together', TWO_IN_A_ROW],
    ['one right before today', LAST_DAYS],
  ])('leave clear air between their letters and the drawn line, more of it under bigger words: %s', (_, paydays) => {
    for (const width of [270, 327, 393, 700, 1100]) {
      const { words, line, size } = drawn(width, 100, paydays);
      // half of the 2 px stroke, then the white; the path is written in tenths
      const air = 1 + 4 * (size / 8.5) - 0.1;
      for (const word of words) expect(Math.min(...line.map((spot) => gapTo(boxOf(word, size), spot)))).toBeGreaterThanOrEqual(air);
    }
  });

  it.each([
    ['two days apart', { 23: 120_000, 25: 160_000, 54: 120_000, 56: 160_000, 84: 160_000, 86: 120_000 }],
    ['one to three days apart', TWO_IN_A_ROW],
    ['a few days apart', { 20: 200_000, 28: 60_000, 60: 60_000, 66: 200_000 }],
  ])('read as their own dot’s word only: none stands over or under another payday’s dot, each is nearest its own: %s', (_, paydays) => {
    for (const width of [270, 327, 393, 700, 1100]) {
      const { marks, size } = drawn(width, 100, paydays);
      const grown = size / 8.5;
      expect(marks.some((mark) => mark.word)).toBe(true);
      for (const { word, dot } of marks) {
        if (!word) continue;
        const box = boxOf(word, size);
        for (const other of marks.filter((mark) => mark.dot !== dot)) {
          const [x, y] = other.dot;
          const beside = box[1] <= x - 4 * grown || box[0] >= x + 4 * grown;
          // past the height the other dot's own word would take, the word no longer stands at that dot
          const clear = box[3] <= y - 15 * grown || box[2] >= y + 15 * grown;
          expect(beside || clear, `${width}: ${word.at} at ${x}`).toBe(true);
          expect(gapTo(box, dot)).toBeLessThan(gapTo(box, other.dot));
        }
      }
    }
  });

  it.each([
    ['one a month', MONTHLY],
    ['two close together', TWO_IN_A_ROW],
    ['a smaller income some days after each salary', MIXED],
    ['three on following days', THREE_IN_A_ROW],
    ['two on following days right before today', FOLLOWING_DAYS],
  ])('stand by their own dot or not at all: within a word and a half of it, and twice as near as any other payday’s dot: %s', (_, paydays) => {
    for (const width of [270, 319, 361, 393, 700, 1100, 1376]) {
      const { marks, size } = drawn(width, 100, paydays);
      const grown = size / 8.5;
      for (const { word, dot } of marks) {
        if (!word) continue;
        const box = boxOf(word, size);
        const own = gapTo(box, dot);
        // 12.5 px at the phone size; the picture is written in tenths
        expect(own, `${width}: the word at ${word.at}`).toBeLessThanOrEqual(12.8 * grown);
        for (const other of marks.filter((mark) => mark.dot !== dot)) expect(gapTo(box, other.dot), `${width}: the word at ${word.at}`).toBeGreaterThanOrEqual(2 * own - 0.5 * grown);
      }
    }
  });

  it('a payday whose only free place is far off stays a ring, and leaves the next payday its place right by its dot', () => {
    const { marks, size } = drawn(319, 100, MIXED);
    expect(marks).toHaveLength(7);
    const near = marks.filter((mark) => mark.word).map((mark) => gapTo(boxOf(mark.word!, size), mark.dot));
    expect(near.length).toBeGreaterThanOrEqual(3);
    for (const gap of near) expect(gap).toBeLessThan(13);
  });

  it('keep half a word of air to the Today word: a payday right before today at the top of the chart is not written as its second line', () => {
    let seen = 0;
    for (const width of [319, 393, 700, 1100, 1376]) {
      for (const day of [93, 95, 96, 97]) {
        // an income larger than all that was spent before it: its dot is the chart's highest, right under the Today word
        const { words, today, size } = drawn(width, 100, { 40: 300_000, [day]: 1_200_000 }, 'Demo Corp…', -40_000);
        const [tLeft, tRight, tTop, tBottom] = boxOf(today, size);
        const air = size / 2 - 0.3;
        for (const word of words) {
          const [left, right, top, bottom] = boxOf(word, size);
          const beside = left >= tRight + air || right <= tLeft - air;
          const apart = top >= tBottom + air || bottom <= tTop - air;
          expect(beside || apart, `${width}, day ${day}: the word at ${word.at}`).toBe(true);
          seen += 1;
        }
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  it('a word with nothing in its way stands centred right over its dot, and every monthly payday keeps its word on a phone', () => {
    const { words } = drawn(326, 100, MONTHLY);
    expect(words.map((word) => word.text)).toEqual(['Demo Corp…', 'Demo Corp…', 'Demo Corp…']);
    expect(words[1].anchor).toBe('middle');
  });

  it('a payday with no free place near it keeps its dot without a word', () => {
    const { words, dots } = drawn(120, 100, { 20: 200_000, 24: 200_000, 28: 200_000 });
    expect(dots).toBe(3);
    expect(words.length).toBeLessThan(3);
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
        markers={[{ date: '2026-06-04', text: 'Demo Corp', name: 'Demo Corp BV' }]}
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

  it('at a phone width and a desktop width the lines and the dots keep their sizes and the words grow a little; the wide one is a little taller, not three times', () => {
    const narrow = renderAt(300);
    fireEvent.keyDown(narrow.svg, { key: 'ArrowLeft' });
    const phone = sizes(narrow.svg);
    expect(phone.fonts).toEqual(['10.5', '8.5']);
    const phoneHeight = Number(narrow.svg.getAttribute('height'));
    expect(narrow.svg.getAttribute('viewBox')).toBe(`0 0 300 ${phoneHeight}`);
    narrow.unmount();
    const wide = renderAt(1100);
    fireEvent.keyDown(wide.svg, { key: 'ArrowLeft' });
    expect(wide.svg.getAttribute('viewBox')).toMatch(/^0 0 1100 /);
    expect(sizes(wide.svg)).toEqual({ ...phone, fonts: ['11.5', '14'] });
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
    expect(wordsClear(many, 11.5)).toBe(true);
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
