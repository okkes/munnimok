import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, InputHTMLAttributes, MouseEvent } from 'react';
import { useLang } from '@/i18n';
import type { Lang, TFunc } from '@/i18n';
import { minorUnits, statesNoCurrency } from '@/domain/currency';
import { leaveAmount, typeAmount } from '@/lib/amountTyping';
import type { AmountEntry } from '@/lib/amountTyping';
import { amountProblem } from '@/lib/amountProblem';
import { amountPlaceholder, centsToInput, evalAmountCents, fmtCents, openTwoWays, settledTwoWays } from '@/lib/money';
import { blockerRing } from '@/ui/FormBlockerNote';

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'inputMode' | 'value' | 'onChange' | 'step' | 'min' | 'max' | 'aria-label' | 'aria-invalid' | 'aria-describedby'
> & {
  value: string;
  onValue: (text: string) => void;
  currency: string;
  entry: AmountEntry;
  /** the field's name: the currency code is part of it, so a screen reader hears both */
  label: string;
  testId: string;
  /** a save was tried and this amount stopped it: what is wrong stands under the field, or is the form's to say (`amountSays`) */
  invalid?: boolean;
  /** hidden like a password while the person hides their amounts */
  masked?: boolean;
  /** false where the screen shows the currency in its own way; the field's accessible name keeps it */
  showCode?: boolean;
  /** layout of the whole field (width, margin); className styles the input itself */
  wrapClassName?: string;
};

/** a refused key puts the old text back, which sends the caret to the end: it goes back to where the key was typed */
function keepCaret(field: HTMLInputElement): void {
  const fromEnd = field.value.length - (field.selectionStart ?? field.value.length);
  queueMicrotask(() => {
    const at = Math.max(0, field.value.length - fromEnd);
    if (document.activeElement === field) field.setSelectionRange(at, at);
  });
}

const decimalsNote = (t: TFunc, code: string): string => {
  const decimals = minorUnits(code);
  return decimals === 0 ? t('form.amountNoDecimals', { currency: code }) : t('form.amountMaxDecimals', { currency: code, n: decimals });
};

/** a pick writes the text itself: the field left first would only keep the open one */
const keepFocus = (event: MouseEvent) => event.preventDefault();

export interface TwoWaysChoice {
  way: 'fraction' | 'grouped';
  label: string;
  /** the field's text once it is picked */
  text: string;
}

