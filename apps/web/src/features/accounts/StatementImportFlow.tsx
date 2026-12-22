import { useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { useSession } from '@/app/session';
import { logActivity } from '@/application/activity';
import { linkAllCounterparties } from '@/application/counterLink';
import { linkPaypalFunding } from '@/application/paypalLink';
import { linkTransferPairs } from '@/application/transferMatch';
import { applyTitleMemory } from '@/application/titleMemory';
import { detectStatementKind, parseStatement } from '@/lib/statements/parseStatement';
import type { ParsedStatement, StatementKind } from '@/lib/statements/parseStatement';
import asnLogo from '@/assets/banks/asn.svg';
import ingLogo from '@/assets/banks/ing.svg';
import paypalLogo from '@/assets/banks/paypal.svg';
import { fmtEtaShort, fmtTimeAgo } from '@/lib/text';
import { apiFeedGateway, fetchKnownFeedIds, fetchMyFeedIds } from './feedGateway';
import { setSpaceAttachIntent } from './openHandoff';
import { importCamtStatements, statementCoverageEnd } from './importCamt';
import type { ImportPlanAccount, ImportResult } from './importCamt';
import { importRoutesFor } from './importRoutes';
import { ImportChoice, OlderHistoryNotes } from './ImportChoice';
import { steerOf } from '@/domain/importRoute';
import type { FileChoice, ImportRoute } from '@/domain/importRoute';
import type { StorageBackend } from '@/db/backend';
import type { Repo } from '@/db/repo';
import type { AccountRow } from '@/db/types';
import { Button } from '@/ui/Button';
import { FormBlockerNote } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Picture } from '@/ui/Picture';
import { SearchField } from '@/ui/SearchField';
import { Sheet } from '@/ui/Sheet';
import { partyName } from '@/features/connectors/logos';

const daysSince = (iso: string): number => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);

// #300: ETA from rows/second over a ROLLING window, spoken only once honest: >=2s in, a window wide enough
// to smooth burst noise, and real forward progress
const ETA_WINDOW_MS = 8000;
const ETA_MIN_ELAPSED_MS = 2000;
const ETA_MIN_SPAN_MS = 1000;
// #300: the first number is the HIGH guess that falls, never a low one that creeps up: early estimates wear a decaying pad
const ETA_PAD_START = 1.5;
const ETA_PAD_UNTIL_MS = 12_000;

export interface EtaState {
  startAt: number;
  samples: { at: number; done: number }[];
}

export const newEtaState = (now: number): EtaState => ({ startAt: now, samples: [{ at: now, done: 0 }] });

export function etaSecondsLeft(state: EtaState, done: number, total: number, now: number): number | null {
  const { samples } = state;
  samples.push({ at: now, done });
  while (samples.length > 2 && now - samples[1].at >= ETA_WINDOW_MS) samples.shift();
  const first = samples[0];
  const spanMs = now - first.at;
  const rows = done - first.done;
  if (now - state.startAt < ETA_MIN_ELAPSED_MS || spanMs < ETA_MIN_SPAN_MS || rows <= 0) return null;
  const age = now - state.startAt;
  const pad = 1 + (ETA_PAD_START - 1) * Math.max(0, 1 - age / ETA_PAD_UNTIL_MS);
  return Math.ceil((((total - done) * spanMs) / rows / 1000) * pad);
}

/** #226: the pick guides the file dialog (parsing still sniffs the content); logos are local assets, never hotlinked */
const IMPORT_BANKS = [
  { id: 'asn', name: 'ASN Bank', logo: asnLogo, accept: '.xml,text/xml,application/xml', subKey: 'import.bankAsnSub', kind: 'camt' },
  { id: 'ing', name: 'ING', logo: ingLogo, accept: '.csv,text/csv', subKey: 'import.formatIngSub', kind: 'ing' },
  { id: 'paypal', name: 'PayPal', logo: paypalLogo, accept: '.csv,text/csv', subKey: 'import.bankPaypalSub', kind: 'paypal' },
] as const;

const ANY_ACCEPT = '.xml,.csv,text/xml,application/xml,text/csv';

const KIND_NAMES: Record<Exclude<StatementKind, 'unknown'>, string> = {
  camt: 'CAMT.053 (ASN)',
  ing: 'ING CSV',
  paypal: 'PayPal CSV',
};

interface PendingFile {
  content: string;
  name: string;
}

