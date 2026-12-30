import { useData } from '@/app/data';
import { useQuery } from '@/db/useQuery';
import type { LinePreferences } from '@/domain/linePreferences';
import { linePreferencesOf } from './linePreferenceRows';

/** the active space's; undefined while they are read */
export function useLinePreferences(): LinePreferences | undefined {
  const { store, spaceId } = useData();
  return useQuery(store, () => linePreferencesOf(store, spaceId), [spaceId], undefined, `linePreferences:${spaceId}`);
}
