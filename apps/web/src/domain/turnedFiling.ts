import type { AccountType, CatDirection, TxSplit, TxSplitCat } from '@/db/types';
import { EXPECTED_REIMBURSE_ID, RECEIVED_REIMBURSE_ID, UNCATEGORIZED_ID, isIncomeFamily, isMovementCat, isValueStory, specialCatType, stampMovementSub } from './categories';
import { directionAllows } from './categoryRules';
import { accountStamp, fitToMatrix, movementCatsForCounter, sideIn } from './txType';

// What a payment is filed as once its money runs the other way, or it stands on another account: the one rule for the
// editor, for a split's parts and for every other space that reads the same record

export interface TurnedAt {
  /** the account the payment stands on, as the space reads it */
  ledger: AccountType | undefined;
  direction: 'debit' | 'credit';
  /** the counterparty's type; undefined while it is not known */
  typeOf: (accountId: string) => AccountType | undefined;
  catOf: (catId: string) => { parentId?: string; direction?: CatDirection } | undefined;
}

function turnedReimbursement(catId: string, direction: 'debit' | 'credit'): string | undefined {
  if (catId !== EXPECTED_REIMBURSE_ID && catId !== RECEIVED_REIMBURSE_ID) return undefined;
  return direction === 'debit' ? EXPECTED_REIMBURSE_ID : RECEIVED_REIMBURSE_ID;
}

/** The category that still says the truth: itself where it fits, the other half of its pair, or null: a person has to
 *  pick. Money in on an expense category stays, it is a refund; an income category cannot say where money went */
export function turnedCategory(catId: string, counterId: string | null | undefined, at: TurnedAt): string | null {
  // interest, fees and a dividend have no other side, and an account named beside one makes no movement of it
  if (isValueStory(catId)) return fitToMatrix(catId, at.ledger, at.direction);
  const stamp = accountStamp(at.ledger);
  const sign = at.direction === 'debit' ? -1 : 1;
  const forced = stamp && counterId ? stampMovementSub(stamp, sign) : undefined;
  if (forced) return forced;
  if (specialCatType(catId)) {
    const counterType = counterId ? at.typeOf(counterId) : undefined;
    const named = counterType && isMovementCat(catId) ? sideIn(catId, movementCatsForCounter(counterType, at.direction, at.ledger)) : null;
    return named ?? fitToMatrix(catId, at.ledger, at.direction);
  }
  const reimbursement = turnedReimbursement(catId, at.direction);
  if (reimbursement) return reimbursement;
  if (at.direction === 'credit') return catId;
  const cat = at.catOf(catId);
  const incomeOnly = !!cat && (!directionAllows(cat.direction, 'debit') || isIncomeFamily({ id: catId, parentId: cat.parentId }));
  return incomeOnly ? null : catId;
}

export interface TurnedFiling<Cats> {
  catId: string;
  cats: Cats;
  /** the category nothing fits for any more: the person picks another one */
  lost?: string;
}

/** a whole payment's (or part's) category and spread; an entry nothing fits for is left uncategorized */
export function turnedFiling<Cats extends readonly TxSplitCat[] | null | undefined>(
  filed: { catId: string; cats: Cats; counterId: string | null | undefined },
  at: TurnedAt,
): TurnedFiling<Cats> {
  const catId = turnedCategory(filed.catId, filed.counterId, at);
  let lost = catId === null ? filed.catId : undefined;
  const cats = filed.cats?.map((entry) => {
    const next = turnedCategory(entry.catId, undefined, at);
    if (next === null) lost ??= entry.catId;
    return next === entry.catId ? entry : { ...entry, catId: next ?? UNCATEGORIZED_ID };
  });
  const moved = !!cats && cats.some((entry, i) => entry !== filed.cats?.[i]);
  return { catId: catId ?? UNCATEGORIZED_ID, cats: moved ? (cats as unknown as Cats) : filed.cats, ...(lost === undefined ? {} : { lost }) };
}

/** a split's parts, each by its own counterparty */
export function turnedParts(parts: readonly TxSplit[], at: TurnedAt): { parts: TxSplit[]; lost: boolean } {
  let lost = false;
  const turned = parts.map((part) => {
    const next = turnedFiling({ catId: part.catId, cats: part.cats, counterId: part.linkedAccountId }, at);
    lost ||= next.lost !== undefined;
    return {
      ...part,
      catId: next.catId,
      ...(part.cats ? { cats: next.cats } : {}),
      ...(part.txType ? { txType: specialCatType(next.catId) } : {}),
    };
  });
  return { parts: turned, lost };
}
