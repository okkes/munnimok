import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';
import { minorUnits } from '@/domain/currency';
import { MINOR_UNIT_RULES } from '@/domain/minorUnitFields';
import { FLOOR_STAMP, STAMP_ROOM, behindStamp } from '@/sync/hlc';
import type { HlcClock } from '@/sync/hlc';
import { DELETED_FIELD, applyOp, takeKeptStamps } from '@/sync/merge';
import type { Op, SyncEnvelope } from '@/sync/merge';
import { reportError } from '@/lib/report';
import { noteSkippedKinds } from '@/sync/skippedKinds';
import { SpaceReadOnlyError } from '@/sync/spaceAccess';
import type { StorageBackend, TableScope } from './backend';
import { InvariantViolation, rowProblems } from './invariants';
import { ENTITY_NAMES } from './types';
import type { EntityName, EntityRowMap, OutboxRow } from './types';

const KNOWN_ENTITIES: ReadonlySet<string> = new Set(ENTITY_NAMES);

/** rows whose amounts are in the currency of the payment their `txId` names */
const OF_PAYMENT: ReadonlySet<EntityName> = new Set<EntityName>(['txMeta', 'receiptLink']);

const namesPayment = (entity: EntityName, fields: Record<string, unknown>): boolean => OF_PAYMENT.has(entity) && typeof fields.txId === 'string';

/** a write's tables: its own, the outbox, and the payments whose currency its rows' amounts are in */
function scopeOf(entities: readonly EntityName[], readsPayment: boolean): TableScope[] {
  return [...new Set<TableScope>([...entities, 'outbox', ...(readsPayment ? (['transaction'] as const) : [])])];
}

/** A write that sets the currency of a row's amounts (its own, or the payment's it names) to one without two decimals
 *  says so in the same change: the start pass that rescales amounts kept in hundredths leaves such a row alone. A
 *  two-decimal row never carries the marker, nor does a row that keeps no amounts of its own; one the writer sets
 *  itself is kept */
async function withMinorUnits(store: StorageBackend, entity: EntityName, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
  if ('minorUnits' in fields || !MINOR_UNIT_RULES[entity]) return fields;
  let currency: unknown = fields.currency;
  if (typeof currency !== 'string' && namesPayment(entity, fields)) currency = (await store.get('transaction', fields.txId as string))?.currency;
  if (typeof currency !== 'string') return fields;
  const digits = minorUnits(currency);
  return digits === 2 ? fields : { ...fields, minorUnits: digits };
}

export interface RepoOptions {
  /** demo and offline identities never sync: no outbox, it would grow with nowhere to drain */
  trackOutbox: boolean;
  /** after a write that changed rows, with the kinds of row it wrote */
  onWrite?: (entities: readonly EntityName[]) => void;
  /** #505: the spaces this identity may only read — every write into one is refused */
  readOnly?: (spaceId: string) => boolean;
  /** #505: the upkeep view — a write into a read-only space is skipped instead of refused */
  skipReadOnly?: boolean;
  /** the derived view: stamps and op ids come from what a write replaces, not from the clock */
  derive?: boolean;
  /** the Repo `atomic` hands its callback: its writes already stand or fall with the set */
  inSet?: boolean;
}


const DERIVED_NS = '0b7c9d2e-6a41-4f6e-9c3b-2e8f5a7d1c64';

/** FNV-1a over the text's code points, as a signed 32-bit number */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash;
}

const fingerprint = (text: string): string => (fnv1a(text) >>> 0).toString(36).padStart(7, '0');

/** right behind the newest of the given stamps: ahead of what was seen, behind any later edit; the content's fingerprint
 *  orders two different writes from the same state alike on every device */
export function stampBehind(stamps: readonly (string | undefined)[], content: unknown): string {
  const newest = stamps.filter((stamp): stamp is string => !!stamp).reduce((max, stamp) => (stamp > max ? stamp : max), FLOOR_STAMP);
  return `${behindStamp(newest)}${fingerprint(JSON.stringify(content))}`;
}

/** the stamps a write replaces: its fields and the row's tombstone; a removal replaces the whole row */
function replacedStamps(fieldVersions: Readonly<Record<string, string>> | undefined, fields: Record<string, unknown>, deleted: boolean): (string | undefined)[] {
  const keys = deleted ? Object.keys(fieldVersions ?? {}) : [...Object.keys(fields), DELETED_FIELD];
  return keys.map((field) => fieldVersions?.[field]);
}

