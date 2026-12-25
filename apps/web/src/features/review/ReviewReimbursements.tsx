import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import type { SpaceTx } from '@/application/transactions';
import { useData } from '@/app/data';
import { visibleTransactions } from '@/db/joined';
import type { Repo } from '@/db/repo';
import type { TxSplit } from '@/db/types';
import { REIMBURSED_ID } from '@/domain/categories';
import {
  creditPartGivenCents,
  creditRemainingCents,
  currencyIndex,
  givenCents,
  linkCreditCents,
  linkExpenseCents,
  openCentsOf,
  partNetCents,
  reimbursedCentsOf,
  rowNetCents,
} from '@/domain/reimbursement';
import { partOpenCents } from '@/domain/reimburseMatch';
import type { ReviewDraft } from '@/domain/reviewDraft';
import { useLang } from '@/i18n';
import { fmtCents } from '@/lib/money';
import { Icon } from '@/ui/Icon';
import { ReimburseLinkPicker, StagedLinkRows, linkEntriesFor } from '@/features/transactions/ReimburseLinkScreen';
import type { PickedLink } from '@/features/transactions/ReimburseLinkScreen';
import { useReimburseLinks } from '@/features/transactions/useReimburseLinks';
import { useWriteFailure } from '@/ui/WriteFailedNote';

/** the staged picks' key for the whole card; a part's picks go under the part's id */
const WHOLE = '';

const pickedCents = (picks: readonly PickedLink[]): number => picks.reduce((sum, pick) => sum + pick.cents, 0);

/** the card's amount as its Confirm leaves it: the net every list and the payment's page show, the picks counted in —
 *  an expense holds its links, a credit is named by the expenses it pays back */
function cardNetCents(card: SpaceTx, picks: readonly PickedLink[], allTxs: readonly SpaceTx[]): number {
  if (card.amountCents < 0) return Math.min(0, card.amountCents + reimbursedCentsOf(card, currencyIndex(allTxs)) + pickedCents(picks));
  return rowNetCents(card, givenCents(allTxs, card.id) + pickedCents(picks));
}

/** a part's links settle inside its own cats (#228): counted there, the part reads as the list will show it */
const partNetWith = (part: TxSplit, picks: readonly PickedLink[]): number =>
  partNetCents(picks.length ? { ...part, cats: [...(part.cats ?? []), { catId: REIMBURSED_ID, amountCents: pickedCents(picks) }] } : part);

interface LinkedSoFar {
  n: number;
  /** in the card's own currency */
  cents: number;
  /** links whose amounts the person still has to give */
  toConfirm: number;
}

const tally = (sides: readonly (number | null)[]): LinkedSoFar => ({
  n: sides.length,
  cents: sides.reduce<number>((sum, cents) => sum + (cents ?? 0), 0),
  toConfirm: sides.filter((cents) => cents === null).length,
});

/** what is linked already, each link read on the card's side: an expense holds its links, a credit is named by the
 *  expenses it pays back */
function linkedSoFar(card: SpaceTx, partId: string | undefined, allTxs: readonly SpaceTx[]): LinkedSoFar {
  if (card.amountCents < 0) {
    const currencyOf = currencyIndex(allTxs);
    const own = (card.reimbursements ?? []).filter((link) => !partId || link.partId === partId);
    return tally(own.map((link) => linkExpenseCents(link, { expenseCurrency: card.currency, creditCurrency: link.creditCurrency ?? currencyOf(link.txId) })));
  }
  const sides = allTxs.flatMap((row) =>
    (row.reimbursements ?? [])
      .filter((link) => link.txId === card.id && (!partId || link.creditPartId === partId))
      .map((link) => linkCreditCents(link, { expenseCurrency: row.currency, creditCurrency: card.currency })),
  );
  return tally(sides);
}

function openCents(card: SpaceTx, partId: string | undefined, allTxs: readonly SpaceTx[]): number {
  const part = partId ? (card.splits ?? []).find((p) => p.id === partId) : undefined;
  if (card.amountCents < 0) return part ? partOpenCents(card, part) : openCentsOf(card, currencyIndex(allTxs));
  if (part?.id) return Math.max(0, Math.abs(part.amountCents) - creditPartGivenCents(allTxs, card.id, part.id));
  return creditRemainingCents(card, givenCents(allTxs, card.id));
}

function rowFace(
  card: SpaceTx,
  staged: readonly PickedLink[],
  linked: LinkedSoFar,
  t: ReturnType<typeof useLang>['t'],
  lang: ReturnType<typeof useLang>['lang'],
): { text: string; quiet: boolean } {
  if (staged.length > 0) {
    return { text: t('review.reimbStaged', { n: staged.length, amount: fmtCents(pickedCents(staged), card.currency, lang) }), quiet: false };
  }
  if (linked.toConfirm > 0) return { text: t('reimb.toConfirm'), quiet: false };
  if (linked.n > 0) return { text: t('review.reimbLinked', { n: linked.n, amount: fmtCents(linked.cents, card.currency, lang) }), quiet: false };
  return { text: t(card.amountCents < 0 ? 'txform.reimbExpense' : 'txform.reimbCredit'), quiet: true };
}

