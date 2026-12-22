import { useCallback, useRef } from 'react';

/** A second tap while the first write is under way starts nothing: a save that mints its row's id would write the row twice. */
export function useSingleFlight(): (write: () => Promise<void>) => Promise<void> {
  const busy = useRef(false);
  return useCallback(async (write: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await write();
    } finally {
      busy.current = false;
    }
  }, []);
}
