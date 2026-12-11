// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
// harness registers RTL cleanup between tests
import '@/test/harness';
import { ChallengeCard } from './ChallengeCard';
import type { ChallengeCardProps } from './ChallengeCard';
import type { ChallengeView } from './types';

const passive = (promptKey?: string): ChallengeView => ({
  id: 'c1',
  type: 'app_approval',
  answerKind: 'text',
  promptKey,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
});

function show(challenge: ChallengeView, extra: Partial<Pick<ChallengeCardProps, 'provider' | 'step' | 'onRestart'>> = {}) {
  const onAnswer = vi.fn();
  render(
    <LangProvider>
      <ChallengeCard provider="amazon" sessionId="s1" challenge={challenge} busy={false} onAnswer={onAnswer} {...extra} />
    </LangProvider>,
  );
  return onAnswer;
}

describe('ChallengeCard: a passive challenge', () => {
  it('#720: an approval in the bank’s app names the bank and offers nothing to press — the run sees the approval itself', () => {
    const onRestart = vi.fn();
    show(passive('connect.ing.challenge.app_approval'), { provider: 'ing-nl', step: 'awaiting_human', onRestart });
    expect(screen.getByTestId('connect-waiting').textContent).toContain('Waiting for your approval in the ING app — munni notices it by itself.');
    expect(screen.getByTestId('connect-approval-until').textContent).toMatch(/munni waits until \d\d:\d\d at the latest/);
    expect(screen.queryByTestId('connect-answer-submit')).toBeNull();
    expect(document.body.textContent).not.toMatch(/party’s app/);
    fireEvent.click(screen.getByTestId('connect-approval-restart'));
    expect(onRestart).toHaveBeenCalledOnce();
  });

  it('#720: once the run moved past the wait, the card says the approval arrived', () => {
    show(passive(), { provider: 'ing-nl', step: 'finalizing' });
    expect(screen.getByTestId('connect-challenge-prompt').textContent).toBe('Approve the login in the ING app');
    expect(screen.getByTestId('connect-approval-noticed').textContent).toBe('Approval received — finishing the sign-in at ING…');
    expect(screen.queryByTestId('connect-waiting')).toBeNull();
  });

  it('#720: a code to scan is waited on the same way, nothing to press', () => {
    show({ ...passive(), type: 'qr_display' });
    expect(screen.getByTestId('connect-waiting').textContent).toContain('munni notices it by itself');
    expect(screen.queryByTestId('connect-answer-submit')).toBeNull();
  });

  it('#623: a check in the browser window is not dressed as an approval in an app — the only one that waits on the person’s word', () => {
    const onAnswer = show(passive('connect.challenge.captcha_in_browser'));
    expect(screen.getByTestId('connect-challenge-prompt').textContent).toMatch(/window that opened/);
    expect(screen.getByTestId('connect-waiting').textContent).toBe('Waiting for the check in that window…');
    expect(screen.getByTestId('connect-waiting').textContent).not.toMatch(/app/i);
    fireEvent.click(screen.getByText('I passed the check — continue'));
    expect(onAnswer).toHaveBeenCalledWith('');
  });
});

describe('ChallengeCard: a code to type', () => {
  it('a code from a text message is still typed and sent', () => {
    const onAnswer = show({ id: 'c2', type: 'mfa_code', answerKind: 'text', delivery: 'app', length: 6, expiresAt: new Date(Date.now() + 600_000).toISOString() }, { provider: 'jumbo' });
    expect(screen.getByTestId('connect-challenge-prompt').textContent).toContain('shown in the Jumbo app');
    fireEvent.change(screen.getByTestId('connect-answer'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('connect-answer-submit'));
    expect(onAnswer).toHaveBeenCalledWith('123456');
  });
});
