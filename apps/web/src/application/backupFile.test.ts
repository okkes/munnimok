// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { getClock } from '@/db/device';
import { Repo } from '@/db/repo';
import { MunniDB } from '@/db/schema';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { SealedFileError, openSealedFile, sealFile } from '@/lib/sealedFile';
import { HlcClock, compareHlc } from '@/sync/hlc';
import { BACKUP_AT_KEY, openBackup, writeBackup } from './backupFile';
import type { BackupHead } from './backupFile';

const SPACE = 's1';
const PASSWORD = 'correct horse';

const stores: DexieBackend[] = [];
let seq = 0;
const store = (): DexieBackend => {
  const made = new DexieBackend(new MunniDB(`munni_backup_${++seq}`));
  stores.push(made);
  return made;
};
beforeEach(() => localStorage.clear());
afterEach(async () => {
  for (const s of stores.splice(0)) await s.destroy();
});

async function profile(clock = new HlcClock('old-phone')): Promise<DexieBackend> {
  const from = store();
  const repo = new Repo(from, clock, { trackOutbox: false });
  await repo.upsert('space', SPACE, SPACE, { name: 'Home', kind: 'personal', currency: 'EUR', periodType: 'month', periodDay: 1 });
  for (const n of [1, 2, 3]) await repo.upsert('account', SPACE, `a${n}`, { name: `Account ${n}`, type: 'checking', balanceCents: n });
  await repo.remove('account', SPACE, 'a3');
  await from.putMany('receiptFile', Array.from({ length: 9 }, (_, n) => ({ id: `p${n}`, spaceId: SPACE, receiptId: 'r', dataUrl: `data:image/png;base64,${n}`, fieldVersions: {}, deleted: 0 })));
  await repo.upsert('receipt', SPACE, 'r', { source: 'photo', date: '2026-11-12', totalCents: 7666, items: [{ name: 'Made-up fuel', qty: 41.237, unit: 'l', unitCents: 186, unitExact: '1.859', totalCents: 7666, sure: 'est' }] });
  await from.metaPut('activeSpaceId', SPACE);
  await from.metaPut('connectionSyncCsk', 'a key of this phone');
  await from.connectorConnPut({ id: 'shop-1', provider: 'shop', state: 'active', refreshedAt: '2026-01-01T00:00:00Z' });
  return from;
}

async function saved(from: DexieBackend, onProgress?: (done: number, total: number) => void): Promise<Blob> {
  const parts: BlobPart[] = [];
  await writeBackup(from, { name: 'Sam', picture: 'leaf|mint' }, PASSWORD, 7, async (bytes) => void parts.push(bytes as BlobPart), onProgress);
  return new Blob(parts);
}

async function sealedLines(lines: unknown[], head: Partial<BackupHead> = {}): Promise<Blob> {
  const parts: BlobPart[] = [];
  async function* source() {
    for (const line of lines) yield `${JSON.stringify(line)}\n`;
  }
  await sealFile(async (bytes) => void parts.push(bytes), PASSWORD, { name: 'Sam', at: '2026-01-01T00:00:00Z', protocol: CLIENT_PROTOCOL, build: 1, total: 1, ...head }, source());
  return new Blob(parts);
}

describe('the backup file of a profile on one device (#739)', () => {
  it('brings the whole profile to another device: rows, pictures, what was removed, and the device’s notes', async () => {
    const from = await profile();
    const steps: number[] = [];
    const file = await saved(from, (done, total) => steps.push(done / total));
    expect(steps.at(-1)).toBe(1);

    const backup = await openBackup(file, PASSWORD);
    expect(backup.head).toMatchObject({ name: 'Sam', picture: 'leaf|mint', build: 7, total: 15 });
    const to = store();
    await backup.fill(to);

    for (const id of ['a1', 'a2', 'a3']) expect(await to.get('account', id)).toEqual(await from.get('account', id));
    expect((await to.get('account', 'a3'))?.deleted).toBe(1);
    expect((await to.get('receipt', 'r'))?.items?.[0].unitExact).toBe('1.859');
    expect(await to.get('receipt', 'r')).toEqual(await from.get('receipt', 'r'));
    expect(await to.allRows('receiptFile')).toEqual(await from.allRows('receiptFile'));
    expect((await to.metaGet('activeSpaceId'))?.value).toBe(SPACE);
    expect((await to.metaGet(BACKUP_AT_KEY))?.value).toBe(backup.head.at);
    expect((await to.allRows('activity')).map((row) => [row.kind, row.actorName, row.detail])).toEqual([['backupOpened', 'Sam', backup.head.at.slice(0, 10)]]);
  });

  it('hands on no sign-in of the device it was made on', async () => {
    const opened = await openSealedFile(await saved(await profile()), PASSWORD);
    const text: string[] = [];
    for await (const line of opened.lines()) text.push(line);
    expect(text.join('\n')).not.toContain('a key of this phone');
    expect(text.join('\n')).not.toContain('shop-1');
  });

  it('from a phone whose clock ran ahead: what is changed here afterwards is the newer writing', async () => {
    const ahead = new HlcClock('old-phone', undefined, () => Date.now() + 3 * 24 * 3_600_000);
    const to = store();
    await (await openBackup(await saved(await profile(ahead)), PASSWORD)).fill(to);
    const theirs = (await to.get('account', 'a1'))?.fieldVersions.name as string;
    await new Repo(to, getClock(), { trackOutbox: false }).upsert('account', SPACE, 'a1', { name: 'Renamed here' });
    const row = await to.get('account', 'a1');
    expect(row?.name).toBe('Renamed here');
    expect(compareHlc(row?.fieldVersions.name as string, theirs)).toBeGreaterThan(0);
  });

  it.each([
    ['a protocol this app does not know yet', [{ end: 0 }], { protocol: CLIENT_PROTOCOL + 1 }, 'newer'],
    ['rows of a kind this app does not know', [{ rows: 'moonPhase', page: [{ id: 'x' }] }, { end: 1 }], {}, 'newer'],
    ['fewer rows than it says', [{ key: 'a', value: 1 }, { end: 2 }], {}, 'damaged'],
    ['no end', [{ key: 'a', value: 1 }], {}, 'damaged'],
  ])('refuses a file with %s', async (_, lines, head, fault) => {
    const file = await sealedLines(lines, head);
    const work = openBackup(file, PASSWORD).then((backup) => backup.fill(store()));
    await expect(work).rejects.toEqual(expect.objectContaining({ fault }));
    await expect(work).rejects.toBeInstanceOf(SealedFileError);
  });
});
