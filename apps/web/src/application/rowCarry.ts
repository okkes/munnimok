import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import { writeTxTransform } from '@/db/joined';
import type { SpaceTx, TxTransformFields } from '@/db/joined';
import type { ReceiptLinkRow, StoredCarry, TransactionRow, TxMetaRow, TxSplit } from '@/db/types';
import { opinionBeforeFill } from '@/domain/autoFill';
import { UNCATEGORIZED_ID } from '@/domain/categories';
import { isMintedLeg, isOwnMint, mintId, partMirrorSourceId, txMetaId } from '@/domain/feedIds';
import { attachedFields, linkedTxIds } from '@/domain/receiptLink';
import { carriedLinks } from '@/domain/reimbursement';
import { scaleCatsTo } from '@/domain/txSlices';
import { legRates, mintMirrorForExistingLink, removeMirrorForDeletedSource } from './mirrorMint';

// the one routine that moves what a person did on a row to the row that takes its place (a booking, the bank's row, a
// merge's twin) and puts it back: carry returns what it moved, and can keep that on the row it moved it to

const STORY_KEYS = [
  'catId', 'cats', 'splits', 'notes', 'titleOverride', 'eventId', 'splitRef', 'recurringId', 'linkedAccountId', 'reimbursements', 'autoFill', 'transferPeerId',
] as const;
type StoryKey = (typeof STORY_KEYS)[number];

/** the opinions a space holds on a row: a feed row's overlay, or the space's own row itself */
export type Story = Pick<TxMetaRow, StoryKey>;
/** a story with the review flag it stood under */
export type StoryState = Partial<Story> & { needsReview?: 0 | 1 };
type StoryField = StoryKey | 'needsReview';

function rescaledParts(parts: readonly TxSplit[], targetAbs: number): TxSplit[] {
  const sizes = scaleCatsTo(
    parts.map((part) => ({ catId: part.catId, amountCents: Math.abs(part.amountCents) })),
    targetAbs,
  );
  if (!sizes) return [...parts];
  return parts.map((part, i) => ({
    ...part,
    amountCents: sizes[i].amountCents,
    ...(part.cats?.length ? { cats: scaleCatsTo(part.cats, sizes[i].amountCents) } : {}),
  }));
}

type AmountBoundFields = Pick<TxTransformFields, 'cats' | 'splits' | 'reimbursements'>;

/** category split, parts and links are resized onto the other row's amount when it differs (S3776) */
function amountBoundFields(meta: Partial<Story>, same: boolean, targetAbs: number): AmountBoundFields {
  const fields: AmountBoundFields = {};
  if (meta.cats?.length) {
    const cats = same ? meta.cats : scaleCatsTo(meta.cats, targetAbs);
    if (cats?.length) fields.cats = cats;
  }
  if (meta.splits?.length) fields.splits = same ? meta.splits : rescaledParts(meta.splits, targetAbs);
  if (meta.reimbursements?.length) fields.reimbursements = same ? meta.reimbursements : carriedLinks(meta.reimbursements, targetAbs);
  return fields;
}

// a part still naming the old row's own minted leg would read as a picked row: the new row's leg would never be minted
const withoutOwnLegs = (parts: readonly TxSplit[], rowId: string): TxSplit[] =>
  parts.map((part) =>
    part.id && isOwnMint(part.transferPeerId, partMirrorSourceId(rowId, part.id), part.linkedAccountId) ? { ...part, transferPeerId: undefined } : part,
  );

