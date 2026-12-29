const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** an id in a path: a uuid, a run of digits (a cursor, a seq) or a long
 *  token carrying a digit (a hash, a party's own id) — file names keep their dot */
const isIdSegment = (segment: string): boolean =>
  UUID.test(segment) || /^\d{4,}$/.test(segment) || (segment.length >= 16 && /\d/.test(segment) && !segment.includes('.'));

// a link's token may hold no digit at all: after these a long URL-safe segment is the token
const TOKEN_AFTER: ReadonlySet<string> = new Set(['join', 'invite', 'invites']);
const isLinkToken = (segment: string, before: string | undefined): boolean =>
  !!before && TOKEN_AFTER.has(before) && segment.length >= 16 && /^[\w-]+$/.test(segment);

const scrubSegments = (path: string): string =>
  path
    .split('/')
    .map((s, i, all) => (isIdSegment(s) || isLinkToken(s, all[i - 1]) ? ':id' : s))
    .join('/');

// a span names the ROUTE, never the row (financial app): ids, queries and fragments go; the hash path survives as a pattern
export function scrubUrl(raw: string): string {
  const [beforeHash, ...hashParts] = raw.split('#');
  const base = beforeHash.split('?')[0];
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(base)?.[0] ?? '';
  const path = scrubSegments(base.slice(origin.length));
  if (hashParts.length === 0) return `${origin}${path}`;
  return `${origin}${path}#${scrubSegments(hashParts.join('#').split('?')[0])}`;
}
