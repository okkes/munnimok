// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FRAME_W, chartHeight, cutToFit, fittingWords, inwardAnchor, labelZone, pointWords, tipWidth, useChartWidth, wordReach, wordSize, wordSpan, wordWidth, wordsClear } from './frame';
import type { PlacedWord } from './frame';
import { AreaLine } from './AreaLine';
import { Bars } from './Bars';
import { Line } from './Line';
import { MultiLine } from './MultiLine';
// harness registers RTL cleanup between tests
import '@/test/harness';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Probe() {
  const [ref, width] = useChartWidth();
  return (
    <div ref={ref} data-testid="probe">
      {width}
    </div>
  );
}

function PageProbe() {
  const [ref, width, page] = useChartWidth();
  return (
    <div ref={ref} data-testid="probe">
      {`${width} in ${page}`}
    </div>
  );
}

/** a chart's box of one width in a window of another */
function boxInWindow(box: number, page: () => number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this === document.documentElement ? page() : box;
  });
}

/** a ResizeObserver the test drives: `resize(w)` reports the box at that width */
function drivenObserver() {
  let notify: ((entries: { contentRect: { width: number } }[]) => void) | null = null;
  const disconnect = vi.fn();
  class Driven {
    constructor(cb: (entries: { contentRect: { width: number } }[]) => void) {
      notify = cb;
    }
    observe() {}
    disconnect() {
      disconnect();
      notify = null;
    }
  }
  vi.stubGlobal('ResizeObserver', Driven);
  return {
    disconnect,
    resize(width: number) {
      act(() => notify?.([{ contentRect: { width } }]));
    },
  };
}

