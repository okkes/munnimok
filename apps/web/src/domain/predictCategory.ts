import type { Catalog } from './catalog';
import type { CatalogDoc, CatalogKeywordRule } from './catalogDoc';
import { CATEGORY_BY_ID, REIMBURSED_ID, UNCATEGORIZED_ID } from './categories';
import type { CatDirection } from './categories';
import { ALL_KEYWORD_RULES } from './keyword-extras';
import type { KeywordRule } from './keyword-categories';
import { keywordFinder } from './keyword-match';
import { predictFromMemory } from './merchantMemory';
import type { MerchantMemory } from './merchantMemory';
import { accountStamp, fitToMatrix } from './txType';
import type { AccountType } from '@/db/types';

// runs on-device so import works offline; rules are filtered by money direction
// every language's words count, for people pay abroad and in shops of another language; the country only says which
// language is heard first where two of them know the same word
const COUNTRY_KEYWORD_LANG: Record<string, KeywordRule['lang']> = { NL: 'nl', BE: 'nl', TR: 'tr', GB: 'en', IE: 'en', US: 'en' };
const FALLBACK_KEYWORD_LANG = 'nl';

export function rulesFor(rules: readonly KeywordRule[], country: string | undefined): readonly KeywordRule[] {
  const own = COUNTRY_KEYWORD_LANG[country?.toUpperCase() ?? ''] ?? FALLBACK_KEYWORD_LANG;
  return [...rules.filter((r) => r.lang === own), ...rules.filter((r) => r.lang !== own)];
}

let activeRules: readonly KeywordRule[] = ALL_KEYWORD_RULES;

/** the onboarding's country */
export function setPredictionCountry(country?: string): void {
  activeRules = rulesFor(ALL_KEYWORD_RULES, country);
}

export function predictCategory(
  text: string,
  direction: 'credit' | 'debit',
  rules: readonly { catId: string; keywords: string[] }[] = activeRules,
  catById: { get: (id: string) => { direction: CatDirection } | undefined } = CATEGORY_BY_ID,
): string | null {
  const candidates: { keyword: string; catId: string }[] = [];
  for (const rule of rules) {
    const cat = catById.get(rule.catId);
    if (!cat) continue;
    if (cat.direction !== 'both' && cat.direction !== direction) continue;
    for (const keyword of rule.keywords) candidates.push({ keyword, catId: rule.catId });
  }
  candidates.sort((a, b) => b.keyword.length - a.keyword.length);

  const stands = keywordFinder(text);
  return candidates.find(({ keyword }) => stands(keyword))?.catId ?? null;
}

export interface TxPrediction {
  catId: string;
  source: 'history' | 'history-amount' | 'keyword';
  evidence?: number;
  /** #161: the pct spread the user keeps confirming (own space only) */
  cats?: { catId: string; pct: number }[];
  /** #161: the event the recent charges joined (own space only) */
  eventId?: string;
}

/** #161: the own space answers first, other spaces are the fallback */
export interface LayeredMemory {
  own: MerchantMemory;
  others: MerchantMemory;
}

/** what a guess for one space may draw on besides history */
export interface GuessScope {
  /** the category as this space's catalogue holds it, unless it is switched off */
  find: (catId: string) => { direction: CatDirection } | undefined;
  /** the space hides its main category, or the operator took it out: no picker offers it, so no guess names it */
  switchedOff: (catId: string) => boolean;
  /** the operator's published keywords: they stand in front of the bundled ones, so they win ties */
  keywords: readonly CatalogKeywordRule[];
}

export function guessScope(cats: Catalog, doc: CatalogDoc | null | undefined): GuessScope {
  const switchedOff = (catId: string): boolean => {
    const cat = cats.byId(catId);
    // the placeholder is hidden from every picker and still an answer: it keeps a payment link from being guessed at
    if (cat.id !== catId || catId === UNCATEGORIZED_ID) return false;
    const main = cats.byId(cat.parentId ?? catId);
    return !!cat.hidden || !!main.hidden || cats.hiddenMains.has(main.id);
  };
  return {
    switchedOff,
    find: (catId) => {
      const cat = cats.byId(catId);
      return cat.id === catId && !switchedOff(catId) ? cat : undefined;
    },
    keywords: doc?.keywords ?? [],
  };
}

export interface PredictInput {
  memory?: LayeredMemory;
  merchant: string;
  /** the user's rename; keyword matching reads it too */
  titleOverride?: string;
  description?: string;
  amountCents: number;
  scope: GuessScope;
  /** #564: the memory reads this account type's own ledger only; a special category obeys the picker's matrix */
  sourceAccountType?: AccountType;
}

// the prediction is a CATEGORY (plus a learned spread or event); the row's type derives from it at the join
function memoryPrediction(memory: LayeredMemory, input: PredictInput): TxPrediction | null {
  const ledger = accountStamp(input.sourceAccountType);
  const { switchedOff } = input.scope;
  const hit =
    predictFromMemory(memory.own, input.merchant, input.amountCents, ledger, switchedOff) ??
    predictFromMemory(memory.others, input.merchant, input.amountCents, ledger, switchedOff);
  if (!hit) return null;
  const catId = fitToMatrix(hit.catId, input.sourceAccountType, input.amountCents >= 0 ? 'credit' : 'debit');
  if (!catId) return null;
  return {
    catId,
    source: hit.amountMatch ? 'history-amount' : 'history',
    evidence: hit.evidence,
    ...(hit.cats && !hit.cats.some((part) => switchedOff(part.catId)) ? { cats: hit.cats } : {}),
    ...(hit.eventId ? { eventId: hit.eventId } : {}),
  };
}

export function predictTx(input: PredictInput): TxPrediction | null {
  const prediction = predictTxRaw(input);
  // settlement bookkeeping is never a prediction: `reimbursed` arrives only through an actual reimbursement link
  return prediction?.catId === REIMBURSED_ID ? null : prediction;
}

function predictTxRaw(input: PredictInput): TxPrediction | null {
  if (input.memory) {
    const remembered = memoryPrediction(input.memory, input);
    if (remembered) return remembered;
  }
  const direction = input.amountCents >= 0 ? 'credit' : 'debit';
  const keyword = predictCategory(
    `${input.merchant} ${input.titleOverride ?? ''} ${input.description ?? ''}`,
    direction,
    [...input.scope.keywords, ...activeRules],
    { get: input.scope.find },
  );
  const catId = keyword ? fitToMatrix(keyword, input.sourceAccountType, direction) : null;
  if (!catId) return null;
  return { catId, source: 'keyword' };
}

// no prediction skips the review: every transaction passes the deck prefilled, and only the person takes it out
