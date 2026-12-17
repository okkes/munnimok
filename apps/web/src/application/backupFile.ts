import type { StorageBackend } from '@/db/backend';
import { getClock } from '@/db/device';
import { Repo } from '@/db/repo';
import { ENTITY_NAMES } from '@/db/types';
import type { EntityName } from '@/db/types';
import { CLIENT_PROTOCOL } from '@/lib/protocol';
import { SealedFileError, openSealedFile, sealFile } from '@/lib/sealedFile';
import { compareHlc } from '@/sync/hlc';
import type { SyncEnvelope } from '@/sync/merge';
import { CONNECTION_SECRETS } from './connectionSync';

// a profile that lives on one device alone, as a file: everything in it but the sign-ins of shops and banks, sealed with
// a password. It is written and read a page at a time

type Row = Record<string, unknown> & { id: string };

type Line = { rows: EntityName; page: Row[] } | { key: string; value: unknown } | { end: number };

export interface BackupHead {
  name: string;
  picture?: string;
  at: string;
  /** rises whenever an older munni would read a row wrongly (lib/protocol) */
  protocol: number;
  build: number;
  total: number;
}

/** when the last one was saved: the device's own note, and a restored profile's as well */
export const BACKUP_AT_KEY = 'backupFileAt';

const PAGE = 500;
/** …and of a table that holds pictures: one row is megabytes */
const PICTURE_PAGE = 1;
const PICTURES: ReadonlySet<EntityName> = new Set<EntityName>(['receipt', 'receiptFile', 'eventFile']);

export type Progress = (done: number, total: number) => void;

export const backupFileName = (day: string): string => `munni-backup-${day}.munni`;

/** writes the sealed file, piece by piece */
export async function writeBackup(
  store: StorageBackend,
  profile: Pick<BackupHead, 'name' | 'picture'>,
  password: string,
  build: number,
  write: (bytes: Uint8Array) => Promise<void>,
  onProgress?: Progress,
): Promise<void> {
  const ids = new Map<EntityName, string[]>();
  for (const entity of ENTITY_NAMES) ids.set(entity, await store.idsOf(entity));
  const keys = (await store.metaKeys()).filter((key) => !CONNECTION_SECRETS.includes(key));
  const total = [...ids.values()].reduce((sum, of) => sum + of.length, keys.length);

  async function* lines(): AsyncGenerator<string> {
    let done = 0;
    const text = (line: Line) => `${JSON.stringify(line)}\n`;
    for (const [entity, of] of ids) {
      const size = PICTURES.has(entity) ? PICTURE_PAGE : PAGE;
      for (let at = 0; at < of.length; at += size) {
        const page = (await store.getMany(entity, of.slice(at, at + size))) as unknown as Row[];
        if (page.length === 0) continue;
        yield text({ rows: entity, page });
        done += page.length;
        onProgress?.(done, total);
      }
    }
    for (const key of keys) {
      const row = await store.metaGet(key);
      if (!row) continue;
      yield text({ key, value: row.value });
      done += 1;
    }
    yield text({ end: done });
    onProgress?.(total, total);
  }

  const head: BackupHead = { ...profile, at: new Date().toISOString(), protocol: CLIENT_PROTOCOL, build, total };
  await sealFile(write, password, head, lines());
}

export interface OpenedBackup {
  head: BackupHead;
  /** into an empty store. Throws when the file does not hold all it says: the caller throws that store away */
  fill: (store: StorageBackend, onProgress?: Progress) => Promise<void>;
}

const newestStamp = (page: Row[], than: string): string => {
  let newest = than;
  for (const row of page) {
    for (const stamp of Object.values((row as Partial<SyncEnvelope>).fieldVersions ?? {})) if (compareHlc(stamp, newest) > 0) newest = stamp;
  }
  return newest;
};

function readLine(text: string): Line {
  const line = JSON.parse(text) as Line;
  if ('rows' in line && !ENTITY_NAMES.includes(line.rows)) throw new SealedFileError('newer');
  return line;
}

/** throws a SealedFileError: what is wrong with the file or the password */
export async function openBackup(file: Blob, password: string): Promise<OpenedBackup> {
  const opened = await openSealedFile(file, password);
  const head = opened.head as BackupHead;
  if (typeof head.protocol !== 'number' || typeof head.name !== 'string') throw new SealedFileError('foreign');
  if (head.protocol > CLIENT_PROTOCOL) throw new SealedFileError('newer');

  const fill = async (store: StorageBackend, onProgress?: Progress) => {
    let done = 0;
    let end = -1;
    let newest = '';
    const held = new Map<EntityName, number>();
    for await (const text of opened.lines()) {
      const line = readLine(text);
      if ('end' in line) {
        end = line.end;
      } else if ('rows' in line) {
        await store.putMany(line.rows, line.page);
        held.set(line.rows, (held.get(line.rows) ?? 0) + line.page.length);
        newest = newestStamp(line.page, newest);
        done += line.page.length;
      } else {
        await store.metaPut(line.key, line.value);
        done += 1;
      }
      onProgress?.(Math.min(done, head.total), head.total);
    }
    if (end !== done) throw new SealedFileError('damaged');
    for (const [entity, count] of held) {
      const stands = (await store.idsOf(entity)).length;
      if (stands !== count) throw new Error(`the restored ${entity} holds ${stands} of ${count}`);
    }
    await store.metaPut(BACKUP_AT_KEY, head.at);
    // written on another phone, perhaps one whose clock ran ahead: what is changed here from now on is newer
    if (newest) getClock().observe(newest);
    const spaceId = (await store.metaGet('activeSpaceId'))?.value as string | undefined;
    if (!spaceId) return;
    const repo = new Repo(store, getClock(), { trackOutbox: false });
    await repo.upsert('activity', spaceId, repo.newId(), { kind: 'backupOpened', actorName: head.name, detail: head.at.slice(0, 10), at: new Date().toISOString() });
  };
  return { head, fill };
}
