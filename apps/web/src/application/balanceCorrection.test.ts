// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { visibleAccounts, visibleTransactions } from '@/db/joined';
import type { AccountRow, AccountType, SpaceRow } from '@/db/types';
import { bandIncludes } from '@/domain/balanceBand';
import { planDebtsIn } from '@/domain/debtPlan';
import { loanRemainingCents } from '@/domain/debts';
import { manualBalanceAt, openingDateOf } from '@/domain/manualBalance';
import type { BalanceRow, ManualOpening } from '@/domain/manualBalance';
import { safeToSpend } from '@/domain/safeToSpend';
import { dailyBalanceSeries, netWorthSeries } from '@/domain/trends';
import { isLiability } from '@/features/accounts/accountTypes';
import { shownBalanceIn } from '@/test/balances';
import { OpLog, newDevice } from '@/test/twoDevices';
import type { Device } from '@/test/twoDevices';
import { writeCorrection } from './balanceCorrection';
import { NO_RATES } from './mirrorMint';

const SPACE = 's1';
const DAY = '2026-06-10';
const BEFORE = '2026-06-09';
const AFTER = '2026-06-11';
const KINDS: readonly AccountType[] = ['checking', 'savings', 'cash', 'brokerage', 'credit', 'mortgage', 'loan', 'funding'];

/** the account as the add form writes it on `DAY` */
const added = ({ repo }: Device, type: AccountType, cents: number) =>
  repo.upsert('account', SPACE, 'acct', {
    name: 'Kept by hand', type, source: 'manual', currency: 'EUR', balanceCents: cents, openingCents: cents, balanceAsOf: DAY,
    openingDate: openingDateOf({ balanceAsOf: DAY }, isLiability(type)),
  });

/** the balance as the account's sheet corrects it: the difference with what this device shows */
async function correct({ store, repo }: Device, cents: number, date = DAY): Promise<void> {
  const account = (await store.get('account', 'acct'))!;
  const held = (await shownBalanceIn(store, 'acct'))!;
  await repo.atomic((set) => writeCorrection(set, account, { deltaCents: cents - held, date, currency: 'EUR', label: 'Correction' }));
}

const pay = ({ repo }: Device, id: string, date: string, amountCents: number) =>
  repo.upsert('transaction', SPACE, id, { accountId: 'acct', date, amountCents, currency: 'EUR', merchant: id, needsReview: 0 });

describe.each(KINDS)('a %s account corrected on the day it was added', (type) => {
  const sign = isLiability(type) ? -1 : 1;

  it('holds the last balance stated, zero too, and what happens after it moves it once', async () => {
    const phone = newDevice('phone');
    await added(phone, type, sign * 50_000);
    for (const cents of [12_000, 0, 8_000]) {
      await correct(phone, sign * cents);
      expect(await shownBalanceIn(phone.store, 'acct')).toBe(sign * cents + 0);
    }
    await pay(phone, 'later', AFTER, 1_000);
    expect(await shownBalanceIn(phone.store, 'acct')).toBe(sign * 8_000 + 1_000);
  });

  it('holds it on a device a day behind, whose day comes before the opening', async () => {
    const phone = newDevice('phone');
    await added(phone, type, sign * 50_000);
    await correct(phone, sign * 7_000, BEFORE);
    expect(await shownBalanceIn(phone.store, 'acct')).toBe(sign * 7_000);
  });
});

describe('a correction made on another device', () => {
  it.each([
    ['the phone first', (a: Device, b: Device) => [a, b]],
    ['the laptop first', (a: Device, b: Device) => [b, a]],
  ])('stands on both once they have synced, %s', async (_, order) => {
    const [phone, laptop, log] = [newDevice('phone'), newDevice('laptop'), new OpLog()];
    await added(phone, 'loan', -50_000);
    await log.sync(phone, laptop);
    await correct(phone, -20_000);
    await log.sync(...order(phone, laptop));
    // the laptop's clock runs far behind: the difference it writes is with the balance it shows, not with a time
    laptop.at(1);
    await correct(laptop, 0);
    await log.sync(...order(phone, laptop));
    expect([await shownBalanceIn(phone.store, 'acct'), await shownBalanceIn(laptop.store, 'acct')]).toEqual([0, 0]);
  });

  it('and the account arriving after its correction reads the same', async () => {
    const [phone, laptop] = [newDevice('phone'), newDevice('laptop')];
    await added(phone, 'mortgage', -50_000);
    await correct(phone, -30_000);
    const ops = await phone.store.outboxBySpace(SPACE);
    await laptop.repo.applyRemoteOps([...ops].reverse());
    expect(await shownBalanceIn(laptop.store, 'acct')).toBe(-30_000);
  });
});

