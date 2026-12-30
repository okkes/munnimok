// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
import type { ChangeOutcome } from '@/lib/serverChange';
import { ChangeNote, changeTuning, troubleSaysOr, useServerChange } from './serverChange';
import type { ChangeSaid } from './serverChange';

describe('a step with words of its own for a try that never left the device', () => {
  const t = ((key: string) => key) as Parameters<typeof troubleSaysOr>[0];
  const says = (said: ChangeSaid | null) => troubleSaysOr(t, said, 'receipt.shareFailed');

  it('keeps those words for a try that never left, and takes the shared ones for an answer that got lost or a refusal', () => {
    expect(says('notSent')).toBe('receipt.shareFailed');
    expect(says('unknown')).toBe('change.unconfirmed');
    expect(says('refused')).toBe('change.refused');
    expect(says(null)).toBeNull();
  });
});

const standard = [...changeTuning.checkAfterMs];
const send = vi.fn<(key: string) => Promise<ChangeOutcome>>();
const stands = vi.fn<() => Promise<boolean | null>>();
const landed = vi.fn();

function Page() {
  const change = useServerChange();
  const press = (intent: string) => void change.run({ intent, send, stands, landed });
  return (
    <>
      <button data-testid="press" onClick={() => press('a')} />
      <button data-testid="press-other" onClick={() => press('b')} />
      <ChangeNote said={change.said} testId="note" />
    </>
  );
}
const show = () =>
  render(
    <LangProvider>
      <Page />
    </LangProvider>,
  );
const backOnline = () => act(async () => void window.dispatchEvent(new Event('online')));

describe('a change the person asked the server for', () => {
  beforeEach(() => {
    // no look by the clock: each test says when the connection is back
    changeTuning.checkAfterMs = [60_000];
    send.mockReset();
    stands.mockReset();
    landed.mockReset();
  });
  afterEach(() => {
    cleanup();
    changeTuning.checkAfterMs = standard;
  });

  it('says what the server said, or that nothing left', async () => {
    show();
    send.mockResolvedValueOnce('done');
    fireEvent.click(screen.getByTestId('press'));
    await waitFor(() => expect(landed).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('note')).toBeNull();

    send.mockResolvedValueOnce('refused');
    fireEvent.click(screen.getByTestId('press'));
    expect((await screen.findByTestId('note')).textContent).toContain('did not accept');

    send.mockResolvedValueOnce('notSent');
    fireEvent.click(screen.getByTestId('press'));
    await waitFor(() => expect(screen.getByTestId('note').textContent).toBe('That did not go through. Check your connection and try again.'));
    expect(landed).toHaveBeenCalledTimes(1);
    expect(stands).not.toHaveBeenCalled();
  });

  it('an answer that got lost: with the connection back the change is found, told, and not asked again', async () => {
    show();
    send.mockResolvedValue('unknown');
    stands.mockResolvedValue(true);
    fireEvent.click(screen.getByTestId('press'));
    expect((await screen.findByTestId('note')).textContent).toBe("Couldn't confirm the change. Check your connection and try again.");
    expect(landed).not.toHaveBeenCalled();

    await backOnline();
    await waitFor(() => expect(screen.getByTestId('note').textContent).toBe('The change went through after all.'));
    expect([send.mock.calls.length, landed.mock.calls.length]).toEqual([1, 1]);
  });

  it('a change that is not there is offered again, under the key it had', async () => {
    show();
    send.mockResolvedValueOnce('unknown').mockResolvedValueOnce('done').mockResolvedValueOnce('done');
    stands.mockResolvedValue(false);
    fireEvent.click(screen.getByTestId('press'));
    await screen.findByTestId('note');
    await backOnline();
    await waitFor(() => expect(screen.getByTestId('note').textContent).toBe('The change did not arrive. You can try again.'));

    fireEvent.click(screen.getByTestId('press'));
    await waitFor(() => expect(landed).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[1][0]).toBe(send.mock.calls[0][0]);
    // done: the next press is a wish of its own
    fireEvent.click(screen.getByTestId('press'));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2][0]).not.toBe(send.mock.calls[0][0]);
  });

  it('pressed again before that: the server is asked how things stand first', async () => {
    show();
    send.mockResolvedValue('unknown');
    stands.mockResolvedValueOnce(null).mockResolvedValueOnce(true);
    fireEvent.click(screen.getByTestId('press'));
    await screen.findByTestId('note');

    // it cannot say: nothing is repeated on a guess
    fireEvent.click(screen.getByTestId('press'));
    await waitFor(() => expect(stands).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('note').textContent).toContain("Couldn't confirm");

    fireEvent.click(screen.getByTestId('press'));
    await waitFor(() => expect(landed).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('looks by itself after a moment, and another change lets go of the one before', async () => {
    changeTuning.checkAfterMs = [1];
    show();
    send.mockResolvedValueOnce('unknown').mockResolvedValueOnce('done');
    let say: (there: boolean) => void = () => undefined;
    stands.mockImplementation(() => new Promise((resolve) => (say = resolve)));
    fireEvent.click(screen.getByTestId('press'));
    await waitFor(() => expect(stands).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('press-other'));
    await waitFor(() => expect(landed).toHaveBeenCalledTimes(1));
    await act(async () => say(true));
    expect(landed).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('note')).toBeNull();
  });
});
