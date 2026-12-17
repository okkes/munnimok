import { create } from 'zustand';
import type { SyncReport } from './connectorSync';
import type { JobLogLine, JobState, JobView } from './types';

// a module store, not screen state: the sync outlives the screen that started it
export type SyncPhase = 'fetching' | 'done';

/** one of the runs a sync is made of: the accounts, the transactions, each pass over older history */
export interface SyncJob {
  jobId: string;
  state: JobState;
  found: number | null;
  lines: JobLogLine[];
}

export interface SyncActivity {
  connectionId: string;
  phase: SyncPhase;
  /** in the order they ran */
  jobs: SyncJob[];
  /** records all runs together gathered so far; null until one counted anything */
  found: number | null;
  /** the party is done and what it brought is on its way into this device */
  saving?: boolean;
  /** #460: the sync went on to older history — the oldest day fetched so far (yyyy-mm-dd) */
  older?: string;
  startedAt: number;
  finishedAt?: number;
  report?: SyncReport;
}

interface SyncActivityStore {
  activity: Record<string, SyncActivity>;
  begin: (connectionId: string) => void;
  seen: (connectionId: string, job: JobView) => void;
  saving: (connectionId: string) => void;
  older: (connectionId: string, reached: string) => void;
  end: (connectionId: string, report: SyncReport) => void;
  forget: (connectionId: string) => void;
}

/** how long a finished sync's result stays on the row before the plain state line returns */
export const RESULT_TTL_MS = 10 * 60 * 1000;

function withJob(jobs: readonly SyncJob[], job: JobView): SyncJob[] {
  const before = jobs.find((known) => known.jobId === job.jobId);
  const next: SyncJob = {
    jobId: job.jobId,
    state: job.state,
    found: job.progress?.found ?? before?.found ?? null,
    lines: job.progress?.log ?? before?.lines ?? [],
  };
  return before ? jobs.map((known) => (known === before ? next : known)) : [...jobs, next];
}

// each run counts from zero: shown on its own, the number fell every time the next account's run began
const foundBy = (jobs: readonly SyncJob[]): number | null =>
  jobs.reduce<number | null>((sum, job) => (job.found === null ? sum : (sum ?? 0) + job.found), null);

export const useSyncActivity = create<SyncActivityStore>((set) => ({
  activity: {},
  begin: (connectionId) =>
    set((s) => ({
      activity: { ...s.activity, [connectionId]: { connectionId, phase: 'fetching', jobs: [], found: null, startedAt: Date.now() } },
    })),
  seen: (connectionId, job) =>
    set((s) => {
      const current = s.activity[connectionId];
      if (current?.phase !== 'fetching') return s;
      const jobs = withJob(current.jobs, job);
      return { activity: { ...s.activity, [connectionId]: { ...current, jobs, found: foundBy(jobs) } } };
    }),
  saving: (connectionId) =>
    set((s) => {
      const current = s.activity[connectionId];
      if (current?.phase !== 'fetching') return s;
      return { activity: { ...s.activity, [connectionId]: { ...current, saving: true } } };
    }),
  older: (connectionId, reached) =>
    set((s) => {
      const current = s.activity[connectionId];
      if (current?.phase !== 'fetching') return s;
      return { activity: { ...s.activity, [connectionId]: { ...current, older: reached } } };
    }),
  end: (connectionId, report) =>
    set((s) => {
      const current = s.activity[connectionId];
      return {
        activity: {
          ...s.activity,
          [connectionId]: {
            connectionId,
            phase: 'done',
            jobs: current?.jobs ?? [],
            found: current?.found ?? null,
            startedAt: current?.startedAt ?? Date.now(),
            finishedAt: Date.now(),
            report,
          },
        },
      };
    }),
  forget: (connectionId) =>
    set((s) => {
      const rest = { ...s.activity };
      delete rest[connectionId];
      return { activity: rest };
    }),
}));

export const resultStillFresh = (activity: SyncActivity | undefined, now = Date.now()): activity is SyncActivity & { report: SyncReport } => {
  if (activity?.phase !== 'done' || !activity.report) return false;
  return now - (activity.finishedAt ?? 0) < RESULT_TTL_MS;
};
