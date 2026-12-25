import { v5 as uuidv5 } from 'uuid';
import { legacyHundredths } from './currency';
import { IMPORT_NS } from './feedIds';

// the server's EventScopes names every one of these the same way: a device and the server writing the same row land on
// one id, whoever comes first

export const EVENT_SCOPE_PREFIX = 'ev-';

// the server's route takes a space id of at most 64 characters from this alphabet: a longer or odd event id is hashed
const PLAIN_EVENT_ID = /^[A-Za-z0-9_-]{1,61}$/;

/** the sync space an event lives in */
export const eventScopeId = (eventId: string): string =>
  EVENT_SCOPE_PREFIX + (PLAIN_EVENT_ID.test(eventId) ? eventId : uuidv5(`eventScope:${eventId}`, IMPORT_NS));

/** the shape alone: an older ordinary space may carry the prefix too, so a caller pairs it with what it holds */
export const isScopeShaped = (spaceId: string): boolean => spaceId.startsWith(EVENT_SCOPE_PREFIX);

/** the row in a scope that puts the event in a space */
export const eventSpaceId = (eventId: string, spaceId: string): string => uuidv5(`eventSpace:${eventId}:${spaceId}`, IMPORT_NS);

/** a space's claim of one unit of a payment; `key` = its `unitKey` */
export const eventTxId = (eventId: string, txId: string, key: string, spaceId: string): string =>
  uuidv5(`eventTx:${eventId}:${txId}:${key}:${spaceId}`, IMPORT_NS);

/** a picture of a claim, by its slot */
export const eventFileId = (claimId: string, slot: string): string => uuidv5(`eventFile:${claimId}:${slot}`, IMPORT_NS);

/** the bond between an event and a Splitser event */
export const eventSplitId = (eventId: string, splitId: string): string => uuidv5(`eventSplit:${eventId}:${splitId}`, IMPORT_NS);

/** what a unit's key counts by: hundredths of the major unit in every currency, the scale the first keys were made in,
 *  so a claim keeps its key and its id however its currency's amounts are stored */
export const unitKeyCents = (absMinor: number, currency: string | null | undefined): number => legacyHundredths(absMinor, currency);

/** an unsplit payment's one unit; a split payment's units are its parts, numbered among the parts of equal key cents */
export const unitKey = (keyCents: number, index: number): string => `${keyCents}#${index}`;
