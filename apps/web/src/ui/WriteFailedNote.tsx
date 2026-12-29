import { useCallback, useEffect, useRef, useState } from 'react';
import type { FocusEvent, MouseEvent } from 'react';
import { useRouter } from '@tanstack/react-router';
import type { AnyRouter, HistoryLocation, RouterHistory } from '@tanstack/react-router';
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

export interface FormSave {
  /** the last save of this opening failed; the next one clears it, and so does opening the form on something else */
  failed: boolean;
  /**
   * Awaits `write` and calls `landed` (the close, the way back) only once it is on the device; a second press meanwhile
   * starts nothing. A write that finds the form not ready answers false: nothing was written and the form says why itself.
   */
  save: <T>(write: () => Promise<T | false>, landed: (written: T) => unknown) => Promise<void>;
}

/** what the field holds at this moment */
export interface SelfSavingField {
  /** what the form is open on: `useFormFill`'s opening */
  openOn: unknown;
  /** what the field shows and what is stored, both in the form they are stored in: they differ while something waits */
  text: string;
  stored: string;
  /** writes `text`; null while it cannot be stored (a name left blank) */
  write: (() => Promise<unknown>) | null;
  /** `text` is on the device; `staying`: the person is still on the page or in the sheet */
  landed: (staying: boolean) => void;
  /** lets what was typed go, back to what is stored */
  startOver: () => void;
  /** the sheet the field sits in, where it sits in one */
  sheet?: { open: boolean; close: () => void };
}

export interface FieldSave {
  failed: boolean;
  /** whether the sheet shows: it goes at once when it is left, and comes back when the write that was still under way failed */
  open: boolean;
  /** the person left the field */
  blur: (event?: FocusEvent) => void;
  /** the person closes the sheet */
  leave: () => void;
  /** after a failure: writes again, and goes where the person was going */
  retry: () => void;
  /** after a failure: lets the text go, and goes where the person was going */
  discard: () => void;
}

interface FieldRun {
  /** asked for again while it ran: what is typed by then is written too */
  again: boolean;
  leaving: boolean;
  done: Promise<boolean>;
}

interface LandedText {
  openOn: unknown;
  text: string;
  /** what the field was told is stored when it landed: until that moves, the landed text is the newer one */
  over: string;
}

const FIELD_ACTIONS = 'data-field-save';

const fromFieldActions = (event: FocusEvent | undefined): boolean =>
  event?.relatedTarget instanceof Element && event.relatedTarget.closest(`[${FIELD_ACTIONS}]`) !== null;

const entryOf = (location: HistoryLocation): number => (location.state as { __TSR_index?: number }).__TSR_index ?? 0;

/** takes a held step again, past the field that held it and through any other that has something waiting */
function takeStep(history: RouterHistory, action: string, from: HistoryLocation, to: HistoryLocation): void {
  if (action === 'PUSH') history.push(to.href, to.state);
  else if (action === 'REPLACE') history.replace(to.href, to.state);
  else history.go(entryOf(to) - entryOf(from));
}

/**
 * A field that saves by itself, on a page or in a sheet. Leaving waits for the write on the device, never for the server;
 * a write that failed holds the leave until the person tries again or lets the text go (`FieldSaveNote`). In a sheet
 * give it `dirty={failed}`, so closing over the note asks first.
 */
