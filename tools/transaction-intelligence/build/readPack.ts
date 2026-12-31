import { merchantKey } from '../../../apps/web/src/domain/merchantKey';

export type Direction = 'in' | 'out';
export type Origin = 'curated' | 'source' | 'ai';
/** where the real business stands in a text that names a processor */
export type Shows = 'after' | 'before' | 'description' | 'nowhere';
export type TermMatch = 'word' | 'prefix' | 'suffix' | 'part';

/** category, the Other of its main ('' when it has none), sells across subcategories, origin, a type known to be unreliable */
export type PackAnswer = readonly [cat: string, other: string, mixed: 0 | 1, origin: Origin, unsure: 0 | 1];

/** sorted lines of `key TAB index of the answer in base 36 NEWLINE`: searched where it lies, so opening a pack costs nothing */
type Lines = string;

export interface Pack {
  format: 1;
  /** the category tree it was built against (treeVersion.ts): an app whose tree differs does not use it */
  tree: string;
  answers: readonly PackAnswer[];
  merchants: Readonly<Record<Direction, Lines>>;
  terms: Readonly<Record<Direction, Readonly<Record<TermMatch, Lines>>>>;
  /** what a processor's text starts with, as `plainText` spells it, longest first */
  processors: readonly (readonly [prefix: string, shows: Shows])[];
}

export interface Payment {
  merchant: string;
  description?: string;
  direction: Direction;
}

export interface PackFinding {
  cat: string;
  /** the category is an Other because the business sells across subcategories: a receipt or the person's history knows more */
  mixed: boolean;
  how: 'merchant' | 'processor' | 'term';
  origin: Origin;
}

const LETTERS: Readonly<Record<string, string>> = { ı: 'i', ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd' };

/** one spelling for a letter with and without its mark: a statement prints "SOK" and "CAFE" for "Şok" and "Café" */
export const foldLetters = (text: string): string =>
  text.normalize('NFD').replaceAll(/\p{M}/gu, '').toLowerCase().replaceAll(/[ıßøæœłđ]/g, (letter) => LETTERS[letter]);

/** the key of a text in a pack: the app's own, over folded letters */
export const packKey = (text: string): string => merchantKey(foldLetters(text));

/** a text as a processor's prefix is compared with it: folded, with single spaces and none around the star or underscore */
export const plainText = (text: string): string =>
  foldLetters(text).replaceAll(/\s+/g, ' ').replaceAll(/ ?([*_]) ?/g, '$1').trim();

const TITLE = /^(?:dhr|de heer|hr|mevr|mevrouw|mw|mej|fam|familie|herr|frau|mr|mrs|ms|sayin)\b\.? \p{L}/u;
// "'t Smulhuis" loses its apostrophe on a statement: a lone t is the article
const INITIALS = /^(?!t )(?:\p{L}\.? ){1,4}\p{L}{2}|^(?:\p{L}\.){1,5} ?\p{L}{2}/u;

/** a title or initials with a name behind them: a word in it that looks like a trade is a surname */
export function namesOnePerson(text: string): boolean {
  const plain = plainText(text);
  return TITLE.test(plain) || INITIALS.test(plain);
}

function find(pack: Pack, lines: Lines, key: string): PackAnswer | undefined {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const start = lines.lastIndexOf('\n', Math.floor((low + high) / 2) - 1) + 1;
    const tab = lines.indexOf('\t', start);
    const end = lines.indexOf('\n', tab);
    const found = lines.slice(start, tab);
    if (found === key) return pack.answers[Number.parseInt(lines.slice(tab + 1, end), 36)];
    if (found < key) low = end + 1;
    else high = start;
  }
  return undefined;
}

const isLetterOrDigit = (char: string | undefined): boolean => !!char && /[\p{L}\p{N}]/u.test(char);

/** the text goes on as another word would: "separate" does not start with "sepa" */
const endsThere = (text: string, prefix: string, at: number): boolean =>
  !isLetterOrDigit(prefix.at(-1)) || !isLetterOrDigit(text[at + prefix.length]);

function placeOf(text: string, marker: string): number {
  for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker, at + 1)) {
    if (!isLetterOrDigit(text[at - 1]) && endsThere(text, marker, at)) return at;
  }
  return -1;
}

const startOf = (pack: Pack, text: string) => pack.processors.find(([prefix]) => text.startsWith(prefix) && endsThere(text, prefix, 0));

/** the name in front of a processor: "<name> via <processor>", or one whose mark is known to stand behind the name */
function nameBefore(pack: Pack, text: string): string {
  for (const [prefix, shows] of pack.processors) {
    const at = shows === 'before' ? placeOf(text, prefix) : placeOf(text, `via ${prefix}`);
    if (at > 0) return text.slice(0, at).trim();
  }
  return '';
}

interface Shown {
  /** what stands in a name's place */
  names: string[];
  /** pieces of a free text: a merchant when a piece is one, never read for the words in it */
  pieces: string[];
}

const NOTHING: Shown = { names: [], pieces: [] };

function inDescription(pack: Pack, description: string): Shown {
  const before = nameBefore(pack, description);
  if (before) return { names: [before], pieces: [] };
  const named = /\b(?:inzake|aankoop bij|purchase at|einkauf bei) ([^,;]+)/.exec(description);
  return { names: named ? [named[1]] : [], pieces: [description, ...description.split(/[,;:/|*]| - /)] };
}

