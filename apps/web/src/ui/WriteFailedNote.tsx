import { useCallback, useState } from 'react';
import { useLang } from '@/i18n';
import { reportError } from '@/lib/report';

/** A change the person asked for that did not land, said where they acted. Only for a write that runs as one set:
 *  the line promises that nothing of it was kept, so trying again is safe */
export function WriteFailedNote({ show, testId, className = '' }: Readonly<{ show: boolean; testId: string; className?: string }>) {
  const { t } = useLang();
  if (!show) return null;
  return (
    <p className={`px-1 text-[12px] leading-snug text-negative ${className}`.trim()} role="alert" data-testid={testId}>
      {t('common.notSaved')}
    </p>
  );
}

export interface WriteFailure {
  /** the last write run through `run` failed; the next `run` clears it */
  failed: boolean;
  /** runs a write the person asked for; false: it failed, monitoring has it under the scope and `failed` is up */
  run: (write: () => Promise<unknown>) => Promise<boolean>;
}

/** the state behind `WriteFailedNote`: one per place the person acts */
export function useWriteFailure(scope: string): WriteFailure {
  const [failed, setFailed] = useState(false);
  const run = useCallback(
    async (write: () => Promise<unknown>): Promise<boolean> => {
      setFailed(false);
      try {
        await write();
        return true;
      } catch (err) {
        reportError(scope, err);
        setFailed(true);
        return false;
      }
    },
    [scope],
  );
  return { failed, run };
}
