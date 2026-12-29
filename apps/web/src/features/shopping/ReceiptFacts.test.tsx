// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/i18n';
import { ReceiptFacts } from './ReceiptFacts';

describe('a receipt’s facts', () => {
  afterEach(cleanup);

  it('facts the device cannot store stay typed and say so; the next press stores them', async () => {
    const onSave = vi.fn(async () => undefined);
    onSave.mockRejectedValueOnce(new Error('the device is full'));
    render(
      <LangProvider>
        <ReceiptFacts receipt={{ id: 'r-made-up', date: '2026-01-05', totalCents: null, merchant: 'Corner shop' }} currency="EUR" onSave={onSave} />
      </LangProvider>,
    );
    const amount = screen.getByTestId('receipt-facts-amount') as HTMLInputElement;
    fireEvent.change(amount, { target: { value: '25' } });
    fireEvent.click(screen.getByTestId('receipt-facts-save'));
    expect((await screen.findByTestId('receipt-facts-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect(amount.value).toBe('25');
    fireEvent.click(screen.getByTestId('receipt-facts-save'));
    await waitFor(() => expect(screen.queryByTestId('receipt-facts-failed')).toBeNull());
    expect(onSave).toHaveBeenLastCalledWith({ date: '2026-01-05', totalCents: 2500, merchant: 'Corner shop' });
  });
});
