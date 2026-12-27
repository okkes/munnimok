/** What every chart shares to draw at its box's own width (#822): a viewBox stretched to the window scaled its words
 *  and lines with it. The sizes written in the charts are the phone sizes: lines and dots stay, words grow a little
 *  with the window. */
import { useCallback, useState } from 'react';

/** the frame the charts were drawn in on a phone; a chart draws at it until its box is measured */
export const FRAME_W = 320;

/** the ink of the axis, scale and Today words: at 8 to 9 px the lighter ink of the drawn lines is too faint on a card in either theme */
export const WORD_INK = 'var(--m-ink-3)';

/** the phone sizes of the words along an axis and of the figures of a value scale */
export const AXIS_WORD = 8.5;
export const SCALE_WORD = 8;

/** words keep their phone size up to the widest phone, then grow with the window until it is a desktop's; past that
 *  they stop, so a word never again outgrows the page around it. The window and not the chart's own width: a desktop
 *  screen is read from further off, also where the chart stands in a narrow column */
const WORDS_GROW_FROM = 400;
const WORDS_GROW_TO = 1100;
const WORDS_GROW_MAX = 1.375;

/** a wide chart grows this share as fast as its width, up to this much of its phone height */
const GROW_RATE = 0.25;
const GROW_MAX = 1.5;

/** the air two axis words keep between them, in their own font size */
const GAP_EM = 0.6;

export type Anchor = 'start' | 'middle' | 'end';

export interface PlacedWord {
  /** the x the word is anchored at */
  at: number;
  text: string;
  anchor: Anchor;
}

/**
 * The box's width, measured: its layout width at once (a sheet scaling in still reports its final width there) and then
 * every resize. A box that measures nothing (hidden, not laid out, no observer as in the unit tests) keeps the last width.
 * The third is the width of the window the box stands in, which its words are sized by (`wordSize`).
 */
export function useChartWidth(): readonly [(node: HTMLElement | null) => (() => void) | undefined, number, number] {
  const [width, setWidth] = useState(FRAME_W);
  const [page, setPage] = useState(0);
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    const view = node.ownerDocument.defaultView;
    const take = (measured: number) => {
      if (measured > 0) setWidth(Math.round(measured));
      const around = node.ownerDocument.documentElement.clientWidth;
      if (around > 0) setPage(Math.round(around));
    };
    const resized = () => take(node.clientWidth);
    resized();
    // a chart in a column of a fixed width is not resized with its window
    view?.addEventListener('resize', resized);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(([entry]) => take(entry.contentRect.width)) : null;
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      view?.removeEventListener('resize', resized);
    };
  }, []);
  return [ref, width, Math.max(width, page)] as const;
}

/** a chart three times as wide is not three times as tall, nor a strip; under the phone frame it shrinks with its width */
export function chartHeight(base: number, width: number): number {
  const ratio = width / FRAME_W;
  const grow = ratio <= 1 ? ratio : Math.min(GROW_MAX, 1 + (ratio - 1) * GROW_RATE);
  return Math.round(base * grow);
}

/** the size a chart writes a word at in a window this wide, from its phone size; whatever is measured from a word takes
 *  this one */
export function wordSize(base: number, page: number): number {
  const share = Math.min(1, Math.max(0, (page - WORDS_GROW_FROM) / (WORDS_GROW_TO - WORDS_GROW_FROM)));
  // half pixels, rounded down: windows of about one width read alike, and none passes the limit
  return Math.max(base, Math.floor(base * (1 + share * (WORDS_GROW_MAX - 1)) * 2) / 2);
}

const THIN = new Set('iljI.,:;\'’!|ı \u00a0');
const NARROW = new Set('tfr-');
const WIDE = new Set('mwMW%@…');

/** a letter's width in ems, from the app's own typefaces: a word read narrower than it is drawn lets two words touch */
function letterEm(letter: string): number {
  if (THIN.has(letter)) return 0.29;
  if (NARROW.has(letter)) return 0.4;
  if (WIDE.has(letter)) return 0.92;
  if (letter >= '0' && letter <= '9') return 0.61;
  return letter === letter.toLowerCase() ? 0.59 : 0.71;
}

/** estimated from the word's own letters: month and weekday words differ in length between the app's languages */
export function wordWidth(text: string, fontSize: number): number {
  let ems = 0;
  for (const letter of text) ems += letterEm(letter);
  return ems * fontSize;
}

/** what a letter takes above and below the base line it is written on, in its font size */
const ASCENT_EM = 0.75;
const DESCENT_EM = 0.22;

/** how high and how low a word written on the base line `y` reaches */
export const wordReach = (y: number, fontSize: number): readonly [number, number] => [y - ASCENT_EM * fontSize, y + DESCENT_EM * fontSize];

