const RANK = { curated: 0, source: 1, ai: 2 };

const same = (a, b) => a.cat === b.cat;
const agree = (claims) => claims.every((claim) => same(claim, claims[0]));
const mixedIn = (claims) => claims.some(({ mixed }) => mixed);

/** a business's own name says more of a key than another business's alias or statement spelling */
function voicesOf(claims) {
  const named = claims.filter(({ byName }) => byName);
  return named.length > 0 ? named : claims;
}

/**
 * What several entries on one key say together. The best origin speaks, and within it the entries that carry the key as
 * their name. Where they differ, a lesser origin that sides with one of them decides; else one main category gives that
 * main's Other, and two mains give nothing.
 */
export function settle(claims, tree) {
  const best = Math.min(...claims.map(({ origin }) => RANK[origin]));
  const speaking = claims.filter(({ origin }) => RANK[origin] === best);
  const voices = voicesOf(speaking);
  const [first] = voices;
  // one reliable entry is enough to believe the key
  const answerOf = (cat, mixed) => ({ cat, mixed, origin: first.origin, unsure: voices.every((claim) => claim.unsure) });
  if (agree(voices)) {
    const outcome = (agree(claims) && 'agreed') || (agree(speaking) && 'outranked') || 'named';
    return { outcome, answer: answerOf(first.cat, mixedIn(voices)) };
  }
  const lesser = voicesOf(claims.filter(({ origin }) => RANK[origin] > best));
  const backed = lesser.length > 0 && agree(lesser) ? voices.filter((claim) => same(claim, lesser[0])) : [];
  if (backed.length > 0) return { outcome: 'backed', answer: answerOf(backed[0].cat, mixedIn(backed)) };
  const other = tree.otherOf(first.cat);
  if (other && voices.every(({ cat }) => tree.otherOf(cat) === other)) return { outcome: 'widened', answer: answerOf(other, true) };
  return { outcome: 'dropped', answer: null };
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