// a server that does not answer leaves nothing to ask: the preview opens with the import as it always ran
const ROUTE_WAIT_MS = 4000;

const PLAIN_ROUTE: ImportRoute = { kind: 'plain' };
const plainRoutes = (statements: readonly ParsedStatement[]): ImportRoute[] => statements.map(() => PLAIN_ROUTE);

async function routesOf(store: StorageBackend, statements: readonly ParsedStatement[], syncing: boolean): Promise<ImportRoute[]> {
  if (!syncing) return plainRoutes(statements);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ROUTE_WAIT_MS);
  });
  try {
    const myFeeds = await Promise.race([fetchKnownFeedIds().catch(() => undefined), late]);
    return await importRoutesFor(store, statements, myFeeds);
  } catch {
    return plainRoutes(statements);
  } finally {
    clearTimeout(timer);
  }
}

/** the space's history names what a file did to an account a bank connection feeds */
function logRouteActivity(store: StorageBackend, repo: Repo, spaceId: string, accounts: readonly ImportPlanAccount[]): void {
  for (const account of accounts) {
    if (account.olderHistory) void logActivity(store, repo, spaceId, 'importOlder', account.accountName);
    if (account.keptApart) void logActivity(store, repo, spaceId, 'importApart', account.accountName);
    // a balance the person did not type moved: the history says from what to what
    if (account.balanceAdjusted) {
      const { fromCents, toCents } = account.balanceAdjusted;
      void logActivity(store, repo, spaceId, 'balanceAdjust', account.accountName, { fromCents, amountCents: toCents });
    }
  }
}