/** the card's (or a part's) reimbursement row: what is linked, what is picked for the confirm, the door to the picker */
export function ReviewReimbRow({
  card,
  partId,
  staged,
  allTxs,
  onOpen,
  onUnstage,
  testIdPrefix,
  inDeck = false,
}: Readonly<{
  card: SpaceTx;
  partId?: string;
  staged: readonly PickedLink[];
  allTxs: readonly SpaceTx[];
  onOpen: () => void;
  onUnstage: (key: string) => void;
  testIdPrefix: string;
  /** a split part's card: its rows sit closer to the edge */
  inDeck?: boolean;
}>) {
  const { t, lang } = useLang();
  const linked = linkedSoFar(card, partId, allTxs);
  const face = rowFace(card, staged, linked, t, lang);
  // nothing left to link: the row stands dimmed, as every row the filing cannot use
  const enabled = staged.length > 0 || openCents(card, partId, allTxs) > 0;
  return (
    <div data-testid={testIdPrefix}>
      <button
        data-testid={`${testIdPrefix}-row`}
        onClick={onOpen}
        disabled={!enabled}
        aria-disabled={!enabled}
        className={`m-tap flex w-full items-center gap-2.5 border-none bg-transparent py-2.5 text-left text-[14px] text-ink ${inDeck ? 'px-3' : 'px-4'}${enabled ? '' : ' opacity-45'}`}
      >
        <Icon name="cash-refund" size={18} color="var(--m-ink-3)" />
        <span className={`min-w-0 flex-1 truncate ${face.quiet ? 'text-ink-4' : ''}`}>{face.text}</span>
        <span className="text-[11px] text-ink-4">{t(card.amountCents < 0 ? 'reimb.section' : 'reimb.reimburses')}</span>
        {enabled && <Icon name="pencil-outline" size={13} color="var(--m-ink-4)" />}
      </button>
      <StagedLinkRows staged={staged} currency={card.currency} testIdPrefix={testIdPrefix} indentCls={inDeck ? 'pl-10' : 'pl-11'} onUnstage={onUnstage} />
    </div>
  );
}

export interface ReviewReimbursements {
  /** the card as staged, the anchor the rows and the picker read */
  card: SpaceTx | undefined;
  stagedFor: (partId?: string) => readonly PickedLink[];
  open: (partId?: string) => void;
  unstage: (partId: string | undefined, key: string) => void;
  /** a split that resets the card's own decisions */
  dropWhole: () => void;
  wholeStaged: boolean;
  /** the card's amount as its Confirm leaves it, signed as the row's: what the picks make of it before anything is written */
  netCents: number;
  /** a part's amount as the Confirm leaves it, a magnitude as the part's own */
  partNetCents: (part: TxSplit) => number;
  /** the picker owns the screen: the review stays mounted beneath, its place kept */
  picking: boolean;
  picker: ReactNode;
  /** inside the confirm's burst, after the card's own writes: the links go onto the row as the confirm left it */
  /** writes the staged links through the confirm's own set: they stand or fall with the card */
  writeStaged: (set: Repo) => Promise<void>;
}

/** #814: after a Confirm that linked its card, the similar rows confirmed with it come up one by one in the same
 *  picker. Each link is written as it is made; the run is one entry of history, so back leaves it */
export function BulkLinkWalk({
  queue,
  allTxs,
  host,
  onPicking,
  onDone,
}: Readonly<{
  queue: readonly SpaceTx[];
  allTxs: SpaceTx[] | undefined;
  /** where the picker is drawn: it stands in for the whole screen */
  host: HTMLElement | null;
  onPicking: (picking: boolean) => void;
  /** fires once: the last row answered, or the person went back */
  onDone: () => void;
}>) {
  const navigate = useNavigate();
  const router = useRouter();
  const search = useSearch({ strict: false }) as { space?: string; reimb?: string };
  const { linkMany } = useReimburseLinks(allTxs);
  const failure = useWriteFailure('reimburse.link');
  const [index, setIndex] = useState(0);
  const asked = useRef(false);
  const entered = useRef(false);
  const open = search.reimb === 'walk';
  const space = search.space;

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void navigate({ to: '/review', search: { ...(space ? { space } : {}), reimb: 'walk' } });
  }, [navigate, space]);
  useEffect(() => {
    if (open) entered.current = true;
    else if (entered.current) onDone();
  }, [open, onDone]);
  useLayoutEffect(() => {
    onPicking(open);
    return () => onPicking(false);
  }, [onPicking, open]);

  const row = allTxs?.find((item) => item.id === queue[index]?.id);
  const onward = () => {
    if (index + 1 >= queue.length) router.history.back();
    else setIndex(index + 1);
  };
  // a row that left while the run stood (deleted on another device) is passed over
  const gone = open && !!allTxs && !row;
  useEffect(() => {
    if (gone) onward();
  });
  if (!open || !host || !row) return null;
  return createPortal(
    <ReimburseLinkPicker
      // each row starts clean: nothing picked for the row before rides along
      key={row.id}
      tx={row}
      allTxs={allTxs}
      walk={{ at: index + 1, of: queue.length, onSkip: onward }}
      onConfirm={async (picks) => {
        const saved = await failure.run(() => linkMany(linkEntriesFor(row, undefined, picks)));
        if (saved) onward();
        return saved;
      }}
      writeFailed={failure.failed}
      onBack={() => router.history.back()}
    />,
    host,
  );
}

