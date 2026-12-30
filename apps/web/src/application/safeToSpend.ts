import { useMemo } from 'react';
import { useData } from '@/app/data';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { SpendSetAside } from '@/db/types';
import { SET_ASIDES_SET, SPEND_ACCOUNTS_SET } from '@/domain/safeToSpend';
import type { RuledChange } from '@/domain/tickSet';
import { logActivity } from './activity';
import type { PlanningModel } from './planningModel';
import { flipSpaceTick, pickSpaceMembers } from './ticks';

// space facts under field LWW, so everyone in a shared space reads the same number (#541)

/** what the plan holds per set-aside — null while the space plans neither this period nor ahead */
export function planHeld(model: PlanningModel | undefined): Record<SpendSetAside, number> | null {
  if (!model || (!model.plan && model.ahead.length === 0)) return null;
  const held = (segment: 'goals' | 'events' | 'expenses' | 'budgets') => model.heldBySegment.get(segment) ?? 0;
  return { goals: held('goals'), events: held('events'), expenses: held('expenses'), budgets: held('budgets'), ahead: model.aheadFundedCents };
}

export interface SafeToSpendOps {
  setAccounts: (change: RuledChange) => Promise<void>;
  toggleSetAside: (kind: SpendSetAside) => Promise<void>;
}

export function buildSafeToSpendOps(store: StorageBackend, repo: Repo, spaceId: string): SafeToSpendOps {
  const logged = () => void logActivity(store, repo, spaceId, 'spendEdit');
  return {
    setAccounts: async (change) => {
      await pickSpaceMembers(repo, spaceId, SPEND_ACCOUNTS_SET, () => change);
      logged();
    },
    toggleSetAside: async (kind) => {
      await flipSpaceTick(repo, spaceId, SET_ASIDES_SET, kind);
      logged();
    },
  };
}

export function useSafeToSpendOps(): SafeToSpendOps {
  const { store, repo, spaceId } = useData();
  return useMemo(() => buildSafeToSpendOps(store, repo, spaceId), [store, repo, spaceId]);
}