export function useFieldSave(scope: string, field: SelfSavingField): FieldSave {
  // a field drawn without a router (a test, a page before the app) has no way out to hold
  const router = useRouter<AnyRouter>({ warn: false }) as AnyRouter | undefined;
  const now = useRef(field);
  now.current = field;
  const run = useRef<FieldRun | null>(null);
  const landedText = useRef<LandedText | null>(null);
  const letGo = useRef<{ openOn: unknown } | null>(null);
  const held = useRef<{ close?: () => void; go?: () => void }>({});
  const [failedOn, setFailedOn] = useState<{ openOn: unknown } | null>(null);
  const [leftOn, setLeftOn] = useState<{ openOn: unknown } | null>(null);
  const failed = failedOn !== null && Object.is(failedOn.openOn, field.openOn);
  const leaving = leftOn !== null && Object.is(leftOn.openOn, field.openOn);

  const waits = useCallback((): boolean => {
    const { openOn, text, stored, write } = now.current;
    if (write === null || (letGo.current && Object.is(letGo.current.openOn, openOn))) return false;
    const landed = landedText.current;
    const fresh = landed && Object.is(landed.openOn, openOn) && landed.over === stored;
    return text !== (fresh ? landed.text : stored);
  }, []);

  const writeOnce = useCallback(
    async (mine: FieldRun): Promise<boolean> => {
      const { openOn, text, write } = now.current;
      try {
        await write?.();
      } catch (err) {
        reportError(scope, err);
        setFailedOn({ openOn });
        return false;
      }
      const { current } = now;
      landedText.current = { openOn, text, over: current.stored };
      if (Object.is(current.openOn, openOn) && current.text === text) current.landed(!mine.leaving);
      return true;
    },
    [scope],
  );

  /** one write at a time, so an older text never lands on a newer one; true once nothing waits any more */
  const settle = useCallback(
    (leave: boolean): Promise<boolean> => {
      if (run.current) {
        run.current.again = true;
        run.current.leaving ||= leave;
        return run.current.done;
      }
      if (!waits()) return Promise.resolve(true);
      const mine: FieldRun = { again: true, leaving: leave, done: Promise.resolve(true) };
      run.current = mine;
      setFailedOn(null);
      mine.done = (async () => {
        try {
          while ((mine.again || mine.leaving) && waits()) {
            mine.again = false;
            if (!(await writeOnce(mine))) return false;
          }
          return true;
        } finally {
          run.current = null;
        }
      })();
      return mine.done;
    },
    [waits, writeOnce],
  );

  const waiting = waits();
  const history: RouterHistory | undefined = router?.history;
  useEffect(() => {
    if (!history || !waiting) return;
    return history.block({
      enableBeforeUnload: false,
      blockerFn: async ({ currentLocation, nextLocation, action }) => {
        // a sheet's own entry stands on the same address: the field is not left by it
        if (currentLocation.href === nextLocation.href || (await settle(true))) return false;
        held.current.go = () => takeStep(history, action, currentLocation, nextLocation);
        return true;
      },
    });
  }, [history, waiting, settle]);

  // a tab that is closed cannot be held: the write starts while there still is a page to start it
  useEffect(() => {
    if (!waiting) return;
    const save = () => void settle(false);
    const onHidden = () => {
      if (document.visibilityState === 'hidden') save();
    };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [waiting, settle]);

  // the field taken away without a leave (its row closed, the screen redrawn without it)
  useEffect(() => () => void settle(true), [settle]);

  const goOn = () => {
    const { close, go } = held.current;
    held.current = {};
    close?.();
    go?.();
  };
  const blur = (event?: FocusEvent) => {
    if (fromFieldActions(event)) return;
    held.current = {};
    setLeftOn(null);
    void settle(false);
  };
  const discard = () => {
    letGo.current = { openOn: field.openOn };
    setFailedOn(null);
    field.startOver();
    goOn();
  };
  const leave = () => {
    const close = () => now.current.sheet?.close();
    if (failed) {
      held.current.close = close;
      discard();
      return;
    }
    if (!run.current && !waits()) {
      close();
      return;
    }
    const { openOn } = field;
    held.current = {};
    setLeftOn({ openOn });
    void settle(true).then((stored) => {
      if (!Object.is(now.current.openOn, openOn)) return;
      if (stored) close();
      else held.current.close = close;
    });
  };
  const retry = () => {
    void settle(Boolean(held.current.close ?? held.current.go)).then((stored) => {
      if (stored) goOn();
    });
  };
  return { failed, open: field.sheet?.open === true && (!leaving || failed), blur, leave, retry, discard };
}

/** the field keeps the focus while an action is pressed: leaving it would write the text the person is about to let go */
const keepFocus = (event: MouseEvent) => event.preventDefault();

const FIELD_ACTION = 'm-tap min-h-11 border-none bg-transparent px-1 text-[13px] font-semibold';

/** under a field that saves by itself: its write failed, and what the person can do about it */
export function FieldSaveNote({ save, testId, className = '' }: Readonly<{ save: FieldSave; testId: string; className?: string }>) {
  const { t } = useLang();
  const { failed, retry, discard } = save;
  const note = useRef<HTMLDivElement>(null);
  // the leave it holds was pressed elsewhere on the page
  useEffect(() => {
    if (failed) note.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [failed]);
  if (!failed) return null;
  return (
    <div ref={note} className={className} {...{ [FIELD_ACTIONS]: '' }}>
      <WriteFailedNote show testId={testId} />
      <div className="flex flex-wrap gap-x-5">
        <button type="button" data-testid={`${testId}-retry`} onMouseDown={keepFocus} onClick={retry} className={`${FIELD_ACTION} text-accent-deep`}>
          {t('common.tryAgain')}
        </button>
        <button type="button" data-testid={`${testId}-discard`} onMouseDown={keepFocus} onClick={discard} className={`${FIELD_ACTION} text-negative`}>
          {t('sheet.discardConfirm')}
        </button>
      </div>
    </div>
  );
}

/** The one way a form saves, for every form a person fills in. `openOn` is what it is open on: `useFormFill`'s opening, or whether it is open */
export function useFormSave(scope: string, openOn: unknown): FormSave {
  const [at, setAt] = useState({ openOn, turn: 0 });
  const turn = Object.is(at.openOn, openOn) ? at.turn : at.turn + 1;
  if (turn !== at.turn) setAt({ openOn, turn });
  const now = useRef(turn);
  now.current = turn;
  const [failedIn, setFailedIn] = useState<number | null>(null);
  const savingIn = useRef<number | null>(null);
  const save = useCallback(
    async <T,>(write: () => Promise<T | false>, landed: (written: T) => unknown): Promise<void> => {
      const madeIn = now.current;
      if (savingIn.current === madeIn) return;
      savingIn.current = madeIn;
      setFailedIn(null);
      const written = await write()
        .catch((err: unknown) => {
          reportError(scope, err);
          setFailedIn(madeIn);
          return false as const;
        })
        .finally(() => {
          if (savingIn.current === madeIn) savingIn.current = null;
        });
      // the close belongs to the opening the write was made in: a form opened again meanwhile stays
      if (written !== false && now.current === madeIn) await landed(written);
    },
    [scope],
  );
  return { failed: failedIn === turn, save };
}
