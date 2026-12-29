import { useData } from '@/app/data';
import { downscaleImage } from '@/lib/image';
import { measure } from '@/lib/perf';
import { receiptLinkId, txMetaId } from '@/domain/feedIds';
import { txTitle } from '@/lib/text';
import { completeActivity, logActivity, logActivityAs } from './activity';
import { MAX_RECEIPT_PICTURES, deleteReceipt, dropReceiptFiles, receiptImageIds, writeReceiptPhotos } from './receiptFiles';
import { pictureHash, samePicture } from './receiptDuplicates';
import { acceptProposal, attachReceiptTo, detachReceiptFrom, linkedTxIds, rejectProposal, releaseLink, removeLinksTo, writeReceiptLink } from './receiptLinks';
import type { ReceiptRef } from './receiptLinks';
import { matchReceiptEverywhere } from './receiptMatching';
import { rememberCorrections } from './linePreferenceRows';
import type { LineCorrection } from '@/domain/linePreferences';
import { localToday } from './recurring';
import { ensureScansFeed, shareScansLocally } from './storeFeed';
import type { FigureSure, ReceiptLinkRow, ReceiptPick, ReceiptRow } from '@/db/types';
import type { SpaceTx } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';

// #648: a receipt lives once, where it was made — a photo taken on a payment in that payment's space, a scan in its
// owner's scans feed, a fetched one in its connection's feed. Taking it off a payment changes the space's link only;
// what a reader found is written to the receipt itself, by whoever may write where it lives
export interface OwnReceiptFacts {
  date?: string;
  totalCents?: number;
  merchant?: string;
  items?: NonNullable<ReceiptRow['items']>;
  reconciled?: boolean;
  currency?: string;
}

/** #725: the history line of a scan, under an id its reading can find again to name the shop */
export const scanActivityId = (receiptId: string): string => `scan:${receiptId}`;

/** one picture, or a long receipt in parts (#722) */
export type ReceiptPictures = Blob | readonly Blob[];

/** #726: the picture was kept before — nothing new is stored; `twinOf` is the receipt that holds it */
export interface Twin {
  twinOf: ReceiptRow;
}

export const isTwin = (kept: unknown): kept is Twin => typeof kept === 'object' && kept !== null && 'twinOf' in kept;

type ReadFigures = { totalCents: number | null; totalSure?: FigureSure; reconciled: boolean; items: NonNullable<ReceiptRow['items']> };

// #797: a total the reading found replaces the one before with its mark; none found leaves the one before (a typed one,
// or the payment's amount a photo starts with)
const foundTotal = (read: ReadFigures): Partial<ReceiptRow> =>
  read.totalCents !== null && read.totalCents > 0 ? { totalCents: read.totalCents, totalSure: read.totalSure ?? (null as never) } : {};

/** whether the lines add up is a claim only about a stated total with every line price known */
const checked = (read: ReadFigures): boolean =>
  read.totalCents !== null && read.totalCents > 0 && read.totalSure !== 'est' && read.items.every((item) => item.totalCents !== null);

const pictureList = (pictures: ReceiptPictures): readonly Blob[] => (Array.isArray(pictures) ? (pictures as readonly Blob[]) : [pictures as Blob]);

// a reader can only read what is stored: small print on a long receipt needs these pixels (#567); one at a time, as a
// phone's full-size pictures side by side can cost the page its memory
async function storedPictures(pictures: ReceiptPictures): Promise<string[]> {
  const out: string[] = [];
  for (const picture of pictureList(pictures).slice(0, MAX_RECEIPT_PICTURES)) out.push(await downscaleImage(picture, 2048, 0.8));
  return out;
}

/** the parts after the first, as the receipt names them: one picture where there were several clears the field */
function morePictures(next: string[] | undefined, before: string[] | undefined): Pick<ReceiptRow, 'moreImageIds'> {
  if (next) return { moreImageIds: next };
  return before ? { moreImageIds: null as never } : {};
}

