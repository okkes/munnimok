import { UNCATEGORIZED_ID, isMovementCat, specialCatType } from './categories';
import { matchCounterAccount } from './counterClue';
import type { ClueAccount, ClueTx } from './counterClue';
import { counterPlanOf, planFits } from './counterPlan';
import { defaultFamilyFor } from './defaultAccounts';
import { merchantKey } from './merchantKey';
import type { TxPrediction } from './predictCategory';
import { initDraft, withCategory, withCats, withLinkedAccount, withType } from './reviewDraft';
import type { DraftCatalog, ReviewDraft } from './reviewDraft';
import { resolveSplitsFor } from './splits';
import { standardTypeFor } from './txKind';
import { accountStamp, counterTypesFor } from './txType';
import type { AccountRow, AccountType, TxSplit, TxSplitCat, TxType } from '@/db/types';

// #565: prepared the moment the row lands, never while the card opens (application/reviewSuggestions.ts runs it)
// pure: the same inputs give every device the same suggestion

/** a change to any of these facts outdates a prepared suggestion */
export interface SuggestTx extends ClueTx {
  id: string;
  accountId: string;
  amountCents: number;
  catId?: string;
  txType: TxType;
  linkedAccountId?: string;
  transferPeerId?: string;
  cats?: TxSplitCat[];
  splits?: TxSplit[];
}

/** a fingerprint of the stored facts the suggestion was composed on */
export const storyBasis = (tx: SuggestTx): string =>
  JSON.stringify([tx.catId ?? '', tx.txType, tx.linkedAccountId ?? '', tx.transferPeerId ?? '', tx.amountCents, tx.accountId, tx.titleOverride ?? '', tx.cats ?? null, tx.splits ?? null]);

/** #161: never fragments a resolved transfer, an own-counter default or the row's own partition */
export function applyPredictedSpread(
  resolvedDraft: ReviewDraft | null,
  prediction: TxPrediction | null,
  tx: { amountCents: number } | undefined,
): ReviewDraft | null {
  if (!tx || !resolvedDraft || !prediction?.cats) return resolvedDraft;
  if (
    resolvedDraft.catId !== prediction.catId ||
    resolvedDraft.linkedAccountId ||
    resolvedDraft.cats?.length ||
    resolvedDraft.splits?.length
  )
    return resolvedDraft;
  const resolved = resolveSplitsFor(tx.amountCents, prediction.cats.map((e) => ({ catId: e.catId, amountCents: 0, pct: e.pct })));
  const entries = resolved.map((s) => ({ catId: s.catId, amountCents: Math.abs(s.amountCents), ...(s.pct !== undefined ? { pct: s.pct } : {}) }));
  const primary = entries.reduce((best, e) => (e.amountCents > best.amountCents ? e : best), entries[0]);
  return { ...withCats(resolvedDraft, entries), catId: primary.catId };
}

/** a remembered counterparty without a category files the movement its counter's kind means; deliberate categories stay */
export function fileRememberedCounter(
  draft: ReviewDraft | null,
  accounts: readonly { id: string; type: AccountType }[] | undefined,
  cats: DraftCatalog,
  amountCents: number,
  ledger?: AccountType,
): ReviewDraft | null {
  if (!draft?.linkedAccountId || draft.splits?.length || draft.cats?.length) return draft;
  if (draft.catId && draft.catId !== UNCATEGORIZED_ID) return draft;
  const account = accounts?.find((a) => a.id === draft.linkedAccountId);
  if (!account) return draft;
  return withLinkedAccount(draft, { id: account.id, type: account.type }, cats, amountCents, ledger);
}

/** the hidden 'uncategorized' builtin keeps Confirm armed for transfers */
export function applyOwnCounterDefault(
  baseDraft: ReviewDraft | null,
  ownCounter: { id: string; type: AccountType } | undefined,
  cats: DraftCatalog,
  amountCents: number,
  ledger?: AccountType,
): ReviewDraft | null {
  if (!baseDraft || !ownCounter || baseDraft.linkedAccountId) return baseDraft;
  const linked = withLinkedAccount(baseDraft, { id: ownCounter.id, type: ownCounter.type }, cats, amountCents, ledger);
  return linked.catId ? linked : withCategory(linked, 'uncategorized', cats);
}

/** #228: an automatic transfer prediction names a tracked account (pre-linked) or stands down: Uncategorized */
export function resolveTransferPrediction(
  draft: ReviewDraft | null,
  tx: (ClueTx & { accountId: string; amountCents: number }) | undefined,
  accounts: readonly ClueAccount[] | undefined,
  cats: DraftCatalog,
  ledger?: AccountType,
): ReviewDraft | null {
  if (!draft || !tx || accountStamp(ledger)) return draft;
  if (draft.linkedAccountId || draft.splits?.length || draft.cats?.length) return draft;
  if (defaultFamilyFor(draft.catId) !== 'transfer') return draft;
  const match = matchCounterAccount(tx, accounts ?? [], tx.accountId);
  if (match) return withLinkedAccount(draft, { id: match.id, type: match.type }, cats, tx.amountCents, ledger);
  return { ...withType({ ...draft, linkedAccountId: undefined }, standardTypeFor(tx.amountCents), cats), catId: UNCATEGORIZED_ID };
}