/** the review flag stays the receiving row's own */
function carriedFields(meta: Partial<Story>, from: TransactionRow, to: TransactionRow): TxTransformFields {
  const bound = amountBoundFields(meta, from.amountCents === to.amountCents, Math.abs(to.amountCents));
  const { cats, reimbursements } = bound;
  const splits = bound.splits && withoutOwnLegs(bound.splits, from.id);
  const fields: TxTransformFields = {};
  if (meta.catId && meta.catId !== UNCATEGORIZED_ID) fields.catId = meta.catId;
  if (cats) fields.cats = cats;
  if (splits) fields.splits = splits;
  if (meta.notes) fields.notes = meta.notes;
  if (meta.titleOverride) fields.titleOverride = meta.titleOverride;
  if (meta.eventId) fields.eventId = meta.eventId;
  if (meta.splitRef) fields.splitRef = meta.splitRef;
  if (meta.recurringId) fields.recurringId = meta.recurringId;
  if (meta.linkedAccountId) fields.linkedAccountId = meta.linkedAccountId;
  if (reimbursements) fields.reimbursements = reimbursements;
  // what munni filled on the old row is still munni's on the new one: a better answer may replace it there too
  if (meta.autoFill) fields.autoFill = meta.autoFill;
  return fields;
}

const feedOf = (spaceId: string, row: TransactionRow): string | undefined => (row.spaceId === spaceId ? undefined : row.spaceId);

export type HeldRow = TxMetaRow | TransactionRow;

/** what a space holds on a row: the row itself when it is the space's own, else its overlay */
export async function storyIn(store: StorageBackend, spaceId: string, row: TransactionRow): Promise<HeldRow | undefined> {
  if (row.spaceId === spaceId) return row;
  const meta = await store.get('txMeta', txMetaId(spaceId, row.id));
  return meta?.deleted === 0 ? meta : undefined;
}

// a space's own row handed in is a snapshot from before the writes that followed
async function storyNow(store: StorageBackend, spaceId: string, row: TransactionRow): Promise<HeldRow | undefined> {
  const fresh = await store.get('transaction', row.id);
  return fresh ? storyIn(store, spaceId, fresh) : undefined;
}

const target = (spaceId: string, row: TransactionRow, needsReview: 0 | 1) => ({
  id: row.id,
  spaceId,
  feedSpaceId: feedOf(spaceId, row),
  needsReview,
  amountCents: row.amountCents,
  date: row.date,
});

const mirrorSourceOf = (row: TransactionRow) => ({
  id: row.id,
  accountId: row.accountId,
  amountCents: row.amountCents,
  date: row.date,
  time: row.time,
  currency: row.currency,
  merchant: row.merchant,
});

const partSourceOf = (row: TransactionRow, part: TxSplit & { id: string }) => ({
  ...mirrorSourceOf(row),
  id: partMirrorSourceId(row.id, part.id),
  amountCents: (row.amountCents < 0 ? -1 : 1) * Math.abs(part.amountCents),
});

const linkedParts = (parts: readonly TxSplit[] | undefined): (TxSplit & { id: string; linkedAccountId: string })[] =>
  (parts ?? []).filter((part): part is TxSplit & { id: string; linkedAccountId: string } => !!part.id && !!part.linkedAccountId);

// a leg left standing counts on its hand-kept account: a removal that fails stops the caller, so a set takes it all back
async function retirePartLegs(store: StorageBackend, repo: Repo, raw: TransactionRow, parts: readonly TxSplit[] | undefined): Promise<void> {
  for (const part of linkedParts(parts)) {
    await removeMirrorForDeletedSource(store, repo, partSourceOf(raw, part), part.linkedAccountId);
  }
}

/** the counter legs munni minted for a row and its parts go; call while the row's story is still readable */
export async function retireLegs(store: StorageBackend, repo: Repo, raw: TransactionRow, story: Partial<Story>): Promise<void> {
  if (story.linkedAccountId) await removeMirrorForDeletedSource(store, repo, mirrorSourceOf(raw), story.linkedAccountId);
  await retirePartLegs(store, repo, raw, story.splits);
}

/** a leg the put-back story names but no longer has is minted again; one that stands is left alone */
async function restoreLegs(store: StorageBackend, repo: Repo, spaceId: string, raw: TransactionRow, story: StoryState): Promise<void> {
  const held = await storyNow(store, spaceId, raw);
  if (!held) return;
  const rates = await legRates(store);
  if (story.linkedAccountId && held.linkedAccountId === story.linkedAccountId) {
    await mintMirrorForExistingLink(store, repo, { ...mirrorSourceOf(raw), spaceId, rates }, held.linkedAccountId, held.transferPeerId ?? undefined).catch(() => null);
  }
  const named = new Set(linkedParts(story.splits).map((part) => part.id));
  for (const part of linkedParts(held.splits).filter((one) => named.has(one.id))) {
    await mintMirrorForExistingLink(store, repo, { ...partSourceOf(raw, part), spaceId, rates }, part.linkedAccountId, part.transferPeerId).catch(() => null);
  }
}

