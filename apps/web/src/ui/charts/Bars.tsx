import type { KeyboardEvent } from 'react';
import { WORD_INK, baseAbove, chartHeight, fittingWords, useChartWidth, wordReach } from './frame';
import { HaloText } from './HaloText';

const WORD_SIZE = 8.5;
/** the gap between two bars on a phone; a narrow slot (a sparkline) gives up a share of itself instead */
const GAP = 6;
const GAP_SHARE = 0.12;
/** a bar grows with its slot up to this; past it the gaps grow, so a wide window shows bars, not slabs */
const BAR_MAX = 48;

export interface BarSlot {
  x: number;
  width: number;
}

/** where each of `count` bars stands across `width`: centred in an equal slot, never wider than BAR_MAX */
export function barSlots(count: number, width: number): BarSlot[] {
  const slot = width / count;
  const barW = Math.min(BAR_MAX, slot - Math.min(GAP, slot * GAP_SHARE));
  return Array.from({ length: count }, (_, i) => ({ x: i * slot + (slot - barW) / 2, width: barW }));
}

/** no chart library: the bundle stays local-first-small */
function barInteraction(onSelect: ((index: number) => void) | undefined, index: number) {
  if (!onSelect) return {};
  return {
    role: 'button',
    style: { cursor: 'pointer' },
    onClick: () => onSelect(index),
    onKeyDown: (e: KeyboardEvent<SVGGElement>) => {
      if (e.key === 'Enter' || e.key === ' ') onSelect(index);
    },
  };
}
const barPaint = (hollow: boolean, color: string) =>
  hollow ? { fill: 'transparent', stroke: color, strokeWidth: 1.5 } : { fill: color, stroke: 'none', strokeWidth: 0 };

const suffixed = (testId: string | undefined, suffix: string | undefined): string | undefined => (testId && suffix ? `${testId}-${suffix}` : undefined);

/** from the reference line to the nearest letter of a value word */
const LINE_AIR = 1.5;

/** a value stands right over its bar; one the reference line would run through is written just above that line */
function valueWordY(barTop: number, lineY: number | null): number {
  const y = barTop - 4;
  if (lineY === null) return y;
  const [top, bottom] = wordReach(y, WORD_SIZE);
  const struck = top - LINE_AIR < lineY && bottom + LINE_AIR > lineY;
  return struck ? baseAbove(lineY - LINE_AIR, WORD_SIZE) : y;
}

/** text wears ink, never the series colour; the selected bar's number reads stronger */
function ValueLabel({ x, y, text, selected }: Readonly<{ x: number; y: number; text: string; selected: boolean }>) {
  return (
    <text
      x={x}
      y={y}
      textAnchor="middle"
      fontSize={WORD_SIZE}
      fontWeight={selected ? 600 : 400}
      fill={selected ? 'var(--m-ink)' : 'var(--m-ink-3)'}
      className="m-num"
    >
      {text}
    </text>
  );
}

interface BarProps {
  x: number;
  barW: number;
  zeroY: number;
  h: number;
  /** the paired downward bar's height (cash-flow view), if any */
  down?: number;
  hollow: boolean;
  /** a period with nothing in it draws a mark on the baseline, so a chart without a bar still reads as one */
  mark: boolean;
  selected: boolean;
  color: string;
  negativeColor: string;
  valueLabel?: string;
  valueY: number;
  label?: string;
  labelY: number;
  testId?: string;
}

function Bar({ x, barW, zeroY, h, down, hollow, mark, selected, color, negativeColor, valueLabel, valueY, label, labelY, testId }: Readonly<BarProps>) {
  const flat = h === 0 && !down;
  // a sparkline's narrow bar keeps the phone chart's roundness, not a pill
  const corner = Math.min(3, barW / 6);
  return (
    <>
      {/* a ring around nothing reads as a stray pill: a flat period says it is picked with its mark */}
      {selected && !flat && (
        <rect
          x={x - 2.5}
          y={zeroY - h - 2.5}
          width={barW + 5}
          height={h + 5}
          rx={5}
          fill="none"
          stroke="var(--m-ink-2)"
          strokeWidth={1.2}
          data-testid={suffixed(testId, 'selected')}
        />
      )}
      {flat && (mark || selected) ? (
        <rect x={x} y={zeroY - 2} width={barW} height={2} rx={1} fill={selected ? 'var(--m-ink-2)' : 'var(--m-line)'} data-testid={suffixed(testId, selected ? 'selected' : undefined)} />
      ) : (
        <rect x={x} y={zeroY - h} width={barW} height={h} rx={corner} {...barPaint(hollow, color)} />
      )}
      {down !== undefined && <rect x={x} y={zeroY + 1} width={barW} height={down} rx={corner} fill={negativeColor} opacity={0.85} />}
      {valueLabel && <ValueLabel x={x + barW / 2} y={valueY} text={valueLabel} selected={selected} />}
      {label && (
        <text x={x + barW / 2} y={labelY} textAnchor="middle" fontSize={WORD_SIZE} fill={WORD_INK}>
          {label}
        </text>
      )}
    </>
  );
}