export interface ReceiptOps {
  /** resolves to the id of the link that ties the new receipt (the space's own) to the payment; a picture kept before
   *  stores nothing (#726) */
  attachPhoto: (tx: Pick<SpaceTx, 'id' | 'date' | 'merchant' | 'titleOverride' | 'amountCents' | 'currency'>, pictures: ReceiptPictures) => Promise<string | Twin>;
  remove: (linkId: string, txId?: string) => Promise<void>;
  /** false when the receipt is somebody else's to change (a feed this identity only reads) */
  canEdit: (receipt: ReceiptRef) => boolean;
  setItems: (receipt: ReceiptRef, items: ReceiptRow['items']) => Promise<void>;
  /** #567: what a reader made of the photo — its lines, whether they add up, the currency it saw, and for a scan
   *  (which has no transaction to take them from) the shop and the day as printed */
  setRead: (
    receipt: ReceiptRef,
    read: {
      items: NonNullable<ReceiptRow['items']>;
      lineCats: NonNullable<ReceiptRow['lineCats']>;
      reconciled: boolean;
      /** null: the reading found no total */
      totalCents: number | null;
      totalSure?: FigureSure;
      currency?: string;
      merchant?: string;
      date?: string;
      time?: string;
      number?: string;
    },
  ) => Promise<void>;
  /** #648: the pictures go, the receipt and its lines stay — on every device, and out of the server's log */
  removePhoto: (receipt: ReceiptRef) => Promise<void>;
  /** #721: new pictures take the old ones' place; the receipt, its links and what was read stay until a reading
   *  replaces it. Answers the pictures as stored, for that reading */
  replacePhotos: (receipt: ReceiptRef, pictures: ReceiptPictures) => Promise<string[]>;
  /** #726: the same with pictures already stored elsewhere (a second scan's); `quiet` leaves the history to the caller */
  replaceStoredPhotos: (receipt: ReceiptRef, images: readonly string[], quiet?: boolean) => Promise<void>;
  /** #726: a second copy goes into the receipt it copies — onto the payments here it was on — and is gone itself; its
   *  scan's history line says it was scanned again */
  mergeInto: (copy: ReceiptRow, kept: ReceiptRow) => Promise<void>;
  /** what a person filed elsewhere than munni suggested is what this space's next such lines are suggested */
  rememberCorrections: (corrections: readonly LineCorrection[]) => Promise<void>;
  /** #567: kept so the sheet reopens as it was left */
  setPicks: (linkId: string, txId: string, picks: ReceiptPick[]) => Promise<void>;
  /** #806: the picks of each of a payment's receipts, kept together */
  setPicksOn: (txId: string, sets: readonly { linkId: string; picks: ReceiptPick[] }[]) => Promise<void>;
  /** a receipt attached elsewhere is attached here as well; the other transactions keep it */
  linkReceipt: (receipt: ReceiptRow, txId: string) => Promise<void>;
  unlinkReceipt: (linkId: string, txId?: string) => Promise<void>;
  /** the new link lands first so the transaction never shows empty; the old one lets go like an unlink does */
  swapReceipt: (currentLinkId: string, receipt: ReceiptRow, txId: string) => Promise<void>;
  /** #806: the payment holds exactly the receipts marked for it: `held` names the links it holds now; the new ones
   *  land before the unmarked ones let go (a photo nobody else holds goes, a feed's receipt remembers the payment) */
  holdReceipts: (txId: string, held: readonly string[], marked: readonly ReceiptRow[]) => Promise<void>;
  /** #648: the receipt is gone for everyone who read it, and from every payment it was on */
  removeReceipt: (receipt: ReceiptRef) => Promise<void>;
  /** #567: a receipt kept before its transaction exists, among the person's own scans;
   *  null when they cannot be reached yet (an account never online here) */
  addOwnPhoto: (pictures: ReceiptPictures) => Promise<string | null | Twin>;
  /** #567: with an amount an own scan is proposed to the payment it fits, in whichever space reads the scans */
  setOwnFacts: (receipt: ReceiptRef, facts: OwnReceiptFacts) => Promise<void>;
  acceptMatch: (link: ReceiptLinkRow) => Promise<void>;
  rejectMatch: (link: ReceiptLinkRow) => Promise<void>;
}

/** a history line a link change earns: written once its set has landed, never inside it */
export interface ReceiptNote {
  kind: 'receiptAdd' | 'receiptRemove' | 'receiptRetake';
  txIds: readonly string[];
}

/** the receipt operations that change only what a space decided about a receipt (its link) */
export type ReceiptLinkOps = Pick<ReceiptOps, 'acceptMatch' | 'rejectMatch' | 'linkReceipt' | 'unlinkReceipt' | 'remove' | 'swapReceipt' | 'holdReceipts' | 'setPicks' | 'setPicksOn' | 'rememberCorrections'>;

/** #802: those operations on a set's Repo, so a step that must stand or fall whole (the review's Confirm) writes them in
 *  its own set; every read goes through the set, and the history lines they earn are handed to `notes` */
