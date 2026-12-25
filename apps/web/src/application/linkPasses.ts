import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { reportError } from '@/lib/report';
import { linkAllCounterparties } from './counterLink';
import { linkPaypalFunding } from './paypalLink';
import { applyTitleMemory } from './titleMemory';
import { linkTransferPairs } from './transferMatch';

// every pass is idempotent and runs again at the next accounts screen open, so a failed one must not stop the others
// or the import; it is reported rather than dropped
async function pass(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    reportError('relink', err);
  }
}

/** links rows to their counterparties, PayPal funding and remembered titles; `transferPairs` names the Repo the
 *  pairing pass writes through, which walks every space */
export async function relinkSpace(store: StorageBackend, repo: Repo, spaceId: string, options: { transferPairs?: Repo } = {}): Promise<void> {
  await pass(() => linkAllCounterparties(store, repo, spaceId));
  await pass(() => linkPaypalFunding(store, repo, spaceId));
  const pairs = options.transferPairs;
  if (pairs) await pass(() => linkTransferPairs(store, pairs));
  await pass(() => applyTitleMemory(store, repo, spaceId));
}