/** WCAG's contrast of two #rrggbb colours */
function contrast(one: string, other: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [luminance(one), luminance(other)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** the colours a theme gives its tokens, read from the stylesheet itself */
function themeTokens(selector: string): Map<string, string> {
  const css = readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
  const from = css.indexOf(`\n${selector} {`);
  const block = css.slice(from, css.indexOf('\n}', from));
  return new Map([...block.matchAll(/(--m-[\w-]+): (#[0-9a-f]{6});/g)].map((found) => [found[1], found[2]]));
}

const word = (at: number, text: string, anchor: PlacedWord['anchor'] = 'middle'): PlacedWord => ({ at, text, anchor });

describe('the measured chart frame (#822)', () => {
  it('without an observer and without a laid-out box the chart draws at the phone frame', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe(String(FRAME_W));
  });

  it('takes the box’s layout width at once, follows every resize and keeps its width through a zero measure', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1100);
    const observer = drivenObserver();
    const { unmount } = render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('1100');
    observer.resize(390.4);
    expect(screen.getByTestId('probe').textContent).toBe('390');
    // a sheet on its way in, or a hidden tab, can report nothing: the last real width stands
    observer.resize(0);
    expect(screen.getByTestId('probe').textContent).toBe('390');
    unmount();
    expect(observer.disconnect).toHaveBeenCalled();
  });

  it('a sheet scaling in reports its final layout width, not the shrunk box it shows mid-animation', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 30, width: 540, top: 0, height: 100, right: 570, bottom: 100, x: 30, y: 0, toJSON: () => ({}) });
    vi.stubGlobal('ResizeObserver', undefined);
    render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('600');
  });

  it('a box that measures nothing yet waits for the observer', () => {
    const observer = drivenObserver();
    render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe(String(FRAME_W));
    observer.resize(700);
    expect(screen.getByTestId('probe').textContent).toBe('700');
  });

  it('names the window beside the box: a narrow chart in a wide window, followed as the window is resized, never under the box itself (#837)', () => {
    let page = 1440;
    boxInWindow(480, () => page);
    vi.stubGlobal('ResizeObserver', undefined);
    const { unmount } = render(<PageProbe />);
    expect(screen.getByTestId('probe').textContent).toBe('480 in 1440');
    page = 900;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('probe').textContent).toBe('480 in 900');
    // a window that measures nothing, or less than the chart in it, never makes the words smaller than the chart's own
    page = 0;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('probe').textContent).toBe('480 in 900');
    page = 300;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('probe').textContent).toBe('480 in 480');
    const off = vi.spyOn(window, 'removeEventListener');
    unmount();
    expect(off).toHaveBeenCalledWith('resize', expect.any(Function));
  });

  it('a narrow chart in a desktop window writes its words at the desktop size, the same chart on a phone at the phone size (#837)', () => {
    const sizes = (box: number, page: number) => {
      boxInWindow(box, () => page);
      const view = render(
        <>
          <Line values={[-100, 300]} labels={['Jan', 'Feb']} />
          <Bars values={[100, 300]} labels={['Jan', 'Feb']} valueLabels={['€1', '€3']} average={200} averageLabel="Budget" />
          <MultiLine series={[{ values: [100, 300], color: 'var(--m-accent)' }]} labels={['Jan', 'Feb']} scale={String} />
          <AreaLine
            points={[{ date: '2026-06-01', cents: 100 }, { date: '2026-06-20', cents: 300 }]}
            labels={[{ date: '2026-06-01', text: '1 Jun' }]}
            todayLabel="Today"
            projectedLabel="expected"
            formatValue={String}
            formatDate={String}
          />
        </>,
      );
      const found = [...view.container.querySelectorAll('svg')].map((svg) => Math.min(...[...svg.querySelectorAll('text')].map((el) => Number(el.getAttribute('font-size')))));
      view.unmount();
      vi.restoreAllMocks();
      return found;
    };
    const phone = sizes(361, 393);
    expect(phone).toHaveLength(4);
    expect(Math.min(...phone)).toBe(8);
    expect(Math.max(...phone)).toBe(8.5);
    // every chart's smallest word, a scale figure too, is 11 px or more beside a desktop page's 11 px text
    expect(Math.min(...sizes(480, 1440))).toBe(11);
    expect(sizes(480, 1440)).toEqual(sizes(1100, 1440));
  });

  it('a wide chart grows a little taller, never in step with its width; a narrow one shrinks with it like the stretched frame did', () => {
    expect(chartHeight(140, FRAME_W)).toBe(140);
    expect(chartHeight(140, 640)).toBeGreaterThan(140);
    expect(chartHeight(140, 640)).toBeLessThan(140 * 1.5);
    expect(chartHeight(140, 1100)).toBe(210);
    expect(chartHeight(140, 4000)).toBe(210);
    expect(chartHeight(36, 96)).toBe(11);
  });

  it('a word keeps its phone size on every phone, grows slowly with a wider window and stops at a little over a third more', () => {
    for (const base of [8, 8.5, 9, 10.5]) {
      for (const width of [96, 240, FRAME_W, 393, 400]) expect(wordSize(base, width)).toBe(base);
      let before = base;
      for (let width = 400; width <= 2600; width += 10) {
        const size = wordSize(base, width);
        expect(size).toBeGreaterThanOrEqual(before);
        expect(size).toBeLessThanOrEqual(base * 1.375);
        // half pixels only: two windows of about the same width read alike
        expect(Number.isInteger(size * 2)).toBe(true);
        before = size;
      }
    }
    expect([8, 8.5, 9, 10.5].map((base) => wordSize(base, 1100))).toEqual([11, 11.5, 12, 14]);
    expect(wordSize(8, 4000)).toBe(11);
    expect(wordSize(8, 700)).toBe(9);
  });

  it('the zone under a plot holds its word whole at every size, and is the phone zone at the phone size', () => {
    expect(labelZone(8.5)).toBe(16);
    expect(labelZone(9)).toBe(16);
    for (let width = 320; width <= 1400; width += 20) {
      for (const [base, rise] of [[8.5, 4], [9, 3]]) {
        const size = wordSize(base, width);
        const [top, bottom] = wordReach(labelZone(size) - rise, size);
        expect(top).toBeGreaterThanOrEqual(5);
        expect(bottom).toBeLessThanOrEqual(labelZone(size));
      }
    }
  });

  it('a tip is as wide as its longest line needs, never under its usual width nor over the picture', () => {
    expect(tipWidth(108, [{ text: '4 Jun', size: 8.5, at: 8 }], 320)).toBe(108);
    const long = 'A rather long name for an employer';
    expect(tipWidth(108, [{ text: '4 Jun', size: 8.5, at: 8 }, { text: long, size: 8.5, at: 8 }], 320)).toBeGreaterThan(8 + wordWidth(long, 8.5));
    expect(tipWidth(108, [{ text: long, size: 8.5, at: 8 }], 120)).toBe(120);
  });

  it('a name too long for its room is cut at a letter and says so; one that fits stays whole', () => {
    expect(cutToFit('Demo Corp', 8.5, 200)).toBe('Demo Corp');
    const cut = cutToFit('A rather long name for an employer', 8.5, 90);
    expect(cut).toMatch(/^A rather.*[^ ]…$/);
    expect(wordWidth(cut, 8.5)).toBeLessThanOrEqual(90);
  });

  it('every word a chart writes on its card reads at 4.5 to 1 or better, in the light and in the dark theme', () => {
    const { container } = render(
      <>
        <Line values={[-100, 300]} labels={['Jan', 'Feb']} />
        <Bars values={[100, 300]} labels={['Jan', 'Feb']} valueLabels={['€1', '€3']} average={200} averageLabel="Budget" selectedIndex={1} />
        <MultiLine series={[{ values: [100, 300], color: 'var(--m-accent)' }]} labels={['Jan', 'Feb']} scale={String} />
        <AreaLine
          points={[{ date: '2026-06-01', cents: 100 }, { date: '2026-06-20', cents: 300 }]}
          projection={[{ date: '2026-06-30', cents: 200 }]}
          markers={[{ date: '2026-06-20', text: 'Demo', name: 'Demo Corp' }]}
          labels={[{ date: '2026-06-01', text: '1 Jun' }]}
          todayLabel="Today"
          projectedLabel="expected"
          formatValue={String}
          formatDate={String}
        />
      </>,
    );
    // a halo wears the card's own colour on purpose: the word itself is drawn over it
    const inks = new Set([...container.querySelectorAll('text:not([aria-hidden])')].map((el) => /^var\((--m-[\w-]+)\)$/.exec(el.getAttribute('fill') ?? '')?.[1] ?? ''));
    expect(inks.size).toBeGreaterThan(0);
    for (const theme of [':root', "[data-theme='dark']"]) {
      const tokens = themeTokens(theme);
      for (const ink of inks) expect(contrast(tokens.get(ink) ?? '#000000', tokens.get('--m-surface') ?? '#000000'), `${theme} ${ink}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('a word’s width comes from its own letters at its own size: longer, capital and wide letters take more room in any language', () => {
    expect(wordWidth('', 8.5)).toBe(0);
    expect(wordWidth('Sept', 8.5)).toBeGreaterThan(wordWidth('Sep', 8.5));
    expect(wordWidth('Sep', 17)).toBeCloseTo(2 * wordWidth('Sep', 8.5));
    expect(wordWidth('MW', 9)).toBeGreaterThan(wordWidth('ab', 9));
    expect(wordWidth('Ağu', 8.5)).toBeGreaterThan(wordWidth('il.', 8.5));
    // the Dutch and Turkish month words differ in length from the English ones: each is read as it is
    expect(wordWidth('mrt.', 8.5)).toBeGreaterThan(wordWidth('Mar', 8.5) * 0.9);
    expect(wordWidth('Şub', 8.5)).toBeGreaterThan(0);
  });

  it('a word is never read narrower than the app’s typefaces draw it, nor much wider', () => {
    // the ems each word takes in the wider of the two shipped typefaces, from the fonts' own letter widths
    const drawn: [string, number][] = [
      ['Demo Corp', 5.38],
      ['Demo Corp…', 6.24],
      ['Northwind…', 6.05],
      ['Side job', 3.81],
      ['Vandaag', 4.19],
      ['Bugün', 3.11],
      ['22 Dec', 3.38],
    ];
    for (const [text, ems] of drawn) {
      expect(wordWidth(text, 1)).toBeGreaterThan(ems * 0.98);
      expect(wordWidth(text, 1)).toBeLessThan(ems * 1.12);
    }
  });

  it('a word stands where its anchor puts it, and turns inward only at the picture’s edges', () => {
    const width = wordWidth('2026', 9);
    expect(wordSpan(word(10, '2026', 'start'), 9)).toEqual([10, 10 + width]);
    expect(wordSpan(word(100, '2026', 'end'), 9)).toEqual([100 - width, 100]);
    expect(wordSpan(word(100, '2026'), 9)).toEqual([100 - width / 2, 100 + width / 2]);
    expect(inwardAnchor(2, '2026', 9, 320)).toBe('start');
    expect(inwardAnchor(318, '2026', 9, 320)).toBe('end');
    expect(inwardAnchor(160, '2026', 9, 320)).toBe('middle');
    expect(inwardAnchor(40, '2026', 9, 320, 32)).toBe('start');
  });

  it('the axis words that fit: the first and the last, and every k-th between them at the smallest k where none touch', () => {
    expect(fittingWords([], 9)).toEqual([]);
    expect(fittingWords([word(5, '2026', 'start')], 9).map((w) => w.text)).toEqual(['2026']);
    expect(fittingWords([word(5, '2026', 'start'), word(30, '2028'), word(80, '2030'), word(108, '2032')], 9).map((w) => w.text)).toEqual([
      '2026',
      '2030',
      '2032',
    ]);
    expect(fittingWords([word(20, 'Nov ’26'), word(50, 'May ’27'), word(90, 'Nov ’27'), word(320, '2052', 'end')], 9).map((w) => w.text)).toEqual([
      'Nov ’26',
      'Nov ’27',
      '2052',
    ]);
    // twelve months: all of them where there is room, every other one where there is not, the last month always
    const months = (width: number) =>
      ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((text, i) => word((i / 11) * width, text, i === 0 ? 'start' : 'middle'));
    expect(fittingWords(months(1000), 8.5)).toHaveLength(12);
    const narrow = fittingWords(months(150), 8.5);
    expect(narrow.length).toBeLessThan(12);
    expect(narrow[0].text).toBe('Jan');
    expect(narrow.at(-1)?.text).toBe('Dec');
    expect(wordsClear(narrow, 8.5)).toBe(true);
    expect(wordsClear(months(150), 8.5)).toBe(false);
    // two words with no room between them: the first stands alone
    expect(fittingWords([word(0, 'Monday', 'start'), word(10, 'Tuesday', 'end')], 8.5).map((w) => w.text)).toEqual(['Monday']);
    // a word that is empty is never shown and takes no room
    expect(fittingWords([word(0, 'Jan', 'start'), word(10, ''), word(300, 'Dec', 'end')], 8.5).map((w) => w.text)).toEqual(['Jan', 'Dec']);
  });

  it('the words under a row of points: the first at the left edge, the last at the right, the rest centred, thinned by the room', () => {
    const labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May'];
    const wide = pointWords(labels, 5, (i) => i * 100, 8.5);
    expect(wide.map((w) => [w.index, w.at, w.anchor])).toEqual([
      [0, 0, 'start'],
      [1, 100, 'middle'],
      [2, 200, 'middle'],
      [3, 300, 'middle'],
      [4, 400, 'end'],
    ]);
    const tight = pointWords(labels, 5, (i) => i * 20, 8.5);
    expect(tight.map((w) => w.text)).toEqual(['Jan', 'Mar', 'May']);
  });

  it('a chart with its own words for a narrow box shows every word where all fit, and its own choice where they do not', () => {
    const days = Array.from({ length: 31 }, (_, i) => String(i + 1));
    const weeks = days.map((day, i) => (i === 0 || (i + 1) % 7 === 0 ? day : ''));
    const wide = pointWords(days, 31, (i) => i * 32, 8.5, weeks);
    expect(wide.map((w) => w.text)).toEqual(days);
    const phone = pointWords(days, 31, (i) => i * 10, 8.5, weeks);
    expect(phone.map((w) => w.text)).toEqual(['1', '7', '14', '21', '28']);
    expect(phone.map((w) => w.index)).toEqual([0, 6, 13, 20, 27]);
  });
});
