// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
// harness registers RTL cleanup between tests
import '@/test/harness';
import { CollapsingSearch, useSearchCollapse } from './CollapsingSearch';

const FIELD = 56;

function List() {
  const search = useSearchCollapse();
  return (
    <div data-testid="scroller" onScroll={search.onListScroll}>
      <CollapsingSearch collapse={search} testId="slot">
        <input data-testid="field" />
      </CollapsingSearch>
      <p>rows</p>
    </div>
  );
}

/** happy-dom lays nothing out: the list's geometry is declared */
function mount(scrollHeight = 3000, clientHeight = 500) {
  const view = render(<List />);
  const scroller = view.getByTestId('scroller');
  const slot = view.getByTestId('slot');
  const face = slot.firstElementChild as HTMLElement;
  Object.defineProperty(slot, 'offsetHeight', { value: FIELD, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { value: clientHeight, configurable: true });
  let top = 0;
  Object.defineProperty(scroller, 'scrollTop', { get: () => top, configurable: true });
  const scrollTo = (next: number) => {
    top = next;
    fireEvent.scroll(scroller);
  };
  return { ...view, scroller, slot, face, scrollTo };
}

describe('#859: the search that rides along with a list', () => {
  it('leaves with the first rows as part of the list: nothing is drawn by hand within its own height', () => {
    const { face, scrollTo } = mount();
    for (const top of [8, 30, 56, 400]) {
      scrollTo(top);
      expect(face.style.transform).toBe('');
    }
  });

  it('comes back as far as the list scrolled up, leaves again as far as it scrolled down, never past its height', () => {
    const { face, scrollTo } = mount();
    scrollTo(400);
    scrollTo(380);
    expect(face.style.transform).toBe('translateY(20px)');
    scrollTo(300);
    expect(face.style.transform).toBe(`translateY(${FIELD}px)`);
    scrollTo(340);
    expect(face.style.transform).toBe('translateY(16px)');
    scrollTo(900);
    expect(face.style.transform).toBe('');
  });

  it('stands in its own place again at the head of the list', () => {
    const { face, scrollTo } = mount();
    scrollTo(400);
    scrollTo(300);
    scrollTo(20);
    expect(face.style.transform).toBe('translateY(20px)');
    scrollTo(0);
    expect(face.style.transform).toBe('');
  });

  it('a jump to the head of the list from far down shows no more of it than the list has scrolled', () => {
    const { face, scrollTo } = mount();
    scrollTo(2000);
    scrollTo(12);
    expect(face.style.transform).toBe('translateY(12px)');
  });

  it('a bounce past either end is no scroll of the list', () => {
    const { face, scrollTo } = mount();
    scrollTo(400);
    scrollTo(380);
    scrollTo(-30);
    expect(face.style.transform).toBe('translateY(20px)');
    scrollTo(2600);
    expect(face.style.transform).toBe('translateY(20px)');
  });

  it('a field that takes the focus while it is away comes back whole', () => {
    const { face, scrollTo, getByTestId } = mount();
    scrollTo(400);
    fireEvent.focus(getByTestId('field'));
    expect(face.style.transform).toBe(`translateY(${FIELD}px)`);
  });

  it('never changes a height while the list scrolls: a scroller that grows as it scrolls moves its rows twice', () => {
    const { slot, face, scroller, scrollTo } = mount();
    for (const top of [40, 400, 380, 300, 0]) {
      scrollTo(top);
      for (const el of [slot, face, scroller]) expect(el.style.height).toBe('');
    }
    expect(slot.className).toContain('sticky');
  });
});
