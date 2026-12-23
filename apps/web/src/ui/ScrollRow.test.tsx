// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
// harness registers RTL cleanup between tests
import '@/test/harness';
import { ScrollRow, edgeMask } from './ScrollRow';

/** happy-dom lays nothing out — the strip's geometry is declared */
function geometry(el: HTMLElement, scrollWidth: number, clientWidth: number, scrollLeft = 0) {
  Object.defineProperty(el, 'scrollWidth', { value: scrollWidth, configurable: true });
  Object.defineProperty(el, 'clientWidth', { value: clientWidth, configurable: true });
  Object.defineProperty(el, 'scrollLeft', { value: scrollLeft, configurable: true, writable: true });
}

const renderStrip = () => {
  localStorage.setItem('munni_lang', 'en');
  return render(
    <LangProvider>
      <ScrollRow testId="strip">
        <span>a</span>
        <span>b</span>
      </ScrollRow>
    </LangProvider>,
  );
};

describe('#376: the horizontal strip says when more sits beyond its edge', () => {
  it('fades and arrows the right edge while content overflows, the left edge once scrolled, neither at a fit', () => {
    const { container, getByTestId } = renderStrip();
    const wrapper = container.querySelector('[data-scroll-row]') as HTMLElement;
    const strip = getByTestId('strip');
    const left = getByTestId('strip-left');
    const right = getByTestId('strip-right');

    geometry(strip, 600, 300);
    fireEvent.scroll(strip);
    expect(wrapper.dataset.moreRight).toBe('1');
    expect(wrapper.dataset.moreLeft).toBeUndefined();
    expect(right.getAttribute('aria-hidden')).toBe('false');
    expect(left.getAttribute('aria-hidden')).toBe('true');
    expect(strip.style.maskImage).toContain('transparent');

    geometry(strip, 600, 300, 300);
    fireEvent.scroll(strip);
    expect(wrapper.dataset.moreRight).toBeUndefined();
    expect(wrapper.dataset.moreLeft).toBe('1');
    expect(left.getAttribute('aria-hidden')).toBe('false');
    expect(right.getAttribute('aria-hidden')).toBe('true');

    geometry(strip, 300, 300);
    fireEvent.scroll(strip);
    expect(wrapper.dataset.moreRight).toBeUndefined();
    expect(wrapper.dataset.moreLeft).toBeUndefined();
    expect(strip.style.maskImage).toBe('');
  });

  it('r2: the arrows are buttons — a tap pages the strip by most of its width, each way', () => {
    const { getByTestId } = renderStrip();
    const strip = getByTestId('strip');
    geometry(strip, 900, 400, 200);
    fireEvent.scroll(strip);
    const scrollBy = vi.fn();
    strip.scrollBy = scrollBy as never;
    fireEvent.click(getByTestId('strip-right'));
    expect(scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: 300 }));
    fireEvent.click(getByTestId('strip-left'));
    expect(scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: -300 }));
    expect(getByTestId('strip-right').getAttribute('aria-label')).toBe('Scroll right');
  });

  it('the fade masks only the edges that hide more', () => {
    expect(edgeMask(false, false)).toBeUndefined();
    expect(edgeMask(false, true)?.maskImage).toMatch(/^linear-gradient\(to right, #000,.*transparent\)$/);
    expect(edgeMask(true, false)?.maskImage).toMatch(/^linear-gradient\(to right, transparent,.*#000\)$/);
    expect(edgeMask(true, true)?.WebkitMaskImage).toBe(edgeMask(true, true)?.maskImage);
  });
});

describe('#811: what is pressed leads a strip that hides part of itself', () => {
  function Filters({ pressed, lead = true }: Readonly<{ pressed: readonly string[]; lead?: boolean }>) {
    return (
      <LangProvider>
        <ScrollRow testId="strip" pressedFirst={lead}>
          {['a', 'b', 'c'].map((key) => (
            <button key={key} aria-pressed={pressed.includes(key)}>
              {key}
            </button>
          ))}
        </ScrollRow>
      </LangProvider>
    );
  }

  it('a strip that fits keeps its written order; one that overflows puts the pressed first and comes back to its start for each new press', () => {
    localStorage.setItem('munni_lang', 'en');
    const { getByTestId, rerender } = render(<Filters pressed={[]} />);
    const strip = getByTestId('strip');
    const scrollBy = vi.fn();
    strip.scrollBy = scrollBy as never;

    // everything in view: a chip never moves from under the finger
    geometry(strip, 300, 300);
    fireEvent.scroll(strip);
    expect(strip.dataset.pressedFirst).toBeUndefined();
    rerender(<Filters pressed={['c']} />);
    expect(scrollBy).not.toHaveBeenCalled();

    geometry(strip, 600, 300, 250);
    fireEvent.scroll(strip);
    expect(strip.dataset.pressedFirst).toBe('1');
    // the same pressed chip after a mere scroll: the strip stays where the person left it
    expect(scrollBy).not.toHaveBeenCalled();

    rerender(<Filters pressed={['c', 'b']} />);
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: -250 }));
    rerender(<Filters pressed={['c', 'b']} />);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('a strip that did not ask for it keeps its written order however far it overflows', () => {
    localStorage.setItem('munni_lang', 'en');
    const { getByTestId, rerender } = render(<Filters pressed={[]} lead={false} />);
    const strip = getByTestId('strip');
    const scrollBy = vi.fn();
    strip.scrollBy = scrollBy as never;
    geometry(strip, 600, 300, 250);
    fireEvent.scroll(strip);
    rerender(<Filters pressed={['c']} lead={false} />);
    expect(strip.dataset.pressedFirst).toBeUndefined();
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