/** right behind the newest stamp among what the write replaces */
export function derivedStamp(fieldVersions: Readonly<Record<string, string>> | undefined, fields: Record<string, unknown>, deleted: boolean): string {
  return stampBehind(replacedStamps(fieldVersions, fields, deleted), [fields, deleted]);
}

type LocalRow = Record<string, unknown> & SyncEnvelope;

export { STAMP_ROOM };

/** the op id of a derived write: the same write from the same state is one op on every device */
export const derivedOpId = (spaceId: string, entity: string, entityId: string, hlc: string): string =>
  uuidv5(`${spaceId}|${entity}|${entityId}|${hlc}`, DERIVED_NS);

// the only write path to synced tables: every write merges via LWW and queues an outbox op,
// so local and remote edits are one operation
export class Repo {
  private upkeepView: Repo | null = null;
  private derivedView: Repo | null = null;

  constructor(
    readonly store: StorageBackend,
    private readonly clock: HlcClock,
    private readonly options: RepoOptions,
  ) {}

  newId(): string {
    return uuidv7();
  }

  canWrite(spaceId: string): boolean {
    return !this.options.readOnly?.(spaceId);
  }

  // upkeep (boot heals, pairings, matchers) skips writes into a read-only space instead of refusing:
  // the members who may write do that work (#505)
  upkeep(): Repo {
    if (this.options.skipReadOnly) return this;
    this.upkeepView ??= new Repo(this.store, this.clock, { ...this.options, skipReadOnly: true });
    return this.upkeepView;
  }

  /** for work every device may do on its own from the same synced rows: the same writes become the same ops, so a second
   *  device changes nothing and the server keeps one; a person's later edit outranks every one of them */
  derived(): Repo {
    if (this.options.derive) return this;
    this.derivedView ??= new Repo(this.store, this.clock, { ...this.options, derive: true });
    return this.derivedView;
  }

  /** false: the write is skipped (upkeep); a refused one throws before anything changed */
  private admits(spaceId: string): boolean {
    if (this.canWrite(spaceId)) return true;
    if (this.options.skipReadOnly) return false;
    throw new SpaceReadOnlyError(spaceId);
  }

  // writes inside fn are one burst: live queries hold their re-run until it ends, so a confirm's several writes
  // reach screens as ONE update; each write still commits on its own (`atomic` is the one that stands or falls whole)
  batch<T>(fn: () => Promise<T>): Promise<T> {
    return this.store.burst ? this.store.burst(fn) : fn();
  }

  /**
   * A set of writes that stands or falls together: everything `fn` writes through the Repo it is handed commits in
   * one storage transaction, queued ops included, and a throw leaves none of it. Read through `tx.store` to see the
   * set's own writes. Inside `fn`: no network and no timers (IndexedDB ends a transaction left idle), and never a write
   * through the Repo outside: on a phone that one waits for this set to end, so awaiting it would wait for ever.
   */
  async atomic<T>(fn: (tx: Repo) => Promise<T>): Promise<T> {
    const written = new Set<EntityName>();
    let result!: T;
    await this.store.transact([...ENTITY_NAMES, 'outbox', 'meta'], async (store) => {
      const inner = new Repo(store, this.clock, { ...this.options, inSet: true, onWrite: (entities) => entities.forEach((entity) => written.add(entity)) });
      result = await fn(inner);
    });
    if (written.size > 0) this.options.onWrite?.([...written]);
    return result;
  }

  /** `atomic`, or, on the Repo an `atomic` set handed out, the set already open: a step that must stand or fall whole
   *  joins the set its caller runs in rather than opening one inside it */
  together<T>(fn: (tx: Repo) => Promise<T>): Promise<T> {
    return this.options.inSet ? fn(this) : this.atomic(fn);
  }

  async upsert<E extends EntityName>(
    entity: E,
    spaceId: string,
    entityId: string,
    fields: Partial<Omit<EntityRowMap[E], keyof SyncEnvelope | 'id' | 'spaceId'>>,
  ): Promise<void> {
    await this.write(entity, spaceId, entityId, fields, false);
  }

