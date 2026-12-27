import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject, UIEvent } from 'react';

export type SearchCollapse = {
  slotRef: RefObject<HTMLDivElement | null>;
  faceRef: RefObject<HTMLDivElement | null>;
  onListScroll: (e: UIEvent<HTMLElement>) => void;
  reveal: () => void;
};

// the ride-along search moves 1:1 with the scroll, no animation or thresholds (#273). It never changes a height:
// folded as a box above the list it grew the scroller while that scrolled, and the rows travelled twice as far (#859)
export function useSearchCollapse(): SearchCollapse {
  const slotRef = useRef<HTMLDivElement>(null);
  const faceRef = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  /** how much of the field is drawn back over the list, in px */
  const shown = useRef(0);

  // written straight to the element: a state here would draw the whole list again on every frame of a scroll
  const draw = (px: number) => {
    shown.current = px;
    if (faceRef.current) faceRef.current.style.transform = px > 0 ? `translateY(${px}px)` : '';
  };
  const heightOf = () => slotRef.current?.offsetHeight ?? 0;

  const onListScroll = (e: UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const top = el.scrollTop;
    // rubber band: bounce frames at either end are no scroll of the list
    if (top < 0 || top > el.scrollHeight - el.clientHeight) return;
    const delta = top - lastTop.current;
    lastTop.current = top;
    // never more than the list has scrolled: near its head the field's own place is in view and takes over
    draw(Math.max(0, Math.min(heightOf(), top, shown.current - delta)));
  };

  /** a field that takes the focus while it is away comes back whole */
  const reveal = () => {
    const scroller = slotRef.current?.parentElement;
    if (scroller) draw(Math.max(0, Math.min(heightOf(), scroller.scrollTop)));
  };

  return { slotRef, faceRef, onListScroll, reveal };
}

/**
 * The first child of the scroller whose `onScroll` is the collapse's `onListScroll`. It scrolls away with the first rows
 * as part of the list, waits just above the scroller's edge, and is drawn back over the rows on a scroll up.
 */
export function CollapsingSearch({
  collapse,
  children,
  className = '',
  testId,
}: Readonly<{ collapse: SearchCollapse; children: ReactNode; className?: string; testId?: string }>) {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = collapse.slotRef.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [collapse.slotRef]);
  return (
    // sticky at minus its own height: it leaves with the rows by itself and then stays one step above the edge
    <div ref={collapse.slotRef} data-testid={testId} className="sticky z-10" style={{ top: -height }}>
      <div ref={collapse.faceRef} className={`bg-bg ${className}`} onFocus={collapse.reveal}>
        {children}
      </div>
    </div>
  );
}
