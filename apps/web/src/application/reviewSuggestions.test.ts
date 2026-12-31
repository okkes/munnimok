// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportError } from '@/lib/report';
import { HlcClock } from '@/sync/hlc';
import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { visibleTransactions, writeTxTransform } from '@/db/joined';
import { createSuggestPasses, prepareReviewSuggestions, prepareSpaceSuggestions, suggestionFor, suggestionInputFingerprint } from './reviewSuggestions';
import type { ReviewSuggestions } from './reviewSuggestions';
import { saveEvent } from '@/application/eventStore';
import { MAINS_OFF_SET } from '@/domain/catalog';
import { tickField } from '@/domain/tickSet';

vi.mock('@/lib/report', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/report')>()),
  reportError: vi.fn(),
}));

const SPACE = 'sp';
const AH = 'Albert Heijn 1842 >S-GRAVENH30.10.2026 1';

describe('#565 the review suggestions are prepared when rows land', () => {
  const stores: DexieBackend[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await s.destroy();
  });

  async function seed() {
    const store = new DexieBackend(new MunniDB(`munni_suggest_${Math.random().toString(36).slice(2)}`));
    stores.push(store);
    const repo = new Repo(store, new HlcClock('sugg'), { trackOutbox: false });
    await repo.upsert('space', SPACE, SPACE, { name: 'P', kind: 'personal', currency: 'EUR', periodType: 'month' });
    const acct = { source: 'manual' as const, currency: 'EUR', balanceCents: 0 };
    await repo.upsert('account', SPACE, 'chk', { ...acct, name: 'Checking', type: 'checking' });
    await repo.upsert('account', SPACE, 'sav', { ...acct, name: 'Oranje', type: 'savings', iban: 'NL11INGB0001234567' });
    await repo.upsert('account', SPACE, 'l1', { ...acct, name: 'ING Loan 1', type: 'loan', paymentCents: 5520, paymentEvery: 'month', merchantKey: 'ing bank' });
    await repo.upsert('account', SPACE, 'l2', { ...acct, name: 'ING Loan 2', type: 'loan', paymentCents: 6324, paymentEvery: 'month', merchantKey: 'ing bank' });
    await saveEvent(repo, SPACE, 'ev1', { name: 'Holiday', from: '2026-10-01' });
    await repo.upsert('recurring', SPACE, 'rec1', { name: 'Netflix', amountCents: 1599, every: 'month', dueDay: 1, active: 1, merchantKey: 'netflix', kind: 'subscription', catId: 'subs' });
    const row = { accountId: 'chk', currency: 'EUR' };
    await repo.upsert('transaction', SPACE, 'h1', { ...row, date: '2026-10-20', amountCents: -1200, merchant: 'Albert Heijn 1842 >S-GRAVENH20.10.2026 9', catId: 'groceries', needsReview: 0, eventId: 'ev1' });
    await repo.upsert('transaction', SPACE, 'h2', { ...row, date: '2026-10-25', amountCents: -900, merchant: 'Albert Heijn 1842 >S-GRAVENH25.10.2026 1', catId: 'groceries', needsReview: 0, eventId: 'ev1' });
    await repo.upsert('transaction', SPACE, 'q1', { ...row, date: '2026-10-30', amountCents: -1309, merchant: AH, catId: 'uncategorized', needsReview: 1 });
    await repo.upsert('transaction', SPACE, 'q2', { ...row, date: '2026-10-30', amountCents: 50000, merchant: 'Oranje spaarrekening', counterIban: 'NL11 INGB 0001 2345 67', catId: 'uncategorized', needsReview: 1 });
    await repo.upsert('transaction', SPACE, 'q3', { ...row, date: '2026-10-30', amountCents: -6324, merchant: 'ING BANK NV', catId: 'uncategorized', needsReview: 1 });
    await repo.upsert('transaction', SPACE, 'q4', { ...row, date: '2026-10-30', amountCents: -1599, merchant: 'Netflix', catId: 'uncategorized', needsReview: 1 });
    return { store, repo };
  }

  it('every row in the review gets its whole suggestion: category with its reason, event, counterparty, loan, recurring cost', async () => {
    const { store } = await seed();
    const map = await prepareSpaceSuggestions(store, SPACE);
    expect(Object.keys(map).sort()).toEqual(['q1', 'q2', 'q3', 'q4']);
    expect(map.q1).toMatchObject({ draft: { catId: 'groceries' }, predictedCatId: 'groceries', source: 'history-amount', evidence: 2, eventId: 'ev1' });
    // #564: money back from the own savings account is a Withdraw, linked to the pot
    expect(map.q2.draft).toMatchObject({ linkedAccountId: 'sav', catId: 'savingWithdraw' });
    // #556/#565: three loans paid to one bank — the plan the amount fits names it
    expect(map.q3.draft).toMatchObject({ linkedAccountId: 'l2', catId: 'loanRepayment' });
    expect(map.q4).toMatchObject({ recurringId: 'rec1', draft: { catId: 'subs' } });
  });

  it('#649: a refund from the party of a recurring cost, of its size, is no recurring cost and is not filed under its category', async () => {
    const { store, repo } = await seed();
    await repo.upsert('transaction', SPACE, 'q9', { accountId: 'chk', currency: 'EUR', date: '2026-10-31', amountCents: 1599, merchant: 'Netflix', catId: 'uncategorized', needsReview: 1 });
    const map = await prepareSpaceSuggestions(store, SPACE);
    expect(map.q9.recurringId).toBeUndefined();
    expect(map.q9.draft.catId).not.toBe('subs');
    expect(map.q4).toMatchObject({ recurringId: 'rec1', draft: { catId: 'subs' } });
  });

  it('the stored map speaks for a row only while the row is what it was prepared on', async () => {
    const { store, repo } = await seed();
    await prepareReviewSuggestions(store);
    const stored = (await store.metaGet(`reviewSuggest:${SPACE}`))?.value as { byTx: ReviewSuggestions };
    const q1 = (await visibleTransactions(store, SPACE)).find((t) => t.id === 'q1')!;
    expect(suggestionFor(stored.byTx, q1)?.predictedCatId).toBe('groceries');
    await repo.upsert('transaction', SPACE, 'q1', { catId: 'household' });
    const moved = (await visibleTransactions(store, SPACE)).find((t) => t.id === 'q1')!;
    expect(suggestionFor(stored.byTx, moved)).toBeUndefined();
  });

  it('a landing row moves the fingerprint; a Confirm does not — the open review never reshuffles', async () => {
    const { store, repo } = await seed();
    const before = await suggestionInputFingerprint(store);
    await repo.upsert('transaction', SPACE, 'q1', { needsReview: 0, catId: 'groceries' });
    expect(await suggestionInputFingerprint(store)).toBe(before);
    await repo.upsert('transaction', SPACE, 'q5', { accountId: 'chk', currency: 'EUR', date: '2026-10-31', amountCents: -500, merchant: 'Kiosk', needsReview: 1 });
    expect(await suggestionInputFingerprint(store)).not.toBe(before);
  });

  it('#554: confirming a bank row — its first overlay — starts no pass; a bank row landing does', async () => {
    const { store, repo } = await seed();
    await repo.upsert('account', 'feed', 'ing', { name: 'ING', type: 'checking', source: 'connector', currency: 'EUR', balanceCents: 0 });
    await repo.upsert('accountLink', SPACE, 'link', { feedSpaceId: 'feed', accountId: 'ing' });
    await repo.upsert('transaction', 'feed', 'b1', { accountId: 'ing', currency: 'EUR', date: '2026-10-30', amountCents: -2500, merchant: 'Jumbo' });
    const before = await suggestionInputFingerprint(store);
    const bankRow = (await visibleTransactions(store, SPACE)).find((t) => t.id === 'b1')!;
    expect(bankRow.needsReview).toBe(1);
    await writeTxTransform(repo, bankRow, { catId: 'groceries', needsReview: 0 });
    expect(await suggestionInputFingerprint(store)).toBe(before);
    await repo.upsert('transaction', 'feed', 'b2', { accountId: 'ing', currency: 'EUR', date: '2026-10-31', amountCents: -800, merchant: 'Jumbo' });
    expect(await suggestionInputFingerprint(store)).not.toBe(before);
  });

  it('#554: a pass leaves a map alone while its inputs stand and it speaks for every row in the review', async () => {
    const { store, repo } = await seed();
    expect(await prepareReviewSuggestions(store)).toEqual({ prepared: 1, rows: 4 });
    const stored = (await store.metaGet(`reviewSuggest:${SPACE}`))?.value;
    await repo.upsert('transaction', SPACE, 'q1', { needsReview: 0, catId: 'groceries' });
    expect(await prepareReviewSuggestions(store)).toEqual({ prepared: 0, rows: 0 });
    expect((await store.metaGet(`reviewSuggest:${SPACE}`))?.value).toEqual(stored);
    await repo.upsert('transaction', SPACE, 'q5', { accountId: 'chk', currency: 'EUR', date: '2026-10-31', amountCents: -500, merchant: 'Kiosk', needsReview: 1 });
    expect(await prepareReviewSuggestions(store)).toEqual({ prepared: 1, rows: 4 });
    await repo.upsert('recurring', SPACE, 'rec2', { name: 'Kiosk', amountCents: 500, every: 'month', dueDay: 1, active: 1, merchantKey: 'kiosk', kind: 'subscription', catId: 'subs' });
    expect(await prepareReviewSuggestions(store)).toEqual({ prepared: 1, rows: 4 });
    const map = ((await store.metaGet(`reviewSuggest:${SPACE}`))?.value as { byTx: ReviewSuggestions }).byTx;
    expect(map.q5?.recurringId).toBe('rec2');
  });

  const storedMap = async (store: DexieBackend) => ((await store.metaGet(`reviewSuggest:${SPACE}`))?.value as { byTx: ReviewSuggestions }).byTx;
  const waiting = async (store: DexieBackend, id: string) => (await visibleTransactions(store, SPACE)).find((t) => t.id === id)!;

  it('asked for by name — the review after a Confirm — a space is prepared again: the shop just filed pre-fills its next card', async () => {
    const { store, repo } = await seed();
    const kiosk = { accountId: 'chk', currency: 'EUR', merchant: 'Zorro Kiosk', catId: 'uncategorized', needsReview: 1 as const };
    await repo.upsert('transaction', SPACE, 'k1', { ...kiosk, date: '2026-10-30', amountCents: -500 });
    await repo.upsert('transaction', SPACE, 'k2', { ...kiosk, date: '2026-10-31', amountCents: -730 });
    await prepareReviewSuggestions(store);
    expect(suggestionFor(await storedMap(store), await waiting(store, 'k2'))?.predictedCatId).not.toBe('groceries');

    await repo.upsert('transaction', SPACE, 'k1', { catId: 'groceries', needsReview: 0 });
    expect(await prepareReviewSuggestions(store)).toEqual({ prepared: 0, rows: 0 });
    expect(await prepareReviewSuggestions(store, [SPACE])).toMatchObject({ prepared: 1 });

    expect(suggestionFor(await storedMap(store), await waiting(store, 'k2'))).toMatchObject({ predictedCatId: 'groceries', draft: { catId: 'groceries' } });
  });

  it('an ask by name that meets a waiting pass over every space is still served: what the card taught is not lost', async () => {
    const { store, repo } = await seed();
    const kiosk = { accountId: 'chk', currency: 'EUR', merchant: 'Zorro Kiosk', catId: 'uncategorized', needsReview: 1 as const };
    await repo.upsert('transaction', SPACE, 'k1', { ...kiosk, date: '2026-10-30', amountCents: -500 });
    await repo.upsert('transaction', SPACE, 'k2', { ...kiosk, date: '2026-10-31', amountCents: -730 });
    await prepareReviewSuggestions(store);
    await repo.upsert('transaction', SPACE, 'k1', { catId: 'groceries', needsReview: 0 });

    const heard: string[] = [];
    const passes = createSuggestPasses(store, async (fingerprint) => void heard.push(fingerprint), { delayMs: 5, idle: (callback) => callback() });
    // a pass over every space is waiting (a row landed somewhere) when the Confirm asks for this space by name:
    // the scheduler folds the two, and a pass over every space leaves a space alone while its inputs look current
    passes.request();
    passes.request(SPACE);
    await passes.settled();
    passes.dispose();

    expect(heard).toHaveLength(1);
    expect(suggestionFor(await storedMap(store), await waiting(store, 'k2'))).toMatchObject({ predictedCatId: 'groceries' });
  });

  it('a pass hands what it prepared to the fill — the spaces it prepared, on the rows it read — and nothing when it prepared nothing', async () => {
    const { store } = await seed();
    const filled: string[][] = [];
    const passes = createSuggestPasses(store, async () => undefined, {
      delayMs: 5,
      idle: (callback) => callback(),
      apply: async (spaceIds, views) => {
        // the pass's own read of the space is handed along
        expect((await views(SPACE)).length).toBeGreaterThan(0);
        filled.push([...spaceIds]);
      },
    });
    passes.request();
    await passes.settled();
    expect(filled).toEqual([[SPACE]]);
    // nothing landed since: the space is current, and the fill is not asked
    passes.request();
    await passes.settled();
    expect(filled).toHaveLength(1);
    passes.dispose();
  });

  it('a fill that fails is reported, and the pass still records what it read', async () => {
    const { store } = await seed();
    vi.mocked(reportError).mockClear();
    const broken = new Error('fill broke');
    const heard: string[] = [];
    const passes = createSuggestPasses(store, async (fingerprint) => void heard.push(fingerprint), {
      delayMs: 5,
      idle: (callback) => callback(),
      apply: async () => {
        throw broken;
      },
    });
    passes.request();
    await passes.settled();
    passes.dispose();
    expect(reportError).toHaveBeenCalledWith('review-fill', broken);
    expect(heard).toHaveLength(1);
  });

  it('a row munni filled is suggested on what it held before, so a better answer is not held back by the fill', async () => {
    const { store, repo } = await seed();
    const { writeMark } = await import('@/domain/autoFill');
    const kiosk = { accountId: 'chk', currency: 'EUR', merchant: 'Zorro Kiosk' };
    // the person filed this kiosk under groceries once
    await repo.upsert('transaction', SPACE, 'k1', { ...kiosk, date: '2026-10-30', amountCents: -500, catId: 'groceries', needsReview: 0 });
    // a waiting row a fill filed under restaurants, and nobody touched it since
    await repo.upsert('transaction', SPACE, 'k2', { ...kiosk, date: '2026-10-31', amountCents: -730, needsReview: 1, catId: 'restaurants', autoFill: writeMark(['c'], { catId: 'restaurants' }) });
    await prepareReviewSuggestions(store);
    expect(suggestionFor(await storedMap(store), await waiting(store, 'k2'))?.fill?.catId).toBe('groceries');
    // changed by hand: the mark no longer fits, and its category is the person's
    await repo.upsert('transaction', SPACE, 'k2', { catId: 'household' });
    await prepareReviewSuggestions(store);
    expect(suggestionFor(await storedMap(store), await waiting(store, 'k2'))?.fill?.catId).toBe('household');
  });

  it('a keyword the operator published reaches the review, also for a category of the operator\'s own', async () => {
    const { store, repo } = await seed();
    await repo.upsert('transaction', SPACE, 'p1', { accountId: 'chk', currency: 'EUR', date: '2026-10-31', amountCents: -2500, merchant: 'Padelbaan Zorbel', catId: 'uncategorized', needsReview: 1 });
    await prepareReviewSuggestions(store);
    expect((await storedMap(store)).p1.predictedCatId).toBeUndefined();
    const before = await suggestionInputFingerprint(store);

    const names = { en: 'Padel', nl: 'Padel', tr: 'Padel' };
    await store.metaPut('catalog', { version: 7, categories: [{ id: 'padelClub', parentId: 'sport', names, icon: 'tennis' }], keywords: [{ catId: 'padelClub', keywords: ['padelbaan'] }] });
    expect(await suggestionInputFingerprint(store)).not.toBe(before);
    expect(await prepareReviewSuggestions(store)).toMatchObject({ prepared: 1 });
    expect((await storedMap(store)).p1).toMatchObject({ source: 'keyword', draft: { catId: 'padelClub' }, fill: { catId: 'padelClub' } });
  });

  it('a main category the space switches off is guessed no more, and the review is prepared again for it', async () => {
    const { store, repo } = await seed();
    await repo.upsert('transaction', SPACE, 'r1', { accountId: 'chk', currency: 'EUR', date: '2026-10-31', amountCents: -2500, merchant: 'Restaurant Zorbel', catId: 'uncategorized', needsReview: 1 });
    await prepareReviewSuggestions(store);
    expect((await storedMap(store)).r1.predictedCatId).toBe('restaurants');
    const before = await suggestionInputFingerprint(store);

    await repo.upsert('space', SPACE, SPACE, { [tickField(MAINS_OFF_SET, 'consumption')]: 1 } as never);
    expect(await suggestionInputFingerprint(store)).not.toBe(before);
    expect(await prepareReviewSuggestions(store)).toMatchObject({ prepared: 1 });
    expect((await storedMap(store)).r1.predictedCatId).toBeUndefined();
  });

  it('an edited recurring cost moves the fingerprint and its row is prepared again; a balance that moved does not', async () => {
    const { store, repo } = await seed();
    await prepareReviewSuggestions(store);
    expect((await storedMap(store)).q4.recurringId).toBe('rec1');
    const before = await suggestionInputFingerprint(store);

    await repo.upsert('account', SPACE, 'chk', { balanceCents: 12_345 });
    expect(await suggestionInputFingerprint(store)).toBe(before);

    await repo.upsert('recurring', SPACE, 'rec1', { amountCents: 900 });
    expect(await suggestionInputFingerprint(store)).not.toBe(before);
    expect(await prepareReviewSuggestions(store)).toMatchObject({ prepared: 1 });
    expect((await storedMap(store)).q4.recurringId).toBeUndefined();

    // a category the person removes counts the same way: the row stays, as a tombstone
    await repo.upsert('category', SPACE, 'cat-own', { name: 'Hobby' });
    const withCategory = await suggestionInputFingerprint(store);
    await repo.remove('category', SPACE, 'cat-own');
    expect(await suggestionInputFingerprint(store)).not.toBe(withCategory);
  });
});
