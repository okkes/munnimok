// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useFormField, useFormFill, useFormTicks } from './formFill';

interface Row {
  name: string;
  note: string;
}

function form(key: string | null, row?: Row) {
  return renderHook(
    (props: { key: string | null; row?: Row }) => {
      const fill = useFormFill(props.key);
      const [name, setName, nameTouched] = useFormField(fill, props.row?.name ?? '');
      const [note, setNote] = useFormField(fill, props.row?.note ?? '');
      return { fill, name, setName, nameTouched, note, setNote };
    },
    { initialProps: { key, row } },
  );
}

const stored: Row = { name: 'Lake weekend', note: 'bring a tent' };

describe('how a form fills', () => {
  afterEach(cleanup);

  it('shows what is known at the first drawing', () => {
    const seen: string[] = [];
    renderHook(() => {
      const [name] = useFormField(useFormFill('a'), stored.name);
      seen.push(name);
    });
    expect(seen).toEqual(['Lake weekend']);
  });

  it('lets a value that arrives late into a field nobody touched, and into no other', () => {
    const { result, rerender } = form('a');
    act(() => result.current.setName('Lake week'));
    rerender({ key: 'a', row: stored });
    expect(result.current.name).toBe('Lake week');
    expect(result.current.nameTouched).toBe(true);
    expect(result.current.note).toBe('bring a tent');
  });

  it('keeps a field the person emptied empty', () => {
    const { result, rerender } = form('a', stored);
    act(() => result.current.setName(''));
    rerender({ key: 'a', row: { ...stored, name: 'Lake days' } });
    expect(result.current.name).toBe('');
  });

  it('keeps what was typed when the same record is handed over again, and follows a change of the rest', () => {
    const { result, rerender } = form('a', stored);
    act(() => result.current.setName('Lake week'));
    rerender({ key: 'a', row: { ...stored } });
    rerender({ key: 'a', row: { name: 'Lake days', note: 'bring two tents' } });
    expect(result.current.name).toBe('Lake week');
    expect(result.current.note).toBe('bring two tents');
  });

  it('starts afresh for another record, and when the same one is opened again', () => {
    const { result, rerender } = form('a', stored);
    act(() => result.current.setName('Lake week'));
    rerender({ key: 'b', row: { name: 'City trip', note: '' } });
    expect(result.current.name).toBe('City trip');
    expect(result.current.nameTouched).toBe(false);

    act(() => result.current.setName('City days'));
    rerender({ key: null, row: undefined });
    // still sliding away
    expect(result.current.name).toBe('City days');
    rerender({ key: 'b', row: { name: 'City trip', note: '' } });
    expect(result.current.name).toBe('City trip');
  });

  it('builds a change on what the field shows, twice in one moment too', () => {
    const { result } = form('a', stored);
    act(() => {
      result.current.setName((name) => `${name} 1`);
      result.current.setName((name) => `${name} 2`);
    });
    expect(result.current.name).toBe('Lake weekend 1 2');
  });

  it('gives a change that lands after the form moved on to nobody', () => {
    const { result, rerender } = form('a', stored);
    const late = result.current.setName;
    rerender({ key: 'b', row: { name: 'City trip', note: '' } });
    act(() => late('Lake week'));
    expect(result.current.name).toBe('City trip');
    act(() => result.current.setName('City days'));
    act(() => late('Lake week'));
    expect(result.current.name).toBe('City days');
  });

  it('after a save that leaves the form open, holds what was typed until the stored value follows, then follows it', () => {
    const { result, rerender } = form('a', stored);
    act(() => result.current.setName('Lake week '));
    act(() => result.current.fill.saved());
    expect(result.current.name).toBe('Lake week ');
    rerender({ key: 'a', row: { ...stored, name: 'Lake week' } });
    expect(result.current.name).toBe('Lake week');
    expect(result.current.nameTouched).toBe(false);
    rerender({ key: 'a', row: { ...stored, name: 'Lake days' } });
    expect(result.current.name).toBe('Lake days');

    act(() => result.current.setName('Mine'));
    rerender({ key: 'a', row: { ...stored, name: 'Theirs' } });
    expect(result.current.name).toBe('Mine');
  });
});

describe('a field after a save that leaves the form open', () => {
  afterEach(cleanup);

  it('lets go of what was typed once the stored value moved, also when that comes back to the one typed over', () => {
    const { result, rerender } = form('a', stored);
    act(() => result.current.setName('Lake week'));
    act(() => result.current.fill.saved());
    rerender({ key: 'a', row: { ...stored, name: 'Lake week' } });
    rerender({ key: 'a', row: stored });
    expect(result.current.name).toBe(stored.name);
    expect(result.current.nameTouched).toBe(false);
  });
});

describe('a list of ticks in a form', () => {
  afterEach(cleanup);

  const list = (key: string | null, stored: string[]) =>
    renderHook(
      (props: { key: string | null; stored: string[] }) => {
        const [ticks, toggle, touched] = useFormTicks(useFormFill(props.key), new Set(props.stored));
        return { ticks: [...ticks].sort(), toggle, touched };
      },
      { initialProps: { key, stored } },
    );

  it('follows the stored list until a tick is set or cleared', () => {
    const { result, rerender } = list('pool', ['main']);
    expect(result.current.ticks).toEqual(['main']);
    rerender({ key: 'pool', stored: ['main', 'jar'] });
    expect(result.current.ticks).toEqual(['jar', 'main']);
    expect(result.current.touched).toBe(false);
  });

  it('keeps each tick the person set or cleared, and lets every other one follow', () => {
    const { result, rerender } = list('pool', ['main', 'save']);
    act(() => result.current.toggle('main'));
    act(() => result.current.toggle('card'));
    expect(result.current.ticks).toEqual(['card', 'save']);

    // another device clears "save", ticks "jar", and ticks "main" again
    rerender({ key: 'pool', stored: ['main', 'jar'] });
    expect(result.current.ticks).toEqual(['card', 'jar']);
    expect(result.current.touched).toBe(true);
  });

  it('takes a tick back with a second tap, twice in one moment too', () => {
    const { result } = list('pool', ['main']);
    act(() => {
      result.current.toggle('main');
      result.current.toggle('main');
    });
    expect(result.current.ticks).toEqual(['main']);
    act(() => result.current.toggle('main'));
    expect(result.current.ticks).toEqual([]);
  });

  it('starts from the stored list again when the form is opened anew', () => {
    const { result, rerender } = list('pool', ['main']);
    act(() => result.current.toggle('main'));
    rerender({ key: null, stored: ['main'] });
    rerender({ key: 'pool', stored: ['main'] });
    expect(result.current.ticks).toEqual(['main']);
  });
});
