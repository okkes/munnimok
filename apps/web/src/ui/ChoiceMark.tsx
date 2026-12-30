import type { InputHTMLAttributes } from 'react';
import { Icon } from './Icon';
import type { TickState } from './TickBox';

const tickOf = (on: boolean | TickState): TickState => {
  if (typeof on === 'string') return on;
  return on ? 'checked' : 'off';
};

/** The one drawing of a choice's mark: a square says several can be picked, a round one exactly one (#856).
 *  Hidden from a screen reader, so the control around it must state what is picked. */
export function ChoiceMark(props: Readonly<{ of: 'several'; on: boolean | TickState } | { of: 'one'; on: boolean }>) {
  const tick = tickOf(props.on);
  if (props.of === 'one') {
    return (
      <span aria-hidden data-mark="one" data-tick={tick} className="inline-flex shrink-0">
        <Icon name={props.on ? 'radiobox-marked' : 'radiobox-blank'} size={20} color={props.on ? 'var(--m-accent)' : 'var(--m-ink-3)'} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      data-mark="several"
      data-tick={tick}
      // the empty box lets its ground through: a control no larger than the mark shows its focus ring there
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-[1.5px] ${
        tick === 'off' ? 'border-ink-3 bg-transparent' : 'border-accent bg-accent text-on-brand'
      }`}
    >
      {tick === 'checked' && <Icon name="check" size={14} />}
      {tick === 'half' && <Icon name="minus" size={14} />}
    </span>
  );
}

/** For a mark that stands beside a row with a press of its own (the row opens, or is a button itself): as high as the
 *  row and 44 px wide, with no dead strip between the two. Any other row with a mark is one control as a whole; the
 *  stylesheet holds both to 44 px. */
export const MARK_TARGET = 'm-tap flex w-11 shrink-0 items-center justify-center self-stretch border-none bg-transparent p-0';

/** a checkbox that wears the mark; the real box lies over it unseen, so a tap, a label and the keyboard reach it as ever.
 *  It reaches past the mark to 44 px, for the rows whose own press does something else */
export function TickInput({ checked, ...input }: Readonly<Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className' | 'checked'> & { checked: boolean }>) {
  return (
    <span className="relative inline-flex shrink-0 rounded-md has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent">
      <input {...input} type="checkbox" data-quiet-focus checked={checked} className="absolute -inset-3 m-0 h-11 w-11 opacity-0" />
      <ChoiceMark of="several" on={checked} />
    </span>
  );
}
