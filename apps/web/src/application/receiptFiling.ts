import { visibleTransactions, writeTxTransform } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { receiptsFiling } from '@/domain/receiptCats';
import { inOtherCurrency } from '@/domain/storeReceipts';
import { txTitle } from '@/lib/text';
import { logActivity } from './activity';
import { linePreferencesOf } from './linePreferenceRows';
import { isLinkedTo, spaceReceipts } from './receiptLinks';
import { receiptConverter } from './receiptMatching';

// #567: a payment is filed by the lines of a receipt of the same amount once attached; the review flag stays
// #712: a receipt in another currency files it when its day's rate puts it in the matcher's band, its lines carried over
// #806: several receipts file it when together they state its amount
// runs after an attach or read outside the review (there the card shows the filing, Confirm writes it)
export async function fileByReceipt(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  txId: string,
  known: (catId: string) => boolean,
): Promise<boolean> {
  const links = (await spaceReceipts(store, spaceId)).filter((row) => isLinkedTo(row, txId));
  links.sort((a, b) => a.date.localeCompare(b.date) || a.receiptId.localeCompare(b.receiptId));
  const tx = links.length > 0 ? (await visibleTransactions(store, spaceId)).find((row) => row.id === txId) : undefined;
  if (!tx) return false;
  // #648: what a person verified and categorised is theirs — a receipt landing later offers its categories, it does not write them
  if (tx.needsReview === 0 && !!tx.catId && tx.catId !== UNCATEGORIZED_ID) return false;
  const foreign = links.filter((link) => inOtherCurrency(link, tx.currency)).map((link) => link.date);
  const convert = foreign.length > 0 ? await receiptConverter(store, foreign) : undefined;
  const filing = receiptsFiling(tx, links, { known, preferences: await linePreferencesOf(store, spaceId) }, convert);
  if (!filing) return false;
  const primary = filing.cats.reduce((best, entry) => (entry.amountCents > best.amountCents ? entry : best), filing.cats[0]);
  await repo.batch(async () => {
    await writeTxTransform(repo, tx, filing.cats.length > 1 ? { cats: filing.cats, catId: primary.catId } : { catId: primary.catId });
    for (const [at, link] of links.entries()) await repo.upsert('receiptLink', spaceId, link.id, { picks: { ...link.picks, [txId]: filing.picks[at] } });
  });
  void logActivity(store, repo, spaceId, 'txCategory', txTitle(tx));
  return true;
}
