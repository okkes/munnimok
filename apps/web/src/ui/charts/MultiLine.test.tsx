// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AXIS_W, MultiLine, hitRadius, scaleTicks, scaleZone } from './MultiLine';
import { monotonePath, monotonePointAt, monotoneTangents } from './monotone';
import { wordSize, wordWidth, wordsClear } from './frame';
import { SCRUB_HOLD_MS } from './scrub';
import type { ChartPt } from './monotone';
// harness registers RTL cleanup between tests
import '@/test/harness';

function parseCubics(d: string): { from: ChartPt; c1: ChartPt; c2: ChartPt; to: ChartPt }[] {
  const [move, ...curves] = d.split(' C');
  const pt = (pair: string): ChartPt => {
    const [x, y] = pair.split(',').map(Number);
    return { x, y };
  };
  let from = pt(move.slice(1));
  return curves.map((seg) => {
    const [c1, c2, to] = seg.split(' ').map(pt);
    const cubic = { from, c1, c2, to };
    from = to;
    return cubic;
  });
}

describe('monotone interpolation (#168 r3)', () => {
  it('equal neighbours draw dead flat — zero tangents, control points on the endpoints', () => {
    const pts = [
      { x: 0, y: 40 },
      { x: 10, y: 40 },
      { x: 20, y: 40 },
    ];
    expect(monotoneTangents(pts)).toEqual([0, 0, 0]);
    for (const seg of parseCubics(monotonePath(pts))) {
      expect(seg.c1.y).toBe(40);
      expect(seg.c2.y).toBe(40);
    }
  });

  it('a drop into a flat stretch never dips past the flat level (the r2 overshoot)', () => {
    const pts = [
      { x: 0, y: 20 },
      { x: 10, y: 112 },
      { x: 20, y: 112 },
      { x: 30, y: 112 },
    ];
    const m = monotoneTangents(pts);
    expect(m[1]).toBe(0);
    expect(m[2]).toBe(0);
    expect(m[3]).toBe(0);
    for (const seg of parseCubics(monotonePath(pts))) {
      const lo = Math.min(seg.from.y, seg.to.y);
      const hi = Math.max(seg.from.y, seg.to.y);
      expect(seg.c1.y).toBeGreaterThanOrEqual(lo);
      expect(seg.c1.y).toBeLessThanOrEqual(hi);
      expect(seg.c2.y).toBeGreaterThanOrEqual(lo);
      expect(seg.c2.y).toBeLessThanOrEqual(hi);
    }
  });

  it('#500: a point at a fractional index lies on the drawn curve — the data points themselves, and the bezier between them', () => {
    const pts = [
      { x: 0, y: 100 },
      { x: 10, y: 20 },
      { x: 20, y: 60 },
    ];
    expect(monotonePointAt(pts, 0)).toEqual(pts[0]);
    expect(monotonePointAt(pts, 2)).toEqual(pts[2]);
    expect(monotonePointAt(pts, 1)).toEqual(pts[1]);
    const [seg] = parseCubics(monotonePath(pts));
    const mid = monotonePointAt(pts, 0.5);
    expect(mid.x).toBeCloseTo((seg.from.x + 3 * seg.c1.x + 3 * seg.c2.x + seg.to.x) / 8, 1);
    expect(mid.y).toBeCloseTo((seg.from.y + 3 * seg.c1.y + 3 * seg.c2.y + seg.to.y) / 8, 1);
    expect(monotonePointAt(pts, 9)).toEqual(pts[2]);
    expect(monotonePointAt([{ x: 4, y: 5 }], 0.5)).toEqual({ x: 4, y: 5 });
  });

  it('a peak flattens its tangent (sign change) and monotone runs stay clamped in range', () => {
    const peak = [
      { x: 0, y: 100 },
      { x: 10, y: 20 },
      { x: 20, y: 100 },
    ];
    expect(monotoneTangents(peak)[1]).toBe(0);
    const steep = [
      { x: 0, y: 10 },
      { x: 10, y: 90 },
      { x: 20, y: 98 },
      { x: 30, y: 100 },
    ];
    for (const seg of parseCubics(monotonePath(steep))) {
      const lo = Math.min(seg.from.y, seg.to.y);
      const hi = Math.max(seg.from.y, seg.to.y);
      expect(seg.c1.y).toBeGreaterThanOrEqual(lo);
      expect(seg.c1.y).toBeLessThanOrEqual(hi);
      expect(seg.c2.y).toBeGreaterThanOrEqual(lo);
      expect(seg.c2.y).toBeLessThanOrEqual(hi);
    }
  });
});

