import { cashWalletId } from '@/domain/defaultAccounts';
import type { Repo } from '@/db/repo';
import type { AccountType } from '@/db/types';

/** the accounts one ask may be answered with, beside the demo's own `demo_main` (checking) and `demo_save` (savings) */
const KINDS: readonly AccountType[] = ['cash', 'credit', 'savings', 'brokerage', 'loan', 'mortgage', 'funding'];

/** one hand-kept account of every kind in `spaceId`, the cash wallet munni keeps there, and two of another space */
export async function seedEveryKind(repo: Repo, spaceId: string): Promise<void> {
  const account = (space: string, id: string, type: AccountType, more = {}) =>
    repo.upsert('account', space, id, { name: `Made up ${id}`, type, source: 'manual', currency: 'EUR', balanceCents: 0, openingCents: 0, ...more });
  for (const type of KINDS) await account(spaceId, `k-${type}`, type);
  await account(spaceId, cashWalletId(spaceId), 'cash', { defaultFor: 'cash' });
  await repo.upsert('space', 'elsewhere', 'elsewhere', { name: 'Elsewhere', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  await account('elsewhere', 'out-checking', 'checking');
  await account('elsewhere', 'out-loan', 'loan');
}

/** the ids an open counterparty sheet offers, sorted; `sheet` when more than one stays mounted */
export const offeredIn = (root: ParentNode): string[] =>
  [...root.querySelectorAll<HTMLElement>('[data-testid^="counter-pick-"]')].map((el) => (el.dataset.testid ?? '').slice('counter-pick-'.length)).sort((a, b) => a.localeCompare(b));
