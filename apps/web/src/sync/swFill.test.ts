// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { MunniDB, identityDbName } from '@/db/schema';
import { Repo } from '@/db/repo';
import { SPACE_ROLES_KEY } from './spaceAccess';
import { HlcClock } from './hlc';
import { fillFromWorker } from './swFill';
import { prepareReviewSuggestions } from '@/application/reviewSuggestions';
import type { SwSession } from './swSync';

const SPACE = 'sw-space';
let identity = 0;
const opened: string[] = [];
afterEach(async () => {
  for (const name of opened.splice(0)) await new DexieBackend(new MunniDB(name)).destroy();
});

/** an identity's store as the page left it: a shop filed before, and a payment of that shop waiting for the review */
async function seeded(roles?: Record<string, string>): Promise<{ session: SwSession; name: string }> {
  identity += 1;
  const session: SwSession = { apiUrl: 'http://api.invalid', identityKey: `user_sw-fill-${identity}`, bearer: 't', expiresAt: Date.now() + 60_000 };
  const name = identityDbName(session.identityKey);
  opened.push(name);
  const store = new DexieBackend(new MunniDB(name));
  const seed = new Repo(store, new HlcClock('seed'), { trackOutbox: false });
  await seed.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 } as never);
  await seed.upsert('account', SPACE, 'main', { name: 'Main', type: 'checking', currency: 'EUR', balanceCents: 0, openingCents: 0, source: 'manual' } as never);
  await seed.upsert('transaction', SPACE, 'past', { accountId: 'main', date: '2026-10-02', amountCents: -1250, currency: 'EUR', merchant: 'Corner Market', catId: 'groceries', needsReview: 0 } as never);
  await seed.upsert('transaction', SPACE, 'new', { accountId: 'main', date: '2026-11-20', amountCents: -2300, currency: 'EUR', merchant: 'Corner Market', needsReview: 1 } as never);
  if (roles) await store.metaPut(SPACE_ROLES_KEY, roles);
  store.close();
  return { session, name };
}

async function read(name: string) {
  const store = new DexieBackend(new MunniDB(name));
  try {
    return { row: await store.get('transaction', 'new'), outbox: await store.outboxAll() };
  } finally {
    store.close();
  }
}

const EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx'];

/** a module's own file for an import of the app's source; a package is none */
function resolveImport(src: string, from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(src, spec.slice(2));
  else if (spec.startsWith('.')) base = join(dirname(from), spec);
  else return null;
  return EXTENSIONS.map((ext) => base + ext).find((path) => existsSync(path)) ?? null;
}

describe('#802: the fill pass as the service worker runs it', () => {
  it('fills the announced space’s waiting rows with the page’s own pass; the row still waits, the writes wait to be sent', async () => {
    const { session, name } = await seeded();
    expect(await fillFromWorker([SPACE], { session, deadline: Date.now() + 60_000 })).toBe(1);
    const { row, outbox } = await read(name);
    expect(row).toMatchObject({ catId: 'groceries', needsReview: 1 });
    const op = outbox.find((queued) => queued.entityId === 'new');
    expect(op?.fields).toMatchObject({ catId: 'groceries' });
    // the worker's own name in its stamps, the same one each time it wakes
    expect(op?.hlc).toMatch(/-w[0-9a-f]{11}$/);
    expect(await fillFromWorker([SPACE], { session, deadline: Date.now() + 60_000 })).toBe(0);
  });

  it('no session (signed out, an offline or demo profile), an event out of time, or a space only read here: nothing is written', async () => {
    const { session, name } = await seeded();
    expect(await fillFromWorker([SPACE], { session: null, deadline: Date.now() + 60_000 })).toBe(0);
    expect(await fillFromWorker([SPACE], { session, deadline: Date.now() - 1 })).toBe(0);
    expect((await read(name)).row?.catId ?? null).toBeNull();

    const reader = await seeded({ [SPACE]: 'reader' });
    expect(await fillFromWorker([SPACE], { session: reader.session, deadline: Date.now() + 60_000 })).toBe(0);
    expect((await read(reader.name)).row?.catId ?? null).toBeNull();
  });

  it('the page prepares a space the worker prepared again: the worker has no rates for a receipt in another currency', async () => {
    const { session, name } = await seeded();
    await fillFromWorker([SPACE], { session, deadline: Date.now() + 60_000 });
    const store = new DexieBackend(new MunniDB(name));
    try {
      const prepared: string[] = [];
      await prepareReviewSuggestions(store, undefined, [], prepared);
      expect(prepared).toEqual([SPACE]);
    } finally {
      store.close();
    }
  });

  it('the worker’s code reaches nothing of the page: the page’s data context would bring its router, which stops a worker at load', () => {
    const src = join(__dirname, '..');
    const reached = new Set<string>();
    const queue = [join(src, 'sw.ts')];
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (reached.has(file)) continue;
      reached.add(file);
      for (const [, spec] of readFileSync(file, 'utf8').matchAll(/^import\s+(?!type\b)[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
        const next = resolveImport(src, file, spec);
        if (next) queue.push(next);
      }
    }
    const names = [...reached].map((file) => relative(src, file).replaceAll('\\', '/'));
    expect(names).toContain('sync/swFill.ts');
    expect(names.filter((name) => name.startsWith('app/data') || name.startsWith('app/router'))).toEqual([]);
  });
});