/** reimbursement links picked on a review card wait for its Confirm, like everything else the card stages */
export function useReviewReimbursements(args: {
  tx: SpaceTx | undefined;
  draft: ReviewDraft | null;
  multiPart: boolean;
  allTxs: SpaceTx[] | undefined;
  /** a credit's first pick: the card may file it as a received reimbursement */
  onCreditPicked: () => void;
}): ReviewReimbursements {
  const { tx, draft, multiPart, allTxs } = args;
  const { spaceId } = useData();
  const navigate = useNavigate();
  const router = useRouter();
  const search = useSearch({ strict: false }) as { space?: string; reimb?: string; part?: string };
  const { linkManyIn } = useReimburseLinks(allTxs);
  const [staged, setStaged] = useState<Readonly<Record<string, readonly PickedLink[]>>>({});

  // the picker reads the card as staged: its parts, its category's earmark; a confirmed row is what it will be
  const card = useMemo<SpaceTx | undefined>(
    () => (tx && draft ? { ...tx, catId: draft.catId, cats: draft.cats, splits: draft.splits, linkedAccountId: draft.linkedAccountId, needsReview: 0 } : undefined),
    [tx, draft],
  );
  const partId = search.part;
  const targetStands = !partId || !!card?.splits?.some((p) => p.id === partId);
  const picking = search.reimb === '1' && !!card && targetStands;

  const stagedFor = (target?: string) => staged[target ?? WHOLE] ?? [];
  const stage = (target: string | undefined, picks: readonly PickedLink[]) => setStaged((prev) => ({ ...prev, [target ?? WHOLE]: picks }));

  const open = (target?: string) =>
    void navigate({ to: '/review', search: { ...(search.space ? { space: search.space } : {}), reimb: '1', ...(target ? { part: target } : {}) } });

  const partNet = (part: TxSplit): number => partNetWith(part, part.id ? stagedFor(part.id) : []);
  const netOfCard = (): number => {
    if (!card) return tx?.amountCents ?? 0;
    if (!multiPart) return cardNetCents(card, stagedFor(), allTxs ?? []);
    // a split reads as the list's group of parts does: the sum of its parts' nets
    const sign = card.amountCents < 0 ? -1 : 1;
    return sign * (card.splits ?? []).filter((part) => part.catId !== REIMBURSED_ID).reduce((sum, part) => sum + partNet(part), 0);
  };

  const activeTargets = (): { partId?: string; picks: readonly PickedLink[] }[] => {
    if (!multiPart) return stagedFor().length ? [{ picks: stagedFor() }] : [];
    return (draft?.splits ?? []).flatMap((part) => (part.id && stagedFor(part.id).length ? [{ partId: part.id, picks: stagedFor(part.id) }] : []));
  };

  const writeStaged = async (set: Repo) => {
    const targets = activeTargets();
    if (!tx || targets.length === 0) return;
    // read back, inside the set, what the confirm wrote: a split's parts may have gained their counter legs on the way
    const rows = await visibleTransactions(set.store, spaceId);
    const fresh = rows.find((row) => row.id === tx.id);
    if (!fresh) return;
    const byId = new Map(rows.map((row) => [row.id, row]));
    await linkManyIn(
      set,
      targets.flatMap(({ partId: target, picks }) =>
        linkEntriesFor(fresh, target, picks.map((pick) => ({ ...pick, row: byId.get(pick.row.id) ?? pick.row }))),
      ),
    );
  };

  const picker = picking && card ? (
    <ReimburseLinkPicker
      tx={card}
      partId={partId}
      allTxs={allTxs}
      initial={stagedFor(partId)}
      onConfirm={(picks) => {
        stage(partId, picks);
        if (!partId && card.amountCents > 0 && picks.length > 0) args.onCreditPicked();
        router.history.back();
      }}
      onBack={() => router.history.back()}
    />
  ) : null;

  return {
    card,
    stagedFor,
    open,
    unstage: (target, key) => stage(target, stagedFor(target).filter((link) => link.key !== key)),
    dropWhole: () => setStaged((prev) => ({ ...prev, [WHOLE]: [] })),
    wholeStaged: stagedFor().length > 0,
    netCents: netOfCard(),
    partNetCents: partNet,
    picking,
    picker,
    writeStaged,
  };
}
