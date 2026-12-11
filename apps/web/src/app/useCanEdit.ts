import { useMemo, useSyncExternalStore } from 'react';
import { eventLinks } from '@/application/eventStore';
import { useQuery } from '@/db/useQuery';
import { eventScopeId } from '@/domain/eventIds';
import type { SpaceRole } from '@/sync/spaceAccess';
import { useData } from './data';

/** #505: every space's role as the server last named it */
export function useSpaceRoles(): Readonly<Record<string, SpaceRole>> {
  const { access } = useData();
  return useSyncExternalStore(access.subscribe, access.snapshot);
}

export function useReadOnlySpaceIds(): ReadonlySet<string> {
  const roles = useSpaceRoles();
  return useMemo(() => new Set(Object.keys(roles).filter((id) => roles[id] === 'reader')), [roles]);
}

/** #505: this identity's role in the space as the server last named it — undefined while unnamed (writable) */
export function useSpaceRole(spaceId: string | undefined): SpaceRole | undefined {
  const roles = useSpaceRoles();
  return spaceId ? roles[spaceId] : undefined;
}

/** #505: false where the identity only reads; the Repo refuses such writes anyway, this keeps the door from being offered */
export function useCanEdit(spaceId?: string): boolean {
  const { spaceId: active } = useData();
  return useSpaceRole(spaceId ?? active) !== 'reader';
}

/** an event is changed by a writer of ANY of its spaces, whichever space it is looked at from: its scope's role as the
 *  server named it; before the server named one, a writer of one of its spaces (or of none yet: the event is being made) */
export function useCanEditEvent(eventId: string | undefined): boolean {
  const { store } = useData();
  const roles = useSpaceRoles();
  const named = eventId ? roles[eventScopeId(eventId)] : undefined;
  const linked = useQuery(store, async () => (eventId && !named ? (await eventLinks(store, eventId)).map((link) => link.linkedSpaceId) : []), [eventId, named]);
  if (!eventId) return false;
  if (named) return named !== 'reader';
  if (!linked) return false;
  return linked.length === 0 || linked.some((spaceId) => roles[spaceId] !== 'reader');
}
