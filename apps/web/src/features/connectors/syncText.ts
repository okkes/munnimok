import { LOCALES } from '@/i18n';
import type { Lang, TranslationKey, useLang } from '@/i18n';
import type { SyncReport } from './connectorSync';
import { errorKey } from './manifestForm';
import type { SyncActivity } from './syncActivity';
import type { JobLogLine } from './types';

export type Translate = ReturnType<typeof useLang>['t'];

export const fmtDay = (iso: string, lang: Lang) => new Date(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

/** what a finished sync says of the older history: it follows by itself, or it waits below a day */
export function olderAfter(report: SyncReport, t: Translate, lang: Lang): string {
  let text = report.partial ? ` · ${t('conn.syncPartial')}` : '';
  if (report.olderPending) text += ` · ${t('conn.syncOlderLater')}`;
  if (report.olderWaits) text += ` · ${t('conn.syncOlderWaits', { date: fmtDay(report.olderWaits, lang) })}`;
  return text;
}

/** one line for a sync that runs, the same wherever it shows */
export function busyLine(activity: SyncActivity, t: Translate, lang: Lang): string {
  const text = activity.found === null ? t('conn.syncBusy') : t('conn.syncFound', { n: activity.found });
  return activity.older ? `${text} · ${t('conn.syncOlder', { date: fmtDay(activity.older, lang) })}` : text;
}

export function okLine(report: SyncReport, t: Translate, lang: Lang): string {
  let text: string;
  if (report.transactions > 0 || report.accounts > 0) {
    text = t('conn.syncAddedTx', { n: report.transactions });
    if (report.accounts > 0) text += ` · ${t('conn.syncAccounts', { n: report.accounts })}`;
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
  /** the account's own name in front of its last characters, where munni knows the account */
  account: (tail: string) => string;
}

function lineText(line: JobLogLine, t: Translate, lang: Lang, names: Naming): string {
  const n = line.count ?? 0;
  if (line.kind === 'fetching' && line.from && line.to) {
    const period = { from: fmtDay(line.from, lang), to: fmtDay(line.to, lang) };
    return line.account ? t('synclog.fetching', { account: names.account(line.account), ...period }) : t('synclog.fetchingAll', period);
  }
  if (line.kind === 'fetched') return line.account ? t('synclog.fetched', { account: names.account(line.account), n }) : t('synclog.fetchedAll', { n });
  return t(`synclog.${line.kind}` as TranslationKey, { party: names.party });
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
    // a shop's run counts page by page instead of telling account by account
    if (job.found !== null && !job.lines.some((line) => line.kind === 'fetching' || line.kind === 'fetched')) say(`${job.jobId}-found`, t('synclog.fetchedAll', { n: job.found }));
  }

  if (activity.phase === 'done') {
    const report = activity.report;
    if (report) say('result', resultLine(report, t, lang), report.status === 'ok' ? 'done' : 'failed');
    return entries;
  }
  const waits = activity.jobs.at(-1)?.state;
  if (activity.saving) say('saving', t('synclog.saving'));
  else if (waits === 'queued') say('queued', t('synclog.queued'));
  else if (waits === 'awaiting_input') say('asking', t('synclog.asking'));
  const last = entries.at(-1);
  if (last) last.state = 'now';
  return entries;
}
