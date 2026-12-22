const DAY_MS = 86_400_000;

/** whole days between a yyyy-mm-dd date and now; 0 when there is no date */
export const daysSince = (date: string | null | undefined, now: number = Date.now()): number =>
  date ? Math.floor((now - new Date(date).getTime()) / DAY_MS) : 0;
