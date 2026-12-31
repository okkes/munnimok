// the server's KeywordPredictor follows the same rule; both suites read server/tests/fixtures/keyword-prediction-vectors.json

/** up to here a keyword is an abbreviation ("ns", "bus"): it counts only between spaces, or a reference code holds it */
const ABBREVIATION = 3;
/** from here a keyword may open or close a longer word: Dutch writes compounds as one ("buurtsupermarkt",
 *  "tandartsenpraktijk"). A shorter one sits inside unrelated words too ("action" in "transaction") */
const COMPOUND = 8;

/** a bank writes capitals and drops the marks on letters: "PATHÉ" and "pathe", "BAHÇESİ" and "bahçesi" read the same */
const plain = (text: string): string => text.normalize('NFD').replaceAll(/\p{Mn}/gu, '').toLowerCase().replaceAll('ı', 'i');

// the rules are a fixed list read for every payment
const plainKeywords = new Map<string, string>();
function plainKeyword(keyword: string): string {
  const known = plainKeywords.get(keyword);
  if (known !== undefined) return known;
  const made = plain(keyword);
  plainKeywords.set(keyword, made);
  return made;
}

const isLetter = (char: string): boolean => /\p{L}/u.test(char);
const isDigit = (char: string): boolean => char >= '0' && char <= '9';

/** whether a keyword's edge is the edge of a word: a shop number may be glued to a name, not to a name ending in a digit */
const isEdge = (beside: string | undefined, edge: string): boolean => !beside || (!isLetter(beside) && !(isDigit(beside) && isDigit(edge)));

/** answers whether a keyword stands in the text */
export function keywordFinder(text: string): (keyword: string) => boolean {
  const haystack = plain(text);
  const words = new Set(haystack.split(/\s+/));
  return (written) => {
    const keyword = plainKeyword(written);
    if (keyword.length <= ABBREVIATION) return words.has(keyword);
    for (let at = haystack.indexOf(keyword); at >= 0; at = haystack.indexOf(keyword, at + 1)) {
      const opens = isEdge(haystack[at - 1], keyword[0]);
      const closes = isEdge(haystack[at + keyword.length], keyword.at(-1)!);
      if ((opens && closes) || (keyword.length >= COMPOUND && (opens || closes))) return true;
    }
    return false;
  };
}