describe('MultiLine', () => {
  it('the extreme dots stay inside the frame — the peak never clips', () => {
    render(
      <MultiLine
        series={[{ values: [0, 50, 100], color: 'red' }]}
        height={120}
        testId="ml"
        onPointClick={() => undefined}
      />,
    );
    const cys = [...screen.getByTestId('ml').querySelectorAll('circle')].map((c) => Number(c.getAttribute('cy')));
    // a selected dot is r=4.5 plus a 2px stroke: both extremes keep that much air
    expect(Math.min(...cys)).toBeGreaterThanOrEqual(6.5);
    expect(Math.max(...cys)).toBeLessThanOrEqual(120 - 6.5);
  });

  it('markerIndex draws the tracking-start marker at that point’s x', () => {
    render(
      <MultiLine
        series={[{ values: [0, 50, 100], color: 'red' }]}
        height={120}
        testId="ml3"
        markerIndex={1}
        onPointClick={() => undefined}
      />,
    );
    const marker = screen.getByTestId('ml3-start');
    const marked = screen.getByTestId('ml3-dot-0-1');
    expect(Number(marker.getAttribute('x1'))).toBe(Number(marked.getAttribute('cx')));
    expect(Number(marker.getAttribute('x2'))).toBe(Number(marked.getAttribute('cx')));
  });

  it('bandBetween washes the stretch where both series have a value (user 2026-10-08: the range band)', () => {
    render(
      <MultiLine
        series={[
          { values: [100, 120, null, 90], color: 'teal' },
          { values: [40, 60, null, 30], color: 'grey' },
        ]}
        height={120}
        testId="band"
        bandBetween={[0, 1]}
      />,
    );
    const band = screen.getByTestId('band-band');
    expect(band.getAttribute('fill')).toBe('teal');
    expect(band.getAttribute('fill-opacity')).toBe('0.12');
    const d = band.getAttribute('d')!;
    expect(d.startsWith('M')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
    expect(d.split(' C')).toHaveLength(3);
  });

  it('#500: the selection is one marker on the line — every dot keeps its size, the marker stands on the picked point and moves there on a new pick', () => {
    const onPick = vi.fn();
    const { rerender } = render(
      <MultiLine
        series={[{ values: [10, 40, 20, 30], color: 'teal' }]}
        height={120}
        testId="sel"
        onPointClick={onPick}
        selected={{ seriesIndex: 0, pointIndex: 1 }}
      />,
    );
    const dots = [...screen.getByTestId('sel').querySelectorAll('g[role="button"] > circle[data-dot]')];
    expect(dots.map((dot) => dot.getAttribute('r'))).toEqual(['3', '3', '3', '3']);
    const marker = () => screen.getByTestId('sel-selected');
    const hit = (i: number) => screen.getByTestId(`sel-dot-0-${i}`);
    expect(marker().getAttribute('cx')).toBe(hit(1).getAttribute('cx'));
    expect(marker().getAttribute('cy')).toBe(hit(1).getAttribute('cy'));
    expect(hit(1).parentElement?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(hit(3));
    expect(onPick).toHaveBeenCalledWith(0, 3);
    rerender(
      <MultiLine
        series={[{ values: [10, 40, 20, 30], color: 'teal' }]}
        height={120}
        testId="sel"
        onPointClick={onPick}
        selected={{ seriesIndex: 0, pointIndex: 3 }}
      />,
    );
    // tests snap to the end of the glide (no motion under vitest)
    expect(marker().getAttribute('cx')).toBe(hit(3).getAttribute('cx'));
    expect(marker().getAttribute('cy')).toBe(hit(3).getAttribute('cy'));
  });

  it('#500: a tappable dot has room around it and answers the pointer before it is pressed', () => {
    render(<MultiLine series={[{ values: [10, 40, 20, 30, 25], color: 'teal' }]} height={120} testId="tap" onPointClick={() => undefined} />);
    const hit = screen.getByTestId('tap-dot-0-2');
    // five points across 320: each owns a 14 px radius, not the 8 of before
    expect(hit.getAttribute('r')).toBe('14');
    const dot = hit.parentElement!.querySelector('circle[data-dot]')!;
    const halo = hit.parentElement!.querySelector('circle[data-halo]')!;
    expect(dot.getAttribute('class')).toContain('group-hover:scale-');
    expect(dot.getAttribute('class')).toContain('group-focus-visible:scale-');
    expect(halo.getAttribute('class')).toContain('group-hover:opacity-');
    expect(halo.getAttribute('pointer-events')).toBe('none');

    // where the points stand close the room shrinks with them, never under the old 8
    expect(hitRadius(320, 5)).toBe(14);
    expect(hitRadius(320, 13)).toBeCloseTo(320 / 12 / 2);
    expect(hitRadius(320, 40)).toBe(8);
    expect(hitRadius(320, 1)).toBe(14);
  });

  it('#500: a scale names the top, the bottom and the line between, in a gutter the points stand right of', () => {
    expect(scaleTicks(0, 400)).toEqual([400, 200, 0]);
    expect(scaleTicks(-100, 300)).toEqual([300, 0, -100]);
    expect(scaleTicks(0, 0)).toEqual([0]);

    render(
      <MultiLine series={[{ values: [0, 400, 200], color: 'teal' }]} height={120} testId="scaled" onPointClick={() => undefined} scale={(value) => `€${value}`} />,
    );
    const scale = screen.getByTestId('scaled-scale');
    expect([...scale.querySelectorAll('text')].map((text) => text.textContent)).toEqual(['€400', '€200', '€0']);
    expect(Number(screen.getByTestId('scaled-dot-0-0').getAttribute('cx'))).toBe(AXIS_W);
    expect(Number(screen.getByTestId('scaled-dot-0-2').getAttribute('cx'))).toBe(320);
    // the top line runs through the highest point
    const lines = [...scale.querySelectorAll('line')];
    expect(lines[0].getAttribute('y1')).toBe(screen.getByTestId('scaled-dot-0-1').getAttribute('cy'));

    // without a scale the chart keeps its whole width
    render(<MultiLine series={[{ values: [0, 400, 200], color: 'teal' }]} height={120} testId="plain" onPointClick={() => undefined} />);
    expect(screen.queryByTestId('plain-scale')).toBeNull();
    expect(Number(screen.getByTestId('plain-dot-0-0').getAttribute('cx'))).toBe(0);
  });

  it('a scale’s gutter is as wide as its figures are written: the phone gutter for short ones, more for a longer figure or a bigger word', () => {
    expect(scaleZone(['€400', '€200', '€0'], 8)).toBe(AXIS_W);
    expect(scaleZone(['€400', '€200', '€0'], 11)).toBeGreaterThan(AXIS_W);
    for (const size of [8, 9, 11]) {
      for (const figure of ['€12.5K', '€ 12,5K', '-€ 12,5 mln.', '₺12,5 B']) expect(scaleZone([figure, '€0'], size)).toBeGreaterThanOrEqual(5 + wordWidth(figure, size));
    }
  });

  it('#510: a scrub reads any index — a guide, a dot on each line there, the tip, and the index reported upward; the keys walk it and Escape lets go', () => {
    const onScrub = vi.fn();
    render(
      <MultiLine
        series={[
          { values: [0, 10, 25, null], color: 'teal' },
          { values: [0, 5, 30, 40], color: 'grey', dashed: true },
        ]}
        height={120}
        testId="scr"
        scrub={{
          origin: 2,
          onScrub,
          ariaLabel: 'compare',
          tip: (i) => ({ title: `Day ${i + 1}`, rows: [{ color: 'teal', text: `now ${i}` }, { color: 'grey', dashed: true, text: `then ${i}` }] }),
        }}
      />,
    );
    const svg = screen.getByTestId('scr');
    expect(svg.getAttribute('aria-hidden')).toBeNull();
    expect(svg.getAttribute('aria-label')).toBe('compare');
    expect(screen.queryByTestId('scr-tip')).toBeNull();
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    expect(onScrub).toHaveBeenLastCalledWith(1);
    expect(screen.getByTestId('scr-tip').textContent).toBe('Day 2now 1then 1');
    expect(screen.getByTestId('scr-scrub').querySelectorAll('circle')).toHaveLength(2);
    fireEvent.keyDown(svg, { key: 'End' });
    expect(onScrub).toHaveBeenLastCalledWith(3);
    expect(screen.getByTestId('scr-scrub').querySelectorAll('circle')).toHaveLength(1);
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(onScrub).toHaveBeenLastCalledWith(null);
    expect(screen.queryByTestId('scr-tip')).toBeNull();
    // a finger lands at the left edge (happy-dom: a zero-width box) and lifts clean
    fireEvent.pointerDown(svg, { pointerId: 1, clientX: 0 });
    expect(onScrub).toHaveBeenLastCalledWith(0);
    fireEvent.pointerUp(svg, { pointerId: 1 });
    expect(onScrub).toHaveBeenLastCalledWith(null);
  });

  describe('#510 (user: "a slider below the graph … touch hold the graph")', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function renderScrub() {
      const onScrub = vi.fn();
      render(
        <MultiLine
          series={[
            { values: [0, 10, 25, null], color: 'teal' },
            { values: [0, 5, 30, 40], color: 'grey', dashed: true },
          ]}
          height={120}
          testId="scr"
          scrub={{
            origin: 2,
            onScrub,
            ariaLabel: 'compare',
            sliderLabel: 'Pick a day',
            tip: (i) => ({ title: `Day ${i + 1}`, rows: [{ color: 'teal', text: `now ${i}` }] }),
          }}
        />,
      );
      const svg = screen.getByTestId('scr');
      vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 320, top: 0, height: 136, right: 320, bottom: 136, x: 0, y: 0, toJSON: () => ({}) });
      return { svg, onScrub, slider: screen.getByTestId('scr-slider') as HTMLInputElement };
    }

    const touch = (pointerId = 1, clientX = 0, clientY = 50) => ({ pointerId, pointerType: 'touch', clientX, clientY });

    it('the slider under the chart moves the same cursor: it rests on the origin, sliding shows the tip and reports the day, a lifted thumb keeps its day, and back on the origin lets go', () => {
      const { onScrub, slider } = renderScrub();
      expect(slider.type).toBe('range');
      expect(slider.getAttribute('aria-label')).toBe('Pick a day');
      expect(slider.max).toBe('3');
      expect(slider.value).toBe('2');
      expect(slider.getAttribute('aria-valuetext')).toBe('Day 3, now 2');
      fireEvent.change(slider, { target: { value: '0' } });
      expect(onScrub).toHaveBeenLastCalledWith(0);
      expect(screen.getByTestId('scr-tip').textContent).toBe('Day 1now 0');
      expect(slider.getAttribute('aria-valuetext')).toBe('Day 1, now 0');
      fireEvent.change(slider, { target: { value: '3' } });
      expect(screen.getByTestId('scr-tip').textContent).toMatch(/^Day 4/);
      fireEvent.pointerUp(slider);
      fireEvent.blur(slider);
      expect(onScrub).toHaveBeenLastCalledWith(3);
      expect(screen.getByTestId('scr-tip').textContent).toMatch(/^Day 4/);
      expect(slider.value).toBe('3');
      fireEvent.change(slider, { target: { value: '2' } });
      expect(onScrub).toHaveBeenLastCalledWith(null);
      expect(screen.queryByTestId('scr-tip')).toBeNull();
      expect(slider.value).toBe('2');
      fireEvent.change(slider, { target: { value: '1' } });
      fireEvent.keyDown(slider, { key: 'Escape' });
      expect(screen.queryByTestId('scr-tip')).toBeNull();
    });

    it('a finger that moves at once scrolls the page and reads nothing; one held still reads the chart, keeps the page still and drags the day until it lifts', () => {
      vi.useFakeTimers();
      const { svg, onScrub } = renderScrub();
      const touchMove = () => {
        const event = new Event('touchmove', { bubbles: true, cancelable: true });
        svg.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(svg.style.touchAction).toBe('pan-y');

      fireEvent.pointerDown(svg, touch(1, 100));
      expect(screen.queryByTestId('scr-tip')).toBeNull();
      fireEvent.pointerMove(svg, touch(1, 100, 80));
      expect(touchMove()).toBe(false);
      act(() => {
        vi.advanceTimersByTime(SCRUB_HOLD_MS);
      });
      expect(screen.queryByTestId('scr-tip')).toBeNull();
      fireEvent.pointerCancel(svg, touch(1));
      expect(onScrub).not.toHaveBeenCalledWith(expect.any(Number));

      fireEvent.pointerDown(svg, touch(2, 110));
      act(() => {
        vi.advanceTimersByTime(SCRUB_HOLD_MS - 1);
      });
      expect(screen.queryByTestId('scr-tip')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onScrub).toHaveBeenLastCalledWith(1);
      expect(screen.getByTestId('scr-tip').textContent).toMatch(/^Day 2/);
      expect(touchMove()).toBe(true);
      fireEvent.pointerMove(svg, touch(2, 320, 140));
      expect(onScrub).toHaveBeenLastCalledWith(3);
      expect(screen.getByTestId('scr-tip').textContent).toMatch(/^Day 4/);
      fireEvent.pointerUp(svg, touch(2, 320));
      expect(onScrub).toHaveBeenLastCalledWith(null);
      expect(screen.queryByTestId('scr-tip')).toBeNull();
      expect(touchMove()).toBe(false);
    });

    it('a mouse still reads the chart on hover, without a hold', () => {
      const { svg, onScrub } = renderScrub();
      fireEvent.pointerMove(svg, { pointerId: 1, pointerType: 'mouse', clientX: 320 });
      expect(onScrub).toHaveBeenLastCalledWith(3);
      fireEvent.pointerLeave(svg, { pointerId: 1, pointerType: 'mouse' });
      expect(screen.queryByTestId('scr-tip')).toBeNull();
    });

    it('a chart without a scrub has no slider', () => {
      render(<MultiLine series={[{ values: [1, 2, 3], color: 'teal' }]} testId="still" />);
      expect(screen.queryByTestId('still-slider')).toBeNull();
    });
  });

  it('skipDotAt suppresses exactly that series-point dot; the path still passes through it', () => {
    render(
      <MultiLine
        series={[
          { values: [null, 20, 30, 40], color: 'grey', skipDotAt: 1 },
          { values: [10, 20, null, null], color: 'green' },
        ]}
        height={120}
        testId="ml2"
        onPointClick={() => undefined}
      />,
    );
    expect(screen.queryByTestId('ml2-dot-0-1')).toBeNull();
    expect(screen.getByTestId('ml2-dot-1-1')).toBeTruthy();
    expect(screen.getByTestId('ml2-dot-0-2')).toBeTruthy();
    const paths = [...screen.getByTestId('ml2').querySelectorAll('path')];
    expect(paths).toHaveLength(2);
    const start0 = paths[0].getAttribute('d')!.split(' ')[0];
    expect(paths[1].getAttribute('d')!.endsWith(start0.slice(1))).toBe(true);
  });
});