/** the name a processor's text shows, or null when the text names no processor */
function behindProcessor(pack: Pack, merchant: string, description: string): Shown | null {
  const before = nameBefore(pack, merchant);
  if (before) return { names: [before], pieces: [] };
  let rest = merchant;
  let start = startOf(pack, rest);
  if (!start) return null;
  // a wallet's mark can stand in front of a terminal's
  while (start?.[1] === 'after') {
    rest = rest.slice(start[0].length).replace(/^[^\p{L}\p{N}]+/u, '');
    start = startOf(pack, rest);
  }
  if (!start && packKey(rest)) return { names: [rest], pieces: [] };
  return description ? inDescription(pack, description) : NOTHING;
}

/** a country as a card line closes with it, or the end of a web address ("Netflix.com") */
const PLACE_BEHIND = /(?: (?:nld|bel|deu|tur|nl|be)|\.(?:com|nl|be|de|eu|com\.tr))$/;

function* keysOf(name: string): Generator<string> {
  yield packKey(name);
  // what follows a till's number is the branch and the town, and no list holds every town
  const beforeNumber = /^(.*?\p{L}.*?)(?:,pas\d| \p{L}{0,3}\d{2,})/u.exec(name)?.[1];
  if (beforeNumber) yield packKey(beforeNumber);
  if (PLACE_BEHIND.test(name)) yield packKey(name.replace(PLACE_BEHIND, ''));
}

function merchantIn(pack: Pack, names: readonly string[], direction: Direction): PackAnswer | undefined {
  for (const name of names) {
    for (const key of keysOf(name)) {
      const answer = key ? find(pack, pack.merchants[direction], key) : undefined;
      if (answer) return answer;
    }
  }
  return undefined;
}

interface TermHit {
  from: number;
  to: number;
  answer: PackAnswer;
}

const PHRASE_WORDS = 3;
const SHORTEST_ENDING = 3;
export const SHORTEST_PART = 6;

function* slicesOf(word: string): Generator<[TermMatch, from: number, to: number]> {
  for (let length = SHORTEST_ENDING; length <= word.length; length++) {
    yield ['prefix', 0, length];
    yield ['suffix', word.length - length, word.length];
    for (let from = 0; length >= SHORTEST_PART && from + length <= word.length; from++) yield ['part', from, from + length];
  }
}

function termHits(pack: Pack, key: string, direction: Direction): TermHit[] {
  const lines = pack.terms[direction];
  const hits: TermHit[] = [];
  const note = (match: TermMatch, from: number, to: number) => {
    const answer = lines[match] ? find(pack, lines[match], key.slice(from, to)) : undefined;
    if (answer) hits.push({ from, to, answer });
  };
  const words = key.split(' ');
  let at = 0;
  words.forEach((word, index) => {
    let to = at - 1;
    for (const next of words.slice(index, index + PHRASE_WORDS)) {
      to += next.length + 1;
      note('word', at, to);
    }
    for (const [match, from, end] of slicesOf(word)) note(match, at + from, at + end);
    at += word.length + 1;
  });
  return hits;
}

/** two trades in one name: the Other of the main they share, or nothing */
function agreed(answers: readonly PackAnswer[]): PackAnswer | undefined {
  const [first] = answers;
  if (!first || answers.every(([cat]) => cat === first[0])) return first;
  const [, other, , origin] = first;
  return other && answers.every((answer) => answer[1] === other) ? [other, other, 1, origin, 0] : undefined;
}

function termIn(pack: Pack, names: readonly string[], direction: Direction): PackAnswer | undefined {
  for (const name of names) {
    if (namesOnePerson(name)) continue;
    const hits = termHits(pack, packKey(name), direction);
    // a term inside a longer one says less than it: "bakkerij" in "banketbakkerij"
    const whole = hits.filter((hit) => !hits.some((other) => other.from <= hit.from && other.to >= hit.to && other.to - other.from > hit.to - hit.from));
    const answer = agreed(whole.map((hit) => hit.answer));
    if (answer) return answer;
  }
  return undefined;
}

const finding = (answer: PackAnswer, how: PackFinding['how']): PackFinding => ({ cat: answer[0], mixed: answer[2] === 1, how, origin: answer[3] });

/**
 * What the pack says about a payment, or null. Money coming in from a shop finds nothing: it may be a refund, but as well
 * the wages of somebody who works there.
 */
export function readPack(pack: Pack, payment: Payment): PackFinding | null {
  const merchant = plainText(payment.merchant);
  const description = plainText(payment.description ?? '');
  // a payment request is a person asking for money, whatever else the text says
  if (pack.processors.some(([mark, shows]) => shows === 'nowhere' && (placeOf(merchant, mark) >= 0 || placeOf(description, mark) >= 0))) return null;

  const { direction } = payment;
  const shown = behindProcessor(pack, merchant, description);
  const direct = merchantIn(pack, [merchant], direction);
  const behind = shown ? merchantIn(pack, [...shown.names, ...shown.pieces], direction) : undefined;
  const known = direct ?? behind;
  // the app's key drops some processors by itself, so the name behind one can be found either way
  const how = shown && known === behind ? 'processor' : 'merchant';
  if (known && known[4] === 0) return finding(known, how);
  const term = termIn(pack, shown ? shown.names : [merchant], direction);
  if (term) return finding(term, 'term');
  return known ? finding(known, how) : null;
}