async function repointEntriesBetween(store: StorageBackend, repo: Repo, spaceId: string, ids: readonly string[] | null, fromId: string, toId: string): Promise<string[]> {
  const moved: string[] = [];
  const rows = ids ? await Promise.all(ids.map((id) => store.get('transaction', id))) : await store.bySpace('transaction', spaceId);
  for (const row of rows) {
    if (row?.deleted !== 0 || row.bankTxId !== fromId) continue;
    await repo.upsert('transaction', spaceId, row.id, { bankTxId: toId });
    moved.push(row.id);
  }
  return moved;
}

/** the space's entries linked to `fromId` follow it to `toId` */
export const repointEntries = (store: StorageBackend, repo: Repo, spaceId: string, fromId: string, toId: string): Promise<string[]> =>
  repointEntriesBetween(store, repo, spaceId, null, fromId, toId);

export interface MovedReceiptLink {
  id: string;
  first: boolean;
  also: boolean;
  asked: boolean;
  /** the receipt was on both rows: taken back, it stays on the one it moved to as well */
  both?: boolean;
}

/** `only`: what was planned to move, or what a move did, on its way back */
async function moveReceiptLink(repo: Repo, spaceId: string, link: ReceiptLinkRow, fromId: string, toId: string, only?: MovedReceiptLink): Promise<MovedReceiptLink | null> {
  const named = linkReference(link, fromId, toId);
  const attached = !!named && (named.first || named.also) && (!only || only.first || only.also);
  const asked = !!named?.asked && only?.asked !== false;
  if (!named || (!attached && !asked)) return null;
  const held = linkedTxIds(link);
  // on its way back to a row it left while it was on both: it stays here too, and that row leads again where it led
  const returns = only?.both === true && !held.includes(toId);
  const back = only?.first ? [toId, ...held] : [...held, toId];
  const next = returns ? back : held.map((id) => (id === fromId ? toId : id));
  await repo.upsert('receiptLink', spaceId, link.id, {
    ...(attached ? attachedFields(link, [...new Set(next)]) : {}),
    ...(asked ? { proposedTxId: toId } : {}),
  });
  return attached ? { ...named, asked } : { id: link.id, first: false, also: false, asked };
}

/** the space's receipts on `fromId` (attached, shared or only asked about) move to `toId` */
export async function repointReceiptLinks(store: StorageBackend, repo: Repo, spaceId: string, fromId: string, toId: string): Promise<MovedReceiptLink[]> {
  const moved: MovedReceiptLink[] = [];
  for (const link of await store.bySpace('receiptLink', spaceId)) {
    if (link.deleted !== 0) continue;
    const done = await moveReceiptLink(repo, spaceId, link, fromId, toId);
    if (done) moved.push(done);
  }
  return moved;
}

export interface MovedRow {
  id: string;
  /** the feed the row comes from; absent for the space's own row */
  feedSpaceId?: string;
  peer: boolean;
  refunds: boolean;
}

/** what a carry pointed from the old row at the new one */
export interface MovedReferences {
  rows: MovedRow[];
  receiptLinks: MovedReceiptLink[];
  entries: string[];
}

const names = (row: Pick<TxMetaRow, 'reimbursements' | 'transferPeerId'>, txId: string): boolean =>
  row.transferPeerId === txId || !!row.reimbursements?.some((link) => link.txId === txId);

async function heldNow(store: StorageBackend, spaceId: string, ref: { id: string; feedSpaceId?: string }): Promise<HeldRow | undefined> {
  const now = ref.feedSpaceId ? await store.get('txMeta', txMetaId(spaceId, ref.id)) : await store.get('transaction', ref.id);
  return now?.deleted === 0 ? now : undefined;
}

