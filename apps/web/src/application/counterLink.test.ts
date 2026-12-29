// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { linkAllCounterparties } from './counterLink';
import { mintId } from '@/domain/feedIds';
import { shownBalance } from '@/test/balances';

// connecting a credit card after months of checking history links every old top-up (matching counter-IBAN) to it;
// deliberate types and existing links survive
describe('linkAllCounterparties', () => {
  const setup = async () => {
    const db = new MunniDB(`counterlink_${Math.random().toString(36).slice(2)}`);
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 's1', 's1', { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
    await repo.upsert('account', 's1', 'acct-main', { name: 'Checking', type: 'checking', source: 'manual', currency: 'EUR', iban: 'NL01MAIN0000000001' });
    return { db, repo };
  };

  it('links matching rows, files plain expenses under the family sub, keeps deliberate adjustments and existing links', async () => {
    const { db, repo } = await setup();
    const base = { accountId: 'acct-main', currency: 'EUR', needsReview: 0 as const };
    await repo.upsert('transaction', 's1', 'tx-topup', {
      ...base, date: '2026-07-01', amountCents: -50000, merchant: 'CC TOPUP',
      counterIban: 'NL91 ABNA 0417 1643 00', // spaces: bank formatting
    });
    await repo.upsert('transaction', 's1', 'tx-deliberate', {
      ...base, date: '2026-07-02', amountCents: -100, merchant: 'ADJ',
      counterIban: 'NL91ABNA0417164300', adjustment: 1,
    });
    await repo.upsert('transaction', 's1', 'tx-linked', {
      ...base, date: '2026-07-03', amountCents: -200, merchant: 'OLD LINK',
      counterIban: 'NL91ABNA0417164300', linkedAccountId: 'acct-other',
    });
    await repo.upsert('transaction', 's1', 'tx-foreign', {
      ...base, date: '2026-07-04', amountCents: -300, merchant: 'RENT',
      counterIban: 'NL00LANDLORD000001',
    });

    await repo.upsert('account', 's1', 'acct-cc', { name: 'Card', type: 'credit', source: 'manual', currency: 'EUR', iban: 'NL91ABNA0417164300' });
    expect(await linkAllCounterparties(new DexieBackend(db), repo, 's1')).toBe(2);

    const topup = await db.transactions.get('tx-topup');
    // credit = transfer (ruling); the placeholder category files the sign-picked locked sub at the write edge
    expect(topup).toMatchObject({ linkedAccountId: 'acct-cc', catId: 'transferOut' });
    const deliberate = await db.transactions.get('tx-deliberate');
    expect(deliberate).toMatchObject({ linkedAccountId: 'acct-cc', adjustment: 1 }); // linked, the correction marker kept
    expect(deliberate?.catId).toBeUndefined(); // an adjustment files no family sub
    expect((await db.transactions.get('tx-linked'))?.linkedAccountId).toBe('acct-other'); // untouched
    expect((await db.transactions.get('tx-foreign'))?.linkedAccountId).toBeUndefined();

    expect(await linkAllCounterparties(new DexieBackend(db), repo, 's1')).toBe(0);
    db.close();
  });

  it('#133 r5: a savings counterparty files the SAVING story on the source leg and mints the pot leg', async () => {
    const { db, repo } = await setup();
    await repo.upsert('transaction', 's1', 'tx-save', {
      accountId: 'acct-main', currency: 'EUR', needsReview: 0, date: '2026-07-01',
      amountCents: -10000, merchant: 'TO SAVINGS', counterIban: 'NL02SAVE0000000002',
    });
    await repo.upsert('account', 's1', 'acct-save', { name: 'Buffer', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0, iban: 'NL02 SAVE 0000 0000 02' });
    await linkAllCounterparties(new DexieBackend(db), repo, 's1');
    // the counter's kind names the family: the source leg reads "Set aside", never a blanket Transfer out
    const source = await db.transactions.get('tx-save');
    expect(source).toMatchObject({ linkedAccountId: 'acct-save', catId: 'savingDeposit' });
    expect(source?.transferPeerId).toBe(mintId('tx-save', 'acct-save'));
    const mirror = await db.transactions.get(mintId('tx-save', 'acct-save'));
    expect(mirror).toMatchObject({ accountId: 'acct-save', amountCents: 10000, catId: 'savingDeposit', transferPeerId: 'tx-save' });
    expect((await shownBalance(db, 'acct-save'))).toBe(10000);
    db.close();
  });

  it('#663: a savings account’s own rows read from the pot’s side: money leaving it was taken out, money arriving was set aside', async () => {
    const { db, repo } = await setup();
    await repo.upsert('account', 's1', 'acct-save', { name: 'Piggy', type: 'savings', source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0, iban: 'NL02SAVE0000000002' });
    const row = { accountId: 'acct-save', currency: 'EUR', needsReview: 1 as const, merchant: 'Checking', counterIban: 'NL01MAIN0000000001' };
    await repo.upsert('transaction', 's1', 'tx-out', { ...row, date: '2026-09-24', amountCents: -5000 });
    await repo.upsert('transaction', 's1', 'tx-in', { ...row, date: '2026-09-25', amountCents: 2500 });
    expect(await linkAllCounterparties(new DexieBackend(db), repo, 's1')).toBe(2);
    expect(await db.transactions.get('tx-out')).toMatchObject({ linkedAccountId: 'acct-main', catId: 'savingWithdraw' });
    expect(await db.transactions.get('tx-in')).toMatchObject({ linkedAccountId: 'acct-main', catId: 'savingDeposit' });
    db.close();
  });

  it('#861: a movement the person filed stays when the numbered account can stand for it; one that cannot is refiled only while it waits', async () => {
    const { db, repo } = await setup();
    await repo.upsert('account', 's1', 'acct-cc', { name: 'Card', type: 'credit', source: 'connector', currency: 'EUR', iban: 'NL02CARD0000000002' });
    const paid = { currency: 'EUR', merchant: 'Card paid', date: '2026-09-24' };
    await repo.upsert('transaction', 's1', 'tx-out', { ...paid, accountId: 'acct-main', amountCents: -5000, catId: 'loanRepayment', needsReview: 0, counterIban: 'NL02CARD0000000002' });
    await repo.upsert('transaction', 's1', 'tx-in', { ...paid, accountId: 'acct-cc', amountCents: 5000, catId: 'loanRepayment', needsReview: 0, counterIban: 'NL01MAIN0000000001' });
    await repo.upsert('transaction', 's1', 'tx-wrong', { ...paid, accountId: 'acct-main', amountCents: -700, catId: 'savingDeposit', needsReview: 0, counterIban: 'NL02CARD0000000002' });
    await repo.upsert('transaction', 's1', 'tx-guess', { ...paid, accountId: 'acct-main', amountCents: -800, catId: 'savingDeposit', needsReview: 1, counterIban: 'NL02CARD0000000002' });
    expect(await linkAllCounterparties(new DexieBackend(db), repo, 's1')).toBe(3);
    expect(await db.transactions.get('tx-out')).toMatchObject({ linkedAccountId: 'acct-cc', catId: 'loanRepayment' });
    expect(await db.transactions.get('tx-in')).toMatchObject({ linkedAccountId: 'acct-main', catId: 'loanRepayment' });
    const wrong = await db.transactions.get('tx-wrong');
    expect([wrong?.catId, wrong?.linkedAccountId ?? undefined]).toEqual(['savingDeposit', undefined]);
    expect(await db.transactions.get('tx-guess')).toMatchObject({ linkedAccountId: 'acct-cc', catId: 'transferOut' });
    db.close();
  });

  it('#814: money from an own account that the person filed as a reimbursement stays as filed', async () => {
    const { db, repo } = await setup();
    await repo.upsert('account', 's1', 'acct-other', { name: 'Other Bank', type: 'checking', source: 'manual', currency: 'EUR', iban: 'NL02TEST0000000002' });
    const row = { accountId: 'acct-main', currency: 'EUR', needsReview: 0 as const, merchant: 'Sam Example', counterIban: 'NL02TEST0000000002' };
    await repo.upsert('transaction', 's1', 'tx-back', { ...row, date: '2026-09-24', amountCents: 7500, catId: 'reimburse' });
    await repo.upsert('transaction', 's1', 'tx-settled', { ...row, date: '2026-09-25', amountCents: 2500, catId: 'reimbursed' });
    await repo.upsert('transaction', 's1', 'tx-plain', { ...row, date: '2026-09-26', amountCents: 1000 });
    expect(await linkAllCounterparties(new DexieBackend(db), repo, 's1')).toBe(1);
    const back = await db.transactions.get('tx-back');
    expect(back?.catId).toBe('reimburse');
    expect(back?.linkedAccountId ?? undefined).toBeUndefined();
    const settled = await db.transactions.get('tx-settled');
    expect(settled?.catId).toBe('reimbursed');
    expect(settled?.linkedAccountId ?? undefined).toBeUndefined();
    // a row nobody filed is still a move between the person's own accounts
    expect(await db.transactions.get('tx-plain')).toMatchObject({ linkedAccountId: 'acct-other', catId: 'transferIn' });
    db.close();
  });
});
