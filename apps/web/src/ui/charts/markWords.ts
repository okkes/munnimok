/** Where the words over marks on a line stand: clear of the line, of each other and of what is already written there. */
import { inwardAnchor, wordSpan, wordsClear } from './frame';
import type { Anchor, PlacedWord } from './frame';
import { monotonePointAt } from './monotone';
import type { ChartPt } from './monotone';

/** what a letter takes above and below the line it is written on, in its font size */
const ASCENT_EM = 0.75;
const DESCENT_EM = 0.22;
/** from the middle of the stroke to the nearest letter: half the stroke and a little air */
const LINE_AIR = 2.5;
/** from the middle of a mark's dot to the word's base line, as far as the word stands when nothing is in its way */
const DOT_AIR = 7;
/** a word further from its dot than this no longer reads as the dot's own: the dot stands without it */
const MAX_SHIFT = 26;
/** a word turned to one side, or put under its dot, has to win at least this much nearness per step to be chosen */
const TURN_COST = 3;

export interface LineMark extends ChartPt {
  text: string;
}

export interface MarkWord extends PlacedWord {
  /** the base line the word is written on */
  y: number;
}

interface Room {
  /** the drawn curves, each left to right: the record and what is expected after it */
  curves: readonly (readonly ChartPt[])[];
  width: number;
  /** nothing is written under this height */
  floor: number;
  fontSize: number;
  /** words that already stand in the plot */
  taken: readonly MarkWord[];
}

/** the curve at `x`; its x runs evenly between two points, so the share of the way there is the share of the index */
function curveY(points: readonly ChartPt[], x: number): number {
  const next = Math.max(1, points.findIndex((point) => point.x >= x));
  const before = points[next - 1];
  const step = points[next].x - before.x;
  return monotonePointAt(points, next - 1 + (step === 0 ? 0 : (x - before.x) / step)).y;
}

/** the highest and the lowest the line runs between two x: it never leaves the values of two neighbouring points, so
 *  the points in between and the curve at both ends say it all */
function lineRange(curves: Room['curves'], from: number, to: number): readonly [number, number] | null {
  const ys: number[] = [];
  for (const points of curves) {
    if (points.length < 2) continue;
    const left = Math.max(from, points[0].x);
    const right = Math.min(to, points.at(-1)!.x);
    if (left > right) continue;
    ys.push(curveY(points, left), curveY(points, right));
    for (const point of points) if (point.x > left && point.x < right) ys.push(point.y);
  }
  return ys.length === 0 ? null : [Math.min(...ys), Math.max(...ys)];
}

const reach = (word: MarkWord, fontSize: number): readonly [number, number] => [word.y - ASCENT_EM * fontSize, word.y + DESCENT_EM * fontSize];

function overlaps(a: MarkWord, b: MarkWord, fontSize: number): boolean {
  const [aLeft, aRight] = wordSpan(a, fontSize);
  const [bLeft, bRight] = wordSpan(b, fontSize);
  const [aTop, aBottom] = reach(a, fontSize);
  const [bTop, bBottom] = reach(b, fontSize);
  return aLeft < bRight && bLeft < aRight && aTop < bBottom && bTop < aBottom;
}

function wordAt(mark: LineMark, anchor: Anchor, above: boolean, room: Room): MarkWord | null {
  const { fontSize, width, floor, taken } = room;
  const flat: PlacedWord = { at: mark.x, text: mark.text, anchor };
  const [from, to] = wordSpan(flat, fontSize);
  if (from < 0 || to > width) return null;
  const [high, low] = lineRange(room.curves, from, to) ?? [mark.y, mark.y];
  const y = above
    ? Math.min(mark.y - DOT_AIR, high - LINE_AIR - DESCENT_EM * fontSize)
    : Math.max(mark.y + DOT_AIR, low + LINE_AIR) + ASCENT_EM * fontSize;
  const word = { ...flat, y };
  const [top, bottom] = reach(word, fontSize);
  const outside = top < 0 || bottom > floor;
  return outside || taken.some((other) => overlaps(word, other, fontSize)) ? null : word;
}

/** the places a word may take, the usual one first: over its dot, turned to a side, under it */
function places(mark: LineMark, room: Room): MarkWord[] {
  const usual = inwardAnchor(mark.x, mark.text, room.fontSize, room.width);
  const anchors = [usual, ...(['end', 'start', 'middle'] as const).filter((anchor) => anchor !== usual)];
  const found: { word: MarkWord; cost: number }[] = [];
  [true, false].forEach((above, side) => {
    anchors.forEach((anchor, turn) => {
      const word = wordAt(mark, anchor, above, room);
      if (!word) return;
      const shift = Math.abs(word.y - mark.y) - DOT_AIR - (above ? 0 : ASCENT_EM * room.fontSize);
      if (shift <= MAX_SHIFT) found.push({ word, cost: shift + TURN_COST * (turn + side * anchors.length) });
    });
  });
  found.sort((a, b) => a.cost - b.cost);
  return found.map((place) => place.word);
}

/** a word per mark, left to right, or null where no free place is left: first come first kept, the mark's dot stays */
export function markWords(marks: readonly LineMark[], room: Room): (MarkWord | null)[] {
  let last: MarkWord | null = null;
  return marks.map((mark) => {
    const before = last;
    const word = places(mark, room).find((place) => before === null || wordsClear([before, place], room.fontSize)) ?? null;
    last = word ?? before;
    return word;
  });
}
