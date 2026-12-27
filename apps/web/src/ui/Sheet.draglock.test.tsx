// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
// harness registers RTL cleanup between tests
import '@/test/harness';
import { Sheet, applyDragToCovered, followTopSheet } from './Sheet';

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

describe('#821: a sheet under another steps back opaque and dimmed, and only the top one answers', () => {
  function ThreeDeep({ onFirstChange = () => undefined }: Readonly<{ onFirstChange?: (open: boolean) => void }>) {
    const [second, setSecond] = useState(false);
    const [third, setThird] = useState(false);
    return (
      <Sheet open onOpenChange={onFirstChange} title="first" footer={<button data-testid="first-save">save</button>}>
        <button data-testid="open-second" onClick={() => setSecond(true)}>
          second
        </button>
        <Sheet open={second} onOpenChange={setSecond} title="second">
          <button data-testid="open-third" onClick={() => setThird(true)}>
            third
          </button>
          <button data-testid="close-second" onClick={() => setSecond(false)}>
            close
          </button>
          <Sheet open={third} onOpenChange={setThird} title="third">
            <button data-testid="close-third" onClick={() => setThird(false)}>
              close
            </button>
          </Sheet>
        </Sheet>
      </Sheet>
    );
  }
  const renderStack = (onFirstChange?: (open: boolean) => void) =>
    render(
      <LangProvider>
        <ThreeDeep onFirstChange={onFirstChange} />
      </LangProvider>,
    );
  /** each sheet is found by a control it holds */
  const bodyOf = (testId: string): HTMLElement => screen.getByTestId(testId).closest<HTMLElement>('[data-sheet-body]')!;
  const veilOf = (testId: string): HTMLElement => {
    const veil = screen.getByTestId(testId).closest('.react-modal-sheet-container')!.querySelector<HTMLElement>('[data-sheet-veil]');
    expect(veil).toBeTruthy();
    return veil!;
  };
  const isCovered = (testId: string) => ({
    scale: bodyOf(testId).style.transform,
    inert: bodyOf(testId).hasAttribute('inert'),
    dim: veilOf(testId).style.opacity,
  });
  const COVERED = { scale: 'scale(0.92)', inert: true, dim: '1' };
  const ON_TOP = { scale: '', inert: false, dim: '0' };

  it('the sheet beneath keeps its full opacity and wears a veil over its whole panel, title and footer included', () => {
    renderStack();
    fireEvent.click(screen.getByTestId('open-second'));
    expect(isCovered('open-second')).toEqual(COVERED);
    expect(bodyOf('open-second').style.opacity).toBe('');
    const veil = veilOf('open-second');
    // the panel is the container the title, the content and the footer all stand in
    expect(veil.parentElement!.contains(screen.getByTestId('first-save'))).toBe(true);
    expect(veil.className).toContain('inset-0');
    expect(veil.className).toContain('pointer-events-none');
    expect(veil.getAttribute('aria-hidden')).toBe('true');
    expect(isCovered('open-third')).toEqual(ON_TOP);
  });

  it('the dim, the step back and the lock go when the sheet on top closes', () => {
    renderStack();
    fireEvent.click(screen.getByTestId('open-second'));
    fireEvent.click(screen.getByTestId('close-second'));
    expect(isCovered('open-second')).toEqual(ON_TOP);
  });

  it('a drag of the top sheet brings the sheet right under it back in step; one covered twice stays where it is', () => {
    renderStack();
    fireEvent.click(screen.getByTestId('open-second'));
    fireEvent.click(screen.getByTestId('open-third'));
    act(() => applyDragToCovered(0.5));
    expect(bodyOf('open-third').style.transform).toBe('scale(0.96)');
    expect(veilOf('open-third').style.opacity).toBe('0.5');
    expect(veilOf('open-third').style.transition).toBe('none');
    expect(isCovered('open-second')).toEqual(COVERED);
    act(() => applyDragToCovered(0));
    expect(veilOf('open-third').style.opacity).toBe('1');
  });

  it('a top sheet on its way up leaves the sheet under it to its settle; once it has opened, its drag is followed', () => {
    renderStack();
    fireEvent.click(screen.getByTestId('open-second'));
    act(() => followTopSheet(0.02, false));
    expect(isCovered('open-second')).toEqual(COVERED);
    expect(veilOf('open-second').style.transition).toBe('opacity 300ms ease-out');
    act(() => followTopSheet(0.5, true));
    expect(veilOf('open-second').style.opacity).toBe('0.5');
    expect(bodyOf('open-second').style.transform).toBe('scale(0.96)');
    act(() => followTopSheet(1, true));
    expect(isCovered('open-second')).toEqual(COVERED);
  });

  it('three deep, each sheet beneath is covered and only the top one is not; closing the top uncovers the one under it alone', () => {
    renderStack();
    fireEvent.click(screen.getByTestId('open-second'));
    fireEvent.click(screen.getByTestId('open-third'));
    expect(isCovered('open-second')).toEqual(COVERED);
    expect(isCovered('open-third')).toEqual(COVERED);
    expect(isCovered('close-third')).toEqual(ON_TOP);
    fireEvent.click(screen.getByTestId('close-third'));
    expect(isCovered('open-second')).toEqual(COVERED);
    expect(isCovered('open-third')).toEqual(ON_TOP);
  });

  const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey });

  it('the first Tab lands on the sheet’s first control, also from the control behind it that opened it; its backdrop is named and no stop', () => {
    render(
      <LangProvider>
        <button data-testid="behind">open</button>
        <Sheet open onOpenChange={() => undefined} title="t" titleAction={<button data-testid="one">1</button>} footer={<button data-testid="three">3</button>}>
          <button disabled>off</button>
          <input data-testid="two" defaultValue="12" />
        </Sheet>
      </LangProvider>,
    );
    const backdrop = document.querySelector<HTMLElement>('.react-modal-sheet-backdrop')!;
    expect(backdrop.tabIndex).toBe(-1);
    expect(backdrop.getAttribute('aria-label')).toBe('Close');
    tab();
    expect(document.activeElement).toBe(screen.getByTestId('one'));
    act(() => screen.getByTestId('behind').focus());
    tab();
    expect(document.activeElement).toBe(screen.getByTestId('one'));
    act(() => screen.getByTestId('behind').focus());
    tab(true);
    expect(document.activeElement).toBe(screen.getByTestId('three'));
  });

  it('Tab goes round in the sheet: from the last control to the first, back from the first to the last; between them the browser moves it', () => {
    render(
      <LangProvider>
        <button data-testid="behind">open</button>
        <Sheet open onOpenChange={() => undefined} title="t" footer={<button data-testid="three">3</button>}>
          <button data-testid="one">1</button>
          <input data-testid="two" />
        </Sheet>
      </LangProvider>,
    );
    act(() => screen.getByTestId('three').focus());
    // false: the key was taken, the browser does not move the focus on by itself
    expect(tab()).toBe(false);
    expect(document.activeElement).toBe(screen.getByTestId('one'));
    expect(tab(true)).toBe(false);
    expect(document.activeElement).toBe(screen.getByTestId('three'));
    act(() => screen.getByTestId('two').focus());
    expect(tab()).toBe(true);
    // Safari passes over the button and lands behind the sheet: the sheet takes the step it skipped
    act(() => screen.getByTestId('behind').focus());
    expect(document.activeElement).toBe(screen.getByTestId('three'));
  });

  const withPassing = (passing: boolean) => (
    <LangProvider>
      <Sheet open onOpenChange={() => undefined} title="t" footer={<button data-testid="three">3</button>}>
        <button data-testid="one">1</button>
        <input data-testid="two" />
        {passing && <button data-testid="passing">fill in the rest</button>}
      </Sheet>
    </LangProvider>
  );

  it('a control that goes away with the focus on it leaves Tab where it stood: on to the one after it, back to the one before it', () => {
    const view = render(withPassing(true));
    act(() => screen.getByTestId('passing').focus());
    view.rerender(withPassing(false));
    expect(document.activeElement).toBe(document.body);
    expect(tab()).toBe(false);
    expect(document.activeElement).toBe(screen.getByTestId('three'));
    view.rerender(withPassing(true));
    act(() => screen.getByTestId('passing').focus());
    view.rerender(withPassing(false));
    expect(tab(true)).toBe(false);
    expect(document.activeElement).toBe(screen.getByTestId('two'));
  });

  it('a Tab that ends on nothing, its control taken away as the field it left lost the focus, goes on to the next control by itself', () => {
    const view = render(withPassing(true));
    act(() => screen.getByTestId('two').focus());
    expect(tab()).toBe(true);
    // the browser's own step, and the field's blur that takes the control away again
    act(() => screen.getByTestId('passing').focus());
    view.rerender(withPassing(false));
    fireEvent.keyUp(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByTestId('three'));
    // back the same way: the control was gone before the browser reached it
    act(() => screen.getByTestId('three').focus());
    expect(tab(true)).toBe(true);
    act(() => (document.activeElement as HTMLElement).blur());
    fireEvent.keyUp(document.body, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByTestId('two'));
  });

  it('a key let go with the focus on nothing moves nothing unless a Tab went before it', () => {
    render(withPassing(false));
    act(() => screen.getByTestId('two').focus());
    act(() => screen.getByTestId('two').blur());
    fireEvent.keyUp(document.body, { key: 'Enter' });
    expect(document.activeElement).toBe(document.body);
  });

  it('with a sheet over a sheet Tab stays in the top one, and is the lower one’s again right after it closes', () => {
    renderStack();
    act(() => screen.getByTestId('open-second').focus());
    fireEvent.click(screen.getByTestId('open-second'));
    tab();
    const top = bodyOf('open-third');
    expect(top.contains(document.activeElement)).toBe(true);
    tab(true);
    expect(top.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByTestId('close-second'));
    act(() => (document.activeElement as HTMLElement).blur());
    tab();
    expect(bodyOf('open-second').contains(document.activeElement)).toBe(true);
  });

  it('something shown over the sheet keeps its own Tab, and so does the page once the sheet is closed', () => {
    const ui = (open: boolean) => (
      <LangProvider>
        <button data-testid="behind">open</button>
        {/* far up: the sheets of the tests before this one still hold their places for a moment */}
        <div style={{ position: 'fixed', zIndex: 1000 }}>
          <button data-testid="above">picture</button>
        </div>
        <Sheet open={open} onOpenChange={() => undefined} title="t">
          <button data-testid="one">1</button>
        </Sheet>
      </LangProvider>
    );
    const view = render(ui(true));
    act(() => screen.getByTestId('above').focus());
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId('above'));
    view.rerender(ui(false));
    act(() => screen.getByTestId('behind').focus());
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId('behind'));
  });

  it('a covered sheet takes no focus, no tap and no key: Escape closes the top one alone', async () => {
    const onFirstChange = vi.fn();
    renderStack(onFirstChange);
    fireEvent.click(screen.getByTestId('open-second'));
    const save = screen.getByTestId('first-save');
    act(() => save.focus());
    expect(document.activeElement).not.toBe(save);
    // its own backdrop, under the top sheet's: a tap that reached it must not close it either
    const ownBackdrop = screen.getByTestId('open-second').closest('.react-modal-sheet-root')!.querySelector('.react-modal-sheet-backdrop')!;
    fireEvent.click(ownBackdrop);
    expect(onFirstChange).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(isCovered('open-second')).toEqual(ON_TOP));
    expect(onFirstChange).not.toHaveBeenCalled();
    act(() => save.focus());
    expect(document.activeElement).toBe(save);
  });
});
