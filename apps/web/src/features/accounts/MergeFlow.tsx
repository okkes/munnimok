import { useEffect, useState } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useData } from '@/app/data';
import type { GlobalAccount } from '@/application/accounts';
import { useLiveConnectionIds } from '@/application/connections';
import { applyAccountMerge, deleteOldData, overlapOfAccounts, planMerge, replacedPairs, stayingSide, takePairApart } from '@/application/accountMerge';
import type { MergeOutcome, MergePair, MergePlan, MergeSide, Overlap, SourceKind } from '@/application/accountMerge';
import type { OldDataRemoved } from '@/application/rowReplace';
import type { AccountRow, TransactionRow } from '@/db/types';
import { useQuery } from '@/db/useQuery';
import { UNCOVERED_AFTER_MS } from '@/domain/accountCoverage';
import { toldApartNames, verdictOf } from '@/domain/sameAccount';
import { isOpenBanking } from '@/features/connectors/BankPickerSheet';
import { useCatalogue } from '@/features/connectors/useCatalogue';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { fmtCents } from '@/lib/money';
import { cleanBankText } from '@/lib/text';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { fetchBroughtAccountIds } from './feedGateway';

// "Merge into…": pick the twin, see which account stays and how the two overlap, choose the cut-over day, and
// merge — or first walk the full list of differences to replace the overlapping history too

export interface MergeSearch {
  merge?: string;
  with?: string;
  diff?: string;
  offer?: string;
  merged?: string;
}

export const KIND_KEYS: Record<SourceKind, TranslationKey> = {
  openBanking: 'merge.kind.openBanking',
  connector: 'merge.kind.connector',
  ended: 'merge.kind.ended',
  file: 'merge.kind.file',
  manual: 'merge.kind.manual',
};

/** q1's reading of an account's source: a connection counts while one of this person's connections fetched it lately */
export function sourceKindOf(account: AccountRow, live: ReadonlySet<string> | undefined, openBanking: (provider: string) => boolean, now = Date.now()): SourceKind {
  if (account.source === 'manual') return 'manual';
  if (account.source !== 'connector') return 'file';
  const fetched = !!account.lastSyncedAt && now - Date.parse(account.lastSyncedAt) < UNCOVERED_AFTER_MS;
  const ours = !live || (!!account.connectionId && live.has(account.connectionId));
  if (!fetched || !ours) return 'ended';
  return openBanking(account.provider ?? '') ? 'openBanking' : 'connector';
}

function useSideOf(): (entry: GlobalAccount) => MergeSide {
  const live = useLiveConnectionIds();
  const catalogue = useCatalogue();
  return (entry) => {
    const openBanking = (provider: string) => {
      const manifest = catalogue.byId.get(provider);
      return !!manifest && isOpenBanking(manifest);
    };
    return { account: entry.account, kind: sourceKindOf(entry.account, live, openBanking), spaces: entry.sharedVia.filter((via) => !via.archived).length };
  };
}

/** the flow's steps as history entries: forward pushes one, back and every close step back */
function useMergeSteps() {
  const navigate = useNavigate();
  const router = useRouter();
  const search = useSearch({ strict: false }) as MergeSearch;
  const push = (next: Partial<MergeSearch>) => void navigate({ to: '.', search: ((prev: Record<string, unknown>) => ({ ...prev, ...next })) as never });
  const depth = (search.offer ? 0 : 1) + (search.with ? 1 : 0) + (search.diff ? 1 : 0);
  return {
    search,
    push,
    back: () => router.history.back(),
    /** the flow is done: every step it pushed goes */
    leave: () => router.history.go(-Math.max(1, depth)),
  };
}

/** an account without an IBAN is told apart by the number it states: a masked card number, a file's own reference */
const numberLine = (account: AccountRow): string => {
  const number = account.iban ?? account.maskedNumber;
  return number ? ` · ${number}` : '';
};

