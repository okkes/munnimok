// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { MunniDB } from './schema';
import { Repo } from './repo';
import { DexieBackend } from './backend';
import { HlcClock } from '@/sync/hlc';
import { DEMO_SPACE_ID, seedDemoIfNeeded } from './seed';
import { seedRichDemo } from './demo-rich';
import { budgetOptsFor, budgetPeriodAt } from '@/domain/budgets';
import { eventsOfSpace } from '@/application/eventStore';

/** seedRichDemo is gated off in the unit-test runner, so this suite drives it explicitly */
async function freshDemo(): Promise<MunniDB> {
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('munni_demo');
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
  const db = new MunniDB('munni_demo');
  const repo = new Repo(new DexieBackend(db), new HlcClock('demo-test'), { trackOutbox: false });
  await seedDemoIfNeeded(repo);
  await seedRichDemo(repo);
  return db;
}

const live = <T extends { deleted: number; spaceId?: string }>(rows: T[]): T[] =>
  rows.filter((r) => r.deleted === 0);

describe('rich demo seed', () => {
  let db: MunniDB;
  beforeEach(async () => {
    db = await freshDemo();
  });

  it('populates every feature so each surface has something to show', async () => {
    expect(live(await db.budgets.toArray()).length).toBeGreaterThanOrEqual(4);
    expect(live(await db.goals.toArray()).length).toBeGreaterThanOrEqual(3);
    const loans = live(await db.accounts.toArray()).filter((a) => ['loan', 'mortgage', 'credit'].includes(a.type));
    expect(loans.length).toBeGreaterThanOrEqual(3);
    expect(live(await db.eventInfos.toArray()).length).toBeGreaterThanOrEqual(2);
    // the demo's events are the demo space's, as anyone's are: through a link in each event's own scope
    expect((await eventsOfSpace(new DexieBackend(db), DEMO_SPACE_ID)).map((event) => event.id).sort()).toEqual(['demo_evt_bcn', 'demo_evt_wed']);
    expect(await db.events.count()).toBe(0);
    expect(live(await db.recurrings.toArray()).length).toBeGreaterThanOrEqual(5);
    expect(live(await db.plans.toArray())).toHaveLength(1);
    expect(live(await db.planSubjects.toArray()).length).toBeGreaterThanOrEqual(6);
    expect(live(await db.holdings.toArray()).length).toBeGreaterThanOrEqual(4);
    expect(live(await db.lots.toArray()).length).toBeGreaterThanOrEqual(5);
    expect(live(await db.goalContributions.toArray()).length).toBeGreaterThanOrEqual(3);
    expect(live(await db.storeConns.toArray()).map((c) => c.store).sort((a, b) => a.localeCompare(b))).toEqual(['ah', 'jumbo']);
    expect((await db.connectorConns.toArray()).map((c) => c.state).sort((a, b) => a.localeCompare(b))).toEqual(['active', 'needs_reauth']);
    expect(live(await db.receipts.toArray()).filter((r) => r.instanceId === 'demo_conn_ah').length).toBeGreaterThanOrEqual(2);
    db.close();
  });

  it('all dates are relative — nothing is stranded in the past or future', async () => {
    const today = new Date();
    const yearAgo = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate());
    const txs = live(await db.transactions.toArray());
    const dates = txs.map((t) => t.date).sort();
    expect(dates.at(-1)! <= `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`).toBe(true);
    const bcn = (await db.eventInfos.get('demo_evt_bcn'))!;
    expect(bcn.from! <= dates.at(-1)!).toBe(true);
    for (const budget of live(await db.budgets.toArray())) {
      expect(new Date(budget.anchor) >= yearAgo).toBe(true);
    }
    db.close();
  });

  it('seeds the edge cases the features are meant to teach', async () => {
    const eatout = (await db.budgets.get('demo_bud_eatout'))!;
    expect(eatout.amountCents).toBeLessThan(10_000);
    const nflx = live(await db.transactions.toArray()).filter((t) => t.recurringId === 'demo_rec_netflix');
    const amounts = nflx.map((t) => -t.amountCents).sort();
    expect(amounts).toContain(1399);
    expect(amounts).toContain(1599);
    expect((await db.holdings.get('demo_h_btc'))!.assetClass).toBe('crypto');
    expect(live(await db.lots.toArray()).some((l) => l.kind === 'dividend')).toBe(true);
    expect((await db.recurrings.get('demo_rec_disney'))!.active).toBe(0);
    db.close();
  });

  it('the weekly budget starts with a whole week, so its bars stand a week apart whatever day the demo is opened', async () => {
    const coffee = live(await db.budgets.toArray()).find((budget) => budget.every === 'week')!;
    const opts = budgetOptsFor(await db.spaces.get(DEMO_SPACE_ID));
    const starts = [0, 1, 2].map((i) => Date.parse(budgetPeriodAt(coffee, i, opts).start));
    expect(starts.slice(1).map((start, i) => (start - starts[i]) / 86_400_000)).toEqual([7, 7]);
  });

  it('#352 (user): two accounts move money between them — the legs pair up on the same day', async () => {
    const paypal = (await db.accounts.get('demo_paypal'))!;
    expect(paypal.name).toBe('PayPal');
    const txs = live(await db.transactions.toArray());
    const byId = new Map(txs.map((t) => [t.id, t]));
    const pairs = txs.filter((t) => t.accountId === 'demo_main' && t.linkedAccountId === 'demo_paypal');
    expect(pairs.length).toBeGreaterThanOrEqual(2);
    for (const out of pairs) {
      const other = byId.get(out.transferPeerId ?? '')!;
      expect(other.transferPeerId).toBe(out.id);
      expect(other.accountId).toBe('demo_paypal');
      expect(other.date).toBe(out.date);
    }
    expect(pairs.some((out) => byId.get(out.transferPeerId!)!.amountCents > 0)).toBe(true);
    expect(pairs.some((out) => byId.get(out.transferPeerId!)!.amountCents < 0)).toBe(true);
    db.close();
  });

  it('re-seeds clean after a wipe (logout → login)', async () => {
    await db.budgets.where('id').equals('demo_bud_groceries').delete();
    db.close();
    const db2 = await freshDemo();
    expect(await db2.budgets.get('demo_bud_groceries')).toBeTruthy();
    db2.close();
  });
});
