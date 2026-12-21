// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
// harness registers RTL cleanup between tests
import '@/test/harness';
import { Sheet } from './Sheet';

/** a scroller that is scrolled away from its top, as the keyboard reveal leaves the sheet's own */
function scrolledAway(el: HTMLElement) {
  Object.defineProperty(el, 'scrollHeight', { value: 400, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
  Object.defineProperty(el, 'scrollTop', { value: 40, configurable: true });
}

describe('dragLock + the full height (user request 2026-10-01: taps on the streamed page died once the sheet had scrolled)', () => {
  it('without the lock a pointer landing in a scrolled scroller is the sheet’s; with it the content gets every pointer, and the sheet stands at the full height', () => {
    const seen = vi.fn();
    const ui = (dragLock: boolean) => (
      <LangProvider>
        <Sheet open onOpenChange={() => undefined} title="t" size="full" dragLock={dragLock}>
          <div data-testid="scroller" style={{ overflowY: 'auto' }}>
            <button data-testid="probe" onPointerDown={seen}>
              page
            </button>
          </div>
        </Sheet>
      </LangProvider>
    );

    const first = render(ui(false));
    scrolledAway(screen.getByTestId('scroller'));
    fireEvent.pointerDown(screen.getByTestId('probe'));
    expect(seen).not.toHaveBeenCalled();
    first.unmount();

    render(ui(true));
    scrolledAway(screen.getByTestId('scroller'));
    fireEvent.pointerDown(screen.getByTestId('probe'));
    expect(seen).toHaveBeenCalledTimes(1);
    const body = document.querySelector('[data-sheet-body]') as HTMLElement;
    expect(body.hasAttribute('data-full')).toBe(true);
    expect(body.style.height).toContain('100dvh');
  });
});

describe('#542: what a sheet keeps in view above its content', () => {
  it('a control beside the title and a band under it stand outside the scrolling content; the control is no handle to drag the sheet by', () => {
    render(
      <LangProvider>
        <Sheet
          open
          onOpenChange={() => undefined}
          title="t"
          size="full"
          titleAction={<button data-testid="beside-title">new</button>}
          header={<input data-testid="pinned-search" />}
        >
          <div data-testid="long-list" />
        </Sheet>
      </LangProvider>,
    );
    const body = document.querySelector('[data-sheet-body]') as HTMLElement;
    // the scroller is the nearest padded box around the content
    const content = screen.getByTestId('long-list').closest('.px-5')!;
    expect(body.contains(content)).toBe(true);
    for (const pinned of ['beside-title', 'pinned-search']) {
      expect(body.contains(screen.getByTestId(pinned))).toBe(true);
      expect(content.contains(screen.getByTestId(pinned))).toBe(false);
    }
    expect(screen.getByTestId('beside-title').closest('[data-sheet-no-drag]')).toBeTruthy();
  });
});

describe('#771: the sides a phone keeps for itself', () => {
  it('a window from the bottom stands between them: the library gives its container the whole width unless told otherwise', () => {
    render(
      <LangProvider>
        <Sheet open onOpenChange={() => undefined} title="t" size="full">
          <div />
        </Sheet>
      </LangProvider>,
    );
    const container = document.querySelector('.react-modal-sheet-container') as HTMLElement;
    expect(container.style.left).toBe('var(--safe-left)');
    expect(container.style.width).toContain('var(--safe-right)');
  });
});

describe('#683: a long form stands close to the top edge on a phone', () => {
  const heightOf = (size: 'tall' | 'long'): string => {
    const view = render(
      <LangProvider>
        <Sheet open onOpenChange={() => undefined} title="t" size={size}>
          <div />
        </Sheet>
      </LangProvider>,
    );
    const height = (document.querySelector('[data-sheet-body]') as HTMLElement).style.height;
    view.unmount();
    return height;
  };

  it('it takes the phone\'s whole height, where a tall sheet keeps its own', () => {
    expect(heightOf('tall')).toBe('600px');
    expect(heightOf('long')).toContain('100dvh');
  });

  it('on desktop its dialog is not pinned to the ceiling: it grows with what it holds', () => {
    const original = window.matchMedia;
    window.matchMedia = (() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    try {
      render(
        <LangProvider>
          <Sheet open onOpenChange={() => undefined} title="t" size="long">
            <div />
          </Sheet>
        </LangProvider>,
      );
      const dialog = document.querySelector('dialog') as HTMLDialogElement;
      expect(dialog.hasAttribute('data-full')).toBe(false);
      expect(dialog.style.height).toBe('auto');
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('#769: a sheet opened from inside another stands over it', () => {
  function Nested() {
    const [open, setOpen] = useState(false);
    return (
      <Sheet open onOpenChange={() => undefined} title="outer">
        <button data-testid="deeper" onClick={() => setOpen(!open)}>
          deeper
        </button>
        <Sheet open={open} onOpenChange={setOpen} title="inner">
          <div data-testid="inner" />
        </Sheet>
      </Sheet>
    );
  }
  const layer = (testId: string): HTMLElement => screen.getByTestId(testId).closest<HTMLElement>('.react-modal-sheet-root')!;

  it('by its own height, as the page may hold the inner layer before the outer one; it keeps that place while it slides out', () => {
    render(
      <LangProvider>
        <Nested />
      </LangProvider>,
    );
    fireEvent.click(screen.getByTestId('deeper'));
    const [inner, outer] = [layer('inner'), layer('deeper')];
    expect(Number(inner.style.zIndex)).toBeGreaterThan(Number(outer.style.zIndex));
    fireEvent.click(screen.getByTestId('deeper'));
    expect(Number(inner.style.zIndex)).toBeGreaterThan(Number(outer.style.zIndex));
  });
});
