import { MunniDB } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { GenerationMovedError, SPACE_DELETED, SyncHttpError } from '@/sync/backend';
import type { PullResult, PushResult, ServerRestore, SnapshotPage, SpaceHead, SyncBackend } from '@/sync/backend';
import { SyncEngine } from '@/sync/engine';
import { NO_GENERATION } from '@/sync/generation';
import { HlcClock, encodeHlc } from '@/sync/hlc';
import { applyOp } from '@/sync/merge';
import type { Op, SyncEnvelope } from '@/sync/merge';
import { SpaceAccess } from '@/sync/spaceAccess';
import type { SpaceRole } from '@/sync/spaceAccess';

type ServerRow = Record<string, unknown> & SyncEnvelope;

/** everything a backup holds: the rows, the log, who may do what, and the restores it has been through */
interface Database {
  ops: (Op & { seq: number })[];
  rows: Map<string, Map<string, ServerRow>>;
  seen: Set<string>;
  seq: number;
  members: Map<string, Map<string, SpaceRole>>;
  erased: Set<string>;
  restores: ServerRestore[];
}

const rowKey = (entity: string, entityId: string) => `${entity}:${entityId}`;

// a server that can be put back to a backup, as deploy/nas/restore.sh does it: the night's database with one more
// restore row in it. It keeps to the real one's rules: an unknown space is made by its first push and is the pusher's,
// a feed is never made by a push, and a request that names another database is refused before anything of it is kept
export class Server {
  db: Database = { ops: [], rows: new Map(), seen: new Set(), seq: 0, members: new Map(), erased: new Set(), restores: [] };
  private restored = 0;
  snapshotPage = 100;
  /** the snapshot request with this number (from 1) fails once, like a connection that drops */
  snapshotFailsAt: number | null = null;
  snapshotCalls = 0;
  /** every request that was let in: "who verb space" */
  requests: string[] = [];
  /** false: no snapshot is offered, as to someone who reads a feed up to a point */
  snapshots = true;
  /** runs as a request arrives, before the server looks at it */
  arriving: ((request: string) => void) | null = null;
  /** per person, the connections of theirs that wait for their word */
  held = new Map<string, string[]>();

  generation(): string {
    return this.db.restores.at(-1)?.id ?? NO_GENERATION;
  }

  backup(): Database {
    return structuredClone(this.db);
  }

  putBack(night: Database, mode: 'recover' | 'rollback' = 'recover', access?: string): void {
    this.db = structuredClone(night);
    this.db.restores.push({ id: `20261226T0000${String(++this.restored).padStart(2, '0')}Z-night`, mode, ...(access ? { access } : {}) });
  }

  grant(spaceId: string, user: string, role: SpaceRole): void {
    this.db.members.set(spaceId, new Map(this.db.members.get(spaceId) ?? []).set(user, role));
  }

  row(spaceId: string, entity: string, entityId: string): ServerRow | undefined {
    return this.db.rows.get(spaceId)?.get(rowKey(entity, entityId));
  }

  /** taken out of a space, as its owner or the person does it */
  revoke(spaceId: string, user: string): void {
    this.db.members.get(spaceId)?.delete(user);
  }

  opsOf(entityId: string): Op[] {
    return this.db.ops.filter((op) => op.entityId === entityId);
  }

  head(spaceId: string): number {
    return Math.max(0, ...this.db.ops.filter((op) => op.spaceId === spaceId).map((op) => op.seq));
  }

  apply(ops: readonly Op[]): void {
    for (const op of ops) {
      if (this.db.seen.has(op.opId)) continue;
      this.db.seen.add(op.opId);
      const rows = this.db.rows.get(op.spaceId) ?? new Map<string, ServerRow>();
      this.db.rows.set(op.spaceId, rows);
      rows.set(rowKey(op.entity, op.entityId), applyOp(rows.get(rowKey(op.entity, op.entityId)) ?? null, op).row);
      this.db.ops.push({ ...op, seq: ++this.db.seq });
    }
  }

  /** the server's own write, as a bank's payment arrives: stamped by the server, under an id of its own making */
  write(spaceId: string, entity: string, entityId: string, fields: Record<string, unknown>, deleted = false): void {
    const hlc = encodeHlc({ wallMs: tick(), counter: 0, deviceId: 'server' });
    this.apply([{ opId: `server-${hlc}-${entityId}`, spaceId, entity, entityId, fields, hlc, ...(deleted ? { deleted } : {}) }]);
  }

  for(user: string): Transport {
    return new Transport(this, user);
  }
}

class Transport implements SyncBackend {
  private expected: string | null = null;
  private named: string | null = null;

  constructor(
    private readonly server: Server,
    private readonly user: string,
  ) {}

  expect(generation: string | null): void {
    this.expected = generation;
  }

  generation(): string | null {
    return this.named;
  }

  async restores(): Promise<ServerRestore[]> {
    return structuredClone(this.server.db.restores);
  }

