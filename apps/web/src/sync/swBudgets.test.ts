// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { MunniDB } from '@/db/schema';
import { HlcClock } from './hlc';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { collectBudgetAlerts } from './swBudgets';
import { MANUAL_RATES_META_KEY } from '@/lib/rates';

const DB = 'munni_test_budget_alerts';
const SPACE = 's1';

// LOCAL date, like the app's localToday: toISOString() is UTC and puts the spend in yesterday's period early in a month
const localIso = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function seed(db: MunniDB, opts: { spentCents: number; notifyAtPct: number }) {
  const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await repo.upsert('budget', SPACE, 'b1', {
    name: 'Groceries',
    amountCents: 10_000,
    every: 'month',
    anchor: '2026-01-01',
    catIds: ['groceries'],
    notifyAtPct: opts.notifyAtPct,
    active: 1,
  });
  await repo.upsert('transaction', SPACE, 't1', {
    accountId: 'a',
    date: localIso(),
    amountCents: -opts.spentCents,
    currency: 'EUR',
    merchant: 'AH',
    catId: 'groceries',
    needsReview: 0,
  });
}

describe('collectBudgetAlerts (budgets design P4)', () => {
  beforeEach(() => {
    indexedDB.deleteDatabase(DB);
  });

  it('fires once per period when the threshold is crossed, localized', async () => {
    const db = new MunniDB(DB);
    await seed(db, { spentCents: 8500, notifyAtPct: 80 });

    const first = await collectBudgetAlerts(new DexieBackend(db), SPACE, 'en');
    expect(first).toHaveLength(1);
    expect(first[0].body).toBe('Groceries: 85% of the budget used');
    expect(first[0].title).toBe('P');
    expect(first[0].url).toBe(`./#/budgets/b1?space=${SPACE}`);

    expect(await collectBudgetAlerts(new DexieBackend(db), SPACE, 'en')).toHaveLength(0);
    db.close();
  });

  it('stays quiet below the threshold and without a configured threshold', async () => {
    const db = new MunniDB(DB);
    await seed(db, { spentCents: 5000, notifyAtPct: 80 });
    expect(await collectBudgetAlerts(new DexieBackend(db), SPACE, 'en')).toHaveLength(0);

    const repo = new Repo(new DexieBackend(db), new HlcClock('t2'), { trackOutbox: false });
    await repo.upsert('budget', SPACE, 'b1', { notifyAtPct: undefined });
    expect(await collectBudgetAlerts(new DexieBackend(db), SPACE, 'en')).toHaveLength(0);
    db.close();
  });

  it('a payment in another currency counts at the rate the device holds', async () => {
    const db = new MunniDB(DB);
    await seed(db, { spentCents: 7000, notifyAtPct: 80 });
    const store = new DexieBackend(db);
    const repo = new Repo(store, new HlcClock('t4'), { trackOutbox: false });
    await repo.upsert('transaction', SPACE, 't-usd', {
      accountId: 'a2', date: localIso(), amountCents: -2000, currency: 'USD', merchant: 'Abroad', catId: 'groceries', needsReview: 0,
    });
    await store.metaPut(MANUAL_RATES_META_KEY, { 'USD>EUR': 0.5 });
    // 70.00 and 20.00 dollars at a half: 80 of the budget's 100
    const alerts = await collectBudgetAlerts(store, SPACE, 'en');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].body).toContain('80%');
    db.close();
  });

  it('a budget holding a payment the device has no rate for is not warned about on a figure that leaves it out', async () => {
    const db = new MunniDB(DB);
    await seed(db, { spentCents: 8500, notifyAtPct: 80 });
    const repo = new Repo(new DexieBackend(db), new HlcClock('t3'), { trackOutbox: false });
    await repo.upsert('transaction', SPACE, 't-usd', {
      accountId: 'a2', date: localIso(), amountCents: -1000, currency: 'USD', merchant: 'Corner shop', catId: 'groceries', needsReview: 0,
    });
    expect(await collectBudgetAlerts(new DexieBackend(db), SPACE, 'en')).toHaveLength(0);
    db.close();
  });

  it('over-budget wording carries the overshoot amount (dutch)', async () => {
    const db = new MunniDB(DB);
    await seed(db, { spentCents: 12_000, notifyAtPct: 100 });
    const alerts = await collectBudgetAlerts(new DexieBackend(db), SPACE, 'nl');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].body).toContain('Groceries is');
    expect(alerts[0].body).toContain('over het budget');
    expect(alerts[0].body).toMatch(/€\s?20/);
    db.close();
  });
});
