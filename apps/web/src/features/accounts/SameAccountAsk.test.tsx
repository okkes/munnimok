// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { HlcClock } from '@/sync/hlc';
import { renderApp } from '@/test/harness';

const WAIT = { timeout: 10_000 };

const read = async <T,>(fn: (db: MunniDB) => Promise<T>): Promise<T> => {
  const db = new MunniDB('munni_demo');
  try {
    return await fn(db);
  } finally {
    db.close();
  }
};

/** one credit card twice: a statement file and a connector, the same last digits, four payments both booked. `later`:
 *  how long after now the accounts land (the device began asking when All accounts first opened) */
async function seedCard(later: number) {
  const db = new MunniDB('munni_demo');
  const at = (ms: number) => new Repo(new DexieBackend(db), new HlcClock(`same-${ms}`, undefined, () => Date.now() + ms), { trackOutbox: false });
  const card = { type: 'credit' as const, currency: 'EUR', balanceCents: 0 };
  await at(later).upsert('account', 'feed-file', 'card-file', { ...card, name: 'Card export', source: 'camt053', iban: '1111****5678' });
  await at(later + 1000).upsert('account', 'feed-card', 'card-bank', {
    ...card,
    name: 'Credit card',
    source: 'connector',
    provider: 'ing-nl',
    partyType: 'credit',
    maskedNumber: '**** 5678',
    lastSyncedAt: new Date().toISOString(),
  });
  const rows = at(later);
  for (const [i, day] of ['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25'].entries()) {
    const payment = { date: day, amountCents: -1500 - i, merchant: 'SHOP', currency: 'EUR', needsReview: 1 as const };
    await rows.upsert('transaction', 'feed-file', `file-${i}`, { ...payment, accountId: 'card-file', importRef: `ing:card:${i}` });
    await rows.upsert('transaction', 'feed-card', `bank-${i}`, { ...payment, accountId: 'card-bank', importRef: `BANK-${i}` });
  }
  db.close();
}

/** All accounts opened once (the device begins asking), then the card's second source lands */
async function landed(later = 5_000) {
  const first = renderApp('/accounts');
  await screen.findByTestId('accounts-space-head-demo_space', {}, WAIT);
  await waitFor(async () => expect(await read((db) => db.meta.get('sameAccountSince'))).toBeTruthy(), WAIT);
  // closed before the card lands: a screen still open would ask at once, and the next one never asks by itself again
  first.unmount();
  await seedCard(later);
  return renderApp('/accounts');
}

describe('"Is this the same account as …?"', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('an account that lands looking like one already held asks by itself, in plain words; Yes opens the merge', async () => {
    const app = await landed();
    const ask = await screen.findByTestId('same-ask', {}, WAIT);
    expect(screen.getAllByText('Is this the same account as Card export?').length).toBeGreaterThan(0);
    expect(within(ask).getByTestId('same-this').textContent).toContain('Credit card');
    expect(within(ask).getByTestId('same-that').textContent).toContain('1111****5678');
    expect(within(ask).getByTestId('same-party').textContent).toBe('Both come from ING');
    expect(within(ask).getByTestId('same-kind').textContent).toBe('The same kind of account: Credit Card');
    expect(within(ask).getByTestId('same-digits').textContent).toBe('Both end in 5678');
    expect(within(ask).getByTestId('same-payments').textContent).toContain('4 of their 4 payments from 2026-05-04 to 2026-05-25');

    // nothing is merged by the answer: the merge flow opens with the two picked, the stronger source staying
    fireEvent.click(screen.getByTestId('same-yes'));
    await screen.findByTestId('merge-plan', {}, WAIT);
    expect(screen.getByTestId('merge-stays').textContent).toContain('**** 5678');
    expect(screen.getByTestId('merge-goes').textContent).toContain('Card export');
    expect((await read((db) => db.accounts.get('card-file')))?.mergedInto).toBeUndefined();

    // leaving the merge is leaving the question too; it never opens by itself again
    app.router.history.back();
    await waitFor(() => expect(app.router.state.location.search).toEqual({}), WAIT);
    expect(screen.queryByTestId('same-ask')).toBeNull();
    fireEvent.click(await screen.findByTestId('account-row-card-file', {}, WAIT));
    expect(await screen.findByTestId('attach-same-card-bank', {}, WAIT)).toBeTruthy();
  }, 40_000);

  it('"Not now" asks once more on the account’s sheet; "No, keep both" there is remembered', async () => {
    const app = await landed();
    fireEvent.click(await screen.findByTestId('same-later', {}, WAIT));
    await waitFor(() => expect(app.router.state.location.search).toEqual({}), WAIT);
    expect(screen.queryByTestId('same-ask')).toBeNull();

    fireEvent.click(await screen.findByTestId('account-row-card-bank', {}, WAIT));
    const note = await screen.findByTestId('attach-same-card-file', {}, WAIT);
    expect(note.textContent).toContain('Is this the same account as Card export?');
    fireEvent.click(within(note).getByTestId('attach-same-no-card-file'));
    await waitFor(() => expect(screen.queryByTestId('attach-same-card-file')).toBeNull(), WAIT);
    expect((await read((db) => db.meta.get('sameAccountAnswers')))?.value).toEqual({ 'card-bank:card-file': 'no' });
  }, 40_000);

  it('a pair that was there before asks from a card on All accounts, never by itself', async () => {
    const app = await landed(-60_000);
    const card = await screen.findByTestId('account-same-card-bank', {}, WAIT);
    expect(card.textContent).toContain('Is Credit card the same account as Card export?');
    expect(screen.queryByTestId('same-ask')).toBeNull();

    fireEvent.click(card);
    await screen.findByTestId('same-ask', {}, WAIT);
    fireEvent.click(screen.getByTestId('same-no'));
    await waitFor(() => expect(app.router.state.location.search).toEqual({}), WAIT);
    await waitFor(() => expect(screen.queryByTestId('account-same-card-bank')).toBeNull(), WAIT);
    expect((await read((db) => db.meta.get('sameAccountAnswers')))?.value).toEqual({ 'card-bank:card-file': 'no' });
  }, 40_000);
});
