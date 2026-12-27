/** Where the words over marks on a line stand: clear of the line, of each other and of what is already written there. */
import { AXIS_WORD, baseAbove, baseUnder, inwardAnchor, lineAir, wordReach, wordSpan, wordsClear } from './frame';
import type { Anchor, PlacedWord } from './frame';
import { monotonePointAt } from './monotone';
import type { ChartPt } from './monotone';

// the distances below are a phone's; they grow with the word (`scaled`)
/** from the middle of a mark's dot to the word's base line, as far as the word stands when nothing is in its way */
const DOT_AIR = 7;
/** half the width of what stands right over and right under a dot: a word that reaches in there reads as that dot's */
const DOT_KEEP = 4.5;
/** from a dot to the nearest edge of its word: further off the word no longer reads as the dot's own, and the dot stands
 *  without it */
const OWN_REACH = 12.5;
/** a word is its dot's only where every other dot is this many times as far from it */
const CLEARLY = 2;
/** the white a word keeps to one that already stands, in its own height: less reads as that word's second line */
const WORD_AIR_EM = 0.5;
/** a word turned to one side, or put under its dot, has to win at least this much nearness per step to be chosen */
const TURN_COST = 3;

const scaled = (distance: number, fontSize: number): number => distance * (fontSize / AXIS_WORD);

type Box = readonly [left: number, right: number, top: number, bottom: number];

const boxOf = (word: MarkWord, fontSize: number): Box => [...wordSpan(word, fontSize), ...wordReach(word.y, fontSize)];

const crosses = ([aLeft, aRight, aTop, aBottom]: Box, [bLeft, bRight, bTop, bBottom]: Box, air = 0): boolean =>
  aLeft < bRight + air && bLeft < aRight + air && aTop < bBottom + air && bTop < aBottom + air;

/** from the nearest edge of a word's box to the middle of a dot */
const farFrom = ([left, right, top, bottom]: Box, dot: ChartPt): number =>
  Math.hypot(Math.max(left - dot.x, 0, dot.x - right), Math.max(top - dot.y, 0, dot.y - bottom));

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
  /** how thick the curves are drawn */
  stroke: number;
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

/** the place over and under a dot, as far as that dot's own word would reach */
function keptBy(dot: ChartPt, fontSize: number): Box {
  const wide = scaled(DOT_KEEP, fontSize);
  const high = scaled(DOT_AIR, fontSize) + fontSize;
  return [dot.x - wide, dot.x + wide, dot.y - high, dot.y + high];
}

/** a word reads as its own dot's: it stands close by that dot, clearly nearer than any other, and in no other dot's place */
function readsAsOwn(box: Box, mark: LineMark, marks: readonly LineMark[], fontSize: number): boolean {
  const own = farFrom(box, mark);
  if (own > scaled(OWN_REACH, fontSize)) return false;
  return marks.every((other) => other === mark || (own * CLEARLY <= farFrom(box, other) && !crosses(box, keptBy(other, fontSize))));
}

/** a side of its dot a word stands at; `aside` moves it off the dot, away from a line that climbs right beside it */
interface Side {
  anchor: Anchor;
  aside: number;
}

function wordAt(mark: LineMark, side: Side, above: boolean, room: Room): MarkWord | null {
  const { fontSize, width, floor, taken } = room;
  const flat: PlacedWord = { at: mark.x + side.aside, text: mark.text, anchor: side.anchor };
  const [from, to] = wordSpan(flat, fontSize);
  if (from < 0 || to > width) return null;
  const air = lineAir(room.stroke, fontSize);
  const dotAir = scaled(DOT_AIR, fontSize);
  // read a little past both ends: a steep stretch beside a word comes as close as one under it
  const [high, low] = lineRange(room.curves, from - air, to + air) ?? [mark.y, mark.y];
  const y = above
    ? Math.min(mark.y - dotAir, baseAbove(high - air, fontSize))
    : baseUnder(Math.max(mark.y + dotAir, low + air), fontSize);
  const word = { ...flat, y };
  const box = boxOf(word, fontSize);
  const outside = box[2] < 0 || box[3] > floor;
  return outside || taken.some((other) => crosses(box, boxOf(other, fontSize), WORD_AIR_EM * fontSize)) ? null : word;
}

function sides(mark: LineMark, room: Room): Side[] {
  const usual = inwardAnchor(mark.x, mark.text, room.fontSize, room.width);
  const turned = (['end', 'start', 'middle'] as const).filter((anchor) => anchor !== usual);
  const air = lineAir(room.stroke, room.fontSize);
  return [...[usual, ...turned].map((anchor) => ({ anchor, aside: 0 })), { anchor: 'end', aside: -air }, { anchor: 'start', aside: air }];
}

/** the places a word may take, the usual one first: over its dot, turned to a side, under it */
function places(mark: LineMark, marks: readonly LineMark[], room: Room): MarkWord[] {
  const { fontSize } = room;
  const turns = sides(mark, room);
  const dotAir = scaled(DOT_AIR, fontSize);
  const found: { word: MarkWord; cost: number }[] = [];
  [true, false].forEach((above, under) => {
    turns.forEach((side, turn) => {
      const word = wordAt(mark, side, above, room);
      if (!word || !readsAsOwn(boxOf(word, fontSize), mark, marks, fontSize)) return;
      const usualY = above ? mark.y - dotAir : baseUnder(mark.y + dotAir, fontSize);
      found.push({ word, cost: Math.abs(word.y - usualY) + scaled(TURN_COST, fontSize) * (turn + under * turns.length) });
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
    const word = places(mark, marks, room).find((place) => before === null || wordsClear([before, place], room.fontSize)) ?? null;
    last = word ?? before;
    return word;
  });
}
