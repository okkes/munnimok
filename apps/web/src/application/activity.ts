import type { Repo } from '@/db/repo';
import type { StorageBackend } from '@/db/backend';
import type { ActivityRow, EntityName } from '@/db/types';
import { useSession } from '@/app/session';
import { offlineProfileName } from '@/features/auth/offlineProfiles';
import { eventsOfSpace } from './eventStore';
import { reportError } from '@/lib/report';

// newest 200 rows or 90 days, whichever is smaller: the cap bounds sync payloads, the age bound keeps a dormant space
// from replaying stale history
export const ACTIVITY_CAP = 200;
export const ACTIVITY_MAX_AGE_DAYS = 90;

/** the actor's display name is frozen at write time, so every member's device renders it offline */
export interface ActivityFigures {
  detail2?: string;
  amountCents?: number;
  fromCents?: number;
}

async function record(store: StorageBackend, repo: Repo, spaceId: string, id: string, line: { kind: string; detail?: string } & ActivityFigures): Promise<void> {
  try {
    const profile = (await store.metaGet('profile'))?.value as { name?: string } | undefined;
    // actor: profile name, else the offline profile's; the sub lets other devices render "You"
    const identity = useSession.getState().identity;
    const actorName =
      profile?.name ?? (identity?.kind === 'offline' ? offlineProfileName(identity.profileId) : undefined);
    const { detail, ...rest } = line;
    await repo.upsert('activity', spaceId, id, {
      ...rest,
      ...(actorName ? { actorName } : {}),
      ...(identity?.kind === 'user' ? { actorSub: identity.sub } : {}),
      ...(detail ? { detail } : {}),
      at: new Date().toISOString(),
    });
    await pruneActivity(store, repo, spaceId);
  } catch (err) {
    // history is a nicety — it must never break the action it records
    reportError('activity.record', err);
  }
}

export async function logActivity(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  kind: string,
  detail?: string,
  figures?: ActivityFigures,
): Promise<void> {
  await record(store, repo, spaceId, repo.newId(), { kind, detail, ...figures });
}

/** a line under an id its writers can derive: every device of the space writes the same event as one line, and a
 *  later step can complete it (a scan is named once it is read) */
export async function logActivityAs(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  id: string,
  kind: string,
  detail?: string,
  figures?: ActivityFigures,
): Promise<void> {
  await record(store, repo, spaceId, id, { kind, detail, ...figures });
}

/** the line keeps its time and its actor; one already pruned stays gone, and one in a space this identity may not
 *  write stays as it was */
export async function completeActivity(store: StorageBackend, repo: Repo, id: string, detail: string | undefined): Promise<void> {
  try {
    const row = await store.get('activity', id);
    if (!detail || row?.deleted !== 0 || row.detail === detail || !repo.canWrite(row.spaceId)) return;
    await repo.upsert('activity', row.spaceId, id, { detail });
  } catch (err) {
    // history is a nicety — it must never break the action it records
    reportError('activity.complete', err);
  }
}

export async function logRowActivity(
  store: StorageBackend,
  repo: Repo,
  spaceId: string,
  table: EntityName,
  id: string,
  kind: string,
  name?: string,
): Promise<void> {
  try {
    const detail = name ?? ((await store.get(table, id)) as { name?: string } | undefined)?.name;
    await logActivity(store, repo, spaceId, kind, detail);
  } catch (err) {
    // history is a nicety — it must never break the action it records
    reportError('activity.rowName', err);
  }
}

/** a space's history: its own lines and those of every event it is in, newest first */
export async function spaceHistory(store: StorageBackend, spaceId: string): Promise<ActivityRow[]> {
  const scopes = (await eventsOfSpace(store, spaceId)).map((event) => event.spaceId);
  const lines = await Promise.all([spaceId, ...new Set(scopes)].map((id) => store.bySpace('activity', id)));
  return lines
    .flat()
    .filter((row) => row.deleted === 0)
    .sort((a, b) => b.at.localeCompare(a.at));
}

export async function pruneActivity(store: StorageBackend, repo: Repo, spaceId: string): Promise<void> {
  const rows = (await store.bySpace('activity', spaceId)).filter((r) => r.deleted === 0);
  const cutoff = new Date(Date.now() - ACTIVITY_MAX_AGE_DAYS * 86_400_000).toISOString();
  const oldestFirst = [...rows].sort((a, b) => a.at.localeCompare(b.at));
  const overCap = Math.max(0, rows.length - ACTIVITY_CAP);
  const excess = oldestFirst.filter((row, i) => i < overCap || row.at < cutoff);
  for (const row of excess) await repo.remove('activity', spaceId, row.id);
}
