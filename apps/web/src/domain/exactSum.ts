/** up to `most` of one amount: identical lines, or the pieces of one line */
export interface SumPart {
  cents: number;
  most: number;
}

/** no way, exactly one (how many of each part it takes) or more than one */
export type ExactSum = { ways: 0 } | { ways: 1; counts: number[] } | { ways: 2 };

// the search keeps one bit per minor unit per part: beyond these it is not run, and the caller reads that as unclear
export const EXACT_SUM_MAX_PARTS = 120;
export const EXACT_SUM_MAX_CENTS = 600_000;

const has = (bits: Uint32Array, at: number): boolean => at >= 0 && ((bits[at >>> 5] >>> (at & 31)) & 1) === 1;

/** `out` = `src` moved up by `shift` bits; what passes the top is dropped */
function shiftInto(out: Uint32Array, src: Uint32Array, shift: number): void {
  const words = shift >>> 5;
  const bits = shift & 31;
  out.fill(0, 0, Math.min(words, out.length));
  for (let w = out.length - 1; w >= words; w--) {
    const from = w - words;
    // a shift by 32 is a shift by nothing in JavaScript, so a whole-word move carries nothing over
    const carried = bits > 0 && from > 0 ? src[from - 1] >>> (32 - bits) : 0;
    out[w] = (src[from] << bits) | carried;
  }
}

interface Reach {
  /** reached by at least one choice */
  one: Uint32Array;
  /** reached by two different choices or more */
  two: Uint32Array;
}

/** what the parts before plus 0..most of this one reach */
function withPart(before: Reach, part: SumPart, target: number, scratch: Uint32Array): Reach {
  const one = before.one.slice();
  const two = before.two.slice();
  for (let k = 1; k <= part.most && k * part.cents <= target; k++) {
    shiftInto(scratch, before.one, k * part.cents);
    for (let w = 0; w < one.length; w++) {
      two[w] |= scratch[w] & one[w];
      one[w] |= scratch[w];
    }
    shiftInto(scratch, before.two, k * part.cents);
    for (let w = 0; w < two.length; w++) two[w] |= scratch[w];
  }
  return { one, two };
}

/** the one choice that reaches `target`, walked back through what each part's predecessors reached */
function countsOf(parts: readonly SumPart[], reached: readonly Uint32Array[], target: number): number[] {
  const counts = parts.map(() => 0);
  let left = target;
  for (let at = parts.length - 1; at >= 0; at--) {
    const { cents, most } = parts[at];
    let k = 0;
    while (k < most && !has(reached[at], left - k * cents)) k++;
    counts[at] = k;
    left -= k * cents;
  }
  return counts;
}

/** how many choices of the parts add up to `target` exactly, counted up to two; null beyond the bounds. Every part's
 *  cents must be above nothing */
export function exactSum(parts: readonly SumPart[], target: number): ExactSum | null {
  if (parts.length > EXACT_SUM_MAX_PARTS || target > EXACT_SUM_MAX_CENTS) return null;
  if (target < 0) return { ways: 0 };
  const words = (target >>> 5) + 1;
  let reach: Reach = { one: new Uint32Array(words), two: new Uint32Array(words) };
  reach.one[0] = 1;
  const reached: Uint32Array[] = [];
  const scratch = new Uint32Array(words);
  for (const part of parts) {
    reached.push(reach.one);
    reach = withPart(reach, part, target, scratch);
  }
  if (has(reach.two, target)) return { ways: 2 };
  if (!has(reach.one, target)) return { ways: 0 };
  return { ways: 1, counts: countsOf(parts, reached, target) };
}