describe('#822: the line chart draws at its box’s width', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const values = [10, 30, 20, 50, 40, 60, 55, 70, 65, 80, 75, 90];

  function renderAt(width: number, onScrub = vi.fn()) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
    const view = render(
      <MultiLine
        series={[
          { values, color: 'teal' },
          { values: values.map((v) => v / 2), color: 'grey', dashed: true },
        ]}
        labels={MONTHS}
        height={120}
        testId="w"
        markerIndex={3}
        scale={(value) => `€${value}`}
        scrub={{ origin: 11, onScrub, tip: (i) => ({ title: MONTHS[i], rows: [{ color: 'teal', text: String(values[i]) }] }) }}
      />,
    );
    const svg = screen.getByTestId('w');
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
    dots: distinct(svg, 'circle:not([fill="transparent"])', 'r'),
  });

  const axisWords = (svg: Element) =>
    [...svg.querySelectorAll('text')]
      .filter((el) => MONTHS.includes(el.textContent ?? ''))
      .map((el) => ({ at: Number(el.getAttribute('x')), text: el.textContent ?? '', anchor: (el.getAttribute('text-anchor') ?? 'middle') as 'start' | 'middle' | 'end' }));

  it('at a phone width and a desktop width the lines and the dots keep their sizes and the words grow a little, the scrub’s tip too; the wide one is a little taller', () => {
    const narrow = renderAt(300);
    fireEvent.keyDown(narrow.svg, { key: 'ArrowLeft' });
    const phone = sizes(narrow.svg);
    expect(phone.fonts).toEqual(['8', '8.5', '9']);
    const phoneHeight = Number(narrow.svg.getAttribute('height'));
    expect(narrow.svg.getAttribute('viewBox')).toBe(`0 0 300 ${phoneHeight}`);
    narrow.unmount();
    const wide = renderAt(1100);
    fireEvent.keyDown(wide.svg, { key: 'ArrowLeft' });
    expect(wide.svg.getAttribute('viewBox')).toMatch(/^0 0 1100 /);
    expect(sizes(wide.svg)).toEqual({ ...phone, fonts: ['11', '11.5', '12'] });
    expect(Number(wide.svg.getAttribute('height'))).toBeGreaterThan(phoneHeight);
    expect(Number(wide.svg.getAttribute('height'))).toBeLessThan(phoneHeight * 2);
    // the tip stays inside the wide picture, not inside the phone frame
    const tip = screen.getByTestId('w-tip').getAttribute('transform') ?? '';
    expect(Number(/translate\(([\d.]+),/.exec(tip)?.[1])).toBeGreaterThan(320);
  });

  it('a wide chart names at least as many months as a narrow one, the first and the last at the edges, none touching', () => {
    const narrow = renderAt(200);
    const few = axisWords(narrow.svg);
    expect(wordsClear(few, 8.5)).toBe(true);
    expect(few.length).toBeLessThan(MONTHS.length);
    expect([few[0].text, few[0].anchor, few.at(-1)?.text, few.at(-1)?.anchor]).toEqual(['Jan', 'start', 'Dec', 'end']);
    narrow.unmount();
    const wide = renderAt(1100);
    const many = axisWords(wide.svg);
    expect(wordsClear(many, 11.5)).toBe(true);
    expect(many.length).toBeGreaterThanOrEqual(few.length);
    expect(many.map((word) => word.text)).toEqual(MONTHS);
  });

  it('in a sheet still scaling in, the pointer lands on the month it is over in the shrunk picture', () => {
    const { svg, onScrub } = renderAt(1000);
    // nine tenths of its size, shifted right by the animation: the pointer is read across what is shown
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 50, width: 900, top: 0, height: 180, right: 950, bottom: 180, x: 50, y: 0, toJSON: () => ({}) });
    const gutter = scaleZone(['€90', '€45', '€0'], wordSize(8, 1000));
    const april = gutter + (3 / 11) * (1000 - gutter);
    fireEvent.pointerDown(svg, { pointerId: 1, pointerType: 'mouse', clientX: 50 + april * 0.9 });
    expect(onScrub).toHaveBeenLastCalledWith(3);
  });

  it('the pointer lands on the same month at both widths: it maps through the measured width, right of the scale’s gutter', () => {
    for (const width of [300, 1100]) {
      const { svg, onScrub, unmount } = renderAt(width);
      const gutter = scaleZone(['€90', '€45', '€0'], wordSize(8, width));
      const third = gutter + (3 / 11) * (width - gutter);
      fireEvent.pointerDown(svg, { pointerId: 1, pointerType: 'mouse', clientX: third });
      expect(onScrub).toHaveBeenLastCalledWith(3);
      expect(screen.getByTestId('w-tip').textContent).toContain('Apr');
      fireEvent.pointerUp(svg, { pointerId: 1, pointerType: 'mouse' });
      unmount();
    }
  });

  it('without an observer and with nothing laid out it still draws, in the phone frame', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const { svg } = renderAt(0);
    expect(svg.getAttribute('viewBox')).toBe('0 0 320 136');
    expect(svg.querySelectorAll('path').length).toBeGreaterThan(0);
  });
});
