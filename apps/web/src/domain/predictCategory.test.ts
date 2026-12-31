import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { predictCategory, guessScope, predictTx, rulesFor, setPredictionCountry } from './predictCategory';
import { buildCatalog } from './catalog';
import { ALL_KEYWORD_RULES } from './keyword-extras';
import { CATEGORY_BY_ID } from './categories';
import { buildMerchantMemory } from './merchantMemory';
import type { MemoryInput } from './merchantMemory';

const scope = guessScope(buildCatalog([], false), null);

// the server's KeywordPredictor reads the same cases: the two answer alike
const CASES = (
  JSON.parse(readFileSync(path.resolve(__dirname, '../../../../server/tests/fixtures/keyword-prediction-vectors.json'), 'utf8')) as {
    cases: { text: string; direction: 'credit' | 'debit'; catId: string | null }[];
  }
).cases;

describe('predictCategory', () => {
  it.each(CASES)('the shared cases: "$text" ($direction) → $catId', ({ text, direction, catId }) => {
    expect(predictCategory(text, direction)).toBe(catId);
  });

  it('a keyword is found as a whole phrase, case-insensitive', () => {
    expect(predictCategory('ALBERT HEIJN 1350 AMSTERDAM', 'debit')).toBe('groceries');
    expect(predictCategory('betaling albert heijn', 'debit')).toBe('groceries');
  });

  it('short keywords (<=3 chars) must match a whole word', () => {
    expect(predictCategory('gvb amsterdam', 'debit')).toBe('transportPublic');
    expect(predictCategory('MEGAGVBSTORE', 'debit')).not.toBe('transportPublic');
  });

  it('direction filters rules (income keywords never fire on debits)', () => {
    expect(predictCategory('salaris juni', 'credit')).toBe('salary');
    expect(predictCategory('salaris juni', 'debit')).not.toBe('salary');
  });

  it('longest keyword wins over shorter overlapping ones', () => {
    const withLong = predictCategory('albert heijn to go', 'debit');
    expect(withLong).toBe('groceries');
  });

  it('#451: an outing is an activity — the hand-written rules read with the generated ones', () => {
    expect(predictCategory('ESCAPE ROOM DELFT', 'debit')).toBe('activities');
    expect(predictCategory('Bowling Scheveningen', 'debit')).toBe('activities');
  });

  it.each(['NL', 'TR', 'DE', undefined])('the words of every language count, whatever country the person lives in (%s)', (country) => {
    setPredictionCountry(country);
    try {
      expect(predictCategory('Riverside Zoo Chester', 'debit')).toBe('activities');
      expect(predictCategory('KAPALI HAYVANAT BAHÇESİ IZMIR', 'debit')).toBe('activities');
      expect(predictCategory('Kaçış Odası Ankara', 'debit')).toBe('activities');
      expect(predictCategory('Albert Heijn 1411', 'debit')).toBe('groceries');
    } finally {
      setPredictionCountry(undefined);
    }
  });

  it('a word two languages file differently is read as the language of the person\'s country', () => {
    const rules = [
      { lang: 'nl' as const, catId: 'movie', keywords: ['zorbel'] },
      { lang: 'tr' as const, catId: 'gift', keywords: ['zorbel'] },
    ];
    expect(predictCategory('Zorbel', 'debit', rulesFor(rules, 'TR'))).toBe('gift');
    expect(predictCategory('Zorbel', 'debit', rulesFor(rules, 'BE'))).toBe('movie');
    expect(predictCategory('Zorbel', 'debit', rulesFor(rules, undefined))).toBe('movie');
  });

  it('returns null when nothing matches', () => {
    expect(predictCategory('xqzzy unmatched merchant', 'debit')).toBeNull();
    expect(predictCategory('', 'credit')).toBeNull();
  });

  it('every rule points at an existing catalog category (generated data integrity)', () => {
    for (const rule of ALL_KEYWORD_RULES) {
      expect(CATEGORY_BY_ID.get(rule.catId), rule.catId).toBeTruthy();
      expect(rule.keywords.length).toBeGreaterThan(0);
    }
  });

  it('history is learned per SIGN — credits confirmed as groceries never predict for a debit (user ss: +€2,000 predicted expense)', () => {
    const paid = (over: Partial<MemoryInput>): MemoryInput => ({
      merchant: 'Mw P Vries', catId: 'groceries', needsReview: 0, date: '2026-06-01', amountCents: -2_000_00, ...over,
    });
    // guards a corruption loop: POSITIVE rows were confirmed through the overlay (txMeta skips the sign invariant), memory
    // re-learned them and imports re-predicted the contradiction; memory keys its stats by sign
    const layered = (own: ReturnType<typeof buildMerchantMemory>) => ({ own, others: buildMerchantMemory([]) });
    const memory = buildMerchantMemory([
      paid({ amountCents: 2_000_00 }),
      paid({ date: '2026-07-01', amountCents: 2_000_00 }),
    ]);
    const credit = predictTx({ scope, memory: layered(memory), merchant: 'Mw P Vries', amountCents: 2_000_00 });
    expect(credit?.source).toBe('history-amount');
    const debit = predictTx({ scope, memory: layered(memory), merchant: 'Mw P Vries', amountCents: -2_000_00 });
    expect(debit?.source ?? 'none').not.toMatch(/history/);
  });

  it('a category the space switched off is not named: the next source or keyword answers, else nothing', () => {
    const off = (...mains: string[]) => guessScope(buildCatalog([], false, mains), null);
    const lunch = { merchant: 'Restaurant Jumbo', amountCents: -1500 };
    expect(predictTx({ ...lunch, scope })?.catId).toBe('restaurants');
    expect(predictTx({ ...lunch, scope: off('consumption') })?.catId).toBe('groceries');
    expect(predictTx({ ...lunch, scope: off('consumption', 'grocery') })).toBeNull();

    const row = (catId: string, date: string): MemoryInput => ({ merchant: 'Restaurant Jumbo', catId, needsReview: 0, date, amountCents: -9000 });
    const own = buildMerchantMemory([row('coffee', '2026-08-01'), row('coffee', '2026-08-02'), row('gift', '2026-07-01')]);
    const others = buildMerchantMemory([row('hobby', '2026-08-01')]);
    const remembered = (...mains: string[]) => predictTx({ ...lunch, memory: { own, others }, scope: off(...mains) });
    expect(remembered()?.catId).toBe('coffee');
    expect(remembered('consumption')).toMatchObject({ catId: 'gift', source: 'history' });
    expect(remembered('consumption', 'shopping')?.catId).toBe('hobby');
    expect(remembered('consumption', 'shopping', 'entertainment')).toEqual({ catId: 'groceries', source: 'keyword' });
  });

  it('a remembered spread with a part switched off is no spread any more', () => {
    const cats = [{ catId: 'groceries', amountCents: 0, pct: 60 }, { catId: 'coffee', amountCents: 0, pct: 40 }];
    const own = buildMerchantMemory([{ merchant: 'Zorbelix', catId: 'groceries', needsReview: 0, date: '2026-08-01', amountCents: -1000, cats }]);
    const ask = (mains: string[]) => predictTx({ merchant: 'Zorbelix', amountCents: -1000, memory: { own, others: new Map() }, scope: guessScope(buildCatalog([], false, mains), null) });
    expect(ask([])?.cats).toHaveLength(2);
    expect(ask(['consumption'])).toMatchObject({ catId: 'groceries' });
    expect(ask(['consumption'])?.cats).toBeUndefined();
  });

  it('#564 (user ss): money coming back from savings is suggested as Withdraw — the picker\'s matrix decides the side', () => {
    const layered = (own: ReturnType<typeof buildMerchantMemory>) => ({ own, others: buildMerchantMemory([]) });
    const row = (over: Partial<MemoryInput>): MemoryInput => ({
      merchant: 'Oranje spaarrekening M10614086', catId: 'savingDeposit', needsReview: 0, date: '2026-08-01', amountCents: 500_00, ...over,
    });
    // the pot's own ledger files money IN as Set aside — it never teaches the checking account's rows
    const potSide = buildMerchantMemory([row({ ledger: 'saving' }), row({ date: '2026-08-15', ledger: 'saving' })]);
    const fromPot = predictTx({ scope, memory: layered(potSide), merchant: 'Oranje spaarrekening M10614086', amountCents: 500_00, sourceAccountType: 'checking' });
    expect(fromPot?.catId).not.toBe('savingDeposit');
    expect(fromPot?.source ?? 'none').not.toMatch(/history/);
    const onPot = predictTx({ scope, memory: layered(potSide), merchant: 'Oranje spaarrekening M10614086', amountCents: 500_00, sourceAccountType: 'savings' });
    expect(onPot?.catId).toBe('savingDeposit');
    // a credit once confirmed as Set aside on the checking account: the family stands, the side is the matrix's
    const misfiled = buildMerchantMemory([row({})]);
    const back = predictTx({ scope, memory: layered(misfiled), merchant: 'Oranje spaarrekening M10614086', amountCents: 500_00, sourceAccountType: 'checking' });
    expect(back).toMatchObject({ catId: 'savingWithdraw', source: 'history-amount' });
  });
});
