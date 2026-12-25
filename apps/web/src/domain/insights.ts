import type { AccountRow, BudgetRow, RecurringRow } from '@/db/types';
import { budgetFamily, budgetOptsFor, budgetPeriodAt, budgetSpent, cycleIndex } from './budgets';
import { simulateDebtAlone, toPlanDebts } from './debtPlan';
import { loanRemainingCents, monthlyPaymentCents } from './debts';
import { billChanged, duplicateCharge, isFundingRec, missedCharge, salaryLate } from './insightCharges';
import type { Insight, InsightInputs, InsightKind, InsightSeverity } from './insightModel';
import { PERIODS_PER_YEAR, inCurrency, mainOf, spentCents } from './insightModel';
import { categoryDrift, expensiveWeekday, noSpendDays, spendingPace } from './insightSpending';
import { minorOfMajor, roundToMajor } from './currency';
import { convert } from './fx';
import { cycleMonths, recurringCurrency } from './recurring';
import { NO_RATE_BOOK } from './spaceLens';
import { detectPriceChange } from './recurringPrice';
import { merchantKey } from './merchantKey';
import { txTitle } from '@/lib/text';

export type { Insight, InsightInputs, InsightKind, InsightParam, InsightSeverity, InsightTopic } from './insightModel';

// #516: a detector below its threshold stays silent
// ids encode the subject so a dismissed insight returns only when the situation changes