export function Bars({
  values,
  labels,
  ariaLabels,
  color = 'var(--m-accent)',
  hollowFirst = false,
  hollowLast = false,
  height: phoneHeight = 140,
  average,
  averageLabel,
  negativeValues,
  negativeColor = 'var(--m-negative)',
  testId,
  onSelect,
  valueLabels,
  selectedIndex,
  decorative = false,
}: Readonly<{
  values: number[];
  /** short x labels, same length as values (sparse: empty strings ok); the chart prints those its width has room for */
  labels?: string[];
  ariaLabels?: string[];
  color?: string;
  /** the first period was shorter than the others: outlined, like the running one */
  hollowFirst?: boolean;
  /** the running (incomplete) period renders outlined */
  hollowLast?: boolean;
  height?: number;
  average?: number;
  /** what the reference line is, written on it (testid `<testId>-average-label`) */
  averageLabel?: string;
  /** paired series drawn downward (cash-flow view) */
  negativeValues?: number[];
  negativeColor?: string;
  testId?: string;
  onSelect?: (index: number) => void;
  valueLabels?: string[];
  selectedIndex?: number;
  /** a sparkline inside a door (Home): no focus stops, hidden from readers — the door's text carries the numbers */
  decorative?: boolean;
}>) {
  const [boxRef, width] = useChartWidth();
  const n = values.length;
  if (n === 0) return null;
  const height = chartHeight(phoneHeight, width);
  const labelZone = labels ? 16 : 0;
  const slots = barSlots(n, width);
  const centre = (slot: BarSlot) => slot.x + slot.width / 2;
  const shownLabels = new Set(
    fittingWords(
      slots.map((slot, i) => ({ index: i, at: centre(slot), text: labels?.[i] ?? '', anchor: 'middle' as const })),
      WORD_SIZE,
    ).map((word) => word.index),
  );
  const maxUp = Math.max(...values, average ?? 0, 1);
  const maxDown = Math.max(...(negativeValues ?? [0]), 0);
  const zeroY = negativeValues ? (height * maxUp) / (maxUp + maxDown || 1) : height;
  // the tallest bar leaves headroom: a little by default, a label's worth with numbers on top
  const headroom = valueLabels ? 0.86 : 0.96;
  const upScale = (maxUp > 0 ? zeroY / maxUp : 0) * headroom;
  const downScale = maxDown > 0 ? (height - zeroY) / maxDown : 0;
  const barHeight = (value: number, scale: number) => Math.max(value > 0 ? 2 : 0, value * scale);
  const averageY = average !== undefined && average > 0 ? zeroY - average * upScale : null;
  const empty = values.every((value) => value <= 0) && (negativeValues ?? []).every((value) => value <= 0);

  return (
    <div ref={boxRef}>
      <svg
        viewBox={`0 0 ${width} ${height + labelZone}`}
        height={height + labelZone}
        className="w-full"
        data-testid={testId}
        style={{ overflow: 'visible' }}
        aria-hidden={decorative || undefined}
      >
        {values.map((value, i) => {
          const { x, width: barW } = slots[i];
          const h = barHeight(value, upScale);
          return (
            <g
              key={x}
              tabIndex={decorative ? undefined : 0}
              aria-label={ariaLabels?.[i]}
              data-testid={suffixed(testId, `bar-${i}`)}
              {...barInteraction(onSelect, i)}
            >
              <Bar
                x={x}
                barW={barW}
                zeroY={zeroY}
                h={h}
                down={negativeValues ? barHeight(negativeValues[i], downScale) : undefined}
                hollow={(hollowLast && i === n - 1) || (hollowFirst && i === 0)}
                mark={empty}
                selected={selectedIndex === i}
                color={color}
                negativeColor={negativeColor}
                valueLabel={valueLabels?.[i]}
                valueY={valueWordY(zeroY - h, averageY)}
                label={shownLabels.has(i) ? labels?.[i] : undefined}
                labelY={height + labelZone - 4}
                testId={testId}
              />
            </g>
          );
        })}
        {averageY !== null && (
          <line
            x1={0}
            x2={width}
            y1={averageY}
            y2={averageY}
            stroke="var(--m-ink-4)"
            strokeWidth={1}
            strokeDasharray="4 3"
            data-testid={suffixed(testId, 'average')}
          />
        )}
        {averageY !== null && averageLabel && (
          // #375: the line names itself at its right end — above it, or under it when it runs along the top
          <HaloText
            x={width - 2}
            y={averageY > 12 ? averageY - 3 : averageY + 10}
            anchor="end"
            size={9}
            fill="var(--m-ink-2)"
            text={averageLabel}
            testId={suffixed(testId, 'average-label')}
          />
        )}
      </svg>
    </div>
  );
}