/** the names a sentence about both accounts uses: two called alike say which is which */
function namesOf(old: AccountRow, stay: AccountRow): { oldName: string; stayName: string } {
  const [oldName, stayName] = toldApartNames(old, stay);
  return { oldName, stayName };
}

function TxLine({ tx }: Readonly<{ tx: TransactionRow }>) {
  const { lang } = useLang();
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-ink">{cleanBankText(tx.merchant)}</span>
        <span className="block text-[11px] text-ink-4">{tx.date}</span>
      </span>
      <span className="m-num shrink-0 text-[13px] font-semibold text-ink">{fmtCents(tx.amountCents, tx.currency, lang, { sign: true })}</span>
    </span>
  );
}

function OverlapLine({ overlap, testId }: Readonly<{ overlap: Overlap | null | undefined; testId: string }>) {
  const { t } = useLang();
  if (!overlap) return null;
  return (
    <span className="block truncate text-[11px] text-ink-4" data-testid={testId}>
      {overlap.overlap ? t('merge.overlap', { pairs: overlap.pairs, here: overlap.onlyHere, there: overlap.onlyThere }) : t('merge.overlapNone')}
    </span>
  );
}

/** step 1: the account that is the same real account, the strongest source first */
function PickSheet({ start, held, sideOf }: Readonly<{ start: GlobalAccount | undefined; held: readonly GlobalAccount[]; sideOf: (entry: GlobalAccount) => MergeSide }>) {
  const { t } = useLang();
  const { store } = useData();
  const { search, push, back } = useMergeSteps();
  const open = !!search.merge && !search.with && !!start;
  // read every render: the connections and the catalogue that tell a source's kind arrive after the accounts
  const candidates = start
    ? held
        .filter((entry) => entry.account.id !== start.account.id && !entry.account.mergedInto && entry.account.currency === start.account.currency)
        .map(sideOf)
        .sort((a, b) => (stayingSide(a, b) === a ? -1 : 1))
    : [];
  const overlaps = useQuery(
    store,
    async () => {
      const out = new Map<string, Overlap | null>();
      if (!open || !start) return out;
      for (const side of candidates) out.set(side.account.id, await overlapOfAccounts(store, start.account.id, side.account.id));
      return out;
    },
    [open, start?.account.id, candidates.map((c) => c.account.id).join('|')],
  );
  return (
    <Sheet open={open} onOpenChange={(next) => !next && back()} title={t('merge.pickTitle', { name: start?.account.name ?? '' })} size="tall">
      <div className="flex flex-col gap-3 pt-1" data-testid="merge-pick">
        <p className="px-1 text-[13px] leading-relaxed text-ink-3">{t('merge.pickBody')}</p>
        {candidates.length === 0 && (
          <p className="px-1 text-[13px] text-ink-4" data-testid="merge-pick-none">
            {t('merge.pickNone')}
          </p>
        )}
        {candidates.length > 0 && (
          <div className="overflow-hidden rounded-card border border-line bg-surface">
            {candidates.map((side) => (
              <button
                key={side.account.id}
                data-testid={`merge-pick-${side.account.id}`}
                onClick={() => push({ with: side.account.id })}
                className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0"
              >
                <Icon name="bank-outline" size={20} color="var(--m-ink-3)" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] text-ink">{side.account.name}</span>
                  <span className="block truncate text-[11px] text-ink-3">
                    {t(KIND_KEYS[side.kind])}
                    {numberLine(side.account)}
                  </span>
                  <OverlapLine overlap={overlaps?.get(side.account.id)} testId={`merge-pick-overlap-${side.account.id}`} />
                </span>
                <Icon name="chevron-right" size={16} color="var(--m-ink-4)" />
              </button>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}

function SideCard({ side, label, testId }: Readonly<{ side: MergeSide; label: string; testId: string }>) {
  const { t } = useLang();
  return (
    <div className="min-w-0 flex-1 rounded-card border border-line bg-surface px-4 py-3" data-testid={testId}>
      <span className="m-cap block text-[10px] text-ink-4">{label}</span>
      <span className="block truncate text-[14px] font-semibold text-ink">{side.account.name}</span>
      <span className="block truncate text-[11px] text-ink-3">
        {t(KIND_KEYS[side.kind])}
        {numberLine(side.account)}
      </span>
    </div>
  );
}

interface Run {
  busy: boolean;
  failed: boolean;
  outcome: MergeOutcome | null;
}

function useMergeRun(): [Run, (request: Parameters<typeof applyAccountMerge>[2]) => Promise<void>] {
  const { store, repo, engine } = useData();
  const [run, setRun] = useState<Run>({ busy: false, failed: false, outcome: null });
  const start = async (request: Parameters<typeof applyAccountMerge>[2]) => {
    if (run.busy) return;
    setRun({ busy: true, failed: false, outcome: null });
    try {
      const outcome = await repo.batch(() => applyAccountMerge(store, repo, request, { syncing: !!engine }));
      setRun({ busy: false, failed: false, outcome });
    } catch {
      setRun({ busy: false, failed: true, outcome: null });
    }
  };
  return [run, start];
}

function RunNotes({ run, plan }: Readonly<{ run: Run; plan: MergePlan }>) {
  const { t } = useLang();
  const { leave } = useMergeSteps();
  const { stayName } = namesOf(plan.old, plan.stay);
  if (run.outcome) {
    return (
      <div className="flex flex-col items-center gap-3 pt-4 text-center" data-testid="merge-done">
        <Icon name="check-circle-outline" size={40} color="var(--m-accent)" />
        <p className="text-[14px] text-ink-2">{t('merge.done', { stayName, replaced: run.outcome.replaced, kept: run.outcome.kept })}</p>
        {run.outcome.serverWaiting > 0 && (
          <p className="rounded-card bg-warning-soft px-3 py-2 text-[12px] text-ink" data-testid="merge-server-waiting">
            {t('merge.serverWaiting', { stayName, n: run.outcome.serverWaiting })}
          </p>
        )}
        <p className="text-[12px] text-ink-3">{t('merge.doneHint')}</p>
        <Button variant="outline" data-testid="merge-close" onClick={leave}>
          {t('action.done')}
        </Button>
      </div>
    );
  }
  if (!run.failed) return null;
  return (
    <p className="rounded-card bg-negative-soft px-3 py-2 text-[12px] text-ink" data-testid="merge-failed">
      {t('reconcile.failed')}
    </p>
  );
}

const DATE_INPUT =
  'mt-1 h-12 w-full appearance-none rounded-input border border-line bg-surface px-3 pr-8 text-[14px] text-ink outline-none [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full [&::-webkit-calendar-picker-indicator]:opacity-0 [&::-webkit-date-and-time-value]:text-left';

function OverlapSummary({ plan }: Readonly<{ plan: MergePlan }>) {
  const { t } = useLang();
  const names = namesOf(plan.old, plan.stay);
  if (!plan.overlap) {
    return <p className="px-1 text-[13px] leading-relaxed text-ink-2" data-testid="merge-overlap">{t('merge.overlapNoneLine', names)}</p>;
  }
  return (
    <p className="px-1 text-[13px] leading-relaxed text-ink-2" data-testid="merge-overlap">
      {t('merge.overlapLine', { ...names, from: plan.overlap.from, to: plan.overlap.to, pairs: plan.pairs.length, old: plan.onlyOld.length, stay: plan.onlyStay.length })}
    </p>
  );
}

interface Staying {
  stay: MergeSide;
  old: MergeSide;
  swap: () => void;
}

/** the choices the plan and the differences share: which account stays and the cut-over day */
interface Choices {
  staying: Staying | null;
  from: string | null;
  setFrom: (date: string | null) => void;
}

function usePlan(oldId: string | undefined, stayId: string | undefined, from: string | null, replaceOverlap: boolean) {
  const { store } = useData();
  return useQuery(store, async () => (oldId && stayId ? planMerge(store, oldId, stayId, { from, replaceOverlap }) : null), [oldId, stayId, from, replaceOverlap]);
}

/** the cut-over day and what it does, before anything is merged */
function CutOver({ plan, setFrom }: Readonly<{ plan: MergePlan; setFrom: (date: string | null) => void }>) {
  const { t } = useLang();
  const names = namesOf(plan.old, plan.stay);
  return (
    <>
      {plan.from && (
        <>
          <label className="relative px-1 text-[12px] text-ink-3">
            {t('merge.cutOver')}
            <input data-testid="merge-cutover" type="date" value={plan.from} onChange={(e) => setFrom(e.target.value || null)} className={DATE_INPUT} />
          </label>
          <p className="px-1 text-[12px] leading-relaxed text-ink-3">{t('merge.cutOverHelp', names)}</p>
        </>
      )}
      {plan.proposed && plan.from !== plan.proposed && (
        <button data-testid="merge-cutover-reset" onClick={() => setFrom(null)} className="m-tap self-start border-none bg-transparent px-1 text-[12px] text-accent-deep">
          {t('merge.cutOverReset', { date: plan.proposed, stayName: names.stayName })}
        </button>
      )}
      <p className="px-1 text-[12px] text-ink-2" data-testid="merge-effect">
        {t('merge.effect', { stayName: names.stayName, replaced: plan.pairs.length, kept: plan.onlyOld.length })}
      </p>
      {plan.twiceBefore > 0 && (
        <p className="rounded-card bg-warning-soft px-3 py-2 text-[12px] text-ink" data-testid="merge-twice">
          {t('merge.twice', { n: plan.twiceBefore })}
        </p>
      )}
      <p className="px-1 text-[12px] text-ink-4">{t('merge.spaces', names)}</p>
    </>
  );
}

function PlanDetails({ plan, staying, setFrom }: Readonly<{ plan: MergePlan; staying: Staying; setFrom: (date: string | null) => void }>) {
  const { t } = useLang();
  const swap = () => {
    staying.swap();
    setFrom(null);
  };
  return (
    <>
      <div className="flex flex-col gap-2 lg:flex-row">
        <SideCard side={staying.stay} label={t('merge.stays')} testId="merge-stays" />
        <SideCard side={staying.old} label={t('merge.goes')} testId="merge-goes" />
      </div>
      <button data-testid="merge-swap" onClick={swap} className="m-tap self-start border-none bg-transparent px-1 text-[12px] font-medium text-accent-deep">
        <Icon name="swap-horizontal" size={14} /> {t('merge.swap', { name: namesOf(staying.old.account, staying.stay.account).oldName })}
      </button>
      <OverlapSummary plan={plan} />
      <CutOver plan={plan} setFrom={setFrom} />
    </>
  );
}

/** a score near zero says so before the merge: the two may well be different accounts (the merge stays possible) */
function LowScore({ oldId, stayId }: Readonly<{ oldId: string; stayId: string }>) {
  const { t } = useLang();
  const { store } = useData();
  const score = useQuery(store, async () => overlapOfAccounts(store, oldId, stayId), [oldId, stayId]);
  if (!score?.overlap) return null;
  const here = score.pairs + score.onlyHere;
  const there = score.pairs + score.onlyThere;
  if (verdictOf({ pairs: score.pairs, here, there }, 1) !== 'apart') return null;
  return (
    <p className="rounded-card bg-warning-soft px-3 py-2 text-[12px] text-ink" data-testid="merge-low-score">
      {t('merge.lowScore', { pairs: score.pairs, n: Math.min(here, there) })}
    </p>
  );
}

/** step 2: which one stays, how they overlap, the cut-over day; merge, or walk the differences first */
function PlanSheet({ choices }: Readonly<{ choices: Choices }>) {
  const { t } = useLang();
  const { search, push, back } = useMergeSteps();
  const { staying, from, setFrom } = choices;
  const plan = usePlan(staying?.old.account.id, staying?.stay.account.id, from, false);
  const [run, start] = useMergeRun();
  const open = !!staying && !search.diff;
  const ready = !!staying && !!plan;
  return (
    <Sheet open={open} onOpenChange={(next) => !next && back()} title={t('merge.title')} size="tall" busyNote={run.busy ? t('merge.busy') : null}>
      {ready && (
        <div className="flex flex-col gap-3 pt-1" data-testid="merge-plan">
          {!run.outcome && <PlanDetails plan={plan} staying={staying} setFrom={setFrom} />}
          <RunNotes run={run} plan={plan} />
          {!run.outcome && (
            <>
              <LowScore oldId={plan.old.id} stayId={plan.stay.id} />
              <Button data-testid="merge-go" disabled={run.busy} onClick={() => void start({ oldAccountId: plan.old.id, stayAccountId: plan.stay.id, from: plan.from })}>
                {t('merge.go')}
              </Button>
              {plan.overlap && (
                <Button variant="outline" data-testid="merge-replace-too" disabled={run.busy} onClick={() => push({ diff: '1' })}>
                  {t('merge.replaceToo')}
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}

const FIELD_KEYS: Record<string, TranslationKey> = {
  date: 'merge.diffField.date',
  description: 'merge.diffField.description',
  counterparty: 'merge.diffField.counterparty',
};

function PairRow({ pair, oldName, stayName }: Readonly<{ pair: MergePair; oldName: string; stayName: string }>) {
  const { t } = useLang();
  const fields = pair.differences.map((d) => t(FIELD_KEYS[d.field])).join(' · ');
  return (
    <div className="border-b border-line-2 px-4 py-2.5 last:border-0" data-testid={`merge-diff-pair-${pair.left.id}`}>
      <span className="grid min-w-0 gap-x-4 gap-y-1.5 lg:grid-cols-2">
        <span className="min-w-0">
          <span className="m-cap block text-[10px] text-ink-4">{oldName}</span>
          <TxLine tx={pair.left} />
        </span>
        <span className="min-w-0">
          <span className="m-cap block text-[10px] text-accent-deep">{stayName}</span>
          <TxLine tx={pair.right} />
        </span>
      </span>
      <span className="mt-1 block text-[11px] text-ink-4">{fields ? t('merge.diffDiffers', { fields }) : t('merge.diffSame')}</span>
    </div>
  );
}

function RowList({ rows, testId }: Readonly<{ rows: readonly TransactionRow[]; testId: string }>) {
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      {rows.map((tx) => (
        <div key={tx.id} data-testid={`${testId}-${tx.id}`} className="flex items-center gap-3 border-b border-line-2 px-4 py-2.5 last:border-0">
          <TxLine tx={tx} />
        </div>
      ))}
    </div>
  );
}

function Section({ title, sub, children }: Readonly<{ title: string; sub?: string; children: React.ReactNode }>) {
  return (
    <div>
      <div className="m-cap mb-1 px-1">{title}</div>
      {sub && <p className="mb-1 px-1 text-[11px] text-ink-4">{sub}</p>}
      {children}
    </div>
  );
}

/** step 3: the full list of differences before the overlapping history is replaced too */
function DiffSheet({ choices }: Readonly<{ choices: Choices }>) {
  const { t } = useLang();
  const { search, back } = useMergeSteps();
  const { staying, from } = choices;
  const plan = usePlan(staying?.old.account.id, staying?.stay.account.id, from, true);
  const [run, start] = useMergeRun();
  const open = !!staying && !!search.diff;
  const names = plan ? namesOf(plan.old, plan.stay) : { oldName: '', stayName: '' };
  return (
    <Sheet open={open} onOpenChange={(next) => !next && back()} title={t('merge.diffTitle')} size="tall" wide busyNote={run.busy ? t('merge.busy') : null}>
      {plan?.overlap && (
        <div className="flex flex-col gap-3 pt-1" data-testid="merge-diff">
          {!run.outcome && (
            <>
              <p className="px-1 text-[12px] leading-relaxed text-ink-3">
                {t('merge.diffBody', { from: plan.overlap.from, ...names })}
              </p>
              <Section title={t('merge.diffPairs', { n: plan.pairs.length })}>
                <div className="overflow-hidden rounded-card border border-line bg-surface">
                  {plan.pairs.map((one) => (
                    <PairRow key={one.left.id} pair={one} oldName={names.oldName} stayName={names.stayName} />
                  ))}
                </div>
              </Section>
              {plan.onlyOld.length > 0 && (
                <Section title={t('merge.diffOnly', { name: names.oldName, n: plan.onlyOld.length })} sub={t('merge.diffOnlyOldSub')}>
                  <RowList rows={plan.onlyOld} testId="merge-diff-old" />
                </Section>
              )}
              {plan.onlyStay.length > 0 && (
                <Section title={t('merge.diffOnly', { name: names.stayName, n: plan.onlyStay.length })}>
                  <RowList rows={plan.onlyStay} testId="merge-diff-stay" />
                </Section>
              )}
            </>
          )}
          <RunNotes run={run} plan={plan} />
          {!run.outcome && (
            <Button data-testid="merge-diff-go" disabled={run.busy} onClick={() => void start({ oldAccountId: plan.old.id, stayAccountId: plan.stay.id, from: plan.from, replaceOverlap: true })}>
              {t('merge.diffGo')}
            </Button>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** "Merge into…" on All accounts: `held` are the accounts this person holds, the only ones a merge may join */
export function MergeFlow({ held, myFeedIds }: Readonly<{ held: readonly GlobalAccount[]; myFeedIds: ReadonlySet<string> | undefined }>) {
  const { search } = useMergeSteps();
  // the choices survive the step to the differences and back; another pair starts afresh
  const [from, setFrom] = useState<string | null>(null);
  const [swapped, setSwapped] = useState(false);
  useEffect(() => {
    setFrom(null);
    setSwapped(false);
  }, [search.merge, search.with]);
  return (
    <>
      {search.merge && <MergeSteps held={held} from={from} setFrom={setFrom} swapped={swapped} swap={() => setSwapped((v) => !v)} />}
      {search.merged && <MergedSheet accountId={search.merged} myFeedIds={myFeedIds} />}
    </>
  );
}

function MergeSteps({
  held,
  from,
  setFrom,
  swapped,
  swap,
}: Readonly<{ held: readonly GlobalAccount[]; from: string | null; setFrom: (date: string | null) => void; swapped: boolean; swap: () => void }>) {
  const { search } = useMergeSteps();
  const sideOf = useSideOf();
  const start = held.find((entry) => entry.account.id === search.merge);
  const other = held.find((entry) => entry.account.id === search.with);
  let staying: Staying | null = null;
  if (start && other && start.account.id !== other.account.id) {
    const a = sideOf(start);
    const b = sideOf(other);
    const proposed = stayingSide(a, b);
    const flipped = proposed === a ? b : a;
    const stay = swapped ? flipped : proposed;
    staying = { stay, old: stay === a ? b : a, swap };
  }
  const choices: Choices = { staying, from, setFrom };
  return (
    <>
      <PickSheet start={start} held={held} sideOf={sideOf} />
      <PlanSheet choices={choices} />
      <DiffSheet choices={choices} />
    </>
  );
}

/** who may delete a merged account's old data: the person who brought its source (offline, everything here is theirs) */
function useMayDeleteOld(account: AccountRow | undefined, myFeedIds: ReadonlySet<string> | undefined): boolean {
  const { engine } = useData();
  const [brought, setBrought] = useState<ReadonlySet<string> | null | undefined>(undefined);
  useEffect(() => {
    if (!engine) return;
    void fetchBroughtAccountIds().then(setBrought).catch(() => setBrought(null));
  }, [engine]);
  if (!account) return false;
  if (!engine) return true;
  if (brought) return brought.has(account.id);
  return brought === null && !!myFeedIds?.has(account.spaceId);
}

/** a merge opened again: its pairs, one taken apart at a time, and the old data deleted on its own ask */
function MergedSheet({ accountId, myFeedIds }: Readonly<{ accountId: string; myFeedIds: ReadonlySet<string> | undefined }>) {
  const { t } = useLang();
  const { store, repo } = useData();
  const { back } = useMergeSteps();
  const account = useQuery(store, async () => store.get('account', accountId), [accountId]);
  const stay = useQuery(store, async () => (account?.mergedInto ? store.get('account', account.mergedInto) : undefined), [account?.mergedInto]);
  const pairs = useQuery(store, async () => (account ? replacedPairs(store, account) : []), [account]);
  const mayDelete = useMayDeleteOld(account, myFeedIds);
  const [apart, setApart] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [removed, setRemoved] = useState<OldDataRemoved | null>(null);
  const [name, stayName] = account && stay ? toldApartNames(account, stay) : [account?.name ?? '', stay?.name ?? ''];
  const names = { name, stayName };

  const takeOne = async (oldId: string) => {
    setApart(oldId);
    try {
      await takePairApart(store, repo, oldId);
    } finally {
      setApart(null);
    }
  };
  const deleteOld = async () => {
    if (!account) return;
    setRemoved(await deleteOldData(store, repo, account));
    setAsking(false);
  };

  return (
    <>
      <Sheet open={!!account} onOpenChange={(next) => !next && back()} title={t('merge.viewTitle', names)} size="tall" wide>
        {account && (
          <div className="flex flex-col gap-3 pt-1" data-testid="merge-view">
            <p className="px-1 text-[13px] leading-relaxed text-ink-2">
              {account.mergedInto ? t('merge.viewBody', { ...names, date: account.mergedFrom ?? '—' }) : t('merge.viewApart', names)}
            </p>
            <Section title={t('merge.viewPairs', { ...names, n: pairs?.length ?? 0 })}>
              {pairs?.length === 0 && <p className="px-1 text-[12px] text-ink-4" data-testid="merge-view-none">{t('merge.viewNone', names)}</p>}
              {!!pairs?.length && (
                <div className="overflow-hidden rounded-card border border-line bg-surface">
                  {pairs.map(({ old, stay: twin }) => (
                    <div key={old.id} className="flex flex-col gap-2 border-b border-line-2 px-4 py-2.5 last:border-0 lg:flex-row lg:items-center" data-testid={`merge-view-pair-${old.id}`}>
                      <span className="grid min-w-0 flex-1 gap-x-4 gap-y-1.5 lg:grid-cols-2">
                        <span className="min-w-0">
                          <span className="m-cap block text-[10px] text-ink-4">{names.name}</span>
                          <TxLine tx={old} />
                        </span>
                        {twin && (
                          <span className="min-w-0">
                            <span className="m-cap block text-[10px] text-accent-deep">{names.stayName}</span>
                            <TxLine tx={twin} />
                          </span>
                        )}
                      </span>
                      <Button size="sm" variant="outline" data-testid={`merge-apart-${old.id}`} disabled={apart !== null} onClick={() => void takeOne(old.id)}>
                        {t('merge.apart')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </Section>
            {removed && (
              <p className="px-1 text-[12px] text-ink-3" data-testid="merge-deleted">
                {t('merge.deleteOldDone', { n: removed.removed, kept: removed.kept })}
              </p>
            )}
            {mayDelete ? (
              <Button variant="danger" data-testid="merge-delete-old" disabled={!pairs?.length} onClick={() => setAsking(true)}>
                {t('merge.deleteOld')}
              </Button>
            ) : (
              <p className="px-1 text-[12px] text-ink-4" data-testid="merge-delete-old-not-mine">
                {t('merge.deleteOldOnlyBringer', names)}
              </p>
            )}
          </div>
        )}
      </Sheet>
      <DangerConfirmSheet
        open={asking}
        onOpenChange={setAsking}
        title={t('merge.deleteOld')}
        body={t('merge.deleteOldBody', { ...names, n: pairs?.length ?? 0 })}
        onConfirm={() => void deleteOld()}
        testId="merge-delete-old"
      />
    </>
  );
}
