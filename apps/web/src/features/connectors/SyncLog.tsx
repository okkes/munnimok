import { useLayoutEffect, useRef } from 'react';
import { useConnectorAccounts } from '@/application/connections';
import { fetchingConnectionIds } from '@/domain/accountCoverage';
import { useLang } from '@/i18n';
import { Icon } from '@/ui/Icon';
import { resultStillFresh } from './syncActivity';
import type { SyncActivity } from './syncActivity';
import { logEntries } from './syncText';
import type { LogEntry } from './syncText';
import type { ProviderKind } from './types';
import { useRelayAccountLinks } from './useCatalogue';

const LOOK: Record<LogEntry['state'], { icon: string; color: string; text: string }> = {
  done: { icon: 'check', color: 'var(--m-ink-4)', text: 'text-ink-3' },
  now: { icon: 'progress-clock', color: 'var(--m-accent-deep)', text: 'text-accent-deep' },
  failed: { icon: 'alert-circle-outline', color: 'var(--m-negative)', text: 'text-negative' },
};

const digitsOf = (text: string | undefined): string => (text ?? '').replace(/[^A-Za-z0-9]/g, '');

/** how near the end still counts as reading along: a line's own height, so a half-scrolled last line keeps following */
const FOLLOW_SLACK_PX = 20;

function Steps({ activity, name, kind }: Readonly<{ activity: SyncActivity; name: string; kind?: ProviderKind }>) {
  const { t, lang } = useLang();
  const accounts = useConnectorAccounts();
  const reachedBy = useRelayAccountLinks();
  const mine = (accounts ?? []).map((entry) => entry.account).filter((account) => fetchingConnectionIds(account, reachedBy).includes(activity.connectionId));
  const accountName = (tail: string): string => {
    const known = mine.find((account) => digitsOf(account.iban ?? account.maskedNumber).endsWith(tail));
    return known ? `${known.name} …${tail}` : `…${tail}`;
  };
  const entries = logEntries(activity, t, lang, { party: name, kind, account: accountName });
  const list = useRef<HTMLOListElement>(null);
  // #783: the newest line is kept in view until the person scrolls up to read; back at the end it follows again
  const follows = useRef(true);
  const newest = entries.at(-1);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && follows.current) el.scrollTop = el.scrollHeight;
  }, [entries.length, newest?.key, newest?.text]);
  return (
    <ol
      ref={list}
      onScroll={(event) => {
        const el = event.currentTarget;
        follows.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK_PX;
      }}
      className="mt-1.5 flex max-h-[9.5rem] flex-col gap-1 overflow-y-auto overscroll-contain rounded-md bg-bg-2 px-2 py-1.5"
      aria-live="polite"
      data-testid={`sync-log-${activity.connectionId}`}
    >
      {entries.map((entry) => {
        const look = LOOK[entry.state];
        return (
          <li key={entry.key} className={`flex items-start gap-1.5 text-[11px] leading-relaxed ${look.text}`} data-state={entry.state}>
            <span className="mt-[2px] shrink-0">
              <Icon name={look.icon} size={13} color={look.color} />
            </span>
            <span className="min-w-0">{entry.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** #730: what a sync is doing, step by step, for as long as its result stays on the row */
export function SyncLog({
  activity,
  name,
  kind,
  open,
  onOpenChange,
  className = '',
}: Readonly<{
  activity: SyncActivity | undefined;
  name: string;
  kind?: ProviderKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
}>) {
  const { t } = useLang();
  if (!activity || (activity.phase === 'done' && !resultStillFresh(activity))) return null;
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        data-testid={`sync-log-toggle-${activity.connectionId}`}
        onClick={() => onOpenChange(!open)}
        className="m-tap flex items-center gap-0.5 border-none bg-transparent p-0 text-[11px] font-medium text-accent-deep"
      >
        {t(open ? 'synclog.hide' : 'synclog.show')}
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} color="var(--m-accent-deep)" />
      </button>
      {open && <Steps activity={activity} name={name} kind={kind} />}
    </div>
  );
}