export function receiptLinkOpsIn(set: Repo, spaceId: string, notes: ReceiptNote[]): ReceiptLinkOps {
  /** a receipt from a feed remembers the released transactions (#496), the space's own goes */
  const letGo = async (linkId: string, txId: string | undefined): Promise<string[]> => {
    const row = await set.store.get('receiptLink', linkId);
    if (!row) return [];
    const released = txId === undefined ? linkedTxIds(row) : [txId];
    if (txId !== undefined) await detachReceiptFrom(set, spaceId, row, txId);
    else await releaseLink(set, spaceId, row, released);
    return released;
  };
  const release = async (linkId: string, txId?: string) => {
    notes.push({ kind: 'receiptRemove', txIds: await letGo(linkId, txId) });
  };
  const keepPicks = async (linkId: string, txId: string, picks: ReceiptPick[]) => {
    const link = await set.store.get('receiptLink', linkId);
    if (!link || link.deleted === 1) return;
    await set.upsert('receiptLink', spaceId, linkId, { picks: { ...link.picks, [txId]: picks } });
  };
  return {
    acceptMatch: async (link) => {
      await acceptProposal(set, spaceId, link);
      if (link.proposedTxId) notes.push({ kind: 'receiptAdd', txIds: [link.proposedTxId] });
    },
    rejectMatch: (link) => rejectProposal(set, spaceId, link),
    linkReceipt: async (receipt, txId) => {
      await attachReceiptTo(set, spaceId, receipt, txId);
      notes.push({ kind: 'receiptAdd', txIds: [txId] });
    },
    unlinkReceipt: release,
    remove: release,
    swapReceipt: async (currentLinkId, receipt, txId) => {
      if (receiptLinkId(spaceId, receipt.id) === currentLinkId) return; // the attached one again: nothing to swap
      await attachReceiptTo(set, spaceId, receipt, txId);
      await release(currentLinkId, txId);
      notes.push({ kind: 'receiptAdd', txIds: [txId] });
    },
    holdReceipts: async (txId, held, marked) => {
      const keep = new Set(marked.map((receipt) => receiptLinkId(spaceId, receipt.id)));
      for (const receipt of marked) {
        if (held.includes(receiptLinkId(spaceId, receipt.id))) continue;
        await attachReceiptTo(set, spaceId, receipt, txId);
        notes.push({ kind: 'receiptAdd', txIds: [txId] });
      }
      for (const linkId of held) if (!keep.has(linkId)) await release(linkId, txId);
    },
    setPicks: (linkId, txId, picks) => keepPicks(linkId, txId, picks),
    rememberCorrections: (corrections) => rememberCorrections(set, spaceId, corrections),
    setPicksOn: async (txId, sets) => {
      for (const { linkId, picks } of sets) await keepPicks(linkId, txId, picks);
    },
  };
}

/** #725: a line about a receipt names the transaction as the space shows it, its rename included */
async function txName(store: StorageBackend, spaceId: string, txIds: readonly string[]): Promise<string | undefined> {
  const [first] = txIds;
  const raw = first ? await store.get('transaction', first) : undefined;
  if (!first || !raw) return undefined;
  const meta = await store.get('txMeta', txMetaId(spaceId, first));
  const name = txTitle({ merchant: raw.merchant, titleOverride: meta?.titleOverride });
  if (!name) return undefined;
  return txIds.length > 1 ? `${name} +${txIds.length - 1}` : name;
}

/** the history lines a link change earned, written once its set has landed */
export function logReceiptNotes(store: StorageBackend, repo: Repo, spaceId: string, notes: readonly ReceiptNote[]): void {
  for (const note of notes) {
    void txName(store, spaceId, note.txIds)
      .then((name) => logActivity(store, repo, spaceId, note.kind, name))
      .catch(() => undefined);
  }
}

/** an amount (typed or read) is what a scan is recognised by: it is offered to the payment it fits */
async function offerScan(store: StorageBackend, repo: Repo, spaceId: string, receipt: ReceiptRef): Promise<void> {
  const row = await store.get('receipt', receipt.id);
  if (row?.deleted === 0 && row.totalCents !== null && row.totalCents > 0 && row.spaceId !== spaceId) await matchReceiptEverywhere(store, repo, row);
}

