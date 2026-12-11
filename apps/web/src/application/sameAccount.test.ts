// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import type { AccountRow } from '@/db/types';
import type { PartyNaming } from '@/domain/sameAccount';
import { sameAccountAnswerId, userStateSpaceId } from '@/domain/userState';
import { HlcClock } from '@/sync/hlc';
import { answerSameAccount, readSameAccountAnswers, sameAccountQuestions, startAskingSince } from './sameAccount';

const naming: PartyNaming = { aggregator: () => false, nameOf: (id) => id };
const T0 = Date.parse('2026-06-01T08:00:00Z');
const T1 = Date.parse('2026-06-02T08:00:00Z');
let counter = 0;
const open: MunniDB[] = [];

function device() {
  const db = new MunniDB(`same-account-${(counter += 1)}`);
  open.push(db);
  const store = new DexieBackend(db);
  let wall = T0;
  const repo = new Repo(store, new HlcClock('same-ui', undefined, () => wall), { trackOutbox: true });
  return { db, store, repo, at: (ms: number) => (wall = ms) };
}

const signIn = (identity: object) => localStorage.setItem('munni_session', JSON.stringify(identity));

/** one wallet a second connection brought again: the same bank and name, four payments both booked */
async function seedWallets({ store, repo, at }: ReturnType<typeof device>): Promise<AccountRow[]> {
  const wallet = { name: 'J Doe', type: 'checking' as const, source: 'connector' as const, provider: 'card-party', currency: 'EUR', balanceCents: 0 };
  at(T0);
  await repo.upsert('account', 'feed-old', 'w-old', wallet);
  at(T1);
  await repo.upsert('account', 'feed-new', 'w-new', wallet);
  for (const [i, day] of ['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25'].entries()) {
    const payment = { date: day, amountCents: -500 - i, merchant: 'SHOP', currency: 'EUR', needsReview: 1 as const };
    await repo.upsert('transaction', 'feed-old', `old-${i}`, { ...payment, accountId: 'w-old' });
    await repo.upsert('transaction', 'feed-new', `new-${i}`, { ...payment, accountId: 'w-new' });
  }
  return [(await store.get('account', 'w-old'))!, (await store.get('account', 'w-new'))!];
}

describe('"Is this the same account as …?"', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    for (const db of open.splice(0)) db.close();
  });

  it('a signed-in person’s answer is a row of their private state space, one per pair, so every device knows it', async () => {
    signIn({ kind: 'user', sub: 'person-1' });
    const { db, store, repo } = device();
    await answerSameAccount(store, repo, 'a:b', 'later');
    const space = userStateSpaceId('person-1');
    expect(await db.insightDismissals.get(sameAccountAnswerId('a:b'))).toMatchObject({ spaceId: space, insightId: 'sameAccount:a:b', answer: 'later' });
    expect((await store.outboxBySpace(space)).length).toBe(1);
    await answerSameAccount(store, repo, 'a:b', 'no');
    expect(await readSameAccountAnswers(store)).toEqual(new Map([['a:b', 'no']]));
  });

  it('a device without an account keeps its answers on the device', async () => {
    signIn({ kind: 'demo' });
    const { db, store, repo } = device();
    await answerSameAccount(store, repo, 'a:b', 'later');
    await answerSameAccount(store, repo, 'c:d', 'no');
    expect(await db.insightDismissals.count()).toBe(0);
    expect(await readSameAccountAnswers(store)).toEqual(new Map([['a:b', 'later'], ['c:d', 'no']]));
  });

  it('asks about the account that came later; fresh only when it came after the device began asking', async () => {
    signIn({ kind: 'demo' });
    const one = device();
    const held = await seedWallets(one);
    await startAskingSince(one.store, T0 + 1000);
    await startAskingSince(one.store, T1 + 1000);
    const [question] = await sameAccountQuestions(one.store, held, naming);
    expect(question).toMatchObject({ key: 'w-new:w-old', later: false, fresh: true });
    expect(question.account.id).toBe('w-new');
    expect(question.other.id).toBe('w-old');
    expect(question.evidence).toMatchObject({ name: 'J Doe', party: { word: 'card' }, payments: { pairs: 4 } });

    // a pair that was there before the device began asking is asked on All accounts, not as it lands
    const two = device();
    const before = await seedWallets(two);
    await startAskingSince(two.store, T1 + 1000);
    expect((await sameAccountQuestions(two.store, before, naming))[0]?.fresh).toBe(false);
  });

  it('"Not now" asks once more from the account’s sheet; "No, keep both" never again', async () => {
    signIn({ kind: 'demo' });
    const one = device();
    const held = await seedWallets(one);
    await answerSameAccount(one.store, one.repo, 'w-new:w-old', 'later');
    expect((await sameAccountQuestions(one.store, held, naming))[0]?.later).toBe(true);
    await answerSameAccount(one.store, one.repo, 'w-new:w-old', 'no');
    expect(await sameAccountQuestions(one.store, held, naming)).toEqual([]);
    // an account the person does not hold is never paired
    expect(await sameAccountQuestions(one.store, held.slice(0, 1), naming)).toEqual([]);
  });
});