/** the base lines whose words end right above, or begin right under, `edge` */
export const baseAbove = (edge: number, fontSize: number): number => edge - DESCENT_EM * fontSize;
export const baseUnder = (edge: number, fontSize: number): number => edge + ASCENT_EM * fontSize;

/** the white between a line's edge and the nearest letter, at the axis words' phone size: less reads as touching */
const LINE_AIR = 4;
/** from the middle of a line's stroke to the nearest letter of a word beside it */
export const lineAir = (stroke: number, fontSize: number): number => stroke / 2 + LINE_AIR * (fontSize / AXIS_WORD);

/** the strip under a plot its axis words stand in: the word's own height and the air over it */
const LABEL_AIR = 7.5;
export const labelZone = (fontSize: number): number => Math.floor(fontSize + LABEL_AIR);

export function wordSpan(word: PlacedWord, fontSize: number): readonly [number, number] {
  const width = wordWidth(word.text, fontSize);
  if (word.anchor === 'start') return [word.at, word.at + width];
  if (word.anchor === 'end') return [word.at - width, word.at];
  return [word.at - width / 2, word.at + width / 2];
}

/** a word stands centred on its mark; only where it would leave the picture is it turned inward */
export function inwardAnchor(at: number, text: string, fontSize: number, right: number, left = 0): Anchor {
  const half = wordWidth(text, fontSize) / 2;
  if (at - half < left) return 'start';
  return at + half > right ? 'end' : 'middle';
}

/** a text cut at a letter where its room ends */
export function cutToFit(text: string, fontSize: number, room: number): string {
  if (wordWidth(text, fontSize) <= room) return text;
  const letters = [...text];
  while (letters.length > 1 && wordWidth(`${letters.join('')}…`, fontSize) > room) letters.pop();
  return `${letters.join('').trimEnd()}…`;
}

/** a line of a scrub's tip: its words, their size and how far from the tip's left edge they begin */
export interface TipLine {
  text: string;
  size: number;
  at: number;
}

/** the air right of a tip's longest line */
const TIP_AIR = 8;

/** a tip's box: its usual width, wider only for a line that needs it, never wider than the picture */
export function tipWidth(usual: number, lines: readonly TipLine[], room: number): number {
  return Math.min(room, Math.max(usual, ...lines.map((line) => line.at + wordWidth(line.text, line.size) + TIP_AIR)));
}

const touches = (before: PlacedWord, after: PlacedWord, fontSize: number): boolean =>
  wordSpan(after, fontSize)[0] < wordSpan(before, fontSize)[1] + GAP_EM * fontSize;

/** no two words, left to right, closer than the air they keep */
export function wordsClear(words: readonly PlacedWord[], fontSize: number): boolean {
  return words.every((word, i) => i === 0 || !touches(words[i - 1], word, fontSize));
}

function everyKth<T extends PlacedWord>(words: readonly T[], step: number, fontSize: number): T[] {
  const last = words.length - 1;
  const picked: T[] = [];
  for (let i = 0; i < last; i += step) picked.push(words[i]);
  // the last word always stands: a stride word crowding it gives way
  const before = picked.at(-1);
  if (picked.length > 1 && before && touches(before, words[last], fontSize)) picked.pop();
  picked.push(words[last]);
  return picked;
}

/** the axis words that fit: the first and the last, and between them every k-th at the smallest k where none touch */
export function fittingWords<T extends PlacedWord>(words: readonly T[], fontSize: number): T[] {
  const shown = words.filter((word) => word.text !== '');
  if (shown.length === 0) return [];
  for (let step = 1; step < shown.length; step++) {
    const picked = everyKth(shown, step, fontSize);
    if (wordsClear(picked, fontSize)) return picked;
  }
  return [shown[0]];
}

function pointAnchor(index: number, count: number): Anchor {
  if (index === 0) return 'start';
  return index === count - 1 ? 'end' : 'middle';
}

/** the words under a row of points that fit: the first point's word stands at the left edge, the last's at the right.
 *  `narrow` is the chart's own choice for a box where `labels` do not all fit (a month's weekly days, not every third day) */
export function pointWords(
  labels: readonly string[],
  count: number,
  x: (index: number) => number,
  fontSize: number,
  narrow?: readonly string[],
): (PlacedWord & { index: number })[] {
  const place = (texts: readonly string[]) => texts.map((text, index) => ({ index, text, at: x(index), anchor: pointAnchor(index, count) }));
  const words = place(labels);
  const crowded = narrow !== undefined && !wordsClear(words.filter((word) => word.text !== ''), fontSize);
  return fittingWords(crowded ? place(narrow) : words, fontSize);
}
