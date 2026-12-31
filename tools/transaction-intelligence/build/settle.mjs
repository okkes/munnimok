/**
 * How far a claim's category is believed. A source says what kind of business a name is; the category then comes from the
 * translation of that kind, and a translation a model wrote is believed less than an entry a model wrote about that very
 * business.
 */
const rankOf = ({ origin, translated }) => {
  if (origin === 'curated') return 0;
  if (origin === 'ai') return 2;
  return translated === 'ai' ? 3 : 1;
};

/** nothing a model had a hand in is called a source's */
const originOf = ({ origin, translated }) => (origin === 'source' && translated === 'ai' ? 'ai' : origin);

const same = (a, b) => a.cat === b.cat;
const agree = (claims) => claims.every((claim) => same(claim, claims[0]));
const mixedIn = (claims) => claims.some(({ mixed }) => mixed);

/** a business's own name says more of a key than another business's alias or statement spelling */
function voicesOf(claims) {
  const named = claims.filter(({ byName }) => byName);
  return named.length > 0 ? named : claims;
}

/**
 * What several entries on one key say together. The best believed speak, and among them the entries that carry the key
 * as their name. Where they differ, lesser ones that side with one of them decide; else one main category gives that
 * main's Other, and two mains give nothing.
 */
export function settle(claims, tree) {
  const best = Math.min(...claims.map(rankOf));
  const speaking = claims.filter((claim) => rankOf(claim) === best);
  const voices = voicesOf(speaking);
  const [first] = voices;
  // one reliable entry is enough to believe the key
  const answerOf = (cat, mixed) => ({ cat, mixed, origin: originOf(first), unsure: voices.every((claim) => claim.unsure) });
  if (agree(voices)) {
    const outcome = (agree(claims) && 'agreed') || (agree(speaking) && 'outranked') || 'named';
    return { outcome, rank: best, answer: answerOf(first.cat, mixedIn(voices)) };
  }
  const lesser = voicesOf(claims.filter((claim) => rankOf(claim) > best));
  const backed = lesser.length > 0 && agree(lesser) ? voices.filter((claim) => same(claim, lesser[0])) : [];
  if (backed.length > 0) return { outcome: 'backed', rank: best, answer: answerOf(backed[0].cat, mixedIn(backed)) };
  const other = tree.otherOf(first.cat);
  if (other && voices.every(({ cat }) => tree.otherOf(cat) === other)) return { outcome: 'widened', rank: best, answer: answerOf(other, true) };
  return { outcome: 'dropped', rank: best, answer: null };
}

/** claims by key and direction, each settled, in the order of the keys */
export function settleAll(claims, tree) {
  const byKey = new Map();
  for (const claim of claims) {
    const place = `${claim.key}\t${claim.dir}`;
    if (!byKey.has(place)) byKey.set(place, []);
    byKey.get(place).push(claim);
  }
  const places = [...byKey.keys()];
  places.sort();
  return places.map((place) => {
    const [{ key, dir }] = byKey.get(place);
    return { key, dir, claims: byKey.get(place), ...settle(byKey.get(place), tree) };
  });
}
