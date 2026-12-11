import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import { eventScopeId } from '@/domain/eventIds';
import { logRowActivity } from './activity';
import { eventsOfSpace, removeEventFromSpace, saveEvent } from './eventStore';
import type { EventFields } from './eventStore';
import type { EventRow } from '@/db/types';

export function useEvents(): EventRow[] | undefined {
  const { store, spaceId } = useData();
  return useQuery(
    store,
    async () => {
      const rows = await eventsOfSpace(store, spaceId);
      rows.sort((a, b) => (a.archived ?? 0) - (b.archived ?? 0) || (b.from ?? '').localeCompare(a.from ?? '') || a.name.localeCompare(b.name));
      return rows;
    },
    [spaceId],
    undefined,
    `events:${spaceId}`, // #361: remount cache
  );
}

export interface EventOps {
  save: (id: string | null, fields: EventFields) => Promise<string>;
  remove: (id: string) => Promise<void>;
}

export function useEventOps(): EventOps {
  const { store, repo, spaceId } = useData();
  return {
    save: async (id, fields) => {
      const rowId = await saveEvent(repo, spaceId, id, fields);
      // the event's history is its scope's: every space it is in shows it
      void logRowActivity(store, repo, eventScopeId(rowId), 'eventInfo', rowId, id ? 'eventEdit' : 'eventAdd', fields.name);
      return rowId;
    },
    remove: async (id) => {
      // the space keeps this line: the scope goes with the event's last space
      await logRowActivity(store, repo, spaceId, 'eventInfo', id, 'eventRemove');
      await removeEventFromSpace(repo, id, spaceId);
    },
  };
}
