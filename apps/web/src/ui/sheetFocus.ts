/** The keyboard's Tab order while a sheet is open: the sheet on top, round and round, and nothing under it. */
import { nearestScrollport } from '@/lib/viewport';

const STOPS = 'a[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable="true"], [tabindex]';
const AIR_PX = 16;

type Stop = HTMLElement | SVGElement;

const isStop = (el: Stop): boolean =>
  el.tabIndex >= 0 &&
  !el.matches(':disabled, input[type="hidden"]') &&
  !el.closest('[inert]') &&
  // engines from before this call: a hidden control is no more than one Tab that goes nowhere
  (typeof el.checkVisibility !== 'function' || el.checkVisibility({ visibilityProperty: true }));

const stopsIn = (panel: HTMLElement): Stop[] => [...panel.querySelectorAll<Stop>(STOPS)].filter(isStop);

/** something shown over the sheet (a full-screen picture, a notice) keeps its own keyboard */
function standsAbove(el: Element, zIndex: number): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.position === 'fixed' && Number(style.zIndex) > zIndex) return true;
  }
  return false;
}

/** WebKit's focus() can leave a control half out of its scroll area; that area alone moves, never the sheet around it */
function reveal(el: Stop): void {
  const port = el instanceof HTMLElement ? nearestScrollport(el) : null;
  if (!port) return;
  const box = el.getBoundingClientRect();
  const view = port.getBoundingClientRect();
  if (box.top < view.top) port.scrollTop -= view.top - box.top + AIR_PX;
  else if (box.bottom > view.bottom) port.scrollTop += box.bottom - view.bottom + AIR_PX;
}

function land(next: Stop | undefined): void {
  if (!next) return;
  next.focus();
  reveal(next);
  // as the browser's own Tab does on a text field
  if (next instanceof HTMLInputElement) next.select();
}

/** the control after `from` (or before it), round the ends; from anywhere outside the sheet its first, or its last */
function moveOn(stops: readonly Stop[], from: Element | null, backwards: boolean): void {
  const at = stops.indexOf(from as Stop);
  const step = backwards ? -1 : 1;
  const edge = backwards ? stops.at(-1) : stops[0];
  land(at < 0 ? edge : stops[(at + step + stops.length) % stops.length]);
}

/** where the keyboard last stood in the sheet; its neighbours keep the place once the control itself is gone */
interface Stood {
  el: Element;
  before: Stop | undefined;
  after: Stop | undefined;
}

/** the step from where the keyboard last stood: a control that went away with the focus on it must not send Tab back to the top */
function resume(stops: readonly Stop[], stood: Stood | null, backwards: boolean): void {
  const holds = (el: Element | undefined): el is Stop => el !== undefined && stops.includes(el as Stop);
  const [behind, ahead] = backwards ? [stood?.after, stood?.before] : [stood?.before, stood?.after];
  if (holds(stood?.el)) moveOn(stops, stood.el, backwards);
  else if (holds(behind)) moveOn(stops, behind, backwards);
  else if (holds(ahead)) land(ahead);
  else moveOn(stops, null, backwards);
}

/** the focus is on nothing: what it stood on is gone, or an empty spot was pressed */
const nowhere = (el: Element | null): boolean => el === null || el === document.body || el === document.documentElement;

export interface HeldPanel {
  panel: HTMLElement;
  zIndex: number;
}

/** keeps Tab in the panel `top` names (null: this sheet is not the one on top, or stands down); returns the undo */
export function holdTab(top: () => HeldPanel | null): () => void {
  /** the control a Tab the browser carries out left from; `landed` once that Tab reached a control of the sheet */
  let left: { from: Element | null; backwards: boolean; landed: boolean } | null = null;
  let stood: Stood | null = null;
  const release = () => {
    left = null;
  };
  const outside = ({ panel, zIndex }: HeldPanel, el: Element | null) => el !== null && !panel.contains(el) && !standsAbove(el, zIndex);

  const onKeyDown = (e: KeyboardEvent) => {
    release();
    if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const held = top();
    if (!held) return;
    const active = document.activeElement;
    const stops = stopsIn(held.panel);
    const atEdge = active !== null && active === stops.at(e.shiftKey ? 0 : -1);
    if (atEdge || outside(held, active)) {
      e.preventDefault();
      if (nowhere(active)) resume(stops, stood, e.shiftKey);
      else moveOn(stops, active, e.shiftKey);
      return;
    }
    left = { from: active, backwards: e.shiftKey, landed: false };
  };
  // the browser's Tab can end on nothing: the control it went to was taken away as the one it left lost the focus
  const onKeyUp = () => {
    const tabbed = left;
    release();
    const held = top();
    if (tabbed && held && nowhere(document.activeElement)) resume(stopsIn(held.panel), stood, tabbed.backwards);
  };
  const remember = (panel: HTMLElement, el: Element) => {
    const stops = stopsIn(panel);
    const at = stops.indexOf(el as Stop);
    if (at >= 0) stood = { el, before: stops[at - 1], after: stops[at + 1] };
  };
  // Safari's Tab passes over buttons and links, so it can leave from a field that is not the sheet's last control
  const onFocusIn = (e: FocusEvent) => {
    const held = top();
    const target = e.target instanceof Element ? e.target : null;
    if (held && target && held.panel.contains(target)) {
      remember(held.panel, target);
      if (left) left.landed = true;
      return;
    }
    const tabbed = left;
    release();
    if (held && tabbed && !tabbed.landed && outside(held, target)) moveOn(stopsIn(held.panel), tabbed.from, tabbed.backwards);
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', release, true);
  document.addEventListener('focusin', onFocusIn);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('pointerdown', release, true);
    document.removeEventListener('focusin', onFocusIn);
  };
}
