import type { StorageBackend } from '@/db/backend';
import { visibleAccounts } from '@/db/joined';
import type { SpaceAccount, SpaceTx } from '@/db/joined';
import type { EventFileRow, ReceiptItem, ReceiptLinkRow, ReceiptRow, TxSplit } from '@/db/types';
import { buildCatalog, isOtherSub, visibleCategoryRows } from '@/domain/catalog';
import type { Catalog } from '@/domain/catalog';
import type { CatalogDoc } from '@/domain/catalogDoc';
import { REIMBURSED_ID } from '@/domain/categories';
import { knownTotal, receiptCurrency } from '@/domain/storeReceipts';
import { isPictureData, maskedCard } from '@/domain/eventCard';
import type { CardCategory, CardPart, CardReceipt, CardReceiptItem, CardReimbursement, EventTxCard } from '@/domain/eventCard';
import type { CardPicture, Unit } from '@/domain/eventClaims';
import { eventFileId } from '@/domain/eventIds';
import { creditRemainingCents, currencyIndex, givenCents, linkCreditCents, linkExpenseCents, openCentsOf, partNetCents, reimbursedCentsOf } from '@/domain/reimbursement';
import { partyName } from '@/features/connectors/logos';
import { CATALOG_BASELINE } from '@/generated/catalogBaseline';
import { cleanBankText, humanizeBankKeys } from '@/lib/text';
import { cursorKey } from '@/sync/drain';

// the receipt readers beside the screens' hooks load the app's data module with them; the pass reads the rows itself
const linksTo = (link: ReceiptLinkRow, txId: string): boolean => !!link.txId && (link.txId === txId || (link.alsoTxIds ?? []).includes(txId));
const imageIds = (receipt: ReceiptRow): string[] => [receipt.imageId, ...(receipt.moreImageIds ?? [])].filter((id): id is string => !!id);

// the card is written into the event's scope, which members of the other spaces read whole: it holds names, text and
// amounts only — never an id of a row of this space, never an account number

/** what one space's cards are made of, read once per pass */
export interface CardSource {
  spaceId: string;
  txs: readonly SpaceTx[];
  accounts: ReadonlyMap<string, SpaceAccount>;
  catalog: Catalog;
  links: ReceiptLinkRow[];
  /** where a receipt names no currency and is on no payment (see `receiptCurrency`) */
  spaceCurrency: string | undefined;
}

export async function cardSource(store: StorageBackend, spaceId: string, txs: readonly SpaceTx[]): Promise<CardSource> {
  const [accounts, spaces, categories, doc, links] = await Promise.all([
    visibleAccounts(store, spaceId),
    store.allRows('space'),
    store.allRows('category'),
    store.metaGet('catalog'),
    store.bySpace('receiptLink', spaceId),
  ]);
  const visible = visibleCategoryRows(spaces, categories, spaceId);
  return {
    spaceId,
    txs,
    accounts: new Map(accounts.map((account) => [account.id, account])),
    catalog: buildCatalog(visible.rows, visible.sharedScope, visible.hiddenMains, (doc?.value as CatalogDoc | undefined) ?? CATALOG_BASELINE),
    links: links.filter((link) => link.deleted === 0),
    spaceCurrency: spaces.find((space) => space.id === spaceId && space.deleted === 0)?.currency,
  };
}

export interface BuiltCard {
  card: EventTxCard;
  pictures: CardPicture[];
  /** the newest stamp of what it was made of */
  stamp?: string;
}

/** a category as a reader of any space shows it: a built-in by its key, one of the space's own by its name */
function cardCategory(catalog: Catalog, catId: string | undefined): CardCategory {
  const own = catalog.byId(catId);
  const parent = own.parentId ? catalog.byId(own.parentId) : undefined;
  // a main's catch-all reads as the main, as on the payment's own page
  const cat = isOtherSub(own) && parent ? parent : own;
  const color = cat.color ?? parent?.color;
  const named: CardCategory = cat.name ? { name: cat.name } : { nameKey: cat.nameKey ?? cat.id };
  return { ...named, icon: cat.icon, ...(color ? { color } : {}) };
}