/** the pair and refund links one row holds on `fromId` go to `toId`; `only` limits it to what was planned or moved */
async function repointRow(store: StorageBackend, repo: Repo, spaceId: string, ref: { id: string; feedSpaceId?: string }, fromId: string, toId: string, only?: MovedRow): Promise<MovedRow | null> {
  // the view is a snapshot: a pass moving several rows has written since, so what moves is what the row holds now
  const row = await heldNow(store, spaceId, ref);
  if (!row) return null;
  const links = row.reimbursements ?? [];
  const refunds = links.some((link) => link.txId === fromId) && only?.refunds !== false;
  const peer = row.transferPeerId === fromId && only?.peer !== false;
  if (!refunds && !peer) return null;
  await writeTxTransform(repo, { id: ref.id, spaceId, feedSpaceId: ref.feedSpaceId, needsReview: row.needsReview }, {
    ...(refunds ? { reimbursements: links.map((link) => (link.txId === fromId ? { ...link, txId: toId } : link)) } : {}),
    ...(peer ? { transferPeerId: toId } : {}),
  });
  return { id: ref.id, ...(ref.feedSpaceId ? { feedSpaceId: ref.feedSpaceId } : {}), peer, refunds };
}

function rowReference(row: Pick<TxMetaRow, 'reimbursements' | 'transferPeerId'>, ref: { id: string; feedSpaceId?: string }, fromId: string): MovedRow | null {
  const refunds = !!row.reimbursements?.some((link) => link.txId === fromId);
  const peer = row.transferPeerId === fromId;
  return refunds || peer ? { id: ref.id, ...(ref.feedSpaceId ? { feedSpaceId: ref.feedSpaceId } : {}), peer, refunds } : null;
}

function linkReference(link: ReceiptLinkRow, fromId: string, toId: string): MovedReceiptLink | null {
  const held = linkedTxIds(link);
  const first = held[0] === fromId;
  const also = !first && held.includes(fromId);
  const asked = link.proposedTxId === fromId;
  const both = (first || also) && held.includes(toId);
  return first || also || asked ? { id: link.id, first, also, asked, ...(both ? { both } : {}) } : null;
}

/** what names `fromId` in the space, read before anything moves so a carry can keep it with what it wrote */
async function planReferences(store: StorageBackend, spaceId: string, viewed: readonly SpaceTx[], fromId: string, toId: string): Promise<MovedReferences> {
  const rows: MovedRow[] = [];
  for (const seen of viewed) {
    // the old row's own minted leg is retired, never re-pointed
    if (seen.id === fromId || (seen.transferPeerId === fromId && isMintedLeg(seen)) || seen.deleted !== 0 || !names(seen, fromId)) continue;
    // the view is a snapshot: a pass moving several rows has written since, so what moves is what the row holds now
    const row = await heldNow(store, spaceId, seen);
    const ref = row && rowReference(row, seen, fromId);
    if (ref) rows.push(ref);
  }
  const live = <T extends { deleted: 0 | 1 }>(list: readonly T[]) => list.filter((one) => one.deleted === 0);
  const receiptLinks = live(await store.bySpace('receiptLink', spaceId))
    .map((link) => linkReference(link, fromId, toId))
    .filter((ref): ref is MovedReceiptLink => !!ref);
  const entries = live(await store.bySpace('transaction', spaceId))
    .filter((row) => row.bankTxId === fromId)
    .map((row) => row.id);
  return { rows, receiptLinks, entries };
}

/** what `moved` names on `oldId` goes to `newId`: forward for a carry, back for an uncarry */
async function follow(store: StorageBackend, repo: Repo, spaceId: string, moved: MovedReferences, oldId: string, newId: string): Promise<void> {
  for (const ref of moved.rows) await repointRow(store, repo, spaceId, ref, oldId, newId, ref);
  for (const ref of moved.receiptLinks) {
    const link = await store.get('receiptLink', ref.id);
    if (link?.deleted === 0) await moveReceiptLink(repo, spaceId, link, oldId, newId, ref);
  }
  await repointEntriesBetween(store, repo, spaceId, moved.entries, oldId, newId);
}

