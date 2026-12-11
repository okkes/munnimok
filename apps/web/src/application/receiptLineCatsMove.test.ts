// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { MunniDB } from '@/db/schema';
import { Repo } from '@/db/repo';
import { DexieBackend } from '@/db/backend';
import { HlcClock } from '@/sync/hlc';
import type { ReceiptRow } from '@/db/types';
import { lineMark } from '@/domain/receiptLineCats';
import { foldLineCats, plainNameKey, turkishNameKey } from './receiptLineCatsMove';

const SPACE = 'space-1';
const FEED = 'feed-ah';
const PHOTO = 'photo-1';
const FETCHED = 'rcp2:ah:conn-1:o-1';
const OLD = '000000100-0000-devA';
const LATER = '000000200-0000-devB';
let counter = 0;
let backend: DexieBackend;
let repo: Repo;

beforeEach(() => {
  backend = new DexieBackend(new MunniDB(`receipt_line_cats_${++counter}`));
  repo = new Repo(backend, new HlcClock('dev'), { trackOutbox: true });
});

/** rows as the older builds wrote them, arriving as any change does */
const arrive = (spaceId: string, entityId: string, fields: Record<string, unknown>, hlc = OLD, deleted = false) =>
  repo.applyRemoteOps([{ opId: `op-${entityId}-${hlc}`, spaceId, entity: 'receipt', entityId, hlc, fields, ...(deleted ? { deleted: true } : {}) }]);

const oldPhoto = () =>
  arrive(SPACE, PHOTO, {
    source: 'photo',
    date: '2026-11-03',
    totalCents: 2099,
    items: [
      { name: 'KRUIMELVLAAI', totalCents: 1299, catId: 'grocerySnacks' },
      { name: 'Appels', qty: 0.75, unitCents: 1200, totalCents: 900, catId: 'c-own-fruit' },
      { name: 'BONUS VLAAI', totalCents: -100, kind: 'discount' },
    ],
  });

const oldFetched = () =>
  arrive(FEED, FETCHED, {
    source: 'ah',
    date: '2026-11-03',
    totalCents: 2292,
    items: [
      { name: 'KIKKERERWTEN  400G', qty: 2, totalCents: 178 },
      { name: 'POSTZEGELS', totalCents: 1100 },
      { name: 'BONUS', totalCents: -50 },
      { name: 'STATIEGELD', totalCents: 15, kind: 'deposit' },
      { name: 'USB-C KABEL 1M', totalCents: 999 },
      { name: 'Melk', totalCents: 50 },
    ],
    itemCats: { 'kikkererwten 400g': 'groceryVegetables', postzegels: '', statiegeld: 'groceries', 'usb-c kabel 1m': 'c-own-gadgets' },
    itemCatsFor: ['list-a'],
  });

const stored = async (id: string): Promise<ReceiptRow & { itemCats?: unknown; itemCatsFor?: unknown }> => (await backend.get('receipt', id))!;