const isLoan = (account: SpaceAccount | undefined): boolean => account?.type === 'loan' || account?.type === 'mortgage';

/** the stamps that say when what the card was made of last changed */
class Stamps {
  newest: string | undefined;
  add(row: { fieldVersions?: Record<string, string> } | undefined): void {
    for (const stamp of Object.values(row?.fieldVersions ?? {})) if (!this.newest || stamp > this.newest) this.newest = stamp;
  }
}

const pickable = (tx: SpaceTx): { part: TxSplit; index: number }[] =>
  (tx.splits ?? []).map((part, index) => ({ part, index })).filter((entry) => entry.part.catId !== REIMBURSED_ID);

function partsOf(source: CardSource, tx: SpaceTx, unit: Unit, eventId: string): CardPart[] | undefined {
  const parts = pickable(tx);
  if (parts.length < 2) return undefined;
  return parts.map(({ part, index }) => ({
    absCents: partNetCents(part),
    category: cardCategory(source.catalog, part.catId),
    ...(part.label?.trim() ? { note: part.label.trim() } : {}),
    // the card says what the space holds once it is written: the unit it is written for is in the event
    inEvent: index === unit.partIndex || (part.eventId ?? tx.eventId) === eventId,
  }));
}

/** one line per payment on the other side, its amounts summed: positive came back here, negative went from here */
class Lines {
  readonly byTx = new Map<string, { other: SpaceTx; cents: number }>();
  constructor(private readonly stamps: Stamps) {}
  /** a link whose amounts are still to confirm (null) is no line: the card states no figure nobody gave */
  add(other: SpaceTx | undefined, cents: number | null): void {
    if (!other || cents === null) return;
    this.stamps.add(other);
    this.byTx.set(other.id, { other, cents: (this.byTx.get(other.id)?.cents ?? 0) + cents });
  }
}

/** an expense: the payments that paid it (or this part of it) back */
function paidBack(source: CardSource, tx: SpaceTx, part: TxSplit | undefined, lines: Lines): boolean {
  const byId = new Map(source.txs.map((row) => [row.id, row]));
  for (const link of tx.reimbursements ?? []) {
    if (part && link.partId !== part.id) continue;
    const credit = byId.get(link.txId);
    lines.add(credit, linkExpenseCents(link, { expenseCurrency: tx.currency, creditCurrency: link.creditCurrency ?? credit?.currency }));
  }
  const currencyOf = currencyIndex(source.txs);
  return reimbursedCentsOf(tx, currencyOf) > 0 && openCentsOf(tx, currencyOf) === 0;
}

/** money that came in: the expenses it (or this part of it) paid back */
function payingBack(source: CardSource, tx: SpaceTx, part: TxSplit | undefined, lines: Lines): boolean {
  for (const expense of source.txs) {
    for (const link of expense.reimbursements ?? []) {
      if (link.txId !== tx.id || (part && link.creditPartId !== part.id)) continue;
      const gave = linkCreditCents(link, { expenseCurrency: expense.currency, creditCurrency: tx.currency });
      lines.add(expense, gave === null ? null : -gave);
    }
  }
  const given = givenCents(source.txs, tx.id);
  return given > 0 && creditRemainingCents(tx, given) === 0;
}

