import { localDate } from '@/domain/periods';
import { LOCALES } from '@/i18n';
import type { Lang, TranslationKey, useLang } from '@/i18n';
import type { SyncReport } from './connectorSync';
import { errorKey } from './manifestForm';
import type { SyncActivity } from './syncActivity';
import type { HistoryView, JobLogLine, ProviderKind } from './types';

export type Translate = ReturnType<typeof useLang>['t'];

export const fmtDay = (iso: string, lang: Lang) => localDate(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

/** what a finished sync says of the older history: it follows by itself, or it waits below a day */
export function olderAfter(report: SyncReport, t: Translate, lang: Lang): string {
  let text = report.partial ? ` · ${t('conn.syncPartial')}` : '';
  if (report.olderPending) text += ` · ${t('conn.syncOlderLater')}`;
  if (report.olderWaits) text += ` · ${t('conn.syncOlderWaits', { date: fmtDay(report.olderWaits, lang) })}`;
  return text;
}

/** a quiet line beside "connected": the older receipts of a shop come in after its first fetch */
export function historyLine(history: HistoryView, t: Translate, lang: Lang): string {
  if (history.state === 'done' || !history.until) return t('conn.history.done');
  return t(history.state === 'filling' ? 'conn.history.filling' : 'conn.history.waiting', { date: fmtDay(history.until, lang) });
}

// the app's way of saying one of something: the same key with One behind it
const counted = (t: Translate, key: TranslationKey, n: number, vars: Record<string, string | number> = {}): string =>
  t((n === 1 ? `${key}One` : key) as TranslationKey, { ...vars, n });

// #783: a bare "found" left the person guessing what; a bank's run counts transactions, a shop's receipts
const FOUND_SO_FAR: Partial<Record<ProviderKind, 'conn.syncFoundTx' | 'conn.syncFoundReceipts'>> = { bank: 'conn.syncFoundTx', store: 'conn.syncFoundReceipts' };
const FOUND: Partial<Record<ProviderKind, 'synclog.fetchedAll' | 'synclog.foundReceipts'>> = { bank: 'synclog.fetchedAll', store: 'synclog.foundReceipts' };

/** one line for a sync that runs, the same wherever it shows */
export function busyLine(activity: SyncActivity, t: Translate, lang: Lang, kind?: ProviderKind): string {
  const said = kind && FOUND_SO_FAR[kind];
  let text = t('conn.syncBusy');
  if (activity.found !== null) text = said ? counted(t, said, activity.found) : t('conn.syncFound', { n: activity.found });
  return activity.older ? `${text} · ${t('conn.syncOlder', { date: fmtDay(activity.older, lang) })}` : text;
}

export function okLine(report: SyncReport, t: Translate, lang: Lang): string {
  let text: string;
  if (report.transactions > 0 || report.accounts > 0) {
    text = report.transactions > 0 ? counted(t, 'conn.syncAddedTx', report.transactions) : t('conn.syncNoNewTx');
    if (report.accounts > 0) text += ` · ${counted(t, 'conn.syncAccounts', report.accounts)}`;
  } else {
    text = report.added > 0 ? t('conn.syncAdded', { n: report.added }) : t('conn.syncNone');
  }
  if (report.linked > 0) text += ` · ${t('conn.syncLinked', { n: report.linked })}`;
  if (report.proposed > 0) text += ` · ${t('conn.syncProposed', { n: report.proposed })}`;
  return text + olderAfter(report, t, lang);
}

const REFUSAL_KEYS: Partial<Record<SyncReport['status'], TranslationKey>> = {
  signin: 'conn.state.signIn',
  blocked: 'conn.state.blocked',
  wait: 'conn.state.wait',
  asking: 'conn.state.asking',
  held: 'conn.state.held',
};

export const resultLine = (report: SyncReport, t: Translate, lang: Lang): string =>
  report.status === 'ok' ? okLine(report, t, lang) : t(REFUSAL_KEYS[report.status] ?? errorKey(report.error?.code));

export interface LogEntry {
  key: string;
  text: string;
  state: 'done' | 'now' | 'failed';
}

// each is said once per sync: a follow-up fetch opens the party again, which tells the person nothing new
const ONCE = new Set<JobLogLine['kind']>(['opening', 'signing_in', 'searching', 'finding_accounts', 'logging_out']);

interface Naming {
  /** what the person calls the connection */
  party: string;
  /** what the party is, which says what its runs count */
  kind?: ProviderKind;
  /** the account's own name in front of its last characters, where munni knows the account */
  account: (tail: string) => string;
}

const capital = (text: string, lang: Lang): string => text.charAt(0).toLocaleUpperCase(LOCALES[lang]) + text.slice(1);

// a line may open with the account: the person's own name for it stays as they wrote it, munni's word for a kind is capitalised
function accountOf(line: JobLogLine, t: Translate, names: Naming): { account: string; ours: boolean } | null {
  if (line.account) return { account: names.account(line.account), ours: false };
  return line.type ? { account: t(`synclog.acct.${line.type}` as TranslationKey), ours: true } : null;
}

function lineText(line: JobLogLine, t: Translate, lang: Lang, names: Naming): string {
  const n = line.count ?? 0;
  const named = accountOf(line, t, names);
  const said = (text: string) => (named?.ours ? capital(text, lang) : text);
  if (line.kind === 'fetching' && line.from && line.to) {
    const period = { from: fmtDay(line.from, lang), to: fmtDay(line.to, lang) };
    return named ? said(t('synclog.fetching', { account: named.account, ...period })) : t('synclog.fetchingAll', period);
  }
  if (line.kind === 'fetched') return named ? said(counted(t, 'synclog.fetched', n, { account: named.account })) : counted(t, 'synclog.fetchedAll', n);
  return t(`synclog.${line.kind}` as TranslationKey, { party: names.party });
}

/** a shop's run counts page by page instead of telling account by account */
function foundLine(job: SyncActivity['jobs'][number], t: Translate, names: Naming): string | null {
  if (job.found === null || job.lines.some((line) => line.kind === 'fetching' || line.kind === 'fetched')) return null;
  const what = names.kind && FOUND[names.kind];
  return what ? counted(t, what, job.found) : t('synclog.found', { n: job.found });
}

/** what a running sync waits for, as munni's own last step */
function waitingStep(activity: SyncActivity, t: Translate): [key: string, text: string] | null {
  if (activity.saving) return ['saving', t('synclog.saving')];
  const waits = activity.jobs.at(-1)?.state;
  if (waits === 'queued') return ['queued', t('synclog.queued')];
  return waits === 'awaiting_input' ? ['asking', t('synclog.asking')] : null;
}

/** the steps of a sync, oldest first: what the party's runs said, between munni's own first and last step */
export function logEntries(activity: SyncActivity, t: Translate, lang: Lang, names: Naming): LogEntry[] {
  const entries: LogEntry[] = [];
  const said = new Set<JobLogLine['kind']>(['opening']);
  const say = (key: string, text: string, state: LogEntry['state'] = 'done') => entries.push({ key, text, state });

  say('opening', t('synclog.opening', { party: names.party }));
  for (const job of activity.jobs) {
    job.lines.forEach((line, i) => {
      if (ONCE.has(line.kind) && said.has(line.kind)) return;
      said.add(line.kind);
      say(`${job.jobId}-${i}`, lineText(line, t, lang, names));
    });
    const found = foundLine(job, t, names);
    if (found) say(`${job.jobId}-found`, found);
  }

  if (activity.phase === 'done') {
    const report = activity.report;
    if (report) say('result', resultLine(report, t, lang), report.status === 'ok' ? 'done' : 'failed');
    return entries;
  }
  const waiting = waitingStep(activity, t);
  if (waiting) say(...waiting);
  const last = entries.at(-1);
  if (last) last.state = 'now';
  return entries;
}
