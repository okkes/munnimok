import { MARK_TARGET, TickInput } from '@/ui/ChoiceMark';
import { SelectAllRow } from '@/ui/SelectAllRow';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { useSpaceAccounts, useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { pairWithExistingRow } from '@/application/counterPair';
import { writeTxTransform } from '@/db/joined';
import type { TransactionRow } from '@/db/types';
import { BulkCounterQueue } from '@/features/transactions/TxKindSheet';
import { writeRecurringLink } from '@/application/recurring';
import { logActivity } from '@/application/activity';
import { txTitle } from '@/lib/text';
import { REIMBURSED_ID } from '@/domain/categories';
import { merchantKey } from '@/domain/merchantKey';
import { cycleKeyOf, recurringAmountMatches, recurringCurrency } from '@/domain/recurring';
import { useRateBook } from '@/application/fxBook';
import { Button } from '@/ui/Button';
import { Sheet } from '@/ui/Sheet';
import { TxRow } from '@/ui/TxRow';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';

// #257: accepting a detected cost lists its candidate payments (the reconciler's rules) with the reconciler's picks
// pre-checked; the user prunes before anything is written. A payment in another currency than the cost's is listed when
// its amount fits at its own day's rate, but never pre-checked: the reconciler links none, so only the person does
export function RecurringMatchSheet({ recId, onClose }: Readonly<{ recId: string | null; onClose: () => void }>) {
  const { t } = useLang();
  const { store, repo, spaceId } = useData();
  const txs = useSpaceTransactions();
  const accounts = useSpaceAccounts();
  const rec = useQuery(store, async () => (recId ? store.get('recurring', recId) : undefined), [recId]);
  const space = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  const book = useRateBook();
  const costCurrency = rec ? recurringCurrency(rec, space?.currency ?? 'EUR') : null;
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const linkFailure = useWriteFailure('recurring-match');
  // #274: per-row counter-match queue for a bank-fed counterparty, run after the links land
  const [counterQueue, setCounterQueue] = useState<SpaceTx[] | null>(null);
  const counterAcct = accounts?.find((a) => a.id === rec?.linkedAccountId);

  const candidates = useMemo<SpaceTx[]>(() => {
    if (!rec?.merchantKey || !txs || !costCurrency) return [];
    const cost = { amountCents: rec.amountCents, currency: costCurrency };
    const rows = txs.filter((tx) => {
      // #264: funding rows join the candidates (monthly pot top-ups)
      if (tx.deleted !== 0 || tx.amountCents >= 0 || (tx.txType !== 'expense' && tx.txType !== 'funding')) return false;
      if (tx.recurringId && tx.recurringId !== rec.id) return false;
      // container rule mirrors the reconciler: parts link from their own pages
      if ((tx.splits ?? []).filter((s) => s.catId !== REIMBURSED_ID).length > 1) return false;
      return merchantKey(tx.merchant) === rec.merchantKey && recurringAmountMatches(cost, tx, book);
    });
    rows.sort((a, b) => b.date.localeCompare(a.date));
    return rows;
  }, [rec, txs, costCurrency, book]);

  // the reconciler's picks (one charge per cycle) are pre-checked ONCE per recurring: re-emissions must not clobber pruning
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (!recId) {
      seededFor.current = null;
      return;
    }
    if (seededFor.current === recId || !rec || candidates.length === 0) return;
    seededFor.current = recId;
    const cycles = new Set<string>();
    const auto = new Set<string>();
    for (const tx of [...candidates].sort((a, b) => a.date.localeCompare(b.date))) {
      if (tx.currency !== costCurrency) continue;
      const cycle = cycleKeyOf(rec, tx.date);
      if (cycles.has(cycle)) continue;
      cycles.add(cycle);
      auto.add(tx.id);
    }
    setPicked(auto);
  }, [recId, rec, candidates, costCurrency]);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const apply = async () => {
    if (!recId || busy) return;
    setBusy(true);
    try {
      const chosen = candidates.filter((tx) => picked.has(tx.id));
      const linked: SpaceTx[] = [];
      // the picked payments go under the cost together: a write that fails leaves none of them moved
      const landed = await linkFailure.run(() =>
        repo.atomic(async (set) => {
          for (const tx of chosen) if (await writeRecurringLink(set, tx, recId)) linked.push(tx);
        }),
      );
      if (!landed) return;
      for (const tx of linked) void logActivity(store, repo, spaceId, 'txLink', txTitle(tx));
      // #274: a bank-fed counterparty can't mint its legs: each linked row picks its own counter tx
      // manual counters mint inside the link
      if (counterAcct && counterAcct.source !== 'manual' && linked.length > 0) {
        setCounterQueue(linked);
        return;
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const resolveCounter = async (item: TransactionRow, peerId: string | null) => {
    if (!peerId) return; // link-and-wait: the link is written already
    const row = txs?.find((tx) => tx.id === item.id) ?? (item as SpaceTx);
    // the row and the picked one point at each other, or neither does
    await repo.atomic(async (set) => {
      await writeTxTransform(set, row, { transferPeerId: peerId });
      await pairWithExistingRow(set.store, set, spaceId, row, peerId, txs);
    });
  };

  return (
    <>
      <Sheet open={recId !== null} onOpenChange={(next) => !next && onClose()} title={t('recurring.matchTitle')} size="tall">
      <p className="pb-2 text-[12px] leading-snug text-ink-3">{t('recurring.matchHint', { name: rec?.name ?? '' })}</p>
      {candidates.length === 0 && (
        <p className="px-1 py-6 text-center text-[13px] text-ink-3" data-testid="recmatch-empty">
          {t('recurring.matchEmpty')}
        </p>
      )}
      {candidates.length > 0 && (
        <SelectAllRow
          total={candidates.length}
          selected={picked.size}
          onChange={(next) => setPicked(next ? new Set(candidates.map((tx) => tx.id)) : new Set())}
          testId="recmatch-pick-all"
        />
      )}
      <div className="flex flex-col" data-testid="recmatch-list">
        {candidates.map((tx) => (
          <div key={tx.id} className="flex items-center border-b border-line-2 py-1 last:border-0">
            <label className={`${MARK_TARGET} -ml-3`}>
              <TickInput data-testid={`recmatch-pick-${tx.id}`} aria-label={txTitle(tx)} checked={picked.has(tx.id)} onChange={() => toggle(tx.id)} />
            </label>
            {/* the row is a button of its own, so a label around both never heard its tap */}
            <span className="min-w-0 flex-1">
              <TxRow tx={tx} showDate onClick={() => toggle(tx.id)} />
            </span>
          </div>
        ))}
      </div>
      <WriteFailedNote show={linkFailure.failed} testId="recmatch-failed" className="mt-3" />
      {candidates.length > 0 && (
        <Button className="mt-3 w-full" data-testid="recmatch-apply" disabled={busy || picked.size === 0} onClick={() => void apply()}>
          {picked.size === 1 ? t('recurring.matchApplyOne') : t('recurring.matchApply', { n: picked.size })}
        </Button>
      )}
      </Sheet>
      {/* #274: sheet SIBLING, never nested (portal order) */}
      {counterQueue && counterAcct && (
        <BulkCounterQueue
          queue={counterQueue}
          target={{ id: counterAcct.id, name: counterAcct.name }}
          rows={txs ?? []}
          onResolve={(item, peerId) => resolveCounter(item, peerId)}
          onDone={() => {
            setCounterQueue(null);
            onClose();
          }}
        />
      )}
    </>
  );
}