/** the reimbursements block, as the payment's own page has it */
function reimbursementsOf(source: CardSource, tx: SpaceTx, part: TxSplit | undefined, stamps: Stamps): CardReimbursement[] | undefined {
  const lines = new Lines(stamps);
  const settled = tx.amountCents < 0 ? paidBack(source, tx, part, lines) : payingBack(source, tx, part, lines);
  if (lines.byTx.size === 0) return undefined;
  return [...lines.byTx.values()]
    // every line is in this payment's own money: the side of each link that belongs to it
    .map(({ other, cents }) => ({ label: cleanBankText(other.merchant), cents, currency: tx.currency, date: other.date, ...(settled ? { settled } : {}) }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.label.localeCompare(b.label) || a.cents - b.cents);
}

interface Pictures {
  /** the event's picture rows read so far: one read here joins them */
  files: Map<string, EventFileRow>;
  /** pictures the stored card names: there already, so neither their row nor their source is read */
  named: ReadonlySet<string>;
  claimId: string;
}

async function fileRow(store: StorageBackend, files: Map<string, EventFileRow>, fileId: string): Promise<EventFileRow | undefined> {
  if (!files.has(fileId)) {
    const row = await store.get('eventFile', fileId);
    if (row) files.set(fileId, row);
  }
  return files.get(fileId);
}

/** a receipt's pictures that are, or can be, in the event: one already copied is never read from its source again */
async function picturesOf(store: StorageBackend, receipt: ReceiptRow, pictures: Pictures, out: CardPicture[]): Promise<string[]> {
  const fileIds: string[] = [];
  for (const sourceId of imageIds(receipt)) {
    const fileId = eventFileId(pictures.claimId, sourceId);
    const there = pictures.named.has(fileId) || (await fileRow(store, pictures.files, fileId))?.deleted === 0;
    if (!there) {
      const file = await store.get('receiptFile', sourceId);
      if (file?.deleted !== 0 || !isPictureData(file.dataUrl)) continue;
    }
    fileIds.push(fileId);
    out.push({ fileId, sourceId });
  }
  return fileIds;
}

// #797: a figure not known stays out of the card (never a 0), and one worked out keeps its mark
const cardItem = (item: ReceiptItem): CardReceiptItem => ({
  name: item.name,
  ...(item.qty === undefined ? {} : { qty: item.qty }),
  ...(item.unit ? { unit: item.unit } : {}),
  ...(item.totalCents === null ? {} : { cents: item.totalCents, ...(item.sure ? { sure: item.sure } : {}) }),
});

function cardTotal(receipt: ReceiptRow): Pick<CardReceipt, 'totalCents' | 'totalSure'> {
  const cents = knownTotal(receipt);
  return cents === null ? {} : { totalCents: cents, ...(receipt.totalSure ? { totalSure: receipt.totalSure } : {}) };
}

async function receiptsOf(store: StorageBackend, source: CardSource, tx: SpaceTx, pictures: Pictures, stamps: Stamps, out: CardPicture[]): Promise<CardReceipt[] | undefined> {
  const links = source.links.filter((link) => linksTo(link, tx.id));
  if (links.length === 0) return undefined;
  const rows = (await store.getMany('receipt', [...new Set(links.map((link) => link.receiptId))])).filter((row) => row.deleted === 0);
  // newest first, as the payment's own page lists them
  rows.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  for (const link of links) stamps.add(link);
  const receipts: CardReceipt[] = [];
  for (const receipt of rows) {
    stamps.add(receipt);
    const fileIds = await picturesOf(store, receipt, pictures, out);
    const items = (receipt.items ?? []).map(cardItem);
    receipts.push({
      ...(receipt.source === 'photo' ? {} : { merchant: receipt.merchant ?? partyName(receipt.source) }),
      date: receipt.date,
      ...cardTotal(receipt),
      currency: receiptCurrency(receipt, tx.currency, source.spaceCurrency ?? tx.currency),
      ...(items.length > 0 ? { items } : {}),
      ...(fileIds.length > 0 ? { fileIds } : {}),
    });
  }
  return receipts.length > 0 ? receipts : undefined;
}

export interface CardTarget {
  tx: SpaceTx;
  unit: Unit;
  eventId: string;
  claimId: string;
  /** the event's picture rows read so far, and the pictures the claim's stored card names */
  files: Map<string, EventFileRow>;
  named: ReadonlySet<string>;
}

/** where the money went: the account by its name in the space, the other side by name, the bank's own text, the loan it
 *  pays — never a number of any of them */
function factsOf(source: CardSource, tx: SpaceTx, part: TxSplit | undefined, unit: Unit, stamps: Stamps): EventTxCard {
  const account = source.accounts.get(tx.accountId);
  const linked = source.accounts.get(part?.linkedAccountId ?? tx.linkedAccountId ?? '');
  for (const row of [account, account?.link, linked, linked?.link]) stamps.add(row);
  const loan = linked && isLoan(linked) ? linked : undefined;
  const renamed = tx.titleOverride?.trim() ? cleanBankText(tx.merchant) : '';
  return {
    account: account?.name,
    description: tx.description ? humanizeBankKeys(cleanBankText(tx.description)) : undefined,
    counterparty: (loan ? undefined : linked?.name) ?? (renamed || undefined),
    loan: loan ? { name: loan.name, cents: unit.absCents } : undefined,
  };
}

/** what the other spaces of an event read of one unit of a payment: the blocks of the payment's own page, display-ready
 *  and masked; its receipt pictures as rows of the event */
export async function buildEventTxCard(store: StorageBackend, source: CardSource, target: CardTarget): Promise<BuiltCard> {
  const { tx, unit, eventId, claimId } = target;
  const part = unit.partIndex === undefined ? undefined : tx.splits?.[unit.partIndex];
  const stamps = new Stamps();
  stamps.add(tx);
  const pictures: CardPicture[] = [];
  const card: EventTxCard = {
    ...factsOf(source, tx, part, unit, stamps),
    category: cardCategory(source.catalog, part?.catId ?? tx.catId),
    parts: partsOf(source, tx, unit, eventId),
    notes: (part ? part.notes : tx.notes)?.trim() || undefined,
    receipts: await receiptsOf(store, source, tx, { files: target.files, named: target.named, claimId }, stamps, pictures),
    reimbursements: reimbursementsOf(source, tx, part, stamps),
  };
  return { card: maskedCard(dropEmpty(card)), pictures, stamp: stamps.newest };
}

const dropEmpty = (card: EventTxCard): EventTxCard =>
  Object.fromEntries(Object.entries(card).filter(([, value]) => value !== undefined)) as EventTxCard;

// what the server keeps of an ended claim or picture: the ids a device matches by, nothing of what was in it
const CLAIM_KEEPS = new Set(['eventId', 'txId', 'key', 'claimSpaceId', 'home', 'at']);
const FILE_KEEPS = new Set(['eventId', 'claimId']);
const ENVELOPE = new Set(['id', 'spaceId', 'deleted', 'fieldVersions']);

/** an ended row as the server holds it; undefined when it holds no more than that already */
function kept<T extends Record<string, unknown>>(row: T, keeps: ReadonlySet<string>): T | undefined {
  const extra = Object.keys(row).filter((field) => !keeps.has(field) && !ENVELOPE.has(field));
  if (extra.length === 0) return undefined;
  // the stamps stay: a stale change that arrives later loses to them, so what was taken out stays out
  return Object.fromEntries(Object.entries(row).filter(([field]) => !extra.includes(field))) as T;
}

/** an ended claim or picture of this device is emptied where it lies, with no change to send */
export async function stripRow(store: StorageBackend, entity: 'eventTx' | 'eventFile', id: string): Promise<boolean> {
  const row = await store.get(entity, id);
  if (row?.deleted !== 1) return false;
  const left = kept(row as unknown as Record<string, unknown>, entity === 'eventTx' ? CLAIM_KEEPS : FILE_KEEPS);
  if (!left) return false;
  await store.put(entity, left as Record<string, unknown> & { id: string });
  return true;
}

const STRIPPED_KEY = 'eventFilesStripped';

/** what a claim that ended held stays on a device that pulled its end: emptied here, locally. Pictures are large, so
 *  only the events whose changes moved since the last look are read for them */
export async function stripGone(store: StorageBackend): Promise<number> {
  let stripped = 0;
  const look = new Set<string>();
  for (const claim of await store.allRows('eventTx')) {
    if (claim.deleted !== 1 || !(await stripRow(store, 'eventTx', claim.id))) continue;
    stripped += 1;
    look.add(claim.spaceId);
  }
  const seen = ((await store.metaGet(STRIPPED_KEY))?.value as Record<string, number> | undefined) ?? {};
  const now: Record<string, number> = {};
  for (const scope of await store.spaceIdsOf('eventFile')) {
    now[scope] = Number((await store.metaGet(cursorKey(scope)))?.value ?? 0);
    if (seen[scope] === now[scope] && !look.has(scope)) continue;
    for (const file of await store.bySpace('eventFile', scope)) {
      if (file.deleted === 1 && (await stripRow(store, 'eventFile', file.id))) stripped += 1;
    }
  }
  await store.metaPut(STRIPPED_KEY, now);
  return stripped;
}