  /** Tombstone a row. It stays in the table and is filtered from queries. */
  async remove(entity: EntityName, spaceId: string, entityId: string): Promise<void> {
    await this.write(entity, spaceId, entityId, {}, true);
  }

  // #554: many rows of one entity in ONE storage transaction (a per-row commit cost hundreds on the matcher's first pass);
  // an invariant violation refuses the whole set
  async upsertMany<E extends EntityName>(
    entity: E,
    writes: readonly { spaceId: string; entityId: string; fields: Partial<Omit<EntityRowMap[E], keyof SyncEnvelope | 'id' | 'spaceId'>> }[],
  ): Promise<void> {
    // a refused write refuses the whole set before any of it lands
    const admitted = writes.filter((w) => this.admits(w.spaceId));
    if (admitted.length === 0) return;
    let changed = 0;
    await this.store.transact(scopeOf([entity], admitted.some((w) => namesPayment(entity, w.fields))), async (tx) => {
      for (const w of admitted) {
        const local = await this.localRow(tx, entity, w.entityId);
        const fields = await withMinorUnits(tx, entity, w.fields);
        if (await this.mergeLocal(tx, local, this.opOf(local, entity, w.spaceId, w.entityId, fields, false), false)) changed += 1;
      }
    });
    if (changed > 0) this.options.onWrite?.([entity]);
  }

  /** stamps the caller derives from the content, not the clock: every device writes the same op, and one that
   *  changes nothing queues nothing — all in one storage transaction, so a run cut short leaves no half.
   *  `opId`: derived as well where the server writes the same op itself, so it keeps one of them;
   *  `asWritten`: the fields are that other writer's, word for word: nothing is added to them;
   *  `deleted`: the row is removed at that stamp (#648: the row a move left behind) */
  async upsertStamped(
    spaceId: string,
    writes: readonly { entity: EntityName; entityId: string; fields: Record<string, unknown>; hlc: string; opId?: string; deleted?: boolean; asWritten?: boolean }[],
  ): Promise<number> {
    if (writes.length === 0 || !this.admits(spaceId)) return 0;
    const ops = writes.map((w) => ({ ...this.opFor(w.entity, spaceId, w.entityId, w.fields, w.deleted === true, w.hlc), ...(w.opId ? { opId: w.opId } : {}) }));
    let changed = 0;
    await this.store.transact(scopeOf(writes.map((w) => w.entity), writes.some((w) => namesPayment(w.entity, w.fields))), async (tx) => {
      for (const [index, op] of ops.entries()) {
        const marked = op.deleted || writes[index].asWritten ? op : { ...op, fields: await withMinorUnits(tx, op.entity, op.fields) };
        if (await this.mergeLocal(tx, await this.localRow(tx, op.entity, op.entityId), marked, op.deleted === true)) changed += 1;
      }
    });
    if (changed > 0) this.options.onWrite?.([...new Set(writes.map((w) => w.entity))]);
    return changed;
  }

  private opFor(entity: EntityName, spaceId: string, entityId: string, fields: Record<string, unknown>, deleted: boolean, hlc = this.clock.now()): OutboxRow {
    return {
      opId: uuidv7(),
      spaceId,
      entity,
      entityId,
      fields,
      hlc,
      ...(deleted ? { deleted: true } : {}),
    } satisfies OutboxRow;
  }

  private async write(
    entity: EntityName,
    spaceId: string,
    entityId: string,
    fields: Record<string, unknown>,
    deleted: boolean,
  ): Promise<void> {
    if (!this.admits(spaceId)) return;
    let changed = true;
    await this.store.transact(scopeOf([entity], !deleted && namesPayment(entity, fields)), async (tx) => {
      const local = await this.localRow(tx, entity, entityId);
      const written = deleted ? fields : await withMinorUnits(tx, entity, fields);
      changed = await this.mergeLocal(tx, local, this.opOf(local, entity, spaceId, entityId, written, deleted), deleted);
    });
    if (changed) this.options.onWrite?.([entity]);
  }

  private async localRow(store: StorageBackend, entity: EntityName, entityId: string): Promise<LocalRow | null> {
    return ((await store.get(entity, entityId)) ?? null) as LocalRow | null;
  }

