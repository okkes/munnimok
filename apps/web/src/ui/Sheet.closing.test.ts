// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useFaceWhileOpen } from './Sheet';

describe('what a closing sheet shows', () => {
  afterEach(cleanup);

  const sheet = (live: boolean) =>
    renderHook((props: { open: boolean; title: string }) => useFaceWhileOpen(props.open, { title: props.title }, live), {
      initialProps: { open: true, title: 'Edit event' },
    });

  it('goes on showing what it showed while open, whatever its host hands it once closed', () => {
    const { result, rerender } = sheet(false);
    rerender({ open: true, title: 'Edit event: Lake weekend' });
    expect(result.current.title).toBe('Edit event: Lake weekend');
    // the host let the record go: drawn from this, the sheet would slide away as an empty form
    rerender({ open: false, title: 'New event' });
    expect(result.current.title).toBe('Edit event: Lake weekend');
    rerender({ open: true, title: 'New event' });
    expect(result.current.title).toBe('New event');
  });

  it('follows its host where a closed sheet is read through its mounted fields', () => {
    const { result, rerender } = sheet(true);
    rerender({ open: false, title: 'New event' });
    expect(result.current.title).toBe('New event');
  });
});
