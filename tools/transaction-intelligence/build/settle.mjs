const RANK = { curated: 0, source: 1, ai: 2 };

const same = (a, b) => a.cat === b.cat;

/**
 * What several entries on one key say together. The best origin speaks; within it, one main category gives that main's
 * Other, and two mains give nothing.
 */
export function settle(claims, tree) {
  const best = Math.min(...claims.map(({ origin }) => RANK[origin]));
  const speaking = claims.filter(({ origin }) => RANK[origin] === best);
  const [first] = speaking;
  const { origin } = first;
  // one reliable entry is enough to believe the key
  const unsure = speaking.every((claim) => claim.unsure);
  if (speaking.every((claim) => same(claim, first))) {
    return { outcome: claims.every((claim) => same(claim, first)) ? 'agreed' : 'outranked', answer: { cat: first.cat, mixed: speaking.some(({ mixed }) => mixed), origin, unsure } };
  }
  const other = tree.otherOf(first.cat);
  if (other && speaking.every(({ cat }) => tree.otherOf(cat) === other)) return { outcome: 'widened', answer: { cat: other, mixed: true, origin, unsure } };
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