/** what a reading writes, for the space it was asked in: an answer fetched later lands there, whatever is on screen */
export function receiptReadingOps(store: StorageBackend, repo: Repo, spaceId: string): Pick<ReceiptOps, 'setRead' | 'removePhoto'> {
  return {
    setRead: async (receipt, read) => {
      // the total is the receipt's own from here on: a photo starts with its transaction's amount as a stand-in;
      // a photo taken on a payment keeps that payment's shop and day, a scan has only what is printed
      const scan = receipt.spaceId !== spaceId;
      // the answers in the same write as their lines: no copy ever holds the one without the other
      await repo.upsert('receipt', receipt.spaceId, receipt.id, {
        items: read.items,
        lineCats: read.lineCats,
        reconciled: checked(read) ? read.reconciled : (null as never),
        ...foundTotal(read),
        ...(read.currency ? { currency: read.currency } : {}),
        ...(scan && read.merchant ? { merchant: read.merchant } : {}),
        ...(scan && read.date ? { date: read.date } : {}),
        ...(read.time ? { time: read.time } : {}),
        ...(read.number ? { number: read.number } : {}),
      });
      if (scan) void completeActivity(store, repo, scanActivityId(receipt.id), read.merchant);
      // the lines are new, so picks made on the old ones point at other lines now — in every space that picked
      const upkeep = repo.upkeep();
      for (const link of await store.allRows('receiptLink')) {
        if (link.deleted === 0 && link.receiptId === receipt.id && link.picks && Object.keys(link.picks).length > 0) {
          await upkeep.upsert('receiptLink', link.spaceId, link.id, { picks: {} });
        }
      }
      await offerScan(store, repo, spaceId, receipt);
    },
    removePhoto: async (receipt) => {
      const row = await store.get('receipt', receipt.id);
      const fileIds = receiptImageIds(row);
      if (fileIds.length === 0) return;
      await repo.batch(async () => {
        await repo.upsert('receipt', receipt.spaceId, receipt.id, { imageId: null as never, ...morePictures(undefined, row?.moreImageIds) });
        await dropReceiptFiles(repo, receipt.spaceId, fileIds);
      });
    },
  };
}

