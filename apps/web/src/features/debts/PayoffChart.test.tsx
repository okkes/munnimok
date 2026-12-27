// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { wordsClear } from '@/ui/charts/frame';
import { AXIS_W, scaleZone } from '@/ui/charts/MultiLine';
import { PayoffChart } from './PayoffChart';
// harness registers RTL cleanup between tests
import '@/test/harness';

const walk = (values: readonly number[]) => values.map((value, month) => ({ month, value }));
const EVEN = { focusMonths: 4, totalMonths: 4 };

describe('PayoffChart (user 2026-10-08)', () => {
  it('one path per series, the dashed one dashed; each line ends where it lands — the plan’s dot, the minimums’ end point; labels anchored inward at the edges', () => {
    render(
      <PayoffChart
        testId="pc"
        height={100}
        axis={EVEN}
        ticks={[
          { month: 0, label: '2026' },
          { month: 2, label: '2027' },
          { month: 4, label: '2028' },
        ]}
        series={[
          { points: walk([100, 80, 60, 40, 0]), landed: true, color: 'grey', dashed: true, testId: 'pc-base' },
          { points: walk([100, 50, 0]), landed: true, color: 'green', testId: 'pc-plan' },
        ]}
      />,
    );
    const svg = screen.getByTestId('pc');
    expect(svg.querySelectorAll('path')).toHaveLength(2);
    expect(screen.getByTestId('pc-base').getAttribute('stroke-dasharray')).toBe('5 4');
    expect(screen.getByTestId('pc-plan').getAttribute('stroke-dasharray')).toBeNull();
    const planEnd = screen.getByTestId('pc-plan').getAttribute('d')!.split(' ').at(-1)!;
    expect(Number(planEnd.split(',')[0])).toBe(160);
    const dots = [...svg.querySelectorAll('circle')];
    expect(dots).toHaveLength(2);
    expect(Number(dots.find((dot) => dot.getAttribute('r') === '4')?.getAttribute('cx'))).toBe(160);
    expect(Number(screen.getByTestId('pc-base-end').getAttribute('cx'))).toBe(315);
    const labels = [...svg.querySelectorAll('text')];
    expect(labels.map((el) => el.textContent)).toEqual(['2026', '2027', '2028']);
    expect(labels.map((el) => el.getAttribute('text-anchor'))).toEqual(['start', 'middle', 'end']);
    expect(screen.queryByTestId('pc-break')).toBeNull();
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('a walk that never lands keeps its dot at the axis end and its minimums line carries no end point; fewer than two samples draw nothing', () => {
    render(
      <PayoffChart
        testId="pc2"
        height={100}
        axis={{ focusMonths: 2, totalMonths: 2 }}
        ticks={[]}
        series={[
          { points: walk([100, 100, 100]), landed: false, color: 'grey', dashed: true, testId: 'pc2-base' },
          { points: walk([100, 90, 80]), landed: false, color: 'green' },
        ]}
      />,
    );
    expect(Number(screen.getByTestId('pc2').querySelector('circle[r="4"]')?.getAttribute('cx'))).toBe(315);
    expect(screen.queryByTestId('pc2-base-end')).toBeNull();
    const { container } = render(<PayoffChart axis={EVEN} ticks={[]} series={[{ points: walk([100]), landed: false, color: 'green' }]} />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('a compressed tail breaks the axis where the plan’s even months end (#513)', () => {
    render(
      <PayoffChart
        testId="pc5"
        height={100}
        axis={{ focusMonths: 10, totalMonths: 100 }}
        ticks={[{ month: 100, label: '2034' }]}
        series={[
          { points: [{ month: 0, value: 100 }, { month: 10, value: 90 }, { month: 100, value: 0 }], landed: true, color: 'grey', dashed: true, testId: 'pc5-base' },
          { points: walk([100, 60, 20, 0]), landed: true, color: 'green' },
        ]}
      />,
    );
    const lines = [...screen.getByTestId('pc5-break').querySelectorAll('line')];
    expect(Number(lines[0].getAttribute('x1'))).toBeCloseTo(5 + 0.72 * 310, 5);
    expect(Number(screen.getByTestId('pc5-base-end').getAttribute('cx'))).toBe(315);
  });

  it('#698: a scale names the top, the half and zero in a gutter at the left; the lines start right of it', () => {
    render(
      <PayoffChart
        testId="pc3"
        height={100}
        axis={{ focusMonths: 2, totalMonths: 2 }}
        ticks={[{ month: 0, label: '2026' }]}
        scale={(cents) => `€${cents / 100}`}
        series={[
          { points: walk([40_000, 20_000, 0]), landed: true, color: 'grey', dashed: true },
          { points: walk([250_000, 100_000, 0]), landed: true, color: 'green', testId: 'pc3-plan' },
        ]}
      />,
    );
    const scale = screen.getByTestId('pc3-scale');
    const texts = [...scale.querySelectorAll('text')];
    expect(texts.map((el) => el.textContent)).toEqual(['€2500', '€1250', '€0']);
    expect(texts.every((el) => el.getAttribute('text-anchor') === 'end' && Number(el.getAttribute('x')) === AXIS_W - 5)).toBe(true);
    // the top stands at the top of the plot (pad = 7), zero on the zero line (height − pad = 93)
    expect(texts.map((el) => Number(el.getAttribute('y')))).toEqual([10, 53, 96]);
    expect([...scale.querySelectorAll('line')].map((el) => Number(el.getAttribute('x1')))).toEqual([AXIS_W, AXIS_W]);
    expect(screen.getByTestId('pc3-plan').getAttribute('d')).toMatch(new RegExp(`^M${AXIS_W + 5}\\.0,7\\.0 `));
    // with a gutter beside it the first mark's label stands under its mark
    expect(screen.getByTestId('pc3-marks').querySelector('text')?.getAttribute('text-anchor')).toBe('middle');
    render(<PayoffChart testId="pc4" height={100} axis={{ focusMonths: 2, totalMonths: 2 }} ticks={[]} series={[{ points: walk([100, 50, 0]), landed: true, color: 'green' }]} />);
    expect(screen.queryByTestId('pc4-scale')).toBeNull();
    expect(screen.getByTestId('pc4').querySelectorAll('text')).toHaveLength(0);
  });

  it('#698: a label that would touch the one before it is left out; its mark stays', () => {
    render(
      <PayoffChart
        testId="pc6"
        height={100}
        axis={{ focusMonths: 100, totalMonths: 100 }}
        ticks={[
          { month: 0, label: '2026' },
          { month: 5, label: '2027' },
          { month: 50, label: '2030' },
        ]}
        series={[{ points: walk([100, 50, 0]), landed: true, color: 'green' }]}
      />,
    );
    expect([...screen.getByTestId('pc6-marks').querySelectorAll('text')].map((el) => el.textContent)).toEqual(['2026', '2030']);
    expect(screen.getByTestId('pc6').querySelectorAll('line[y2="97"]')).toHaveLength(3);
  });
});

describe('#822: the payoff chart draws at its box’s width', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const years = Array.from({ length: 31 }, (_, i) => ({ month: i * 12, label: String(2026 + i) }));
  const minimums = Array.from({ length: 31 }, (_, i) => ({ month: i * 12, value: 100_000 - i * 3_000 }));
  const plan = Array.from({ length: 11 }, (_, i) => ({ month: i * 12, value: 100_000 - i * 10_000 }));

  function renderAt(width: number) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    const view = render(
      <PayoffChart
        testId="w"
        height={100}
        axis={{ focusMonths: 360, totalMonths: 360 }}
        ticks={years}
        scale={(cents) => `€${cents / 100}`}
        series={[
          { points: minimums, landed: false, color: 'grey', dashed: true },
          { points: plan, landed: true, color: 'green', testId: 'w-plan' },
        ]}
      />,
    );
    return { svg: screen.getByTestId('w'), unmount: view.unmount };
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

  const yearWords = () =>
    [...screen.getByTestId('w-marks').querySelectorAll('text')].map((el) => ({
      at: Number(el.getAttribute('x')),
      text: el.textContent ?? '',
      anchor: (el.getAttribute('text-anchor') ?? 'middle') as 'start' | 'middle' | 'end',
    }));

  it('at a phone width and a desktop width the lines and the dots keep their sizes and the words grow a little; the wide one is a little taller, not three times', () => {
    const narrow = renderAt(300);
    const phone = sizes(narrow.svg);
    expect(phone.fonts).toEqual(['8', '9']);
    const phoneHeight = Number(narrow.svg.getAttribute('height'));
    expect(narrow.svg.getAttribute('viewBox')).toBe(`0 0 300 ${phoneHeight}`);
    narrow.unmount();
    const wide = renderAt(1100);
    expect(wide.svg.getAttribute('viewBox')).toMatch(/^0 0 1100 /);
    expect(sizes(wide.svg)).toEqual({ ...phone, fonts: ['11', '12'] });
    expect(Number(wide.svg.getAttribute('height'))).toBeGreaterThan(phoneHeight);
    expect(Number(wide.svg.getAttribute('height'))).toBeLessThan(phoneHeight * 2);
    // the plan lands where its tenth year stands across the wide picture
    const gutter = scaleZone(['€1000', '€500', '€0'], 11);
    expect(gutter).toBeGreaterThan(AXIS_W);
    const planEnd = screen.getByTestId('w-plan').getAttribute('d')!.split(' ').at(-1)!;
    expect(Number(planEnd.split(',')[0])).toBeCloseTo(gutter + 5 + (120 / 360) * (1100 - gutter - 10), 0);
  });

  it('a wide chart names at least as many years as a narrow one, the first and the last kept, none touching; every year keeps its mark', () => {
    const narrow = renderAt(200);
    const few = yearWords();
    expect(wordsClear(few, 9)).toBe(true);
    expect([few[0].text, few.at(-1)?.text]).toEqual(['2026', '2056']);
    expect(narrow.svg.querySelectorAll('line[y2]').length).toBeGreaterThanOrEqual(years.length);
    narrow.unmount();
    renderAt(1100);
    const many = yearWords();
    expect(wordsClear(many, 12)).toBe(true);
    expect(many.length).toBeGreaterThan(few.length);
  });

  it('without an observer and with nothing laid out it still draws, in the phone frame', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { svg } = renderAt(0);
    expect(svg.getAttribute('viewBox')).toBe('0 0 320 116');
    expect(svg.querySelectorAll('path')).toHaveLength(2);
  });
});
