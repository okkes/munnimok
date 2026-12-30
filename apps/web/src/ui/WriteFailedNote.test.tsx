// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createRootRoute, createRoute, createRouter, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
import { personHistory } from '@/test/personHistory';
import { useFormField, useFormFill } from './formFill';
import { FieldSaveNote, useFieldSave, useFormSave } from './WriteFailedNote';

const reportError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/report', () => ({ reportError }));

const setup = (openOn: unknown = 'a') => renderHook(({ on }) => useFormSave('form-test', on), { initialProps: { on: openOn } });

describe('useFormSave', () => {
  afterEach(() => reportError.mockClear());

  it('closes only once the write is through, with what it wrote', async () => {
    const { result } = setup();
    let landing: (id: string) => void = () => undefined;
    const landed = vi.fn();
    let saving: Promise<void> | undefined;
    act(() => {
      saving = result.current.save(() => new Promise<string>((resolve) => (landing = resolve)), landed);
    });
    expect(landed).not.toHaveBeenCalled();
    await act(async () => {
      landing('row-1');
      await saving;
    });
    expect(landed).toHaveBeenCalledExactlyOnceWith('row-1');
    expect(result.current.failed).toBe(false);
  });

  it('a write that fails leaves the form open and says so, and the next press starts clean', async () => {
    const { result } = setup();
    const landed = vi.fn();
    const full = new Error('the device is full');
    await act(() => result.current.save(() => Promise.reject(full), landed));
    expect(result.current.failed).toBe(true);
    expect(landed).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledExactlyOnceWith('form-test', full);
    await act(() => result.current.save(async () => undefined, landed));
    expect(result.current.failed).toBe(false);
    expect(landed).toHaveBeenCalledOnce();
  });

  it('a write that found the form not ready is no failure and closes nothing', async () => {
    const { result } = setup();
    const landed = vi.fn();
    await act(() => result.current.save(async () => false, landed));
    expect(landed).not.toHaveBeenCalled();
    expect(result.current.failed).toBe(false);
  });

  it('a second press while the first is written starts nothing', async () => {
    const { result } = setup();
    let done: () => void = () => undefined;
    const write = vi.fn(() => new Promise<void>((resolve) => (done = resolve)));
    await act(async () => {
      const first = result.current.save(write, () => undefined);
      await result.current.save(write, () => undefined);
      done();
      await first;
    });
    expect(write).toHaveBeenCalledOnce();
  });

  it('the note and a late close belong to the opening they were made in', async () => {
    const { result, rerender } = setup();
    await act(() => result.current.save(() => Promise.reject(new Error('full')), () => undefined));
    expect(result.current.failed).toBe(true);
    rerender({ on: 'b' });
    expect(result.current.failed).toBe(false);

    let done: () => void = () => undefined;
    const landed = vi.fn();
    let saving: Promise<void> | undefined;
    act(() => {
      saving = result.current.save(() => new Promise<void>((resolve) => (done = resolve)), landed);
    });
    rerender({ on: 'c' });
    await act(async () => {
      done();
      await saving;
    });
    expect(landed).not.toHaveBeenCalled();
  });
});

/** a store whose writes the test lets through, or refuses, one at a time */
function heldStore() {
  const asked: { text: string; land: () => Promise<void>; refuse: () => Promise<void> }[] = [];
  const write = (text: string, keep: (text: string) => void) =>
    new Promise<void>((resolve, reject) => {
      const answer = (how: () => void) => act(async () => how());
      asked.push({
        text,
        land: () =>
          answer(() => {
            keep(text);
            resolve();
          }),
        refuse: () => answer(() => reject(new Error('the device is full'))),
      });
    });
  return { asked, write };
}

