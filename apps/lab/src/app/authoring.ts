import { useEffect, useState } from 'react';
import type { LabMe } from '../types';
import { getJson } from './api';
import type { Call } from './api';

/** whether this environment's lab has its tools for building a connector; until the API has said so, it has not */
export function useAuthoring(call: Call): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const me = await getJson<LabMe>(call, '/lab/me');
      if (alive) setOn(me !== null && me !== 'unreachable' && me.authoring === true);
    })();
    return () => {
      alive = false;
    };
  }, [call]);
  return on;
}
