import { SCALE_WORD, WORD_INK, chartHeight, fittingWords, inwardAnchor, labelZone, useChartWidth, wordSize } from '@/ui/charts/frame';
import { ScaleFigure, scaleTicks, scaleZone } from '@/ui/charts/MultiLine';
import { monotonePath } from '@/ui/charts/monotone';
import { useUserInk } from '@/ui/userInk';
import { axisFraction, hasTail } from '@/domain/debtPlan';
import type { ChartAxis, ChartTick, WalkPoint } from '@/domain/debtPlan';

// decorative: the svg is aria-hidden, the card around it carries the dates and amounts in text
// a walk that pays off ends where it lands (#513); long minimums tails are compressed (domain chartAxis)

/** room for the r=4 landing dot and its surface ring, top and bottom */
const PAD = 7;
const PAD_X = 5;
/** the phone size of the year words */
const YEAR_WORD = 9;

export interface PayoffSeries {
  points: readonly WalkPoint[];
  /** it reaches zero at its last point (else it never does and runs to the axis end) */
  landed: boolean;
  color: string;
  dashed?: boolean;
  testId?: string;
}

function AxisBreak({ x, zero, top, testId }: Readonly<{ x: number; zero: number; top: number; testId?: string }>) {
  return (
    <g data-testid={testId}>
      <line x1={x} y1={top} x2={x} y2={zero} stroke="var(--m-line)" strokeWidth={1} strokeDasharray="1 3" />
      <rect x={x - 4} y={zero - 4} width={8} height={8} fill="var(--m-surface)" />
      <line x1={x - 4} y1={zero + 3} x2={x - 1} y2={zero - 3} stroke="var(--m-ink-4)" strokeWidth={1} />
      <line x1={x + 1} y1={zero + 3} x2={x + 4} y2={zero - 3} stroke="var(--m-ink-4)" strokeWidth={1} />
    </g>
  );
}

export function PayoffChart({
  series: given,
  axis,
  ticks,
  height: phoneHeight = 120,
  testId,
  scale,
}: Readonly<{
  series: readonly PayoffSeries[];
  axis: ChartAxis;
  ticks: readonly ChartTick[];
  height?: number;
  testId?: string;
  /** #698: names the chart's amounts on a scale at the left, in the short form its gutter has room for */
  scale?: (cents: number) => string;
}>) {
  const ink = useUserInk();
  const [boxRef, width] = useChartWidth();
  const series = given.map((s) => ({ ...s, color: ink(s.color) }));
  if (!series.some((s) => s.points.length > 1)) return null;
  const height = chartHeight(phoneHeight, width);
  // balances never go below zero: the scale runs from the zero line to the biggest opening balance
  const top = Math.max(1, ...series.flatMap((s) => s.points.map((point) => point.value)));
  const yearSize = wordSize(YEAR_WORD, width);
  const zone = labelZone(yearSize);
  const scaleSize = wordSize(SCALE_WORD, width);
  const figures = scale ? scaleTicks(0, top).map((value) => ({ value, text: scale(value) })) : [];
  const left = scale ? scaleZone(figures.map((figure) => figure.text), scaleSize) : 0;
  const plot = width - left - 2 * PAD_X;
  const x = (month: number) => left + PAD_X + axisFraction(axis, month) * plot;
  const y = (value: number) => height - PAD - (Math.max(0, value) / top) * (height - 2 * PAD);
  const zero = y(0);
  const suffixed = (suffix: string) => (testId ? `${testId}-${suffix}` : undefined);
  // a label stands under its mark; one that would touch its neighbour is left out, its mark stays (#698)
  const labels = fittingWords(
    ticks.map((tick) => ({ month: tick.month, text: tick.label, at: x(tick.month), anchor: inwardAnchor(x(tick.month), tick.label, yearSize, width) })),
    yearSize,
  );
  return (
    <div ref={boxRef}>
      <svg viewBox={`0 0 ${width} ${height + zone}`} height={height + zone} className="w-full" aria-hidden data-testid={testId}>
        {scale && (
          <g data-testid={suffixed('scale')}>
            {figures.map(({ value, text }) => (
              <g key={value}>
                {value > 0 && <line x1={left} x2={width} y1={y(value)} y2={y(value)} stroke="var(--m-line-2)" strokeWidth={1} />}
                <ScaleFigure zone={left} y={y(value)} fontSize={scaleSize} text={text} />
              </g>
            ))}
          </g>
        )}
        <line x1={left} y1={zero} x2={width} y2={zero} stroke="var(--m-line)" strokeWidth={1} strokeDasharray="3 3" />
        {ticks.map((tick) => (
          <line key={`m${tick.month}`} x1={x(tick.month)} y1={zero} x2={x(tick.month)} y2={zero + 4} stroke="var(--m-line)" strokeWidth={1} />
        ))}
        {hasTail(axis) && <AxisBreak x={x(axis.focusMonths)} zero={zero} top={PAD} testId={suffixed('break')} />}
        {series.map((s, si) => {
          if (s.points.length < 2) return null;
          const pts = s.points.map((point) => ({ x: x(point.month), y: y(point.value) }));
          const end = pts.at(-1)!;
          return (
            <g key={`${s.color}-${si}`}>
              <path
                d={monotonePath(pts)}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={s.dashed ? '5 4' : undefined}
                data-testid={s.testId}
              />
              {!s.dashed && <circle cx={end.x} cy={end.y} r={4} fill={s.color} stroke="var(--m-surface)" strokeWidth={2} />}
              {s.dashed && s.landed && (
                <circle cx={end.x} cy={end.y} r={3} fill={s.color} stroke="var(--m-surface)" strokeWidth={1.5} data-testid={s.testId ? `${s.testId}-end` : undefined} />
              )}
            </g>
          );
        })}
        <g data-testid={suffixed('marks')}>
          {labels.map((label) => (
            <text key={`t${label.month}`} x={label.at} y={height + zone - 3} textAnchor={label.anchor} fontSize={yearSize} fill={WORD_INK}>
              {label.text}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
}