describe('every figure worked out from the balance', () => {
  const space = { id: SPACE, currency: 'EUR', periodType: 'month', periodDay: 1 } as SpaceRow;
  const inSpace = (cents: number) => cents;
  const read = async ({ store }: Device) => ({ accounts: await visibleAccounts(store, SPACE), txs: await visibleTransactions(store, SPACE) });

  it('a loan: Home, net worth and its graph, and the debt planner', async () => {
    const phone = newDevice('phone');
    await added(phone, 'loan', -50_000);
    await correct(phone, -20_000);
    const { accounts, txs } = await read(phone);
    const home = accounts.filter((account) => bandIncludes('networth', account, space)).reduce((sum, account) => sum + account.balanceCents, 0);
    expect(home).toBe(-20_000);
    expect(netWorthSeries(accounts, txs, [BEFORE, DAY, AFTER], inSpace).map((point) => point.cents)).toEqual([-50_000, -20_000, -20_000]);
    expect(dailyBalanceSeries(accounts, txs, BEFORE, DAY, ['acct'], inSpace).map((point) => point.cents)).toEqual([-50_000, -20_000]);
    const planned = (rows: readonly AccountRow[]) => planDebtsIn(rows.map((account) => ({ account, remainingCents: loanRemainingCents(account) })), 'EUR', NO_RATES).debts;
    expect(planned(accounts).map((debt) => debt.balanceCents)).toEqual([20_000]);

    await correct(phone, 0);
    expect(planned((await read(phone)).accounts)).toEqual([]);
  });

  it.each(['checking', 'cash'] as const)('a %s account: Home, safe to spend, net worth and the balance line', async (type) => {
    const phone = newDevice('phone');
    await added(phone, type, 50_000);
    await correct(phone, 20_000);
    const { accounts, txs } = await read(phone);
    expect(accounts.filter((account) => bandIncludes('cash', account, space)).map((account) => account.balanceCents)).toEqual([20_000]);
    const spend = safeToSpend({ accounts, lens: { currency: 'EUR', book: NO_RATES }, space, recurrings: [], txs, held: null, today: DAY });
    expect(spend?.balanceCents).toBe(20_000);
    expect(netWorthSeries(accounts, txs, [DAY], inSpace)[0].cents).toBe(20_000);
    expect(dailyBalanceSeries(accounts, txs, BEFORE, DAY, null, inSpace).map((point) => point.cents)).toEqual([50_000, 20_000]);
  });
});

describe('an account that was there before', () => {
  const days = ['2026-06-08', BEFORE, DAY, AFTER, '2026-06-12'];
  const row = (id: string, date: string, amountCents: number, more: Partial<BalanceRow> = {}): BalanceRow => ({ id, accountId: 'acct', date, amountCents, deleted: 0, ...more });
  const rows = [
    row('early', BEFORE, 900),
    row('on-the-day', DAY, 1_000),
    row('old-correction', DAY, 5_000, { adjustment: 1 }),
    row('next-day', AFTER, 200),
  ];
  const held = (opening: Omit<ManualOpening, 'id' | 'openingCents'>) => days.map((day) => manualBalanceAt({ id: 'acct', openingCents: -50_000, ...opening }, rows, day));

  it('a loan reads the same on every day: what lies on the day its amount was stated is inside that amount', () => {
    expect(held({ openingDate: openingDateOf({ balanceAsOf: DAY }, true) })).toEqual([-50_000, -50_000, -50_000, -49_800, -49_800]);
  });

  it('an asset too: what lies on its opening day counts', () => {
    expect(held({ openingDate: DAY })).toEqual([-50_000, -50_000, -44_000, -43_800, -43_800]);
    expect(held({})).toEqual([-50_000, -49_100, -43_100, -42_900, -42_900]);
  });

  it('a payment on the day of the amount stays inside it beside a correction made that day', async () => {
    const phone = newDevice('phone');
    await added(phone, 'loan', -50_000);
    await pay(phone, 'same-day', DAY, 4_000);
    expect(await shownBalanceIn(phone.store, 'acct')).toBe(-50_000);
    await correct(phone, -30_000);
    expect(await shownBalanceIn(phone.store, 'acct')).toBe(-30_000);
  });
});
