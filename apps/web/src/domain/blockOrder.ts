import { isTicked } from './tickSet';

// blocks a person arranges: their order is one list, the later one wins whole; whether a block is hidden is a tick of
// its own (domain/tickSet), so hiding on one device and reordering on another both stand

/** on the space row: Home's blocks, and the sections of a payment's page */
export const HOME_HIDDEN_SET = 'homeHidden';
export const TX_DETAIL_HIDDEN_SET = 'txDetailHidden';
/** on a plan */
export const SEGMENT_HIDDEN_SET = 'segmentHidden';

export interface ArrangedBlock<Id extends string> {
  id: Id;
  hidden: boolean;
}

/** the saved order without what is no block any more, and whether each is hidden on `row` */
export const arrangedBlocks = <Id extends string>(row: object | null | undefined, saved: readonly string[] | null | undefined, known: readonly Id[], hiddenSet: string): ArrangedBlock<Id>[] =>
  (saved ?? []).filter((id): id is Id => (known as readonly string[]).includes(id)).map((id) => blockOn(row, id, hiddenSet));

export const blockOn = <Id extends string>(row: object | null | undefined, id: Id, hiddenSet: string): ArrangedBlock<Id> => ({ id, hidden: isTicked(row ?? {}, hiddenSet, id) });
