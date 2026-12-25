// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { writeTxTransform } from '@/db/joined';
import {
  countPreAnchorTx,
  countsTowardLoan,
  isPristineLoan,
  loanOverpaidOf,
  loanOwedOf,
  loanStepOf,
  overpaidByPayment,
  settlePristineLoans,
  wouldOverpayCents,
} from './loanBalance';
import { legacyMintId } from '@/domain/feedIds';
import { NO_RATES } from './mirrorMint';
import type { RateBook } from '@/domain/fx';
import { shownBalanceCents } from '@/domain/manualBalance';
import type { StorageBackend } from '@/db/backend';

const SPACE = 's1';

const shown = async (store: StorageBackend, id: string): Promise<number> =>
  shownBalanceCents((await store.get('account', id))!, await store.allRows('transaction'));

describe('loans v2 balance coupling', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function seeded() {
    const store = new DexieBackend(new MunniDB(`munni_loanbal_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('lb'), { trackOutbox: false });
    await repo.upsert('account', SPACE, 'loan1', {
      name: 'Car loan', type: 'loan', source: 'manual', currency: 'EUR',
      balanceCents: -50_000, balanceAsOf: '2026-06-01', openingCents: -50_000, openingDate: '2026-06-02',
    });
    return { store, repo };
  }

  it('pre-anchor rows are presumed baked into the typed balance — unless deliberately counted', () => {
    const old = { amountCents: -10_000, date: '2026-05-15' };
    expect(countsTowardLoan({ balanceAsOf: '2026-06-01' }, old)).toBe(false);
    expect(countsTowardLoan({ balanceAsOf: '2026-06-01' }, { ...old, loanCounted: 1 })).toBe(true);
    // an opening decides once the loan has one: its own day counts
    expect(countsTowardLoan({ openingCents: 0, openingDate: '2026-06-02' }, { ...old, date: '2026-06-02' })).toBe(true);
    expect(countsTowardLoan({ openingCents: 0, openingDate: '2026-06-02' }, { ...old, date: '2026-06-01' })).toBe(false);
  });

  it('countPreAnchorTx marks the payment and its leg once, and the loan then counts the leg', async () => {
    const { store, repo } = await seeded();
    await repo.upsert('transaction', SPACE, legacyMintId('t1'), {
      accountId: 'loan1', date: '2026-05-15', amountCents: 10_000, currency: 'EUR', merchant: 'Pay', needsReview: 0, transferPeerId: 't1',
    });
    expect(await shown(store, 'loan1')).toBe(-50_000);
    let marked = false;
    const tx = {
      id: 't1', spaceId: SPACE, amountCents: -10_000, date: '2026-05-15',
      txType: 'debtPayment', needsReview: 0 as const, linkedAccountId: 'loan1',
    };
    const applied = await countPreAnchorTx(store, repo, tx as never, async () => {
      marked = true;
    });
    expect(applied).toBe(true);
    expect(marked).toBe(true);
    expect((await store.get('transaction', legacyMintId('t1')))?.loanCounted).toBe(1);
    expect(await shown(store, 'loan1')).toBe(-40_000);
    const again = await countPreAnchorTx(store, repo, { ...tx, loanCounted: 1 } as never, async () => undefined);
    expect(again).toBe(false);
    expect(await shown(store, 'loan1')).toBe(-40_000);
  });

  it('counting a payment in twice from the same screen state, or on two devices, moves the loan once', async () => {
    const { store, repo } = await seeded();
    await repo.upsert('transaction', SPACE, 't2', {
      accountId: 'main', date: '2026-05-20', amountCents: -8_000, currency: 'EUR', merchant: 'Pay', needsReview: 0,
    });
    await writeTxTransform(repo, { ...(await store.get('transaction', 't2'))!, feedSpaceId: undefined } as never, { linkedAccountId: 'loan1' });
    expect(await shown(store, 'loan1')).toBe(-50_000);
    const stale = { ...(await store.get('transaction', 't2'))!, feedSpaceId: undefined };
    const tap = () => countPreAnchorTx(store, repo, stale as never, () => writeTxTransform(repo, stale as never, { loanCounted: 1 }));
    await Promise.all([tap(), tap()]);
    await tap();
    expect(await shown(store, 'loan1')).toBe(-42_000);
  });
});

describe('#693: a loan paid back beyond what it owed', () => {
  const loan = { id: 'loan1', type: 'loan' as const, source: 'manual' as const, balanceCents: 70_000, balanceAsOf: '2026-06-01', currency: 'EUR' };
  const row = (id: string, fields: Record<string, unknown>) => ({ id, accountId: 'main', date: '2026-11-24', amountCents: 0, currency: 'EUR', ...fields }) as Parameters<typeof loanStepOf>[0];

  it('a row moves the loan from its own ledger by its amount, from another account by its opposite — never twice, never uncounted', () => {
    expect(loanStepOf(row('leg', { accountId: 'loan1', amountCents: 75_000 }), loan, NO_RATES)).toEqual({ id: 'leg', date: '2026-11-24', deltaCents: 75_000 });
    expect(loanStepOf(row('pay', { linkedAccountId: 'loan1', amountCents: -75_000 }), loan, NO_RATES)).toEqual({ id: 'pay', date: '2026-11-24', deltaCents: 75_000 });
    // its mirror on the ledger already carries it
    expect(loanStepOf(row('paired', { linkedAccountId: 'loan1', amountCents: -75_000, transferPeerId: 'leg' }), loan, NO_RATES)).toBeNull();
    // older than the balance date: inside the typed balance, unless counted in by hand
    expect(loanStepOf(row('old', { linkedAccountId: 'loan1', amountCents: -75_000, date: '2026-05-01' }), loan, NO_RATES)).toBeNull();
    expect(loanStepOf(row('counted', { linkedAccountId: 'loan1', amountCents: -75_000, date: '2026-05-01', loanCounted: 1 }), loan, NO_RATES)?.deltaCents).toBe(75_000);
    expect(loanStepOf(row('gone', { accountId: 'loan1', amountCents: 75_000, deleted: 1 }), loan, NO_RATES)).toBeNull();
    expect(loanStepOf(row('other', { linkedAccountId: 'loan2', amountCents: -75_000 }), loan, NO_RATES)).toBeNull();
  });

  it('names the payment that went past zero and the part of it that was too much; a loan that still owes names none', () => {
    const txs = [
      row('borrow', { accountId: 'loan1', amountCents: -80_000, date: '2026-11-12' }),
      row('pay-a', { linkedAccountId: 'loan1', amountCents: -75_000 }),
      row('pay-b', { linkedAccountId: 'loan1', amountCents: -75_000 }),
      row('coffee', { amountCents: -450 }),
    ];
    expect([...overpaidByPayment(loan, txs, NO_RATES)]).toEqual([['pay-b', 70_000]]);
    expect(overpaidByPayment({ ...loan, balanceCents: -5_000 }, txs, NO_RATES).size).toBe(0);
    expect(overpaidByPayment({ ...loan, type: 'credit' }, txs, NO_RATES).size).toBe(0);
  });

  it('before a payment is linked: what it pays beyond what the loan still owes — nothing where the link moves nothing', () => {
    const owing = { ...loan, balanceCents: -80_000 };
    const pay = { amountCents: -150_000, date: '2026-11-24', currency: 'EUR' };
    expect(wouldOverpayCents(owing, pay, [], NO_RATES)).toBe(70_000);
    expect(wouldOverpayCents(owing, { ...pay, amountCents: -80_000 }, [], NO_RATES)).toBe(0);
    expect(wouldOverpayCents({ ...owing, balanceCents: 0 }, { ...pay, amountCents: -1_000 }, [], NO_RATES)).toBe(1_000);
    // money coming in is a draw; a mirrored pair moved the loan when it was made; an old row is inside the balance
    expect(wouldOverpayCents(owing, { ...pay, amountCents: 150_000 }, [], NO_RATES)).toBe(0);
    expect(wouldOverpayCents(owing, { ...pay, transferPeerId: 'leg' }, [], NO_RATES)).toBe(0);
    expect(wouldOverpayCents(owing, { ...pay, date: '2026-05-01' }, [], NO_RATES)).toBe(0);
    // the bank keeps a fetched loan's balance; a card and an ordinary account are no loan to overpay
    expect(wouldOverpayCents({ ...owing, source: 'connector' }, pay, [], NO_RATES)).toBe(0);
    expect(wouldOverpayCents({ ...owing, type: 'credit' }, pay, [], NO_RATES)).toBe(0);
    expect(wouldOverpayCents({ ...owing, type: 'savings' }, pay, [], NO_RATES)).toBe(0);
  });
});

describe('a loan paid from an account in another currency', () => {
  // a dollar buys 0.8 euro and a yen 0.0061 on the fixing before the payment
  const book: RateBook = {
    between(from, to) {
      const rates: Record<string, number> = { 'USD>EUR': 0.8, 'JPY>EUR': 0.0061 };
      return rates[`${from}>${to}`] ? { rate: rates[`${from}>${to}`], on: '2026-11-23', source: 'ECB' } : null;
    },
  };
  const loan = { id: 'loan1', type: 'loan' as const, source: 'manual' as const, balanceCents: -5_000, balanceAsOf: '2026-06-01', currency: 'EUR' };
  const usd = { id: 'usd', accountId: 'dollars', date: '2026-11-24', amountCents: -10_000, currency: 'USD', linkedAccountId: 'loan1' };

  it('a payment without its row on the loan steps the loan by what it is worth in the loan\'s currency at its date', () => {
    expect(loanStepOf(usd, loan, book)).toEqual({ id: 'usd', date: '2026-11-24', deltaCents: 8_000 });
    expect(loanStepOf({ ...usd, id: 'yen', amountCents: -12_345, currency: 'JPY' }, loan, book)?.deltaCents).toBe(7_530);
  });

  it('with no rate the payment says nothing about the loan rather than count its dollars as euro', () => {
    expect(loanStepOf(usd, loan, NO_RATES)).toBeNull();
    expect(wouldOverpayCents(loan, usd, [], NO_RATES)).toBe(0);
    expect(overpaidByPayment({ ...loan, balanceCents: 3_000 }, [usd], NO_RATES).size).toBe(0);
  });

  it('what a payment pays beyond what the loan owes is in the loan\'s currency', () => {
    expect(wouldOverpayCents(loan, usd, [], book)).toBe(3_000);
    expect([...overpaidByPayment({ ...loan, balanceCents: 3_000 }, [{ ...usd, id: 'borrow', accountId: 'loan1', amountCents: -5_000, currency: 'EUR', linkedAccountId: undefined, date: '2026-11-01' }, usd], book)]).toEqual([['usd', 3_000]]);
  });

  it('a row on the loan in another currency than the loan\'s is no part of it, as its balance reads it', () => {
    expect(loanStepOf({ ...usd, accountId: 'loan1', linkedAccountId: undefined, amountCents: 10_000 }, loan, book)).toBeNull();
  });

  it('a loan whose bank names no currency ("XXX") takes a payment as it stands, with or without rates', () => {
    const unnamed = { ...loan, currency: 'XXX' };
    expect(loanStepOf(usd, unnamed, NO_RATES)).toEqual({ id: 'usd', date: '2026-11-24', deltaCents: 10_000 });
    expect(loanStepOf(usd, unnamed, book)?.deltaCents).toBe(10_000);
  });
});

describe('#693: a loan created owing nothing, borrowed on its first day and repaid later', () => {
  // typed as 0 on 1 Nov: what is dated that day or before never moved the balance, the repayments after it did
  const loan = { id: 'loan9', type: 'loan' as const, source: 'manual' as const, balanceAsOf: '2026-11-01', currency: 'EUR' };
  // a linked payment and the loan's leg of it, as linking makes them
  const pair = (id: string, date: string, amountCents: number) => [
    { id, accountId: 'main', date, amountCents, currency: 'EUR', linkedAccountId: 'loan9', transferPeerId: `m-${id}` },
    { id: `m-${id}`, accountId: 'loan9', date, amountCents: -amountCents, currency: 'EUR', linkedAccountId: 'main', transferPeerId: id },
  ];
  const borrowed = [...pair('borrow-a', '2026-10-28', 70_000), ...pair('borrow-b', '2026-11-01', 50_000)];

  it('repaid to exactly zero: nothing was too much', () => {
    const txs = [...borrowed, ...pair('repay-a', '2026-11-10', -60_000), ...pair('repay-b', '2026-11-24', -60_000)];
    expect(loanOverpaidOf({ ...loan, balanceCents: 120_000 }, txs, NO_RATES)).toBe(0);
    expect(overpaidByPayment({ ...loan, balanceCents: 120_000 }, txs, NO_RATES).size).toBe(0);
  });

  it('repaid more than it borrowed: only the excess, on the repayment that crossed zero', () => {
    const txs = [...borrowed, ...pair('repay-a', '2026-11-10', -60_000), ...pair('repay-b', '2026-11-24', -80_000)];
    expect(loanOverpaidOf({ ...loan, balanceCents: 140_000 }, txs, NO_RATES)).toBe(20_000);
    expect([...overpaidByPayment({ ...loan, balanceCents: 140_000 }, txs, NO_RATES)]).toEqual([['m-repay-b', 20_000]]);
  });

  it('borrowed again after a repayment: that borrowing is owed too', () => {
    // all 1,200 paid back on 10 Nov, 300 borrowed on 15 Nov (after the balance date, so it moved the balance), 400 paid back on 24 Nov
    const before = [...borrowed, ...pair('repay-a', '2026-11-10', -120_000), ...pair('borrow-c', '2026-11-15', 30_000)];
    expect(loanOwedOf({ ...loan, balanceCents: 90_000 }, before, NO_RATES)).toBe(30_000);
    expect(wouldOverpayCents({ ...loan, balanceCents: 90_000 }, { amountCents: -40_000, date: '2026-11-24', currency: 'EUR' }, before, NO_RATES)).toBe(10_000);
    const txs = [...before, ...pair('repay-b', '2026-11-24', -40_000)];
    expect([...overpaidByPayment({ ...loan, balanceCents: 130_000 }, txs, NO_RATES)]).toEqual([['m-repay-b', 10_000]]);
  });

  it('before a repayment is filed: what the loan still owes counts what it borrowed', () => {
    const owing = { ...loan, balanceCents: 0 };
    expect(loanOwedOf(owing, borrowed, NO_RATES)).toBe(120_000);
    expect(wouldOverpayCents(owing, { amountCents: -60_000, date: '2026-11-10', currency: 'EUR' }, borrowed, NO_RATES)).toBe(0);
    expect(wouldOverpayCents(owing, { amountCents: -130_000, date: '2026-11-10', currency: 'EUR' }, borrowed, NO_RATES)).toBe(10_000);
  });

  it('linked as munni links them: the borrowings leave the balance where it was typed, and nothing reads as too much', async () => {
    const store = new DexieBackend(new MunniDB(`munni_loan693_${Math.random().toString(36).slice(2)}`));
    const repo = new Repo(store, new HlcClock('l693'), { trackOutbox: false });
    try {
      await repo.upsert('account', SPACE, 'main', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
      await repo.upsert('account', SPACE, 'loan9', { name: 'Loan from a friend', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: 0, balanceAsOf: '2026-11-01', openingCents: 0, openingDate: '2026-11-02' });
      const linked = async (id: string, date: string, amountCents: number) => {
        const catId = amountCents > 0 ? 'debtBorrowed' : 'loanRepayment';
        await repo.upsert('transaction', SPACE, id, { accountId: 'main', date, amountCents, currency: 'EUR', merchant: 'A friend', catId, needsReview: 0 });
        await writeTxTransform(repo, { id, spaceId: SPACE, feedSpaceId: undefined, needsReview: 0 }, { linkedAccountId: 'loan9' });
      };
      await linked('borrow-a', '2026-10-28', 70_000);
      await linked('borrow-b', '2026-11-01', 50_000);
      expect(await shown(store, 'loan9')).toBe(0);
      await linked('repay-a', '2026-11-10', -60_000);
      await linked('repay-b', '2026-11-24', -60_000);
      const stored = { ...(await store.get('account', 'loan9'))!, balanceCents: await shown(store, 'loan9') };
      expect(stored.balanceCents).toBe(120_000);
      const txs = (await store.bySpace('transaction', SPACE)).filter((t) => t.deleted === 0);
      expect(loanOverpaidOf(stored, txs, NO_RATES)).toBe(0);
      expect(overpaidByPayment(stored, txs, NO_RATES).size).toBe(0);
    } finally {
      await store.destroy();
    }
  });
});

describe('#509: a loan typed at its original amount counts every payment linked to it', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function fresh() {
    const store = new DexieBackend(new MunniDB(`munni_pristine_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('pristine'), { trackOutbox: false });
    await repo.upsert('account', SPACE, 'main', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', balanceCents: 0 });
    return { store, repo };
  }

  const pay = (repo: Repo, id: string, date: string, amountCents: number) =>
    repo.upsert('transaction', SPACE, id, { accountId: 'main', date, amountCents, currency: 'EUR', merchant: 'Incasso lening', catId: 'loanRepayment', needsReview: 0 });
  const link = (repo: Repo, id: string) =>
    writeTxTransform(repo, { id, spaceId: SPACE, feedSpaceId: undefined, needsReview: 0 }, { linkedAccountId: 'loan' });

  it('pristine = the current balance IS the original amount', () => {
    expect(isPristineLoan({ originalCents: 10_000, balanceCents: -10_000 })).toBe(true);
    expect(isPristineLoan({ originalCents: 10_000, balanceCents: -9_000 })).toBe(false);
    expect(isPristineLoan({ originalCents: undefined, balanceCents: -10_000 })).toBe(false);
  });

  it('a pristine loan without a cut-off date: a payment from before its creation moves the balance', async () => {
    const { store, repo } = await fresh();
    await repo.upsert('account', SPACE, 'loan', { name: 'ING Loan 1', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -1_000_000, originalCents: 1_000_000, openingCents: -1_000_000 });
    await pay(repo, 'old', '2025-01-24', -6324);
    await link(repo, 'old');
    expect(await shown(store, 'loan')).toBe(-993_676);
  });

  it('a loan created pristine before the rule settles: its uncounted payments count in and the date goes', async () => {
    const { store, repo } = await fresh();
    await repo.upsert('account', SPACE, 'loan', {
      name: 'ING Loan 1', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -1_000_000, originalCents: 1_000_000, balanceAsOf: '2026-10-01',
      openingCents: -1_000_000, openingDate: '2026-10-02',
    });
    await pay(repo, 'p1', '2026-08-24', -6324);
    await pay(repo, 'p2', '2026-09-24', -6324);
    await link(repo, 'p1');
    await link(repo, 'p2');
    expect(await shown(store, 'loan')).toBe(-1_000_000);

    expect(await settlePristineLoans(store, repo)).toBe(1);
    const loan = await store.get('account', 'loan');
    expect(await shown(store, 'loan')).toBe(-987_352);
    expect(loan?.balanceAsOf ?? undefined).toBeUndefined();
    expect(loan?.openingDate ?? undefined).toBeUndefined();
    expect(await settlePristineLoans(store, repo)).toBe(0);
    await writeTxTransform(repo, { id: 'p2', spaceId: SPACE, feedSpaceId: undefined, needsReview: 0 }, { linkedAccountId: null as never });
    expect(await shown(store, 'loan')).toBe(-993_676);
  });

  it('a loan typed BELOW its original, or with a balance typed by hand, keeps its date', async () => {
    const { store, repo } = await fresh();
    await repo.upsert('account', SPACE, 'loan', {
      name: 'Half paid', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -500_000, originalCents: 1_000_000, balanceAsOf: '2026-10-01',
      openingCents: -500_000, openingDate: '2026-10-02',
    });
    await pay(repo, 'p1', '2026-08-24', -6324);
    await link(repo, 'p1');
    await repo.upsert('account', SPACE, 'typed', {
      name: 'Typed', type: 'loan', source: 'manual', currency: 'EUR', balanceCents: -1_000_000, originalCents: 1_000_000, balanceAsOf: '2026-10-01',
      openingCents: -1_000_000, openingDate: '2026-10-02',
    });
    await repo.upsert('transaction', SPACE, 'adj', {
      accountId: 'typed', date: '2026-10-01', amountCents: 500, currency: 'EUR', merchant: 'Balance adjustment', catId: 'balanceAdjustment', adjustment: 1, needsReview: 0,
    });
    expect(await settlePristineLoans(store, repo)).toBe(0);
    expect((await store.get('account', 'loan'))?.balanceAsOf).toBe('2026-10-01');
    expect((await store.get('account', 'typed'))?.balanceAsOf).toBe('2026-10-01');
  });
});