/** what one carry moved: enough to put it all back */
export interface CarryRecord {
  spaceId: string;
  fromId: string;
  toId: string;
  /** what the space held on `from`; absent when unknown, and then the story goes back as `to` holds it */
  story?: StoryState;
  /** what `to` held before */
  before: StoryState;
  /** the fields carry wrote onto `to`: only these go back */
  wrote: readonly StoryField[];
  /** the written fields as carry left them */
  after?: string;
  /** absent when unknown: the references then stay where they are */
  moved?: MovedReferences;
}

export interface CarryOptions {
  /** the review flag `to` ends with; absent, it keeps its own */
  needsReview?: 0 | 1;
  /** what moves, where a feature moves less than the space holds on `from` */
  story?: StoryState;
  /** what a person set on `to` stays: only the rest of the story moves (what munni filled there by itself gives way) */
  keepHeld?: boolean;
  /** the record goes onto `to` in the same write as the story: the mark that this space's carry is done */
  record?: boolean;
}

const present = (value: unknown): boolean => value !== undefined && value !== null;

function snapshot(source: StoryState | TransactionRow | undefined, keys: readonly StoryField[]): StoryState {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (present(source?.[key])) out[key] = source![key];
  return out as StoryState;
}

// a part's own minted leg is named only once the row is written: left out, a print taken before the write reads the same
const printOf = (source: StoryState | TransactionRow | undefined, keys: readonly StoryField[], rowId: string): string =>
  JSON.stringify(
    keys.map((key) => {
      const value = source?.[key] ?? null;
      return key === 'splits' && Array.isArray(value) ? withoutOwnLegs(value as TxSplit[], rowId) : value;
    }),
  );

const FILLABLE: ReadonlySet<StoryKey> = new Set(['catId', 'cats', 'linkedAccountId', 'recurringId', 'eventId']);
/** keys that only make sense together: one held keeps the others out too */
const UNITS: readonly (readonly StoryKey[])[] = [['catId', 'cats', 'splits'], ['linkedAccountId', 'transferPeerId']];

/** the keys of a story a person set: what munni filled by itself while it still stands, a row's own minted leg and the
 *  fill's mark are not theirs */
export function personsKeys(held: StoryState | HeldRow | undefined, rowId: string): Set<StoryKey> {
  const keys = new Set<StoryKey>();
  if (!held) return keys;
  const own = opinionBeforeFill(held) as Record<string, unknown>;
  for (const key of STORY_KEYS) {
    const value = held[key];
    const empty = !present(value) || (Array.isArray(value) && value.length === 0) || (key === 'catId' && value === UNCATEGORIZED_ID);
    const munnis = (FILLABLE.has(key) && !present(own[key])) || key === 'autoFill' || (key === 'transferPeerId' && isOwnMint(held.transferPeerId, rowId, held.linkedAccountId));
    if (!empty && !munnis) keys.add(key);
  }
  for (const unit of UNITS) if (unit.some((key) => keys.has(key))) for (const key of unit) keys.add(key);
  return keys;
}

const withoutKeys = (fields: TxTransformFields, keys: ReadonlySet<string>): TxTransformFields =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => !keys.has(key))) as TxTransformFields;

/** a stored record as the carry wrote it */
export const storedCarry = ({ story, before, wrote, after, moved }: CarryRecord): StoredCarry => ({
  ...(story ? { story } : {}),
  before,
  wrote: [...wrote],
  ...(after ? { after } : {}),
  ...(moved ? { moved } : {}),
});

/** the record a space keeps on the replacing row, read back */
export const carryRecordOf = (spaceId: string, fromId: string, toId: string, stored: StoredCarry): CarryRecord => ({
  spaceId,
  fromId,
  toId,
  ...(stored.story ? { story: stored.story as StoryState } : {}),
  before: stored.before as StoryState,
  wrote: stored.wrote as StoryField[],
  ...(stored.after ? { after: stored.after } : {}),
  ...(stored.moved ? { moved: stored.moved } : {}),
});