  private answer(verb: string, spaceId = ''): void {
    this.server.arriving?.(`${this.user} ${verb} ${spaceId}`.trim());
    const current = this.server.generation();
    this.named = current;
    if (this.expected !== null && this.expected !== current) throw new GenerationMovedError(current);
    this.server.requests.push(`${this.user} ${verb} ${spaceId}`.trim());
  }

  private role(spaceId: string): SpaceRole {
    if (this.server.db.erased.has(spaceId)) throw new SyncHttpError(403, undefined, SPACE_DELETED);
    const role = this.server.db.members.get(spaceId)?.get(this.user);
    if (!role) throw new SyncHttpError(403);
    return role;
  }

  async push(spaceId: string, _clientId: string, ops: Op[]): Promise<PushResult> {
    this.answer('push', spaceId);
    const { db } = this.server;
    if (!db.members.has(spaceId) && !db.erased.has(spaceId) && !spaceId.startsWith('feed-')) db.members.set(spaceId, new Map([[this.user, 'owner']]));
    const role = this.role(spaceId);
    if (role === 'reader') throw new SyncHttpError(403);
    this.server.apply(ops);
    if (role === 'owner' && ops.some((op) => op.entity === 'space' && op.deleted)) {
      db.erased.add(spaceId);
      db.members.delete(spaceId);
    }
    return { lastSeq: this.server.head(spaceId) };
  }

  async pull(spaceId: string, since: number): Promise<PullResult> {
    this.answer('pull', spaceId);
    this.role(spaceId);
    const ops = this.server.db.ops.filter((op) => op.spaceId === spaceId && op.seq > since);
    return { ops, latestSeq: this.server.head(spaceId), nextSince: ops.at(-1)?.seq ?? since };
  }

  async snapshot(spaceId: string, after?: string): Promise<SnapshotPage | null> {
    this.answer('snapshot', spaceId);
    this.role(spaceId);
    if (!this.server.snapshots) return null;
    if (++this.server.snapshotCalls === this.server.snapshotFailsAt) {
      this.server.snapshotFailsAt = null;
      throw new TypeError('connection lost');
    }
    const rows = this.server.db.rows.get(spaceId) ?? new Map<string, ServerRow>();
    const keys = [...rows.keys()].filter((key) => after === undefined || key > after).sort((a, b) => (a < b ? -1 : 1));
    const page = keys.slice(0, this.server.snapshotPage);
    return {
      rows: page.map((key) => {
        const { fieldVersions, deleted: _deleted, ...data } = rows.get(key) as ServerRow;
        const at = key.indexOf(':');
        return { entity: key.slice(0, at), entityId: key.slice(at + 1), data, fieldVersions };
      }),
      latestSeq: this.server.head(spaceId),
      next: page.length < keys.length ? (page.at(-1) as string) : null,
    };
  }

  async listSpaces(): Promise<string[]> {
    return (await this.heads()).map((head) => head.spaceId);
  }

  async heads(): Promise<SpaceHead[]> {
    this.answer('heads');
    const heads: SpaceHead[] = [...this.server.db.members]
      .filter(([, members]) => members.has(this.user))
      .map(([spaceId, members]) => ({ spaceId, latestSeq: this.server.head(spaceId), role: members.get(this.user) as string }));
    // the person's and no space's: said once in the answer
    return heads.map((head, at) => (at === 0 ? { ...head, heldConnections: this.server.held.get(this.user) ?? [] } : head));
  }
}

// one clock for every device and the server: a later write is later wherever it was made
let wall = 1_000_000;
const tick = () => ++wall;
const dbs: MunniDB[] = [];

/** every device's database goes with the test that made it */
export async function forgetDevices(): Promise<void> {
  while (dbs.length) await (dbs.pop() as MunniDB).delete();
}

export function device(name: string, user: string, server: Server, dbName = `put_back_${name}_${crypto.randomUUID()}`) {
  const db = new MunniDB(dbName);
  dbs.push(db);
  const store = new DexieBackend(db);
  const access = new SpaceAccess(store);
  const repo = new Repo(store, new HlcClock(name, undefined, tick), { trackOutbox: true, readOnly: (spaceId: string) => access.isReadOnly(spaceId) });
  const engine = new SyncEngine(store, repo, server.for(user), name, { access });
  return { db, store, repo, engine, access };
}
export type Device = ReturnType<typeof device>;

export const HOME = { name: 'Home', kind: 'shared' as const, currency: 'EUR', periodType: 'month' as const, periodDay: 1 };
export const TRIP = { ...HOME, name: 'Trip' };

/** Ann's space "Home" with one account, on her phone and on Ben's, who may write in it */
export async function household(server: Server, ben: SpaceRole = 'contributor'): Promise<{ a: Device; b: Device }> {
  const a = device('annPhone', 'ann', server);
  await a.repo.upsert('space', 's1', 's1', HOME);
  await a.repo.upsert('account', 's1', 'acc1', { name: 'Current', balanceCents: 100 });
  await a.engine.syncAll();
  server.grant('s1', 'ben', ben);
  const b = device('benPhone', 'ben', server);
  await b.engine.syncAll();
  return { a, b };
}