describe('a field that saves by itself, left while something waits', () => {
  afterEach(() => {
    cleanup();
    reportError.mockClear();
  });

  function setup() {
    const store = heldStore();
    const kept = { value: 'old note' };
    function Page() {
      const [stored, setStored] = useState(kept.value);
      const router = useRouter();
      const fill = useFormFill('row');
      const [text, setText] = useFormField(fill, stored);
      const save = useFieldSave('field-test', {
        openOn: fill.opening,
        text,
        stored,
        write: () =>
          store.write(text, (value) => {
            kept.value = value;
            setStored(value);
          }),
        landed: fill.saved,
        startOver: fill.startOver,
      });
      return (
        <div data-testid="page">
          <input data-testid="field" value={text} onChange={(e) => setText(e.target.value)} onBlur={save.blur} />
          <FieldSaveNote save={save} testId="field-failed" />
          <button data-testid="link" onClick={() => void router.navigate({ to: '/other' as never })} />
          <button data-testid="arrow" onClick={() => router.history.back()} />
        </div>
      );
    }
    const root = createRootRoute();
    const place = (path: string, component: () => React.ReactNode) => createRoute({ getParentRoute: () => root, path, component });
    const { history, personBack } = personHistory(['/before', '/page']);
    const router = createRouter({
      routeTree: root.addChildren([place('/before', () => <div data-testid="before" />), place('/page', Page), place('/other', () => <div data-testid="other" />)]),
      history,
    });
    render(
      <LangProvider>
        <RouterProvider router={router} />
      </LangProvider>,
    );
    const field = () => screen.getByTestId('field') as HTMLInputElement;
    return { ...store, kept, field, type: (text: string) => fireEvent.change(field(), { target: { value: text } }), back: () => act(async () => personBack()) };
  }

  const WAYS = [
    ['the person’s own back', 'before', (page: ReturnType<typeof setup>) => page.back()],
    ['the page’s arrow', 'before', () => act(async () => void fireEvent.click(screen.getByTestId('arrow')))],
    ['a link', 'other', () => act(async () => void fireEvent.click(screen.getByTestId('link')))],
  ] as const;

  it.each(WAYS)('%s waits for the write on the device, and then goes', async (_way, target, go) => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    await go(page);
    expect(page.asked.map((one) => one.text)).toEqual(['new note']);
    expect(screen.queryByTestId(target)).toBeNull();
    await page.asked[0].land();
    expect(await screen.findByTestId(target)).toBeTruthy();
    expect(page.asked).toHaveLength(1);
  });

  it.each(WAYS)('%s is held by a write that failed: letting the text go leaves with nothing stored', async (_way, target, go) => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    await go(page);
    await page.asked[0].refuse();
    expect((await screen.findByTestId('field-failed')).textContent).toContain('Not saved');
    expect(page.field().value).toBe('new note');
    expect(screen.queryByTestId(target)).toBeNull();
    fireEvent.click(screen.getByTestId('field-failed-discard'));
    expect(await screen.findByTestId(target)).toBeTruthy();
    expect(page.asked).toHaveLength(1);
    expect(page.kept.value).toBe('old note');
  });

  it.each(WAYS)('%s goes on once the next try is stored', async (_way, target, go) => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    await go(page);
    await page.asked[0].refuse();
    fireEvent.click(await screen.findByTestId('field-failed-retry'));
    await waitFor(() => expect(page.asked).toHaveLength(2));
    await page.asked[1].land();
    expect(await screen.findByTestId(target)).toBeTruthy();
    expect(page.kept.value).toBe('new note');
  });

  it('a page with nothing typed is left at once and writes nothing', async () => {
    const page = setup();
    await screen.findByTestId('field');
    await page.back();
    expect(await screen.findByTestId('before')).toBeTruthy();
    expect(page.asked).toHaveLength(0);
  });

  it('a try after the field was only left stores the text and stays on the page', async () => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    fireEvent.blur(page.field());
    await page.asked[0].refuse();
    fireEvent.click(await screen.findByTestId('field-failed-retry'));
    await waitFor(() => expect(page.asked).toHaveLength(2));
    await page.asked[1].land();
    await waitFor(() => expect(screen.queryByTestId('field-failed')).toBeNull());
    expect(page.field().value).toBe('new note');
    expect(screen.getByTestId('page')).toBeTruthy();
  });

  it('discard on a page that is not being left shows what is stored, and the field still saves after it', async () => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    fireEvent.blur(page.field());
    await page.asked[0].refuse();
    fireEvent.click(await screen.findByTestId('field-failed-discard'));
    await waitFor(() => expect(page.field().value).toBe('old note'));
    page.type('another note');
    fireEvent.blur(page.field());
    expect(page.asked.map((one) => one.text)).toEqual(['new note', 'another note']);
    await page.asked[1].land();
  });

  it('the actions are pressed without leaving the field, which would write the text about to be let go', async () => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    fireEvent.blur(page.field());
    await page.asked[0].refuse();
    const discard = await screen.findByTestId('field-failed-discard');
    expect(fireEvent.mouseDown(discard)).toBe(false);
    fireEvent.blur(page.field(), { relatedTarget: discard });
    expect(page.asked).toHaveLength(1);
  });

  it('what is typed while an older text is being written is written after it, also when the page is left meanwhile', async () => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('first');
    fireEvent.blur(page.field());
    page.type('second');
    await page.back();
    expect(page.asked.map((one) => one.text)).toEqual(['first']);
    await page.asked[0].land();
    await waitFor(() => expect(page.asked.map((one) => one.text)).toEqual(['first', 'second']));
    expect(screen.queryByTestId('before')).toBeNull();
    await page.asked[1].land();
    expect(await screen.findByTestId('before')).toBeTruthy();
    expect(page.kept.value).toBe('second');
  });

  it('the stored text typed back while another is being written still ends up stored', async () => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    fireEvent.blur(page.field());
    page.type('old note');
    fireEvent.blur(page.field());
    await page.asked[0].land();
    await waitFor(() => expect(page.asked.map((one) => one.text)).toEqual(['new note', 'old note']));
    await page.asked[1].land();
    expect(page.kept.value).toBe('old note');
    expect(page.field().value).toBe('old note');
  });

  it('a page that goes away under the browser starts the write', async () => {
    const page = setup();
    await screen.findByTestId('field');
    page.type('new note');
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(page.asked.map((one) => one.text)).toEqual(['new note']);
    await page.asked[0].land();
  });
});