/** the story as the fields of the row that takes it over; its own minted counter leg never rides along */
function fieldsFor(story: StoryState, from: TransactionRow, to: TransactionRow, viewed: readonly SpaceTx[]): TxTransformFields {
  // a real other leg (never the row's own minted one) pairs with its successor
  const picked = isOwnMint(story.transferPeerId, from.id, story.linkedAccountId) ? undefined : story.transferPeerId;
  const back = viewed.find((row) => row.transferPeerId === from.id && row.deleted === 0);
  const peerId = picked ?? (back && !isMintedLeg(back) ? back.id : undefined);
  return { ...carriedFields(story, from, to), ...(peerId ? { transferPeerId: peerId } : {}) };
}

/** the old row lets its story go: an overlay is retired, the space's own row keeps it but not its counterparty */
async function letGo(store: StorageBackend, repo: Repo, spaceId: string, from: TransactionRow, story: StoryState): Promise<void> {
  const feed = !!feedOf(spaceId, from);
  // one payment moves the other account once: the row that stays drops its counterparty, its leg goes with it
  if (!feed && story.linkedAccountId) await writeTxTransform(repo, target(spaceId, from, from.needsReview), { linkedAccountId: null as never });
  else if (story.linkedAccountId) await retireLegs(store, repo, from, { linkedAccountId: story.linkedAccountId });
  await retirePartLegs(store, repo, from, story.splits);
  if (feed) await repo.remove('txMeta', spaceId, txMetaId(spaceId, from.id));
}

/** a pair whose other leg was replaced too pairs with that leg's successor */
async function peerFollowed<S extends StoryState>(store: StorageBackend, story: S | undefined): Promise<S | undefined> {
  const peer = story?.transferPeerId ? await store.get('transaction', story.transferPeerId) : undefined;
  return peer?.replacedBy ? { ...story!, transferPeerId: peer.replacedBy } : story;
}

const verdictOf = (spaceId: string, row: TransactionRow, held: StoryState | undefined): 0 | 1 =>
  held?.needsReview ?? (feedOf(spaceId, row) ? 1 : row.needsReview);

export async function carry(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  { from, to }: { from: TransactionRow; to: TransactionRow },
  viewed: readonly SpaceTx[],
  options: CarryOptions = {},
): Promise<CarryRecord> {
  const story = await peerFollowed(store, options.story ?? (await storyIn(store, spaceId, from)));
  const held = await storyIn(store, spaceId, to);
  const verdict = verdictOf(spaceId, to, held);
  const needsReview = options.needsReview ?? verdict;
  const offered = story ? fieldsFor(story, from, to, viewed) : {};
  const fields = options.keepHeld ? withoutKeys(offered, personsKeys(held, to.id)) : offered;
  const write: TxTransformFields = Object.keys(fields).length > 0 || needsReview !== verdict ? { ...fields, needsReview } : {};
  const wrote = Object.keys(write) as StoryField[];
  const record: CarryRecord = {
    spaceId,
    fromId: from.id,
    toId: to.id,
    ...(story ? { story: snapshot(story, [...STORY_KEYS, 'needsReview']) } : {}),
    before: snapshot(held, [...STORY_KEYS, 'needsReview']),
    wrote,
    after: printOf(write, wrote, to.id),
    moved: await planReferences(store, spaceId, viewed, from.id, to.id),
  };
  const marked: TxTransformFields = options.record ? { ...write, carriedFrom: from.id, carryBefore: storedCarry(record) } : write;
  if (Object.keys(marked).length > 0) await writeTxTransform(repo, target(spaceId, to, needsReview), marked);
  await follow(store, repo, spaceId, record.moved!, from.id, to.id);
  if (story) await letGo(store, repo, spaceId, from, story);
  return record;
}