/** a subscription that SUSTAINABLY charges more than it used to (half a unit a month at least); fixed costs answer to billChanged */
export function priceCreep(inputs: InsightInputs): Insight[] {
  const out: Insight[] = [];
  for (const rec of inputs.recurrings) {
    if (rec.deleted !== 0 || rec.active !== 1 || rec.kind !== 'subscription' || isFundingRec(rec, inputs.catalog)) continue;
    const charges = inputs.txs
      .filter((tx) => tx.deleted === 0 && tx.recurringId === rec.id && tx.amountCents < 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    // two consecutive charges at the new amount — one-off prorations stay silent
    const currency = recurringCurrency(rec, inputs.currency);
    const change = detectPriceChange(charges, currency);
    if (!change || change.toCents <= change.fromCents) continue;
    const deltaMonthly = Math.round((change.toCents - change.fromCents) / cycleMonths(rec));
    if (deltaMonthly < minorOfMajor(0.5, currency)) continue;
    const money = (cents: number) => ({ money: cents, currency });
    out.push({
      id: `creep:${rec.id}:${change.toCents}`,
      kind: 'creep',
      topic: 'subscriptions',
      severity: 'leak',
      impactCents: deltaMonthly * 12,
      icon: 'trending-up',
      titleKey: 'ins.creep.title',
      detailKey: 'ins.creep.detail',
      lineKey: 'ins.creep.line',
      params: { name: rec.name, from: money(change.fromCents), to: money(change.toCents), year: money(deltaMonthly * 12) },
      about: rec.name,
      chart: charges.filter((tx) => tx.currency === currency).slice(-8).map((tx) => -tx.amountCents),
      actionTo: `/recurring/${rec.id}`,
    });
  }
  return out;
}

/** a cost a month in the space's currency at the newest rate; null without a rate */
function monthlyInSpace(rec: RecurringRow, inputs: InsightInputs): number | null {
  const out = convert({ cents: Math.round(rec.amountCents / cycleMonths(rec)), currency: recurringCurrency(rec, inputs.currency) }, inputs.currency, 'latest', inputs.book);
  return out.kind === 'noRate' ? null : out.cents;
}

export function subscriptionOverlap(inputs: InsightInputs): Insight[] {
  const groups = new Map<string, { rec: RecurringRow; monthly: number }[]>();
  for (const rec of inputs.recurrings) {
    if (rec.deleted !== 0 || rec.active !== 1 || rec.kind !== 'subscription' || isFundingRec(rec, inputs.catalog)) continue;
    // the category as filed: a main holds services that do different jobs (internet and energy are both Housing)
    if (!rec.catId || mainOf(rec.catId, inputs.catalog) === 'general') continue;
    // a service without a rate is not counted: no sum here mixes two currencies
    const monthly = monthlyInSpace(rec, inputs);
    if (monthly === null) continue;
    const list = groups.get(rec.catId) ?? [];
    list.push({ rec, monthly });
    groups.set(rec.catId, list);
  }
  const out: Insight[] = [];
  for (const [catId, counted] of groups) {
    if (counted.length < 2) continue;
    const group = counted.map((entry) => entry.rec);
    const monthly = counted.reduce((sum, entry) => sum + entry.monthly, 0);
    out.push({
      id: `overlap:${catId}:${group.length}`,
      kind: 'overlap',
      topic: 'subscriptions',
      severity: 'leak',
      impactCents: monthly * 12,
      icon: 'content-copy',
      titleKey: 'ins.overlap.title',
      detailKey: 'ins.overlap.detail',
      lineKey: 'ins.overlap.line',
      params: { n: group.length, cat: { cat: catId }, names: group.map((r) => r.name).join(' + '), month: { money: monthly }, year: { money: monthly * 12 } },
      about: { cat: catId },
      actionTo: '/recurring',
    });
  }
  return out;
}

export function smallHabit(inputs: InsightInputs): Insight[] {
  const period = inputs.periods.at(-1);
  if (!period) return [];
  const groups = new Map<string, { name: string; count: number; totalCents: number }>();
  const itemAtMost = minorOfMajor(10, inputs.currency);
  for (const tx of inputs.txs) {
    if (tx.deleted !== 0 || !inCurrency(tx, inputs.currency)) continue;
    if (tx.date < period.start || tx.date > period.end) continue;
    const spent = spentCents(tx, inputs.catalog, { skipRecurring: true });
    if (spent <= 0 || spent > itemAtMost) continue;
    const key = merchantKey(tx.merchant);
    if (!key) continue;
    const group = groups.get(key) ?? { name: txTitle(tx), count: 0, totalCents: 0 };
    group.count += 1;
    group.totalCents += spent;
    groups.set(key, group);
  }
  const perYear = PERIODS_PER_YEAR[inputs.space?.periodType ?? 'month'];
  const out: Insight[] = [];
  const periodAtLeast = minorOfMajor(20, inputs.currency);
  for (const [key, group] of groups) {
    if (group.count < 8 || group.totalCents < periodAtLeast) continue;
    out.push({
      id: `habit:${key}:${period.start}`,
      kind: 'habit',
      topic: 'behaviour',
      severity: 'pattern',
      impactCents: group.totalCents * perYear,
      icon: 'coffee-outline',
      titleKey: 'ins.habit.title',
      detailKey: 'ins.habit.detail',
      lineKey: 'ins.habit.line',
      params: { name: group.name, n: group.count, period: { money: group.totalCents }, year: { money: group.totalCents * perYear } },
      about: group.name,
      actionTo: '/transactions',
    });
  }
  return out;
}

const budgetCyclesPerYear = (budget: BudgetRow, inputs: InsightInputs): number => {
  if (budget.every === 'week') return 52;
  if (budget.every === '2weeks') return 26;
  return budget.every === 'period' ? PERIODS_PER_YEAR[inputs.space?.periodType ?? 'month'] : 12;
};

export function budgetRealityCheck(inputs: InsightInputs): Insight[] {
  const out: Insight[] = [];
  for (const budget of inputs.budgets) {
    if (budget.deleted !== 0) continue;
    const opts = budgetOptsFor(inputs.space);
    const current = cycleIndex(budget, inputs.today, opts);
    if (current < 3) continue;
    const family = budgetFamily(budget.catIds, inputs.catalog);
    // like every insight, a payment in another currency stays out (inCurrency): no rate book is read here
    const lens = { currency: inputs.currency, book: NO_RATE_BOOK };
    const spends = [1, 2, 3].map((back) => budgetSpent(inputs.txs, family, budgetPeriodAt(budget, current - back, opts), lens).cents);
    if (!spends.every((spent) => spent > budget.amountCents)) continue;
    const suggested = roundToMajor(spends.reduce((sum, s) => sum + s, 0) / spends.length, inputs.currency);
    out.push({
      id: `budget:${budget.id}:${suggested}`,
      kind: 'budget',
      topic: 'budgets',
      severity: 'pattern',
      impactCents: (suggested - budget.amountCents) * budgetCyclesPerYear(budget, inputs),
      icon: 'wallet-outline',
      titleKey: 'ins.budget.title',
      detailKey: 'ins.budget.detail',
      lineKey: 'ins.budget.line',
      params: { name: budget.name, limit: { money: budget.amountCents }, suggested: { money: suggested } },
      about: budget.name,
      chart: spends.slice().reverse(),
      actionTo: `/budgets/${budget.id}/edit`,
    });
  }
  return out;
}

const owingDebts = (inputs: InsightInputs) =>
  inputs.loans
    .filter((a) => a.deleted === 0 && a.archived !== 1)
    .map((account) => ({ account, remainingCents: loanRemainingCents(account) }))
    .filter((d) => d.remainingCents > 0);

const EXTRA_STEPS = [25, 50, 100, 250, 500];

/** a round extra in proportion to the debt's own monthly payment: about a fifth of it, never under 25 units */
export function extraFor(minMonthlyCents: number, currency?: string): number {
  const steps = EXTRA_STEPS.map((step) => minorOfMajor(step, currency));
  return Math.max(steps[0], ...steps.filter((step) => step <= minMonthlyCents / 5));
}

const moneyOf = (cents: number, account: AccountRow) => ({ money: cents, ...(account.currency ? { currency: account.currency } : {}) });

// each debt with a known rate is walked alone by the payoff planner's engine, with and without the extra
// the biggest interest saving speaks; any payment cadence: the planner counts the payment per month
export function debtAcceleration(inputs: InsightInputs): Insight[] {
  let best: Insight | null = null;
  for (const entry of owingDebts(inputs)) {
    const [debt] = toPlanDebts([entry]);
    if (!debt?.aprKnown || debt.aprPct <= 0 || debt.minMonthlyCents <= 0) continue;
    const extra = extraFor(debt.minMonthlyCents, entry.account.currency);
    const base = simulateDebtAlone(debt, 0);
    const boosted = simulateDebtAlone(debt, extra);
    if (base.months === null || boosted.months === null) continue;
    const months = base.months - boosted.months;
    const interest = base.interestCents - boosted.interestCents;
    if (months < 2 || interest < minorOfMajor(20, entry.account.currency)) continue;
    if (best && (interest < best.impactCents || (interest === best.impactCents && best.id < `debtacc:${entry.account.id}`))) continue;
    best = {
      id: `debtacc:${entry.account.id}:${entry.remainingCents}`,
      kind: 'debtacc',
      topic: 'debt',
      severity: 'win',
      impactCents: interest,
      icon: 'rocket-launch-outline',
      titleKey: 'ins.debtacc.title',
      subKey: 'ins.debtacc.sub',
      detailKey: 'ins.debtacc.detail',
      params: { name: entry.account.name, extra: moneyOf(extra, entry.account), months, interest: moneyOf(interest, entry.account) },
      about: entry.account.name,
      actionTo: '/debts/plan',
    };
  }
  return best ? [best] : [];
}

export function debtClear(inputs: InsightInputs): Insight[] {
  const debts = owingDebts(inputs);
  if (debts.length < 2) return [];
  const total = debts.reduce((sum, d) => sum + d.remainingCents, 0);
  const small = [...debts].sort((a, b) => a.remainingCents - b.remainingCents || a.account.name.localeCompare(b.account.name))[0];
  const monthly = monthlyPaymentCents(small.account);
  if (small.remainingCents > Math.max(minorOfMajor(500, small.account.currency), 3 * monthly) || small.remainingCents > total * 0.25) return [];
  const [debt] = toPlanDebts([small]);
  const months = debt && monthly > 0 ? simulateDebtAlone(debt, 0).months : null;
  if (months !== null && months < 2) return [];
  const withPlan = months !== null;
  return [
    {
      id: `debtclear:${small.account.id}`,
      kind: 'debtclear',
      topic: 'debt',
      severity: 'win',
      impactCents: monthly > 0 ? monthly * 12 : small.remainingCents,
      icon: 'flag-checkered',
      titleKey: 'ins.debtclear.title',
      subKey: 'ins.debtclear.sub',
      detailKey: withPlan ? 'ins.debtclear.detail' : 'ins.debtclear.detailPlain',
      params: {
        name: small.account.name,
        amount: moneyOf(small.remainingCents, small.account),
        ...(withPlan ? { months, freed: moneyOf(monthly, small.account) } : {}),
      },
      about: small.account.name,
      actionTo: `/debts/${small.account.id}`,
    },
  ];
}

const DETECTORS = [
  missedCharge,
  salaryLate,
  duplicateCharge,
  priceCreep,
  billChanged,
  subscriptionOverlap,
  smallHabit,
  categoryDrift,
  spendingPace,
  expensiveWeekday,
  budgetRealityCheck,
  noSpendDays,
  debtAcceleration,
  debtClear,
];

/** praise is welcome, three cards of it at most — never above a leak */
const MAX_WINS = 3;

/** alerts first (they are about now), then what drains, how you spend, what a change wins */
const TIER: Record<InsightSeverity, number> = { alert: 0, leak: 1, pattern: 2, win: 3 };

const byRank = (a: Pick<Insight, 'severity' | 'impactCents' | 'id'>, b: Pick<Insight, 'severity' | 'impactCents' | 'id'>): number =>
  TIER[a.severity] - TIER[b.severity] || b.impactCents - a.impactCents || a.id.localeCompare(b.id);

export function collectInsights(inputs: InsightInputs): Insight[] {
  return DETECTORS.flatMap((detect) => detect(inputs)).sort(byRank);
}

export interface InsightGroup {
  /** the finding's own id when alone; `group:<kind>` for several */
  id: string;
  kind: InsightKind;
  severity: InsightSeverity;
  impactCents: number;
  members: Insight[];
}

// #516: findings of one kind share a card; dismissal stays per finding, so a new member joins while dismissed ones stay away
export function groupInsights(findings: readonly Insight[], maxWins = MAX_WINS): InsightGroup[] {
  const byKind = new Map<InsightKind, Insight[]>();
  for (const finding of [...findings].sort(byRank)) byKind.set(finding.kind, [...(byKind.get(finding.kind) ?? []), finding]);
  const groups = [...byKind.entries()].map(([kind, members]): InsightGroup => ({
    id: members.length === 1 ? members[0].id : `group:${kind}`,
    kind,
    severity: members[0].severity,
    impactCents: members.reduce((sum, m) => sum + m.impactCents, 0),
    members,
  }));
  groups.sort(byRank);
  let wins = 0;
  return groups.filter((group) => group.severity !== 'win' || ++wins <= maxWins);
}