/** the text reads two ways and only the person knows which: both, written out, to pick from */
export function TwoWays({ choices, testId, id, onPick }: Readonly<{ choices: readonly TwoWaysChoice[]; testId: string; id: string; onPick: (text: string) => void }>) {
  const { t } = useLang();
  return (
    <div data-testid={`two-ways-${testId}`} className="px-1 pt-1">
      <p id={id} className="text-[12px] leading-snug text-negative">
        {t('form.amountTwoWays')}
      </p>
      <div className="flex flex-wrap gap-x-4">
        {choices.map(({ way, label, text }) => (
          <button
            key={way}
            type="button"
            data-testid={`two-ways-${testId}-${way}`}
            onMouseDown={keepFocus}
            onClick={() => onPick(text)}
            className="m-tap m-num min-h-11 border-none bg-transparent p-0 text-[13px] font-semibold text-accent-deep"
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function amountWays(value: string, currency: string, lang: Lang): TwoWaysChoice[] {
  const open = openTwoWays(value, currency, lang);
  if (!open) return [];
  return (['fraction', 'grouped'] as const).map((way) => ({
    way,
    label: fmtCents(open[way], currency, lang),
    text: value.replace(open.token, centsToInput(open[way], currency, lang)),
  }));
}

/** what the field has to say about its text: the one note that refuses it, or what a text that could be read two ways was read as */
function readingOf(
  value: string,
  { code, lang, entry, invalid, masked, settledAs }: Readonly<{ code: string; lang: Lang; entry: Props['entry']; invalid: boolean; masked: boolean; settledAs: string | null }>,
) {
  const problem = amountProblem(value, { currency: code, lang, entry, allows: 'anySign' });
  const tooFine = problem === 'tooFine';
  const open = problem === 'twoWays';
  const settled = problem === null && (settledAs === value || settledTwoWays(value, code, lang));
  const readAs = settled && !masked ? evalAmountCents(value, code, lang) : null;
  // said while typing only of digits that make no number: a sum, a sign or a lone mark may still become one
  const unreadable = problem === 'unreadable' && (invalid || (entry === 'decimal' && /\d/u.test(value)));
  return { tooFine, open, settled, readAs, unreadable, refused: tooFine || unreadable || open };
}

/** the ids of the notes that stand, in the order they are drawn, for the field to point at */
const noteIds = (noteId: string, standing: Readonly<Record<string, boolean>>): string =>
  Object.entries(standing)
    .filter(([, stands]) => stands)
    .map(([name]) => `${noteId}-${name}`)
    .join(' ');

/**
 * The one field a money amount is typed in, the same way everywhere (`lib/amountTyping`). A currency that changes under a typed amount keeps the text as typed and
 * says so: the text is read in the currency shown beside it, never rescaled, and a fraction it cannot hold stays visible
 * as invalid instead of being cut.
 */
export function AmountInput({
  value,
  onValue,
  currency,
  entry,
  label,
  testId,
  invalid = false,
  masked = false,
  showCode = true,
  wrapClassName = '',
  className = '',
  placeholder,
  onBlur,
  ...rest
}: Readonly<Props>) {
  const { t, lang } = useLang();
  const code = currency.trim().toUpperCase();
  // the bank's word for "no currency" is nothing a person reads: such an amount stands without a code
  const named = !statesNoCurrency(code);
  const codeShown = named && showCode;
  const noteId = useId();
  const [shown, setShown] = useState(code);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  // what the person typed is put in the language's form as they leave the field; a text they only looked at stays
  const typed = useRef(false);
  // the text left in the field in place of one that could be read two ways: what that was read as stays said
  const [settledAs, setSettledAs] = useState<string | null>(null);
  // adjusted while rendering, so the note comes with the very render that shows the new code
  if (shown !== code) {
    setShown(code);
    setSwitchedTo(value === '' ? null : code);
  }
  const { tooFine, open, settled, readAs, unreadable, refused } = readingOf(value, { code, lang, entry, invalid, masked, settledAs });

  const change = (e: ChangeEvent<HTMLInputElement>) => {
    setSwitchedTo(null);
    const next = typeAmount(entry, value, e.target.value, code, lang);
    if (next !== e.target.value) keepCaret(e.target);
    if (next === value) return;
    typed.current = true;
    setSettledAs(null);
    onValue(next);
  };
  const leave = () => {
    if (!typed.current) return;
    typed.current = false;
    const next = leaveAmount(entry, value, code, lang);
    if (settled) setSettledAs(next);
    if (next !== value) onValue(next);
  };

  const refusal = useRef<HTMLDivElement>(null);
  const stoppedSave = invalid && refused;
  // #195: the save that was refused brings what refused it into view
  useEffect(() => {
    if (stoppedSave) refusal.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [stoppedSave]);
  const notes = noteIds(noteId, { switched: !!switchedTo, decimals: tooFine, unreadable, 'two-ways': open, 'read-as': readAs !== null });
  return (
    <div className={wrapClassName}>
      <div className="relative">
        <input
          {...rest}
          data-testid={testId}
          type={masked ? 'password' : 'text'}
          inputMode="decimal"
          value={value}
          placeholder={placeholder ?? amountPlaceholder(code, lang)}
          aria-label={named ? `${label} (${code})` : label}
          aria-invalid={invalid || refused}
          aria-describedby={notes || undefined}
          onChange={change}
          onBlur={(e) => {
            leave();
            onBlur?.(e);
          }}
          className={`${className}${codeShown ? ' pr-14' : ''}${refused && !invalid ? blockerRing(true) : ''}`}
        />
        {/* the field's own id stays a prefix of nothing else, so a query for its rows finds the field alone */}
        {codeShown && (
          <span
            aria-hidden="true"
            data-testid={`currency-of-${testId}`}
            className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-[12px] text-ink-3"
          >
            {code}
          </span>
        )}
      </div>
      {switchedTo && (
        <output id={`${noteId}-switched`} data-testid={`switched-${testId}`} className="block px-1 pt-1 text-[12px] leading-snug text-ink-3">
          {t('form.amountNowIn', { currency: switchedTo })}
        </output>
      )}
      {readAs !== null && (
        <output id={`${noteId}-read-as`} data-testid={`read-as-${testId}`} className="block px-1 pt-1 text-[12px] leading-snug text-ink-3">
          {t('form.amountReadAs', { amount: fmtCents(readAs, code, lang) })}
        </output>
      )}
      <div ref={refusal}>
        {tooFine && (
          <p id={`${noteId}-decimals`} data-testid={`decimals-${testId}`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
            {decimalsNote(t, code)}
          </p>
        )}
        {unreadable && (
          <p id={`${noteId}-unreadable`} data-testid={`unreadable-${testId}`} className="px-1 pt-1 text-[12px] leading-snug text-negative">
            {t('form.amountUnreadable')}
          </p>
        )}
        {open && <TwoWays id={`${noteId}-two-ways`} choices={amountWays(value, code, lang)} testId={testId} onPick={onValue} />}
      </div>
    </div>
  );
}
