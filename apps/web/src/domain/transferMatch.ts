// a transfer is one event with two legs: same |amount|, opposite signs, different accounts, dates within 2 days link
// conservative like the PayPal matcher: a tie leaves the legs unlinked for a human
// a leg whose linkedAccountId names the other's account is the strongest signal and wins ties
// a row of alike transfers pairs in order of date: the leg that left first is the one that lands first

export interface TransferLeg {
  id: string;
  accountId: string;
  amountCents: number;
  date: string;
  /** the same figure in two currencies is two payments, never one transfer */
  currency?: string;
  linkedAccountId?: string;
  transferPeerId?: string;
}

const DAY_MS = 86_400_000;

const daysApart = (a: string, b: string): number => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

const compatible = (out: TransferLeg, inc: TransferLeg, windowDays: number): boolean =>
  out.accountId !== inc.accountId &&
  out.currency === inc.currency &&
  Math.abs(out.amountCents) === inc.amountCents &&
  daysApart(out.date, inc.date) <= windowDays;

/** a leg pointing its linkedAccountId at the other leg's account is the strongest pairing signal */
const pointsAt = (a: TransferLeg, b: TransferLeg): boolean =>
  a.linkedAccountId === b.accountId || b.linkedAccountId === a.accountId;

/** the candidate nearest in date, when it is nearest ALONE: ambiguity is a human's call, like the PayPal matcher's rung 3 */
function nearestAlone(out: TransferLeg, candidates: readonly TransferLeg[]): TransferLeg | undefined {
  const sorted = [...candidates].sort((a, b) => daysApart(out.date, a.date) - daysApart(out.date, b.date));
  if (sorted.length === 0) return undefined;
  return sorted.length === 1 || daysApart(out.date, sorted[0].date) < daysApart(out.date, sorted[1].date) ? sorted[0] : undefined;
}

/** outgoingId → incomingId; each incoming leg is consumed once; legs with a transferPeerId never take part */
export function matchTransferPairs(legs: readonly TransferLeg[], windowDays = 2): Map<string, string> {
  const fresh = legs.filter((l) => !l.transferPeerId);
  const outgoing = fresh.filter((l) => l.amountCents < 0).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const incoming = fresh.filter((l) => l.amountCents > 0);
  const taken = new Set<string>();
  const pairs = new Map<string, string>();

  const open = (out: TransferLeg) => incoming.filter((inc) => !taken.has(inc.id) && compatible(out, inc, windowDays));
  // another ACCOUNT's leg that fits the same incoming leg as well: nobody can tell which of the two sent it
  const contested = (out: TransferLeg, inc: TransferLeg, fitsAsWell: (other: TransferLeg) => boolean) =>
    outgoing.some((other) => other.accountId !== out.accountId && !pairs.has(other.id) && compatible(other, inc, windowDays) && fitsAsWell(other));
  const pair = (out: TransferLeg, inc: TransferLeg) => {
    taken.add(inc.id);
    pairs.set(out.id, inc.id);
  };

  // legs that name an account choose first: an earlier leg that only fits by its day must not take their twin
  const unnamed: TransferLeg[] = [];
  for (const out of outgoing) {
    const named = open(out).filter((inc) => pointsAt(out, inc));
    if (named.length === 0) unnamed.push(out);
    // two named twins, or two legs naming one twin, tie: left for review
    else if (named.length === 1 && !contested(out, named[0], (other) => pointsAt(other, named[0]))) pair(out, named[0]);
  }
  for (const out of unnamed) {
    const pick = nearestAlone(out, open(out));
    if (pick && !contested(out, pick, (other) => daysApart(other.date, pick.date) === daysApart(out.date, pick.date))) pair(out, pick);
  }
  return pairs;
}
