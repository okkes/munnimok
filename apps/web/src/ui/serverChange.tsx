import { useCallback, useEffect, useRef, useState } from 'react';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { v7 as uuidv7 } from 'uuid';
import type { ChangeOutcome } from '@/lib/serverChange';

/** what stands beside the button: `absent` and `arrived` are what the server's own state said of an unknown outcome */
export type ChangeSaid = 'refused' | 'notSent' | 'unknown' | 'absent' | 'arrived';

export interface ChangeAsked {
  /** names what the person wants: the same words are the same wish, asked again under the same key */
  intent: string;
  send: (key: string) => Promise<ChangeOutcome>;
  /** reads from the server whether the change is in its state; null where it could not say. Absent for a change that is
   *  harmless to do twice: pressing again is all there is to it */
  stands?: () => Promise<boolean | null>;
  /** the change is there: by its answer, or found afterwards */
  landed: () => unknown;
}

export interface ServerChange {
  said: ChangeSaid | null;
  busy: boolean;
  /** true once the change is known to be there */
  run: (asked: ChangeAsked) => Promise<boolean>;
  /** the person turned to something else */
  clear: () => void;
}

/** when an unknown outcome is looked up without a sign from the device; the last pause repeats */
export const changeTuning = { checkAfterMs: [4_000, 15_000, 60_000] };

const WORDS: Record<ChangeSaid, TranslationKey> = {
  refused: 'change.refused',
  notSent: 'change.notSent',
  unknown: 'change.unconfirmed',
  absent: 'change.absent',
  arrived: 'change.arrived',
};

/**
 * A change on the server that is not harmless to do twice. An answer that got lost is no failure: the server's state is
 * read as soon as it can be, and the change is sent again only once it is known not to be there.
 */
export function useServerChange(): ServerChange {
  const [said, setSaid] = useState<ChangeSaid | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<ChangeAsked | null>(null);
  const current = useRef<{ intent: string; key: string; open: ChangeAsked | null } | null>(null);
  const running = useRef(false);

  const settle = useCallback((next: ChangeSaid | null, asked: ChangeAsked | null) => {
    if (current.current) current.current.open = asked;
    setOpen(asked);
    setSaid(next);
  }, []);

  /** true: it is there now, and was told; false: it is not; null: still not known */
  const look = useCallback(
    async (asked: ChangeAsked): Promise<boolean | null> => {
      if (!asked.stands) return null;
      const wish = current.current;
      const there = await asked.stands().catch(() => null);
      // something else was asked, or another look settled it meanwhile
      if (there === null || current.current !== wish || wish?.open !== asked) return null;
      if (there) current.current = null;
      settle(there ? 'arrived' : 'absent', null);
      if (there) await asked.landed();
      return there;
    },
    [settle],
  );

  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout>;
    let round = 0;
    const soon = () => {
      const pauses = changeTuning.checkAfterMs;
      timer = setTimeout(() => void look(open).then(soon), pauses[Math.min(round++, pauses.length - 1)]);
    };
    const now = () => {
      if (document.visibilityState === 'visible') void look(open);
    };
    soon();
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', now);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', now);
      document.removeEventListener('visibilitychange', now);
    };
  }, [open, look]);

  const attempt = useCallback(
    async (asked: ChangeAsked): Promise<boolean> => {
      const before = current.current;
      if (before?.intent === asked.intent && before.open) {
        const there = await look(before.open);
        if (there !== false) return there === true;
      }
      if (current.current?.intent !== asked.intent) current.current = { intent: asked.intent, key: uuidv7(), open: null };
      const { key } = current.current;
      settle(null, null);
      const outcome = await asked.send(key);
      if (outcome === 'done') {
        current.current = null;
        await asked.landed();
        return true;
      }
      settle(outcome, outcome === 'unknown' && asked.stands ? asked : null);
      return false;
    },
    [look, settle],
  );

  const run = useCallback(
    async (asked: ChangeAsked): Promise<boolean> => {
      if (running.current) return false;
      running.current = true;
      setBusy(true);
      try {
        return await attempt(asked);
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [attempt],
  );

  const clear = useCallback(() => {
    current.current = null;
    settle(null, null);
  }, [settle]);

  return { said, busy, run, clear };
}

/** the words for a sheet that takes a text; nothing for a change that is there */
export const troubleSays = (t: ReturnType<typeof useLang>['t'], said: ChangeSaid | null): string | null => (said && said !== 'arrived' ? t(WORDS[said]) : null);

/** `troubleSays` for a step that has words of its own for a try that never left the device */
export const troubleSaysOr = (t: ReturnType<typeof useLang>['t'], said: ChangeSaid | null, neverLeft: TranslationKey): string | null =>
  said === 'notSent' ? t(neverLeft) : troubleSays(t, said);

/** `only`: a sheet shows what went wrong, the page behind it, once the sheet is gone, that the change is there */
export function ChangeNote({
  said,
  testId,
  only,
  className = '',
}: Readonly<{ said: ChangeSaid | null; testId: string; only?: 'trouble' | 'arrived'; className?: string }>) {
  const { t } = useLang();
  if (!said) return null;
  const arrived = said === 'arrived';
  if (only && (only === 'arrived') !== arrived) return null;
  if (arrived) {
    return (
      <output className={`block text-[12px] text-accent-deep ${className}`.trim()} data-testid={testId}>
        {t(WORDS[said])}
      </output>
    );
  }
  return (
    <p className={`text-[12px] leading-snug text-negative ${className}`.trim()} role="alert" data-testid={testId}>
      {t(WORDS[said])}
    </p>
  );
}
