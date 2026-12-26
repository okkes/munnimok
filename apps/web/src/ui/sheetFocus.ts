/** The keyboard's Tab order while a sheet is open: the sheet on top, round and round, and nothing under it. */

const STOPS = 'a[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable="true"], [tabindex]';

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

/** the control after `from` (or before it), round the ends; from anywhere outside the sheet its first, or its last */
function moveOn(stops: readonly Stop[], from: Element | null, backwards: boolean): void {
  const at = stops.indexOf(from as Stop);
  const step = backwards ? -1 : 1;
  const edge = backwards ? stops.at(-1) : stops[0];
  const next = at < 0 ? edge : stops[(at + step + stops.length) % stops.length];
  next?.focus();
  // as the browser's own Tab does on a text field
  if (next instanceof HTMLInputElement) next.select();
}

export interface HeldPanel {
  panel: HTMLElement;
  zIndex: number;
}

/** keeps Tab in the panel `top` names (null: this sheet is not the one on top, or stands down); returns the undo */
export function holdTab(top: () => HeldPanel | null): () => void {
  /** the control a Tab the browser carries out left from */
  let left: { from: Element | null; backwards: boolean } | null = null;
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
      moveOn(stops, active, e.shiftKey);
      return;
    }
    left = { from: active, backwards: e.shiftKey };
  };
  // Safari's Tab passes over buttons and links, so it can leave from a field that is not the sheet's last control
  const onFocusIn = (e: FocusEvent) => {
    if (left === null || !(e.target instanceof Element)) return;
    const { from, backwards } = left;
    release();
    const held = top();
    if (held && outside(held, e.target)) moveOn(stopsIn(held.panel), from, backwards);
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', release);
  window.addEventListener('pointerdown', release, true);
  document.addEventListener('focusin', onFocusIn);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', release);
    window.removeEventListener('pointerdown', release, true);
    document.removeEventListener('focusin', onFocusIn);
  };
}