  // another tab or the service worker may have merged a stamp this clock never saw: the edit must still outrank it
  private opOf(local: LocalRow | null, entity: EntityName, spaceId: string, entityId: string, fields: Record<string, unknown>, deleted: boolean): OutboxRow {
    return this.options.derive ? this.derivedOp(local, entity, spaceId, entityId, fields, deleted) : this.clockedOp(local, entity, spaceId, entityId, fields, deleted);
  }

  private clockedOp(local: LocalRow | null, entity: EntityName, spaceId: string, entityId: string, fields: Record<string, unknown>, deleted: boolean): OutboxRow {
    const newest = replacedStamps(local?.fieldVersions, fields, deleted).reduce<string>((max, stamp) => (stamp && stamp > max ? stamp : max), '');
    if (newest) this.clock.observe(newest);
    return this.opFor(entity, spaceId, entityId, fields, deleted);
  }

  private derivedOp(local: LocalRow | null, entity: EntityName, spaceId: string, entityId: string, fields: Record<string, unknown>, deleted: boolean): OutboxRow {
    const hlc = derivedStamp(local?.fieldVersions, fields, deleted);
    // no room left behind that stamp: a refused op would hold up everything queued after it, so it is written as the
    // ordinary edit it then is
    if (hlc.length > STAMP_ROOM) return this.clockedOp(local, entity, spaceId, entityId, fields, deleted);
    return { ...this.opFor(entity, spaceId, entityId, fields, deleted, hlc), opId: derivedOpId(spaceId, entity, entityId, hlc) };
  }

  private async mergeLocal(store: StorageBackend, local: LocalRow | null, op: OutboxRow, deleted: boolean): Promise<boolean> {
    const { row, changed } = applyOp(local, op);
    if (!changed) return false;
    // invariants on the MERGED row: a violation blocks the write and lands in GlitchTip (a screen's validation leaked);
    // applyRemoteOps stays unchecked on purpose: convergence with data other devices own must never be refused
    const merged = { ...row, id: op.entityId, spaceId: op.spaceId };
    const problems = deleted ? [] : rowProblems(op.entity, merged);
    if (problems.length > 0) {
      const violation = new InvariantViolation(op.entity, op.entityId, problems);
      reportError('invariant', violation);
      throw violation;
    }
    await store.put(op.entity, merged);
    if (this.options.trackOutbox) await store.outboxAdd(op);
    return true;
  }

  /** stale ops are dropped by the merge; the clock observes every stamp so local edits sort after */
  async applyRemoteOps(allOps: Op[]): Promise<void> {
    // an unknown entity (retired here, still pushed by an older device or replayed from the log) is skipped:
    // one row must never stall a space's pull
    const ops = allOps.filter((op) => KNOWN_ENTITIES.has(op.entity));
    const skipped = allOps.filter((op) => !KNOWN_ENTITIES.has(op.entity));
    for (const entity of new Set(skipped.map((op) => op.entity))) {
      reportError('sync', new Error(`skipped ops of unknown entity: ${entity}`));
    }
    // #752: kept, so the build that knows the kind asks for these spaces from their start
    if (skipped.length > 0) await noteSkippedKinds(this.store, skipped);
    if (ops.length === 0) return;
    const entities = [...new Set(ops.map((op) => op.entity as EntityName))];
    await this.store.transact(entities, async (tx) => {
      // one read and one write per KIND of row: every store call is a trip into native code on a phone (#594)
      for (const entity of entities) await this.mergeInto(tx, entity, ops.filter((op) => op.entity === entity));
    });
    for (const op of ops) this.clock.observe(op.hlc);
  }

  private async mergeInto(store: StorageBackend, entity: EntityName, ops: Op[]): Promise<void> {
    type Row = Record<string, unknown> & SyncEnvelope & { id: string };
    const ids = [...new Set(ops.map((op) => op.entityId))];
    const rows = new Map(((await store.getMany(entity, ids)) as unknown as Row[]).map((row) => [row.id, row]));
    const written = new Set<string>();
    for (const op of ops) {
      const local = rows.get(op.entityId) ?? null;
      const settled = local && takeKeptStamps(local, op);
      const { row, changed } = applyOp(settled, op);
      if (!changed && settled === local) continue;
      rows.set(op.entityId, { ...row, id: op.entityId, spaceId: op.spaceId });
      written.add(op.entityId);
    }
    await store.putMany(entity, [...written].map((id) => rows.get(id) as Row));
  }
}