/** the story `to` holds now, sized back to `from` */
function handedBack(now: StoryState | undefined, holder: TransactionRow, origin: TransactionRow, keys: readonly StoryField[]): StoryState {
  if (!now) return {};
  const kept = snapshot(now, keys);
  const fields: StoryState = carriedFields(kept, holder, origin);
  if (kept.transferPeerId && !isOwnMint(kept.transferPeerId, holder.id, kept.linkedAccountId)) fields.transferPeerId = kept.transferPeerId;
  return fields;
}

async function putBack(store: StorageBackend, repo: Repo, record: CarryRecord, to: TransactionRow, now: StoryState | undefined, clearRecord: boolean): Promise<void> {
  const { spaceId, before, wrote } = record;
  const fields: Record<string, unknown> = clearRecord ? { carriedFrom: null, carryBefore: null } : {};
  for (const key of wrote) if (key !== 'needsReview') fields[key] = before[key] ?? null;
  const needsReview = before.needsReview ?? (feedOf(spaceId, to) ? 1 : to.needsReview);
  if (wrote.includes('needsReview')) fields.needsReview = needsReview;
  // a write that clears the parts leaves their legs to the row: the parts carry brought take theirs along here
  if (wrote.includes('splits') && !before.splits?.length) await retirePartLegs(store, repo, to, now?.splits);
  if (Object.keys(fields).length > 0) await writeTxTransform(repo, target(spaceId, to, needsReview), fields as TxTransformFields);
  await restoreLegs(store, repo, spaceId, to, snapshot(before, wrote));
}

/** a linked part that lost its leg's name gets its own again, so the leg minted for it is found */
const withOwnLegs = (parts: readonly TxSplit[], rowId: string): TxSplit[] =>
  parts.map((part) =>
    part.id && part.linkedAccountId && !part.transferPeerId
      ? { ...part, transferPeerId: mintId(partMirrorSourceId(rowId, part.id), part.linkedAccountId) }
      : part,
  );

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

interface Restored {
  back: StoryState;
  /** the review flag `from` held, when known */
  needsReview?: 0 | 1;
  /** `from` held a story the carry retired */
  revive: boolean;
}

async function restore(store: StorageBackend, repo: Repo, spaceId: string, from: TransactionRow, { back, needsReview, revive }: Restored): Promise<void> {
  const held = await storyNow(store, spaceId, from);
  const fields: Record<string, unknown> = {};
  for (const key of STORY_KEYS) {
    const want = key === 'splits' && back.splits ? withOwnLegs(back.splits, from.id) : back[key];
    if (present(want) && (!held || !sameValue(held[key], want))) fields[key] = want;
  }
  if (needsReview !== undefined && held?.needsReview !== needsReview) fields.needsReview = needsReview;
  // a retired overlay comes back with its review flag even when nothing else differs
  const retired = revive && !held && !!feedOf(spaceId, from);
  if (Object.keys(fields).length > 0 || retired) {
    await writeTxTransform(repo, target(spaceId, from, needsReview ?? verdictOf(spaceId, from, held)), fields as TxTransformFields);
  }
  await restoreLegs(store, repo, spaceId, from, back);
}

/** puts back what a carry moved: `to` as it was, the references on `from`, and the story on `from` — as it was while
 *  `to` still holds what the carry left there, else as `to` holds it now, so later work follows the row back */
export async function uncarry(store: StorageBackend, repo: Repo, record: CarryRecord, { clearRecord = false }: { clearRecord?: boolean } = {}): Promise<void> {
  const from = await store.get('transaction', record.fromId);
  const to = await store.get('transaction', record.toId);
  if (!from || !to) return;
  const now = await storyIn(store, record.spaceId, to);
  const untouched = !!record.story && record.after === printOf(now, record.wrote, record.toId);
  const back = untouched ? record.story! : handedBack(now, to, from, record.wrote);
  await putBack(store, repo, record, to, now, clearRecord);
  if (record.moved) await follow(store, repo, record.spaceId, record.moved, record.toId, record.fromId);
  await restore(store, repo, record.spaceId, from, { back, needsReview: record.story?.needsReview, revive: !!record.story });
}
