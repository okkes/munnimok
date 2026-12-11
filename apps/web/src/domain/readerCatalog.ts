import { BUILTIN_CATEGORIES, LOCKED_MAIN_IDS } from './categories';
import type { BuiltinCategory } from './categories';

// the server bundles the same list (Shopping/reader-categories.json; readerCatalog.test holds the two together)

/** the mains the reader's own list holds: everyday spending, never munni's bookkeeping */
export const readerMains = (): BuiltinCategory[] =>
  BUILTIN_CATEGORIES.filter((cat) => cat.isParent && !cat.hidden && cat.txTypes.includes('expense') && !LOCKED_MAIN_IDS.has(cat.id));

export const readerSubs = (mainId: string): BuiltinCategory[] => BUILTIN_CATEGORIES.filter((cat) => cat.parentId === mainId && !cat.hidden);

/** every key the bundled list answers with: the subs, each main's Other standing for the main as a whole. The
 *  operator's overlay is left out on purpose, so a device and the server compute the same set */
export const BUNDLED_READER_KEYS: ReadonlySet<string> = new Set(readerMains().flatMap((main) => readerSubs(main.id).map((sub) => sub.id)));