export function useReceiptOps(): ReceiptOps {
  const { store, repo, spaceId } = useData();
  const logOn = (kind: ReceiptNote['kind'], txIds: readonly string[]) => logReceiptNotes(store, repo, spaceId, [{ kind, txIds }]);
  /** a link change, then its lines; one of several writes as one set (a swap's new link and the old one letting go
   *  stand or fall together), a single write as it is */
  const linkChange = async (work: (ops: ReceiptLinkOps) => Promise<void>, several = false): Promise<void> => {
    const notes: ReceiptNote[] = [];
    if (several) await repo.together((set) => work(receiptLinkOpsIn(set, spaceId, notes)));
    else await work(receiptLinkOpsIn(repo, spaceId, notes));
    logReceiptNotes(store, repo, spaceId, notes);
  };
  /** #721: under new names, the old files emptied and removed (out of the server's log), never written over */
  const replaceStored = async (receipt: ReceiptRef, images: readonly string[], quiet = false): Promise<void> => {
    const row = await store.get('receipt', receipt.id);
    if (row?.deleted !== 0 || images.length === 0) return;
    const before = receiptImageIds(row);
    const hash = await pictureHash(images[0]);
    const take = repo.newId();
    await repo.batch(async () => {
      const fields = await writeReceiptPhotos(repo, receipt.spaceId, receipt.id, images, (index) => `image:${take}:${index}`);
      await repo.upsert('receipt', receipt.spaceId, receipt.id, { imageId: fields.imageId, ...morePictures(fields.moreImageIds, row.moreImageIds), ...(hash ? { pictureHash: hash } : {}) });
      await dropReceiptFiles(repo, receipt.spaceId, before);
    });
    if (quiet) return;
    const link = await store.get('receiptLink', receiptLinkId(spaceId, receipt.id));
    logOn('receiptRetake', link?.deleted === 0 ? linkedTxIds(link) : []);
  };
  return {
    ...receiptReadingOps(store, repo, spaceId),
    attachPhoto: async (tx, pictures) => {
      const images = await storedPictures(pictures);
      const hash = await pictureHash(images[0]);
      const twin = await samePicture(store, hash);
      if (twin) return { twinOf: twin };
      const id = repo.newId();
      await repo.upsert('receipt', spaceId, id, {
        source: 'photo',
        date: tx.date,
        totalCents: Math.abs(tx.amountCents),
        // the total it starts with is the payment's, in the payment's currency, until a reading says otherwise
        currency: tx.currency,
        merchant: tx.merchant,
        ...(hash ? { pictureHash: hash } : {}),
        ...(await writeReceiptPhotos(repo, spaceId, id, images)),
      });
      const linkId = await writeReceiptLink(repo, spaceId, { id, spaceId }, tx.id, false);
      void logActivity(store, repo, spaceId, 'receiptAdd', txTitle(tx) || undefined);
      return linkId;
    },
    remove: (linkId, txId) => linkChange((ops) => ops.remove(linkId, txId), true),
    canEdit: (receipt) => repo.canWrite(receipt.spaceId),
    setItems: async (receipt, items) => {
      await repo.upsert('receipt', receipt.spaceId, receipt.id, { items });
    },
    replacePhotos: async (receipt, pictures) => {
      const images = await storedPictures(pictures);
      await replaceStored(receipt, images);
      return images;
    },
    replaceStoredPhotos: (receipt, images, quiet) => replaceStored(receipt, images, quiet),
    mergeInto: async (copy, kept) => {
      const link = await store.get('receiptLink', receiptLinkId(spaceId, copy.id));
      const keptLink = await store.get('receiptLink', receiptLinkId(spaceId, kept.id));
      const keptOn = keptLink?.deleted === 0 ? linkedTxIds(keptLink) : [];
      for (const txId of link?.deleted === 0 ? linkedTxIds(link) : []) {
        if (!keptOn.includes(txId)) await attachReceiptTo(repo, spaceId, kept, txId);
      }
      await removeLinksTo(repo, (row) => row.receiptId === copy.id);
      await repo.batch(async () => {
        await dropReceiptFiles(repo, copy.spaceId, receiptImageIds(copy));
        await repo.remove('receipt', copy.spaceId, copy.id);
      });
      // one line per scan: the copy's own says what became of it
      const line = await store.get('activity', scanActivityId(copy.id));
      if (line?.deleted === 0 && repo.canWrite(line.spaceId)) {
        await repo.upsert('activity', line.spaceId, line.id, { kind: 'receiptRescan', ...(kept.merchant ? { detail: kept.merchant } : {}) });
      }
    },
    setPicks: (linkId, txId, picks) => linkChange((ops) => ops.setPicks(linkId, txId, picks)),
    rememberCorrections: (corrections) => linkChange((ops) => ops.rememberCorrections(corrections), corrections.length > 1),
    setPicksOn: (txId, sets) => linkChange((ops) => ops.setPicksOn(txId, sets), sets.length > 1),
    linkReceipt: (receipt, txId) => measure('receipts.attach', () => linkChange((ops) => ops.linkReceipt(receipt, txId))),
    unlinkReceipt: (linkId, txId) => linkChange((ops) => ops.unlinkReceipt(linkId, txId), true),
    swapReceipt: (currentLinkId, receipt, txId) => linkChange((ops) => ops.swapReceipt(currentLinkId, receipt, txId), true),
    holdReceipts: (txId, held, marked) => linkChange((ops) => ops.holdReceipts(txId, held, marked), true),
    removeReceipt: async (receipt) => {
      const row = await store.get('receipt', receipt.id);
      await deleteReceipt(repo, receipt);
      await removeLinksTo(repo, (link) => link.receiptId === receipt.id);
      // gone from every payment it was on: the line names the shop
      void logActivity(store, repo, spaceId, 'receiptDelete', row?.merchant);
    },
    addOwnPhoto: async (pictures) => {
      const feedId = await ensureScansFeed(store);
      if (!feedId) return null;
      const images = await storedPictures(pictures);
      const hash = await pictureHash(images[0]);
      const twin = await samePicture(store, hash);
      if (twin) return { twinOf: twin };
      const id = repo.newId();
      // made on no payment, it is in the space's currency until a reading names another
      const currency = (await store.get('space', spaceId))?.currency;
      // the amount is not known yet: nothing to match until it is typed or read
      await repo.upsert('receipt', feedId, id, {
        source: 'photo',
        date: localToday(),
        totalCents: null,
        ...(currency ? { currency } : {}),
        ...(hash ? { pictureHash: hash } : {}),
        ...(await writeReceiptPhotos(repo, feedId, id, images)),
      });
      // an identity that never syncs shares with nobody: its first scan is at once every space's to use
      await shareScansLocally(store, repo);
      void logActivityAs(store, repo, spaceId, scanActivityId(id), 'receiptScan');
      return id;
    },
    setOwnFacts: async (receipt, facts) => {
      // a total a person typed is stated
      await repo.upsert('receipt', receipt.spaceId, receipt.id, { ...facts, ...(facts.totalCents === undefined ? {} : { totalSure: null as never }) });
      void completeActivity(store, repo, scanActivityId(receipt.id), facts.merchant);
      await offerScan(store, repo, spaceId, receipt);
    },
    acceptMatch: (link) => linkChange((ops) => ops.acceptMatch(link)),
    rejectMatch: (link) => linkChange((ops) => ops.rejectMatch(link)),
  };
}