type LoanAccount = ClueAccount & Pick<AccountRow, 'currency' | 'merchantKey' | 'paymentCents' | 'paymentEvery' | 'paymentEveryN' | 'trackAsDebt'>;

const isDebtAccount = (a: LoanAccount): boolean =>
  a.type === 'loan' || a.type === 'mortgage' || (a.type === 'credit' && a.trackAsDebt === 1);

// #565: links the loan whose payment it is: the one plan this amount fits, the only loan the taught merchant key names,
// or the loan the bank text names (#556). Ambiguity stays a question: #555 a debt payment never confirms without its loan
export function suggestLoanCounter(
  draft: ReviewDraft | null,
  tx: (ClueTx & { accountId: string; amountCents: number }) | undefined,
  accounts: readonly LoanAccount[] | undefined,
  cats: DraftCatalog,
  ledger?: AccountType,
): ReviewDraft | null {
  if (!draft || !tx || accountStamp(ledger)) return draft;
  if (draft.linkedAccountId || draft.splits?.length || draft.cats?.length) return draft;
  const debtFiled = specialCatType(draft.catId) === 'debtPayment' && isMovementCat(draft.catId);
  // money coming IN is a loan's business only when it was filed as one
  if (tx.amountCents > 0 && !debtFiled) return draft;
  // filed as a debt's movement, only an account the table lets stand there is asked about: what arrives on a card as a
  // repayment comes from no loan
  const direction = tx.amountCents < 0 ? 'debit' : 'credit';
  const kinds = debtFiled ? counterTypesFor(draft.catId, ledger, direction) : undefined;
  const loan = loanFor(tx, accounts ?? [], debtFiled, kinds);
  return loan ? withLinkedAccount(draft, { id: loan.id, type: loan.type }, cats, tx.amountCents, ledger) : draft;
}

function loanFor<A extends LoanAccount>(
  tx: ClueTx & { accountId: string; amountCents: number },
  accounts: readonly A[],
  debtFiled: boolean,
  kinds: readonly AccountType[] | undefined,
): A | undefined {
  const loans = accounts.filter((a) => a.id !== tx.accountId && a.archived !== 1 && !a.defaultFor && isDebtAccount(a) && (!kinds || kinds.includes(a.type)));
  const key = merchantKey(tx.merchant);
  // a loan with a payment plan takes only the payments that fit it; one in another currency is not compared here
  const paidIn = accounts.find((a) => a.id === tx.accountId)?.currency ?? '';
  const fits = (a: A): boolean | undefined => {
    const plan = counterPlanOf(a, [], a.currency);
    return plan ? planFits(plan, { amountCents: tx.amountCents, currency: paidIn, date: '' }, null) : undefined;
  };
  const taught = loans.filter((a) => !!a.merchantKey && a.merchantKey === key && fits(a) !== false);
  if (taught.length === 0 && !debtFiled) return undefined;
  const pool = taught.length > 0 ? taught : loans;
  const fitting = pool.filter((a) => fits(a) === true);
  if (fitting.length === 1) return fitting[0];
  if (taught.length === 1) return taught[0];
  return matchCounterAccount(tx, pool, tx.accountId);
}

export interface SuggestContext {
  cats: DraftCatalog;
  /** the space's accounts as the space sees them (its names and types) */
  accounts: readonly LoanAccount[];
  /** the row's own account type — a stamped ledger owns its rows' story */
  sourceType?: AccountType;
  /** the account the counterparty IBAN (or the PayPal pattern) names */
  ownCounter?: { id: string; type: AccountType };
  prediction: TxPrediction | null;
}

export function suggestDraft(tx: SuggestTx, ctx: SuggestContext): ReviewDraft {
  const ledger = ctx.sourceType;
  // a remembered counterparty means a movement: an ordinary category the
  // prediction names would only stand beside it, so its kind files instead
  const ordinaryBesideCounter = !!tx.linkedAccountId && !!ctx.prediction && !specialCatType(ctx.prediction.catId);
  const base = initDraft(tx, ordinaryBesideCounter ? undefined : ctx.prediction?.catId, ctx.cats);
  const owned = applyOwnCounterDefault(base, ctx.ownCounter, ctx.cats, tx.amountCents, ledger);
  const resolved = fileRememberedCounter(resolveTransferPrediction(owned, tx, ctx.accounts, ctx.cats, ledger), ctx.accounts, ctx.cats, tx.amountCents, ledger);
  const withLoan = suggestLoanCounter(resolved, tx, ctx.accounts, ctx.cats, ledger);
  return applyPredictedSpread(withLoan, ctx.prediction, tx) ?? base;
}