/** reusable so the counterparty picker's Create door can import in place; imported accounts are global */
export function StatementImportFlow({
  open,
  onOpenChange,
  note,
  onImported,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  note?: string;
  onImported?: () => void;
}>) {
  const { t, lang } = useLang();
  const { store, repo, spaceId } = useData();
  const navigate = useNavigate();
  const identity = useSession((s) => s.identity);
  const fileRef = useRef<HTMLInputElement>(null);
  const [importPreview, setImportPreview] = useState<ParsedStatement[] | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importError, setImportError] = useState(false);
  const [runFailed, setRunFailed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [bankQuery, setBankQuery] = useState('');
  const [accept, setAccept] = useState<string>(ANY_ACCEPT);
  // the picked bank promises a format family: a file that sniffs as another gets an "import anyway?" ask
  // (the universal CAMT door promises nothing and never asks)
  const [pickedBank, setPickedBank] = useState<(typeof IMPORT_BANKS)[number] | null>(null);
  const [mismatch, setMismatch] = useState<{ found: Exclude<StatementKind, 'unknown'>; files: PendingFile[] } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // #299: excluded INDEXES into importPreview (monthly exports repeat IBANs); empty set = all
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  /** a statement for an account a PARTY feeds asks first: it starts unticked, the person opts in */
  const fedBy = (stmt: ParsedStatement): string | null => {
    const match = byIban.get(stmt.iban.replace(/\s/g, '').toUpperCase());
    if (match?.source !== 'connector') return null;
    return match.provider ? partyName(match.provider) : t('import.fedByParty');
  };
  const [noneBlocked, setNoneBlocked] = useState(false);
  // per statement index: what an import means for an account a bank connection feeds, and what the person chose
  const [routes, setRoutes] = useState<readonly ImportRoute[]>([]);
  const [choices, setChoices] = useState<Readonly<Record<number, FileChoice>>>({});
  const [choiceBlocked, setChoiceBlocked] = useState(false);
  const etaRef = useRef<EtaState | null>(null);
  const [etaSec, setEtaSec] = useState<number | null>(null);

  const activeSpace = useQuery(store, async () => store.get('space', spaceId), [spaceId]);
  // IBAN matching spans every account the device knows (both pools)
  const allAccounts = useQuery(store, async () => (await store.allRows('account')).filter((a) => a.deleted === 0), []);
  // #238: a file kept beside a bank-connected account shares its IBAN: the bank's row speaks for the IBAN
  const byIban = useMemo(() => {
    const map = new Map<string, AccountRow>();
    for (const account of allAccounts ?? []) {
      if (!account.iban) continue;
      const iban = account.iban.replace(/\s/g, '').toUpperCase();
      if (map.get(iban)?.source !== 'connector') map.set(iban, account);
    }
    return map;
  }, [allAccounts]);

  const selectedStatements = useMemo(() => (importPreview ?? []).filter((_, i) => !excluded.has(i)), [importPreview, excluded]);
  const toggleStatement = (index: number) => {
    setNoneBlocked(false);
    setChoiceBlocked(false);
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const buildPreview = async (files: readonly PendingFile[]) => {
    setExcluded(new Set());
    setNoneBlocked(false);
    setChoiceBlocked(false);
    let statements: ParsedStatement[];
    try {
      // several exports in one go: pooled, dedupe refs make overlaps import cleanly
      statements = files.flatMap((file) => parseStatement(file.content, file.name));
    } catch {
      setImportError(true);
      setImportPreview([]); // open the sheet to show the error
      return;
    }
    const next = await routesOf(store, statements, identity?.kind === 'user');
    setRoutes(next);
    setChoices(Object.fromEntries(next.flatMap((route, i) => (route.kind === 'ask' && route.preselect ? [[i, route.preselect]] : []))));
    setImportPreview(statements);
    // the question or its line speaks for a statement of a bank-fed account; one with nothing to ask opts in by its tick
    setExcluded(new Set(statements.map((s, i) => (next[i].kind === 'plain' && fedBy(s) ? i : -1)).filter((i) => i >= 0)));
  };

  const onFilePicked = async (list: FileList | null) => {
    const picked = [...(list ?? [])];
    if (picked.length === 0) return;
    setImportError(false);
    setImportResult(null);
    const files: PendingFile[] = [];
    for (const file of picked) {
      files.push({ content: await file.text(), name: file.name });
    }
    // picked bank X but the file reads as format Y: ask BEFORE the preview ('unknown' stays silent, the parse error reports it)
    const found = pickedBank
      ? files
          .map((f) => detectStatementKind(f.content, f.name))
          .find((k): k is Exclude<StatementKind, 'unknown'> => k !== 'unknown' && k !== pickedBank.kind)
      : undefined;
    if (found) {
      if (fileRef.current) fileRef.current.value = ''; // a re-pick must fire change again
      setMismatch({ found, files });
      return;
    }
    await buildPreview(files);
  };

  const confirmMismatch = () => {
    const pending = mismatch;
    setMismatch(null);
    if (pending) void buildPreview(pending.files);
  };
  const cancelMismatch = () => {
    setMismatch(null);
    onOpenChange(true);
  };

  const runImport = async () => {
    if (!importPreview?.length || importing) return; // double-taps fired PARALLEL imports
    // zero checked names the reason instead of a dead click
    const chosen = selectedStatements;
    if (chosen.length === 0) {
      setNoneBlocked(true);
      return;
    }
    const chosenIndexes = importPreview.map((_, i) => i).filter((i) => !excluded.has(i));
    // nothing is written before every question is answered
    if (chosenIndexes.some((i) => routes[i]?.kind === 'ask' && !choices[i])) {
      setChoiceBlocked(true);
      return;
    }
    const steers = chosenIndexes.map((i) => (routes[i] ? steerOf(routes[i], choices[i]) : undefined));
    setImporting(true);
    // #184: the count updates every ~1% so an 8000-row statement narrates instead of spinning mutely
    const total = chosen.reduce((sum, stmt) => sum + stmt.entries.length, 0);
    const step = Math.max(1, Math.floor(total / 100));
    setProgress({ done: 0, total });
    etaRef.current = newEtaState(Date.now());
    const onProgress = (done: number) => {
      if (done !== total && done % step !== 0) return;
      setProgress({ done, total });
      if (etaRef.current) setEtaSec(done === total ? null : etaSecondsLeft(etaRef.current, done, total, Date.now()));
    };
    // syncing identities import into feed spaces; demo/offline keep everything merged in the current space
    const feeds = identity?.kind === 'user' ? apiFeedGateway() : undefined;
    let result: ImportResult;
    try {
      result = await importCamtStatements(repo, store, spaceId, chosen, feeds, onProgress, steers);
      setImportResult(result);
    } catch (err) {
      // a failed run must SAY so (a silent screen reads as broken) and leave a trace (#186); the preview stays for a retry
      const { reportError } = await import('@/lib/report');
      reportError('import', err);
      setRunFailed(true);
      return;
    } finally {
      setImporting(false);
      setProgress(null);
      setEtaSec(null);
      etaRef.current = null;
    }
    setRunFailed(false);
    void logActivity(store, repo, spaceId, 'importRun', `${chosen.length}`);
    logRouteActivity(store, repo, spaceId, result.accounts);
    // a just-imported account may BE the counterparty of older rows (and vice versa): retro-link them
    await linkAllCounterparties(store, repo, spaceId).catch(() => undefined);
    await linkPaypalFunding(store, repo, spaceId).catch(() => undefined);
    // every space is walked: one this identity only reads is left to its writers, never the pass's end
    await linkTransferPairs(store, repo.upkeep()).catch(() => undefined);
    await applyTitleMemory(store, repo, spaceId).catch(() => undefined);
    if (feeds) void fetchMyFeedIds().catch(() => undefined);
    onImported?.();
  };

  const closeImport = () => {
    setRunFailed(false);
    setImportPreview(null);
    setImportResult(null);
    setImportError(false);
    setExcluded(new Set());
    setNoneBlocked(false);
    setRoutes([]);
    setChoices({});
    setChoiceBlocked(false);
    if (fileRef.current) fileRef.current.value = '';
  };

  const choose = (index: number, choice: FileChoice) => {
    setChoiceBlocked(false);
    setChoices((prev) => ({ ...prev, [index]: choice }));
  };

  // the bank's own account is no new account to attach: its older-history note says where the rows went
  const unattached = (importResult?.accounts ?? []).filter((a) => a.attached === false && a.besideName === undefined && !a.olderHistory);

  const importLabel =
    (importPreview?.length ?? 0) > 1
      ? t('import.doImportSelected', { n: selectedStatements.length, m: importPreview?.length ?? 0 })
      : t('import.doImport');

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept={accept}
        multiple
        hidden
        data-testid="accounts-import-input"
        onChange={(e) => void onFilePicked(e.target.files)}
      />

      <Sheet open={open} onOpenChange={onOpenChange} title={t('import.pickFormat')} size="tall">
        <div className="flex flex-col gap-2 pt-1" data-testid="import-format-pick">
          {note && (
            <p className="pb-1 text-[12px] leading-snug text-ink-3" data-testid="import-global-note">
              {note}
            </p>
          )}
          <SearchField
            testId="import-bank-search"
            value={bankQuery}
            onChange={setBankQuery}
            placeholder={t('import.bankSearchPlaceholder')}
            height="h-10"
            textSize="text-[13px]"
          />
          {IMPORT_BANKS.filter((bank) => bank.name.toLowerCase().includes(bankQuery.trim().toLowerCase())).map((bank) => (
            <button
              key={bank.id}
              data-testid={`import-bank-${bank.id}`}
              onClick={() => {
                setAccept(bank.accept);
                setPickedBank(bank);
                onOpenChange(false);
                // the accept change must land in the DOM before the dialog opens
                requestAnimationFrame(() => fileRef.current?.click());
              }}
              className="m-tap flex items-start gap-3 rounded-card border border-line bg-surface p-4 text-left"
            >
              <Picture src={bank.logo} className="h-8 w-8 rounded-lg object-contain" />
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-semibold text-ink">{bank.name}</span>
                <span className="block pt-0.5 text-[12px] leading-snug text-ink-3">{t(bank.subKey)}</span>
              </span>
            </button>
          ))}
          <div className="m-cap mt-1 px-1">{t('import.universalCap')}</div>
          <button
            data-testid="import-format-camt"
            onClick={() => {
              setAccept(ANY_ACCEPT);
              setPickedBank(null); // universal door: no format promise, no ask
              onOpenChange(false);
              requestAnimationFrame(() => fileRef.current?.click());
            }}
            className="m-tap flex items-start gap-3 rounded-card border border-dashed border-line bg-surface p-4 text-left"
          >
            <Icon name="file-xml-box" size={22} color="var(--m-accent)" />
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold text-ink">{t('import.formatCamt')}</span>
              <span className="block pt-0.5 text-[12px] leading-snug text-ink-3">{t('import.formatCamtSub')}</span>
            </span>
          </button>
          {/* #177: a long export helps: history powers pattern detection while the space start date keeps the view clean */}
          <p className="flex items-start gap-1.5 px-1 text-[12px] leading-snug text-ink-4" data-testid="import-history-tip">
            <Icon name="lightbulb-outline" size={14} color="var(--m-accent-deep)" />
            {t('import.longHistoryTip')}
          </p>
        </div>
      </Sheet>

      {/* #226: content is state-gated so post-close assertions see it leave (IS_TEST sheets stay mounted) */}
      <Sheet open={mismatch !== null} onOpenChange={(next) => !next && cancelMismatch()} title={t('import.mismatchTitle')} size="compact">
        {mismatch && (
          <div className="flex flex-col gap-3 pt-1" data-testid="import-mismatch-sheet">
            <p className="text-[14px] leading-relaxed text-ink-2">
              {t('import.mismatchBody', { picked: pickedBank?.name ?? '', found: KIND_NAMES[mismatch.found] })}
            </p>
            <Button data-testid="import-mismatch-continue" onClick={confirmMismatch}>
              {t('import.mismatchContinue')}
            </Button>
            <Button variant="outline" data-testid="import-mismatch-cancel" onClick={cancelMismatch}>
              {t('action.cancel')}
            </Button>
          </div>
        )}
      </Sheet>

      {/* #203: clicking away while the import runs says "still running" instead of closing over the work */}
      <Sheet
        open={importPreview !== null}
        onOpenChange={(next) => !next && closeImport()}
        title={t('import.preview')}
        size="form"
        busyNote={importing ? t('sheet.stillRunning') : null}
      >
        {importError && (
          <div className="flex items-center gap-2 rounded-card bg-negative-soft px-4 py-3 text-[14px] text-negative" data-testid="import-error">
            <Icon name="alert-circle-outline" size={18} />
            {t('import.invalidFile')}
          </div>
        )}
        {!importError && !importResult && (
          <div className="flex flex-col gap-3 pt-1" data-testid="import-preview">
            {runFailed && (
              <div className="flex items-center gap-2 rounded-card bg-negative-soft px-4 py-3 text-[14px] text-negative" data-testid="import-run-error">
                <Icon name="alert-circle-outline" size={18} />
                {t('import.runFailed')}
              </div>
            )}
            {(importPreview ?? []).map((stmt, i) => {
              const iban = stmt.iban.replace(/\s/g, '').toUpperCase();
              const match = byIban.get(iban);
              const route = routes[i] ?? PLAIN_ROUTE;
              // a statement the question speaks for needs no warning of its own
              const fed = route.kind === 'plain' ? fedBy(stmt) : null;
              return (
                // key by index: monthly exports repeat the same IBAN per statement
                <div key={`${stmt.iban}-${i}`}>
                  <label className="flex items-center gap-3 rounded-card border border-line bg-surface px-4 py-3">
                    {((importPreview?.length ?? 0) > 1 || fed) && (
                      <input
                        type="checkbox"
                        data-testid={`import-select-${i}`}
                        checked={!excluded.has(i)}
                        onChange={() => toggleStatement(i)}
                        className="h-5 w-5 shrink-0 accent-[var(--m-accent)]"
                      />
                    )}
                    <Icon name={match ? 'bank-check' : 'bank-plus'} size={22} color="var(--m-accent)" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-ink">
                        {match?.name ?? t('import.newAccount')}
                      </span>
                      <span className="block truncate font-mono text-[11px] text-ink-4">{stmt.iban}</span>
                      {fed && (
                        <span className="block text-[11px] leading-snug text-warning" data-testid={`import-fed-${i}`}>
                          {t('import.fedBy', { party: fed })} {t('import.fedByMerge')}
                        </span>
                      )}
                      {/* an old export imports fine and silently misses everything after it: warn BEFORE the import */}
                      {(() => {
                        const through = statementCoverageEnd(stmt);
                        if (!through) return null;
                        const stale = daysSince(through) > 7;
                        return (
                          <span
                            className={`block text-[11px] leading-snug ${stale ? 'text-warning' : 'text-ink-4'}`}
                            data-testid={`import-through-${i}`}
                          >
                            {t(stale ? 'import.throughStale' : 'import.through', { when: fmtTimeAgo(through, lang) })}
                          </span>
                        );
                      })()}
                      {/* rows before the space's start import fine but sit stored-but-hidden: say so now */}
                      {(() => {
                        const start = activeSpace?.historyStartDate;
                        const preStart = start ? stmt.entries.filter((e) => e.date < start).length : 0;
                        if (preStart === 0) return null;
                        return (
                          <span className="block text-[11px] leading-snug text-ink-4" data-testid={`import-prestart-${i}`}>
                            {t('import.preStart', { n: preStart })}
                          </span>
                        );
                      })()}
                    </span>
                    <span className="text-[12px] text-ink-3">
                      {stmt.entries.length === 1
                        ? t('import.txCountOne')
                        : t('import.txCount', { n: stmt.entries.length })}
                    </span>
                  </label>
                  {!excluded.has(i) && (
                    <ImportChoice index={i} route={route} total={stmt.entries.length} choice={choices[i]} onChoose={(choice) => choose(i, choice)} />
                  )}
                </div>
              );
            })}
            <FormBlockerNote show={noneBlocked} text={t('import.selectNone')} testId="import-select-blocker" className="px-1" />
            <FormBlockerNote show={choiceBlocked} text={t('import.chooseFirst')} testId="import-choice-blocker" className="px-1" />
            <Button data-testid="import-run" onClick={() => void runImport()} disabled={!importPreview?.length || importing}>
              {importing ? (
                <span className="inline-flex items-center gap-2" data-testid="import-running">
                  <span className="inline-flex animate-spin">
                    <Icon name="loading" size={16} />
                  </span>
                  {progress && progress.total > 0
                    ? t('import.progressCount', { done: progress.done, total: progress.total })
                    : t('import.importing')}
                </span>
              ) : (
                importLabel
              )}
            </Button>
            {importing && etaSec !== null && (
              <p className="text-center text-[11px] text-ink-4" data-testid="import-eta">
                {t('import.etaLeft', { time: fmtEtaShort(etaSec, lang) })}
              </p>
            )}
          </div>
        )}
        {importResult && (
          <div className="flex flex-col items-center gap-3 pt-4 text-center" data-testid="import-result">
            <Icon name="check-circle-outline" size={40} color="var(--m-accent)" />
            <p className="text-[14px] text-ink-2">
              {t('import.done', { n: importResult.imported, s: importResult.skipped })}
            </p>
            {(() => {
              const start = activeSpace?.historyStartDate;
              const preStart = start
                ? selectedStatements.reduce((sum, stmt) => sum + stmt.entries.filter((e) => e.date < start).length, 0)
                : 0;
              if (preStart === 0) return null;
              return (
                <p className="text-[12px] text-ink-4" data-testid="import-result-prestart">
                  {t('import.preStart', { n: preStart })}
                </p>
              );
            })()}
            {/* #238: attaching a file kept beside the bank's account would take the space's place of the bank's */}
            {importResult.accounts
              .filter((a) => a.besideName !== undefined)
              .map((a) => (
                <div key={a.accountId} className="w-full rounded-card border border-line bg-surface px-4 py-3 text-left" data-testid="import-beside-note">
                  <p className="text-[13px] font-medium text-ink">{t('import.besideTitle')}</p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">
                    {t('import.besideBody', { name: a.besideName ?? '' })}
                    {a.mergeable && ` ${t('import.besideMerge')}`}
                    {a.keptApart && ` ${t('import.apartKept')}`}
                  </p>
                </div>
              ))}
            <OlderHistoryNotes accounts={importResult.accounts} />
            {/* #204: the account is global and NOT attached: say so and door into the explicit attach flow */}
            {unattached.length > 0 && (
              <div className="w-full rounded-card border border-accent/40 bg-accent-soft/30 px-4 py-3 text-left" data-testid="import-unattached-note">
                <p className="text-[13px] font-medium text-ink">{t('import.notAttachedTitle')}</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">{t('import.notAttachedBody')}</p>
                <p className="mt-1 text-[12px] leading-relaxed font-medium text-ink-2" data-testid="import-attach-target">
                  {t('acct.importAttachTarget', { space: activeSpace?.name ?? '' })}
                </p>
                <Button
                  size="sm"
                  className="mt-2 w-full"
                  data-testid="import-goto-attach"
                  onClick={() => {
                    setSpaceAttachIntent(unattached.length === 1 ? unattached[0].accountId : undefined);
                    closeImport();
                    void navigate({ to: '/spaces/$spaceId/accounts', params: { spaceId } });
                  }}
                >
                  {t('import.gotoAttach')}
                </Button>
              </div>
            )}
            <Button variant="outline" data-testid="import-close" onClick={closeImport}>
              {t('action.done')}
            </Button>
          </div>
        )}
      </Sheet>
    </>
  );
}
