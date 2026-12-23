/**
 * Firestore batch-write helper.
 *
 * Firestore commits cap at 500 ops per batch. This wrapper accepts any number
 * of staged writes and flushes them in 500-op chunks. Reads inside the same
 * logical handler should use transactions (via `runTransaction`) instead; this
 * is purely for append-only inserts and unconditional sets.
 *
 * All docs go through `buildEnvelope()` which stamps the EventEnvelope used by
 * the re-org handler for blockHash-keyed rollback.
 */
import { FieldValue, WriteBatch, type DocumentReference } from 'firebase-admin/firestore';
import { db } from './firestore.js';
import { logger } from './logger.js';
import { chainId } from './rpc.js';
import type { EventEnvelope, Hex } from './schema.js';

const MAX_BATCH_OPS = 500;

type Op =
  | { kind: 'set'; ref: DocumentReference; data: FirebaseFirestore.DocumentData; merge?: boolean }
  | { kind: 'update'; ref: DocumentReference; data: FirebaseFirestore.DocumentData }
  | { kind: 'updateIfExists'; ref: DocumentReference; data: FirebaseFirestore.DocumentData }
  | { kind: 'delete'; ref: DocumentReference };

const pathOf = (ref: DocumentReference): string => (ref as { path?: string }).path ?? ref.id;

export class Batcher {
  private ops: Op[] = [];

  set(ref: DocumentReference, data: FirebaseFirestore.DocumentData, merge = false): this {
    this.ops.push({ kind: 'set', ref, data, merge });
    return this;
  }

  update(ref: DocumentReference, data: FirebaseFirestore.DocumentData): this {
    this.ops.push({ kind: 'update', ref, data });
    return this;
  }

  /**
   * Update a doc that may not exist. A plain `update` on a missing doc fails
   * the whole Firestore batch, which rolls back every write in the block
   * range and leaves the checkpoint stuck on the same "poison" event
   * forever. This variant is dropped (with a warning) when the doc neither
   * exists in Firestore nor is created earlier in this batcher.
   */
  updateIfExists(ref: DocumentReference, data: FirebaseFirestore.DocumentData): this {
    this.ops.push({ kind: 'updateIfExists', ref, data });
    return this;
  }

  delete(ref: DocumentReference): this {
    this.ops.push({ kind: 'delete', ref });
    return this;
  }

  size(): number {
    return this.ops.length;
  }

  /** Turn conditional updates into plain updates, or drop them. */
  private async resolveConditional(ops: Op[]): Promise<Op[]> {
    if (!ops.some((o) => o.kind === 'updateIfExists')) return ops;

    // Docs whose first op here is a conditional update need a read.
    const firstOp = new Map<string, Op>();
    for (const op of ops) if (!firstOp.has(pathOf(op.ref))) firstOp.set(pathOf(op.ref), op);
    const toRead = [...firstOp.values()]
      .filter((o) => o.kind === 'updateIfExists')
      .map((o) => o.ref);
    const exists = new Map<string, boolean>();
    if (toRead.length) {
      const getAll = (db as { getAll?: (...r: DocumentReference[]) => Promise<unknown[]> }).getAll;
      const snaps = (
        typeof getAll === 'function'
          ? await getAll.apply(db, toRead)
          : await Promise.all(toRead.map((r) => r.get()))
      ) as { exists: boolean }[];
      toRead.forEach((r, i) => exists.set(pathOf(r), !!snaps[i]?.exists));
    }

    const out: Op[] = [];
    for (const op of ops) {
      const key = pathOf(op.ref);
      if (op.kind === 'set') exists.set(key, true);
      else if (op.kind === 'delete') exists.set(key, false);
      if (op.kind !== 'updateIfExists') {
        out.push(op);
      } else if (exists.get(key)) {
        out.push({ kind: 'update', ref: op.ref, data: op.data });
      } else {
        logger.warn({ path: key }, 'skipping update for missing doc (poison event)');
      }
    }
    return out;
  }

  async commit(): Promise<void> {
    const staged = this.ops;
    this.ops = [];
    let pending = await this.resolveConditional(staged);
    while (pending.length) {
      const chunk = pending.slice(0, MAX_BATCH_OPS);
      pending = pending.slice(MAX_BATCH_OPS);
      const batch: WriteBatch = db.batch();
      for (const op of chunk) {
        if (op.kind === 'set') batch.set(op.ref, op.data, { merge: op.merge ?? false });
        else if (op.kind === 'update') batch.update(op.ref, op.data);
        else if (op.kind === 'delete') batch.delete(op.ref);
      }
      try {
        await batch.commit();
      } catch (err) {
        logger.error({ err: (err as Error).message, ops: chunk.length }, 'batch commit failed');
        throw err;
      }
    }
  }
}

export function buildEnvelope(args: {
  blockNumber: number;
  blockHash: Hex;
  txHash: Hex;
  logIndex: number;
  unconfirmed: boolean;
}): EventEnvelope {
  return {
    chainId,
    blockNumber: args.blockNumber,
    blockHash: args.blockHash.toLowerCase() as Hex,
    txHash: args.txHash.toLowerCase() as Hex,
    logIndex: args.logIndex,
    unconfirmed: args.unconfirmed,
    indexedAt: FieldValue.serverTimestamp(),
  };
}