describe('the reader’s answers kept before move to one answer per line', () => {
  // the server's ReceiptLineCatsFold pins the same ids, stamps and contents: whichever writes second changes nothing
  it('a photo: its lines lose the answer they carried, a weighed quantity gets its kilograms, a key of the list becomes the line’s answer', async () => {
    await oldPhoto();

    expect(await foldLineCats(backend, repo)).toBe(1);

    const ops = await backend.outboxAll();
    expect(ops).toEqual([
      {
        opId: '478d2844-5141-59f6-a21e-e88179714c42',
        spaceId: SPACE,
        entity: 'receipt',
        entityId: PHOTO,
        hlc: `${OLD}~`,
        fields: {
          items: [
            { name: 'KRUIMELVLAAI', totalCents: 1299 },
            { name: 'Appels', qty: 0.75, unitCents: 1200, totalCents: 900, unit: 'kg' },
            { name: 'BONUS VLAAI', totalCents: -100, kind: 'discount' },
          ],
          lineCats: { '0': { of: '1n2ur4j', s: 'cat', k: 'grocerySnacks', v: '0' } },
        },
      },
    ]);
    expect((await stored(PHOTO)).items?.some((item) => 'catId' in item)).toBe(false);
  });

  it('a fetched receipt: each product line takes the answer kept for its name, "none fits" to be asked once more; the names go', async () => {
    await oldFetched();

    expect(await foldLineCats(backend, repo)).toBe(1);

    const ops = await backend.outboxAll();
    expect(ops).toEqual([
      {
        opId: '836de319-a7a9-51d6-aad0-9271cc1a7164',
        spaceId: FEED,
        entity: 'receipt',
        entityId: FETCHED,
        hlc: `${OLD}~`,
        fields: {
          lineCats: {
            '0': { of: '1qvtuh7', s: 'cat', k: 'groceryVegetables', v: '0' },
            '1': { of: '1neusk4', s: 'none', v: '0' },
          },
          itemCats: null,
          itemCatsFor: null,
        },
      },
    ]);
    expect(await stored(FETCHED)).toMatchObject({ itemCats: null, itemCatsFor: null });
  });

  it('a second run writes nothing', async () => {
    await oldPhoto();
    await oldFetched();
    expect(await foldLineCats(backend, repo)).toBe(2);
    await backend.outboxDelete((await backend.outboxAll()).map((op) => op.opId));

    expect(await foldLineCats(backend, repo)).toBe(0);
    expect(await backend.outboxAll()).toHaveLength(0);
  });

  it('a later write of the answers wins over the move, whether it arrives before or after it', async () => {
    await oldFetched();
    await foldLineCats(backend, repo);
    const newer = { '1': { of: 'x', s: 'cat', k: 'extraOther', v: 'c1' } };
    await arrive(FEED, FETCHED, { lineCats: newer }, LATER);
    expect((await stored(FETCHED)).lineCats).toEqual(newer);

    // a copy that already holds the newer answers when it moves the old ones keeps them
    await oldPhoto();
    await arrive(SPACE, PHOTO, { lineCats: newer }, LATER);
    await foldLineCats(backend, repo);
    expect((await stored(PHOTO)).lineCats).toEqual(newer);
    expect((await stored(PHOTO)).items?.[0]).toEqual({ name: 'KRUIMELVLAAI', totalCents: 1299 });
  });

  it('a removed receipt stays removed, and nothing of it is written', async () => {
    await oldPhoto();
    await arrive(SPACE, PHOTO, {}, LATER, true);

    expect(await foldLineCats(backend, repo)).toBe(0);
    expect((await stored(PHOTO)).deleted).toBe(1);
  });

  it('a photo read by a build that already keeps answers per line has nothing to move, a fraction it read without a unit included; nor has a whole quantity', async () => {
    await arrive(SPACE, 'photo-new', { source: 'photo', date: '2026-11-03', totalCents: 258, items: [{ name: 'Melk', qty: 2, unitCents: 129, totalCents: 258 }], lineCats: {} });
    await arrive(SPACE, 'photo-half', { source: 'photo', date: '2026-11-03', totalCents: 125, items: [{ name: 'Brood', qty: 0.5, unitCents: 250, totalCents: 125 }], lineCats: {} });
    await arrive(SPACE, 'photo-kg', { source: 'photo', date: '2026-11-03', totalCents: 90, items: [{ name: 'Peren', qty: 0.5, unit: 'kg', totalCents: 90 }] });

    expect(await foldLineCats(backend, repo)).toBe(0);
    expect((await stored('photo-half')).items?.[0]).not.toHaveProperty('unit');
  });

  it('a name kept by a device set to Turkish finds its answer; one an older build kept with a final sigma finds none and is asked again', async () => {
    await arrive(FEED, 'rcp2:ah:conn-1:o-2', {
      source: 'ah',
      date: '2026-11-04',
      totalCents: 628,
      items: [
        { name: 'KIKKERERWTEN', totalCents: 178 },
        { name: 'SIMIT', totalCents: 150 },
        { name: '\u039a\u0391\u03a6\u0395\u03a3', totalCents: 300 },
      ],
      itemCats: { 'k\u0131kkererwten': 'groceryVegetables', simit: 'groceryBread', '\u03ba\u03b1\u03c6\u03b5\u03c2': 'groceryCoffee' },
    });

    await foldLineCats(backend, repo);

    expect((await stored('rcp2:ah:conn-1:o-2')).lineCats).toEqual({
      '0': { of: lineMark({ name: 'KIKKERERWTEN', totalCents: 178 }), s: 'cat', k: 'groceryVegetables', v: '0' },
      '1': { of: lineMark({ name: 'SIMIT', totalCents: 150 }), s: 'cat', k: 'groceryBread', v: '0' },
    });
  });

  it('a copy that never syncs moves its own rows the same way', async () => {
    const local = new Repo(backend, new HlcClock('dev'), { trackOutbox: false });
    await oldPhoto();

    expect(await foldLineCats(backend, local)).toBe(1);
    expect((await stored(PHOTO)).lineCats?.['0']).toMatchObject({ s: 'cat', k: 'grocerySnacks', v: '0' });
  });
});

// ReceiptLineCatsFoldTests pins the same vectors: a device and the server key a name alike
describe('the key a line’s name is looked up by', () => {
  it('lowercases as .NET’s invariant lowercase does: İ keeps its dot, Σ is σ wherever it stands', () => {
    expect(plainNameKey('KIKKERERWTEN')).toBe('kikkererwten');
    expect(plainNameKey('\u0130SKENDER D\u00d6NER')).toBe('i\u0307skender d\u00f6ner');
    expect(plainNameKey('\u039a\u0391\u03a6\u0395\u03a3')).toBe('\u03ba\u03b1\u03c6\u03b5\u03c3');
  });

  it('a device set to Turkish: I is ı, İ is i', () => {
    expect(turkishNameKey('KIKKERERWTEN')).toBe('k\u0131kkererwten');
    expect(turkishNameKey('\u0130SKENDER D\u00d6NER')).toBe('iskender d\u00f6ner');
  });

  it('every run of white space is one space, none at either end: a no-break space, a tab, two spaces alike', () => {
    expect(plainNameKey('\u3000Melk\u00a0Halfvol\tVers  1L\u2028')).toBe('melk halfvol vers 1l');
    expect(turkishNameKey(' \ufeffMelk\u00a0Halfvol\tVers  1L ')).toBe('melk halfvol vers 1l');
  });
});
