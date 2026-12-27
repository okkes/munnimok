import { AXIS_WORD, WORD_INK, chartHeight, labelZone, pointWords, useChartWidth, wordSize } from './frame';
import { useUserInk } from '@/ui/userInk';

const DOT_R = 3.5;
/** the newest value stands at the right edge: its whole dot and a hair of air fit in the picture */
const PAD_RIGHT = DOT_R + 1;

export function Line({
  values,
  labels,
  color: picked = 'var(--m-accent)',
  height: phoneHeight = 140,
  testId,
}: Readonly<{
  values: number[];
  /** a word per point ('' for none): the chart prints those its width has room for */
  labels?: string[];
  color?: string;
  height?: number;
  testId?: string;
}>) {
  const color = useUserInk()(picked);
  const [boxRef, width, page] = useChartWidth();
  const n = values.length;
  if (n === 0) return null;
  const height = chartHeight(phoneHeight, width);
  const fontSize = wordSize(AXIS_WORD, page);
  const zone = labels ? labelZone(fontSize) : 0;
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const span = max - min || 1;
  const x = (i: number) => (n === 1 ? width / 2 : (i / (n - 1)) * (width - PAD_RIGHT));
  const y = (value: number) => height - ((value - min) / span) * (height - 8) - 4;
  const path = values.map((value, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(value).toFixed(1)}`).join(' ');
  const zeroInRange = min < 0 && max > 0;

  return (
    <div ref={boxRef}>
      {/* decorative: the surrounding card states the current value in text */}
      <svg viewBox={`0 0 ${width} ${height + zone}`} height={height + zone} className="w-full" aria-hidden data-testid={testId}>
        {zeroInRange && <line x1={0} x2={width} y1={y(0)} y2={y(0)} stroke="var(--m-ink-4)" strokeWidth={1} strokeDasharray="4 3" />}
        <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(n - 1)} cy={y(values[n - 1])} r={DOT_R} fill={color} />
        {pointWords(labels ?? [], n, x, fontSize).map((word) => (
          <text key={word.index} x={word.at} y={height + zone - 4} textAnchor={word.anchor} fontSize={fontSize} fill={WORD_INK}>
            {word.text}
          </text>
        ))}
      </svg>
    </div>
  );
}
